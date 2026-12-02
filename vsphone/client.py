"""Client VSPhone OpenAPI + signing HMAC-SHA256.

AK/SK diambil dari environment variable (GitHub Secrets):
  VSPHONE_AK, VSPHONE_SK, opsional VSPHONE_HOST (default api.vsphone.com)

Signing mengikuti https://cloud.vsphone.com/vsphone/doc/en/server/example.html
"""
import hashlib
import hmac
import json
import os
import time
from datetime import datetime, timezone

import requests

PROVIDERS = {  # API VSPhone & VMOS Cloud sama (armcloud), beda host/prefix/kunci
    "vsphone": {"host": "api.vsphone.com", "prefix": "/vsphone/api/padApi/", "env": "VSPHONE"},
    "vmos": {"host": "api.vmoscloud.com", "prefix": "/vcpcloud/api/padApi/", "env": "VMOS"},
}
PREFIX = "/vsphone/api/padApi/"
SERVICE = "armcloud-paas"
SIGNED_HEADERS = "content-type;host;x-content-sha256;x-date"
CONTENT_TYPE = "application/json;charset=UTF-8"


class VSPhoneError(Exception):
    def __init__(self, path, code, msg, data=None):
        super().__init__(f"{path}: [{code}] {msg}")
        self.code, self.msg, self.data = code, msg, data


def _hmac(key, msg):
    return hmac.new(key, msg.encode("utf-8"), hashlib.sha256).digest()


def sign(ak, sk, host, body_bytes, now=None):
    """Kembalikan header lengkap (x-date, x-host, content-type, authorization)."""
    now = now or datetime.now(timezone.utc)
    x_date = now.strftime("%Y%m%dT%H%M%SZ")
    short = x_date[:8]
    body_hash = hashlib.sha256(body_bytes).hexdigest()
    canonical = "\n".join([
        f"host:{host}",
        f"x-date:{x_date}",
        f"content-type:{CONTENT_TYPE}",
        f"signedHeaders:{SIGNED_HEADERS}",
        f"x-content-sha256:{body_hash}",
    ])
    scope = f"{short}/{SERVICE}/request"
    to_sign = "\n".join(["HMAC-SHA256", x_date, scope, hashlib.sha256(canonical.encode()).hexdigest()])
    k = _hmac(sk.encode("utf-8"), short)
    k = _hmac(k, SERVICE)
    k = _hmac(k, "request")
    sig = hmac.new(k, to_sign.encode("utf-8"), hashlib.sha256).hexdigest()
    return {
        "x-date": x_date,
        "x-host": host,
        "content-type": CONTENT_TYPE,
        "authorization": f"HMAC-SHA256 Credential={ak}, SignedHeaders={SIGNED_HEADERS}, Signature={sig}",
    }


class VSPhone:
    def __init__(self, ak=None, sk=None, host=None, timeout=60, provider="vsphone"):
        pv = PROVIDERS.get(provider or "vsphone", PROVIDERS["vsphone"])
        env = pv["env"]
        self.ak = ak or os.environ.get(f"{env}_AK", "")
        self.sk = sk or os.environ.get(f"{env}_SK", "")
        self.host = host or os.environ.get(f"{env}_HOST") or pv["host"]
        self.prefix = pv["prefix"]
        self.timeout = timeout
        if not self.ak or not self.sk:
            raise RuntimeError(f"{env}_AK / {env}_SK belum diisi di GitHub Secrets")

    def call(self, api, body=None, retries=2):
        path = self.prefix + api
        raw = json.dumps(body or {}, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        last = None
        for i in range(retries + 1):
            headers = sign(self.ak, self.sk, self.host, raw)
            try:
                r = requests.post(f"https://{self.host}{path}", data=raw, headers=headers, timeout=self.timeout)
                j = r.json()
            except Exception as e:  # jaringan / bukan JSON
                last = VSPhoneError(path, -1, str(e))
                time.sleep(2 + 2 * i)
                continue
            if j.get("code") == 200:
                return j.get("data")
            last = VSPhoneError(path, j.get("code"), j.get("msg"), j.get("data"))
            # "Do not operate frequently" / timeout → tunggu lalu coba lagi
            if j.get("code") in (110012,) or "frequent" in str(j.get("msg", "")).lower():
                time.sleep(3 + 2 * i)
                continue
            break
        raise last

    # ---- Instance ----
    def infos(self, page=1, rows=50, pad_codes=None):
        b = {"page": page, "rows": rows}
        if pad_codes:
            b["padCodes"] = pad_codes
        return self.call("infos", b)

    # ---- Task ----
    def pad_task_detail(self, task_ids):
        return self.call("padTaskDetail", {"taskIds": list(task_ids)})

    def file_task_detail(self, task_ids):
        return self.call("fileTaskDetail", {"taskIds": list(task_ids)})

    def wait_task(self, task_id, kind="pad", timeout=180, every=3):
        """Tunggu task selesai. taskStatus: 1 pending, 2 jalan, 3 selesai, 9 antre, negatif = gagal."""
        fn = self.pad_task_detail if kind == "pad" else self.file_task_detail
        end = time.time() + timeout
        while True:
            d = fn([task_id]) or []
            t = d[0] if isinstance(d, list) and d else (d if isinstance(d, dict) else {})
            st = t.get("taskStatus")
            if st == 3:
                return t
            if isinstance(st, int) and st < 0:
                raise VSPhoneError("task", st, t.get("errorMsg") or "task gagal", t)
            if time.time() > end:
                raise VSPhoneError("task", "timeout", f"task {task_id} belum selesai", t)
            time.sleep(every)

    # ---- Perintah & input ----
    def async_cmd(self, pad_codes, script):
        return self.call("asyncCmd", {"padCodes": list(pad_codes), "scriptContent": script})

    def shell(self, pad_code, script, timeout=120):
        """Jalankan perintah ADB shell di 1 HP dan kembalikan output (taskResult)."""
        d = self.async_cmd([pad_code], script)
        task_id = d[0]["taskId"]
        t = self.wait_task(task_id, "pad", timeout)
        return t.get("taskResult") or ""

    def tap(self, pad_code, x, y, width, height):
        pos = [
            {"actionType": 0, "x": x, "y": y, "nextPositionWaitTime": 60},
            {"actionType": 1, "x": x, "y": y},
        ]
        r = self.call("simulateTouch", {"padCodes": [pad_code], "width": width, "height": height,
                                        "pointCount": 1, "positions": pos})
        time.sleep(2.1)  # API menolak sentuhan berulang < 2 detik
        return r

    def input_text(self, pad_code, text):
        return self.call("inputText", {"padCodes": [pad_code], "text": text})

    def start_app(self, pad_code, pkg):
        return self.call("startApp", {"padCodes": [pad_code], "pkgName": pkg})

    def stop_app(self, pad_code, pkg):
        return self.call("stopApp", {"padCodes": [pad_code], "pkgName": pkg})

    def screenshot_url(self, pad_code, quality=60):
        d = self.call("getLongGenerateUrl", {"padCodes": [pad_code], "format": "jpg", "quality": quality}) or []
        it = d[0] if d else {}
        if not it.get("success"):
            raise VSPhoneError("getLongGenerateUrl", -1, it.get("reason") or "screenshot gagal", it)
        return it["url"]

    # ---- File ----
    def upload_url(self, pad_codes, url, file_name, folder="/DCIM/Camera/"):
        return self.call("uploadFileV3", {"padCodes": list(pad_codes), "url": url,
                                          "fileName": file_name, "customizeFilePath": folder})
