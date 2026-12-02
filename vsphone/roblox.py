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
from PIL import Image

from client import VSPhone

PKG = "com.roblox.client"
# posisi relatif (0..1) dari layar HP, hasil pemetaan HP 2
REL = {
    "robux_icon": (0.802, 0.067),   # ikon Robux (segi enam) di beranda
    "kirim_btn": (0.861, 0.067),    # tombol "Kirim" di halaman Paket Robux
    "search": (0.498, 0.216),       # kolom Cari di panel Kirim Robux
    "close_panel": (0.923, 0.149),  # tombol X panel Kirim Robux
}
CONFIRM_WORDS = ["kirim", "konfirmasi", "send", "confirm", "ya", "lanjutkan", "continue"]
# layar hasil (contoh asli: "You sent 1,000 Robux" / "This user can't receive this amount right now…")
SUCCESS_WORDS = ["you sent", "kamu mengirim", "anda mengirim", "terkirim", "berhasil mengirim", "sent"]
HOLD_WORDS = ["can't receive", "cant receive", "cannot receive", "try sending less", "try again later", "tidak dapat menerima",
              "tidak bisa menerima", "coba kirim lebih sedikit", "coba lagi nanti", "tertunda", "ditahan", "pending"]


class Fail(Exception):
    def __init__(self, state, msg):
        super().__init__(msg)
        self.state, self.msg = state, msg


def norm(s):
    s = (s or "").strip().lower().lstrip("@").strip()
    s = re.sub(r"\s+", "", s)
    # huruf/angka yang sering tertukar oleh OCR disamakan di kedua sisi
    return s.translate(str.maketrans({"0": "o", "1": "l", "i": "l", "|": "l", "5": "s", "8": "b"}))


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
        size = self.sh("wm size")
        m = re.search(r"Override size: (\d+)x(\d+)", size) or re.search(r"(\d+)x(\d+)", size)
        self.w, self.h = (int(m.group(1)), int(m.group(2))) if m else (720, 1560)
        self.log(f"layar {self.w}x{self.h}")

    # ---------- dasar ----------
    def sh(self, cmd, timeout=120):
        return self.vs.shell(self.pad, cmd, timeout)

    def tap(self, x, y, wait=1.8):
        self.sh(f"input tap {int(x)} {int(y)}")
        time.sleep(wait)

    def tap_rel(self, key, wait=1.8):
        rx, ry = REL[key]
        self.tap(rx * self.w, ry * self.h, wait)

    def screen(self, name=None):
        """Screenshot → (PIL image, path). Disimpan kalau diberi nama."""
        url = self.vs.screenshot_url(self.pad, quality=70)
        raw = requests.get(url, timeout=60).content
        path = None
        if name:
            path = os.path.join(self.dir, f"{self.prefix}{len(self.shots) + 1:02d}_{name}.jpg")
            with open(path, "wb") as f:
                f.write(raw)
            self.shots.append(os.path.basename(path))
        from io import BytesIO
        return Image.open(BytesIO(raw)).convert("RGB"), path

    def lines(self, img):
        """OCR → daftar baris (teks, x1, y1, x2, y2) dalam koordinat layar HP."""
        sx, sy = self.w / img.width, self.h / img.height
        big = img.resize((img.width * 2, img.height * 2))
        d = pytesseract.image_to_data(big, lang="eng", config="--psm 11", output_type=pytesseract.Output.DICT)
        groups = {}
        for i, t in enumerate(d["text"]):
            t = (t or "").strip()
            if not t or float(d["conf"][i]) < 30:
                continue
            k = (d["block_num"][i], d["par_num"][i], d["line_num"][i])
            x, y, w, h = d["left"][i] / 2, d["top"][i] / 2, d["width"][i] / 2, d["height"][i] / 2
            g = groups.setdefault(k, [[], x, y, x + w, y + h])
            g[0].append(t)
            g[1], g[2] = min(g[1], x), min(g[2], y)
            g[3], g[4] = max(g[3], x + w), max(g[4], y + h)
        out = [(" ".join(g[0]), g[1] * sx, g[2] * sy, g[3] * sx, g[4] * sy) for g in groups.values()]
        out.sort(key=lambda r: (r[2], r[1]))
        return out

    def lines_scaled(self, crop, frac_h):
        """OCR potongan atas layar (lebar penuh, tinggi frac_h) diperbesar 3x."""
        big = crop.resize((crop.width * 3, crop.height * 3))
        txt = pytesseract.image_to_string(big, lang="eng", config="--psm 6")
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
            ln = self.find(self.lines(img), words, region)
            if ln:
                return ln
            time.sleep(2)
        self.screen(f"gagal_{name}")
        raise Fail("gagal", f"Layar '{words[0]}' tidak muncul ({name})")

    # ---------- langkah ----------
    def open_home(self, account):
        self.log("buka Roblox dari awal")
        self.vs.stop_app(self.pad, PKG)
        time.sleep(2)
        self.vs.start_app(self.pad, PKG)
        time.sleep(8)
        end = time.time() + 45
        while time.time() < end:
            img, _ = self.screen()
            ls = self.lines(img)
            top = [l for l in ls if l[2] < self.h * 0.3]
            # nama akun dibaca ulang dari potongan atas layar yang diperbesar (OCR lebih akurat)
            crop = img.crop((0, 0, img.width, int(img.height * 0.3)))
            top += [l for l in self.lines_scaled(crop, 0.3)]
            if account and any(similar(account, w) for l in top for w in l[0].split()):
                self.log(f"akun di HP: {account}")
                return account
            if self.find(ls, ["Teman", "Beranda", "Friends", "Home"]):
                if not account:  # akun tidak ditentukan → baca akun yang sedang login
                    self.img = img
                    found = self.detect_account(ls, crop)
                    if found:
                        self.log(f"akun terdeteksi: {found}")
                        return found
                    self.screen("akun_tidak_terbaca")
                    raise Fail("gagal", "Nama akun yang login di HP tidak terbaca")
                names = ", ".join(l[0] for l in top[:6])
                self.screen("akun_salah")
                raise Fail("akun_salah", f"HP ini bukan login akun {account} (terbaca: {names})")
            time.sleep(3)
        self.screen("gagal_beranda")
        raise Fail("gagal", "Beranda Roblox tidak terbuka")

    SKIP_NAMES = {"roblox", "teman", "friends", "beranda", "home", "singtel", "telkomsel", "indosat", "xl", "tambah", "bagikan"}

    def detect_account(self, ls, crop):
        """Nama akun di beranda: baris di atas tulisan 'Teman' (di samping foto profil)."""
        teman = self.find(ls, ["Teman", "Friends"])
        band = [l for l in ls if self.h * 0.05 < l[2] < (teman[2] if teman else self.h * 0.2)]
        texts = []
        for l in band[::-1][:3]:  # baca ulang baris nama dengan perbesaran 4x (angka 6/1/3 sering tertukar)
            x1, y1, x2, y2 = [int(v) for v in (l[1] - 8, l[2] - 8, l[3] + 8, l[4] + 8)]
            sx, sy = self.img.width / self.w, self.img.height / self.h
            part = self.img.crop((max(0, int(x1 * sx)), max(0, int(y1 * sy)), int(x2 * sx), int(y2 * sy)))
            part = part.convert("L").resize((part.width * 4, part.height * 4))
            texts.append(pytesseract.image_to_string(part, lang="eng", config="--psm 7 -c tessedit_char_whitelist=ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_").strip())
            texts.append(l[0])
        texts += [x[0] for x in self.lines_scaled(crop, 0.3)]
        cands = []
        for t in texts:
            for w in re.findall(r"[A-Za-z0-9_]{3,20}", t):
                if w.lower() not in self.SKIP_NAMES and not w.isdigit() and re.search(r"[A-Za-z]", w):
                    cands.append(w)
        # utamakan yang mirip username (ada angka/underscore), lalu cocokkan dengan daftar akun kalau ada
        cands.sort(key=lambda w: 0 if re.search(r"\d|_", w) else 1)
        for c in cands:  # samakan dengan nama di tab Akun dashboard (OCR bisa salah 1 huruf)
            k = next((k for k in self.known if similar(k, c)), None)
            if k:
                return k
        return cands[0] if cands else ""

    def read_balance(self):
        """Buka halaman Paket Robux dan baca saldo di kiri atas."""
        self.tap_rel("robux_icon", 3)
        self.wait_for(["Paket Robux", "Robux Packages", "Buy Robux", "Robux"], "paket_robux", region=(0.1, 0.35))
        img, _ = self.screen()
        for ln in self.lines(img):
            if self.h * 0.035 < ln[2] < self.h * 0.1 and ln[1] < self.w * 0.6:  # lewati status bar (jam)
                t = ln[0]
                if len(t) <= 12:  # "◎ 0" sering terbaca "@o"
                    t = re.sub(r"(?<=[\s@©®])[oO]\b|^[oO]$", "0", t)
                m = re.search(r"(\d[\d.,]*)", t)
                if m:
                    bal = int(re.sub(r"[.,]", "", m.group(1)))
                    self.log(f"saldo: {bal}")
                    return bal
        self.screen("gagal_saldo")
        raise Fail("gagal", "Saldo Robux tidak terbaca")

    def search_rows(self, q):
        self.tap_rel("search", 1.2)
        self.sh("input keyevent KEYCODE_MOVE_END; for i in $(seq 40); do input keyevent KEYCODE_DEL; done")
        self.vs.input_text(self.pad, q)
        time.sleep(4)
        img, _ = self.screen()
        ls = self.lines(img)
        box = self.find(ls, [q], region=(0.14, 0.3)) or any(l[0].strip().startswith("@") for l in ls if l[2] > self.h * 0.25)
        if not box:  # ketikan tersendat → ulangi sekali
            self.log("isi kolom cari tidak sesuai, ulangi")
            self.sh("input keyevent KEYCODE_MOVE_END; for i in $(seq 40); do input keyevent KEYCODE_DEL; done")
            self.vs.input_text(self.pad, q)
            time.sleep(4)
            img, _ = self.screen()
            ls = self.lines(img)
        rows = []
        for i, ln in enumerate(ls):
            if ln[0].strip().startswith("@") and ln[2] > self.h * 0.25:
                above = [p for p in ls[:i] if 0 < ln[2] - p[2] < self.h * 0.05 and abs(p[1] - ln[1]) < self.w * 0.08]
                nick = above[-1] if above else None
                clean = lambda t: re.sub(r"[^\w. ]", " ", t or "").split()
                nw = clean(nick[0]) if nick else []
                uw = clean(ln[0].strip()[1:])
                rows.append({"nick": " ".join(w for w in nw if len(w) > 1 or w.isalnum()), "user": uw[0] if uw else "",
                             "x": (ln[1] + ln[3]) / 2, "y": ((nick[2] if nick else ln[2]) + ln[4]) / 2})
        self.log(f"hasil cari '{q}': " + "; ".join(f"{r['nick']} @{r['user']}" for r in rows[:6]))
        return rows

    def prepare(self, account, uname, disp, amount):
        account = self.open_home(account)
        self.account = account
        bal = self.read_balance()
        if bal < amount:
            self.screen("saldo")
            self.balance = bal
            raise Fail("saldo_kurang", f"Saldo {account} {bal} Robux, kurang dari {amount}")
        img, _ = self.screen()
        btn = next((l for l in self.lines(img) if l[2] < self.h * 0.12 and l[1] > self.w * 0.5
                    and re.search(r"kirim|send", l[0], re.I)), None)
        if btn:
            self.tap((btn[1] + btn[3]) / 2, (btn[2] + btn[4]) / 2, 3)
        else:
            self.tap_rel("kirim_btn", 3)
        self.wait_for(["Kirim Robux", "Send Robux"], "panel_kirim", region=(0.05, 0.4))
        tried = []
        for u, d in ((uname, disp), (disp, uname)):  # coba juga kalau pembeli menulis kebalik
            if not u or (u, d) in tried:
                continue
            tried.append((u, d))
            rows = self.search_rows(u)
            hit = next((r for r in rows if norm(r["user"]) == norm(u) and (not d or norm(r["nick"]) == norm(d))), None)
            if hit:
                self.screen("hasil_cari")
                self.tap(hit["x"], hit["y"], 3)
                swapped = u != uname
                break
        else:
            self.screen("tidak_ketemu")
            raise Fail("tidak_ketemu", f"Tidak ada pengguna yang @username & nickname-nya cocok ({uname} / {disp})")
        self.vs.input_text(self.pad, str(amount))
        time.sleep(2)
        self.sh("input keyevent KEYCODE_BACK")  # tutup keyboard
        time.sleep(2)
        img, _ = self.screen("jumlah")
        ls = self.lines(img)
        amt_ok = any(re.sub(r"\D", "", l[0]) == str(amount) for l in ls)
        if not amt_ok:
            raise Fail("gagal", f"Jumlah {amount} tidak terlihat di layar")
        if not (self.find(ls, ["Lanjutkan", "Continue"], region=(0.5, 1)) or self.blue_button(img, 0.6)):
            raise Fail("gagal", "Tombol Lanjutkan tidak terlihat")
        note = " (username & display name di pesanan tertukar)" if swapped else ""
        return {"state": "siap", "msg": f"Siap kirim {amount} Robux ke {hit['nick']} (@{hit['user']}){note}",
                "balance": bal, "account": account, "nick": hit["nick"], "user": hit["user"]}

    def bukti(self, img, lines, key_line):
        """Potong dialog hasil (judul Send/Kirim Robux sampai tombol OK) seperti screenshot untuk pembeli."""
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
        """Tunggu dialog hasil kirim → ('sukses'|'tertahan'|None, img, lines, baris kunci)."""
        end = time.time() + timeout
        while time.time() < end:
            img, _ = self.screen()
            ls = self.lines(img)
            for kind, words in (("tertahan", HOLD_WORDS), ("sukses", SUCCESS_WORDS)):
                hit = next((l for l in ls for w in words if norm(w) in norm(l[0])), None)
                if hit:
                    return kind, img, ls, hit
            c = self.find(ls, CONFIRM_WORDS, region=(0.45, 1))
            if c:  # tombol konfirmasi tambahan
                self.tap((c[1] + c[3]) / 2, (c[2] + c[4]) / 2, 3)
            else:
                time.sleep(2)
        return None, None, None, None

    def send(self, amount, balance_before):
        img, _ = self.screen()
        ls = self.lines(img)
        btn = self.find(ls, ["Lanjutkan", "Continue"], region=(0.5, 1))
        if not btn:
            bb = self.blue_button(img, 0.6)
            btn = ("Lanjutkan", *bb) if bb else None
        if not btn or not any(re.sub(r"\D", "", l[0]) == str(amount) for l in ls):
            self.screen("layar_berubah")
            raise Fail("gagal", "Layar kirim sudah berubah — siapkan ulang pesanan ini")
        self.tap((btn[1] + btn[3]) / 2, (btn[2] + btn[4]) / 2, 3)
        kind, img, ls, key = self.result_screen()
        self.screen("setelah_kirim")
        if kind:
            name, ok = self.bukti(img, ls, key)
            if ok:  # tutup dialog
                self.tap((ok[1] + ok[3]) / 2, (ok[2] + ok[4]) / 2, 2)
            else:
                self.sh("input keyevent KEYCODE_BACK")
            if kind == "tertahan":
                return {"state": "tertahan", "msg": f"Penerima tidak bisa menerima: {key[0]}", "bukti": name, "balance": balance_before}
            return {"state": "terkirim", "msg": f"Terkirim — {key[0]}", "bukti": name,
                    "balance": balance_before - amount if balance_before is not None else None}
        # dialog hasil tidak terbaca → cek lewat saldo
        self.vs.stop_app(self.pad, PKG)
        time.sleep(2)
        self.vs.start_app(self.pad, PKG)
        time.sleep(10)
        bal = self.read_balance()
        self.screen("saldo_akhir")
        if balance_before is not None and bal == balance_before - amount:
            return {"state": "terkirim", "msg": f"Terkirim {amount} Robux · saldo {balance_before} → {bal} (tanpa screenshot hasil)", "balance": bal}
        if balance_before is not None and bal == balance_before:
            raise Fail("gagal", f"Saldo tidak berubah ({bal}) — Robux belum terkirim")
        return {"state": "periksa", "msg": f"Saldo sekarang {bal} (sebelumnya {balance_before}) — cek manual", "balance": bal}

def notify(st, files):
    hook = os.environ.get("DISCORD_WEBHOOK", "")
    if not hook:
        return
    icon = {"siap": "🟡", "terkirim": "✅", "periksa": "⚠️", "tertahan": "⏸️"}.get(st["state"], "❌")
    content = f"{icon} **{st['order']}** · {st.get('robux')} Robux · akun {st.get('account')}\n{st['msg']}"
    try:
        fs = {f"f{i}": (os.path.basename(p), open(p, "rb"), "image/jpeg") for i, p in enumerate(files[-3:])}
        requests.post(hook, data={"content": content[:1900]}, files=fs or None, timeout=30)
    except Exception as e:
        print("discord gagal:", e)


def main():
    ap = argparse.ArgumentParser()
    for a in ("action", "order", "pad", "account", "user", "display", "amount", "balance", "nonce", "provider", "known"):
        ap.add_argument("--" + a, default="")
    a = ap.parse_args()
    a.order = re.sub(r"[^\w-]", "", a.order)[:80] or "tanpa-id"
    amount = int(re.sub(r"\D", "", a.amount) or 0)
    st = {"order": a.order, "action": a.action, "nonce": a.nonce, "pad": a.pad, "account": a.account,
          "robux": amount, "user": a.user, "display": a.display}
    rb = None
    try:
        if amount <= 0:
            raise Fail("gagal", "Jumlah Robux tidak valid")
        vs = VSPhone(provider=a.provider or "vsphone")
        rb = Robux(vs, a.pad, a.order, prefix=a.action + '_')
        rb.known = [k.strip() for k in a.known.split(',') if k.strip()]
        if a.action == "prepare":
            st.update(rb.prepare(a.account, a.user, a.display, amount))
        elif a.action == "send":
            bal = int(a.balance) if a.balance.strip().isdigit() else None
            st.update(rb.send(amount, bal))
        else:
            raise Fail("gagal", f"Aksi tidak dikenal: {a.action}")
    except Fail as e:
        st.update(state=e.state, msg=e.msg)
        if rb is not None and getattr(rb, "account", ""):
            st["account"] = rb.account
        if rb is not None and getattr(rb, "balance", None) is not None:
            st["balance"] = rb.balance
    except Exception as e:  # error API / jaringan
        st.update(state="gagal", msg=f"Error: {e}")
    st["shots"] = rb.shots if rb else []
    st["at"] = datetime.now(timezone.utc).isoformat()
    d = os.path.join("out", "status", a.order)
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, "status.json"), "w") as f:
        json.dump(st, f, ensure_ascii=False, indent=1)
    print(json.dumps(st, ensure_ascii=False))
    notify(st, [os.path.join(d, s) for s in st["shots"]])


if __name__ == "__main__":
    main()
