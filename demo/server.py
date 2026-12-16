#!/usr/bin/env python3
"""
ストーカー接近通知 — 実地GPSテスト用 軽量サーバー（Python 3 標準ライブラリのみ）

特徴:
- 追加パッケージ不要（Python 3 のみで起動）
- 実地GPSの位置データはメモリ上のみで保持し、ディスクへ一切保存しない
- 加害者ロール（role="offender"）へのレスポンスには、被害者の位置・距離・警報を一切含めない
- POST /api/clear で実地位置データを即座に完全消去

起動例:
  python demo/server.py --port 8080
"""

from __future__ import annotations

import argparse
import json
import math
import os
import ssl
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

DEMO_DIR = os.path.dirname(os.path.abspath(__file__))

# オンメモリ保持のみ（ファイル永続化しない）
ROOMS: dict[str, dict] = {}


def get_room(room_id: str) -> dict:
    rid = (room_id or "DEMO-01").strip().upper()[:24]
    if rid not in ROOMS:
        ROOMS[rid] = {
            "victim": None,
            "offender": None,
            "config": {
                "warnDist": 300,
                "alertDist": 100,
                "releaseBuf": 20,
                "lostSec": 30,
            },
            "alertState": "safe",
            "logs": [],
        }
    return ROOMS[rid]


def haversine_meters(lat1: float, lon1: float, lat2: float, lon2: float) -> int:
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return round(r * 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a)))


def evaluate_room(room: dict) -> tuple[int | None, str]:
    v = room["victim"]
    o = room["offender"]
    cfg = room["config"]
    now_ms = int(time.time() * 1000)

    offender_lost = bool(o and (now_ms - o["ts"] > cfg["lostSec"] * 1000))
    if offender_lost:
        room["alertState"] = "lost"
        return None, "lost"

    if not v or not o:
        room["alertState"] = "safe"
        return None, "safe"

    dist = haversine_meters(v["lat"], v["lng"], o["lat"], o["lng"])
    prev = room["alertState"]
    if dist <= cfg["alertDist"]:
        state = "alert"
    elif prev == "alert" and dist <= cfg["alertDist"] + cfg["releaseBuf"]:
        state = "alert"
    elif dist <= cfg["warnDist"]:
        state = "warn"
    else:
        state = "safe"

    room["alertState"] = state
    return dist, state


class DemoHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=DEMO_DIR, **kwargs)

    def _send_json(self, status: int, payload: dict) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def _read_json(self) -> dict:
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > 65536:
            return {}
        try:
            return json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception:
            return {}

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/api/health":
            self._send_json(200, {"ok": True, "storage": "memory-only"})
            return

        if parsed.path == "/api/state":
            qs = parse_qs(parsed.query)
            room_id = qs.get("room", ["DEMO-01"])[0]
            role = qs.get("role", ["center"])[0]
            room = get_room(room_id)

            # 厳守：加害者ロールには被害者位置・距離・警報を一切返さない
            if role == "offender":
                self._send_json(200, {"ok": True, "status": "sending"})
                return

            dist, state = evaluate_room(room)
            if role == "victim":
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "alertState": state,
                        "distance": dist,
                        "victim": room["victim"],
                        "offender": room["offender"],
                        "config": room["config"],
                    },
                )
                return

            # center
            self._send_json(
                200,
                {
                    "ok": True,
                    "alertState": state,
                    "distance": dist,
                    "victim": room["victim"],
                    "offender": room["offender"],
                    "config": room["config"],
                    "logs": room["logs"],
                },
            )
            return

        super().do_GET()

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        body = self._read_json()

        if parsed.path == "/api/location":
            role = body.get("role")
            if role not in ("victim", "offender"):
                self._send_json(400, {"ok": False, "error": "invalid role"})
                return

            room = get_room(body.get("room", "DEMO-01"))
            room[role] = {
                "lat": float(body.get("lat", 0.0)),
                "lng": float(body.get("lng", 0.0)),
                "accuracy": int(body.get("accuracy", 0)),
                "ts": int(time.time() * 1000),
            }

            # 厳守：加害者ロールには「送信中」のみ返し、接近状態や距離を返さない
            if role == "offender":
                self._send_json(200, {"ok": True, "status": "sending"})
                return

            dist, state = evaluate_room(room)
            self._send_json(
                200,
                {
                    "ok": True,
                    "alertState": state,
                    "distance": dist,
                    "victim": room["victim"],
                    "offender": room["offender"],
                },
            )
            return

        if parsed.path == "/api/config":
            room = get_room(body.get("room", "DEMO-01"))
            cfg = body.get("config") or {}
            for key in ("warnDist", "alertDist", "releaseBuf", "lostSec"):
                if key in cfg:
                    room["config"][key] = int(cfg[key])
            self._send_json(200, {"ok": True, "config": room["config"]})
            return

        if parsed.path == "/api/action":
            room = get_room(body.get("room", "DEMO-01"))
            msg = str(body.get("message", ""))[:200]
            room["logs"].insert(
                0,
                {
                    "time": time.strftime("%H:%M:%S"),
                    "message": msg,
                },
            )
            room["logs"] = room["logs"][:50]
            self._send_json(200, {"ok": True})
            return

        if parsed.path == "/api/clear":
            room_id = body.get("room")
            if room_id:
                ROOMS.pop(str(room_id).strip().upper(), None)
            else:
                ROOMS.clear()
            self._send_json(200, {"ok": True, "cleared": True})
            return

        self._send_json(404, {"ok": False, "error": "not found"})


def main() -> None:
    parser = argparse.ArgumentParser(description="ストーカー接近通知 実地GPSテスト用サーバー")
    parser.add_argument("--host", default="0.0.0.0", help="バインドホスト (既定: 0.0.0.0)")
    parser.add_argument("--port", type=int, default=8080, help="ポート番号 (既定: 8080)")
    parser.add_argument("--cert", default="", help="HTTPS証明書ファイル (任意)")
    parser.add_argument("--key", default="", help="HTTPS秘密鍵ファイル (任意)")
    args = parser.parse_args()

    httpd = ThreadingHTTPServer((args.host, args.port), DemoHandler)
    scheme = "http"
    if args.cert and args.key:
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(certfile=args.cert, keyfile=args.key)
        httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True)
        scheme = "https"

    print(f"ストーカー接近通知 デモサーバー起動: {scheme}://localhost:{args.port}/")
    print("※ 実地GPSの位置データはメモリ上のみで保持し、停止するとすべて消去されます。")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nサーバーを停止しました（メモリ上の位置データは破棄されました）。")


if __name__ == "__main__":
    main()
