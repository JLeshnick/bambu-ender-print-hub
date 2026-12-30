#!/usr/bin/env python3
"""Backfill permanent HA raw event archives and print_events for recent prints.

Queries Home Assistant's `/api/history/period` for prints still inside HA
Recorder's retention window (120 days) that do not yet have `prints.ha_event_log`
populated, archives their full state/attribute timeline, and extracts structured
`print_events` (AMS auto-refills and HMS errors).

Usage:
    python3 scripts/backfill_ha_events.py              # backfill prints missing ha_event_log
    python3 scripts/backfill_ha_events.py --id 148     # backfill a specific print ID
    python3 scripts/backfill_ha_events.py --days 30    # limit to last 30 days
    python3 scripts/backfill_ha_events.py --force      # re-fetch even if already archived
    python3 scripts/backfill_ha_events.py --dry-run    # inspect without writing to DB
"""
from __future__ import annotations

import argparse
import contextlib
import datetime
import json
import pathlib
import sqlite3
import sys

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "ha-config"))

import ha_event_archive  # noqa: E402
import log_print as ltn  # noqa: E402
import prints_schema  # noqa: E402


def _parse_ts(raw: str | None) -> float | None:
    if not raw:
        return None
    s = str(raw).strip().replace(" ", "T")
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        dt = datetime.datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=ltn.LOCAL_TZ)
        return dt.timestamp()
    except ValueError:
        return None


def main() -> int:
    ap = argparse.ArgumentParser(description="Backfill HA raw event archives into prints.db")
    ap.add_argument("--id", type=int, default=0, help="Only backfill a specific print ID")
    ap.add_argument("--days", type=int, default=120, help="Lookback window in days (default: 120)")
    ap.add_argument("--limit", type=int, default=200, help="Max prints to process per run")
    ap.add_argument("--force", action="store_true", help="Re-capture even if ha_event_log already exists")
    ap.add_argument("--dry-run", action="store_true", help="Print findings without writing to DB")
    args = ap.parse_args()

    db_path = ltn._resolve_prints_db()
    if not db_path.is_file():
        print(f"prints.db not found at {db_path}", file=sys.stderr)
        return 1

    spools = ltn.fetch_spoolman_spools() or []

    with contextlib.closing(sqlite3.connect(str(db_path), timeout=30)) as conn:
        conn.row_factory = sqlite3.Row
        if not args.dry_run:
            prints_schema.ensure_schema(conn)
        pcols = {r[1] for r in conn.execute("PRAGMA table_info(prints)").fetchall()}
        has_ha_col = "ha_event_log" in pcols
        has_pid_col = "printer_id" in pcols

        where = ["started_at != ''", "finished_at != ''"]
        params: list = []
        if has_pid_col:
            where.append("(printer_id = '' OR printer_id = 'x2d')")
        if args.id > 0:
            where.append("id = ?")
            params.append(args.id)
        else:
            cutoff = (datetime.datetime.now(ltn.LOCAL_TZ) - datetime.timedelta(days=max(1, args.days))).isoformat(timespec="seconds")
            where.append("started_at >= ?")
            params.append(cutoff)
            if has_ha_col and not args.force:
                where.append("(ha_event_log IS NULL OR ha_event_log = '')")

        rows = conn.execute(
            f"SELECT id, print_name, started_at, finished_at, run_key FROM prints WHERE {' AND '.join(where)} ORDER BY id DESC LIMIT ?",
            params + [max(1, args.limit)],
        ).fetchall()

        print(f"Found {len(rows)} print(s) to check (dry_run={args.dry_run}).")
        updated = 0
        for row in rows:
            pid = int(row["id"])
            st_ts = _parse_ts(row["started_at"])
            en_ts = _parse_ts(row["finished_at"])
            if not st_ts or not en_ts or en_ts < st_ts:
                continue

            archive = ha_event_archive.fetch_print_ha_archive(
                ltn.ha_get, ltn.PRINTER_PREFIX, st_ts, en_ts, timeout=12
            )
            if not archive or (not archive.get("events") and not archive.get("series")):
                print(f"  #{pid} ({row['print_name']}): no HA history found in window")
                continue

            # Resolve slot->spool from print_spools first, then print_runs, then live Spoolman
            ps_rows = conn.execute(
                "SELECT slot_key, spool_id FROM print_spools WHERE print_id = ?", (pid,)
            ).fetchall()
            ps_slot_map = {str(r["slot_key"]): int(r["spool_id"]) for r in ps_rows if r["slot_key"] and r["spool_id"] is not None}
            start_trays = ltn._load_start_trays_snapshot(str(row["run_key"] or ""))

            def _lookup_slot(slot_key: str) -> int | None:
                if slot_key in ps_slot_map:
                    return ps_slot_map[slot_key]
                ent = start_trays.get(slot_key) if isinstance(start_trays, dict) else None
                if isinstance(ent, dict) and ent.get("spool_id") is not None and str(ent["spool_id"]).isdigit():
                    return int(ent["spool_id"])
                sp = ltn._find_spool_for_tray(spools, slot_key.replace("_", " "))
                if sp and sp.get("id") is not None and str(sp["id"]).isdigit():
                    return int(sp["id"])
                return None

            events, refills = ha_event_archive.detect_print_events_and_refills(
                archive, st_ts, en_ts, slot_spool_lookup=_lookup_slot, tz=ltn.LOCAL_TZ
            )
            arch_json = json.dumps(archive, separators=(",", ":"))
            print(
                f"  #{pid} ({row['print_name']}): {len(archive.get('events') or [])} HA transitions, "
                f"{len(archive.get('progress') or [])} progress ticks, {len(events)} print_events "
                f"({len(refills)} refill(s)), {len(arch_json)} bytes"
            )
            for ev in events:
                print(f"     -> [{ev['event_type']}] {ev['summary']}")

            if not args.dry_run:
                conn.execute("UPDATE prints SET ha_event_log = ? WHERE id = ?", (arch_json, pid))
                ltn._write_print_events_rows(conn, pid, events)
                conn.commit()
            updated += 1

    print(f"Done. Processed {updated} print(s).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
