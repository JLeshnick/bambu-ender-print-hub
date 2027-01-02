#!/usr/bin/env python3
"""Fill a throwaway install with believable sample data for README screenshots.

  demo_data.py seed                       spools, hardware, print history, 3D models, queue, health data
  demo_data.py states URL TOKEN PREFIX    keep both printers' entities alive; reads /tmp/demo_mode (idle|live)

Never run this on a stack you use: it writes straight into the print log.
"""
import datetime as dt
import io
import json
import math
import pathlib
import random
import sqlite3
import sys
import time
import urllib.error
import urllib.request
import zipfile
from zoneinfo import ZoneInfo

ROOT = pathlib.Path(__file__).resolve().parents[2]
if (pathlib.Path.home() / "3dprint-stack").is_dir():
    ROOT = pathlib.Path.home() / "3dprint-stack"
TZ = ZoneInfo("America/New_York")
SPOOLMAN = "http://127.0.0.1:7912/api/v1"
rnd = random.Random(11)

# id, vendor, name, material, colour(s), remaining g, price, where it is loaded, density, hotend C, bed C
SPOOLS = [
    (1, "Bambu Lab", "PLA Matte Charcoal", "PLA", "334155", 742, 19.99, "ams_1_tray_1", 1.32, 220, 55),
    (2, "Polymaker", "PolyTerra Arctic Teal", "PLA", "2DD4BF", 581, 17.99, "ams_1_tray_2", 1.31, 215, 55),
    (3, "Polymaker", "PA6-CF Carbon Fiber Nylon", "PA6-CF", "27272A", 488, 69.99, "ams_1_tray_3", 1.17, 290, 80),
    (4, "Bambu Lab", "PLA Silk Aurora", "PLA", "EC4899,8B5CF6,38BDF8", 428, 24.99, "ams_1_tray_4", 1.24, 225, 55),
    (5, "Polymaker", "PETG-CF Arctic Grey", "PETG-CF", "64748B", 655, 34.99, "externalspool2_external_spool", 1.29, 255, 75),
    (6, "eSUN", "PLA+ Signal Orange", "PLA", "F58A34", 517, 18.50, "ender", 1.24, 215, 60),
    (7, "Bambu Lab", "PC-CF Polycarbonate", "PC-CF", "1E293B", 812, 74.99, "", 1.20, 295, 100),
    (8, "Prusament", "ASA Galaxy Black", "ASA", "2E303A", 690, 34.99, "", 1.07, 260, 100),
    (9, "Overture", "PLA Matte Forest", "PLA", "15803D", 614, 16.99, "", 1.31, 220, 55),
    (10, "Bambu Lab", "TPU 95A HF Signal Blue", "TPU", "2563EB", 884, 34.99, "", 1.21, 230, 35),
    (11, "Polymaker", "PETG Translucent Red", "PETG", "DC2626", 838, 21.99, "", 1.27, 245, 75),
    (12, "Bambu Lab", "PLA Basic Jade White", "PLA", "E8EDF2", 913, 19.99, "", 1.24, 220, 55),
    (13, "Prusament", "PETG Galaxy Black", "PETG", "3F3F5A", 118, 29.99, "", 1.27, 250, 80),
    (14, "Polymaker", "PolyLite ASA Aero White", "ASA", "CBD5E1", 960, 29.99, "", 1.07, 260, 100),
    (15, "Bambu Lab", "PLA-CF Lava Grey", "PLA-CF", "4B5563", 392, 31.99, "", 1.29, 225, 55),
    (16, "Sunlu", "PLA+ Lemon Yellow", "PLA", "FACC15", 286, 13.99, "", 1.24, 215, 55),
    (17, "Bambu Lab", "ABS Silver", "ABS", "94A3B8", 725, 22.99, "", 1.05, 265, 95),
    (18, "Bambu Lab", "Support for PLA/PETG", "SUPPORT", "F1F5F9", 460, 34.99, "", 1.26, 220, 55),
    (19, "Hatchbox", "PLA Wood Walnut", "PLA", "92623A", 447, 24.99, "", 1.15, 210, 55),
    (20, "Siraya Tech", "PAHT-CF Glass-Reinforced", "PAHT-CF", "18181B", 145, 79.99, "", 1.18, 295, 90),
]
BY_ID = {s[0]: s for s in SPOOLS}

# Build plates & nozzles for Hardware Inventory (SQLite v12)
HARDWARE = [
    # X2D plates
    ("plate", "x2d", "Bambu Textured PEI", "Bambu Lab", "256×256 mm", "", "textured_pei_plate", "bambu_textured_pei", "#D9A441", "active", "x2d:plate", "Default workhorse plate"),
    ("plate", "x2d", "Smooth PEI / High Temp", "Bambu Lab", "256×256 mm", "", "high_temp_plate", "bambu_smooth_pei", "#334155", "active", "", "Used for PA6-CF & PC-CF"),
    ("plate", "x2d", "CryoGrip Pro Glacier", "BIQU", "256×256 mm", "", "cool_plate", "biqu_glacier", "#3B7FA8", "active", "", "Low-temp PLA & PETG grip"),
    ("plate", "x2d", "Engineering Plate", "Bambu Lab", "256×256 mm", "", "engineering_plate", "bambu_engineering", "#64748B", "active", "", "Glue stick for nylon/PC"),
    # X2D nozzles
    ("nozzle", "x2d", "0.4mm Hardened #1", "Bambu Lab", "Hardened Steel", "0.4", "", "nozzle_hardened", "#64748B", "active", "x2d:left", "Primary CF/GF left nozzle"),
    ("nozzle", "x2d", "0.4mm Hardened #2", "Bambu Lab", "Hardened Steel", "0.4", "", "nozzle_hardened", "#64748B", "active", "x2d:right", "Matched right dual-extruder"),
    ("nozzle", "x2d", "0.2mm Stainless", "Bambu Lab", "Stainless Steel", "0.2", "", "nozzle_stainless", "#CBD5E1", "active", "", "Fine text & keycaps"),
    ("nozzle", "x2d", "0.6mm High Flow", "Bambu Lab", "Hardened Steel", "0.6", "", "nozzle_highflow", "#475569", "active", "", "High-flow PA6-CF / PETG-CF"),
    ("nozzle", "x2d", "0.8mm Hardened", "Bambu Lab", "Hardened Steel", "0.8", "", "nozzle_hardened", "#334155", "active", "", "Fast structural prototypes"),
    # Ender S1+ hardware
    ("plate", "ender_s1_plus", "Ender Textured PEI", "Creality", "310×315 mm", "", "textured_pei_plate", "ender_pei", "#CA8A04", "active", "ender_s1_plus:plate", "Magnetic spring steel"),
    ("nozzle", "ender_s1_plus", "0.4mm Brass Volcano", "Creality", "Brass", "0.4", "", "nozzle_brass", "#EAB308", "active", "ender_s1_plus:nozzle", "PLA / PETG utility printing"),
]


def api(method, path, body=None):
    req = urllib.request.Request(f"{SPOOLMAN}/{path}", method=method, headers={"Content-Type": "application/json"},
                                 data=None if body is None else json.dumps(body).encode())
    with urllib.request.urlopen(req, timeout=15) as resp:
        return json.loads(resp.read() or b"null")


def seed_spools(prefix):
    for kind, key in (("spool", "active_tray"), ("filament", "k_value_left"), ("filament", "k_value_right")):
        try:
            api("POST", f"field/{kind}/{key}", {"name": key, "field_type": "text"})
        except urllib.error.HTTPError as exc:
            print("field", key, exc.code)
    vendors = {}
    for sid, vendor, name, mat, color, remaining, price, slot, density, noz_c, bed_c in SPOOLS:
        if vendor not in vendors:
            vendors[vendor] = api("POST", "vendor", {"name": vendor})["id"]
        fil = {
            "name": name, "vendor_id": vendors[vendor], "material": mat, "price": price,
            "density": density, "diameter": 1.75, "weight": 1000, "spool_weight": 250,
            "settings_extruder_temp": noz_c, "settings_bed_temp": bed_c,
            "extra": {
                "k_value_left": json.dumps(f"0.0{rnd.randint(15, 25)}"),
                "k_value_right": json.dumps(f"0.0{rnd.randint(28, 44)}"),
            },
        }
        if "," in color:
            fil.update(multi_color_hexes=color, multi_color_direction="coaxial")
        else:
            fil["color_hex"] = color
        fid = api("POST", "filament", fil)["id"]
        spool = {"filament_id": fid, "remaining_weight": remaining, "price": price}
        if slot == "ender":
            spool["location"] = "Ender S1+ - Spool Holder"
        elif slot:
            spool["extra"] = {"active_tray": json.dumps(f"{prefix}_{slot}")}
        got = api("POST", "spool", spool)["id"]
        assert got == sid == fid, "seed needs an empty Spoolman"


def seed_hardware():
    db = sqlite3.connect(ROOT / "files/db/prints.db")
    tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if "hardware_items" not in tables:
        db.close()
        return {}
    now = dt.datetime.now(TZ)
    ids = {}
    for i, (kind, pid, name, brand, spec, sz, bed_type, style, color, status, slot, note) in enumerate(HARDWARE, 1):
        serviced = (now - dt.timedelta(days=rnd.randint(6, 42))).isoformat(timespec="seconds") if i in (1, 2, 5, 6, 10) else ""
        srv_note = {"1": "Washed with warm dish soap", "2": "Fresh glue stick coat", "5": "Cold pull + wire brush", "6": "Cold pull", "10": "IPA wipe down"}.get(str(i), "")
        cur = db.execute(
            """INSERT INTO hardware_items
               (kind, printer_id, name, brand, spec, nozzle_size_mm, slicer_bed_type, visual_style, accent_color, status, installed_slot, notes, created_at, updated_at, last_serviced_at, service_note)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (kind, pid, name, brand, spec, sz, bed_type, style, color, status, slot, note,
             (now - dt.timedelta(days=140)).isoformat(timespec="seconds"), now.isoformat(timespec="seconds"), serviced, srv_note),
        )
        ids[name] = cur.lastrowid
    db.commit()
    db.close()
    print(f"Seeded {len(ids)} hardware items")
    return ids


# --- 3D models -------------------------------------------------------------------------------

def lobed(base, amp, lobes, twist, belly):
    def radius(a, t):
        swell = 1 + belly * math.sin(math.pi * min(1, t * 1.05))
        return base * swell * (1 + amp * math.cos(lobes * (a + twist * t)))
    return radius


def rounded_square(size):
    def radius(a, t):
        c, s = abs(math.cos(a)), abs(math.sin(a))
        return size / (c ** 8 + s ** 8) ** (1 / 8)
    return radius


def gear(base, teeth):
    def radius(a, t):
        return base * (1 + 0.075 * math.tanh(6 * math.sin(teeth * a)))
    return radius


def louvered_housing(w, d):
    def radius(a, t):
        c, s = abs(math.cos(a)), abs(math.sin(a))
        box = min(w / max(c, 1e-4), d / max(s, 1e-4))
        rib = 1 + 0.04 * math.sin(t * math.pi * 16)
        return min(box, 68) * rib
    return radius


# shape, height mm, layer height
MODELS = {
    "Twisted Planter": (lobed(44, 0.11, 8, 1.8, 0.24), 108, 0.4),
    "Spiral Vase": (lobed(34, 0.16, 5, 2.6, 0.34), 152, 0.5),
    "Gridfinity Bin 2x2": (rounded_square(41.5), 42, 0.28),
    "Planetary Gear Set": (gear(46, 22), 18, 0.2),
    "Desk Lamp Shade": (lobed(58, 0.05, 12, 0.9, -0.30), 118, 0.5),
    "Enclosure Vent Louver": (louvered_housing(56, 40), 34, 0.28),
}


def slices(name):
    """Yield (z, [(feature, points)]) for each layer."""
    radius, height, lh = MODELS[name]
    count = int(height / lh)
    step = 160 if "Gear" not in name else 440
    for i in range(count):
        t, z = i / count, (i + 1) * lh
        paths = []
        solid = i < 4 or ("Gear" in name and i >= count - 4)
        for inset, feature in ((0.9, "Inner wall"), (0.0, "Outer wall")):
            paths.append((feature, [(128 + (radius(a, t) - inset) * math.cos(a), 128 + (radius(a, t) - inset) * math.sin(a))
                                    for a in (2 * math.pi * k / step for k in range(step + 1))]))
        if "Gear" in name:
            paths.append(("Inner wall", [(128 + 15 * math.cos(a), 128 + 15 * math.sin(a)) for a in (2 * math.pi * k / 60 for k in range(61))]))
        if solid or ("Gear" in name and i % 2 == 0):
            gap = 0.9 if solid else 4.0
            hole = 15.5 if "Gear" in name else 0
            pts, y = [], -90.0
            while y < 90:
                xs = [x for x in (v * 0.8 for v in range(-115, 116))
                      if hole < math.hypot(x, y) < radius(math.atan2(y, x), t) - 1.4]
                if xs:
                    runs, run = [], [xs[0]]
                    for a, b in zip(xs, xs[1:]):
                        if b - a > 1:
                            runs.append(run)
                            run = []
                        run.append(b)
                    runs.append(run)
                    for r in runs:
                        pts.append([(128 + r[0], 128 + y), (128 + r[-1], 128 + y)])
                y += gap
            for seg in pts:
                paths.append(("Bottom surface" if i < 4 else ("Top surface" if solid else "Sparse infill"), seg))
        yield z, paths


def gcode(name, colors):
    lh = MODELS[name][2]
    pal = colors if isinstance(colors, (list, tuple)) else [colors]
    out = [f"; filament_colour = {';'.join('#' + c for c in pal)}", f"; layer_height = {lh}", "; line_width = 0.42", "G90", "M83"]
    for idx, (z, paths) in enumerate(slices(name)):
        out += ["; CHANGE_LAYER", f"G1 Z{z:.2f} F600"]
        if len(pal) > 1:
            t_idx = 1 if idx % 6 in (4, 5) else 0
            out.append(f"T{t_idx}")
        last = None
        for feature, pts in paths:
            if feature != last:
                out.append(f"; FEATURE: {feature}")
                last = feature
            out.append(f"G0 X{pts[0][0]:.2f} Y{pts[0][1]:.2f}")
            out += [f"G1 X{x:.2f} Y{y:.2f} E0.04" for x, y in pts[1:]]
    return "\n".join(out) + "\n", int(MODELS[name][1] / lh)


def sliced_3mf(name, colors):
    text, layers = gcode(name, colors)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("Metadata/plate_1.gcode", text)
        zf.writestr("Metadata/slice_info.config", '<config><plate><metadata key="index" value="1"/></plate></config>')
        zf.writestr("3D/3dmodel.model", '<model unit="millimeter"><resources/><build/></model>')
    return buf.getvalue(), layers


def cover(name, color, path):
    """Small shaded picture of the model for the print log."""
    from PIL import Image, ImageDraw

    im = Image.new("RGBA", (1024, 1024), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    base = tuple(int(color[i:i + 2], 16) for i in (0, 2, 4))
    height = MODELS[name][1]
    scale = 880 / max(height + 62, 130)
    cy = 512 + (height * 0.86 * scale) / 2 - 10
    for z, paths in slices(name):
        for feature, pts in paths:
            if feature == "Inner wall":
                continue
            for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
                nx, ny = (y1 - y0), -(x1 - x0)
                ln = math.hypot(nx, ny) or 1
                lit = 0.62 + 0.38 * max(-1, min(1, (nx * -0.55 + ny * -0.8) / ln))
                if feature != "Outer wall":
                    lit = 0.95
                p = [(512 + (x - 128) * scale, cy - (z * 0.86 + (y - 128) * 0.42) * scale) for x, y in ((x0, y0), (x1, y1))]
                if feature == "Outer wall" and (y0 + y1) / 2 > 128 + 8 and z < height - 1.2:
                    continue
                d.line(p, fill=tuple(min(255, int(c * lit + 22)) for c in base) + (255,), width=6)
    path.parent.mkdir(parents=True, exist_ok=True)
    im.resize((512, 512), Image.LANCZOS).save(path)


# --- print history ---------------------------------------------------------------------------

JOBS = [  # name, minutes, grams, spools, model for 3D viewer, plate name, left nozzle, right nozzle
    ("Twisted Planter", 212, 118, (2,), "Twisted Planter", "Bambu Textured PEI", "0.4mm Hardened #1", ""),
    ("Spiral Vase", 164, 74, (4,), "Spiral Vase", "Bambu Textured PEI", "0.4mm Hardened #1", ""),
    ("Gridfinity Bin 2x2", 96, 52, (1,), "Gridfinity Bin 2x2", "CryoGrip Pro Glacier", "0.4mm Hardened #1", ""),
    ("Planetary Gear Set", 188, 87, (5, 12), "Planetary Gear Set", "Bambu Textured PEI", "0.4mm Hardened #1", "0.4mm Hardened #2"),
    ("Enclosure Vent Louver", 146, 68, (3,), "Enclosure Vent Louver", "Smooth PEI / High Temp", "0.6mm High Flow", ""),
    ("Desk Lamp Shade", 305, 141, (12,), "Desk Lamp Shade", "CryoGrip Pro Glacier", "0.4mm Hardened #1", ""),
    ("Voron Stealthburner Shroud", 198, 94, (7,), None, "Engineering Plate", "0.4mm Hardened #1", ""),
    ("Camera Gimbal Mount", 112, 46, (3, 18), None, "Smooth PEI / High Temp", "0.4mm Hardened #1", "0.4mm Hardened #2"),
    ("Drill Battery Wall Dock", 244, 152, (5,), None, "Bambu Textured PEI", "0.6mm High Flow", ""),
    ("AMS Desiccant Pod x4", 136, 78, (8,), None, "Smooth PEI / High Temp", "0.4mm Hardened #1", ""),
    ("Cable Chain x24", 168, 83, (17,), None, "Smooth PEI / High Temp", "0.4mm Hardened #1", ""),
    ("CNC Dust Shoe", 268, 174, (15,), None, "Bambu Textured PEI", "0.6mm High Flow", ""),
    ("TPU Shock Foot x4", 76, 39, (10,), None, "Bambu Textured PEI", "0.4mm Hardened #1", ""),
    ("Solder Fume Extractor", 318, 186, (14, 1), None, "Engineering Plate", "0.4mm Hardened #1", "0.4mm Hardened #2"),
    ("Router Edge Guide", 154, 88, (20,), None, "Engineering Plate", "0.6mm High Flow", ""),
    ("Caliper Wall Holder", 68, 34, (1,), None, "CryoGrip Pro Glacier", "0.4mm Hardened #1", ""),
    ("MagSafe Desk Stand", 142, 76, (1, 12), None, "CryoGrip Pro Glacier", "0.4mm Hardened #1", "0.4mm Hardened #2"),
    ("Drybox PTFE Feedthru x4", 54, 22, (11,), None, "Bambu Textured PEI", "0.4mm Hardened #1", ""),
    ("Headphone Stand", 341, 168, (1, 2), None, "Bambu Textured PEI", "0.4mm Hardened #1", "0.4mm Hardened #2"),
    ("Drawer Organizer", 228, 124, (9,), None, "CryoGrip Pro Glacier", "0.4mm Hardened #1", ""),
    ("Hex Shelf Bracket", 174, 96, (8,), None, "Smooth PEI / High Temp", "0.4mm Hardened #1", ""),
    ("Keycap Set (18u)", 84, 21, (16, 12), None, "CryoGrip Pro Glacier", "0.2mm Stainless", "0.4mm Hardened #2"),
    ("Tool Holder Rail", 256, 133, (5,), None, "Bambu Textured PEI", "0.6mm High Flow", ""),
    ("Watering Globe", 92, 40, (11,), None, "Bambu Textured PEI", "0.4mm Hardened #1", ""),
    ("Succulent Pot", 127, 66, (19,), None, "Bambu Textured PEI", "0.4mm Hardened #1", ""),
    ("Bearing Fidget", 58, 24, (12, 1), None, "CryoGrip Pro Glacier", "0.4mm Hardened #1", "0.4mm Hardened #2"),
]
ENDER_JOBS = [
    ("Gridfinity Baseplate 4x4", 268, 143, (6,), None, "Ender Textured PEI", "0.4mm Brass Volcano", ""),
    ("Monitor Riser Foot x4", 312, 178, (6,), None, "Ender Textured PEI", "0.4mm Brass Volcano", ""),
    ("Shop Vac Adapter 63mm", 194, 92, (9,), None, "Ender Textured PEI", "0.4mm Brass Volcano", ""),
    ("Spool Rack Arm", 287, 151, (6,), None, "Ender Textured PEI", "0.4mm Brass Volcano", ""),
    ("Workshop Parts Tray", 216, 122, (13,), None, "Ender Textured PEI", "0.4mm Brass Volcano", ""),
    ("Plant Drip Tray", 233, 129, (19,), None, "Ender Textured PEI", "0.4mm Brass Volcano", ""),
    ("LED Light Bar Clip x6", 74, 32, (16,), None, "Ender Textured PEI", "0.4mm Brass Volcano", ""),
    ("Clamp Handle", 88, 41, (6,), None, "Ender Textured PEI", "0.4mm Brass Volcano", ""),
]
SLICER = """layer_height = 0.2
wall_loops = 4
top_shell_layers = 5
bottom_shell_layers = 4
sparse_infill_density = 20%
sparse_infill_pattern = gyroid
outer_wall_speed = 200
inner_wall_speed = 300
sparse_infill_speed = 330
default_acceleration = 10000
nozzle_temperature = 220
bed_temperature = 60
enable_support = 0
brim_type = auto_brim
seam_position = aligned"""


def dur(mins):
    h, m = divmod(int(mins), 60)
    return f"{h}h {m}m" if h else f"{m}m"


def build_history():
    now = dt.datetime.now(TZ)
    out = []
    for printer, jobs, chance, night in (("x2d", JOBS, 0.82, 21), ("ender_s1_plus", ENDER_JOBS, 0.42, 20)):
        recent = [jobs[i] for i in ((5, 4, 3, 2, 1, 0) if printer == "x2d" else (4, 1, 0))]
        for back in range(118, -1, -1):
            day = (now - dt.timedelta(days=back)).replace(hour=0, minute=0, second=0, microsecond=0)
            cursor = day + dt.timedelta(minutes=rnd.randint(7 * 60, 11 * 60))
            for slot in range(3):
                weekend = day.weekday() >= 5
                if back < 6 and slot == 0 and recent:
                    job = recent.pop(0)
                elif back < 6 or rnd.random() > (chance if slot == 0 else 0.36 + 0.2 * weekend):
                    continue
                else:
                    job = rnd.choice(jobs)
                mins = job[1] * rnd.uniform(0.94, 1.08)
                start, end = cursor, cursor + dt.timedelta(minutes=mins)
                if end > now - dt.timedelta(minutes=150) or start.hour >= night:
                    break
                r = rnd.random()
                status = "Success" if back < 6 or r > 0.08 else ("Failed" if r > 0.032 else "Cancelled")
                done = 1.0 if status == "Success" else rnd.uniform(0.14, 0.72)
                end = start + dt.timedelta(minutes=mins * done)
                out.append((start, end, printer, job, status, done))
                cursor = end + dt.timedelta(minutes=rnd.randint(35, 170))
    return sorted(out, key=lambda x: x[0])


def seed_prints(prefix, hw_ids):
    db = sqlite3.connect(ROOT / "files/db/prints.db")
    cols = {r[1] for r in db.execute("PRAGMA table_info(prints)")}
    tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    tags = ["Functional", "Workshop", "Personal", "Engineering", "Gift", ""]
    spans, latest = [], {}
    for start, end, printer, (name, _m, grams, sids, model, plate_nm, l_noz, r_noz), status, done in build_history():
        g = round(grams * done * rnd.uniform(0.97, 1.03), 1)
        shares = [1.0] if len(sids) == 1 else [0.70, 0.30]
        cost = sum(g * sh * BY_ID[s][6] / 1000 for s, sh in zip(sids, shares))
        left = g if len(sids) == 1 else round(g * 0.70, 1)
        bambu = printer == "x2d"
        is_eng = any(BY_ID[s][3] in ("PA6-CF", "PC-CF", "PAHT-CF", "ASA", "ABS", "PETG-CF") for s in sids)
        tag = "Engineering" if (is_eng and rnd.random() < 0.55) else rnd.choice(tags)
        row = {
            "print_name": name, "status": status, "started_at": start.isoformat(timespec="seconds"), "finished_at": end.isoformat(timespec="seconds"),
            "duration": dur((end - start).total_seconds() / 60), "filament": ", ".join(f"{BY_ID[s][1]} {BY_ID[s][2]}" for s in sids),
            "filament_id": ",".join(map(str, sids)), "spool_id": ",".join(map(str, sids)), "filament_weight_g": g, "filament_cost": round(cost, 2),
            "bed_type": plate_nm, "left_nozzle": l_noz, "right_nozzle": r_noz if bambu and len(sids) > 1 else "",
            "left_weight_g": left, "right_weight_g": round(g - left, 1),
            "left_k_value": "0.020" if bambu else "", "right_k_value": "0.036" if bambu and len(sids) > 1 else "",
            "tags": tag, "notes": {"Failed": "Corner lift on brim — cleaned plate & bumped bed +5°", "Cancelled": f"Cancelled at {done:.0%}"}.get(status, ""),
            "slicer_settings": SLICER, "raw_telemetry": "{}", "printer_id": printer, "run_key": f"demo:{printer}:{int(start.timestamp())}",
            "created_at": end.isoformat(timespec="seconds"), "updated_at": end.isoformat(timespec="seconds"),
            "plate_id": hw_ids.get(plate_nm),
            "left_nozzle_id": hw_ids.get(l_noz),
            "right_nozzle_id": hw_ids.get(r_noz) if (bambu and len(sids) > 1) else None,
        }
        row = {k: v for k, v in row.items() if k in cols}
        pid = db.execute(f"INSERT INTO prints ({','.join(row)}) VALUES ({','.join('?' * len(row))})", list(row.values())).lastrowid
        for i, (s, sh) in enumerate(zip(sids, shares)):
            db.execute("INSERT INTO print_spools (print_id, seq, spool_id, filament_id, filament_name, material, color_hex, extruder, grams) VALUES (?,?,?,?,?,?,?,?,?)",
                       (pid, i, s, s, f"{BY_ID[s][1]} {BY_ID[s][2]}", BY_ID[s][3], "#" + BY_ID[s][4].split(",")[0], "left" if i == 0 else "right", round(g * sh, 1)))
        spans.append({"id": pid, "printer": printer, "start": start.timestamp() * 1000, "end": end.timestamp() * 1000, "name": name})
        if model and bambu and status == "Success":
            latest[model] = (pid, start, sids, end)

    # Seed realistic pauses & AMS auto-refill events for staggered telemetry markers
    pid, start, _sids, _end = latest["Planetary Gear Set"]
    at1 = start + dt.timedelta(minutes=68)
    db.execute("INSERT INTO print_pauses (print_id, task_name, paused_at, resumed_at, paused_s, progress_pct, layer, total_layers, reason, end_reason) VALUES (?,?,?,?,?,?,?,?,?,?)",
               (pid, "Planetary Gear Set", at1.isoformat(), (at1 + dt.timedelta(minutes=6)).isoformat(), 360, 38, 34, 90, "Swapped filament", "resumed"))
    if "print_events" in tables:
        ev_at = start + dt.timedelta(minutes=71)
        db.execute(
            """INSERT INTO print_events
               (print_id, event_type, event_at, progress_pct, layer, from_slot, to_slot, from_spool_id, to_spool_id, hms_code, summary, details_json, created_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (pid, "ams_auto_refill", ev_at.isoformat(), 38.0, 34, "tray_1", "tray_3", 1, 3, "",
             "AMS auto-refill T1→T3", json.dumps({"from_slot": "tray_1", "to_slot": "tray_3"}), ev_at.isoformat()),
        )
    tp_pid, tp_start, _tp_sids, _tp_end = latest["Twisted Planter"]
    if "print_events" in tables:
        for mins, kind, pct, lyr, f_sl, t_sl, f_sp, t_sp, hms, sum_txt, det in (
            (54, "ams_auto_refill", 26.0, 70, "tray_2", "tray_4", 2, 4, "", "AMS auto-refill T2→T4", {"from_slot": "tray_2", "to_slot": "tray_4"}),
            (61, "hms_error", 29.0, 78, "", "", None, None, "0700200000020001", "HMS 0700-2000-0002-0001", {"hms": "0700200000020001"}),
        ):
            ts_iso = (tp_start + dt.timedelta(minutes=mins)).isoformat()
            db.execute(
                """INSERT INTO print_events
                   (print_id, event_type, event_at, progress_pct, layer, from_slot, to_slot, from_spool_id, to_spool_id, hms_code, summary, details_json, created_at)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (tp_pid, kind, ts_iso, pct, lyr, f_sl, t_sl, f_sp, t_sp, hms, sum_txt, json.dumps(det), ts_iso),
            )
    db.commit()
    db.close()

    for model, (pid, start, sids, _end) in latest.items():
        cols_hex = [BY_ID[s][4].split(",")[0] for s in sids]
        blob, _ = sliced_3mf(model, cols_hex)
        folder = ROOT / "files/printed-3mf" / f"{start:%Y-%m-%d_%H-%M-%S}_{model.replace(' ', '_')}"
        folder.mkdir(parents=True, exist_ok=True)
        (folder / f"{model}.gcode.3mf").write_bytes(blob)
        cover(model, cols_hex[0], ROOT / f"files/snapshots/covers/{pid}.png")

    blob, _ = sliced_3mf("Twisted Planter", ["2DD4BF"])
    cache = ROOT / "ha-config/www/media/ha-bambulab/demo/prints/cache"
    cache.mkdir(parents=True, exist_ok=True)
    (cache / "Twisted Planter.gcode.3mf").write_bytes(blob)
    pathlib.Path("/tmp/demo_spans.json").write_text(json.dumps({"spans": spans, "featured": {k: v[0] for k, v in latest.items()}}))
    print(f"Seeded {len(spans)} prints")
    return {k: v[0] for k, v in latest.items()}


def seed_files(featured):
    now = int(time.time())
    www = ROOT / "ha-config/www"
    state_dir = ROOT / "files/state"
    state_dir.mkdir(parents=True, exist_ok=True)
    items = []
    for i, (name, sid, printer, prio, g, d, noz, note, status) in enumerate([
        ("Enclosure Vent Louver", 3, "x2d", "High", 68, "2h 26m", "0.6mm", "Dry PA6-CF 8h @ 80°C first", "queued"),
        ("Voron Stealthburner Shroud", 7, "x2d", "High", 94, "3h 18m", "0.4mm", "Use Engineering Plate + glue", "queued"),
        ("Drill Battery Wall Dock", 5, "x2d", "Normal", 152, "4h 4m", "0.6mm", "5 walls, 25% gyroid", "queued"),
        ("TPU Shock Foot x4", 10, "x2d", "Normal", 39, "1h 16m", "0.4mm", "External spool only (TPU)", "queued"),
        ("AMS Desiccant Pod x4", 8, "x2d", "Normal", 78, "2h 16m", "0.4mm", "Needs ASA Galaxy Black", "queued"),
        ("Spool Rack Arm", 6, "ender_s1_plus", "Normal", 151, "4h 47m", "0.4mm", "Print two for wall rack", "queued"),
        ("Shop Vac Adapter 63mm", 9, "ender_s1_plus", "Low", 92, "3h 14m", "0.4mm", "Check snug hose fit", "queued"),
    ]):
        s = BY_ID[sid]
        items.append({"id": f"demo-{i}", "printer_id": printer, "name": name, "priority": prio, "status": status, "material": s[3],
                      "filament": f"{s[1]} {s[2]}", "color": "#" + s[4].split(",")[0], "spool_id": sid, "nozzle": noz, "est_grams": g,
                      "est_duration": d, "notes": note, "cover_url": f"/local/snapshots/covers/{featured[name]}.png" if name in featured else "",
                      "source_print_id": None, "created_ms": (now - 3600 * (i + 2)) * 1000})
    q_json = json.dumps({"items": items, "updated_ms": now * 1000})
    (www / "print_queue.json").write_text(q_json)
    (state_dir / "print_queue.json").write_text(q_json)
    pi_json = json.dumps({
        "ts": now, "model": "Raspberry Pi 5 Model B Rev 1.0 (8 GB)", "uptime": {"human": "23d 6h", "seconds": 2008800}, "cpu_pct": 7.2, "load": [0.31, 0.27, 0.22],
        "temp": {"c": 48.6, "f": 119.5}, "throttled": "OK",
        "mem": {"total_mb": 8062, "used_mb": 2384, "avail_mb": 5678, "kernel_mb": 212, "used_pct": 29.6, "swap_used_mb": 0},
        "stack_ram": {"total_mb": 934, "homeassistant": 641, "syncthing": 0, "spoolman": 118, "spoolmansync": 121, "project_vault": 54},
        "vscode": {"active": 0, "orphaned": 0, "ram_mb": 0}, "recent_issues": {"errors_24h": 0, "warnings_24h": 0, "items": []},
        "ender_pi": {"configured": True, "online": True, "hostname": "klipper-pi", "klipper_state": "ready", "klipper_version": "v0.13.0", "mem_used_mb": 168,
                     "mem_total_mb": 427, "cpu_temp_c": 45.1, "last_backup_ts": now - 7 * 3600},
        "firmware": [{"name": n, "sw_ver": v, "hw_ver": h, "sn": ""} for n, v, h in (("X2D", "01.04.02.00", "OTA"), ("AMS 2 Pro", "00.00.07.94", "N3F05"))],
        "firmware_history": [],
        "history": [{"ts": now - (287 - i) * 300, "cpu": round(6 + 3 * math.sin(i / 19) + rnd.random() * 3, 1), "ram_pct": round(29 + math.sin(i / 40), 1),
                     "temp_f": round(118 + 3 * math.sin(i / 45) + rnd.random(), 1)} for i in range(288)],
    })
    (www / "pi_health.json").write_text(pi_json)
    (state_dir / "pi_health.json").write_text(pi_json)
    (ROOT / "ha-config/.last_backup_status.json").write_text(json.dumps({
        "status": "OK", "local_ok": True, "gdrive_ok": True, "gdrive_error": "", "ha_backup_count": 14, "ha_backup_age_h": 5.1, "db_row_counts": {},
        "encrypted_upload": True, "ts": now - 5 * 3600, "last_run": "", "db_size_mb": 2.41, "config_size_kb": 428.3}))


# --- live printer entities -------------------------------------------------------------------

def entity_states(prefix, mode):
    live = mode == "live"
    deg = {"unit_of_measurement": "°F", "device_class": "temperature", "state_class": "measurement"}
    pct = {"unit_of_measurement": "%", "state_class": "measurement"}
    p, e = f"sensor.{prefix}_", "sensor.ender_s1_plus_"
    b = f"binary_sensor.{prefix}_"
    now = dt.datetime.now(dt.timezone.utc)

    def tray(sid):
        s = BY_ID[sid]
        return s[2], {"name": s[2], "type": s[3], "color": "#" + s[4].split(",")[0] + "FF", "remain": round(s[5] / 10), "empty": False}

    out = {
        p + "print_status": ("running" if live else "idle", {}), p + "current_stage": ("printing" if live else "idle", {}),
        p + "task_name": ("Twisted Planter", {}), p + "gcode_filename": ("", {}), p + "print_type": ("cloud" if live else "idle", {}),
        p + "print_progress": ("68" if live else "0", pct), p + "current_layer": ("184" if live else "0", {}), p + "total_layer_count": ("270", {}),
        p + "remaining_time": ("1.13" if live else "0", {"unit_of_measurement": "h"}), p + "start_time": ((now - dt.timedelta(minutes=144)).isoformat(), {}),
        p + "print_weight": ("118", {"unit_of_measurement": "g", "Tray 2": "118"}), p + "active_nozzle": ("left", {}), p + "active_tray": tray(2),
        p + "speed_profile": ("standard", {}), p + "print_bed_type": ("textured_pei_plate", {}), p + "airduct_mode": ("cooling", {}),
        p + "left_nozzle_temperature": ("428" if live else "78", deg), p + "left_nozzle_target_temperature": ("428" if live else "0", deg),
        p + "right_nozzle_temperature": ("102" if live else "77", deg), p + "right_nozzle_target_temperature": ("0", deg),
        p + "bed_temperature": ("140" if live else "76", deg), p + "bed_target_temperature": ("140" if live else "0", deg),
        p + "chamber_temperature": ("97" if live else "75", deg), p + "chamber_target_temperature": ("0", deg),
        p + "ams_1_humidity": ("14", pct), p + "ams_1_humidity_index": ("5", {}), p + "ams_1_temperature": ("79", deg),
        p + "part_fan_speed": ("80" if live else "0", pct), p + "left_aux_fan_speed": ("40" if live else "0", pct), p + "right_aux_fan_speed": ("0", pct),
        p + "exhaust_fan_speed": ("30" if live else "0", pct), p + "heatbreak_fan_speed": ("100" if live else "0", pct),
        p + "wi_fi_signal": ("-45", {"unit_of_measurement": "dBm"}), p + "mqtt_connection_mode": ("local", {}), p + "sd_card_status": ("normal", {}),
        p + "left_nozzle_size": ("0.4", {}), p + "right_nozzle_size": ("0.4", {}), p + "left_nozzle_type": ("hardened_steel", {}), p + "right_nozzle_type": ("hardened_steel", {}),
        p + "externalspool2_external_spool": tray(5),
        b + "online": ("on", {}), b + "developer_lan_mode": ("off", {}), b + "door": ("off", {}), b + "print_error": ("off", {}), b + "hms_errors": ("off", {"Count": 0}),
        b + "firmware": ("off", {}), b + "ams_1_drying": ("off", {}), b + "left_extruder_filament": ("on", {}), b + "right_extruder_filament": ("on", {}),
        f"light.{prefix}_chamber_light": ("on" if live else "off", {}), f"switch.{prefix}_camera": ("on", {}),
        f"camera.{prefix}_camera": ("streaming" if live else "idle", {"entity_picture": f"/api/camera_proxy/camera.{prefix}_camera"}),
        e + "current_print_state": ("printing" if live else "standby", {}), e + "printer_state": ("ready", {}), e + "printer_message": ("Printer is ready", {}),
        e + "progress": ("54" if live else "0", pct), e + "filename": ("Gridfinity Baseplate 4x4.gcode" if live else "", {}),
        e + "current_layer": ("61" if live else "0", {}), e + "total_layer": ("113", {}), e + "print_time_left": ("2.05", {"unit_of_measurement": "h"}),
        e + "slicer_print_time_left_estimate": ("2.05", {"unit_of_measurement": "h"}), e + "print_duration": ("144", {"unit_of_measurement": "min"}),
        e + "extruder_temperature": ("419" if live else "77", deg), e + "bed_temperature": ("140" if live else "76", deg),
        "number.ender_s1_plus_extruder_target": ("419" if live else "0", deg), "number.ender_s1_plus_bed_target": ("140" if live else "0", deg),
        e + "toolhead_position_x": ("151", {}), e + "toolhead_position_y": ("148", {}), e + "toolhead_position_z": ("12.2", {}),
        e + "mcu_load": ("4", pct), e + "memory_used": ("39", pct), e + "fan_speed": ("100" if live else "0", pct), e + "hotend_fan": ("100" if live else "0", pct),
        e + "spool_id": ("6", {}), "binary_sensor.ender_s1_plus_e0_sensor": ("on", {}),
    }
    for i in range(1, 5):
        out[f"{p}ams_1_tray_{i}"] = tray(i)
    for name in ("pause_print", "resume_print", "cancel_print", "home_all_axes", "home_x_axis", "home_y_axis", "home_z_axis", "firmware_restart", "emergency_stop"):
        out[f"button.ender_s1_plus_{name}"] = ("unknown", {})
    return out


def run_states(base, token_file, prefix):
    while True:
        mode = pathlib.Path("/tmp/demo_mode").read_text().strip()
        token = pathlib.Path(token_file).read_text().strip()
        for eid, (state, attrs) in entity_states(prefix, mode).items():
            body = json.dumps({"state": state, "attributes": {**attrs, "friendly_name": eid.split(".")[1].replace("_", " ")}}).encode()
            req = urllib.request.Request(f"{base}/api/states/{eid}", data=body, method="POST",
                                         headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"})
            try:
                urllib.request.urlopen(req, timeout=5).close()
            except OSError as exc:
                print(exc, flush=True)
                break
        time.sleep(4)


if __name__ == "__main__":
    if sys.argv[1] == "states":
        run_states(*sys.argv[2:5])
    elif sys.argv[1] == "seed":
        seed_spools(sys.argv[2])
        hw_ids = seed_hardware()
        seed_files(seed_prints(sys.argv[2], hw_ids))
