#!/usr/bin/env python3
"""Canonical SQLite schema and PRAGMA user_version migrations for prints.db.

Lives under ha-config/ so both the Home Assistant container (/config/log_print.py)
and the host migration CLI (ops/migrate_db.py) share the exact same schema.
"""
import contextlib
import datetime
import pathlib
import sqlite3
import time
from typing import Callable


DEFAULT_PRINTER_ID = "x2d"
KNOWN_PRINTER_IDS = ("x2d", "ender_s1_plus")


def normalize_printer_id(val) -> str:
    """Canonicalize a printer_id value, defaulting blank/unknown values to x2d."""
    s = str(val or "").strip().lower().replace("-", "_").replace(" ", "_")
    if s in ("ender", "ender_s1_plus", "ender3_s1_plus", "ender_3_s1_plus", "ender3s1plus", "s1", "s1+", "s1_plus", "s1plus"):
        return "ender_s1_plus"
    return DEFAULT_PRINTER_ID


def resolve_installed_hardware(conn: sqlite3.Connection, printer_id: str) -> dict[str, tuple[int, str]]:
    """Return {slot_suffix: (id, name)} for currently installed hardware on printer_id."""
    full = resolve_installed_hardware_full(conn, printer_id)
    return {k: (v["id"], v["name"]) for k, v in full.items()}


def resolve_installed_hardware_full(conn: sqlite3.Connection, printer_id: str) -> dict[str, dict]:
    """Return {slot_suffix: {id, name, nozzle_size_mm, slicer_bed_type}} for installed hardware."""
    npr = normalize_printer_id(printer_id)
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
    if "hardware_items" not in tables:
        return {}
    prefix = f"{npr}:"
    out: dict[str, dict] = {}
    for row in conn.execute(
        "SELECT id, name, installed_slot, nozzle_size_mm, slicer_bed_type FROM hardware_items WHERE printer_id = ? AND installed_slot != ''",
        (npr,),
    ).fetchall():
        slot = str(row[2] or "")
        if slot.startswith(prefix):
            out[slot[len(prefix):]] = {
                "id": int(row[0]),
                "name": str(row[1] or ""),
                "nozzle_size_mm": str(row[3] or ""),
                "slicer_bed_type": str(row[4] or ""),
            }
    return out


def match_hardware_id(conn: sqlite3.Connection, kind: str, printer_id: str, name: str) -> int | None:
    """Resolve a hardware_items.id by exact (case-insensitive) name."""
    nm = str(name or "").strip().lower()
    if not nm:
        return None
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
    if "hardware_items" not in tables:
        return None
    row = conn.execute(
        "SELECT id FROM hardware_items WHERE kind = ? AND printer_id = ? AND LOWER(TRIM(name)) = ? LIMIT 1",
        (kind, normalize_printer_id(printer_id), nm),
    ).fetchone()
    return int(row[0]) if row else None


def _col_names(conn: sqlite3.Connection, table: str) -> set[str]:
    return {row[1] for row in conn.execute(f"PRAGMA table_info({table})").fetchall()}


def _mig_1(conn: sqlite3.Connection) -> None:
    """v1: Ensure baseline prints table + indexes on started_at and status."""
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS prints (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            print_name TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT '',
            started_at TEXT DEFAULT '',
            finished_at TEXT DEFAULT '',
            duration TEXT DEFAULT '',
            filament TEXT DEFAULT '',
            filament_id TEXT DEFAULT '',
            filament_weight_g REAL DEFAULT 0,
            filament_cost REAL DEFAULT 0,
            bed_type TEXT DEFAULT '',
            left_nozzle TEXT DEFAULT '',
            right_nozzle TEXT DEFAULT '',
            left_weight_g REAL DEFAULT 0,
            right_weight_g REAL DEFAULT 0,
            left_k_value TEXT DEFAULT '',
            right_k_value TEXT DEFAULT '',
            tags TEXT DEFAULT '',
            notes TEXT DEFAULT '',
            slicer_settings TEXT DEFAULT '',
            raw_telemetry TEXT DEFAULT '',
            cover_file TEXT DEFAULT '',
            snapshot_file TEXT DEFAULT '',
            created_at TEXT DEFAULT '',
            updated_at TEXT DEFAULT ''
        )
        """
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_prints_started_at ON prints(started_at)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_prints_status ON prints(status)")


def _mig_2(conn: sqlite3.Connection) -> None:
    """v2: Enable WAL mode and add makerworld_url column for persistent links."""
    if not conn.in_transaction:
        conn.execute("PRAGMA journal_mode=WAL")
    if "makerworld_url" not in _col_names(conn, "prints"):
        conn.execute("ALTER TABLE prints ADD COLUMN makerworld_url TEXT DEFAULT ''")


def _mig_3(conn: sqlite3.Connection) -> None:
    """v3: Add spool_id column (comma-separated physical Spoolman spool IDs used per print)."""
    if "spool_id" not in _col_names(conn, "prints"):
        conn.execute("ALTER TABLE prints ADD COLUMN spool_id TEXT DEFAULT ''")


def _detect_mat_token(text: str) -> str:
    up = str(text or "").upper()
    for tok in ("PETG-CF", "PLA-CF", "PAHT-CF", "PA-CF", "ASA", "ABS", "TPU", "PETG", "PLA", "PVA", "PC", "PA"):
        if tok in up:
            return tok
    return "PLA"


def _mig_4(conn: sqlite3.Connection) -> None:
    """v4: Add run_key unique run token and structured print_spools attribution table."""
    import re

    if "run_key" not in _col_names(conn, "prints"):
        conn.execute("ALTER TABLE prints ADD COLUMN run_key TEXT DEFAULT ''")
    conn.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_prints_run_key ON prints(run_key) WHERE run_key != ''"
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS print_spools (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            print_id INTEGER NOT NULL,
            seq INTEGER NOT NULL DEFAULT 0,
            spool_id INTEGER,
            filament_id INTEGER,
            filament_name TEXT DEFAULT '',
            material TEXT DEFAULT '',
            color_hex TEXT DEFAULT '',
            slot_key TEXT DEFAULT '',
            extruder TEXT DEFAULT '',
            grams REAL DEFAULT 0,
            FOREIGN KEY(print_id) REFERENCES prints(id) ON DELETE CASCADE
        )
        """
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_print_spools_print_id ON print_spools(print_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_print_spools_spool_id ON print_spools(spool_id)")

    # Backfill structured print_spools rows for existing prints not yet represented
    rows = conn.execute(
        """
        SELECT p.id, p.filament, p.filament_id, p.spool_id, p.filament_weight_g,
               p.left_nozzle, p.right_nozzle, p.slicer_settings
        FROM prints p
        LEFT JOIN print_spools ps ON ps.print_id = p.id
        WHERE ps.id IS NULL
        """
    ).fetchall()
    to_insert = []
    for pid, raw_fil, raw_fid, raw_sid, tot_w, l_noz, r_noz, ss in rows:
        names = [x.strip() for x in str(raw_fil or "").split(",") if x.strip()]
        fids = [x.strip() for x in str(raw_fid or "").split(",") if x.strip()]
        sids = [x.strip() for x in str(raw_sid or "").split(",") if x.strip()]
        w_total = float(tot_w or 0.0)
        slicer_mats = []
        for m in re.finditer(r"Filament(?:\s+\d+)?:\s*([A-Za-z0-9+_-]+).*?\[([^\]]+)\]", str(ss or "")):
            mtype = m.group(1).upper()
            gm = re.search(r"([0-9.]+)g", m.group(2))
            slicer_mats.append((mtype, float(gm.group(1)) if gm else 0.0))

        count = max(len(names), len(sids), len(slicer_mats))
        if count == 0:
            if w_total > 0:
                extr = "right" if (r_noz and not l_noz) else ("left" if l_noz else "")
                to_insert.append((int(pid), 0, None, None, "", "PLA", "", "", extr, round(w_total, 2)))
            continue

        # If 1 filament profile fed from 2 physical spools, expand names/fids to match sids
        if len(sids) > 1 and len(names) == 1:
            names = names * len(sids)
        if len(sids) > 1 and len(fids) == 1:
            fids = fids * len(sids)

        tot_sm = sum(mg for _, mg in slicer_mats if mg > 0)
        use_sm_grams = len(slicer_mats) == count and tot_sm > 0
        sid_aligned = len(sids) == count
        fid_aligned = len(fids) == count

        for idx in range(count):
            fn = names[idx] if idx < len(names) else ""
            sid_val = int(sids[idx]) if (sid_aligned and sids[idx].isdigit()) else None
            fid_val = int(fids[idx]) if (fid_aligned and fids[idx].isdigit()) else (int(fids[0]) if len(fids) == 1 and fids[0].isdigit() else None)
            mat = slicer_mats[idx][0] if idx < len(slicer_mats) else _detect_mat_token(fn)
            grams = round(w_total * (slicer_mats[idx][1] / tot_sm), 2) if use_sm_grams else round(w_total / count, 2)
            extr = "right" if (r_noz and not l_noz) else ("left" if (l_noz and not r_noz) else "")
            to_insert.append((int(pid), idx, sid_val, fid_val, fn, mat, "", "", extr, grams))

    if to_insert:
        conn.executemany(
            """
            INSERT INTO print_spools (
                print_id, seq, spool_id, filament_id, filament_name,
                material, color_hex, slot_key, extruder, grams
            ) VALUES (?,?,?,?,?,?,?,?,?,?)
            """,
            to_insert,
        )


def _mig_5(conn: sqlite3.Connection) -> None:
    """v5 (11E.4): durable pause/resume intervals, linked to prints by run_key or time window.

    A pause row is opened by `pause_tracker.py pause` (print_id/run_key may still be
    unknown mid-print) and closed by `resume`, or by log_print.py when the print ends
    while still paused (`end_reason = 'ended_paused'`). `print_id` is back-filled once
    the terminal prints row exists.
    """
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS print_pauses (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            print_id INTEGER,
            run_key TEXT DEFAULT '',
            task_name TEXT DEFAULT '',
            paused_at TEXT NOT NULL DEFAULT '',
            resumed_at TEXT DEFAULT '',
            paused_s REAL DEFAULT 0,
            progress_pct REAL,
            layer INTEGER,
            total_layers INTEGER,
            active_tray TEXT DEFAULT '',
            spool_id INTEGER,
            hms_code TEXT DEFAULT '',
            error_code TEXT DEFAULT '',
            reason TEXT DEFAULT '',
            end_reason TEXT DEFAULT '',
            created_at TEXT DEFAULT '',
            updated_at TEXT DEFAULT '',
            FOREIGN KEY(print_id) REFERENCES prints(id) ON DELETE CASCADE
        )
        """
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_print_pauses_print_id ON print_pauses(print_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_print_pauses_run_key ON print_pauses(run_key)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_print_pauses_paused_at ON print_pauses(paused_at)")


def _mig_6(conn: sqlite3.Connection) -> None:
    """Add left_flow_rate, right_flow_rate, and pa_calibrated_at snapshot columns to prints."""
    cols = {r[1] for r in conn.execute("PRAGMA table_info(prints)").fetchall()}
    for col, ddl in (
        ("left_flow_rate", "TEXT NOT NULL DEFAULT ''"),
        ("right_flow_rate", "TEXT NOT NULL DEFAULT ''"),
        ("pa_calibrated_at", "TEXT NOT NULL DEFAULT ''"),
    ):
        if col not in cols:
            conn.execute(f"ALTER TABLE prints ADD COLUMN {col} {ddl}")


def _mig_7(conn: sqlite3.Connection) -> None:
    """v7: Add flow_cal_mode on prints and per-spool calibration snapshots on print_spools."""
    p_cols = _col_names(conn, "prints")
    if "flow_cal_mode" not in p_cols:
        conn.execute("ALTER TABLE prints ADD COLUMN flow_cal_mode TEXT NOT NULL DEFAULT ''")
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
    if "print_spools" in tables:
        ps_cols = _col_names(conn, "print_spools")
        for col, ddl in (
            ("k_value", "TEXT NOT NULL DEFAULT ''"),
            ("flow_rate", "TEXT NOT NULL DEFAULT ''"),
            ("pa_nozzle", "TEXT NOT NULL DEFAULT ''"),
            ("pa_calibrated_at", "TEXT NOT NULL DEFAULT ''"),
            ("cal_meta", "TEXT NOT NULL DEFAULT ''"),
        ):
            if col not in ps_cols:
                conn.execute(f"ALTER TABLE print_spools ADD COLUMN {col} {ddl}")


def _mig_8(conn: sqlite3.Connection) -> None:
    """v8: Add printer_id column (x2d default) to prints and print_pauses for multi-printer support."""
    p_cols = _col_names(conn, "prints")
    if "printer_id" not in p_cols:
        conn.execute("ALTER TABLE prints ADD COLUMN printer_id TEXT NOT NULL DEFAULT 'x2d'")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_prints_printer_id ON prints(printer_id)")
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
    if "print_pauses" in tables:
        pp_cols = _col_names(conn, "print_pauses")
        if "printer_id" not in pp_cols:
            conn.execute("ALTER TABLE print_pauses ADD COLUMN printer_id TEXT NOT NULL DEFAULT 'x2d'")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_print_pauses_printer_id ON print_pauses(printer_id)")


def _mig_9(conn: sqlite3.Connection) -> None:
    """v9: Add print_runs table for start-to-finish tracking, outage reconcile, and spool snapshots."""
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS print_runs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            printer_id TEXT NOT NULL DEFAULT 'x2d',
            run_key TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'active',
            task_name TEXT NOT NULL DEFAULT '',
            gcode_file TEXT NOT NULL DEFAULT '',
            plate_index INTEGER,
            started_at TEXT NOT NULL DEFAULT '',
            start_ts REAL NOT NULL DEFAULT 0,
            last_seen_at TEXT NOT NULL DEFAULT '',
            last_status TEXT NOT NULL DEFAULT '',
            last_progress REAL,
            spool_snapshot TEXT NOT NULL DEFAULT '',
            print_id INTEGER,
            needs_review INTEGER NOT NULL DEFAULT 0,
            review_reason TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL DEFAULT ''
        )
        """
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_print_runs_printer_status ON print_runs(printer_id, status)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_print_runs_run_key ON print_runs(run_key)")


def _mig_10(conn: sqlite3.Connection) -> None:
    """v10: Add ha_event_log archive column on prints and structured print_events table."""
    p_cols = _col_names(conn, "prints")
    if "ha_event_log" not in p_cols:
        conn.execute("ALTER TABLE prints ADD COLUMN ha_event_log TEXT NOT NULL DEFAULT ''")
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS print_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            print_id INTEGER NOT NULL,
            event_type TEXT NOT NULL DEFAULT '',
            event_at TEXT NOT NULL DEFAULT '',
            progress_pct REAL,
            layer INTEGER,
            from_slot TEXT DEFAULT '',
            to_slot TEXT DEFAULT '',
            from_spool_id INTEGER,
            to_spool_id INTEGER,
            hms_code TEXT DEFAULT '',
            summary TEXT DEFAULT '',
            details_json TEXT DEFAULT '',
            created_at TEXT DEFAULT '',
            FOREIGN KEY(print_id) REFERENCES prints(id) ON DELETE CASCADE
        )
        """
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_print_events_print_id ON print_events(print_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_print_events_type ON print_events(event_type)")


def _mig_11(conn: sqlite3.Connection) -> None:
    """v11: Add hardware_items inventory (build plates + nozzles) and FK links on prints."""
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS hardware_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            kind TEXT NOT NULL DEFAULT 'plate',
            printer_id TEXT NOT NULL DEFAULT 'x2d',
            name TEXT NOT NULL DEFAULT '',
            brand TEXT NOT NULL DEFAULT '',
            spec TEXT NOT NULL DEFAULT '',
            nozzle_size_mm TEXT NOT NULL DEFAULT '',
            slicer_bed_type TEXT NOT NULL DEFAULT '',
            visual_style TEXT NOT NULL DEFAULT '',
            accent_color TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'active',
            installed_slot TEXT NOT NULL DEFAULT '',
            notes TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL DEFAULT ''
        )
        """
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_hardware_items_kind_printer ON hardware_items(kind, printer_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_hardware_items_slot ON hardware_items(installed_slot)")

    p_cols = _col_names(conn, "prints")
    for col, ddl in (
        ("plate_id", "INTEGER"),
        ("left_nozzle_id", "INTEGER"),
        ("right_nozzle_id", "INTEGER"),
    ):
        if col not in p_cols:
            conn.execute(f"ALTER TABLE prints ADD COLUMN {col} {ddl}")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_prints_plate_id ON prints(plate_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_prints_left_nozzle_id ON prints(left_nozzle_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_prints_right_nozzle_id ON prints(right_nozzle_id)")

    existing_cnt = int(conn.execute("SELECT COUNT(*) FROM hardware_items").fetchone()[0])
    if existing_cnt == 0:
        now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
        seeds = [
            # X2D Build Plates
            (
                "plate", "x2d", "Bambu Textured PEI Plate", "Bambu Lab",
                "257×257mm · Double-Sided Gold PEI", "", "Textured PEI Plate",
                "bambu_textured_pei", "#D49B38", "active", "x2d:plate",
                "Stock X2D double-sided textured PEI plate.", now_iso, now_iso,
            ),
            (
                "plate", "x2d", "BIQU CryoGrip Pro Glacier", "BIQU",
                "257×257mm · Double-Sided Glacier Cool", "", "Cool Plate / Smooth PEI",
                "biqu_glacier", "#4A90B8", "active", "",
                "Low-temp adhesion plate for PLA/PETG/ABS; slice as Cool Plate or Smooth PEI.", now_iso, now_iso,
            ),
            # X2D Nozzles (matching configuration.yaml options)
            (
                "nozzle", "x2d", "Bambu 0.4mm Hardened (Stock #1)", "Bambu Lab",
                "0.4mm Hardened Steel", "0.4", "", "nozzle_hardened", "#64748B",
                "active", "x2d:left", "", now_iso, now_iso,
            ),
            (
                "nozzle", "x2d", "Bambu 0.4mm Hardened (Stock #2)", "Bambu Lab",
                "0.4mm Hardened Steel", "0.4", "", "nozzle_hardened", "#64748B",
                "active", "x2d:right", "", now_iso, now_iso,
            ),
            (
                "nozzle", "x2d", "Bambu 0.4mm Hardened (Spare #3)", "Bambu Lab",
                "0.4mm Hardened Steel", "0.4", "", "nozzle_hardened", "#64748B",
                "spare", "", "", now_iso, now_iso,
            ),
            (
                "nozzle", "x2d", "Bambu 0.2mm Stainless (FAH059)", "Bambu Lab",
                "0.2mm Stainless Steel", "0.2", "", "nozzle_stainless", "#94A3B8",
                "spare", "", "", now_iso, now_iso,
            ),
            (
                "nozzle", "x2d", "Sahvaim 0.2mm Hardened", "Sahvaim",
                "0.2mm Hardened Steel", "0.2", "", "nozzle_hardened", "#475569",
                "spare", "", "", now_iso, now_iso,
            ),
            (
                "nozzle", "x2d", "Sahvaim 0.4mm Hardened", "Sahvaim",
                "0.4mm Hardened Steel", "0.4", "", "nozzle_hardened", "#475569",
                "spare", "", "", now_iso, now_iso,
            ),
            (
                "nozzle", "x2d", "Sahvaim 0.6mm Hardened", "Sahvaim",
                "0.6mm Hardened Steel", "0.6", "", "nozzle_hardened", "#475569",
                "spare", "", "", now_iso, now_iso,
            ),
            (
                "nozzle", "x2d", "Sahvaim 0.8mm Hardened", "Sahvaim",
                "0.8mm Hardened Steel", "0.8", "", "nozzle_hardened", "#475569",
                "spare", "", "", now_iso, now_iso,
            ),
            # Ender 3 S1 Plus Hardware
            (
                "plate", "ender_s1_plus", "Ender S1+ PEI Sheet", "Creality",
                "300×300mm · Textured PEI Spring Steel", "", "PEI",
                "ender_pei", "#C6923A", "active", "ender_s1_plus:plate",
                "Stock magnetic PEI spring steel build plate.", now_iso, now_iso,
            ),
            (
                "nozzle", "ender_s1_plus", "Ender S1+ 0.4mm Brass", "Creality",
                "0.4mm Brass Sprite/MK8", "0.4", "", "nozzle_brass", "#D97706",
                "active", "ender_s1_plus:nozzle", "", now_iso, now_iso,
            ),
        ]
        conn.executemany(
            """
            INSERT INTO hardware_items (
                kind, printer_id, name, brand, spec, nozzle_size_mm, slicer_bed_type,
                visual_style, accent_color, status, installed_slot, notes, created_at, updated_at
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            """,
            seeds,
        )

    # Backfill plate_id / left_nozzle_id / right_nozzle_id on existing prints
    items = conn.execute(
        "SELECT id, kind, printer_id, name FROM hardware_items"
    ).fetchall()
    noz_by_name = {str(r[3]).strip().lower(): int(r[0]) for r in items if r[1] == "nozzle"}
    plate_by_key = {(str(r[2]), str(r[3]).strip().lower()): int(r[0]) for r in items if r[1] == "plate"}
    x2d_pei_id = plate_by_key.get(("x2d", "bambu textured pei plate"))
    x2d_glacier_id = plate_by_key.get(("x2d", "biqu cryogrip pro glacier"))
    ender_pei_id = plate_by_key.get(("ender_s1_plus", "ender s1+ pei sheet"))
    ender_noz_id = noz_by_name.get("ender s1+ 0.4mm brass")

    has_printer_col = "printer_id" in _col_names(conn, "prints")
    sel_sql = (
        "SELECT id, printer_id, bed_type, left_nozzle, right_nozzle, plate_id, left_nozzle_id, right_nozzle_id FROM prints"
        if has_printer_col
        else "SELECT id, 'x2d' AS printer_id, bed_type, left_nozzle, right_nozzle, plate_id, left_nozzle_id, right_nozzle_id FROM prints"
    )
    updates = []
    for pid, pr_id, bed_raw, l_noz, r_noz, cur_pid, cur_lid, cur_rid in conn.execute(sel_sql).fetchall():
        npr = normalize_printer_id(pr_id)
        new_pid = cur_pid
        new_lid = cur_lid
        new_rid = cur_rid
        if new_pid is None:
            bl = str(bed_raw or "").strip().lower()
            if bl:
                exact = plate_by_key.get((npr, bl))
                if exact is not None:
                    new_pid = exact
                elif npr == "ender_s1_plus" and ender_pei_id is not None and "pei" in bl:
                    new_pid = ender_pei_id
                elif npr == "x2d":
                    if "glacier" in bl or "cryogrip" in bl:
                        new_pid = x2d_glacier_id
                    elif "textured" in bl or "pei" in bl:
                        new_pid = x2d_pei_id
        if new_lid is None:
            ll = str(l_noz or "").strip().lower()
            if ll:
                new_lid = noz_by_name.get(ll)
                if new_lid is None and npr == "ender_s1_plus" and "0.4" in ll and ender_noz_id is not None:
                    new_lid = ender_noz_id
        if new_rid is None:
            rl = str(r_noz or "").strip().lower()
            if rl:
                new_rid = noz_by_name.get(rl)
        if (new_pid, new_lid, new_rid) != (cur_pid, cur_lid, cur_rid):
            updates.append((new_pid, new_lid, new_rid, int(pid)))
    if updates:
        conn.executemany(
            "UPDATE prints SET plate_id = ?, left_nozzle_id = ?, right_nozzle_id = ? WHERE id = ?",
            updates,
        )


def _mig_12(conn: sqlite3.Connection) -> None:
    """v12: Add last_serviced_at and service_note columns to hardware_items for cleaning/maintenance tracking."""
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
    if "hardware_items" not in tables:
        return
    h_cols = _col_names(conn, "hardware_items")
    if "last_serviced_at" not in h_cols:
        conn.execute("ALTER TABLE hardware_items ADD COLUMN last_serviced_at TEXT NOT NULL DEFAULT ''")
    if "service_note" not in h_cols:
        conn.execute("ALTER TABLE hardware_items ADD COLUMN service_note TEXT NOT NULL DEFAULT ''")


MIGRATIONS: list[tuple[int, Callable[[sqlite3.Connection], None]]] = [
    (1, _mig_1),
    (2, _mig_2),
    (3, _mig_3),
    (4, _mig_4),
    (5, _mig_5),
    (6, _mig_6),
    (7, _mig_7),
    (8, _mig_8),
    (9, _mig_9),
    (10, _mig_10),
    (11, _mig_11),
    (12, _mig_12),
]
LATEST_VERSION = MIGRATIONS[-1][0]


def _ensure_wal_outside_txn(conn: sqlite3.Connection) -> None:
    if conn.in_transaction:
        return
    try:
        cur_mode = str(conn.execute("PRAGMA journal_mode").fetchone()[0] or "").lower()
        if cur_mode != "wal":
            conn.execute("PRAGMA journal_mode=WAL")
    except sqlite3.OperationalError:
        pass


def ensure_schema(conn: sqlite3.Connection) -> tuple[int, int]:
    """Apply any pending schema migrations atomically under BEGIN IMMEDIATE."""
    cur = int(conn.execute("PRAGMA user_version").fetchone()[0])
    if cur >= LATEST_VERSION:
        return cur, cur

    # WAL journal mode must be switched outside a transaction
    if cur < 2:
        _ensure_wal_outside_txn(conn)

    prev_iso = conn.isolation_level
    switched_iso = False
    if prev_iso is not None and not conn.in_transaction:
        conn.isolation_level = None
        switched_iso = True
    try:
        began = False
        if not conn.in_transaction:
            for attempt in range(40):
                try:
                    conn.execute("BEGIN IMMEDIATE")
                    began = True
                    break
                except sqlite3.OperationalError as exc:
                    if any(w in str(exc).lower() for w in ("locked", "busy")) and attempt < 39:
                        time.sleep(min(0.25, 0.02 * (attempt + 1)))
                        continue
                    raise
        try:
            cur_locked = int(conn.execute("PRAGMA user_version").fetchone()[0])
            pending = [(v, fn) for v, fn in MIGRATIONS if v > cur_locked]
            if not pending:
                if began:
                    conn.execute("COMMIT")
                return cur_locked, cur_locked
            for ver, fn in pending:
                fn(conn)
                conn.execute(f"PRAGMA user_version = {ver}")
            if began:
                conn.execute("COMMIT")
            return cur_locked, pending[-1][0]
        except Exception:
            if began and conn.in_transaction:
                conn.execute("ROLLBACK")
            raise
    finally:
        if switched_iso:
            conn.isolation_level = prev_iso


def migrate(
    db_path: pathlib.Path,
    backup_dir: pathlib.Path | None = None,
    verbose: bool = True,
) -> tuple[int, int]:
    """Migrate db_path to LATEST_VERSION, optionally saving a pre-migration snapshot."""
    db_path.parent.mkdir(parents=True, exist_ok=True)
    existed = db_path.is_file() and db_path.stat().st_size > 0
    with contextlib.closing(sqlite3.connect(str(db_path), timeout=30)) as conn:
        cur = int(conn.execute("PRAGMA user_version").fetchone()[0])
        pending = [(v, fn) for v, fn in MIGRATIONS if v > cur]
        if not pending:
            return cur, cur

        if existed and backup_dir is not None:
            backup_dir.mkdir(parents=True, exist_ok=True)
            stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
            bak = backup_dir / f"pre-migrate-v{cur}-{stamp}.db"
            # sqlite3's own context manager only commits; closing() actually closes
            with contextlib.closing(sqlite3.connect(str(bak))) as dst:
                conn.backup(dst)
            if verbose:
                print(f"[migrate_db] Pre-migration snapshot saved: {bak.name}")

        before_v, after_v = ensure_schema(conn)
        if verbose:
            for ver, fn in pending:
                if ver > before_v:
                    print(f"[migrate_db] Applied migration v{ver}: {fn.__doc__}")
        return before_v, after_v
