#!/usr/bin/env python3
"""Add a few sample spools to Spoolman (install test only)."""
import json
import urllib.request

API = "http://127.0.0.1:7912/api/v1"


def post(path, body):
    req = urllib.request.Request(f"{API}/{path}", data=json.dumps(body).encode(), method="POST",
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=10) as resp:
        return json.loads(resp.read())["id"]


for vendor, items in {
    "Bambu Lab": [("PLA Matte Charcoal", "PLA", "334155", 760, 19.99), ("PLA Basic Jade White", "PLA", "E2E8F0", 910, 19.99)],
    "Sunlu": [("PLA Sunny Orange", "PLA", "F97316", 580, 13.99)],
    "Polymaker": [("PETG Teal", "PETG", "14B8A6", 640, 21.99), ("PETG Blue", "PETG", "2563EB", 330, 21.99)],
}.items():
    vid = post("vendor", {"name": vendor})
    for name, material, color, remaining, price in items:
        fid = post("filament", {"name": name, "vendor_id": vid, "material": material, "color_hex": color, "price": price,
                                "density": 1.24, "diameter": 1.75, "weight": 1000, "spool_weight": 250})
        post("spool", {"filament_id": fid, "remaining_weight": remaining})
print("Seeded spools")
