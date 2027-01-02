#!/usr/bin/env python3
"""First-time Home Assistant setup: create the dashboard and register its JavaScript.

Run once on the host, after Home Assistant is up and HA_TOKEN is set in .env.
Safe to re-run: anything that already exists is left alone.
"""
import os
import subprocess
import sys

from dashboard import load_ha_token

WS_SCRIPT = r'''
import asyncio, os, aiohttp

async def main():
    async with aiohttp.ClientSession() as s:
        async with s.ws_connect("http://127.0.0.1:8123/api/websocket") as ws:
            await ws.receive_json()
            await ws.send_json({"type": "auth", "access_token": os.environ["HA_TOKEN"]})
            if (await ws.receive_json()).get("type") != "auth_ok":
                raise SystemExit("ERROR: Home Assistant rejected HA_TOKEN")
            n = 0
            async def call(**msg):
                nonlocal n
                n += 1
                await ws.send_json({"id": n, **msg})
                res = await ws.receive_json()
                if not res.get("success"):
                    raise SystemExit(f"ERROR: {msg['type']} failed: {res.get('error')}")
                return res.get("result")

            items = await call(type="lovelace/resources") or []
            if any("bambu-hub-cards.js" in i.get("url", "") for i in items):
                print("Dashboard resource already registered")
            else:
                await call(type="lovelace/resources/create", url="/local/bambu-hub-cards.js?v=1", res_type="module")
                print("Registered dashboard resource")

            boards = await call(type="lovelace/dashboards/list") or []
            if any(d.get("url_path") == "3d-printing" for d in boards):
                print("Dashboard already exists")
            else:
                await call(type="lovelace/dashboards/create", url_path="3d-printing", title="3D Printing",
                           icon="mdi:printer-3d-nozzle", show_in_sidebar=True, require_admin=False)
                print("Created dashboard /3d-printing")

            # Make 3D Printing the default panel and hide default Overview ("Home") from the sidebar
            for msg in (
                {"type": "frontend/set_system_data", "key": "core", "value": {"default_panel": "3d-printing"}},
                {"type": "frontend/update_panel", "url_path": "lovelace", "show_in_sidebar": False},
            ):
                n += 1
                await ws.send_json({"id": n, **msg})
                res = await ws.receive_json()
                if not res.get("success"):
                    print(f"NOTE: {msg['type']} skipped: {res.get('error')}")

asyncio.run(main())
'''


def main() -> int:
    token = load_ha_token()
    if not token:
        print("ERROR: HA_TOKEN is blank in .env", file=sys.stderr)
        return 2


    return subprocess.run(
        ["docker", "exec", "-i", "-e", "HA_TOKEN", "homeassistant", "python3", "-"],
        input=WS_SCRIPT, text=True, env={**os.environ, "HA_TOKEN": token},
    ).returncode


if __name__ == "__main__":
    raise SystemExit(main())
