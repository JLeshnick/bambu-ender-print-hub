#!/usr/bin/env python3
"""Create or update Niimbot D11 and B1 label designs in Spoolman.

Saves both monochrome thermal templates to Spoolman's ``label_designs`` setting:
  - Niimbot T12×40 (12×40mm)  [id: d-niimbot-t12x40-155]  (D11 / D110)
  - Niimbot B1 (48×30mm)      [id: d-niimbot-b1-48x30]    (B1 / B21 stock 50×30 mm)

Usage:
  python3 tools/niimbot-labels/sync_spoolman_designs.py
  python3 tools/niimbot-labels/sync_spoolman_designs.py --url http://your-spoolman:7912
"""

from __future__ import annotations

import argparse
import json
import os
import urllib.request
from typing import Dict, List

DEFAULT_SPOOLMAN_URL = os.environ.get("SPOOLMAN_URL", "http://localhost:7912")


def build_designs() -> List[Dict]:
    d11_id = "d-niimbot-t12x40-155"
    b1_id = "d-niimbot-b1-48x30"

    d11 = {
        "id": d11_id,
        "name": "Niimbot T12×40 (12×40mm)",
        "kind": "spool",
        "label": {"w": 40, "h": 12},
        "layout": {
            "mode": "sheet",
            "exportFormat": "png",
            "dpi": 203,
            "paper": "custom",
            "custom": {"w": 40, "h": 12},
            "landscape": False,
            "margin": {"t": 0, "b": 0, "l": 0, "r": 0},
            "safe": {"t": 0.5, "b": 0.5, "l": 0.5, "r": 0.5},
            "columns": 1,
            "spacing": {"h": 0, "v": 0},
            "skip": 0,
            "copies": 1,
            "border": "none",
        },
        "elements": [
            {
                "id": f"{d11_id}-spool",
                "type": "text",
                "x": 0.4,
                "y": 0.5,
                "w": 14.4,
                "fontSize": 9.5,
                "bold": True,
                "align": "center",
                "color": "#000000",
                "wrap": False,
                "template": "{spool.id}",
            },
            {
                "id": f"{d11_id}-mat-vendor",
                "type": "text",
                "x": 15.6,
                "y": 0.9,
                "w": 23.4,
                "fontSize": 2.1,
                "bold": False,
                "align": "left",
                "color": "#000000",
                "wrap": False,
                "template": "{{filament.material}}{ · {vendor.name}}",
            },
            {
                "id": f"{d11_id}-name",
                "type": "text",
                "x": 15.6,
                "y": 4.2,
                "w": 23.4,
                "fontSize": 2.1,
                "bold": True,
                "align": "left",
                "color": "#000000",
                "wrap": True,
                "template": "{filament.name}",
            },
        ],
    }

    b1 = {
        "id": b1_id,
        "name": "Niimbot B1 (48×30mm)",
        "kind": "spool",
        "label": {"w": 48, "h": 30},
        "layout": {
            "mode": "sheet",
            "exportFormat": "png",
            "dpi": 203,
            "paper": "custom",
            "custom": {"w": 48, "h": 30},
            "landscape": False,
            "margin": {"t": 0, "b": 0, "l": 0, "r": 0},
            "safe": {"t": 1.0, "b": 1.0, "l": 1.0, "r": 1.0},
            "columns": 1,
            "spacing": {"h": 0, "v": 0},
            "skip": 0,
            "copies": 1,
            "border": "none",
        },
        "elements": [
            {
                "id": f"{b1_id}-spool",
                "type": "text",
                "x": 0.5,
                "y": 5.5,
                "w": 18.0,
                "fontSize": 16.0,
                "bold": True,
                "align": "center",
                "color": "#000000",
                "wrap": False,
                "template": "{spool.id}",
            },
            {
                "id": f"{b1_id}-mat",
                "type": "text",
                "x": 20.5,
                "y": 2.5,
                "w": 26.0,
                "fontSize": 4.4,
                "bold": True,
                "align": "left",
                "color": "#000000",
                "wrap": False,
                "template": "{{filament.material}}",
            },
            {
                "id": f"{b1_id}-name",
                "type": "text",
                "x": 20.5,
                "y": 9.5,
                "w": 26.0,
                "fontSize": 3.4,
                "bold": True,
                "align": "left",
                "color": "#000000",
                "wrap": True,
                "template": "{filament.name}",
            },
            {
                "id": f"{b1_id}-vendor",
                "type": "text",
                "x": 20.5,
                "y": 23.0,
                "w": 26.0,
                "fontSize": 3.2,
                "bold": False,
                "align": "left",
                "color": "#000000",
                "wrap": False,
                "template": "{{vendor.name}}",
            },
        ],
    }

    return [d11, b1]


def sync_designs(base_url: str) -> None:
    endpoint = base_url.rstrip("/") + "/api/v1/setting/label_designs"
    with urllib.request.urlopen(endpoint, timeout=10) as r:
        cur = json.loads(r.read().decode("utf-8"))
    existing: List[Dict] = json.loads(cur["value"]) if cur.get("value") else []

    new_designs = build_designs()
    new_ids = {d["id"] for d in new_designs}
    merged = [d for d in existing if d.get("id") not in new_ids] + new_designs

    req = urllib.request.Request(
        endpoint,
        data=json.dumps(json.dumps(merged)).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=10) as r:
        res = json.loads(r.read().decode("utf-8"))
    final = json.loads(res["value"])
    names = [d.get("name") for d in new_designs]
    print(f"Synced {len(new_designs)} design(s) ({', '.join(names)}). Total in Spoolman: {len(final)}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Sync Niimbot D11 & B1 label designs into Spoolman.")
    parser.add_argument("--url", default=DEFAULT_SPOOLMAN_URL, help="Spoolman base URL")
    args = parser.parse_args()
    sync_designs(args.url)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
