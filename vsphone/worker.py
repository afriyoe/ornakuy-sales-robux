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
from roblox import run_job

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
    for _ in range(4):
        cur, _ = get(path)
        body = {"message": msg, "content": base64.b64encode(data).decode(), "branch": BR}
        if cur and cur.get("sha"):
            body["sha"] = cur["sha"]
        r = requests.put(API + path, json=body, headers=H, timeout=60)
        if r.ok:
            return True
        time.sleep(1.5)
    print("gagal unggah", path, r.status_code, r.text[:200], flush=True)
    return False


def main():
    vs = VSPhone(provider="vsphone")
    done, etag, last = set(), None, time.time()
    # tandai worker hidup (dashboard memakai ini untuk tahu worker sudah jalan)
    put(f"worker/{PAD}.json", f'{{"at": {int(time.time())}}}'.encode(), "worker hidup")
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
                    if old and old.get("content") and json.loads(base64.b64decode(old["content"])).get("nonce") == n:
                        continue
                except Exception:
                    pass
                print("kerjakan", job.get("order"), job.get("action"), flush=True)
                t0 = time.time()
                st, files = run_job(dict(job, pad=PAD), vs)
                for f in files:  # screenshot dulu, status.json terakhir (dashboard menunggu status)
                    order = os.path.basename(os.path.dirname(f))
                    with open(f, "rb") as fh:
                        put(f"{order}/{os.path.basename(f)}", fh.read(), f"status {order}")
                print(f"selesai {st['state']} dalam {time.time() - t0:.0f} dtk", flush=True)
                last = time.time()
        # kode robot diperbarui → berhenti supaya dashboard menyalakan worker baru dengan kode terbaru
        if time.time() - chk > 60:
            chk = time.time()
            try:
                head = requests.get(f"https://api.github.com/repos/{REPO}/commits/main", headers=H, timeout=20).json().get("sha")
                if head and os.environ.get("GITHUB_SHA") and head != os.environ["GITHUB_SHA"]:
                    print("ada kode baru, worker berhenti", flush=True)
                    break
            except Exception:
                pass
        if time.time() - beat > 300:
            put(f"worker/{PAD}.json", f'{{"at": {int(time.time())}}}'.encode(), "worker hidup")
            beat = time.time()
        time.sleep(4)
    put(f"worker/{PAD}.json", b'{"at": 0}', "worker berhenti")
    print("worker berhenti", flush=True)


if __name__ == "__main__":
    main()
