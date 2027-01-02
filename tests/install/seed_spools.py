#!/usr/bin/env python3
"""Add a few sample spools (including engineering materials) to Spoolman for the clean-install test."""
import json
import sys
import urllib.request

BASE = f"http://{sys.argv[1]}:7912/api/v1"


def post(path, body):
    req = urllib.request.Request(f"{BASE}/{path}", data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=15) as resp:
        return json.loads(resp.read())["id"]


for vendor, items in {
    "Polymaker": [("PA6-CF Carbon Fiber Nylon", "PA6-CF", "2E3440", 620, 69.99, 1.17),
                  ("PETG-CF Arctic Grey", "PETG-CF", "64748B", 740, 34.99, 1.29)],
    "Bambu Lab": [("PC-CF Polycarbonate", "PC-CF", "1E293B", 810, 74.99, 1.20),
                  ("TPU 95A HF Signal Blue", "TPU", "2563EB", 890, 34.99, 1.21)],
    "Prusament": [("ASA Galaxy Black", "ASA", "2E303A", 680, 34.99, 1.07)],
}.items():
    vid = post("vendor", {"name": vendor})
    for name, material, color, remaining, price, density in items:
        fid = post("filament", {"name": name, "vendor_id": vid, "material": material, "color_hex": color, "price": price,
                                "density": density, "diameter": 1.75, "weight": 1000, "spool_weight": 250})
        post("spool", {"filament_id": fid, "remaining_weight": remaining, "price": price})
print("Seeded 5 spools")
