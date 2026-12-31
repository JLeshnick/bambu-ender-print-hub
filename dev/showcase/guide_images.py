#!/usr/bin/env python3
"""Crop and highlight the setup guide's pictures.

Usage: python3 dev/showcase/guide_images.py <"install-shots-both" artifact folder>
Coordinates are in page pixels; the screenshots are twice that size.
"""
import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw

SRC = Path(sys.argv[1])
OUT = Path(__file__).resolve().parents[2] / "docs/images"
K = 2
SHOTS = [  # source, output, crop, highlighted boxes
    ("ha-1-welcome", "01-welcome", (280, 20, 920, 560), [(345, 280, 855, 334)]),
    ("ha-5-settings", "02-settings-marketplace", None, [(372, 398, 1084, 455)]),
    ("mp-1-consent-ticked", "03-marketplace-agree", (300, 40, 900, 720), [(334, 562, 866, 616), (782, 653, 874, 693)]),
    ("bambu-1-search", "04-search-bambu", None, [(262, 222, 1190, 272)]),
    ("bambu-2-detail", "05-install", (256, 0, 1200, 560), [(1072, 206, 1168, 252)]),
    ("bambu-4-installed", "06-bambu-wizard", (296, 120, 904, 640), []),
    ("moonraker-5-host", "07-moonraker-host", (296, 20, 904, 740), [(326, 178, 872, 238)]),
    ("moonraker-6-name", "08-moonraker-name", (296, 20, 904, 740), [(326, 594, 872, 654)]),
    ("token-1-page", "09-token-page", None, [(960, 672, 1078, 724)]),
    ("states-2-filtered", "11-find-prefix", (256, 0, 1200, 440), [(268, 326, 574, 376)]),
    ("dash-overview", "12-dashboard", None, [(6, 110, 246, 152)]),
    ("spoolman-2-add", "13-spoolman-add", (340, 40, 1060, 580), []),
    ("sync-5-both-connected", "14-spoolmansync", (340, 60, 1060, 680), []),
]

for src, out, crop, boxes in SHOTS:
    im = Image.open(SRC / f"{src}.png").convert("RGBA")
    d = ImageDraw.Draw(im)
    for b in boxes:
        d.rounded_rectangle([v * K for v in b], 11 * K, outline="#e0322b", width=4 * K)
    if crop:
        im = im.crop([v * K for v in crop])
    mask = Image.new("L", im.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, im.width - 1, im.height - 1], 14 * K, 255)
    im.putalpha(ImageChops.multiply(im.getchannel("A"), mask))
    im.save(OUT / f"{out}.webp", quality=86, method=6)
    print(out, im.size)
