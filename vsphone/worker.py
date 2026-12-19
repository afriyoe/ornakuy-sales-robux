"""Robot kirim Robux yang tetap menyala (GitHub Actions, maks. ~5,5 jam) supaya tiap pesanan tidak menunggu
mesin GitHub dinyalakan ulang. Dashboard menaruh pekerjaan di robux-status/queue/<padCode>.json; worker
mengeceknya tiap beberapa detik, menjalankannya, lalu mengunggah status + screenshot ke branch robux-status.
Berhenti sendiri kalau tidak ada pekerjaan selama 40 menit."""
import base64
import json
import os
import sys
import time

import requests

from client import VSPhone
from roblox import run_job, Robux

REPO = os.environ["GITHUB_REPOSITORY"]
H = {"Authorization": "Bearer " + os.environ["GH_TOKEN"], "Accept": "application/vnd.github+json"}
API = f"https://api.github.com/repos/{REPO}/contents/"
BR = "robux-status"
PAD = sys.argv[1]
END = time.time() + 5.4 * 3600
IDLE = 40 * 60


def get(path, etag=None):
    h = dict(H, **({"If-None-Match": etag} if etag else {}))
    r = requests.get(API + path, params={"ref": BR}, headers=h, timeout=30)
    if r.status_code == 304:
        return None, etag
    if r.status_code == 404:
        return {}, r.headers.get("ETag")
    r.raise_for_status()
    return r.json(), r.headers.get("ETag")


def put(path, data, msg):
    for i in range(12):
        cur, _ = get(path)
        body = {"message": msg, "content": base64.b64encode(data).decode(), "branch": BR}
        if cur and cur.get("sha"):
            body["sha"] = cur["sha"]
        r = requests.put(API + path, json=body, headers=H, timeout=60)
        if r.ok:
            return True
        time.sleep(1 + min(i, 5))   # bentrok 409 / sibuk → coba lagi (status pesanan TIDAK boleh hilang)
    print("gagal unggah", path, r.status_code, r.text[:200], flush=True)
    return False


RUN = os.environ.get("GITHUB_RUN_ID", "lokal")

LOCK_TTL = 20 * 60   # detik


def claim(order_id, nonce, force=False, account=""):
    """Kunci pesanan untuk HP ini (lock/<order>.json di branch status). Dibuat secara atomik: GitHub menolak
    membuat file yang sudah ada tanpa sha, jadi dua HP tidak mungkin sama-sama mendapat kunci pesanan yang sama.
    → True kalau HP ini boleh mengerjakan pesanan."""
    path = f"lock/{order_id}.json"
    body = lambda sha=None: dict({"message": f"kunci {order_id}", "branch": BR, "content": base64.b64encode(
        json.dumps({"pad": PAD, "nonce": nonce, "at": int(time.time()), "run": RUN, "account": account}).encode()).decode()}, **({"sha": sha} if sha else {}))
    for _ in range(3):
        r = requests.put(API + path, json=body(), headers=H, timeout=30)   # tanpa sha = hanya berhasil kalau belum ada
        if r.ok:
            return True
        cur, _ = get(path)
        if not cur or not cur.get("content"):
            time.sleep(1)
            continue
        lk = json.loads(base64.b64decode(cur["content"]))
        mine = lk.get("pad") == PAD
        expired = time.time() - int(lk.get("at", 0)) > LOCK_TTL and not lk.get("final")
        if lk.get("final") and not force:
            return False                      # pesanan sudah terkirim/tertahan → tidak boleh dikerjakan lagi
        if lk.get("final") and force:         # Kirim ulang pesanan tertahan (status sudah dicek tertahan sebelum ini)
            r = requests.put(API + path, json=body(cur["sha"]), headers=H, timeout=30)
            if r.ok:
                return True
            time.sleep(1)
            continue
        if mine or expired:
            r = requests.put(API + path, json=body(cur["sha"]), headers=H, timeout=30)
            if r.ok:
                return True
            time.sleep(1)
            continue
        return False                          # sedang dikerjakan HP lain
    return False


def release(order_id, final=False):
    """Selesai: kalau terkirim/tertahan/perlu dicek → kunci permanen (final); kalau gagal → kunci dilepas
    supaya bisa dipindah ke HP/akun lain."""
    path = f"lock/{order_id}.json"
    try:
        cur, _ = get(path)
        if not cur or not cur.get("sha"):
            return
        if final:
            lk = json.loads(base64.b64decode(cur["content"]))
            lk.update(final=True, at=int(time.time()))
            requests.put(API + path, json={"message": f"final {order_id}", "branch": BR, "sha": cur["sha"],
                         "content": base64.b64encode(json.dumps(lk).encode()).decode()}, headers=H, timeout=30)
        else:
            requests.delete(API + path, json={"message": f"lepas {order_id}", "branch": BR, "sha": cur["sha"]}, headers=H, timeout=30)
    except Exception as e:
        print("kunci gagal dilepas:", e, flush=True)


def cancelled(order_id, nonce):
    """Dashboard menekan Stop untuk pesanan ini? (stop/<order>.json berisi nonce pekerjaan yang dihentikan)"""
    try:
        d, _ = get(f"stop/{order_id}.json")
        return bool(d and d.get("content") and json.loads(base64.b64decode(d["content"])).get("nonce") == nonce)
    except Exception:
        return False


def auto_on():
    """Mode Mulai/Stop dari dashboard (control.json). Tanpa file / gagal baca = Stop (lebih aman)."""
    try:
        c, _ = get("control.json")
        return bool(c and c.get("content") and json.loads(base64.b64decode(c["content"])).get("auto"))
    except Exception:
        return False


def heartbeat():
    put(f"worker/{PAD}.json", json.dumps({"at": int(time.time()), "run": RUN}).encode(), "worker hidup")


def other_alive():
    """Worker lain untuk HP yang sama masih hidup (detak < 150 dtk) → jangan jalan berdua di satu HP."""
    try:
        cur, _ = get(f"worker/{PAD}.json")
        if cur and cur.get("content"):
            w = json.loads(base64.b64decode(cur["content"]))
            return w.get("run") not in (None, RUN) and time.time() - float(w.get("at", 0)) < 150
    except Exception:
        pass
    return False


def main():
    if other_alive():
        print("worker lain masih jalan untuk HP ini, keluar", flush=True)
        return
    # HP milik akun VSPhone tim memakai kunci API tim (GitHub Secrets VSPHONE_TIM_AK / VSPHONE_TIM_SK)
    if os.environ.get("A_ACCT") == "tim":
        if not os.environ.get("VSPHONE_TIM_AK") or not os.environ.get("VSPHONE_TIM_SK"):
            raise RuntimeError("VSPHONE_TIM_AK / VSPHONE_TIM_SK belum diisi di GitHub Secrets")
        vs = VSPhone(ak=os.environ["VSPHONE_TIM_AK"], sk=os.environ["VSPHONE_TIM_SK"], provider="vsphone")
        print("akun VSPhone: tim", flush=True)
    else:
        vs = VSPhone(provider="vsphone")
    # cek HP benar-benar ada di akun VSPhone ini; kalau tidak ("Instance not found" — mis. HP pemilik ditandai Tim,
    # atau sebaliknya), otomatis pakai kunci akun VSPhone yang lain supaya pesanan tidak gagal berulang
    def owns(v):
        try:
            d = v.infos(pad_codes=[PAD]) or {}
            rows = d.get("pageData") or d.get("list") or d.get("records") or (d if isinstance(d, list) else [])
            return any((r or {}).get("padCode") == PAD for r in rows) if isinstance(rows, list) else None
        except Exception as e:
            return False if "2020" in str(e) or "not found" in str(e).lower() else None
    try:
        mine = owns(vs)
        if mine is False:
            alt = None
            if os.environ.get("A_ACCT") == "tim":
                alt = VSPhone(provider="vsphone"); nm = "pemilik"
            elif os.environ.get("VSPHONE_TIM_AK") and os.environ.get("VSPHONE_TIM_SK"):
                alt = VSPhone(ak=os.environ["VSPHONE_TIM_AK"], sk=os.environ["VSPHONE_TIM_SK"], provider="vsphone"); nm = "tim"
            if alt is not None and owns(alt):
                vs = alt
                print(f"HP {PAD} tidak ada di akun VSPhone yang dipilih → pakai akun VSPhone {nm}", flush=True)
    except Exception as e:
        print("cek akun VSPhone dilewati:", e, flush=True)
    done, etag, last = set(), None, time.time()
    # tandai worker hidup (dashboard memakai ini untuk tahu worker sudah jalan)
    heartbeat()
    beat = chk = time.time()
    print("worker siap untuk", PAD, flush=True)
    while time.time() < END and time.time() - last < IDLE:
        try:
            q, etag = get(f"queue2/{PAD}.json", etag)
        except Exception as e:
            print("cek antrian gagal:", e, flush=True)
            time.sleep(10)
            continue
        if q:
            jobs = json.loads(base64.b64decode(q.get("content", "")) or b"[]") if q.get("content") else []
            for job in jobs:
                n = job.get("nonce")
                if not n or n in done:
                    continue
                done.add(n)
                if time.time() - float(job.get("t", 0)) / 1000 > 15 * 60:
                    continue  # pekerjaan lama (lebih dari 15 menit) dilewati
                # jangan pernah mengulang pekerjaan yang statusnya sudah ada (mis. worker baru menyala lagi)
                order_id = "".join(ch for ch in str(job.get("order", "")) if ch.isalnum() or ch in "_-")[:80]
                try:
                    old, _ = get(f"{order_id}/status.json")
                    if old and old.get("content"):
                        o = json.loads(base64.b64decode(old["content"]))
                        if o.get("nonce") == n:
                            continue
                        # pesanan ini sudah pernah terkirim/tertahan/perlu dicek → JANGAN pernah diproses lagi
                        # (mis. dashboard terbuka di 2 perangkat dan sama-sama mengantrikan pesanan yang sama)
                        # kecuali "Kirim ulang" dari dashboard untuk pesanan TERTAHAN (Robux belum keluar)
                        if o.get("state") in ("terkirim", "tertahan", "periksa") and job.get("action") in ("auto", "send", "prepare") \
                                and not (job.get("resend") and o.get("state") == "tertahan"):
                            print("dilewati, sudah", o.get("state"), job.get("order"), flush=True)
                            continue
                except Exception:
                    pass
                if not job.get("manual") and not auto_on():
                    # mode Stop: pekerjaan otomatis tidak dijalankan sama sekali (HP bebas dipakai)
                    st = {"order": order_id, "action": job.get("action"), "nonce": n, "pad": PAD, "account": job.get("account"),
                          "robux": job.get("amount"), "user": job.get("user"), "display": job.get("display"),
                          "state": "gagal", "retry": True, "msg": "Dibatalkan: mode Stop aktif — klik Mulai atau Siapkan manual", "shots": [],
                          "at": time.strftime("%Y-%m-%dT%H:%M:%S+00:00", time.gmtime())}
                    put(f"{order_id}/status.json", json.dumps(st, indent=1).encode(), f"status {order_id}")
                    print("dilewati (mode Stop)", job.get("order"), flush=True)
                    continue
                lockable = job.get("action") in ("prepare", "auto", "send")
                # pesanan sudah diambil Tim Sales (kirim manual) → robot TIDAK boleh mengerjakan (cegah dobel)
                if lockable:
                    tf, _ = get(f"tim/{order_id}.json")
                    if tf and tf.get("content"):
                        print("dilewati, sudah diambil Tim Sales:", job.get("order"), flush=True)
                        continue
                if lockable and not claim(order_id, n, force=bool(job.get("resend")), account=job.get("account") or ""):
                    # pesanan ini sedang/sudah dikerjakan HP lain → jangan sentuh (cegah kirim dobel)
                    print("dilewati, dikunci HP lain / sudah final:", job.get("order"), flush=True)
                    try:
                        lkf, _ = get(f"lock/{order_id}.json")
                        lk = json.loads(base64.b64decode(lkf["content"])) if lkf and lkf.get("content") else {}
                        if lk.get("final"):
                            old, _ = get(f"{order_id}/status.json")
                            o = json.loads(base64.b64decode(old["content"])) if old and old.get("content") else {}
                            # status hilang tapi foto bukti sukses robot ada di folder pesanan → pasti sudah terkirim
                            bukti = []
                            if o.get("state") not in ("terkirim", "tertahan", "periksa"):
                                try:
                                    ls = requests.get(API + f"{order_id}?ref={BR}", headers=H, timeout=20).json()
                                    bukti = sorted(f["name"] for f in ls if isinstance(f, dict) and f.get("name", "").endswith("_bukti.jpg"))
                                except Exception:
                                    bukti = []
                            if o.get("state") in ("terkirim", "tertahan", "periksa"):
                                o["nonce"] = n   # hasil lama dipakai ulang untuk pekerjaan ini → dashboard langsung tahu
                            elif bukti:
                                o = {"order": order_id, "action": job.get("action"), "nonce": n, "pad": lk.get("pad") or PAD, "account": lk.get("account") or "",
                                     "recovered": True, "robux": job.get("amount"), "user": job.get("user"), "display": job.get("display"), "state": "terkirim",
                                     "bukti": bukti[-1], "shots": [bukti[-1]],
                                     "msg": "Terkirim — dipulihkan dari foto bukti robot (status sempat gagal tersimpan). JANGAN kirim ulang",
                                     "at": time.strftime("%Y-%m-%dT%H:%M:%S+00:00", time.gmtime())}
                            else:
                                o = {"order": order_id, "action": job.get("action"), "nonce": n, "pad": lk.get("pad") or PAD, "account": job.get("account"),
                                     "robux": job.get("amount"), "user": job.get("user"), "display": job.get("display"), "state": "periksa", "shots": [],
                                     "msg": "Pesanan ini SUDAH pernah diselesaikan robot (dikunci final) tapi statusnya tidak tersimpan — cek screenshot/bukti di folder pesanan, jangan kirim ulang",
                                     "at": time.strftime("%Y-%m-%dT%H:%M:%S+00:00", time.gmtime())}
                            put(f"{order_id}/status.json", json.dumps(o, indent=1).encode(), f"status {order_id}")
                    except Exception as e:
                        print("kabar kunci final gagal:", e, flush=True)
                    continue
                print("kerjakan", job.get("order"), job.get("action"), flush=True)
                t0 = time.time()
                if cancelled(order_id, n):
                    print("dihentikan sebelum mulai", job.get("order"), flush=True)
                    if lockable:
                        release(order_id)
                    continue
                st, files = run_job(dict(job, pad=PAD, _cancel=lambda o=order_id, nn=n: cancelled(o, nn)), vs, allow_send=auto_on)
                if lockable and st.get("state") != "siap":
                    release(order_id, final=st.get("state") in ("terkirim", "tertahan", "periksa"))
                # bukti + status.json dulu (dashboard & bot VCGamers menunggu ini), screenshot lain sesudahnya
                key = [f for f in files if f.endswith("_bukti.jpg") or f.endswith("status.json")]
                key.sort(key=lambda f: f.endswith("status.json"))
                rest = [f for f in files if f not in key]
                for f in key + rest:
                    order = os.path.basename(os.path.dirname(f))
                    with open(f, "rb") as fh:
                        put(f"{order}/{os.path.basename(f)}", fh.read(), f"status {order}")
                print(f"selesai {st['state']} dalam {time.time() - t0:.0f} dtk", flush=True)
                # siapkan Roblox di beranda untuk pesanan berikutnya (kecuali sedang menunggu klik Kirim)
                if st.get("state") != "siap":
                    try:
                        Robux(vs, PAD, "_siaga", log=lambda m: print(m, flush=True)).restart_app()
                    except Exception as e:
                        print("siaga gagal:", e, flush=True)
                last = time.time()
        # kode robot diperbarui → berhenti supaya dashboard menyalakan worker baru dengan kode terbaru
        if time.time() - chk > 60:
            chk = time.time()
            try:
                head = requests.get(f"https://api.github.com/repos/{REPO}/commits/main", headers=H, timeout=20).json().get("sha")
                if head and os.environ.get("GITHUB_SHA") and head != os.environ["GITHUB_SHA"]:
                    cmp = requests.get(f"https://api.github.com/repos/{REPO}/compare/{os.environ['GITHUB_SHA']}...{head}", headers=H, timeout=20).json()
                    robot = [f.get("filename", "") for f in (cmp.get("files") or []) if f.get("filename", "").startswith(("vsphone/", ".github/"))]
                    if robot or not cmp.get("files"):
                        print("ada kode robot baru, worker berhenti:", robot[:5], flush=True)
                        break
                    os.environ["GITHUB_SHA"] = head   # cuma dashboard/Tampermonkey yang berubah → worker tetap jalan
            except Exception:
                pass
        if time.time() - beat > 60:
            if other_alive():
                print("worker lain mengambil alih, keluar", flush=True)
                return
            heartbeat()
            beat = time.time()
        time.sleep(4)
    put(f"worker/{PAD}.json", json.dumps({"at": 0, "run": RUN}).encode(), "worker berhenti")
    print("worker berhenti", flush=True)


if __name__ == "__main__":
    main()
