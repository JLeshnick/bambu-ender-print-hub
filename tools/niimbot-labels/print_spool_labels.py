#!/usr/bin/env python3
"""Generate (and optionally Bluetooth-print) Niimbot T12x40 spool labels from Spoolman.

Matches the Spoolman label design ``Niimbot T12×40 (12×40mm)``:
  - Canvas: 40 x 12 mm @ 203 DPI = 320 x 96 px (monochrome black & white)
  - Top-left:  Spool #<id>
  - Top-right: <material>
  - Middle:    <filament name> (full width, auto-sized to fit long names)
  - Bottom:    <vendor name>

Examples:
  # Generate PNGs + a preview contact sheet for all active spools
  python3 tools/niimbot-labels/print_spool_labels.py

  # Only specific spools
  python3 tools/niimbot-labels/print_spool_labels.py --spool 1,4,12

  # Filter by location or material
  python3 tools/niimbot-labels/print_spool_labels.py --location "AMS 1"
  python3 tools/niimbot-labels/print_spool_labels.py --material PLA

  # Send straight to a Niimbot printer via niimprint (optional)
  python3 tools/niimbot-labels/print_spool_labels.py --spool 1,2 --print --model d110 --address AA:BB:CC:DD:EE:FF
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import urllib.request
from pathlib import Path
from typing import Dict, List, Optional, Tuple

try:
    from PIL import Image, ImageDraw, ImageFont
except ImportError:
    sys.exit("Pillow is required. Install with: pip install pillow")

DEFAULT_SPOOLMAN_URL = os.environ.get("SPOOLMAN_URL", "http://localhost:7912")

# Label presets @ 203 DPI
LABEL_PRESETS = {
    "40x12": (320, 96),   # Niimbot D11 / D110 (T12x40)
    "d11": (320, 96),
    "48x30": (384, 240),  # Niimbot B1 / B21 stock 50x30 mm (384px max head width)
    "b1": (384, 240),
    "40x30": (320, 240),
}
LABEL_W = 320
LABEL_H = 96
PAD_X = 8

FONT_CANDIDATES_BOLD = [
    "/System/Library/Fonts/Helvetica.ttc",
    "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
]
FONT_CANDIDATES_REG = [
    "/System/Library/Fonts/Helvetica.ttc",
    "/System/Library/Fonts/Supplemental/Arial.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
]


def load_font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont:
    candidates = FONT_CANDIDATES_BOLD if bold else FONT_CANDIDATES_REG
    for path in candidates:
        if os.path.exists(path):
            try:
                index = 1 if (bold and path.endswith(".ttc")) else 0
                return ImageFont.truetype(path, size=size, index=index)
            except OSError:
                continue
    return ImageFont.load_default()


def text_size(draw: ImageDraw.ImageDraw, text: str, font: ImageFont.ImageFont) -> Tuple[int, int]:
    bbox = draw.textbbox((0, 0), text, font=font)
    return bbox[2] - bbox[0], bbox[3] - bbox[1]


def fit_text(
    draw: ImageDraw.ImageDraw,
    text: str,
    max_w: int,
    start_size: int,
    min_size: int,
    bold: bool = False,
) -> Tuple[str, ImageFont.ImageFont]:
    """Shrink font size until text fits on a single line; ellipsis only as last resort."""
    size = start_size
    while size >= min_size:
        font = load_font(size, bold=bold)
        w, _ = text_size(draw, text, font)
        if w <= max_w:
            return text, font
        size -= 1
    font = load_font(min_size, bold=bold)
    trimmed = text
    while len(trimmed) > 3 and text_size(draw, trimmed + "…", font)[0] > max_w:
        trimmed = trimmed[:-1]
    return trimmed + "…", font


def fetch_spools(base_url: str, include_archived: bool = False) -> List[Dict]:
    url = base_url.rstrip("/") + "/api/v1/spool"
    if include_archived:
        url += "?allow_archived=true"
    with urllib.request.urlopen(url, timeout=10) as resp:
        return json.loads(resp.read().decode("utf-8"))


def wrap_text(
    draw: ImageDraw.ImageDraw,
    text: str,
    max_w: int,
    font: ImageFont.ImageFont,
    max_lines: int = 2,
) -> List[str]:
    """Word-wrap text to fit max_w up to max_lines."""
    words = text.split()
    if not words:
        return []
    lines: List[str] = []
    cur = words[0]
    for word in words[1:]:
        cand = cur + " " + word
        if text_size(draw, cand, font)[0] <= max_w:
            cur = cand
        else:
            lines.append(cur)
            cur = word
            if len(lines) == max_lines - 1:
                break
    remaining = words[len(" ".join(lines).split()):] if lines else words
    last = " ".join(remaining) if lines else cur
    if text_size(draw, last, font)[0] > max_w:
        trimmed = last
        while len(trimmed) > 3 and text_size(draw, trimmed + "…", font)[0] > max_w:
            trimmed = trimmed[:-1]
        last = trimmed.rstrip() + "…"
    lines.append(last)
    return lines


def render_label(spool: Dict, width: int = LABEL_W, height: int = LABEL_H) -> Image.Image:
    """Render a crisp monochrome PNG scaled naturally to the target label size."""
    img = Image.new("RGB", (width, height), "white")
    draw = ImageDraw.Draw(img)

    sid = spool.get("id", "?")
    fil = spool.get("filament") or {}
    vendor_obj = fil.get("vendor") or {}

    num_text = f"{sid}"
    material = (fil.get("material") or "").strip()
    name = (fil.get("name") or f"Filament {fil.get('id', '')}").strip()
    vendor = (vendor_obj.get("name") or "").strip()

    if height >= 180:
        # Tall label layout (e.g. Niimbot B1 50x30 mm = 384x240 px): fills full height!
        pad_x = 12
        left_w = int(width * 0.40)
        num_txt, f_num = fit_text(draw, num_text, left_w - 10, int(height * 0.62), 54, bold=True)
        nw, nh = text_size(draw, num_txt, f_num)
        draw.text((max(4, (left_w - nw) // 2), max(4, (height - nh) // 2 - 8)), num_txt, fill="black", font=f_num)

        div_x = left_w + 4
        draw.line([(div_x, 16), (div_x, height - 16)], fill="black", width=3)

        rx = div_x + 14
        rw = width - rx - pad_x

        y = 18
        if material:
            mat_txt, f_mat = fit_text(draw, material, rw, 36, 20, bold=True)
            draw.text((rx, y), mat_txt, fill="black", font=f_mat)
            y += text_size(draw, mat_txt, f_mat)[1] + 18

        f_name = load_font(28, bold=True)
        lines = wrap_text(draw, name, rw, f_name, max_lines=2)
        if len(lines) == 2 and any(text_size(draw, ln, f_name)[0] > rw for ln in lines):
            f_name = load_font(24, bold=True)
            lines = wrap_text(draw, name, rw, f_name, max_lines=2)
        for ln in lines:
            draw.text((rx, y), ln, fill="black", font=f_name)
            y += text_size(draw, ln, f_name)[1] + 8

        if vendor:
            ven_txt, f_ven = fit_text(draw, vendor, rw, 26, 16, bold=False)
            vh = text_size(draw, ven_txt, f_ven)[1]
            draw.text((rx, max(y + 6, height - vh - 22)), ven_txt, fill="black", font=f_ven)
        return img

    # Compact layout (Niimbot D11 / D110 40x12 mm = 320x96 px)
    left_w = 122
    num_txt, f_num = fit_text(draw, num_text, left_w - 6, 84, 40, bold=True)
    nw, nh = text_size(draw, num_txt, f_num)
    nx = max(2, (left_w - nw) // 2)
    ny = max(0, (height - nh) // 2 - 4)
    draw.text((nx, ny), num_txt, fill="black", font=f_num)

    div_x = left_w + 2
    draw.line([(div_x, 6), (div_x, height - 6)], fill="black", width=2)

    rx = div_x + 10
    rw = width - rx - PAD_X

    if material:
        mat_txt, f_mat = fit_text(draw, material, rw, 22, 14, bold=True)
        draw.text((rx, 6), mat_txt, fill="black", font=f_mat)

    name_txt, f_name = fit_text(draw, name, rw, 19, 13, bold=True)
    draw.text((rx, 36), name_txt, fill="black", font=f_name)

    if vendor:
        ven_txt, f_ven = fit_text(draw, vendor, rw, 16, 12, bold=False)
        draw.text((rx, 66), ven_txt, fill="black", font=f_ven)

    return img


def build_contact_sheet(
    images: List[Tuple[int, Image.Image]],
    out_path: Path,
    label_w: int = LABEL_W,
    label_h: int = LABEL_H,
) -> None:
    cols = 3
    gap = 12
    rows = (len(images) + cols - 1) // cols
    sheet_w = cols * label_w + (cols + 1) * gap
    sheet_h = rows * label_h + (rows + 1) * gap
    sheet = Image.new("RGB", (sheet_w, sheet_h), "#e5e7eb")
    draw = ImageDraw.Draw(sheet)

    for idx, (_sid, im) in enumerate(images):
        r, c = divmod(idx, cols)
        x = gap + c * (label_w + gap)
        y = gap + r * (label_h + gap)
        sheet.paste(im, (x, y))
        draw.rectangle([x - 1, y - 1, x + label_w, y + label_h], outline="#9ca3af", width=1)

    sheet.save(out_path)


def print_via_niimprint(paths: List[Path], model: str, address: Optional[str]) -> None:
    cmd_base = shutil.which("niimprint")
    if not cmd_base:
        sys.exit(
            "niimprint is not installed. Install with:\n"
            "  pip install niimprint\n"
            "Or drag the PNGs in the output folder into https://niim.blue in Chrome/Edge."
        )
    for p in paths:
        cmd = [cmd_base, "-m", model, "-i", str(p)]
        if address:
            cmd.extend(["-a", address])
        print(f"Printing {p.name} ...")
        subprocess.run(cmd, check=True)


def parse_ids(raw: Optional[str]) -> Optional[set]:
    if not raw:
        return None
    out = set()
    for part in raw.split(","):
        part = part.strip()
        if part.isdigit():
            out.add(int(part))
    return out


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate Niimbot T12x40 labels from Spoolman.")
    parser.add_argument("--url", default=DEFAULT_SPOOLMAN_URL, help="Spoolman base URL")
    parser.add_argument(
        "--out",
        default=None,
        help="Output directory for PNGs (default: ~/Downloads/spool-labels or ~/Downloads/spool-labels-b1)",
    )
    parser.add_argument(
        "--size",
        default="d11",
        choices=sorted(LABEL_PRESETS.keys()),
        help="Label size preset (default: d11 = 40x12mm; use b1 = 48x30mm for B1 stock labels)",
    )
    parser.add_argument("--spool", help="Comma-separated spool IDs to include (e.g. 1,4,12)")
    parser.add_argument("--location", help="Filter spools whose location contains this text")
    parser.add_argument("--material", help="Filter spools whose material matches (case-insensitive)")
    parser.add_argument("--include-archived", action="store_true", help="Include archived spools")
    parser.add_argument("--print", dest="do_print", action="store_true", help="Print via niimprint")
    parser.add_argument("--model", default="d110", help="Niimbot model for niimprint (e.g. d11, d110, d101, b1)")
    parser.add_argument("--address", help="Bluetooth MAC/address for niimprint")
    args = parser.parse_args()

    spools = fetch_spools(args.url, include_archived=args.include_archived)
    wanted_ids = parse_ids(args.spool)

    filtered: List[Dict] = []
    for sp in spools:
        sid = sp.get("id")
        if wanted_ids is not None and sid not in wanted_ids:
            continue
        if args.location and args.location.lower() not in (sp.get("location") or "").lower():
            continue
        mat = ((sp.get("filament") or {}).get("material") or "").lower()
        if args.material and args.material.lower() != mat:
            continue
        filtered.append(sp)

    filtered.sort(key=lambda s: int(s.get("id") or 0))
    if not filtered:
        print("No matching spools found.")
        return 1

    label_w, label_h = LABEL_PRESETS[args.size]
    default_out = "spool-labels-b1" if label_h >= 180 else "spool-labels"
    out_dir = Path(args.out) if args.out else (Path.home() / "Downloads" / default_out)
    out_dir.mkdir(parents=True, exist_ok=True)

    rendered: List[Tuple[int, Image.Image]] = []
    paths: List[Path] = []
    for sp in filtered:
        sid = int(sp["id"])
        im = render_label(sp, width=label_w, height=label_h)
        p = out_dir / f"spool-{sid:03d}.png"
        im.save(p, dpi=(203, 203))
        rendered.append((sid, im))
        paths.append(p)

    sheet_path = out_dir / "_preview_sheet.png"
    build_contact_sheet(rendered, sheet_path, label_w=label_w, label_h=label_h)

    print(f"Generated {len(paths)} label PNGs ({label_w}x{label_h}px) in {out_dir}/")
    print(f"Preview sheet: {sheet_path}")

    if args.do_print:
        print_via_niimprint(paths, args.model, args.address)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
