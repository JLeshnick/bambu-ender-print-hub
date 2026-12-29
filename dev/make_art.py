#!/usr/bin/env python3
"""Draw the printer illustrations in ha-config/www/bambu-hub/assets/.

These are original schematic drawings, not manufacturer artwork. Sizes and anchor points
match the overlay coordinates in cards/ams-graphic.js and cards/ender-card.js, so keep
them if you restyle anything. To use your own pictures, replace the .webp files with
images of the same pixel size.

Usage: pip install pillow && python3 dev/make_art.py
"""
from pathlib import Path

from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "ha-config/www/bambu-hub/assets"
SS = 3  # supersampling
BODY, BODY_HI, EDGE = "#2b3038", "#3a414c", "#59626f"
DARK, GLASS, METAL = "#14171c", "#1b1f26", "#9aa4b2"
BED, PART, PART_HI = "#5b636f", "#f08a35", "#ffb066"


class Canvas:
    def __init__(self, w, h):
        self.size = (w, h)
        self.im = Image.new("RGBA", (w * SS, h * SS), (0, 0, 0, 0))
        self.d = ImageDraw.Draw(self.im)

    def _s(self, pts):
        return [tuple(v * SS for v in p) for p in pts]

    def box(self, x0, y0, x1, y1, fill=None, line=None, r=0, w=2):
        self.d.rounded_rectangle([x0 * SS, y0 * SS, x1 * SS, y1 * SS], r * SS, fill, line, w * SS if line else 0)

    def poly(self, pts, fill, line=None, w=2):
        self.d.polygon(self._s(pts), fill)
        if line:
            self.d.line(self._s(pts + pts[:1]), line, w * SS, joint="curve")

    def line(self, pts, fill, w=2):
        self.d.line(self._s(pts), fill, int(w * SS), joint="curve")

    def dot(self, cx, cy, r, fill=None, line=None, w=2):
        self.d.ellipse([(cx - r) * SS, (cy - r) * SS, (cx + r) * SS, (cy + r) * SS], fill, line, w * SS if line else 0)

    def glass(self, x0, y0, x1, y1, rgba, line, r=10):
        """Translucent panel, blended so whatever is behind stays visible."""
        layer = Image.new("RGBA", self.im.size, (0, 0, 0, 0))
        ImageDraw.Draw(layer).rounded_rectangle([x0 * SS, y0 * SS, x1 * SS, y1 * SS], r * SS, rgba, line, 3 * SS)
        self.im.alpha_composite(layer)
        self.d = ImageDraw.Draw(self.im)

    def save(self, name):
        self.im.resize(self.size, Image.LANCZOS).save(OUT / name, "WEBP", quality=88, method=6)


def tower(c, cx, base, width, height, frac):
    """A simple stepped test tower, revealed from the bottom up as a print progresses."""
    steps = 5
    shown = max(0.04, frac) * height
    for i in range(steps):
        lo, hi = i * height / steps, (i + 1) * height / steps
        if shown <= lo:
            break
        top, half = min(hi, shown), width / 2 * (1 - i * 0.14)
        c.box(cx - half, base - top, cx + half, base - lo, PART)
        c.box(cx - half, base - top, cx - half + 8, base - lo, PART_HI)
        c.line([(cx - half, base - top), (cx + half, base - top)], PART_HI, 2)


def chamber(c, x, y, bed_y=None, frac=None):
    """The 442x588 chamber interior with its top-left corner at (x, y)."""
    c.box(x, y, x + 442, y + 588, GLASS)
    c.box(x + 26, y + 176, x + 416, y + 560, "#20252d", "#2c323c", 6)
    for lx in (x + 14, x + 428):
        c.line([(lx, y + 180), (lx, y + 575)], "#4b5563", 5)
    for ry in (y + 44, y + 113):
        c.line([(x, ry), (x + 442, ry)], METAL, 8)
        c.line([(x, ry - 2), (x + 442, ry - 2)], "#d5dbe3", 2)
    if bed_y is not None:
        c.box(x + 30, y + bed_y, x + 416, y + bed_y + 20, BED, EDGE, 4)
        c.box(x + 22, y + bed_y + 20, x + 424, y + bed_y + 34, "#343b46", None, 3)
        if frac is not None:
            tower(c, x + 221, y + bed_y, 190, 300, frac)


def toolhead(c, x, y):
    c.box(x + 10, y, x + 96, y + 128, "#d7dce3", "#a7b0bd", 12)
    c.dot(x + 53, y + 78, 27, "#1f242c", "#7b8594", 3)
    c.dot(x + 53, y + 78, 9, "#4b5563")
    c.box(x + 16, y + 128, x + 90, y + 156, "#343b46", None, 5)
    for nx in (x + 38, x + 68):
        c.poly([(nx - 8, y + 156), (nx + 8, y + 156), (nx + 2, y + 170), (nx - 2, y + 170)], "#c08a4a")


def enclosed_printer(lid_open):
    c = Canvas(1050, 1400)
    # Lid
    if lid_open:
        c.glass(262, 64, 786, 412, (120, 134, 152, 92), "#6b7685", 12)
        c.box(500, 42, 546, 72, METAL, None, 10)
    else:
        c.glass(248, 252, 800, 412, (120, 134, 152, 130), "#6b7685", 26)
        c.box(500, 398, 548, 414, METAL, None, 5)
    # Filament changer
    c.box(230, 412, 818, 588, BODY, EDGE, 10, 3)
    c.box(268, 430, 782, 582, DARK, None, 6)
    for cx in (326, 458, 591, 724):
        c.box(cx - 30, 446, cx + 30, 500, "#262c35", "#3d4653", 5)
        c.box(cx - 28, 502, cx + 28, 572, "#4a525e", None, 5)
    # Body
    c.box(219, 604, 831, 1352, BODY, EDGE, 14, 3)
    c.box(240, 1346, 290, 1362, "#1b1f26", None, 3)
    c.box(760, 1346, 810, 1362, "#1b1f26", None, 3)
    c.box(268, 704, 782, 1300, DARK, "#454d59", 8, 3)
    c.box(290, 582, 476, 690, "#0d1015", "#59626f", 9, 2)
    chamber(c, 290, 708, 400)
    toolhead(c, 464, 716)
    c.box(752, 960, 766, 1030, METAL, None, 6)
    # External spool arm
    c.box(831, 610, 842, 786, BODY_HI, EDGE, 3)
    c.box(842, 688, 994, 726, "#404854", EDGE, 5)
    c.box(986, 680, 996, 734, "#59626f", None, 3)
    c.save("x2d-ams-open.webp" if lid_open else "x2d-ams-closed.webp")


def ender_head(c, cx, cy):
    c.box(cx - 19, cy - 27, cx + 19, cy + 22, "#39414d", "#76808e", 4)
    c.dot(cx + 5, cy, 10, "#1b1f26", "#76808e", 1)
    c.poly([(cx - 6, cy + 22), (cx + 6, cy + 22), (cx + 2, cy + 31), (cx - 2, cy + 31)], "#c08a4a")


def ender(w, right, name, gantry_y=290, head_x=None, frac=None):
    """Open-frame bed slinger. `right` anchors the frame so stepping frames never jitters."""
    c = Canvas(w, 588)
    dx = right - 416
    X = lambda v: v + dx  # noqa: E731
    # Spool and holder
    c.box(X(200), 62, X(216), 158, BODY_HI, EDGE, 3)
    c.box(X(216), 70, X(288), 80, METAL, None, 3)
    c.box(X(228), 22, X(274), 136, "#c3cad4", "#8e98a6", 5)
    for i in range(1, 6):
        c.line([(X(228) + i * 7.6, 26), (X(228) + i * 7.6, 132)], "#a3adba", 1)
    c.box(X(222), 14, X(229), 144, "#646e7b", None, 2)
    c.box(X(273), 14, X(280), 144, "#646e7b", None, 2)
    # Frame
    for x0 in (50, 330):
        c.box(X(x0), 156, X(x0 + 28), 552, BODY, EDGE, 2)
    c.box(X(46), 154, X(362), 170, BODY_HI, EDGE, 2)
    # Base and bed
    c.box(X(68), 548, X(338), 582, "#252b36", EDGE, 4)
    c.box(X(150), 520, X(256), 550, "#1d222a", None, 3)
    for kx in (108, 300):
        c.box(X(kx - 20), 522, X(kx + 20), 532, "#b4473f", None, 4)
    c.poly([(X(98), 462), (X(308), 462), (X(326), 508), (X(80), 508)], "#30363f", EDGE)
    c.box(X(80), 508, X(326), 517, BED, None, 2)
    if frac is not None:
        tower(c, X(203), 494, 120, 200, frac)
    # Gantry
    c.box(X(30), gantry_y, X(392), gantry_y + 15, "#404854", EDGE, 2)
    c.box(X(6), gantry_y - 14, X(56), gantry_y + 28, "#323a46", EDGE, 5)
    c.box(X(352), gantry_y - 14, X(402), gantry_y + 28, "#323a46", EDGE, 5)
    if head_x is not None:
        hx = X(head_x)
        c.line([(X(251), 136), (X(251) * 0.7 + hx * 0.3, 190), (hx, gantry_y - 22)], "#dfe5ec", 1.4)
        ender_head(c, hx, gantry_y + 6)
    # Screen
    c.box(X(302), 447, X(404), 560, "#0d1015", "#59626f", 6)
    c.save(name)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    enclosed_printer(False)
    enclosed_printer(True)

    c = Canvas(442, 588)
    chamber(c, 0, 0)
    c.save("chamber-empty.webp")
    for i in range(6):
        c = Canvas(442, 588)
        frac = (i + 0.2) / 5.2
        chamber(c, 0, 0, bed_y=180 + 300 * frac, frac=frac)
        c.save(f"chamber-z-{i}.webp")
    c = Canvas(106, 171)
    toolhead(c, 0, 0)
    c.save("chamber-toolhead.webp")

    ender(419, 416, "ender-empty.webp", gantry_y=254)
    c = Canvas(201, 180)
    c.box(28, 10, 168, 142, "#39414d", "#76808e", 12, 4)
    c.dot(112, 76, 38, "#1b1f26", "#76808e", 4)
    c.dot(112, 76, 10, "#4b5563")
    c.poly([(76, 142), (120, 142), (104, 174), (92, 174)], "#c08a4a")
    c.save("ender-toolhead.webp")
    for i in range(6):
        ender(429, 426, f"ender-xy-{i}.webp", head_x=98 + i * 42)
        frac = (i + 0.2) / 5.2
        ender(420, 417, f"ender-z-{i}.webp", gantry_y=round(456 - 200 * frac), head_x=203, frac=frac)


if __name__ == "__main__":
    main()
