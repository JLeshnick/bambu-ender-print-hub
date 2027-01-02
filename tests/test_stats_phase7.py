#!/usr/bin/env python3
"""Phase 7 contract tests: real stack_stats.py output fed directly into JS modules."""
import datetime
import json
import os
import pathlib
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
import urllib.error
import urllib.request
from zoneinfo import ZoneInfo

ROOT = pathlib.Path(__file__).resolve().parent.parent
HA_DIR = ROOT / "ha-config"
if str(HA_DIR) not in sys.path:
    sys.path.insert(0, str(HA_DIR))

import prints_schema as ps  # noqa: E402
import stack_stats as ss  # noqa: E402


def _make_synthetic_stack(td: pathlib.Path, tz_name: str = "America/Chicago"):
    """Build a synthetic prints.db with prints exercising Phase 7 edge cases."""
    tz = ZoneInfo(tz_name)
    www = td / "www"
    snaps = www / "snapshots"
    tls = td / "timelapses"
    www.mkdir(parents=True, exist_ok=True)
    snaps.mkdir(parents=True, exist_ok=True)
    tls.mkdir(parents=True, exist_ok=True)
    db = td / "prints.db"

    now_local = datetime.datetime.now(tz)
    today_midnight = now_local.replace(hour=0, minute=0, second=0, microsecond=0)
    # Day 6 days ago (inside 7D calendar window [today-6 .. today]) at 22:00
    d_boundary = today_midnight - datetime.timedelta(days=6)
    dt_b_start = d_boundary.replace(hour=22, minute=0)
    dt_b_end = dt_b_start + datetime.timedelta(minutes=30)

    # Multi-material failed print: 95g PLA White + 5g PETG Red (X2D)
    dt_mm_start = today_midnight - datetime.timedelta(days=2) + datetime.timedelta(hours=10)
    dt_mm_end = dt_mm_start + datetime.timedelta(hours=1)

    # Cancelled-only filament print: 5g TPU Blue (X2D)
    dt_canc_start = today_midnight - datetime.timedelta(days=1) + datetime.timedelta(hours=9)
    dt_canc_end = dt_canc_start + datetime.timedelta(minutes=15)

    # Ender S1+ print with "Polymaker Space Gray" name (must NOT classify as PA)
    dt_end_start = today_midnight - datetime.timedelta(days=1) + datetime.timedelta(hours=14)
    dt_end_end = dt_end_start + datetime.timedelta(hours=2)

    # Cross-midnight 30h X2D print (starts 3 days ago at 18:00, finishes 2 days ago at 24:00)
    dt_long_start = today_midnight - datetime.timedelta(days=4) + datetime.timedelta(hours=18)
    dt_long_end = dt_long_start + datetime.timedelta(hours=30)

    # Snapshot test: Print A cancelled with NO snapshot_file, Print B failed 4 min later WITH snapshot_file
    dt_a_start = today_midnight - datetime.timedelta(days=1) + datetime.timedelta(hours=11, minutes=50)
    dt_a_end = today_midnight - datetime.timedelta(days=1) + datetime.timedelta(hours=12, minutes=0)
    dt_b_start_snap = today_midnight - datetime.timedelta(days=1) + datetime.timedelta(hours=12, minutes=2)
    dt_b_end_snap = today_midnight - datetime.timedelta(days=1) + datetime.timedelta(hours=12, minutes=4)

    # Snapshot saved > 10 minutes after finished_at
    dt_c_start = today_midnight - datetime.timedelta(days=1) + datetime.timedelta(hours=16, minutes=0)
    dt_c_end = dt_c_start + datetime.timedelta(minutes=20)

    snap_b = "2026-12-28_12-04-00_result.jpg"
    snap_c = "2026-12-28_16-35-00_result.jpg"
    (snaps / snap_b).write_bytes(b"jpg" * 200)
    (snaps / snap_c).write_bytes(b"jpg" * 200)
    # Give snap_b mtime right at dt_b_end_snap so timestamp guesser would wrongly match Print A too
    os.utime(snaps / snap_b, (dt_b_end_snap.timestamp(), dt_b_end_snap.timestamp()))
    os.utime(snaps / snap_c, ((dt_c_end + datetime.timedelta(minutes=15)).timestamp(), (dt_c_end + datetime.timedelta(minutes=15)).timestamp()))

    conn = sqlite3.connect(str(db))
    ps.ensure_schema(conn)

    # 1: Boundary-day X2D success (20g)
    cur = conn.execute(
        """INSERT INTO prints (printer_id, print_name, status, started_at, finished_at, duration,
           filament, filament_id, spool_id, filament_weight_g, filament_cost,
           left_nozzle, left_weight_g, right_nozzle, right_weight_g, tags, snapshot_file)
           VALUES ('x2d', 'Boundary Print', 'Success', ?, ?, '30m',
           'Sunlu PLA - Black', '1', '1', 20.0, 0.40,
           'Bambu 0.4mm Hardened', 20.0, '', 0.0, 'Sam', '')""",
        (dt_b_start.isoformat(timespec="seconds"), dt_b_end.isoformat(timespec="seconds")),
    )
    p1 = cur.lastrowid
    conn.execute(
        """INSERT INTO print_spools (print_id, seq, spool_id, filament_id, filament_name, material, color_hex, slot_key, extruder, grams)
           VALUES (?, 0, 1, 1, 'Sunlu PLA - Black', 'PLA', '#111111', 'tray_1', 'left', 20.0)""",
        (p1,),
    )

    # 2: Multi-material failed print: 95g PLA White + 5g PETG Red
    cur = conn.execute(
        """INSERT INTO prints (printer_id, print_name, status, started_at, finished_at, duration,
           filament, filament_id, spool_id, filament_weight_g, filament_cost,
           left_nozzle, left_weight_g, right_nozzle, right_weight_g, tags, snapshot_file)
           VALUES ('x2d', 'MultiMat Fail', 'Failed', ?, ?, '1h 0m',
           'Sunlu PLA - White, Bambu PETG - Red', '2,3', '2,3', 100.0, 2.00,
           'Bambu 0.4mm Hardened', 95.0, 'Bambu 0.4mm HF', 5.0, 'Sam', '')""",
        (dt_mm_start.isoformat(timespec="seconds"), dt_mm_end.isoformat(timespec="seconds")),
    )
    p2 = cur.lastrowid
    conn.execute(
        """INSERT INTO print_spools (print_id, seq, spool_id, filament_id, filament_name, material, color_hex, slot_key, extruder, grams)
           VALUES (?, 0, 2, 2, 'Sunlu PLA - White', 'PLA', '#FFFFFF', 'tray_2', 'left', 95.0),
                  (?, 1, 3, 3, 'Bambu PETG - Red', 'PETG', '#DC2626', 'external_2', 'right', 5.0)""",
        (p2, p2),
    )
    # Pause with NULL progress_pct and NULL layer (STAT-19)
    conn.execute(
        """INSERT INTO print_pauses (print_id, paused_at, resumed_at, paused_s, progress_pct, layer, total_layers, reason, end_reason)
           VALUES (?, ?, ?, 120.0, NULL, NULL, NULL, 'manual', 'resumed')""",
        (p2, (dt_mm_start + datetime.timedelta(minutes=20)).isoformat(timespec="seconds"),
         (dt_mm_start + datetime.timedelta(minutes=22)).isoformat(timespec="seconds")),
    )

    # 3: Cancelled-only filament: 5g TPU Blue (X2D)
    cur = conn.execute(
        """INSERT INTO prints (printer_id, print_name, status, started_at, finished_at, duration,
           filament, filament_id, spool_id, filament_weight_g, filament_cost,
           left_nozzle, left_weight_g, right_nozzle, right_weight_g, tags, snapshot_file)
           VALUES ('x2d', 'TPU Canc', 'Cancelled', ?, ?, '15m',
           'Overture TPU - Blue', '4', '4', 5.0, 0.25,
           'Bambu 0.4mm Hardened', 5.0, '', 0.0, 'Alex', '')""",
        (dt_canc_start.isoformat(timespec="seconds"), dt_canc_end.isoformat(timespec="seconds")),
    )
    p3 = cur.lastrowid
    conn.execute(
        """INSERT INTO print_spools (print_id, seq, spool_id, filament_id, filament_name, material, color_hex, slot_key, extruder, grams)
           VALUES (?, 0, 4, 4, 'Overture TPU - Blue', 'TPU', '#2563EB', 'tray_3', 'left', 5.0)""",
        (p3,),
    )

    # 4: Ender S1+ print (heavy grams, misleading "Space" in name, real material PLA)
    cur = conn.execute(
        """INSERT INTO prints (printer_id, print_name, status, started_at, finished_at, duration,
           filament, filament_id, spool_id, filament_weight_g, filament_cost,
           left_nozzle, left_weight_g, right_nozzle, right_weight_g, tags, snapshot_file)
           VALUES ('ender_s1_plus', 'Ender Big Job', 'Success', ?, ?, '2h 0m',
           'Polymaker Space Gray', '5', '5', 2100.0, 21.00,
           'Ender S1+ 0.4mm', 2100.0, '', 0.0, 'Alex', '')""",
        (dt_end_start.isoformat(timespec="seconds"), dt_end_end.isoformat(timespec="seconds")),
    )
    p4 = cur.lastrowid
    conn.execute(
        """INSERT INTO print_spools (print_id, seq, spool_id, filament_id, filament_name, material, color_hex, slot_key, extruder, grams)
           VALUES (?, 0, 5, 5, 'Polymaker Space Gray', 'PLA', '#64748B', 'ender', 'left', 2100.0)""",
        (p4,),
    )

    # 5: 30-hour cross-midnight X2D print (STAT-16)
    cur = conn.execute(
        """INSERT INTO prints (printer_id, print_name, status, started_at, finished_at, duration,
           filament, filament_id, spool_id, filament_weight_g, filament_cost,
           left_nozzle, left_weight_g, right_nozzle, right_weight_g, tags, snapshot_file)
           VALUES ('x2d', 'Long 30h Print', 'Success', ?, ?, '30h 0m',
           'Sunlu PLA - Black', '1', '1', 300.0, 6.00,
           'Bambu 0.4mm Hardened', 300.0, '', 0.0, 'Sam', '')""",
        (dt_long_start.isoformat(timespec="seconds"), dt_long_end.isoformat(timespec="seconds")),
    )
    p5 = cur.lastrowid
    conn.execute(
        """INSERT INTO print_spools (print_id, seq, spool_id, filament_id, filament_name, material, color_hex, slot_key, extruder, grams)
           VALUES (?, 0, 1, 1, 'Sunlu PLA - Black', 'PLA', '#111111', 'tray_1', 'left', 300.0)""",
        (p5,),
    )

    # 6: Print A cancelled, no snapshot_file
    conn.execute(
        """INSERT INTO prints (printer_id, print_name, status, started_at, finished_at, duration,
           filament, filament_id, spool_id, filament_weight_g, filament_cost,
           left_nozzle, left_weight_g, right_nozzle, right_weight_g, tags, snapshot_file)
           VALUES ('x2d', 'Retry A', 'Cancelled', ?, ?, '10m',
           'Sunlu PLA - Black', '1', '1', 2.0, 0.04,
           'Bambu 0.4mm Hardened', 2.0, '', 0.0, 'Sam', '')""",
        (dt_a_start.isoformat(timespec="seconds"), dt_a_end.isoformat(timespec="seconds")),
    )
    # 7: Print B failed 4m later WITH snapshot_file=snap_b
    conn.execute(
        """INSERT INTO prints (printer_id, print_name, status, started_at, finished_at, duration,
           filament, filament_id, spool_id, filament_weight_g, filament_cost,
           left_nozzle, left_weight_g, right_nozzle, right_weight_g, tags, snapshot_file)
           VALUES ('x2d', 'Retry B', 'Failed', ?, ?, '2m',
           'Sunlu PLA - Black', '1', '1', 1.0, 0.02,
           'Bambu 0.4mm Hardened', 1.0, '', 0.0, 'Sam', ?)""",
        (dt_b_start_snap.isoformat(timespec="seconds"), dt_b_end_snap.isoformat(timespec="seconds"), snap_b),
    )
    # 8: Print C with snapshot_file=snap_c saved 15m after finish
    conn.execute(
        """INSERT INTO prints (printer_id, print_name, status, started_at, finished_at, duration,
           filament, filament_id, spool_id, filament_weight_g, filament_cost,
           left_nozzle, left_weight_g, right_nozzle, right_weight_g, tags, snapshot_file)
           VALUES ('x2d', 'Late Snap C', 'Success', ?, ?, '20m',
           'Sunlu PLA - Black', '1', '1', 10.0, 0.20,
           'Bambu 0.4mm Hardened', 10.0, '', 0.0, 'Sam', ?)""",
        (dt_c_start.isoformat(timespec="seconds"), dt_c_end.isoformat(timespec="seconds"), snap_c),
    )

    conn.commit()
    conn.close()
    return db, www, tls, snap_b, snap_c, now_local


class Phase7StatsContractTests(unittest.TestCase):
    def _run_fetch_prints(self, td: pathlib.Path, db: pathlib.Path, tls: pathlib.Path):
        orig_cfg, orig_state, orig_tl, orig_open = ss.CONFIG_DIR, ss.STATE_DIR, ss._timelapse_dir, urllib.request.urlopen
        orig_env = os.environ.get("PRINTS_DB_PATH")
        def _offline(*_a, **_kw):
            raise urllib.error.URLError("spoolman offline")
        try:
            ss.CONFIG_DIR = td
            ss.STATE_DIR = td / "state"
            ss._timelapse_dir = lambda: tls
            urllib.request.urlopen = _offline
            os.environ["PRINTS_DB_PATH"] = str(db)
            stats = ss.fetch_prints({"TZ": "America/Chicago", "PRINTS_DB_PATH": str(db), "SPOOLMAN_URL": "http://127.0.0.1:1"})
            tl = json.loads((td / "state" / "print_timeline.json").read_text(encoding="utf-8"))
            return stats, tl
        finally:
            ss.CONFIG_DIR, ss.STATE_DIR, ss._timelapse_dir, urllib.request.urlopen = orig_cfg, orig_state, orig_tl, orig_open
            if orig_env is None:
                os.environ.pop("PRINTS_DB_PATH", None)
            else:
                os.environ["PRINTS_DB_PATH"] = orig_env

    def test_contract_python_to_js(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("node not available")
        with tempfile.TemporaryDirectory() as tmp:
            td = pathlib.Path(tmp)
            db, www, tls, snap_b, snap_c, _now = _make_synthetic_stack(td)
            stats, tl = self._run_fetch_prints(td, db, tls)

            # STAT-5: offline Spoolman must still keep real print_spools.color_hex
            by_name = {p["name"]: p for p in tl["prints"]}
            mm = by_name["MultiMat Fail"]
            self.assertIn("#FFFFFF", mm["colors"], "multi-mat colors should use print_spools.color_hex")
            self.assertIn("#DC2626", mm["colors"], "multi-mat colors should include second spool color_hex")
            self.assertEqual(by_name["TPU Canc"]["color"], "#2563EB", "cancelled print must not fall back to red")
            self.assertEqual(by_name["Ender Big Job"]["color"], "#64748B", "ender print must not fall back to green")

            # STAT-16: 30h cross-midnight print must split across calendar days (no single day > 24h)
            max_day_hrs = max((d["hours"] for d in stats["daily_history"]), default=0.0)
            self.assertLessEqual(max_day_hrs, 24.0, f"single day must not exceed 24h, got {max_day_hrs}")

            # STAT-15: cancelled-only filament, tag, and daily rows return None for success_rate
            fil_by_name = {f["filament"]: f for f in stats["filament_stats"]}
            self.assertIsNone(fil_by_name["Overture TPU - Blue"]["success_rate"], "cancelled-only filament must have None success_rate")
            # Day with only cancelled print must have None cum_rate until a success/fail occurs
            conn_canc = sqlite3.connect(str(td / "canc_only.db"))
            ps.ensure_schema(conn_canc)
            conn_canc.execute(
                "INSERT INTO prints (printer_id, print_name, status, started_at, finished_at, duration, filament, filament_weight_g, filament_cost) "
                "VALUES ('x2d', 'Only Canc', 'Cancelled', '2026-12-28T10:00:00-06:00', '2026-12-28T10:15:00-06:00', '15m', 'TPU', 5.0, 0.25)"
            )
            conn_canc.commit()
            conn_canc.close()
            canc_stats, _ = self._run_fetch_prints(td, td / "canc_only.db", tls)
            self.assertIsNone(canc_stats["success_rate"], "cancelled-only DB overall success_rate must be None")
            self.assertIsNone(canc_stats["by_printer"]["x2d"]["success_rate"], "cancelled-only by_printer success_rate must be None")
            self.assertIsNone(canc_stats["daily_history"][0]["cum_rate"], "cancelled-only daily cum_rate must be None")
            self.assertIsNone(canc_stats["tag_stats"][0]["success_rate"], "cancelled-only tag_stats success_rate must be None")

            # C-6: Print A (no snapshot_file) must NOT steal Print B's photo; Print C (>10m late) must keep its recorded photo
            self.assertEqual(by_name["Retry A"]["snapshot_url"], "", "Retry A with empty snapshot_file must not steal Retry B photo")
            self.assertEqual(by_name["Retry B"]["snapshot_url"], f"/local/snapshots/{snap_b}", "Retry B must show its recorded snapshot_file")
            self.assertEqual(by_name["Late Snap C"]["snapshot_url"], f"/local/snapshots/{snap_c}", "Late Snap C must show its recorded snapshot_file even if >300s late")

            # Save real Python outputs for Node contract script
            stats_path = td / "stats.json"
            tl_path = td / "timeline.json"
            stats_path.write_text(json.dumps(stats), encoding="utf-8")
            tl_path.write_text(json.dumps(tl), encoding="utf-8")

            js_script = ROOT / "tests" / "js" / "phase7-stats.test.mjs"
            proc = subprocess.run(
                [node, str(js_script), str(stats_path), str(tl_path)],
                cwd=str(ROOT),
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(proc.returncode, 0, f"JS contract failed:\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}")

    def test_spoolman_storage_location_not_loaded(self):
        """STAT-20: free-text storage location (e.g. 'Dry Box') stays in storage."""
        fake_spools = [
            {"id": 1, "remaining_weight": 500, "initial_weight": 1000, "location": "Dry Box", "extra": {}, "filament": {"id": 1, "name": "PLA", "material": "PLA", "color_hex": "00AE42"}},
            {"id": 2, "remaining_weight": 500, "initial_weight": 1000, "location": "X2D_00M00A000000000 - AMS 1 Tray 2", "extra": {}, "filament": {"id": 2, "name": "PETG", "material": "PETG", "color_hex": "38BDF8"}},
            {"id": 3, "remaining_weight": 500, "initial_weight": 1000, "location": "Ender S1+ - Spool Holder", "extra": {}, "filament": {"id": 3, "name": "PLA", "material": "PLA", "color_hex": "FFFFFF"}},
            {"id": 4, "remaining_weight": 500, "initial_weight": 1000, "location": "Dry Box", "extra": {"active_tray": '"sensor.x2d_ams_1_tray_1"'}, "filament": {"id": 4, "name": "TPU", "material": "TPU", "color_hex": "A855F7"}},
        ]
        orig_open = urllib.request.urlopen
        class _Resp:
            def __enter__(self): return self
            def __exit__(self, *_a): return False
            def read(self): return json.dumps(fake_spools).encode("utf-8")
        try:
            urllib.request.urlopen = lambda *_a, **_kw: _Resp()
            res = ss.fetch_spoolman({"SPOOLMAN_URL": "http://127.0.0.1:7912"})
        finally:
            urllib.request.urlopen = orig_open
        by_id = {s["id"]: s for s in res["spools"]}
        self.assertFalse(by_id[1]["assigned"], "Dry Box without active_tray must stay in storage")
        self.assertEqual(by_id[1]["location"], "Dry Box")
        self.assertTrue(by_id[2]["assigned"], "AMS 1 Tray 2 must be loaded")
        self.assertTrue(by_id[3]["assigned"], "Ender holder must be loaded")
        self.assertTrue(by_id[4]["assigned"], "active_tray must override storage location")

    def test_stale_cache_on_error(self):
        """STAT-9: error preserves last-good payload with stale=True instead of publishing zeros."""
        with tempfile.TemporaryDirectory() as tmp:
            td = pathlib.Path(tmp)
            db, _www, tls, _sb, _sc, _now = _make_synthetic_stack(td)
            orig_cfg, orig_tl, orig_open = ss.CONFIG_DIR, ss._timelapse_dir, urllib.request.urlopen
            orig_env = os.environ.get("PRINTS_DB_PATH")
            def _offline(*_a, **_kw):
                raise urllib.error.URLError("spoolman down")
            try:
                ss.CONFIG_DIR = td
                ss._timelapse_dir = lambda: tls
                os.environ["PRINTS_DB_PATH"] = str(db)
                urllib.request.urlopen = _offline

                # First run succeeds and populates cache
                good = ss.run_mode("prints", {"TZ": "America/Chicago", "PRINTS_DB_PATH": str(db), "SPOOLMAN_URL": "http://127.0.0.1:1"})
                self.assertFalse(good.get("stale"), "good run must have stale=False")
                good_count = good["total_prints"]
                self.assertGreater(good_count, 0)

                # Corrupt DB on second run -> must return cached count with stale=True
                bad_db = td / "corrupt.db"
                bad_db.write_bytes(b"not a sqlite db")
                os.environ["PRINTS_DB_PATH"] = str(bad_db)
                stale = ss.run_mode("prints", {"TZ": "America/Chicago", "PRINTS_DB_PATH": str(bad_db), "SPOOLMAN_URL": "http://127.0.0.1:1"})
                self.assertTrue(stale.get("stale"), "error run must set stale=True")
                self.assertEqual(stale.get("total_prints"), good_count, "stale run must preserve last-good total_prints")
                self.assertTrue(bool(stale.get("error")), "stale run must expose error message")
                self.assertTrue(stale.get("stale_since"), "stale run must include stale_since")
            finally:
                ss.CONFIG_DIR, ss._timelapse_dir, urllib.request.urlopen = orig_cfg, orig_tl, orig_open
                if orig_env is None:
                    os.environ.pop("PRINTS_DB_PATH", None)
                else:
                    os.environ["PRINTS_DB_PATH"] = orig_env


if __name__ == "__main__":
    unittest.main()
