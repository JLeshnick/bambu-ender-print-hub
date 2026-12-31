#!/usr/bin/env python3
"""Draw the printer illustrations in ha-config/www/bambu-hub/assets/ as SVG.

These are original schematic drawings, not manufacturer artwork. Being vector graphics they
stay sharp at any size and weigh a few kilobytes each. Sizes and anchor points match the
overlay coordinates in cards/ams-graphic.js and cards/ender-card.js, so keep them if you
restyle anything.

Usage: python3 dev/make_art.py
"""
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "ha-config/www/bambu-hub/assets"
BODY, BODY_HI, EDGE = "url(#body)", "#3a414c", "#59626f"
DARK, GLASS, METAL = "#14171c", "#1b1f26", "url(#metal)"
BED, PART, PART_HI = "#5b636f", "url(#part)", "#ffb066"
DEFS = """<defs>
<linearGradient id="body" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="#363d48"/><stop offset=".12" stop-color="#2b3038"/><stop offset=".88" stop-color="#2b3038"/><stop offset="1" stop-color="#21252c"/></linearGradient>
<linearGradient id="metal" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#c9d1db"/><stop offset=".5" stop-color="#9aa4b2"/><stop offset="1" stop-color="#69727f"/></linearGradient>
<linearGradient id="part" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="#f79a45"/><stop offset=".6" stop-color="#f08a35"/><stop offset="1" stop-color="#cf6d1d"/></linearGradient>
<linearGradient id="beam" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#525c69"/><stop offset="1" stop-color="#333a45"/></linearGradient>
<linearGradient id="head" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#eef1f5"/><stop offset="1" stop-color="#c3cad4"/></linearGradient>
<linearGradient id="spool" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#99a3b0"/><stop offset=".4" stop-color="#dfe4ea"/><stop offset="1" stop-color="#8d97a5"/></linearGradient>
<linearGradient id="glass" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="#aab6c5" stop-opacity=".55"/><stop offset=".5" stop-color="#7886980" stop-opacity=".38"/><stop offset="1" stop-color="#788698" stop-opacity=".30"/></linearGradient>
</defs>""".replace("#7886980", "#788698")


def n(v):
    return f"{v:.2f}".rstrip("0").rstrip(".")


class Canvas:
    def __init__(self, w, h):
        self.w, self.h, self.items = w, h, []

    def _add(self, tag, fill, line, w, **attrs):
        a = " ".join(f'{k.replace("_", "-")}="{n(v) if isinstance(v, (int, float)) else v}"' for k, v in attrs.items())
        stroke = f' stroke="{line}" stroke-width="{n(w)}"' if line else ""
        self.items.append(f'<{tag} {a} fill="{fill or "none"}"{stroke}/>')

    def box(self, x0, y0, x1, y1, fill=None, line=None, r=0, w=2):
        i = w / 2 if line else 0  # keep the outline inside the box
        self._add("rect", fill, line, w, x=x0 + i, y=y0 + i, width=x1 - x0 - 2 * i, height=max(0.1, y1 - y0 - 2 * i), rx=r)

    def poly(self, pts, fill, line=None, w=2):
        self._add("polygon", fill, line, w, points=" ".join(f"{n(x)},{n(y)}" for x, y in pts), stroke_linejoin="round")

    def line(self, pts, fill, w=2):
        self._add("polyline", None, fill, w, points=" ".join(f"{n(x)},{n(y)}" for x, y in pts), stroke_linecap="round")

    def curve(self, d, color, w):
        self._add("path", None, color, w, d=d, stroke_linecap="round")

    def dot(self, cx, cy, r, fill=None, line=None, w=2):
        self._add("circle", fill, line, w, cx=cx, cy=cy, r=r)

    def glass(self, x0, y0, x1, y1, r=10):
        self.box(x0, y0, x1, y1, "url(#glass)", "#7b8797", r, 3)

    def save(self, name):
        body = "\n".join(self.items)
        used = "\n".join(ln for ln in DEFS.splitlines() if "id=" not in ln or f'url(#{ln.split(chr(34))[1]})' in body)
        svg = (f'<svg xmlns="http://www.w3.org/2000/svg" width="{self.w}" height="{self.h}" '
               f'viewBox="0 0 {self.w} {self.h}">\n{used}\n{body}\n</svg>\n')
        (OUT / name).write_text(svg, encoding="utf-8", newline="\n")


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
        c.box(x, ry - 4, x + 442, ry + 4, METAL)
    if bed_y is not None:
        c.box(x + 30, y + bed_y, x + 416, y + bed_y + 20, BED, EDGE, 4)
        c.box(x + 22, y + bed_y + 20, x + 424, y + bed_y + 34, "#343b46", None, 3)
        if frac is not None:
            tower(c, x + 221, y + bed_y, 190, 300, frac)


def toolhead(c, x, y):
    c.box(x + 10, y, x + 96, y + 128, "url(#head)", "#a7b0bd", 12)
    c.dot(x + 53, y + 78, 27, "#1f242c", "#7b8594", 3)
    c.dot(x + 53, y + 78, 9, "#4b5563")
    c.box(x + 16, y + 128, x + 90, y + 156, "#343b46", None, 5)
    for nx in (x + 38, x + 68):
        c.poly([(nx - 8, y + 156), (nx + 8, y + 156), (nx + 2, y + 170), (nx - 2, y + 170)], "#c08a4a")


def enclosed_printer(lid_open):
    c = Canvas(1050, 1400)
    # Lid
    if lid_open:
        c.glass(262, 64, 786, 412, 12)
        c.box(500, 42, 546, 72, METAL, None, 10)
    else:
        c.glass(248, 252, 800, 412, 26)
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
    c.box(842, 688, 994, 726, "url(#beam)", EDGE, 5)
    c.box(986, 680, 996, 734, "#59626f", None, 3)
    c.save("x2d-ams-open.svg" if lid_open else "x2d-ams-closed.svg")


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
    c.box(X(228), 22, X(274), 136, "url(#spool)", "#8e98a6", 5)
    for i in range(1, 6):
        c.line([(X(228) + i * 7.6, 26), (X(228) + i * 7.6, 132)], "#a3adba", 1)
    c.box(X(222), 14, X(229), 144, "#646e7b", None, 2)
    c.box(X(273), 14, X(280), 144, "#646e7b", None, 2)
    # Frame
    for x0 in (50, 330):
        c.box(X(x0), 156, X(x0 + 28), 552, BODY, EDGE, 2)
    c.box(X(46), 154, X(362), 170, "url(#beam)", EDGE, 2)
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
    c.box(X(30), gantry_y, X(392), gantry_y + 15, "url(#beam)", EDGE, 2)
    c.box(X(6), gantry_y - 14, X(56), gantry_y + 28, "#323a46", EDGE, 5)
    c.box(X(352), gantry_y - 14, X(402), gantry_y + 28, "#323a46", EDGE, 5)
    if head_x is not None:
        hx = X(head_x)
        mid = (136 + gantry_y - 22) / 2
        c.curve(f"M{n(X(251))} 136C{n(X(251))} {n(mid)} {n(hx)} {n(mid)} {n(hx)} {n(gantry_y - 20)}", "#aab4c1", 1.8)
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
    c.save("chamber-empty.svg")
    for i in range(6):
        c = Canvas(442, 588)
        frac = (i + 0.2) / 5.2
        chamber(c, 0, 0, bed_y=180 + 300 * frac, frac=frac)
        c.save(f"chamber-z-{i}.svg")
    c = Canvas(106, 171)
    toolhead(c, 0, 0)
    c.save("chamber-toolhead.svg")

    ender(419, 416, "ender-empty.svg", gantry_y=254)
    c = Canvas(201, 180)
    c.box(28, 10, 168, 142, "#39414d", "#76808e", 12, 4)
    c.dot(112, 76, 38, "#1b1f26", "#76808e", 4)
    c.dot(112, 76, 10, "#4b5563")
    c.poly([(76, 142), (120, 142), (104, 174), (92, 174)], "#c08a4a")
    c.save("ender-toolhead.svg")
    for i in range(6):
        ender(429, 426, f"ender-xy-{i}.svg", head_x=98 + i * 42)
        frac = (i + 0.2) / 5.2
        ender(420, 417, f"ender-z-{i}.svg", gantry_y=round(456 - 200 * frac), head_x=203, frac=frac)


if __name__ == "__main__":
    main()
