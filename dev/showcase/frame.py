#!/usr/bin/env python3
"""Put captured screens into laptop, phone and window frames for the README.

Usage: pip install pillow && python3 dev/showcase/frame.py <folder with captured PNGs>
Writes docs/images/showcase/*.webp
"""
import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

SRC = Path(sys.argv[1])
OUT = Path(__file__).resolve().parents[2] / "docs/images/showcase"
SS = 2  # draw frames at double size, then shrink for smooth edges
BACK = {"dark": ("#14533a", "#0f1b33", "#2b3f7a"), "light": ("#e3f5ea", "#eef3fb", "#d5e2fa")}


def rgb(h):
    return tuple(int(h[i:i + 2], 16) for i in (1, 3, 5))


def rounded(size, r):
    m = Image.new("L", (size[0] * SS, size[1] * SS), 0)
    ImageDraw.Draw(m).rounded_rectangle([0, 0, size[0] * SS - 1, size[1] * SS - 1], r * SS, 255)
    return m.resize(size, Image.LANCZOS)


def clip(im, r):
    out = im.convert("RGBA")
    out.putalpha(ImageChops.multiply(out.getchannel("A"), rounded(out.size, r)))
    return out


def backdrop(w, h, tone, r=44):
    """Soft three-colour diagonal gradient with rounded corners."""
    a, b, c = (rgb(x) for x in BACK[tone])
    small = Image.new("RGB", (64, 64))
    for y in range(64):
        for x in range(64):
            t = (x + y) / 126
            p, q, u = (a, b, t * 2) if t < 0.5 else (b, c, t * 2 - 1)
            small.putpixel((x, y), tuple(round(m + (n - m) * u) for m, n in zip(p, q)))
    return clip(small.resize((w, h), Image.BICUBIC), r)


def shadow(canvas, im, x, y, blur=46, dy=30, strength=0.5):
    pad = blur * 3
    sh = Image.new("RGBA", (im.width + 2 * pad, im.height + 2 * pad), (0, 0, 0, 0))
    ink = Image.new("RGBA", im.size, (2, 6, 18, 255))
    ink.putalpha(im.getchannel("A").point(lambda v: int(v * strength)))
    sh.paste(ink, (pad, pad))
    layer = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    layer.paste(sh.filter(ImageFilter.GaussianBlur(blur)), (x - pad, y - pad + dy))
    layer.putalpha(ImageChops.multiply(layer.getchannel("A"), canvas.getchannel("A")))
    canvas.alpha_composite(layer)
    canvas.alpha_composite(im, (x, y))


def load(name, device, tone):
    return Image.open(SRC / f"{name}-{device}-{tone}.png").convert("RGB")


def fit(im, w):
    return im.resize((w, round(im.height * w / im.width)), Image.LANCZOS)


def window(im, w, tone):
    """Screen with rounded corners and a hairline edge."""
    s = clip(fit(im, w), 20)
    edge = Image.new("RGBA", (s.width * SS, s.height * SS), (0, 0, 0, 0))
    ImageDraw.Draw(edge).rounded_rectangle([1, 1, s.width * SS - 2, s.height * SS - 2], 20 * SS,
                                           outline=(255, 255, 255, 46) if tone == "dark" else (20, 40, 80, 50), width=3)
    s.alpha_composite(edge.resize(s.size, Image.LANCZOS))
    return s


def laptop(im, w):
    """Screen inside a slim dark bezel, standing on an aluminium base."""
    sw = round(w * 0.80)
    scr = fit(im, sw)
    b, top = round(sw * 0.0125), round(sw * 0.022)
    lid_w, lid_h = sw + 2 * b, scr.height + b + top
    base_h = round(w * 0.022)
    out = Image.new("RGBA", (w, lid_h + base_h), (0, 0, 0, 0))
    lid = Image.new("RGBA", (lid_w * SS, lid_h * SS), (0, 0, 0, 0))
    d = ImageDraw.Draw(lid)
    r = round(sw * 0.017) * SS
    d.rounded_rectangle([0, 0, lid_w * SS - 1, (lid_h + 60) * SS], r, "#8d949e")
    d.rounded_rectangle([3 * SS, 3 * SS, (lid_w - 3) * SS - 1, (lid_h + 60) * SS], r - 3 * SS, "#07080a")
    cx, cy = lid_w * SS // 2, top * SS // 2 + SS
    d.ellipse([cx - 5 * SS, cy - 5 * SS, cx + 5 * SS, cy + 5 * SS], "#1b2530")
    lid = lid.resize((lid_w, lid_h), Image.LANCZOS)
    lid.alpha_composite(clip(scr, round(sw * 0.006)), (b, top))
    x = (w - lid_w) // 2
    out.alpha_composite(lid, (x, 0))
    base = Image.new("RGBA", (w * SS, base_h * SS), (0, 0, 0, 0))
    grad = Image.new("RGB", (1, base_h))
    for i in range(base_h):
        t = i / base_h
        v = 214 - 96 * t if t > 0.12 else 236
        grad.putpixel((0, i), (round(v), round(v + 3), round(v + 8)))
    mask = Image.new("L", base.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, -base_h * SS, w * SS - 1, base_h * SS - 1], base_h * SS * 0.8, 255)
    base.paste(grad.resize(base.size), (0, 0), mask)
    n = round(w * 0.06) * SS
    ImageDraw.Draw(base).rounded_rectangle([w * SS // 2 - n, -20 * SS, w * SS // 2 + n, round(base_h * 0.34) * SS], 8 * SS, "#9aa1ab")
    out.alpha_composite(base.resize((w, base_h), Image.LANCZOS), (0, lid_h))
    return out


def font(size):
    for name in ("SFNSRounded.ttf", "segoeuib.ttf", "Arial Bold.ttf", "DejaVuSans-Bold.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return ImageFont.load_default(size)


def phone(im, w):
    """Screen with a status bar, inside a rounded phone body."""
    bar_h = 160  # captured at 3x
    bar_col = im.getpixel((im.width // 2, 4))
    scr = Image.new("RGB", (im.width, im.height + bar_h), bar_col)
    scr.paste(im, (0, bar_h))
    ink = "#ffffff" if sum(bar_col) < 380 else "#0b0f14"
    d = ImageDraw.Draw(scr)
    d.text((150, 84), "9:41", ink, font(52), anchor="lm")
    x = im.width - 292
    for i in range(4):
        d.rounded_rectangle([x + i * 17, 100 - 10 * (i + 1), x + i * 17 + 11, 102], 3, ink)
    for i, r in enumerate((34, 22, 10)):
        d.arc([x + 112 - r, 102 - r, x + 112 + r, 102 + r], 225, 315, ink, 8) if i < 2 else d.ellipse([x + 107, 91, x + 117, 101], ink)
    d.rounded_rectangle([x + 164, 66, x + 236, 102], 11, outline=ink, width=4)
    d.rounded_rectangle([x + 171, 73, x + 222, 95], 5, ink)
    d.rounded_rectangle([x + 240, 78, x + 245, 90], 2, ink)
    d.rounded_rectangle([im.width // 2 - 188, 32, im.width // 2 + 188, 140], 54, "#000000")
    b = round(w * 0.032)
    scr = fit(scr, w - 2 * b)
    h = scr.height + 2 * b
    body = Image.new("RGBA", (w * SS, h * SS), (0, 0, 0, 0))
    d = ImageDraw.Draw(body)
    r = round(w * 0.155) * SS
    d.rounded_rectangle([0, 0, w * SS - 1, h * SS - 1], r, "#a7adb6")
    d.rounded_rectangle([3 * SS, 3 * SS, (w - 3) * SS - 1, (h - 3) * SS - 1], r - 3 * SS, "#050608")
    body = body.resize((w, h), Image.LANCZOS)
    body.alpha_composite(clip(scr, round(w * 0.155) - b), (b, b))
    return body


def save(im, name, q=90):
    OUT.mkdir(parents=True, exist_ok=True)
    im.save(OUT / f"{name}.webp", quality=q, method=6)
    print(name, im.size, (OUT / f"{name}.webp").stat().st_size // 1024, "KB")


def hero(name, desk, phn, tone, phone_tone):
    w, h = 2400, 1500
    c = backdrop(w, h, tone)
    lap = laptop(load(desk, "desktop", tone), 2120)
    shadow(c, lap, 60, (h - lap.height) // 2 - 6, strength=0.55)
    ph = phone(load(phn, "phone", phone_tone), 470)
    shadow(c, ph, w - ph.width - 80, h - ph.height - 90, strength=0.6)
    save(c, name)


def card(name, shot, tone):
    win = window(load(shot, "desktop", tone), 1840, tone)
    c = backdrop(2000, win.height + 160, tone)
    shadow(c, win, 80, 80, strength=0.55 if tone == "dark" else 0.28)
    save(c, name)


def split(name, shot):
    """One screen, light on the left and dark on the right of a slanted line."""
    dark, light = load(shot, "desktop", "dark"), load(shot, "desktop", "light")
    w, h = dark.size
    m = Image.new("L", (w, h), 0)
    ImageDraw.Draw(m).polygon([(0, 0), (round(w * 0.60), 0), (round(w * 0.40), h), (0, h)], 255)
    both = Image.composite(light, dark, m)
    ImageDraw.Draw(both).line([(round(w * 0.60), 0), (round(w * 0.40), h)], "#22c55e", 7)
    lap = laptop(both, 2240)
    c = backdrop(2400, lap.height + 190, "dark")
    shadow(c, lap, 80, 86)
    save(c, name)


def phones(name, shots, tone):
    pics = [phone(load(s, "phone", t), 500) for s, t in shots]
    gap = (2400 - 500 * len(pics)) // (len(pics) + 1)
    c = backdrop(2400, pics[0].height + 200, tone)
    for i, p in enumerate(pics):
        shadow(c, p, gap + i * (500 + gap), 90, strength=0.5)
    save(c, name)


def growth(name):
    """Looping picture of the live 3D view as the print builds up."""
    files = sorted(SRC.glob("grow-*.png"))
    frames = []
    for f in files:
        im = Image.open(f).convert("RGB")
        frames.append(clip(im.resize((640, round(im.height * 640 / im.width)), Image.LANCZOS), 22))
    OUT.mkdir(parents=True, exist_ok=True)
    frames[0].save(OUT / f"{name}.webp", save_all=True, append_images=frames[1:], loop=0, quality=82, method=4,
                   duration=[90] * (len(frames) - 1) + [1800])
    print(name, frames[0].size, (OUT / f"{name}.webp").stat().st_size // 1024, "KB")


if __name__ == "__main__":
    hero("hero", "shelf", "ender", "dark", "light")
    growth("print-growing")
    split("light-and-dark", "analytics")
    for shot, tone in (("shelf", "dark"), ("camera", "dark"), ("live-3d", "dark"), ("ender", "light"), ("log", "light"),
                       ("custom-dropdown", "light"), ("custom-tooltip", "dark"),
                       ("detail-vase", "dark"), ("detail-impeller", "dark"), ("detail-gears", "dark"), ("detail-curves", "dark"),
                       ("queue", "dark"), ("hardware", "dark"), ("schedule", "light"), ("breakdown", "dark"),
                       ("telemetry", "dark"), ("system", "light")):
        if (SRC / f"{shot}-desktop-{tone}.png").exists():
            card(shot, shot, tone)
    phones("phones", [("printer", "dark"), ("camera", "dark"), ("detail-impeller", "dark"), ("analytics", "light")], "dark")
