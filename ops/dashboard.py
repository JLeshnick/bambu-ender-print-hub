#!/usr/bin/env python3
"""ops/dashboard.py — Sync and diff ha-config/dashboard-3d-printing.json against live HA.

Usage:
  python3 ops/dashboard.py diff   # Compare repo JSON vs live HA storage (exit 1 if drifted)
  python3 ops/dashboard.py pull   # Copy live HA dashboard config into repo JSON
  python3 ops/dashboard.py push   # Push repo JSON live to HA via WebSocket (zero restart)
"""
import difflib
import json
import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
REPO_JSON = ROOT / "ha-config/dashboard-3d-printing.json"
LIVE_STORAGE = ROOT / "ha-config/.storage/lovelace.3d_printing"


def load_ha_token() -> str:
    env_path = ROOT / ".env"
    if not env_path.exists():
        return ""
    for line in env_path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        if k.strip() == "HA_TOKEN":
            return v.strip().strip('"').strip("'")
    return ""


def load_live_config() -> dict:
    if not LIVE_STORAGE.exists():
        raise FileNotFoundError(f"Live HA storage file not found: {LIVE_STORAGE}")
    return json.loads(LIVE_STORAGE.read_text()).get("data", {}).get("config", {})


def cmd_diff() -> int:
    repo_obj = json.loads(REPO_JSON.read_text())
    live_obj = load_live_config()
    if repo_obj == live_obj:
        print("OK: Live dashboard matches ha-config/dashboard-3d-printing.json")
        return 0
    r_lines = json.dumps(repo_obj, indent=2, sort_keys=True).splitlines()
    l_lines = json.dumps(live_obj, indent=2, sort_keys=True).splitlines()
    diff = list(difflib.unified_diff(r_lines, l_lines, fromfile="repo", tofile="live", n=2))
    print(f"DRIFT DETECTED ({len(diff)} diff lines between repo and live HA):")
    print("\n".join(diff[:80]))
    if len(diff) > 80:
        print(f"... ({len(diff) - 80} more lines)")
    return 1


def cmd_pull() -> int:
    live_obj = load_live_config()
    REPO_JSON.write_text(json.dumps(live_obj, indent=2) + "\n")
    print(f"Pulled live HA dashboard into {REPO_JSON.relative_to(ROOT)}")
    return 0


def cmd_push() -> int:
    token = load_ha_token()
    if not token:
        print("ERROR: HA_TOKEN not found in .env", file=sys.stderr)
        return 2
    # Validate JSON before pushing
    json.loads(REPO_JSON.read_text())
    ws_script = """
import asyncio, json, sys, aiohttp
from pathlib import Path

import os
token = os.environ.get("HA_TOKEN", "").strip()
if not token:
    raise SystemExit("HA_TOKEN is not set in the homeassistant container environment")
cfg = json.loads(Path("/config/dashboard-3d-printing.json").read_text())

async def main():
    async with aiohttp.ClientSession() as s:
        async with s.ws_connect("http://127.0.0.1:8123/api/websocket") as ws:
            await ws.receive_json()
            await ws.send_json({"type": "auth", "access_token": token})
            auth = await ws.receive_json()
            if auth.get("type") != "auth_ok":
                raise RuntimeError(f"HA WS auth failed: {auth}")
            await ws.send_json({
                "id": 1,
                "type": "lovelace/config/save",
                "url_path": "3d-printing",
                "config": cfg,
            })
            res = await ws.receive_json()
            if not res.get("success"):
                raise RuntimeError(f"Dashboard save failed: {res}")
            print("Pushed dashboard-3d-printing.json live via HA WebSocket")

asyncio.run(main())
"""
    proc = subprocess.run(
        ["docker", "exec", "-i", "-e", "HA_TOKEN", "homeassistant", "python3", "-"],
        input=ws_script,
        text=True,
        env={**os.environ, "HA_TOKEN": token},
    )
    return proc.returncode


def main() -> int:
    if len(sys.argv) != 2 or sys.argv[1] not in ("diff", "pull", "push"):
        print(__doc__.strip(), file=sys.stderr)
        return 2
    cmd = sys.argv[1]
    if cmd == "diff":
        return cmd_diff()
    if cmd == "pull":
        return cmd_pull()
    return cmd_push()


if __name__ == "__main__":
    raise SystemExit(main())
