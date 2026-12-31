#!/usr/bin/env python3
"""Create the demo Home Assistant account through its API and save login tokens (CI only)."""
import json
import subprocess
import sys
import time
import urllib.parse
import urllib.request

base = sys.argv[1]
client = base + "/"


def post(path, body, token="", form=False):
    data = urllib.parse.urlencode(body).encode() if form else json.dumps(body).encode()
    headers = {"Content-Type": "application/x-www-form-urlencoded" if form else "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    with urllib.request.urlopen(urllib.request.Request(base + path, data=data, headers=headers), timeout=60) as resp:
        return json.loads(resp.read() or b"{}")


code = post("/api/onboarding/users", {"client_id": client, "name": "Alex", "username": "alex", "password": "demo-only", "language": "en"})["auth_code"]
tok = post("/auth/token", {"client_id": client, "grant_type": "authorization_code", "code": code}, form=True)
access = tok["access_token"]
for path, body in (("core_config", {}), ("analytics", {}), ("integration", {"client_id": client, "redirect_uri": client})):
    post(f"/api/onboarding/{path}", body, access)
with open("/tmp/ha_tokens.json", "w", encoding="utf-8") as fh:
    json.dump({**tok, "hassUrl": base, "clientId": client, "expires": int(time.time() * 1000) + 25 * 60000}, fh)

WS = '''
import asyncio, os, aiohttp
async def main():
    async with aiohttp.ClientSession() as s, s.ws_connect("http://127.0.0.1:8123/api/websocket") as ws:
        await ws.receive_json()
        await ws.send_json({"type": "auth", "access_token": os.environ["T"]})
        await ws.receive_json()
        await ws.send_json({"id": 1, "type": "config/core/update", "unit_system": "us_customary", "time_zone": "America/New_York", "location_name": "Home", "country": "US"})
        await ws.receive_json()
        await ws.send_json({"id": 2, "type": "auth/long_lived_access_token", "client_name": "print-hub", "lifespan": 30})
        print((await ws.receive_json())["result"])
asyncio.run(main())
'''
res = subprocess.run(["docker", "exec", "-i", "-e", f"T={access}", "homeassistant", "python3", "-"], input=WS, text=True, capture_output=True, check=True)
with open("/tmp/ha_token", "w", encoding="utf-8") as fh:
    fh.write(res.stdout.strip())
print("::add-mask::" + res.stdout.strip())
