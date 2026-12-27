"""Kirim Robux lewat aplikasi Roblox di cloud phone VSPhone (dipanggil dari GitHub Actions).

Aksi:
  prepare : buka Roblox → cek akun → cek saldo → Robux → Kirim → cari username →
            pilih baris yang @username DAN nickname-nya cocok persis (dicoba juga kalau kebalik) →
            isi jumlah → BERHENTI (tidak menekan Lanjutkan). Screenshot hasil cari & layar jumlah.
  send    : pastikan layar jumlah masih sama → tekan Lanjutkan (+ tombol konfirmasi kalau ada) →
            cek saldo berkurang sesuai jumlah → screenshot.

Hasil ditulis ke out/status/<order>/status.json + screenshot, lalu di-commit workflow ke branch robux-status.
Teks layar Roblox dibaca dengan OCR (tesseract), karena tampilan Roblox tidak terbaca uiautomator.
"""
import argparse
import json
import os
import re
import time
from datetime import datetime, timezone

import pytesseract
import requests
from PIL import Image, ImageOps, ImageStat

from client import VSPhone

PKG = "com.roblox.client"
# posisi relatif (0..1) dari layar HP, hasil pemetaan HP 2
REL = {
    "menu": (0.067, 0.065),         # tombol ☰ di beranda
    "robux_icon": (0.802, 0.067),   # ikon Robux (segi enam) di beranda
    "kirim_btn": (0.861, 0.067),    # tombol "Kirim" di halaman Paket Robux
    "search": (0.498, 0.216),       # kolom Cari di panel Kirim Robux
}
# dialog hasil (contoh asli: "You sent 1,000 Robux" / "Pengguna ini tidak dapat menerima jumlah ini saat ini…")
SUCCESS_WORDS = ["you sent", "kamu mengirim", "anda mengirim", "kamu telah mengirim", "berhasil dikirim", "telah dikirim", "berhasil mengirim"]
# popup Roblox "Kamu telah melampaui batas harian untuk mengirim Robux" = akun kena limit harian → pindah akun/HP lain
# Roblox sendiri menyatakan Robux TIDAK terkirim (error koneksi/server) → aman dikirim ulang
NOTSENT_WORDS = ["were not sent", "was not sent", "robux not sent", "tidak terkirim", "tidak dikirim", "gagal dikirim", "gagal mengirim"]
LIMIT_WORDS = ["batas harian", "melampaui batas", "daily limit", "exceeded the daily", "exceeded your daily", "limit for sending"]
HOLD_WORDS = ["can't receive", "cant receive", "cannot receive", "try sending less", "try again later", "tidak dapat menerima",
              "tidak bisa menerima", "coba kirim lebih sedikit", "coba lagi nanti", "tertunda", "ditahan"]


class Fail(Exception):
    def __init__(self, state, msg, extra=None):
        super().__init__(msg)
        self.state, self.msg, self.extra = state, msg, extra or {}


def ocr_ready(img):
    """Siapkan gambar untuk OCR: abu-abu, dan kalau latarnya gelap (Roblox mode gelap) warnanya dibalik
    jadi teks gelap di latar terang — Tesseract jauh lebih akurat begitu."""
    g = img.convert("L")
    return ImageOps.invert(g) if ImageStat.Stat(g).mean[0] < 110 else g


def roblox_user(username):
    """Cek ke server Roblox: apakah username ini ada? → {'name','displayName','id'} atau None (tidak ada).
    Data persis dari Roblox (bukan hasil baca layar), jadi tidak ada salah baca huruf."""
    try:
        r = requests.post("https://users.roblox.com/v1/usernames/users", json={"usernames": [username], "excludeBannedUsers": False}, timeout=15)
        if r.ok:
            d = (r.json().get("data") or [])
            return d[0] if d else None
    except Exception:
        pass
    return "?"   # server tidak bisa dihubungi → lanjut cara biasa


def same_name(a, b):
    """Data server Roblox vs tulisan pembeli: sama persis, hanya huruf besar/kecil & spasi di pinggir yang diabaikan."""
    c = lambda t: re.sub(r"\s+", " ", (t or "").strip().lstrip("@")).lower()
    return bool(c(a)) and c(a) == c(b)


def resolve_target(uname, disp, accept_user=False):
    """Akun tujuan dari pesanan, dicek ke server Roblox. WAJIB username & display name sama:
    normal  → @uname yang display name-nya = disp
    terbalik→ @disp yang display name-nya = uname
    Tidak ada yang cocok → Fail (tidak dikirim)."""
    if not uname:
        raise Fail("tidak_ketemu", "Username pembeli kosong")
    a = roblox_user(uname)
    b = roblox_user(disp) if disp and not same_name(disp, uname) else None
    if a == "?" or b == "?":
        raise Fail("gagal", "Server Roblox tidak bisa dihubungi untuk cek username & display name — diulang nanti")
    if not disp:
        if isinstance(a, dict):
            return a
        raise Fail("tidak_ketemu", f"Username @{uname} TIDAK ADA di Roblox — minta username yang benar ke pembeli")
    if isinstance(a, dict) and same_name(a.get("displayName"), disp):
        return a
    if isinstance(b, dict) and same_name(b.get("displayName"), uname):
        return dict(b, swapped=True)
    if isinstance(a, dict) and same_name(a.get("displayName"), uname) and same_name(disp, uname):
        return a
    # username di pesanan ADA persis di Roblox (cuma 1 akun), tapi display name-nya beda →
    # minta konfirmasi Tim Sales; kalau tim klik "Sesuai", robot kirim ke akun ini (accept_user)
    if isinstance(a, dict):
        if accept_user:
            return dict(a, confirmed=True)
        raise Fail("konfirmasi", f"Username @{a.get('name')} ADA di Roblox, tapi display name-nya '{a.get('displayName')}' — di pesanan '{disp}'. "
                   "Cek akunnya: kalau benar klik Sesuai (robot kirim otomatis)",
                   {"rbx_id": a.get("id"), "rbx_name": a.get("name"), "rbx_display": a.get("displayName")})
    info = lambda n, x: f"@{n}: " + (f"display '{x.get('displayName')}'" if isinstance(x, dict) else "tidak ada")
    raise Fail("tidak_ketemu", f"Username & display name pesanan (@{uname} / {disp}) tidak cocok dengan akun Roblox mana pun — "
               f"{info(uname, a)}; {info(disp, b) if disp and not same_name(disp, uname) else ''} — minta data yang benar ke pembeli")


def norm(s):
    s = (s or "").strip().lower().lstrip("@").strip()
    s = re.sub(r"\s+", "", s)
    # huruf/angka yang sering tertukar oleh OCR disamakan di kedua sisi
    return s.translate(str.maketrans({"0": "o", "1": "l", "i": "l", "|": "l", "5": "s", "8": "b"}))


def ukey(s):
    """Username untuk dibandingkan: tanpa _ dan . (OCR sering membaca garis bawah sebagai spasi / menghilangkannya)."""
    return re.sub(r"[_.]", "", norm(s))


def lev(a, b):
    """Jarak edit (Levenshtein) antar dua teks."""
    a, b = a or "", b or ""
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def similar(a, b):
    """Nama akun dianggap sama kalau beda paling banyak 1 karakter (OCR kadang salah baca 6/3, 1/l)."""
    a, b = norm(a), norm(re.sub(r"[^\w.]", "", b or ""))
    if not a or not b or abs(len(a) - len(b)) > 1:
        return False
    if a == b:
        return True
    import difflib
    return len(a) >= 6 and difflib.SequenceMatcher(None, a, b).ratio() >= 0.88


class Robux:
    def __init__(self, vs, pad, order, prefix='', log=print):
        self.vs, self.pad, self.log, self.prefix = vs, pad, log, prefix
        self.dir = os.path.join("out", "status", order)
        os.makedirs(self.dir, exist_ok=True)
        self.shots = []
        self.known = []
        self.cancel_check, self._cc = None, 0   # stop paksa dari dashboard (hanya sebelum tombol Kirim ditekan)
        size = self.sh("wm size")
        m = re.search(r"Override size: (\d+)x(\d+)", size) or re.search(r"(\d+)x(\d+)", size)
        self.w, self.h = (int(m.group(1)), int(m.group(2))) if m else (720, 1560)
        self.log(f"layar {self.w}x{self.h}")

    # ---------- dasar ----------
    def sh(self, cmd, timeout=60):
        """Perintah shell di HP; status dicek tiap 0,3 dtk (bukan 3 dtk) supaya tiap ketukan cepat."""
        d = self.vs.async_cmd([self.pad], cmd)
        t = self.vs.wait_task(d[0]["taskId"], "pad", timeout, every=0.3)
        return t.get("taskResult") or ""

    def check_cancel(self, force=False):
        """Stop paksa dari dashboard. Tidak berlaku lagi setelah tombol Kirim ditekan (bukti, chat & foto tetap jalan)."""
        if getattr(self, "sent_tapped", False) or not self.cancel_check:
            return
        if force or time.time() - self._cc > 3:
            self._cc = time.time()
            try:
                stop = self.cancel_check()
            except Exception:
                stop = False
            if stop:
                raise Fail("dihentikan", "Dihentikan paksa dari dashboard (Robux belum dikirim)")

    def tap(self, x, y, wait=1.0):
        self.check_cancel()
        self.sh(f"input tap {int(x)} {int(y)}")
        time.sleep(wait)

    def learn_top(self, ls):
        """Ukuran layar tiap HP berbeda (mis. 1080x2340 vs 1440x2880) → tinggi baris ikon atas (☰, Robux)
        diambil dari posisi logo ROBLOX yang terbaca, bukan angka tetap."""
        for l in ls:
            if l[2] < self.h * 0.15 and re.search(r"R.?BL[O0]X", l[0], re.I):
                self.top_y = (l[2] + l[4]) / 2
                return

    def tap_rel(self, key, wait=1.0):
        rx, ry = REL[key]
        y = getattr(self, "top_y", None) if key in ("menu", "robux_icon") else None
        self.tap(rx * self.w, y or ry * self.h, wait)

    def screen(self, name=None):
        """Screenshot → (PIL image, path). Disimpan kalau diberi nama."""
        from io import BytesIO
        img = raw = None
        for i in range(4):   # kadang VSPhone mengirim gambar rusak/kosong → minta ulang
            try:
                raw = requests.get(self.vs.screenshot_url(self.pad, quality=90), timeout=60).content
                img = Image.open(BytesIO(raw)).convert("RGB")
                break
            except Exception as e:
                if i == 3:
                    raise Fail("gagal", f"Screenshot HP gagal diambil: {e}")
                time.sleep(1.5)
        path = None
        if name:
            path = os.path.join(self.dir, f"{self.prefix}{len(self.shots) + 1:02d}_{name}.jpg")
            with open(path, "wb") as f:
                f.write(raw)
            self.shots.append(os.path.basename(path))
        return img, path

    def lines(self, img, region=(0, 1)):
        """OCR → daftar baris (teks, x1, y1, x2, y2) dalam koordinat layar HP. region = potongan tinggi layar
        (mis. (0, 0.35)) supaya OCR hanya membaca bagian yang perlu → jauh lebih cepat."""
        full_h = img.height
        y_off = 0
        if region != (0, 1):
            y_off = int(full_h * region[0])
            img = img.crop((0, y_off, img.width, int(full_h * region[1])))
        sx, sy = self.w / img.width, self.h / full_h
        # skala asli: layar 1080px sudah cukup tajam; diperbesar justru membuat angka besar (◎1.000) tidak terbaca
        sc = 1 if img.width >= 900 else 2
        big = img.resize((img.width * sc, img.height * sc)) if sc > 1 else img
        d = pytesseract.image_to_data(ocr_ready(big), lang="eng", config="--psm 11", output_type=pytesseract.Output.DICT)
        groups = {}
        for i, t in enumerate(d["text"]):
            t = (t or "").strip()
            if not t or float(d["conf"][i]) < 30:
                continue
            k = (d["block_num"][i], d["par_num"][i], d["line_num"][i])
            x, y, w, h = d["left"][i] / sc, d["top"][i] / sc, d["width"][i] / sc, d["height"][i] / sc
            g = groups.setdefault(k, [[], x, y, x + w, y + h])
            g[0].append(t)
            g[1], g[2] = min(g[1], x), min(g[2], y)
            g[3], g[4] = max(g[3], x + w), max(g[4], y + h)
        oy = y_off * sy
        out = [(" ".join(g[0]), g[1] * sx, g[2] * sy + oy, g[3] * sx, g[4] * sy + oy) for g in groups.values()]
        out.sort(key=lambda r: (r[2], r[1]))
        return out

    def lines_scaled(self, crop, frac_h):
        """OCR potongan atas layar (lebar penuh, tinggi frac_h) diperbesar 3x."""
        big = crop.resize((crop.width * 3, crop.height * 3))
        txt = pytesseract.image_to_string(ocr_ready(big), lang="eng", config="--psm 6")
        return [(t, 0, 0, 0, 0) for t in txt.splitlines() if t.strip()]

    def blue_button(self, img, top=0.4):
        """Tombol biru lebar (Lanjutkan / OK) di bawah layar → (x1, y1, x2, y2) koordinat HP. Teks putih di
        atas biru sering tidak terbaca OCR, jadi tombolnya dicari dari warnanya."""
        import numpy as np
        a = np.asarray(img).astype(int)
        R, G, B = a[..., 0], a[..., 1], a[..., 2]
        mask = (B > 200) & (R < 110) & (G < 140)
        y0 = int(a.shape[0] * top)
        rows = np.where(mask[y0:].sum(1) > a.shape[1] * 0.4)[0] + y0
        if len(rows) < 10:
            return None
        # ambil pita pertama yang bersambung
        end = rows[0]
        for y in rows[1:]:
            if y - end > 3:
                break
            end = y
        cols = np.where(mask[rows[0]:end + 1].sum(0) > (end - rows[0]) * 0.5)[0]
        sx, sy = self.w / img.width, self.h / img.height
        return (cols.min() * sx, rows[0] * sy, cols.max() * sx, end * sy)

    def amount_visible(self, img, ls, amount):
        """Cek angka jumlah di layar dengan beberapa cara (baris OCR, lalu baca ulang potongan tengah
        layar di beberapa ukuran) — angka besar seperti ◎1.000 kadang lolos dari pembacaan pertama."""
        want = str(amount)
        if any(re.sub(r"\D", "", l[0]).endswith(want) and len(re.sub(r"\D", "", l[0])) <= len(want) + 1 for l in ls):
            return True
        band = img.crop((0, int(img.height * 0.3), img.width, int(img.height * 0.85)))
        for sc in (1.0, 0.6, 0.4):
            im = band.resize((int(band.width * sc), int(band.height * sc))) if sc != 1.0 else band
            for psm in ("11", "6"):
                txt = pytesseract.image_to_string(ocr_ready(im), lang="eng", config=f"--psm {psm}")
                for t in txt.splitlines():
                    d = re.sub(r"\D", "", t)
                    if d == want or (d.endswith(want) and len(d) == len(want) + 1):  # ikon ◎ kadang terbaca 6/0
                        return True
        return False

    @staticmethod
    def has_words(text, target):
        """target (1+ kata) muncul berurutan di teks; kata terakhir boleh awalan. Simbol/ikon di depan diabaikan."""
        lw = [norm(x) for x in re.findall(r"[\w@'.,]+", text or "")]
        tw = [norm(x) for x in re.findall(r"[\w@'.,]+", target or "")]
        if not tw:
            return False
        for i in range(len(lw) - len(tw) + 1):
            if lw[i:i + len(tw) - 1] == tw[:-1] and lw[i + len(tw) - 1].startswith(tw[-1]):
                return True
        return False

    def find(self, lines, words, region=(0, 1)):
        for w in words:
            for ln in lines:
                if region[0] * self.h <= ln[2] <= region[1] * self.h and self.has_words(ln[0], w):
                    return ln
        return None

    def wait_for(self, words, name, timeout=30, region=(0, 1)):
        end = time.time() + timeout
        while time.time() < end:
            img, _ = self.screen()
            ln = self.find(self.lines(img, region), words, region)
            if ln:
                return ln
            time.sleep(0.6)
        self.screen(f"gagal_{name}")
        raise Fail("gagal", f"Layar '{words[0]}' tidak muncul ({name})")

    # ---------- langkah ----------
    # ---------- akun & saldo lewat menu ☰ ----------
    def restart_app(self):
        """Tutup paksa Roblox lalu buka lagi lewat API VSPhone → selalu mulai dari beranda (panel lama tertutup)."""
        self.sh(f"am force-stop {PKG}")
        self.vs.start_app(self.pad, PKG)
        t0 = time.time()
        retried = False
        while time.time() - t0 < 40:
            time.sleep(1)
            img, _ = self.screen()
            ls = self.lines(img)
            if self.find(ls, ["Teman", "Beranda", "Friends", "Home"]):
                self.learn_top(ls)
                self.log(f"beranda terbuka ({time.time() - t0:.0f} dtk)")
                return
            if not retried and time.time() - t0 > 12 and not self.find(ls, ["ROBLOX", "Loading", "Memuat"]):
                retried = True  # aplikasi belum terbuka (masih layar HP) → buka sekali lagi
                self.log("Roblox belum terbuka, buka ulang")
                self.sh(f"monkey -p {PKG} -c android.intent.category.LAUNCHER 1")
                self.vs.start_app(self.pad, PKG)
        self.screen("gagal_beranda")
        raise Fail("gagal", "Beranda Roblox tidak terbuka")

    def ensure_home(self):
        """Kalau Roblox sudah di beranda (disiapkan setelah pesanan sebelumnya) → langsung lanjut, tanpa tutup-buka."""
        t0 = time.time()
        img, _ = self.screen()
        ls = self.lines(img)
        if self.find(ls, ["Teman", "Beranda", "Friends", "Home"]) and not self.find(ls, ["Kirim Robux", "Send Robux", "Paket Robux", "Robux Packages"]):
            self.learn_top(ls)
            self.log(f"sudah di beranda ({time.time() - t0:.1f} dtk)")
            return
        self.restart_app()

    def read_user_line(self, img, ln):
        """Baca ulang baris '@username' dengan perbesaran 4x (angka 3/6/1 sering tertukar)."""
        sx, sy = img.width / self.w, img.height / self.h
        part = img.crop((max(0, int((ln[1] - 10) * sx)), max(0, int((ln[2] - 8) * sy)), int((ln[3] + 10) * sx), int((ln[4] + 8) * sy)))
        part = part.convert("L").resize((part.width * 4, part.height * 4))
        t = pytesseract.image_to_string(ocr_ready(part), lang="eng", config="--psm 7 -c tessedit_char_whitelist=@ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_").strip()
        return t.lstrip("@") or ln[0].strip().lstrip("@")

    def user_line_variants(self, img, ln):
        """Beberapa cara baca baris '@username' (perbesaran & mode Tesseract berbeda). Huruf seperti q/a, g/q, 1/l
        sering tertukar di satu cara tapi benar di cara lain → dipakai untuk memastikan username SAMA PERSIS."""
        sx, sy = img.width / self.w, img.height / self.h
        part = img.crop((max(0, int((ln[1] - 10) * sx)), max(0, int((ln[2] - 8) * sy)), int((ln[3] + 10) * sx), int((ln[4] + 8) * sy)))
        out = set()
        for sc in (2, 4):
            g = ocr_ready(part.resize((part.width * sc, part.height * sc), Image.LANCZOS))
            for psm in (8, 7):
                t = pytesseract.image_to_string(g, lang="eng", config=f"--psm {psm} -c tessedit_char_whitelist=@ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_.").strip()
                if t:
                    out.add(t.lstrip("@"))
        return out

    def menu_info(self):
        """Buka menu ☰ → (@username, saldo). Menu menampilkan nama, @username dan saldo dengan jelas."""
        self.tap_rel("menu", 1.2)
        img, _ = self.screen()
        ls = self.lines(img, (0, 0.35))
        # baris @username = "@" diikuti ≥3 huruf/angka (ikon badge Roblox Plus di samping nama sering terbaca "@" saja)
        isu = lambda l: bool(re.match(r"@\s*[A-Za-z0-9_]{3,}", l[0].strip()))
        if not any(isu(l) for l in ls):   # menu belum terbuka penuh
            time.sleep(1)
            img, _ = self.screen()
            ls = self.lines(img, (0, 0.35))
        user = next((l for l in ls if l[2] < self.h * 0.2 and isu(l)), None)
        uname = self.read_user_line(img, user) if user else ""
        bal = None
        # saldo = baris yang sebaris dengan tombol "Beli Robux" (foto profil/avatar pernah terbaca "9" → dianggap saldo)
        btn = self.find(ls, ["Beli Robux", "Buy Robux"])
        if btn:
            cy = (btn[2] + btn[4]) / 2
            row = [l for l in ls if l[1] < btn[1] and abs((l[2] + l[4]) / 2 - cy) < self.h * 0.025]
        else:
            row = [l for l in ls if self.h * 0.1 < l[2] < self.h * 0.3 and l[1] < self.w * 0.5 and len(l[0].strip()) > 1]
        nums = []
        for l in row:
            if re.search(r"[a-z]{3}", l[0], re.I):
                continue
            # logo ◎ di depan angka bisa terbaca angka → tidak dianggap angka: ambil angka paling kanan
            for m in re.finditer(r"(\d{1,3}(?:[.,]\d{3})+|\d+)", l[0]):
                nums.append((l[1], m.start(), int(re.sub(r"[.,]", "", m.group(1)))))
        if nums:
            bal = max(nums)[2]
        bal2 = self.menu_balance_digits(img, ls)
        # baca angka hanya menggantikan baca umum kalau nilai baca umum sama sekali tidak muncul di baca angka
        if bal2 is not None and bal2 != bal and bal not in getattr(self, "menu_reads", []):
            self.log(f"saldo menu: baca umum {bal}, baca angka {bal2} → pakai baca angka")
            bal = bal2
        self.log(f"menu: @{uname} saldo {bal}")
        return uname, bal, img, ls

    def menu_balance_digits(self, img, ls):
        """Baca ulang angka saldo di kotak saldo menu (sebaris dengan tombol Beli Robux / Buy Robux): potong,
        perbesar 3x, OCR khusus angka di gambar biasa & dibalik. Mencegah 0 terbaca 9 dsb. → None kalau ragu."""
        btn = self.find(ls, ["Beli Robux", "Buy Robux"])
        if not btn:
            return None
        cy = (btn[2] + btn[4]) / 2
        sx, sy = img.width / self.w, img.height / self.h
        box = (int(self.w * 0.15 * sx), int((cy - self.h * 0.022) * sy), int(btn[1] * sx) - 5, int((cy + self.h * 0.022) * sy))
        part = img.crop(box)
        part = part.resize((part.width * 3, part.height * 3))
        g = part.convert("L")
        reads = []
        for im in (g, ImageOps.invert(g)):
            for psm in (7, 8):
                t = pytesseract.image_to_string(im, lang="eng", config=f"--psm {psm} -c tessedit_char_whitelist=0123456789.,")
                m = re.search(r"(\d{1,3}(?:[.,]\d{3})+|\d+)", t.replace(" ", ""))
                if m:
                    reads.append(int(re.sub(r"[.,]", "", m.group(1))))
        self.menu_reads = reads
        if not reads:
            return None
        from collections import Counter
        top = Counter(reads).most_common()
        if len(top) == 1 or (top[0][1] >= 2 and top[0][1] > top[1][1]):
            return top[0][0]
        self.log(f"saldo menu ragu: {reads}")
        return None

    def same_account(self, a, b):
        return bool(a) and norm(a) == norm(b)

    def ocr_match(self, uname, account):
        """Nama di menu salah baca OCR (mis. botohi181 terbaca 'botohi18g1'): dianggap akun ini kalau jaraknya ≤1 huruf
        DAN akun lain yang dikenal di HP ini (mis. botohi180) jelas lebih jauh — supaya tidak tertukar antar akun mirip."""
        if not uname or not account:
            return False
        if self.same_account(uname, account):
            return True
        a, u = norm(account), norm(re.sub(r"[^\w.]", "", uname))
        d = lev(u, a)
        if d > 1 or len(a) < 6:
            return False
        others = [norm(k) for k in (getattr(self, "known", None) or []) if norm(k) != a]
        return all(lev(u, k) >= d + 1 for k in others)

    def switch_account(self, target):
        """Menu ☰ (sudah terbuka) → Beralih Akun → pilih akun target (akun yang pernah login di HP ini)."""
        self.log(f"beralih ke akun {target}")
        for _ in range(3):
            img, _ = self.screen()
            b = self.find(self.lines(img), ["Beralih Akun", "Switch Accounts", "Switch Account", "Ganti Akun"])
            if b:
                break
            self.sh(f"input swipe {int(self.w * 0.3)} {int(self.h * 0.8)} {int(self.w * 0.3)} {int(self.h * 0.3)} 300")
            time.sleep(1.5)
        else:
            self.screen("gagal_beralih")
            raise Fail("akun_salah", "Tombol Beralih Akun tidak ketemu")
        self.tap((b[1] + b[3]) / 2, (b[2] + b[4]) / 2, 3)
        img, _ = self.screen("daftar_akun")
        ls = self.lines(img)
        if self.find(ls, ["Nama pengguna, alamat email", "Username, email", "Lupa nama pengguna"]):
            self.sh("input keyevent KEYCODE_BACK; input keyevent KEYCODE_BACK")
            self.restart_app()
            raise Fail("akun_salah", "Roblox membuka halaman Log in (bukan daftar akun) — cek akun di HP")
        hit = next((l for l in ls if any(norm(w.lstrip("@")) == norm(target) for w in re.findall(r"[@\w.]+", l[0]))), None)
        if not hit:
            raise Fail("akun_salah", f"Akun {target} tidak ada di daftar Beralih Akun HP ini (terbaca: {', '.join(l[0] for l in ls[:8])})")
        self.tap((hit[1] + hit[3]) / 2, (hit[2] + hit[4]) / 2, 4)
        img, _ = self.screen()
        ls2 = self.lines(img)
        if self.find(ls2, ["Nama pengguna, alamat email", "Username, email", "Lupa nama pengguna", "Forgot username"]):
            # akun minta login ulang (sesi habis) → jangan isi apa pun, tutup halaman login
            self.screen("minta_login")
            self.sh("input keyevent KEYCODE_BACK; input keyevent KEYCODE_BACK")
            self.restart_app()
            raise Fail("akun_salah", f"Akun {target} minta login ulang di HP ini — login manual sekali di VSPhone")
        c = self.find(ls2, ["Beralih", "Switch"], region=(0.4, 1))
        if c:
            self.tap((c[1] + c[3]) / 2, (c[2] + c[4]) / 2, 4)
        time.sleep(4)
        self.restart_app()

    def close_menu(self):
        """Menu ☰ tidak tertutup dengan tombol kembali → ketuk area gelap di kanan menu."""
        self.tap(self.w * 0.93, self.h * 0.55, 0.8)

    def menu_info_sure(self, tries=3):
        """Baca nama akun di menu; kalau kosong (menu/profil belum selesai dimuat setelah beralih) tunggu & baca ulang."""
        uname, bal, img, ls = self.menu_info()
        for i in range(tries):
            if uname:
                break
            self.log(f"nama akun belum terbaca di menu — tunggu & baca ulang ({i + 1}/{tries})")
            self.close_menu()
            time.sleep(3 + 2 * i)
            try:
                self.ensure_home()
            except Exception:
                pass
            uname, bal, img, ls = self.menu_info()
        return uname, bal, img, ls

    def ensure_account(self, account):
        uname, bal, img, ls = self.menu_info_sure()
        if account and not self.same_account(uname, account):
            # nama lain yang terbaca persis = akun lain → beralih; kalau samar (beda 1 huruf) baca sekali lagi
            if similar(account, uname) and not any(self.same_account(uname, k) for k in self.known):
                self.close_menu()
                uname, bal, img, ls = self.menu_info()
            if self.ocr_match(uname, account) and not self.same_account(uname, account):
                self.log(f"nama akun terbaca '{uname}' — dianggap {account} (salah baca OCR)")
            elif not self.same_account(uname, account):
                self.switch_account(account)
                uname, bal, img, ls = self.menu_info_sure()
                if not self.same_account(uname, account) and not self.ocr_match(uname, account):
                    self.screen("akun_salah")
                    raise Fail("akun_salah", f"HP ini login sebagai @{uname}, bukan {account}")
                if not self.same_account(uname, account):
                    self.log(f"nama akun terbaca '{uname}' — dianggap {account} (salah baca OCR)")
        self.close_menu()
        return (account or uname), bal

    # ---------- panel Kirim Robux ----------
    def panel_balance(self, ls):
        """Saldo di kanan judul panel 'Kirim Robux' (◎ 2.000).
        Logo Robux ◎ di depan angka kadang terbaca OCR sebagai angka (mis. "6") → logo tidak dianggap angka:
        yang diambil angka paling kanan / paling akhir di baris itu (angka saldo selalu sesudah logo)."""
        t = self.find(ls, ["Kirim Robux", "Send Robux"])
        if not t:
            return None
        nums = []
        for l in ls:
            if abs(l[2] - t[2]) < self.h * 0.025 and l[1] > self.w * 0.55:
                for m in re.finditer(r"(\d{1,3}(?:[.,]\d{3})+|\d+)", l[0]):
                    nums.append((l[1], m.start(), int(re.sub(r"[.,]", "", m.group(1)))))
        return max(nums)[2] if nums else None

    def panel_digits(self, img, ls):
        """Baca saldo di kanan judul 'Kirim Robux' dengan OCR khusus angka (crop sempit, diperbesar, hanya 0-9,.).
        OCR umum kadang membaca "2,100" sebagai "200"."""
        try:
            t = self.find(ls, ["Kirim Robux", "Send Robux"])
            if not t:
                return None
            g = img.convert("L")
            fx, fy = g.width / self.w, g.height / self.h
            pad = (t[4] - t[2]) * 0.3
            crop = g.crop((int(self.w * 0.765 * fx), int((t[2] - pad) * fy), int(self.w * 0.885 * fx), int((t[4] + pad) * fy)))
            vals = []
            for sc in (2, 3):
                b = ImageOps.autocontrast(crop.resize((crop.width * sc, crop.height * sc)))
                txt = pytesseract.image_to_string(b, config="--psm 7 -c tessedit_char_whitelist=0123456789,.").strip()
                m = re.fullmatch(r"\d{1,3}(?:[.,]\d{3})+|\d{1,6}", txt)
                if m:
                    vals.append(int(re.sub(r"[.,]", "", txt)))
            if vals and all(v == vals[0] for v in vals):
                return vals[0]
        except Exception as e:
            self.log(f"OCR angka saldo panel gagal: {e}")
        return None

    def robux_page_balance(self):
        """Saldo terbaru: kembali ke beranda lalu buka logo Robux (kanan atas). Halaman Paket Robux selalu memuat
        ulang saldo dari server (halaman profil tidak ter-update)."""
        self.restart_app()
        self.tap_rel("robux_icon", 1.5)
        self.wait_for(["Paket Robux", "Robux Packages", "Buy Robux", "Robux"], "paket_robux", region=(0, 0.35))
        # saldo di kepala halaman kadang tampil "0" sesaat sebelum dimuat → baca berulang sampai angkanya stabil
        reads = []
        for i in range(8):
            time.sleep(1 if i else 1.5)
            img, _ = self.screen()
            val = self.head_digits(img)
            cands = []
            for l in ([] if val is not None else self.lines(img, (0, 0.15))):
                # lewati bilah status HP (jam, baterai, sinyal — ikon baterai pernah terbaca "940")
                if l[2] < self.h * 0.045 or re.search(r"[A-Za-z]{2}", l[0]):
                    continue
                for m in re.finditer(r"(\d{1,3}(?:[.,]\d{3})+|\d+)", l[0]):
                    cands.append((l[2], l[1], m.start(), int(re.sub(r"[.,]", "", m.group(1)))))
            if cands:
                # logo ◎ bisa terbaca angka → ambil baris saldo paling atas, lalu angka paling kanan di baris itu
                y0 = min(c[0] for c in cands)
                val = max(c[1:] for c in cands if abs(c[0] - y0) < self.h * 0.025)[2]
            if val is None:
                continue
            reads.append(val)
            need = 3 if val == 0 else 2           # angka 0 baru dipercaya kalau terbaca 3x berturut-turut
            if len(reads) >= need and len(set(reads[-need:])) == 1:
                self.screen("cek_saldo")
                return val
        self.screen("cek_saldo")
        return None

    def head_digits(self, img):
        """Angka saldo di kepala halaman Paket Robux: potong area angka saja (kanan logo ◎, kiri tombol Kirim) lalu
        OCR khusus digit. OCR satu layar pernah memecah "3,199" jadi "99" / "2,199" jadi "99". Dua skala harus sama."""
        try:
            W, H = img.size
            c = img.crop((int(W * 0.265), int(H * 0.04), int(W * 0.74), int(H * 0.115)))
            vals = []
            for sc in (1, 2):
                b = c.resize((c.width * sc, c.height * sc)) if sc > 1 else c
                t = pytesseract.image_to_string(ocr_ready(b), config="--psm 7 -c tessedit_char_whitelist=0123456789,.").strip()
                if not re.fullmatch(r"\d{1,3}(?:[.,]\d{3})+|\d{1,6}", t):
                    return None
                vals.append(int(re.sub(r"[.,]", "", t)))
            return vals[0] if vals[0] == vals[1] else None
        except Exception:
            return None

    def verify_sent(self, amount):
        """Setelah tombol Kirim ditekan tapi hasilnya tidak jelas/error: bandingkan saldo sebelum & sesudah."""
        before = getattr(self, "bal_before", None)
        after = None
        # VSPhone sering "System is busy" / timeout → saldo dicoba dibaca sampai 4x (jeda makin lama) sebelum menyerah ke Cek manual
        for i in range(4):
            try:
                after = self.robux_page_balance()
            except Exception as e:
                self.log(f"cek saldo gagal ({i + 1}/4): {e}")
                after = None
            if after is not None:
                break
            time.sleep(15 + 15 * i)
        self.log(f"cek saldo: sebelum {before}, sekarang {after}")
        if before is None or after is None:
            return {"state": "periksa", "msg": f"Hasil kirim tidak jelas & saldo tidak terbaca (sebelum {before}, sekarang {after}) — cek manual"}
        if after == before - amount:
            return {"state": "terkirim", "msg": f"Terkirim (dicek dari saldo: {before} → {after})", "balance": after}
        if after == before:
            # saldo tidak berkurang TANPA popup batas harian → bisa karena limit PEMBELI, bukan akun kita.
            # Akun kita tidak ditandai limit; pesanan dicek manual (tidak dikirim ulang otomatis).
            return {"state": "periksa", "same": True, "msg": f"Robux tidak keluar (saldo tetap {after}) — kemungkinan limit akun pembeli, cek manual. Layar: {getattr(self, 'last_text', '')}"[:300], "balance": after}
        return {"state": "periksa", "msg": f"Saldo berubah tidak sesuai ({before} → {after}, kirim {amount}) — cek manual", "balance": after}

    def open_send_panel(self):
        self.tap_rel("robux_icon", 1.2)
        self.wait_for(["Paket Robux", "Robux Packages", "Buy Robux", "Robux"], "paket_robux", region=(0, 0.35))
        img, _ = self.screen()
        btn = next((l for l in self.lines(img, (0, 0.15)) if l[2] < self.h * 0.12 and l[1] > self.w * 0.5 and re.search(r"kirim|send", l[0], re.I)), None)
        if btn:
            self.tap((btn[1] + btn[3]) / 2, (btn[2] + btn[4]) / 2, 1.2)
        else:
            self.tap_rel("kirim_btn", 1.2)
        self.wait_for(["Kirim Robux", "Send Robux"], "panel_kirim", region=(0, 0.4))

    def tap_search_box(self):
        """Ketuk kolom cari di panel Kirim/Send Robux. Posisinya beda antar HP/bahasa → dicari dari tulisan
        'Cari'/'Search' (kolom masih kosong) atau dari judul panel; angka tetap hanya cadangan."""
        img, _ = self.screen()
        ls = self.lines(img, (0, 0.45))
        ph = next((l for l in ls if self.h * 0.12 < l[2] < self.h * 0.42 and re.fullmatch(r"\W*(cari|search)\W*", l[0].strip(), re.I)), None)
        if ph:
            self.tap((ph[1] + ph[3]) / 2, (ph[2] + ph[4]) / 2, 0.8)
            return
        t = self.find(ls, ["Kirim Robux", "Send Robux"])
        if t and t[2] > self.h * 0.1:
            self.tap(self.w * 0.5, (t[2] + t[4]) / 2 + self.h * 0.081, 0.8)
            return
        self.tap_rel("search", 0.8)

    def search_rows(self, q):
        self.tap_search_box()
        self.sh("input keyevent KEYCODE_MOVE_END; for i in $(seq 40); do input keyevent KEYCODE_DEL; done")
        self.vs.input_text(self.pad, q)
        box = None
        for tries in range(6):   # tunggu hasil cari muncul (biasanya 1-3 dtk), bukan jeda tetap 4 dtk
            time.sleep(1)
            img, _ = self.screen()
            ls = self.lines(img, (0, 0.75))
            ats = [norm(l[0].strip()[1:]) for l in ls if l[0].strip().startswith("@") and l[2] > self.h * 0.25]
            box = any(norm(q)[:5] in u for u in ats) or (tries >= 3 and ats)   # hasil untuk kata cari ini, bukan daftar lama
            if box:
                break
        if not box:  # ketikan tersendat → ulangi sekali
            self.log("isi kolom cari tidak sesuai, ulangi")
            self.sh("input keyevent KEYCODE_MOVE_END; for i in $(seq 40); do input keyevent KEYCODE_DEL; done")
            self.vs.input_text(self.pad, q)
            time.sleep(3)
            img, _ = self.screen()
            ls = self.lines(img, (0, 0.75))
        # keyboard menutupi sebagian besar hasil cari (cuma 2 baris terlihat) → tutup keyboard dulu supaya
        # lebih banyak akun terbaca (akun yang dicari sering ada di baris ke-3 dst.)
        try:
            kb = "mInputShown=true" in (self.sh("dumpsys input_method | grep -o 'mInputShown=[a-z]*'") or "")
        except Exception:
            kb = False
        if kb:
            self.sh("input keyevent KEYCODE_BACK")
            time.sleep(0.9)
            img, _ = self.screen()
        ls = self.lines(img, (0, 0.97))
        self.screen(f"cari_{re.sub(r'[^\w]', '', q)[:20]}")
        rows = []
        for i, ln in enumerate(ls):
            if ln[0].strip().startswith("@") and ln[2] > self.h * 0.25 and len(re.sub(r"[^\w]", "", ln[0])) >= 2 and ln[1] > self.w * 0.15:
                # (foto profil kadang terbaca sebagai "@" → abaikan baris tanpa huruf / di area foto)
                above = [p for p in ls[:i] if 0 < ln[2] - p[2] < self.h * 0.05 and abs(p[1] - ln[1]) < self.w * 0.08]
                nick = above[-1] if above else None
                clean = lambda t: re.sub(r"[^\w. ]", " ", t or "").split()
                nw = clean(nick[0]) if nick else []
                uw = clean(ln[0].strip()[1:])
                rows.append({"nick": " ".join(w for w in nw if len(w) > 1 or w.isalnum()), "user": "".join(uw[:3]) if uw else "",
                             "x": (ln[1] + ln[3]) / 2, "y": ((nick[2] if nick else ln[2]) + ln[4]) / 2, "ln": ln, "nick_ln": nick})
        if not rows:
            # baris "@username" (abu-abu tipis) kadang tidak terbaca sama sekali, yang terbaca hanya nama tebalnya
            # → buat baris dari nama itu; username di bawahnya dibaca ulang khusus (lihat pick_row)
            hdr = self.find(ls, ["Pengguna (", "People ("])
            top = (hdr[4] if hdr else self.h * 0.28)
            for l in ls:
                if top < l[2] < self.h * 0.9 and l[1] > self.w * 0.12 and re.search(r"[A-Za-z0-9]{2}", l[0]):
                    hh = l[4] - l[2]
                    box = ("", l[1] - 5, l[4] + hh * 0.15, l[1] + max(l[3] - l[1], self.w * 0.3), l[4] + hh * 1.4)
                    rows.append({"nick": " ".join(re.sub(r"[^\w. ]", " ", l[0]).split()), "user": "", "x": (l[1] + l[3]) / 2,
                                 "y": (l[2] + box[4]) / 2, "ln": box, "nick_ln": l})
        self._rows_img = img
        self.log(f"hasil cari '{q}': " + "; ".join(f"{r['nick']} @{r['user']}" for r in rows[:6]))
        return rows

    def confirm_screen(self, amount, user=None):
        """Layar konfirmasi setelah Lanjutkan: nickname, @username, jumlah, tombol Kirim & Edit."""
        img, _ = self.screen()
        ls = self.lines(img)
        pen = self.find(ls, ["Penerima akan", "Recipient will", "The recipient"], region=(0.3, 1))
        if not pen or not self.amount_visible(img, ls, amount):
            return None, img, ls
        if user:
            at = [re.sub(r"[^\w]", "", l[0].split("@", 1)[1]) for l in ls if "@" in l[0] and l[2] < pen[2]]
            want = [x for x in (user if isinstance(user, (list, tuple)) else [user]) if x]
            raw = lambda t: re.sub(r"[\s_@]", "", (t or "").lower())
            ok = any(raw(u) == raw(w) for u in at for w in want)
            api = getattr(self, "_api_user", None)
            if not ok and isinstance(api, dict) and any(raw(w) == raw(api["name"]) for w in want):
                # username sudah dipastikan ada di server Roblox → cukup terbaca sama (huruf mirip 1/l, 0/o diabaikan)
                for l in [l for l in ls if l[2] < pen[2] and l[2] > self.h * 0.2]:
                    try:
                        vs = {re.sub(r"[^\w.]", "", v.split("@")[-1]) for v in self.user_line_variants(img, l)} | {re.sub(r"[^\w.]", "", l[0].split("@")[-1])}
                        if any(norm(v) == norm(api["name"]) for v in vs if v):
                            ok = True
                            break
                    except Exception:
                        pass
            if not ok:   # baca ulang baris @username dengan beberapa cara (q/a, g/q, 1/l sering tertukar)
                for l in [l for l in ls if "@" in l[0] and l[2] < pen[2]]:
                    try:
                        if any(raw(v.split("@")[-1].split()[0] if v else "") == raw(w) for v in self.user_line_variants(img, l) for w in want):
                            ok = True
                            break
                    except Exception:
                        pass
            if not ok:
                # OCR kadang menggabung/memotong baris "@username · Bergabung pada ..." → cek seluruh teks di atas,
                # lalu baca ulang bagian itu dengan gambar diperbesar 2x
                def seen(lines_):
                    txt = raw("".join(l[0] for l in lines_ if l[2] < pen[2]))
                    return any(raw(w) and raw(w) in txt for w in want)   # username persis harus terlihat
                ok = seen(ls)
                if not ok:
                    try:
                        big = img.resize((img.width * 2, img.height * 2))
                        ls2 = self.lines(big, (0.08, min(0.95, pen[2] / self.h + 0.01)))
                        ok = seen(ls2)
                        if ok:
                            self.log("username terbaca setelah dibaca ulang 2x")
                        else:
                            at += [l[0] for l in ls2][:4]
                    except Exception as e:
                        self.log(f"baca ulang 2x gagal: {e}")
            if not ok:
                self.screen("cek_username")
                raise Fail("tidak_ketemu", f"Layar konfirmasi tidak menunjukkan @{want[0]} (terbaca: {', '.join(at) or '-'})")
        return pen, img, ls

    def pick_row(self, rows, u, d):
        """Pilih baris hasil cari. ATURAN KETAT: @username akun WAJIB sama persis dengan username di pesanan
        (huruf besar/kecil & garis bawah yang hilang dibaca layar diabaikan). Kalau beda tipis (mis. 1/l/i, 0/O),
        baris itu dibaca ulang 4x; tetap beda → tidak dipakai. Display name dipakai untuk memilih kalau ada >1 baris."""
        if not u:
            return None
        raw = lambda t: re.sub(r"[\s_@]", "", (t or "").lower())
        def dist(a, b):   # jarak edit (berapa huruf beda) — hanya untuk memilih baris yang perlu dibaca ulang
            a, b = ukey(a), ukey(b)
            prev = list(range(len(b) + 1))
            for i, ca in enumerate(a, 1):
                cur = [i]
                for j, cb in enumerate(b, 1):
                    cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
                prev = cur
            return prev[-1]
        api = getattr(self, "_api_user", None)
        img = getattr(self, "_rows_img", None)
        if isinstance(api, dict) and img is not None:
            # Data server Roblox (username ADA, display name X) + layar: display name & username yang terbaca
            # (dengan beberapa cara baca) harus sama dengan data server; beda hanya huruf mirip (1/l, 0/o) karena layar
            for r in rows:
                cl = lambda t: re.sub(r"[^\w. ]", "", t or "").strip()
                nvs = {cl(r["nick"])} | ({cl(v) for v in self.user_line_variants(img, r["nick_ln"])} if r.get("nick_ln") else set())
                uvs = {r["user"]} if r["user"] else set()
                if r.get("ln") and (not r["user"] or raw(r["user"]) != raw(api["name"])):
                    uvs |= self.user_line_variants(img, r["ln"])
                    if not r["user"]:   # baris @username dibuat dari posisi nama → coba juga kotak sedikit lebih tinggi
                        b = r["ln"]
                        uvs |= self.user_line_variants(img, (b[0], b[1], b[2], b[3], b[4] + (b[4] - b[2]) * 0.4))
                uvs = {cl(v) for v in uvs}
                if any(norm(n) == norm(api.get("displayName") or "") for n in nvs) and any(raw(v) == raw(api["name"]) or norm(v) == norm(api["name"]) for v in uvs):
                    self.log(f"cocok dengan data server Roblox: @{api['name']} / {api.get('displayName')} (terbaca {sorted(uvs)[:3]})")
                    return dict(r, user=api["name"], nick=api.get("displayName") or r["nick"])
        cands = [r for r in rows if r["user"] and (norm(r["user"]) == norm(u) or dist(u, r["user"]) <= 2)]
        exact = []
        for r in cands:
            # data asli dari server Roblox: username ini ADA dan display name-nya X → baris dengan display name X
            # yang username-nya hanya beda 1-2 huruf karena salah baca layar = akun yang sama
            if isinstance(api, dict) and api.get("displayName") and norm(r["nick"]) == norm(api["displayName"]) and dist(u, r["user"]) <= 2:
                self.log(f"@{r['user']} ≈ @{api['name']} & display name '{r['nick']}' sama dengan data server Roblox → akun yang benar")
                r["user"] = api["name"]
                exact.append(r)
                continue
            if raw(r["user"]) == raw(u):
                exact.append(r)
                continue
            img = getattr(self, "_rows_img", None)
            if img is not None and r.get("ln"):
                vs = self.user_line_variants(img, r["ln"])
                self.log(f"baca ulang @{r['user']} → {sorted(vs)}")
                hit_v = next((v for v in vs if raw(v) == raw(u)), None)
                if hit_v:
                    r["user"] = hit_v
                    exact.append(r)
        if not exact:
            if cands:
                self.log(f"@{cands[0]['user']} mirip @{u} tapi TIDAK persis sama → tidak dipakai")
            return None
        hit = next((r for r in exact if not d or norm(r["nick"]) == norm(d)), None)
        if hit:
            return hit
        # Username Roblox itu unik. Server Roblox sudah memastikan @username ini ADA dan display name-nya = pesanan,
        # jadi baris dengan @username persis = akun yang benar walau display name di layar tidak terbaca
        # (huruf Jepang/Korea/emoji tidak bisa dibaca OCR, mis. "ノバン")
        if isinstance(api, dict) and api.get("name"):
            ok = [r for r in exact if raw(r["user"]) == raw(api["name"])]
            if len(ok) == 1:
                self.log(f"@{api['name']} persis sama & sudah dicek ke server Roblox (display '{api.get('displayName')}') → akun yang benar (display di layar terbaca '{ok[0]['nick']}')")
                return dict(ok[0], user=api["name"], nick=api.get("displayName") or ok[0]["nick"])
        if not d and len(exact) == 1:
            return exact[0]
        # ATURAN KETAT: username DAN display name harus sama. Display name beda → bukan akun pembeli (contoh: @hawky ≠ @YeonjunRenjun23 "Hawky")
        self.log(f"@{u} ada, tapi display name di layar ({', '.join(r['nick'] for r in exact)}) ≠ {d} → tidak dipakai")
        return None

    def prepare(self, account, uname, disp, amount):
        t0 = time.time()
        self.ensure_home()
        account, bal = self.ensure_account(account)
        self.log(f"akun siap ({time.time() - t0:.0f} dtk)")
        self.account = account
        if bal is not None and bal < amount:
            # angka di menu bisa salah baca (mis. "2,199" terbaca "99") → pastikan lewat halaman Robux sebelum menyatakan kurang
            try:
                pb = self.robux_page_balance()
            except Exception as e:
                pb = None
                self.log(f"cek ulang saldo lewat halaman Robux gagal: {e}")
            self.ensure_home()
            if pb is not None and pb >= amount:
                self.log(f"saldo menu terbaca {bal}, halaman Robux {pb} → pakai {pb}")
                bal = pb
            else:
                bal = pb if pb is not None else bal
                self.balance = bal
                self.screen("saldo")
                raise Fail("saldo_kurang", f"Saldo {account} {bal} Robux, kurang dari {amount}")
        # cek ke server Roblox dulu (data persis, tanpa baca layar): username DAN display name harus cocok.
        # Kalau pembeli menulisnya terbalik, akun dengan username = display name pesanan & display name = username pesanan
        # yang dipakai — tetap harus sama keduanya.
        t = resolve_target(uname, disp, accept_user=getattr(self, "accept_user", False))
        self._api_user = t
        self.log(f"server Roblox: tujuan @{t['name']} (display {t.get('displayName')})" + (" — username & display name di pesanan TERBALIK" if t.get("swapped") else ""))
        uname, disp = t["name"], t.get("displayName") or disp
        self.open_send_panel()
        # saldo di menu profil bisa basi → cek saldo terbaru di judul panel Kirim Robux sebelum mencari
        img0, _ = self.screen()
        ls0 = self.lines(img0, (0, 0.45))
        pb0 = self.panel_balance(ls0)

        if pb0 is not None:
            self.balance = pb0
            if pb0 < amount:
                # angka panel sering salah baca (mis. "2,100" terbaca "200" / "2") → cek ulang angka besar di atas panel,
                # lalu halaman Robux (dimuat langsung dari server) sebelum menyatakan saldo kurang
                # halaman Robux = angka dari server (paling bisa dipercaya); OCR khusus angka hanya cadangan kalau halaman gagal
                try:
                    pg = self.robux_page_balance()
                except Exception as e:
                    pg = None
                    self.log(f"cek ulang saldo lewat halaman Robux gagal: {e}")
                if pg is None:
                    pd0 = self.panel_digits(img0, ls0)
                    pg = pd0 if pd0 is not None else pb0
                top = pg
                if top >= amount:
                    self.log(f"saldo panel terbaca {pb0}, dicek ulang {top} → pakai {top}")
                    self.balance = top
                    self.ensure_home()          # dari halaman Paket Robux kembali ke beranda dulu, baru buka panel Kirim
                    self.open_send_panel()
                if top < amount:
                    self.balance = top
                    self.screen("saldo")
                    raise Fail("saldo_kurang", f"Saldo {account} {top} Robux (dari panel Kirim Robux), kurang dari {amount}")
                if top != pb0:
                    self.log(f"saldo panel terbaca {pb0} → dibaca ulang {top}")
                self.balance = top
        hit = None
        # cari pakai username dulu; kalau tidak muncul, username tanpa huruf pertama (trik: "adila_putry" memunculkan
        # @Nadila_Putry di daftar), lalu display name. Pilihan akun tetap harus cocok aturan pick_row (username persis dsb.)
        # urutan: username lengkap → tanpa huruf terakhir (mis. "KokoAldrichNi" memunculkan @KokoAldrichNih) → tanpa huruf pertama → display name
        qs = [uname] + ([uname[:-1], uname[1:]] if len(uname) > 4 else []) + [disp]
        for q in dict.fromkeys(q for q in qs if q):
            if not q:
                continue
            rows = self.search_rows(q)
            # coba juga kalau pembeli menulis username & display name kebalik
            hit = self.pick_row(rows, uname, disp)   # username wajib sama; tidak ada lagi tebakan "tertukar"
            if hit:
                self.to_user, self.to_nick = hit["user"], hit["nick"]
                self.screen("hasil_cari")
                self.tap(hit["x"], hit["y"], 1.5)
                break
        if not hit:
            self.screen("tidak_ketemu")
            raise Fail("tidak_ketemu", f"Tidak ada pengguna yang @username & nickname-nya cocok ({uname} / {disp})")
        swapped = not (norm(hit["user"]) == norm(uname) or ukey(hit["user"]) == ukey(uname) or similar(uname, hit["user"])
                       or (len(ukey(hit["user"])) >= 6 and ukey(uname).startswith(ukey(hit["user"]))))
        self.vs.input_text(self.pad, str(amount))
        time.sleep(0.6)
        self.sh("input keyevent KEYCODE_BACK")  # tutup keyboard
        time.sleep(0.8)
        img, _ = self.screen()
        ls = self.lines(img)
        if not self.amount_visible(img, ls, amount):
            self.screen("jumlah")
            raise Fail("gagal", f"Jumlah {amount} tidak terlihat di layar")
        b = self.find(ls, ["Lanjutkan", "Continue"], region=(0.5, 1))
        bb = (b[1], b[2], b[3], b[4]) if b else self.blue_button(img, 0.6)
        if not bb:
            self.screen("jumlah")
            raise Fail("gagal", "Tombol Lanjutkan tidak terlihat")
        self.tap((bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2, 1.2)   # Lanjutkan → layar konfirmasi (belum mengirim)
        pen = None
        for _ in range(5):
            pen, img, ls = self.confirm_screen(amount, [uname])
            if pen:
                break
            time.sleep(0.8)
        if not pen:
            img2, _ = self.screen("gagal_konfirmasi")
            ls2 = self.lines(img2)
            if self.find(ls2, LIMIT_WORDS):
                # popup batas harian muncul sebelum tombol Kirim → aman, Robux belum keluar
                raise Fail("akun_limit", f"Akun {account} melampaui batas harian kirim Robux (popup Roblox)")
            if self.find(ls2, ["untuk menyelesaikan transaksi", "to complete this transaction", "Beli Robux", "Buy Robux"]) or \
               any(re.search(r"(beli|buy)\s+\d", l[0], re.I) for l in ls2):
                # Roblox minta "Beli N Robux" = saldo akun tidak cukup → pindah akun lain (bukan diulang di akun ini)
                pb = self.panel_balance(ls2)
                if pb is not None:
                    self.balance = pb
                raise Fail("saldo_kurang", f"Saldo {account} tidak cukup untuk {amount} Robux (Roblox minta beli Robux)" + (f" — saldo {pb}" if pb is not None else ""))
            raise Fail("gagal", "Layar konfirmasi kirim tidak muncul")
        self.screen("konfirmasi")
        pb = self.panel_balance(ls)
        note = " (username & display name di pesanan tertukar)" if swapped else ""
        return {"state": "siap", "msg": f"Siap kirim {amount} Robux ke {hit['nick']} (@{hit['user']}){note}",
                "balance": pb if pb is not None else bal, "account": account, "nick": hit["nick"], "user": hit["user"]}

    def bukti(self, img, lines, key_line):
        """Potong dialog hasil (judul Kirim Robux sampai tombol OK) seperti screenshot untuk pembeli."""
        sx, sy = img.width / self.w, img.height / self.h
        top = [l for l in lines if l[2] < key_line[2] and norm("robux") in norm(l[0])]
        ok = [l for l in lines if l[2] > key_line[2] and norm(l[0]) in ("ok", "oke")]
        if not ok:
            bb = self.blue_button(img, key_line[4] / self.h)
            if bb:
                ok = [("OK", *bb)]
        y1 = (top[-1][2] - 30) if top else key_line[2] - self.h * 0.15
        y2 = (ok[0][4] + 30) if ok else key_line[4] + self.h * 0.12
        crop = img.crop((0, max(0, int(y1 * sy)), img.width, min(img.height, int(y2 * sy))))
        path = os.path.join(self.dir, f"{self.prefix}{len(self.shots) + 1:02d}_bukti.jpg")
        crop.save(path, quality=88)
        self.shots.append(os.path.basename(path))
        return os.path.basename(path), ok[0] if ok else None

    def result_screen(self, timeout=20):
        """Tunggu dialog hasil kirim → ('sukses'|'tertahan'|None, img, lines, baris kunci). Tidak menekan apa pun."""
        end = time.time() + timeout
        img = ls = None
        while time.time() < end:
            img, _ = self.screen()
            ls = self.lines(img)
            for kind, words in (("batas", LIMIT_WORDS), ("tidak_terkirim", NOTSENT_WORDS), ("tertahan", HOLD_WORDS), ("sukses", SUCCESS_WORDS)):
                hit = next((l for l in ls for w in words if norm(w) in norm(l[0]) and (kind != "sukses" or re.search(r"\d", l[0]))), None)
                if hit:
                    return kind, img, ls, hit
            time.sleep(0.6)
        return None, img, ls, None

    def send(self, amount, balance_before):
        pen, img, ls = self.confirm_screen(amount)
        if not pen:
            self.screen("layar_berubah")
            raise Fail("gagal", "Layar konfirmasi kirim sudah berubah — siapkan ulang pesanan ini")
        before = self.panel_balance(ls)
        if before is None:
            before = balance_before
        self.bal_before = before
        k = next((l for l in ls if l[2] > pen[2] and self.has_words(l[0], "Kirim") and not self.has_words(l[0], "Kirim Robux")), None)
        if not k:
            bb = self.blue_button(img, pen[4] / self.h) if hasattr(self, "blue_button") else None
            k = ("Kirim", *bb) if bb else None
        if not k:
            self.screen("gagal_tombol_kirim")
            raise Fail("gagal", "Tombol Kirim di layar konfirmasi tidak terlihat")
        # tombol Kirim ada di kiri, Edit di kanan → tekan sisi kiri tombol biru
        x = k[1] + (k[3] - k[1]) * (0.5 if k[0] == "Kirim" and (k[3] - k[1]) < self.w * 0.6 else 0.25)
        self.check_cancel(force=True)   # cek terakhir sebelum Kirim
        self.sent_tapped = True   # sejak titik ini Robux mungkin sudah terkirim → jangan diulang otomatis
        self.tap(x, (k[2] + k[4]) / 2, 1.2)
        kind, img, ls, key = self.result_screen()
        img2, _ = self.screen("setelah_kirim")
        try:   # simpan teks yang tampil di layar (pesan error/limit dari Roblox) untuk dicatat
            self.last_text = " · ".join(l[0] for l in self.lines(img2, (0.2, 0.85)) if len(l[0]) > 3)[:220]
        except Exception:
            self.last_text = ""
        after = self.panel_balance(ls) if ls else None
        # dialog sukses muncul, tapi saldo di pojok biasanya baru berkurang beberapa detik kemudian →
        # tunggu (maks ±10 dtk) sampai saldo berkurang, baru ambil screenshot bukti supaya di SS saldonya sudah turun
        if kind == "sukses" and before is not None and after != before - amount:
            end = time.time() + 10
            while time.time() < end:
                time.sleep(2)   # cek tiap 2 dtk; begitu saldo turun langsung lanjut
                img3, _ = self.screen()
                ls3 = self.lines(img3)
                key3 = next((l for l in ls3 for w in SUCCESS_WORDS if norm(w) in norm(l[0]) and re.search(r"\d", l[0])), None)
                if not key3:
                    break   # dialog sudah tertutup → pakai gambar pertama
                a3 = self.panel_balance(ls3)
                img, ls, key = img3, ls3, key3
                if a3 is not None:
                    after = a3
                if after == before - amount:
                    break
        name = None
        if kind == "batas":
            # Robux tidak keluar: tutup popup (OKE) lalu tandai akun limit → dashboard pindah ke akun/HP lain
            self.screen("limit_harian")
            ok = self.find(ls, ["OKE", "OK"])
            if ok:
                self.tap((ok[1] + ok[3]) / 2, (ok[2] + ok[4]) / 2, 1.0)
            else:
                self.sh("input keyevent KEYCODE_BACK")
            self.daily_limit = True
            raise Fail("akun_limit", f"Akun {self.account or ''} melampaui batas harian kirim Robux (popup Roblox){bal_txt0(before, after)}")
        if kind == "tidak_terkirim" and (after is None or before is None or after == before):
            # popup Roblox: "Something went wrong and the Robux were not sent" → Robux TIDAK keluar, aman diulang
            self.screen("roblox_tidak_terkirim")
            self.sh("input keyevent KEYCODE_BACK")
            raise Fail("gagal", f"Roblox: Robux TIDAK terkirim (\"{key[0][:60]}\") — aman dikirim ulang{bal_txt0(before, after)}", {"retry": True})
        if key:
            name, ok = self.bukti(img, ls, key)
            if ok:
                self.tap((ok[1] + ok[3]) / 2, (ok[2] + ok[4]) / 2, 1.5)
            else:
                self.sh("input keyevent KEYCODE_BACK")
        bal_txt = f" · saldo {before} → {after}" if before is not None and after is not None else ""
        if kind == "tertahan":
            return {"state": "tertahan", "msg": f"Penerima tidak bisa menerima: {key[0]}{bal_txt}", "bukti": name, "balance": after if after is not None else before}
        dropped = before is not None and after is not None and after == before - amount
        # dialog "Kamu mengirim 400 Robux" dengan jumlah yang sama = bukti terkirim, walau saldo di pojok
        # belum diperbarui Roblox (sering masih angka lama saat dialog muncul)
        sent_amt = kind == "sukses" and key and int(re.sub(r"\D", "", key[0]) or 0) == int(amount)
        if sent_amt and not dropped:
            # saldo belum turun di layar → cek ulang saldo akun otomatis (halaman Robux memuat saldo terbaru dari server)
            try:
                real = self.robux_page_balance()
            except Exception as e:
                self.log(f"cek ulang saldo gagal: {e}")
                real = None
            self.log(f"cek ulang saldo setelah terkirim: sebelum {before}, sekarang {real}")
            if real is not None:
                return {"state": "terkirim", "msg": f"Terkirim — {key[0]} · dicek ulang: saldo {before} → {real}", "bukti": name, "balance": real}
            return {"state": "terkirim", "msg": f"Terkirim — {key[0]} (saldo belum terbaca, dihitung {before} → {before - amount if before is not None else '?'})", "bukti": name,
                    "balance": before - amount if before is not None else after}
        if kind == "sukses" and (after is None or dropped):
            return {"state": "terkirim", "msg": f"Terkirim — {key[0]}{bal_txt}", "bukti": name, "balance": after if after is not None else (before - amount if before is not None else None)}
        if dropped:
            return {"state": "terkirim", "msg": f"Terkirim (saldo berkurang {amount}){bal_txt}", "bukti": name, "balance": after}
        # saldo di layar tetap → cek ulang saldo akun 1x dari halaman Robux (verify_sent) sebelum dinyatakan Cek manual
        v = self.verify_sent(amount)
        if name:
            v["bukti"] = name
        return v

def bal_txt0(before, after):
    return f" · saldo {before} → {after}" if before is not None and after is not None else ""


def notify(st, files, n=3):
    hook = os.environ.get("DISCORD_WEBHOOK", "")
    if not hook:
        return
    icon = {"siap": "🟡", "terkirim": "✅", "periksa": "⚠️", "tertahan": "⏸️", "saldo": "💰"}.get(st["state"], "❌")
    buyer = f"{st.get('display') or '-'} (@{st.get('user') or '-'})"
    to = f"{st.get('to_nick') or '-'} (@{st.get('to_user')})" if st.get("to_user") else ""
    who = f"\n👤 Pembeli: **{buyer}**" + (f" · dikirim ke: **{to}**" if to and to.lower() != buyer.lower() else "")
    content = f"{icon} **{st['order']}** · {st.get('robux')} Robux · akun {st.get('account')}{who if st.get('user') else ''}\n{st['msg']}"
    try:
        fs = {f"f{i}": (os.path.basename(p), open(p, "rb"), "image/jpeg") for i, p in enumerate(files[-n:])}
        requests.post(hook, data={"content": content[:1900]}, files=fs or None, timeout=30)
    except Exception as e:
        print("discord gagal:", e)


def run_job(job, vs=None, allow_send=None):
    """Jalankan satu pekerjaan (dict: action, order, pad, account, user, display, amount, balance, nonce, known)
    → (status dict, daftar path file). Dipakai workflow sekali-jalan dan worker."""
    g = lambda k: str(job.get(k) or "")
    order = re.sub(r"[^\w-]", "", g("order"))[:80] or "tanpa-id"
    amount = int(re.sub(r"\D", "", g("amount")) or 0)
    action = g("action")
    st = {"order": order, "action": action, "nonce": g("nonce"), "pad": g("pad"), "account": g("account"),
          "robux": amount, "user": g("user"), "display": g("display")}
    rb = None
    try:
        if amount <= 0:
            raise Fail("gagal", "Jumlah Robux tidak valid")
        vs = vs or VSPhone(provider=g("provider") or "vsphone")
        rb = Robux(vs, g("pad"), order, prefix=action + "_")
        rb.known = [k.strip() for k in g("known").split(",") if k.strip()]
        rb.cancel_check = job.get("_cancel")
        rb.accept_user = bool(job.get("confirmUser"))   # tim sudah konfirmasi: username benar walau display name beda
        if action == "prepare":
            st.update(rb.prepare(g("account"), g("user"), g("display"), amount))
        elif action == "auto":  # siapkan lalu langsung kirim dalam satu kali jalan (mode Mulai)
            st.update(rb.prepare(g("account"), g("user"), g("display"), amount))
            if st["state"] == "siap":
                if allow_send is not None and not allow_send():
                    st["msg"] += " · mode Stop: menunggu klik Kirim"
                else:
                    st.update(rb.send(amount, st.get("balance")))
        elif action == "dump":  # bantu pemetaan: simpan struktur UI (uiautomator) + screenshot
            xml = rb.sh('uiautomator dump /sdcard/u.xml >/dev/null 2>&1; echo NODES $(grep -o \'<node\' /sdcard/u.xml | wc -l); grep -o \'text="[^"]*[^"]"\' /sdcard/u.xml | head -40; grep -o \'content-desc="[^"]*[^"]"\' /sdcard/u.xml | head -40; grep -o \'class="[^"]*"\' /sdcard/u.xml | sort | uniq -c', 90)
            with open(os.path.join(rb.dir, "ui.xml"), "w") as f:
                f.write(xml)
            rb.shots.append("ui.xml")
            rb.screen("layar")
            st.update(state="dump", msg=f"UI dump {len(xml)} karakter, {xml.count('<node')} elemen")
        elif action == "saldo_all":
            # cek saldo terbaru tiap akun di HP ini (beralih akun → beranda → logo Robux)
            # Tiap akun: BERALIH dulu ke akun itu (data akun dimuat ulang) → baca saldo di menu ☰ + screenshot.
            # Akun yang sedang aktif dicek paling akhir supaya juga dibaca tepat setelah beralih.
            res = {}
            accs = [a.strip() for a in g("accounts").split(",") if a.strip()]
            rb.ensure_home()
            cur, _, _, _ = rb.menu_info()
            rb.close_menu()
            if len(accs) > 1:
                accs = [a for a in accs if not rb.same_account(cur, a)] + [a for a in accs if rb.same_account(cur, a)]
            for acc in accs:
                try:
                    rb.ensure_home()
                    uname, bal, img, ls = rb.menu_info()
                    if not rb.same_account(uname, acc) or len(accs) == 1:
                        if rb.same_account(uname, acc) or (len(accs) == 1 and (not uname or similar(uname, acc))):
                            # cuma 1 akun (atau nama di menu salah baca): baca lewat halaman Robux (dimuat dari server), tanpa beralih
                            rb.close_menu()
                            res[acc] = rb.robux_page_balance()
                            continue
                        rb.switch_account(acc)
                        rb.ensure_home()
                        uname, bal, img, ls = rb.menu_info_sure()
                    if not rb.same_account(uname, acc) and not rb.ocr_match(uname, acc):
                        raise Fail("akun_salah", f"setelah beralih, HP login sebagai @{uname}" if uname else "beralih ke akun ini gagal (mungkin 'Signed out' / perlu login ulang di HP)")
                    rb.screen(f"saldo_{acc}")
                    rb.close_menu()
                    if bal is None:
                        raise Fail("gagal", "saldo di menu tidak terbaca")
                    res[acc] = bal
                except Exception as e:
                    res[acc] = f"gagal: {e}"[:120]
                    try:
                        rb.close_menu()
                    except Exception:
                        pass
            # rekap di akhir pesan: saldo hasil cek + sisa limit (limit dihitung dashboard dari catatan Sales, dikirim lewat "limits")
            lim = {}
            for part in g("limits").split(","):
                if ":" in part:
                    k, v = part.rsplit(":", 1)
                    lim[k.strip().lower().lstrip("@")] = v.strip()
            fmt = lambda v: f"{int(v):,}".replace(",", ".") if str(v).lstrip("-").isdigit() else str(v)
            rekap = "\n".join(f"• {k} · saldo {fmt(v) if isinstance(v, int) else 'gagal dibaca'} · limit {fmt(lim.get(k.lower().lstrip('@'), '?'))}" for k, v in res.items())
            st.update(state="saldo", balances=res, msg="Cek saldo: " + ", ".join(f"{k} {v}" for k, v in res.items()) + "\n\n📊 **Rekap**\n" + rekap)
        elif action == "saldo":  # tes: baca saldo lewat logo Robux di beranda
            bal = rb.robux_page_balance()
            st.update(state="dump", msg=f"Saldo terbaca dari halaman Robux: {bal}", balance=bal)
        elif action == "send":
            st.update(rb.send(amount, int(g("balance")) if g("balance").isdigit() else None))
        else:
            raise Fail("gagal", f"Aksi tidak dikenal: {action}")
    except Fail as e:
        st.update(state=e.state, msg=e.msg, **(getattr(e, "extra", None) or {}))
        if rb is not None and getattr(rb, "account", ""):
            st["account"] = rb.account
        if rb is not None and getattr(rb, "balance", None) is not None:
            st["balance"] = rb.balance
    except Exception as e:  # error API / jaringan
        st.update(state="gagal", msg=f"Error: {e}")
    tapped = rb is not None and getattr(rb, "sent_tapped", False)
    if tapped and st.get("state") not in ("terkirim", "tertahan", "periksa") and "retry" not in st:
        # error setelah tombol Kirim ditekan → cek saldo terbaru: berkurang = terkirim, tetap = gagal (aman diulang)
        try:
            v = rb.verify_sent(amount)
            if getattr(rb, "daily_limit", False) and (v.get("same") or v.get("state") == "periksa" and v.get("balance") is None):
                # popup batas harian akun KITA + saldo tidak berkurang → tetap "akun_limit" (pindah akun/HP lain)
                if v.get("balance") is not None:
                    st["balance"] = v["balance"]
            else:
                v.pop("same", None)
                st.update(v)
        except Exception as e:
            st.update(state="periksa", msg=f"Error setelah Kirim & cek saldo gagal: {e} — cek manual")
    # boleh diulang otomatis kalau gagal sebelum Kirim ditekan, atau saldo terbukti tidak berkurang
    st["retry"] = st.get("state") == "gagal" and (not tapped or bool(st.get("retry")))
    if rb is not None and getattr(rb, "to_user", None):
        st["to_user"], st["to_nick"] = rb.to_user, getattr(rb, "to_nick", "")
    st["shots"] = rb.shots if rb else []
    st["at"] = datetime.now(timezone.utc).isoformat()
    d = os.path.join("out", "status", order)
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, "status.json"), "w") as f:
        json.dump(st, f, ensure_ascii=False, indent=1)
    print(json.dumps(st, ensure_ascii=False), flush=True)
    files = [os.path.join(d, x) for x in st["shots"]]
    if st.get("state") == "tidak_ketemu":
        # username tidak cocok: dashboard mencari ulang (sampai 3x) → Discord hanya di percobaan terakhir,
        # dengan screenshot daftar akun yang keluar di tiap pencarian (cari_<kata>)
        if job.get("nkFinal", True):
            cari = [f for f in files if re.search(r"_\d+_cari_", os.path.basename(f))]
            if job.get("nk"):
                st["msg"] += f" (sudah dicari {int(job.get('nk') or 0) + 1}x)"
            notify(st, cari or files, n=6)
        else:
            print("username tidak cocok, akan dicari ulang dashboard — Discord menunggu percobaan terakhir", flush=True)
    else:
        notify(st, files)
    return st, files + [os.path.join(d, "status.json")]


def main():
    ap = argparse.ArgumentParser()
    for a in ("action", "order", "pad", "account", "user", "display", "amount", "balance", "nonce", "provider", "known"):
        ap.add_argument("--" + a, default="")
    run_job(vars(ap.parse_args()))


if __name__ == "__main__":
    main()
