#!/usr/bin/env python3
"""Unit tests for schema v10, HA raw event archiving, and AMS auto-refill detection."""
import contextlib
import datetime
import json
import pathlib
import sqlite3
import sys
import tempfile
import unittest

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "ha-config"))
sys.path.insert(0, str(REPO_ROOT / "vault"))

import ha_event_archive as hea  # noqa: E402
import log_print as ltn  # noqa: E402
import prints_schema as ps  # noqa: E402
import server as vault_server  # noqa: E402


def _iso(ts: float) -> str:
    return datetime.datetime.fromtimestamp(ts, tz=datetime.timezone.utc).isoformat()


class TestAmsRefillAndHaEvents(unittest.TestCase):
    def _build_print148_history(self, base_ts: float):
        """Reproduce the exact Print #148 HA history sequence (Tray 2 -> PTFE tail -> Tray 1)."""
        p = "x2d_test"
        return [
            [
                {"entity_id": f"sensor.{p}_print_status", "state": "running", "last_updated": _iso(base_ts + 10), "attributes": {}},
                {"entity_id": f"sensor.{p}_print_status", "state": "finish", "last_updated": _iso(base_ts + 12000), "attributes": {}},
            ],
            [
                {"entity_id": f"sensor.{p}_current_stage", "state": "printing", "last_updated": _iso(base_ts + 420), "attributes": {"planned_stages": ["a", "b"]}},
                {"entity_id": f"sensor.{p}_current_stage", "state": "idle", "last_updated": _iso(base_ts + 12000), "attributes": {}},
            ],
            [
                {"entity_id": f"sensor.{p}_task_name", "state": "From MakerLab", "last_updated": _iso(base_ts + 5), "attributes": {"ams_mapping": [{"ams": 0, "tray": 1}]}},
                {"entity_id": f"sensor.{p}_task_name", "state": "From MakerLab", "last_updated": _iso(base_ts + 1250), "attributes": {"ams_mapping": [{"ams": 0, "tray": 0}]}},
            ],
            [
                {"entity_id": f"sensor.{p}_active_tray", "state": "Generic PLA", "last_updated": _iso(base_ts + 100), "attributes": {"ams_index": 0, "tray_index": 1, "color": "#161616FF"}},
                {"entity_id": f"sensor.{p}_active_tray", "state": "Empty", "last_updated": _iso(base_ts + 850), "attributes": {"ams_index": 254, "tray_index": 0, "color": "#00000000"}},
                {"entity_id": f"sensor.{p}_active_tray", "state": "none", "last_updated": _iso(base_ts + 1220), "attributes": {}},
                {"entity_id": f"sensor.{p}_active_tray", "state": "Generic PLA", "last_updated": _iso(base_ts + 1252), "attributes": {"ams_index": 0, "tray_index": 0, "color": "#161616FF"}},
                {"entity_id": f"sensor.{p}_active_tray", "state": "none", "last_updated": _iso(base_ts + 11990), "attributes": {}},
            ],
            [
                {"entity_id": f"sensor.{p}_ams_1_tray_2", "state": "Generic PLA", "last_updated": _iso(base_ts + 100), "attributes": {"active": True, "empty": False, "state": 27}},
                {"entity_id": f"sensor.{p}_ams_1_tray_2", "state": "Empty", "last_updated": _iso(base_ts + 850), "attributes": {"active": False, "empty": True, "state": 26}},
            ],
            [
                {"entity_id": f"binary_sensor.{p}_hms_errors", "state": "on", "last_updated": _iso(base_ts + 1225), "attributes": {
                    "1-Code": "HMS_0700_2100_0003_0001",
                    "1-Error": "AMS A Slot 2 filament has run out. Please wait while old filament is purged.",
                    "Count": 1,
                }},
                {"entity_id": f"binary_sensor.{p}_hms_errors", "state": "off", "last_updated": _iso(base_ts + 1250), "attributes": {"Count": 0}},
                {"entity_id": f"binary_sensor.{p}_hms_errors", "state": "on", "last_updated": _iso(base_ts + 1251), "attributes": {
                    "1-Code": "HMS_0700_2100_0003_0002",
                    "1-Error": "AMS A Slot 2 filament has run out and automatically switched to the slot with the same filament.",
                    "Count": 1,
                }},
                {"entity_id": f"binary_sensor.{p}_hms_errors", "state": "off", "last_updated": _iso(base_ts + 11995), "attributes": {"Count": 0}},
            ],
            [
                {"entity_id": f"sensor.{p}_print_progress", "state": "5", "last_updated": _iso(base_ts + 780), "attributes": {}},
                {"entity_id": f"sensor.{p}_print_progress", "state": "8", "last_updated": _iso(base_ts + 1200), "attributes": {}},
                {"entity_id": f"sensor.{p}_print_progress", "state": "100", "last_updated": _iso(base_ts + 11980), "attributes": {}},
            ],
            [
                {"entity_id": f"sensor.{p}_current_layer", "state": "2", "last_updated": _iso(base_ts + 860), "attributes": {}},
                {"entity_id": f"sensor.{p}_current_layer", "state": "3", "last_updated": _iso(base_ts + 1210), "attributes": {}},
                {"entity_id": f"sensor.{p}_current_layer", "state": "400", "last_updated": _iso(base_ts + 11980), "attributes": {}},
            ],
            [
                {"entity_id": f"sensor.{p}_left_nozzle_temperature", "state": "428.0", "last_updated": _iso(base_ts + 500), "attributes": {}},
                {"entity_id": f"sensor.{p}_left_nozzle_temperature", "state": "428.5", "last_updated": _iso(base_ts + 5000), "attributes": {}},
            ],
        ]

    def test_schema_v10_migration_and_vault_details(self):
        with tempfile.TemporaryDirectory() as td:
            db = pathlib.Path(td) / "prints.db"
            with contextlib.closing(sqlite3.connect(str(db))) as conn:
                # Apply up to v9 first, then verify v9 -> v10 upgrade
                for ver, fn in ps.MIGRATIONS:
                    if ver <= 9:
                        fn(conn)
                        conn.execute(f"PRAGMA user_version = {ver}")
                conn.execute(
                    "INSERT INTO prints (print_name, status, started_at, finished_at) VALUES ('Test', 'Success', '2026-12-29T09:00:00Z', '2026-12-29T10:00:00Z')"
                )
                conn.commit()
            before, after = ps.migrate(db, verbose=False)
            self.assertEqual(before, 9)
            self.assertEqual(after, ps.LATEST_VERSION)
            self.assertGreaterEqual(after, 10)

            with contextlib.closing(sqlite3.connect(str(db))) as conn:
                cols = {r[1] for r in conn.execute("PRAGMA table_info(prints)").fetchall()}
                self.assertIn("ha_event_log", cols)
                tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
                self.assertIn("print_events", tables)
                conn.execute("UPDATE prints SET ha_event_log = ? WHERE id = 1", (json.dumps({"v": 1, "events": []}),))
                ltn._write_print_events_rows(conn, 1, [{
                    "event_type": "ams_auto_refill",
                    "event_at": "2026-12-29T09:42:30-06:00",
                    "progress_pct": 8.0,
                    "layer": 3,
                    "from_slot": "tray_2",
                    "to_slot": "tray_1",
                    "from_spool_id": 12,
                    "to_spool_id": 33,
                    "hms_code": "0700_2100_0003_0002",
                    "summary": "AMS auto-refill: Tray 2 (#12) -> Tray 1 (#33)",
                }])
                conn.commit()

            orig_db = vault_server.PRINTS_DB_PATH
            try:
                vault_server.PRINTS_DB_PATH = db
                det = vault_server.get_print_details(1)
            finally:
                vault_server.PRINTS_DB_PATH = orig_db
            self.assertIsNotNone(det)
            self.assertEqual(json.loads(det["ha_event_log"])["v"], 1)
            self.assertEqual(len(det["events"]), 1)
            self.assertEqual(det["events"][0]["type"], "ams_auto_refill")
            self.assertEqual(det["events"][0]["from_spool_id"], 12)
            self.assertEqual(det["events"][0]["to_spool_id"], 33)

    def test_print148_auto_refill_detection_and_split(self):
        base_ts = 1798557700.0
        hist = self._build_print148_history(base_ts)
        archive = hea.build_ha_event_archive(hist, "x2d_test", base_ts, base_ts + 12000)

        self.assertEqual(archive["v"], 1)
        self.assertGreaterEqual(len(archive["events"]), 10)
        self.assertIn("left_nozzle_temperature", archive["series"])
        # planned_stages boilerplate must be stripped
        stage_evs = [e for e in archive["events"] if e["e"] == "current_stage"]
        self.assertTrue(all("planned_stages" not in (e.get("a") or {}) for e in stage_evs))

        slot_map = {"tray_2": 12, "tray_1": 33}
        events, refills = hea.detect_print_events_and_refills(
            archive, base_ts, base_ts + 12000, slot_spool_lookup=lambda sk: slot_map.get(sk)
        )
        self.assertEqual(len(refills), 1)
        sw = refills[0]
        self.assertEqual(sw["from_slot"], "tray_2")
        self.assertEqual(sw["to_slot"], "tray_1")
        self.assertEqual(sw["from_spool_id"], 12)
        self.assertEqual(sw["to_spool_id"], 33)
        self.assertEqual(sw["progress_pct"], 8.0)
        self.assertEqual(sw["layer"], 3)

        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["event_type"], "ams_auto_refill")
        self.assertEqual(events[0]["hms_code"], "0700_2100_0003_0002")

        initial_rows = [{
            "seq": 0, "spool_id": 12, "filament_id": 11,
            "filament_name": "Sunlu PLA - Matte Black", "material": "PLA",
            "color_hex": "#000000", "slot_key": "tray_2", "extruder": "left", "grams": 130.33,
        }]

        def build_slot(sk, grams, seq):
            return {
                "seq": seq, "spool_id": 33, "filament_id": 31,
                "filament_name": "Insignia PLA - Matte Black", "material": "PLA",
                "color_hex": "#000000", "slot_key": sk, "extruder": "left", "grams": grams,
            }

        split_rows = hea.apply_refills_to_spool_rows(initial_rows, refills, archive, build_slot, final_progress_pct=100.0)
        self.assertEqual(len(split_rows), 2)
        self.assertEqual(split_rows[0]["spool_id"], 12)
        self.assertAlmostEqual(split_rows[0]["grams"], 10.43, places=2)
        self.assertEqual(split_rows[1]["spool_id"], 33)
        self.assertAlmostEqual(split_rows[1]["grams"], 119.90, places=2)
        self.assertAlmostEqual(split_rows[0]["grams"] + split_rows[1]["grams"], 130.33, places=2)

    def test_normal_multicolor_print_does_not_trigger_refill(self):
        base_ts = 1798557700.0
        p = "x2d_test"
        hist = [
            [{"entity_id": f"sensor.{p}_print_status", "state": "running", "last_updated": _iso(base_ts + 10), "attributes": {}}],
            [{"entity_id": f"sensor.{p}_task_name", "state": "Multi", "last_updated": _iso(base_ts + 10), "attributes": {"ams_mapping": [{"ams": 0, "tray": 0}, {"ams": 0, "tray": 1}]}}],
            [
                {"entity_id": f"sensor.{p}_active_tray", "state": "PLA", "last_updated": _iso(base_ts + 100), "attributes": {"ams_index": 0, "tray_index": 0}},
                {"entity_id": f"sensor.{p}_active_tray", "state": "PLA", "last_updated": _iso(base_ts + 300), "attributes": {"ams_index": 0, "tray_index": 1}},
                {"entity_id": f"sensor.{p}_active_tray", "state": "PLA", "last_updated": _iso(base_ts + 500), "attributes": {"ams_index": 0, "tray_index": 0}},
            ],
        ]
        archive = hea.build_ha_event_archive(hist, p, base_ts, base_ts + 1000)
        events, refills = hea.detect_print_events_and_refills(archive, base_ts, base_ts + 1000)
        self.assertEqual(refills, [])
        self.assertEqual(events, [])

    def test_chained_double_refill_and_non_refill_hms(self):
        base_ts = 1798557700.0
        p = "x2d_test"
        hist = [
            [{"entity_id": f"sensor.{p}_print_status", "state": "running", "last_updated": _iso(base_ts + 10), "attributes": {}}],
            [
                {"entity_id": f"sensor.{p}_task_name", "state": "Giant", "last_updated": _iso(base_ts + 15), "attributes": {"ams_mapping": [{"ams": 0, "tray": 1}]}},
                {"entity_id": f"sensor.{p}_task_name", "state": "Giant", "last_updated": _iso(base_ts + 1000), "attributes": {"ams_mapping": [{"ams": 0, "tray": 0}]}},
                {"entity_id": f"sensor.{p}_task_name", "state": "Giant", "last_updated": _iso(base_ts + 3000), "attributes": {"ams_mapping": [{"ams": 0, "tray": 2}]}},
            ],
            [{"entity_id": f"sensor.{p}_ams_1_tray_2", "state": "Empty", "last_updated": _iso(base_ts + 950), "attributes": {"empty": True}}],
            [{"entity_id": f"sensor.{p}_ams_1_tray_1", "state": "Empty", "last_updated": _iso(base_ts + 2950), "attributes": {"empty": True}}],
            [
                {"entity_id": f"binary_sensor.{p}_hms_errors", "state": "on", "last_updated": _iso(base_ts + 2000), "attributes": {
                    "1-Code": "HMS_0300_8003_0001_0001", "1-Error": "Spaghetti detected",
                }},
            ],
            [
                {"entity_id": f"sensor.{p}_print_progress", "state": "20", "last_updated": _iso(base_ts + 990), "attributes": {}},
                {"entity_id": f"sensor.{p}_print_progress", "state": "60", "last_updated": _iso(base_ts + 2990), "attributes": {}},
                {"entity_id": f"sensor.{p}_print_progress", "state": "100", "last_updated": _iso(base_ts + 5000), "attributes": {}},
            ],
        ]
        archive = hea.build_ha_event_archive(hist, p, base_ts, base_ts + 5000)
        events, refills = hea.detect_print_events_and_refills(archive, base_ts, base_ts + 5000)
        self.assertEqual(len(refills), 2)
        self.assertEqual([e["event_type"] for e in events], ["ams_auto_refill", "hms_error", "ams_auto_refill"])

        rows = [{"seq": 0, "spool_id": 12, "slot_key": "tray_2", "extruder": "left", "grams": 200.0}]
        split = hea.apply_refills_to_spool_rows(
            rows, refills, archive,
            lambda sk, g, seq: {"seq": seq, "spool_id": 100 + seq, "slot_key": sk, "extruder": "left", "grams": g},
        )
        self.assertEqual(len(split), 3)
        self.assertAlmostEqual(split[0]["grams"], 40.0, places=2)   # 0% -> 20%
        self.assertAlmostEqual(split[1]["grams"], 80.0, places=2)   # 20% -> 60%
        self.assertAlmostEqual(split[2]["grams"], 80.0, places=2)   # 60% -> 100%


if __name__ == "__main__":
    unittest.main()
