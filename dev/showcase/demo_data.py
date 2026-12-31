#!/usr/bin/env python3
"""Fill a throwaway install with believable sample data for README screenshots.

  demo_data.py seed                       spools, print history, 3D models, queue, health data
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
rnd = random.Random(7)

# id, vendor, name, material, colour(s), remaining g, price, where it is loaded
SPOOLS = [
    (1, "Bambu Lab", "PLA Matte Charcoal", "PLA", "334155", 742, 19.99, "ams_1_tray_1"),
    (2, "Polymaker", "PolyTerra Arctic Teal", "PLA", "2DD4BF", 581, 17.99, "ams_1_tray_2"),
    (3, "Bambu Lab", "PLA Basic Jade White", "PLA", "E8EDF2", 913, 19.99, "ams_1_tray_3"),
    (4, "Bambu Lab", "PLA Silk Aurora", "PLA", "EC4899,8B5CF6,38BDF8", 428, 24.99, "ams_1_tray_4"),
    (5, "Bambu Lab", "PETG HF Lake Blue", "PETG", "2563EB", 655, 21.99, "externalspool2_external_spool"),
    (6, "eSUN", "PLA+ Orange", "PLA", "F58A34", 517, 18.50, "ender"),
    (7, "Polymaker", "PETG Red", "PETG", "DC2626", 838, 21.99, ""),
    (8, "Overture", "PLA Matte Forest", "PLA", "15803D", 690, 16.99, ""),
    (9, "Sunlu", "PLA+ Lemon", "PLA", "FACC15", 312, 13.99, ""),
    (10, "Bambu Lab", "TPU 95A HF Black", "TPU", "1F2937", 884, 34.99, ""),
    (11, "Prusament", "PETG Galaxy Black", "PETG", "3F3F5A", 121, 29.99, ""),
    (12, "Polymaker", "PolyLite ASA Grey", "ASA", "94A3B8", 960, 27.99, ""),
    (13, "Bambu Lab", "PLA Matte Lilac", "PLA", "A78BFA", 1000, 19.99, ""),
    (14, "Hatchbox", "PLA Wood", "PLA", "B08968", 447, 24.99, ""),
]
BY_ID = {s[0]: s for s in SPOOLS}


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
    for sid, vendor, name, mat, color, remaining, price, slot in SPOOLS:
        if vendor not in vendors:
            vendors[vendor] = api("POST", "vendor", {"name": vendor})["id"]
        fil = {"name": name, "vendor_id": vendors[vendor], "material": mat, "price": price, "density": 1.24, "diameter": 1.75,
               "weight": 1000, "spool_weight": 250, "settings_extruder_temp": 220 if mat == "PLA" else 250,
               "settings_bed_temp": 60 if mat == "PLA" else 75,
               "extra": {"k_value_left": json.dumps(f"0.0{rnd.randint(16, 24)}"), "k_value_right": json.dumps(f"0.0{rnd.randint(30, 42)}")}}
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


# shape, height mm, layer height
MODELS = {
    "Twisted Planter": (lobed(44, 0.10, 6, 1.5, 0.28), 104, 0.4),
    "Spiral Vase": (lobed(34, 0.16, 5, 2.6, 0.34), 150, 0.5),
    "Gridfinity Bin 2x2": (rounded_square(41.5), 42, 0.28),
    "Planetary Gear Set": (gear(46, 22), 16, 0.2),
    "Desk Lamp Shade": (lobed(58, 0.05, 12, 0.9, -0.30), 118, 0.5),
    "Pen Cup": (lobed(38, 0.035, 18, 1.1, 0.0), 98, 0.4),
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


def gcode(name, color):
    lh = MODELS[name][2]
    out = [f"; filament_colour = #{color}", f"; layer_height = {lh}", "; line_width = 0.42", "G90", "M83"]
    for z, paths in slices(name):
        out += ["; CHANGE_LAYER", f"G1 Z{z:.2f} F600"]
        last = None
        for feature, pts in paths:
            if feature != last:
                out.append(f"; FEATURE: {feature}")
                last = feature
            out.append(f"G0 X{pts[0][0]:.2f} Y{pts[0][1]:.2f}")
            out += [f"G1 X{x:.2f} Y{y:.2f} E0.04" for x, y in pts[1:]]
    return "\n".join(out) + "\n", int(MODELS[name][1] / lh)


def sliced_3mf(name, color):
    text, layers = gcode(name, color)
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
                d.line(p, fill=tuple(min(255, int(c * lit + 18)) for c in base) + (255,), width=6)
    path.parent.mkdir(parents=True, exist_ok=True)
    im.resize((512, 512), Image.LANCZOS).save(path)


# --- print history ---------------------------------------------------------------------------

JOBS = [  # name, minutes, grams, spools, model for the 3D viewer
    ("Twisted Planter", 212, 118, (2,), "Twisted Planter"), ("Spiral Vase", 164, 74, (4,), "Spiral Vase"),
    ("Gridfinity Bin 2x2", 96, 52, (1,), "Gridfinity Bin 2x2"), ("Planetary Gear Set", 188, 87, (5, 3), "Planetary Gear Set"),
    ("Desk Lamp Shade", 305, 141, (3,), "Desk Lamp Shade"), ("Pen Cup", 118, 63, (7,), "Pen Cup"),
    ("Headphone Stand", 341, 168, (1, 2), None), ("Drawer Organizer", 228, 124, (8,), None), ("Cable Comb x8", 47, 16, (5,), None),
    ("Phone Dock", 139, 71, (13,), None), ("Hex Shelf Bracket", 174, 96, (12,), None), ("Keycap Set", 82, 21, (9, 3), None),
    ("Watering Globe", 92, 40, (7,), None), ("Tool Holder Rail", 256, 133, (5,), None), ("Articulated Dragon", 402, 156, (4,), None),
    ("Bearing Fidget", 58, 24, (3, 1), None), ("Wall Hook x4", 73, 38, (10,), None), ("Succulent Pot", 127, 66, (14,), None),
]
ENDER_JOBS = [
    ("Gridfinity Baseplate 4x4", 268, 143, (6,), None), ("Monitor Riser Foot x4", 312, 178, (6,), None), ("Shop Vac Adapter", 194, 92, (8,), None),
    ("Spool Rack Arm", 287, 151, (6,), None), ("Plant Tray", 233, 129, (14,), None), ("Clamp Handle", 88, 41, (6,), None),
]
SLICER = """layer_height = 0.2
wall_loops = 3
top_shell_layers = 5
bottom_shell_layers = 4
sparse_infill_density = 15%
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
    for printer, jobs, chance, night in (("x2d", JOBS, 0.80, 21), ("ender_s1_plus", ENDER_JOBS, 0.40, 20)):
        recent = [jobs[i] for i in ((4, 3, 2, 1, 0) if printer == "x2d" else (4, 1, 0))]
        for back in range(118, -1, -1):
            day = (now - dt.timedelta(days=back)).replace(hour=0, minute=0, second=0, microsecond=0)
            cursor = day + dt.timedelta(minutes=rnd.randint(7 * 60, 11 * 60))
            for slot in range(3):
                weekend = day.weekday() >= 5
                if back < 5 and slot == 0 and recent:
                    job = recent.pop(0)
                elif back < 5 or rnd.random() > (chance if slot == 0 else 0.34 + 0.2 * weekend):
                    continue
                else:
                    job = rnd.choice(jobs)
                mins = job[1] * rnd.uniform(0.94, 1.08)
                start, end = cursor, cursor + dt.timedelta(minutes=mins)
                if end > now - dt.timedelta(minutes=150) or start.hour >= night:
                    break
                r = rnd.random()
                status = "Success" if back < 5 or r > 0.075 else ("Failed" if r > 0.03 else "Cancelled")
                done = 1.0 if status == "Success" else rnd.uniform(0.12, 0.7)
                end = start + dt.timedelta(minutes=mins * done)
                out.append((start, end, printer, job, status, done))
                cursor = end + dt.timedelta(minutes=rnd.randint(35, 170))
    return sorted(out, key=lambda x: x[0])


def seed_prints(prefix):
    db = sqlite3.connect(ROOT / "files/db/prints.db")
    cols = {r[1] for r in db.execute("PRAGMA table_info(prints)")}
    tags = ["Personal", "Gift", "", ""]
    spans, latest = [], {}
    for start, end, printer, (name, _m, grams, sids, model), status, done in build_history():
        g = round(grams * done * rnd.uniform(0.97, 1.03), 1)
        shares = [1.0] if len(sids) == 1 else [0.72, 0.28]
        cost = sum(g * sh * BY_ID[s][6] / 1000 for s, sh in zip(sids, shares))
        left = g if len(sids) == 1 else round(g * 0.72, 1)
        bambu = printer == "x2d"
        row = {
            "print_name": name, "status": status, "started_at": start.isoformat(timespec="seconds"), "finished_at": end.isoformat(timespec="seconds"),
            "duration": dur((end - start).total_seconds() / 60), "filament": ", ".join(f"{BY_ID[s][1]} {BY_ID[s][2]}" for s in sids),
            "filament_id": ",".join(map(str, sids)), "spool_id": ",".join(map(str, sids)), "filament_weight_g": g, "filament_cost": round(cost, 2),
            "bed_type": "Textured PEI Plate", "left_nozzle": "0.4mm Hardened #1", "right_nozzle": "0.4mm Hardened #2" if bambu and len(sids) > 1 else "",
            "left_weight_g": left, "right_weight_g": round(g - left, 1), "left_k_value": "0.020" if bambu else "", "right_k_value": "0.036" if bambu and len(sids) > 1 else "",
            "tags": rnd.choice(tags), "notes": {"Failed": "Lifted off the plate at one corner", "Cancelled": f"Cancelled at {done:.0%}"}.get(status, ""),
            "slicer_settings": SLICER, "raw_telemetry": "{}", "printer_id": printer, "run_key": f"demo:{printer}:{int(start.timestamp())}",
            "created_at": end.isoformat(timespec="seconds"), "updated_at": end.isoformat(timespec="seconds"),
        }
        row = {k: v for k, v in row.items() if k in cols}
        pid = db.execute(f"INSERT INTO prints ({','.join(row)}) VALUES ({','.join('?' * len(row))})", list(row.values())).lastrowid
        for i, (s, sh) in enumerate(zip(sids, shares)):
            db.execute("INSERT INTO print_spools (print_id, seq, spool_id, filament_id, filament_name, material, color_hex, extruder, grams) VALUES (?,?,?,?,?,?,?,?,?)",
                       (pid, i, s, s, f"{BY_ID[s][1]} {BY_ID[s][2]}", BY_ID[s][3], "#" + BY_ID[s][4].split(",")[0], "left" if i == 0 else "right", round(g * sh, 1)))
        spans.append({"id": pid, "printer": printer, "start": start.timestamp() * 1000, "end": end.timestamp() * 1000, "name": name})
        if model and bambu and status == "Success":
            latest[model] = (pid, start, sids[0], end)
    pid, start, _sid, _end = latest["Planetary Gear Set"]
    at = start + dt.timedelta(minutes=71)
    db.execute("INSERT INTO print_pauses (print_id, task_name, paused_at, resumed_at, paused_s, progress_pct, layer, total_layers, reason, end_reason) VALUES (?,?,?,?,?,?,?,?,?,?)",
               (pid, "Planetary Gear Set", at.isoformat(), (at + dt.timedelta(minutes=6)).isoformat(), 360, 38, 30, 80, "Swapped filament", "resumed"))
    db.commit()
    db.close()
    for model, (pid, start, sid, _end) in latest.items():
        color = BY_ID[sid][4].split(",")[0]
        blob, _ = sliced_3mf(model, color)
        folder = ROOT / "files/printed-3mf" / f"{start:%Y-%m-%d_%H-%M-%S}_{model.replace(' ', '_')}"
        folder.mkdir(parents=True, exist_ok=True)
        (folder / f"{model}.gcode.3mf").write_bytes(blob)
        cover(model, color, ROOT / f"files/snapshots/covers/{pid}.png")
    blob, _ = sliced_3mf("Twisted Planter", "2DD4BF")
    cache = ROOT / "ha-config/www/media/ha-bambulab/demo/prints/cache"
    cache.mkdir(parents=True, exist_ok=True)
    (cache / "Twisted Planter.gcode.3mf").write_bytes(blob)
    pathlib.Path("/tmp/demo_spans.json").write_text(json.dumps({"spans": spans, "featured": {k: v[0] for k, v in latest.items()}}))
    print(f"Seeded {len(spans)} prints")
    return {k: v[0] for k, v in latest.items()}


def seed_files(featured):
    now = int(time.time())
    www = ROOT / "ha-config/www"
    items = []
    for i, (name, sid, printer, prio, g, d, note, status) in enumerate([
        ("Desk Lamp Shade", 3, "x2d", "High", 141, "5h 5m", "Vase mode, slow outer wall", "queued"),
        ("Cable Comb x8", 5, "x2d", "Normal", 16, "47m", "", "queued"),
        ("Spool Rack Arm", 6, "ender_s1_plus", "Normal", 151, "4h 47m", "Print two", "queued"),
        ("Phone Dock", 13, "x2d", "Low", 71, "2h 19m", "Needs the lilac spool", "queued"),
        ("Clamp Handle", 6, "ender_s1_plus", "Low", 41, "1h 28m", "", "queued"),
    ]):
        s = BY_ID[sid]
        items.append({"id": f"demo-{i}", "printer_id": printer, "name": name, "priority": prio, "status": status, "material": s[3],
                      "filament": f"{s[1]} {s[2]}", "color": "#" + s[4].split(",")[0], "spool_id": sid, "nozzle": "0.4mm", "est_grams": g,
                      "est_duration": d, "notes": note, "cover_url": f"/local/snapshots/covers/{featured[name]}.png" if name in featured else "",
                      "source_print_id": None, "created_ms": (now - 3600 * (i + 2)) * 1000})
    (www / "print_queue.json").write_text(json.dumps({"items": items, "updated_ms": now * 1000}))
    (www / "pi_health.json").write_text(json.dumps({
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
    }))
    (ROOT / "ha-config/.last_backup_status.json").write_text(json.dumps({
        "status": "OK", "local_ok": True, "gdrive_ok": True, "gdrive_error": "", "ha_backup_count": 7, "ha_backup_age_h": 5.1, "db_row_counts": {},
        "encrypted_upload": True, "ts": now - 5 * 3600, "last_run": "", "db_size_mb": 1.84, "config_size_kb": 412.6}))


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
        p + "print_progress": ("68" if live else "0", pct), p + "current_layer": ("177" if live else "0", {}), p + "total_layer_count": ("260", {}),
        p + "remaining_time": ("1.13" if live else "0", {"unit_of_measurement": "h"}), p + "start_time": ((now - dt.timedelta(minutes=144)).isoformat(), {}),
        p + "print_weight": ("118", {"unit_of_measurement": "g"}), p + "active_nozzle": ("left", {}), p + "active_tray": tray(2),
        p + "speed_profile": ("standard", {}), p + "print_bed_type": ("textured_pei_plate", {}), p + "airduct_mode": ("cooling", {}),
        p + "left_nozzle_temperature": ("428" if live else "78", deg), p + "left_nozzle_target_temperature": ("428" if live else "0", deg),
        p + "right_nozzle_temperature": ("102" if live else "77", deg), p + "right_nozzle_target_temperature": ("0", deg),
        p + "bed_temperature": ("140" if live else "76", deg), p + "bed_target_temperature": ("140" if live else "0", deg),
        p + "chamber_temperature": ("97" if live else "75", deg), p + "chamber_target_temperature": ("0", deg),
        p + "ams_1_humidity": ("17", pct), p + "ams_1_humidity_index": ("5", {}), p + "ams_1_temperature": ("79", deg),
        p + "part_fan_speed": ("80" if live else "0", pct), p + "left_aux_fan_speed": ("40" if live else "0", pct), p + "right_aux_fan_speed": ("0", pct),
        p + "exhaust_fan_speed": ("30" if live else "0", pct), p + "heatbreak_fan_speed": ("100" if live else "0", pct),
        p + "wi_fi_signal": ("-47", {"unit_of_measurement": "dBm"}), p + "mqtt_connection_mode": ("local", {}), p + "sd_card_status": ("normal", {}),
        p + "left_nozzle_size": ("0.4", {}), p + "right_nozzle_size": ("0.4", {}), p + "left_nozzle_type": ("hardened_steel", {}), p + "right_nozzle_type": ("hardened_steel", {}),
        p + "externalspool2_external_spool": tray(5),
        b + "online": ("on", {}), b + "developer_lan_mode": ("off", {}), b + "door": ("off", {}), b + "print_error": ("off", {}), b + "hms_errors": ("off", {"Count": 0}),
        b + "firmware": ("off", {}), b + "ams_1_drying": ("off", {}), b + "left_extruder_filament": ("on", {}), b + "right_extruder_filament": ("on", {}),
        f"light.{prefix}_chamber_light": ("on" if live else "off", {}), f"switch.{prefix}_camera": ("on", {}),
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
        seed_files(seed_prints(sys.argv[2]))
