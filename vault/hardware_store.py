#!/usr/bin/env python3
"""SQLite-backed Hardware Inventory (Build Plates + Nozzles) for Project Vault.

Manages the `hardware_items` table in `prints.db` (schema v11+) for both X2D
and Ender 3 S1 Plus, including slot installation, CRUD, and lifetime usage
rollups per plate and nozzle.
"""
from __future__ import annotations

import contextlib
import datetime
import pathlib
import re
import sqlite3
import sys
import threading

_HERE = pathlib.Path(__file__).resolve().parent
_HA_CONFIG = _HERE.parent / "ha-config"
if str(_HA_CONFIG) not in sys.path:
    sys.path.insert(0, str(_HA_CONFIG))
try:
    import prints_schema  # type: ignore
except ImportError:  # pragma: no cover
    prints_schema = None

_HW_LOCK = threading.Lock()
_DB_TIMEOUT_S = 10

VALID_KINDS = ("plate", "nozzle")
VALID_STATUSES = ("active", "spare", "retired")
VALID_PRINTERS = ("x2d", "ender_s1_plus")

# slot -> (expected_kind, expected_printer_id)
VALID_SLOTS: dict[str, tuple[str, str]] = {
    "x2d:plate": ("plate", "x2d"),
    "x2d:left": ("nozzle", "x2d"),
    "x2d:right": ("nozzle", "x2d"),
    "ender_s1_plus:plate": ("plate", "ender_s1_plus"),
    "ender_s1_plus:nozzle": ("nozzle", "ender_s1_plus"),
}

VALID_PLATE_STYLES = (
    "biqu_glacier",
    "biqu_frostbite",
    "bambu_textured_pei",
    "bambu_smooth_pei",
    "bambu_cool_plate",
    "bambu_engineering",
    "ender_pei",
    "custom_plate",
)

VALID_NOZZLE_STYLES = (
    "nozzle_hardened",
    "nozzle_stainless",
    "nozzle_brass",
    "nozzle_highflow",
    "custom_nozzle",
)


def _now_iso() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


def _norm_printer(val) -> str:
    if prints_schema is not None:
        return prints_schema.normalize_printer_id(val)
    s = str(val or "").strip().lower().replace("-", "_").replace(" ", "_")
    return "ender_s1_plus" if "ender" in s or "s1" in s else "x2d"


def _parse_dur_hours(dur_str: str) -> float:
    s = str(dur_str or "").strip().lower()
    if not s:
        return 0.0
    total_m = 0.0
    m_h = re.search(r"(\d+(?:\.\d+)?)\s*h", s)
    m_m = re.search(r"(\d+(?:\.\d+)?)\s*m", s)
    if m_h:
        total_m += float(m_h.group(1)) * 60.0
    if m_m:
        total_m += float(m_m.group(1))
    return total_m / 60.0


def _ensure_ready(conn: sqlite3.Connection) -> None:
    if prints_schema is not None:
        prints_schema.ensure_schema(conn)


def _row_to_dict(row: sqlite3.Row) -> dict:
    rk = row.keys()
    return {
        "id": int(row["id"]),
        "kind": str(row["kind"] or "plate"),
        "printer_id": str(row["printer_id"] or "x2d"),
        "name": str(row["name"] or ""),
        "brand": str(row["brand"] or ""),
        "spec": str(row["spec"] or ""),
        "nozzle_size_mm": str(row["nozzle_size_mm"] or ""),
        "slicer_bed_type": str(row["slicer_bed_type"] or ""),
        "visual_style": str(row["visual_style"] or ""),
        "accent_color": str(row["accent_color"] or ""),
        "status": str(row["status"] or "active"),
        "installed_slot": str(row["installed_slot"] or ""),
        "notes": str(row["notes"] or ""),
        "last_serviced_at": str(row["last_serviced_at"] or "") if "last_serviced_at" in rk else "",
        "service_note": str(row["service_note"] or "") if "service_note" in rk else "",
        "created_at": str(row["created_at"] or ""),
        "updated_at": str(row["updated_at"] or ""),
    }


def _compute_usage_stats(conn: sqlite3.Connection) -> dict[int, dict]:
    """Compute lifetime prints, ok/fail/cancel, grams, hours, and last print per hardware_item id."""
    stats: dict[int, dict] = {}

    def _bump(
        hid: int | None,
        status: str,
        grams: float,
        hours: float,
        ts: str,
        print_id: int,
        print_name: str,
    ) -> None:
        if not hid:
            return
        ent = stats.get(hid)
        if ent is None:
            ent = {
                "prints": 0,
                "ok": 0,
                "fail": 0,
                "cancel": 0,
                "grams": 0.0,
                "hours": 0.0,
                "last_used": "",
                "last_print_id": None,
                "last_print_name": "",
                "last_print_status": "",
            }
            stats[hid] = ent
        ent["prints"] += 1
        st = str(status or "").lower()
        if st == "success":
            ent["ok"] += 1
        elif st == "cancelled":
            ent["cancel"] += 1
        else:
            ent["fail"] += 1
        ent["grams"] += float(grams or 0.0)
        ent["hours"] += float(hours or 0.0)
        if (ts and ts >= ent["last_used"]) or (not ent["last_used"] and (ent["last_print_id"] is None or print_id > ent["last_print_id"])):
            ent["last_used"] = ts
            ent["last_print_id"] = int(print_id)
            ent["last_print_name"] = str(print_name or "")
            ent["last_print_status"] = str(status or "")

    p_cols = {r[1] for r in conn.execute("PRAGMA table_info(prints)").fetchall()}
    if not {"plate_id", "left_nozzle_id", "right_nozzle_id"}.issubset(p_cols):
        return stats

    rows = conn.execute(
        """
        SELECT id, print_name, status, duration, filament_weight_g, left_weight_g, right_weight_g,
               started_at, finished_at, plate_id, left_nozzle_id, right_nozzle_id
        FROM prints
        ORDER BY id ASC
        """
    ).fetchall()
    for r in rows:
        row_pid = int(r["id"])
        pname = str(r["print_name"] or "")
        st = str(r["status"] or "")
        hrs = _parse_dur_hours(r["duration"])
        tot_g = float(r["filament_weight_g"] or 0.0)
        lg = float(r["left_weight_g"] or 0.0)
        rg = float(r["right_weight_g"] or 0.0)
        ts = str(r["finished_at"] or r["started_at"] or "")
        pid = r["plate_id"]
        lid = r["left_nozzle_id"]
        rid = r["right_nozzle_id"]
        if pid is not None:
            _bump(int(pid), st, tot_g, hrs, ts, row_pid, pname)
        if lid is not None:
            use_lg = lg if lg > 0 else (tot_g if (rid is None or rg <= 0) else 0.0)
            if lg > 0 or rg <= 0:
                _bump(int(lid), st, use_lg, hrs, ts, row_pid, pname)
        if rid is not None:
            use_rg = rg if rg > 0 else (0.0 if lg > 0 else tot_g)
            if rg > 0 or lg <= 0:
                _bump(int(rid), st, use_rg, hrs, ts, row_pid, pname)

    for ent in stats.values():
        ent["grams"] = round(ent["grams"], 1)
        ent["hours"] = round(ent["hours"], 1)
        denom = ent["ok"] + ent["fail"]
        ent["success_rate"] = round((100.0 * ent["ok"]) / denom, 1) if denom > 0 else None
    return stats


def list_hardware(db_path: pathlib.Path) -> tuple[int, dict]:
    if not db_path.exists():
        return 500, {"error": "prints.db not found"}
    with _HW_LOCK:
        with contextlib.closing(sqlite3.connect(str(db_path), timeout=_DB_TIMEOUT_S)) as conn:
            conn.row_factory = sqlite3.Row
            _ensure_ready(conn)
            rows = conn.execute(
                """
                SELECT * FROM hardware_items
                ORDER BY
                    CASE status WHEN 'active' THEN 0 WHEN 'spare' THEN 1 ELSE 2 END,
                    CASE WHEN installed_slot != '' THEN 0 ELSE 1 END,
                    kind ASC, printer_id ASC, id ASC
                """
            ).fetchall()
            usage = _compute_usage_stats(conn)
    items = []
    installed: dict[str, dict] = {}
    for r in rows:
        d = _row_to_dict(r)
        st = usage.get(d["id"], {
            "prints": 0, "ok": 0, "fail": 0, "cancel": 0,
            "grams": 0.0, "hours": 0.0, "last_used": "",
            "last_print_id": None, "last_print_name": "", "last_print_status": "",
            "success_rate": None,
        })
        d["stats"] = st
        items.append(d)
        if d["installed_slot"]:
            installed[d["installed_slot"]] = d
    return 200, {
        "items": items,
        "installed": installed,
        "slots": list(VALID_SLOTS.keys()),
        "plate_styles": list(VALID_PLATE_STYLES),
        "nozzle_styles": list(VALID_NOZZLE_STYLES),
    }


def _clean_hex(val: str) -> str:
    s = str(val or "").strip()
    if not s:
        return ""
    if not s.startswith("#"):
        s = "#" + s
    return s.upper() if re.fullmatch(r"#[0-9A-Fa-f]{6}", s) else ""


def create_hardware_item(db_path: pathlib.Path, body: dict) -> tuple[int, dict]:
    if not db_path.exists():
        return 500, {"error": "prints.db not found"}
    if not isinstance(body, dict):
        return 400, {"error": "Invalid JSON body"}

    kind = str(body.get("kind") or "").strip().lower()
    if kind not in VALID_KINDS:
        return 400, {"error": "kind must be 'plate' or 'nozzle'"}
    printer_id = _norm_printer(body.get("printer_id"))
    name = str(body.get("name") or "").strip()[:120]
    if not name:
        return 400, {"error": "name is required"}
    brand = str(body.get("brand") or "").strip()[:80]
    spec = str(body.get("spec") or "").strip()[:160]
    nozzle_size = str(body.get("nozzle_size_mm") or "").strip()[:16]
    if kind == "nozzle" and not nozzle_size:
        m = re.search(r"(\d+\.\d+)\s*mm", f"{name} {spec}", re.I)
        if m:
            nozzle_size = m.group(1)
    slicer_bed = str(body.get("slicer_bed_type") or "").strip()[:80]
    vstyle = str(body.get("visual_style") or "").strip().lower()
    if kind == "plate" and vstyle not in VALID_PLATE_STYLES:
        vstyle = "ender_pei" if printer_id == "ender_s1_plus" else "custom_plate"
    elif kind == "nozzle" and vstyle not in VALID_NOZZLE_STYLES:
        vstyle = "nozzle_brass" if printer_id == "ender_s1_plus" else "nozzle_hardened"
    accent = _clean_hex(body.get("accent_color", ""))
    status = str(body.get("status") or "active").strip().lower()
    if status not in VALID_STATUSES:
        return 400, {"error": "status must be active, spare, or retired"}
    notes = str(body.get("notes") or "").strip()[:500]
    slot = str(body.get("installed_slot") or "").strip()
    if slot:
        if slot not in VALID_SLOTS:
            return 400, {"error": f"Unknown installed_slot: {slot}"}
        exp_kind, exp_pr = VALID_SLOTS[slot]
        if exp_kind != kind or exp_pr != printer_id:
            return 400, {"error": f"Slot {slot} requires kind={exp_kind} printer_id={exp_pr}"}
        status = "active"

    now_iso = _now_iso()
    with _HW_LOCK:
        with contextlib.closing(sqlite3.connect(str(db_path), timeout=_DB_TIMEOUT_S)) as conn:
            conn.row_factory = sqlite3.Row
            _ensure_ready(conn)
            if slot:
                conn.execute(
                    "UPDATE hardware_items SET installed_slot = '', updated_at = ? WHERE installed_slot = ?",
                    (now_iso, slot),
                )
            cur = conn.execute(
                """
                INSERT INTO hardware_items (
                    kind, printer_id, name, brand, spec, nozzle_size_mm, slicer_bed_type,
                    visual_style, accent_color, status, installed_slot, notes, created_at, updated_at
                ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                """,
                (
                    kind, printer_id, name, brand, spec, nozzle_size, slicer_bed,
                    vstyle, accent, status, slot, notes, now_iso, now_iso,
                ),
            )
            new_id = int(cur.lastrowid)
            conn.commit()
            row = conn.execute("SELECT * FROM hardware_items WHERE id = ?", (new_id,)).fetchone()
    return 201, {"ok": True, "item": _row_to_dict(row)}


def update_hardware_item(db_path: pathlib.Path, item_id: int, body: dict) -> tuple[int, dict]:
    if not db_path.exists():
        return 500, {"error": "prints.db not found"}
    if not isinstance(body, dict):
        return 400, {"error": "Invalid JSON body"}

    with _HW_LOCK:
        with contextlib.closing(sqlite3.connect(str(db_path), timeout=_DB_TIMEOUT_S)) as conn:
            conn.row_factory = sqlite3.Row
            _ensure_ready(conn)
            existing = conn.execute("SELECT * FROM hardware_items WHERE id = ?", (int(item_id),)).fetchone()
            if existing is None:
                return 404, {"error": "Hardware item not found"}

            kind = str(existing["kind"])
            printer_id = str(existing["printer_id"])
            sets = []
            vals = []

            if "name" in body:
                nm = str(body.get("name") or "").strip()[:120]
                if not nm:
                    return 400, {"error": "name cannot be empty"}
                sets.append("name = ?")
                vals.append(nm)
            if "brand" in body:
                sets.append("brand = ?")
                vals.append(str(body.get("brand") or "").strip()[:80])
            if "spec" in body:
                sets.append("spec = ?")
                vals.append(str(body.get("spec") or "").strip()[:160])
            if "nozzle_size_mm" in body:
                sets.append("nozzle_size_mm = ?")
                vals.append(str(body.get("nozzle_size_mm") or "").strip()[:16])
            if "slicer_bed_type" in body:
                sets.append("slicer_bed_type = ?")
                vals.append(str(body.get("slicer_bed_type") or "").strip()[:80])
            if "visual_style" in body:
                vs = str(body.get("visual_style") or "").strip().lower()
                allowed = VALID_PLATE_STYLES if kind == "plate" else VALID_NOZZLE_STYLES
                if vs and vs not in allowed:
                    return 400, {"error": f"Invalid visual_style for {kind}: {vs}"}
                sets.append("visual_style = ?")
                vals.append(vs)
            if "accent_color" in body:
                sets.append("accent_color = ?")
                vals.append(_clean_hex(body.get("accent_color", "")))
            if "notes" in body:
                sets.append("notes = ?")
                vals.append(str(body.get("notes") or "").strip()[:500])
            if "status" in body:
                st = str(body.get("status") or "").strip().lower()
                if st not in VALID_STATUSES:
                    return 400, {"error": "status must be active, spare, or retired"}
                sets.append("status = ?")
                vals.append(st)
                if st == "retired":
                    sets.append("installed_slot = ?")
                    vals.append("")
            if "installed_slot" in body:
                slot = str(body.get("installed_slot") or "").strip()
                if slot:
                    if slot not in VALID_SLOTS:
                        return 400, {"error": f"Unknown installed_slot: {slot}"}
                    exp_kind, exp_pr = VALID_SLOTS[slot]
                    if exp_kind != kind or exp_pr != printer_id:
                        return 400, {"error": f"Slot {slot} requires kind={exp_kind} printer_id={exp_pr}"}
                    conn.execute(
                        "UPDATE hardware_items SET installed_slot = '', updated_at = ? WHERE installed_slot = ? AND id != ?",
                        (_now_iso(), slot, int(item_id)),
                    )
                sets.append("installed_slot = ?")
                vals.append(slot)

            if not sets:
                return 400, {"error": "No editable fields provided"}

            now_iso = _now_iso()
            sets.append("updated_at = ?")
            vals.append(now_iso)
            vals.append(int(item_id))
            conn.execute(f"UPDATE hardware_items SET {', '.join(sets)} WHERE id = ?", vals)
            conn.commit()
            row = conn.execute("SELECT * FROM hardware_items WHERE id = ?", (int(item_id),)).fetchone()
    return 200, {"ok": True, "item": _row_to_dict(row)}


def install_hardware_slot(db_path: pathlib.Path, slot: str, item_id: int | None) -> tuple[int, dict]:
    if not db_path.exists():
        return 500, {"error": "prints.db not found"}
    slot = str(slot or "").strip()
    if slot not in VALID_SLOTS:
        return 400, {"error": f"Unknown slot: {slot}"}
    exp_kind, exp_pr = VALID_SLOTS[slot]
    now_iso = _now_iso()

    with _HW_LOCK:
        with contextlib.closing(sqlite3.connect(str(db_path), timeout=_DB_TIMEOUT_S)) as conn:
            conn.row_factory = sqlite3.Row
            _ensure_ready(conn)
            chosen = None
            if item_id is not None and str(item_id).strip() != "":
                try:
                    iid = int(item_id)
                except (TypeError, ValueError):
                    return 400, {"error": "item_id must be an integer or null"}
                chosen = conn.execute("SELECT * FROM hardware_items WHERE id = ?", (iid,)).fetchone()
                if chosen is None:
                    return 404, {"error": "Hardware item not found"}
                if str(chosen["kind"]) != exp_kind or str(chosen["printer_id"]) != exp_pr:
                    return 400, {"error": f"Item #{iid} ({chosen['kind']}/{chosen['printer_id']}) does not match slot {slot}"}
                if str(chosen["status"]) == "retired":
                    return 400, {"error": "Cannot install a retired item; set status to active or spare first"}

            conn.execute(
                "UPDATE hardware_items SET installed_slot = '', updated_at = ? WHERE installed_slot = ?",
                (now_iso, slot),
            )
            if chosen is not None:
                # If moving a nozzle from left -> right, its previous slot is automatically replaced here
                conn.execute(
                    "UPDATE hardware_items SET installed_slot = ?, status = 'active', updated_at = ? WHERE id = ?",
                    (slot, now_iso, int(chosen["id"])),
                )
            conn.commit()
            item_out = None
            if chosen is not None:
                row = conn.execute("SELECT * FROM hardware_items WHERE id = ?", (int(chosen["id"]),)).fetchone()
                item_out = _row_to_dict(row)
    return 200, {"ok": True, "slot": slot, "item": item_out}


def delete_hardware_item(db_path: pathlib.Path, item_id: int) -> tuple[int, dict]:
    if not db_path.exists():
        return 500, {"error": "prints.db not found"}
    with _HW_LOCK:
        with contextlib.closing(sqlite3.connect(str(db_path), timeout=_DB_TIMEOUT_S)) as conn:
            conn.row_factory = sqlite3.Row
            _ensure_ready(conn)
            existing = conn.execute("SELECT * FROM hardware_items WHERE id = ?", (int(item_id),)).fetchone()
            if existing is None:
                return 404, {"error": "Hardware item not found"}
            used_cnt = int(conn.execute(
                "SELECT COUNT(*) FROM prints WHERE plate_id = ? OR left_nozzle_id = ? OR right_nozzle_id = ?",
                (int(item_id), int(item_id), int(item_id)),
            ).fetchone()[0])
            if used_cnt > 0:
                now_iso = _now_iso()
                conn.execute(
                    "UPDATE hardware_items SET status = 'retired', installed_slot = '', updated_at = ? WHERE id = ?",
                    (now_iso, int(item_id)),
                )
                conn.commit()
                row = conn.execute("SELECT * FROM hardware_items WHERE id = ?", (int(item_id),)).fetchone()
                return 200, {
                    "ok": True,
                    "retired": True,
                    "used_by_prints": used_cnt,
                    "item": _row_to_dict(row),
                }
            conn.execute("DELETE FROM hardware_items WHERE id = ?", (int(item_id),))
            conn.commit()
    return 200, {"ok": True, "deleted": True, "id": int(item_id)}


_ABRASIVE_TOKENS = ("-CF", "-GF", "CF", "GF", "CARBON", "GLASS", "GLOW", "MARBLE", "WOOD", "METAL", "SPARKLE", "PAHT")


def _detect_material_label(text: str) -> str:
    up = str(text or "").upper()
    for tok in ("PETG-CF", "PLA-CF", "PAHT-CF", "PA-CF", "PETG-GF", "PLA-GF", "ABS-GF", "ASA-CF", "ASA", "ABS", "TPU", "PETG", "PLA", "PVA", "PC", "PA"):
        if tok in up:
            return tok
    return "PLA"


def _is_abrasive_material(mat: str, fil_name: str = "") -> bool:
    up = f"{mat} {fil_name}".upper()
    return any(tok in up for tok in ("-CF", "-GF", "CARBON", "GLASS", "GLOW", "MARBLE", "WOOD", "METAL"))


def _parse_iso_dt(val: str) -> datetime.datetime | None:
    s = str(val or "").strip()
    if not s:
        return None
    try:
        dt = datetime.datetime.fromisoformat(s.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=datetime.timezone.utc)
        return dt.astimezone(datetime.timezone.utc)
    except ValueError:
        return None


def mark_hardware_serviced(db_path: pathlib.Path, item_id: int, note: str = "") -> tuple[int, dict]:
    if not db_path.exists():
        return 500, {"error": "prints.db not found"}
    now_iso = _now_iso()
    clean_note = str(note or "").strip()[:240]
    with _HW_LOCK:
        with contextlib.closing(sqlite3.connect(str(db_path), timeout=_DB_TIMEOUT_S)) as conn:
            conn.row_factory = sqlite3.Row
            _ensure_ready(conn)
            existing = conn.execute("SELECT id FROM hardware_items WHERE id = ?", (int(item_id),)).fetchone()
            if existing is None:
                return 404, {"error": "Hardware item not found"}
            conn.execute(
                "UPDATE hardware_items SET last_serviced_at = ?, service_note = ?, updated_at = ? WHERE id = ?",
                (now_iso, clean_note, now_iso, int(item_id)),
            )
            conn.commit()
            row = conn.execute("SELECT * FROM hardware_items WHERE id = ?", (int(item_id),)).fetchone()
    return 200, {"ok": True, "item": _row_to_dict(row)}


def get_hardware_details(db_path: pathlib.Path, item_id: int) -> tuple[int, dict]:
    """Return in-depth analytics, material breakdown, abrasive wear, timeline, and recent prints for one item."""
    if not db_path.exists():
        return 500, {"error": "prints.db not found"}
    with _HW_LOCK:
        with contextlib.closing(sqlite3.connect(str(db_path), timeout=_DB_TIMEOUT_S)) as conn:
            conn.row_factory = sqlite3.Row
            _ensure_ready(conn)
            row = conn.execute("SELECT * FROM hardware_items WHERE id = ?", (int(item_id),)).fetchone()
            if row is None:
                return 404, {"error": "Hardware item not found"}
            item = _row_to_dict(row)
            kind = item["kind"]

            if kind == "plate":
                p_rows = conn.execute(
                    """
                    SELECT id, printer_id, print_name, status, started_at, finished_at, duration,
                           filament, filament_weight_g, left_weight_g, right_weight_g,
                           plate_id, left_nozzle_id, right_nozzle_id
                    FROM prints
                    WHERE plate_id = ?
                    ORDER BY id ASC
                    """,
                    (int(item_id),),
                ).fetchall()
            else:
                p_rows = conn.execute(
                    """
                    SELECT id, printer_id, print_name, status, started_at, finished_at, duration,
                           filament, filament_weight_g, left_weight_g, right_weight_g,
                           plate_id, left_nozzle_id, right_nozzle_id
                    FROM prints
                    WHERE left_nozzle_id = ? OR right_nozzle_id = ?
                    ORDER BY id ASC
                    """,
                    (int(item_id), int(item_id)),
                ).fetchall()

            pids = [int(r["id"]) for r in p_rows]
            ps_map: dict[int, list[sqlite3.Row]] = {}
            tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
            if pids and "print_spools" in tables:
                placeholders = ",".join("?" for _ in pids)
                for psr in conn.execute(
                    f"SELECT print_id, material, filament_name, color_hex, extruder, grams FROM print_spools WHERE print_id IN ({placeholders}) ORDER BY seq ASC",
                    pids,
                ).fetchall():
                    ps_map.setdefault(int(psr["print_id"]), []).append(psr)

    serviced_dt = _parse_iso_dt(item.get("last_serviced_at", ""))
    tot_prints = 0
    tot_ok = 0
    tot_fail = 0
    tot_cancel = 0
    tot_hours = 0.0
    tot_grams = 0.0
    since_prints = 0
    since_hours = 0.0
    abrasive_g = 0.0
    standard_g = 0.0
    last_used = ""
    last_print_id = None
    last_print_name = ""
    last_print_status = ""

    mat_map: dict[str, dict] = {}
    parsed_pts: list[tuple[datetime.datetime | None, str, float]] = []
    recent_prints: list[dict] = []

    for r in p_rows:
        pid = int(r["id"])
        pname = str(r["print_name"] or "")
        st = str(r["status"] or "")
        st_l = st.lower()
        ok = st_l == "success"
        canc = st_l == "cancelled"
        hrs = _parse_dur_hours(r["duration"])
        tot_g = float(r["filament_weight_g"] or 0.0)
        lg = float(r["left_weight_g"] or 0.0)
        rg = float(r["right_weight_g"] or 0.0)
        ts = str(r["finished_at"] or r["started_at"] or "")
        dt = _parse_iso_dt(ts) or _parse_iso_dt(str(r["started_at"] or ""))

        if kind == "plate":
            use_g = tot_g
        else:
            is_l = r["left_nozzle_id"] == int(item_id)
            is_r = r["right_nozzle_id"] == int(item_id)
            use_g = 0.0
            if is_l:
                use_g += lg if lg > 0 else (tot_g if (not is_r and rg <= 0) else 0.0)
            if is_r:
                use_g += rg if rg > 0 else (0.0 if lg > 0 else tot_g)

        tot_prints += 1
        if ok:
            tot_ok += 1
        elif canc:
            tot_cancel += 1
        else:
            tot_fail += 1
        tot_hours += hrs
        tot_grams += use_g

        if serviced_dt is None or (dt is not None and dt > serviced_dt):
            since_prints += 1
            since_hours += hrs

        if (ts and ts >= last_used) or (not last_used and (last_print_id is None or pid > last_print_id)):
            last_used = ts
            last_print_id = pid
            last_print_name = pname
            last_print_status = st

        parsed_pts.append((dt, st_l, hrs))

        # Material & abrasive attribution
        srows = ps_map.get(pid) or []
        color_hex = ""
        if srows:
            color_hex = str(srows[0]["color_hex"] or "")
            seen_mats = set()
            for sr in srows:
                mat_lbl = str(sr["material"] or "").strip().upper() or _detect_material_label(sr["filament_name"])
                sg = float(sr["grams"] or 0.0)
                if sg <= 0 and len(srows) == 1:
                    sg = use_g
                is_abr = _is_abrasive_material(mat_lbl, str(sr["filament_name"] or ""))
                if is_abr:
                    abrasive_g += sg
                else:
                    standard_g += sg
                me = mat_map.setdefault(mat_lbl, {
                    "material": mat_lbl, "prints": 0, "ok": 0, "fail": 0, "cancel": 0,
                    "grams": 0.0, "hours": 0.0, "abrasive": is_abr,
                })
                me["grams"] += sg
                if mat_lbl not in seen_mats:
                    seen_mats.add(mat_lbl)
                    me["prints"] += 1
                    me["hours"] += hrs
                    if ok:
                        me["ok"] += 1
                    elif canc:
                        me["cancel"] += 1
                    else:
                        me["fail"] += 1
        else:
            mat_lbl = _detect_material_label(str(r["filament"] or ""))
            is_abr = _is_abrasive_material(mat_lbl, str(r["filament"] or ""))
            if is_abr:
                abrasive_g += use_g
            else:
                standard_g += use_g
            me = mat_map.setdefault(mat_lbl, {
                "material": mat_lbl, "prints": 0, "ok": 0, "fail": 0, "cancel": 0,
                "grams": 0.0, "hours": 0.0, "abrasive": is_abr,
            })
            me["prints"] += 1
            me["grams"] += use_g
            me["hours"] += hrs
            if ok:
                me["ok"] += 1
            elif canc:
                me["cancel"] += 1
            else:
                me["fail"] += 1

        recent_prints.append({
            "id": pid,
            "printer_id": str(r["printer_id"] or "x2d"),
            "name": pname,
            "status": st,
            "started_at": str(r["started_at"] or ""),
            "duration": str(r["duration"] or ""),
            "weight_g": round(use_g, 1),
            "filament": str(r["filament"] or ""),
            "color": color_hex,
        })

    recent_prints.reverse()
    recent_prints = recent_prints[:25]

    materials = []
    for me in mat_map.values():
        denom = me["ok"] + me["fail"]
        materials.append({
            "material": me["material"],
            "prints": me["prints"],
            "ok": me["ok"],
            "fail": me["fail"],
            "cancel": me["cancel"],
            "grams": round(me["grams"], 1),
            "hours": round(me["hours"], 1),
            "rate": round((100.0 * me["ok"]) / denom, 1) if denom > 0 else None,
            "abrasive": bool(me["abrasive"]),
        })
    materials.sort(key=lambda x: (x["prints"], x["grams"]), reverse=True)

    # Usage-over-time buckets (weekly if span <= 70 days, else monthly)
    valid_dts = [pt[0] for pt in parsed_pts if pt[0] is not None]
    use_weekly = False
    if len(valid_dts) >= 2:
        span_days = (max(valid_dts) - min(valid_dts)).days
        use_weekly = span_days <= 70
    elif len(valid_dts) == 1:
        use_weekly = True

    tl_buckets: dict[str, dict] = {}
    for dt, st_l, hrs in parsed_pts:
        if dt is None:
            continue
        if use_weekly:
            iso = dt.isocalendar()
            bkey = f"{iso.year}-W{iso.week:02d}"
            monday = dt - datetime.timedelta(days=dt.weekday())
            blbl = monday.strftime("%b %d")
        else:
            bkey = dt.strftime("%Y-%m")
            blbl = dt.strftime("%b %y")
        bk = tl_buckets.setdefault(bkey, {"key": bkey, "label": blbl, "prints": 0, "hours": 0.0, "ok": 0, "fail": 0})
        bk["prints"] += 1
        bk["hours"] += hrs
        if st_l == "success":
            bk["ok"] += 1
        elif st_l != "cancelled":
            bk["fail"] += 1
    timeline = [
        {
            "key": bk["key"],
            "label": bk["label"],
            "prints": bk["prints"],
            "hours": round(bk["hours"], 1),
            "ok": bk["ok"],
            "fail": bk["fail"],
        }
        for _, bk in sorted(tl_buckets.items())
    ][-12:]

    # Nozzle wear model (abrasive grams count 4x for hardened, 15x for brass/stainless)
    wear_summary = None
    if kind == "nozzle":
        style_l = (item.get("visual_style") or "").lower()
        name_l = (item.get("name") or "").lower() + " " + (item.get("spec") or "").lower()
        if "brass" in style_l or "brass" in name_l:
            tier, rec_max_g, abr_mult = "Brass (Standard)", 5000.0, 15.0
        elif "stainless" in style_l or "stainless" in name_l:
            tier, rec_max_g, abr_mult = "Stainless Steel", 8000.0, 10.0
        else:
            tier, rec_max_g, abr_mult = "Hardened Steel", 25000.0, 4.0
        eff_g = standard_g + abrasive_g * abr_mult
        wear_pct = min(100.0, round((100.0 * eff_g) / rec_max_g, 1)) if rec_max_g > 0 else 0.0
        wear_summary = {
            "tier": tier,
            "standard_g": round(standard_g, 1),
            "abrasive_g": round(abrasive_g, 1),
            "total_g": round(standard_g + abrasive_g, 1),
            "effective_g": round(eff_g, 1),
            "recommended_max_g": int(rec_max_g),
            "wear_pct": wear_pct,
        }

    denom_all = tot_ok + tot_fail
    item["stats"] = {
        "prints": tot_prints,
        "ok": tot_ok,
        "fail": tot_fail,
        "cancel": tot_cancel,
        "grams": round(tot_grams, 1),
        "hours": round(tot_hours, 1),
        "success_rate": round((100.0 * tot_ok) / denom_all, 1) if denom_all > 0 else None,
        "last_used": last_used,
        "last_print_id": last_print_id,
        "last_print_name": last_print_name,
        "last_print_status": last_print_status,
        "prints_since_service": since_prints,
        "hours_since_service": round(since_hours, 1),
    }

    return 200, {
        "item": item,
        "materials": materials,
        "wear": wear_summary,
        "timeline": timeline,
        "timeline_unit": "week" if use_weekly else "month",
        "recent_prints": recent_prints,
    }
