"""Unit tests for v11 hardware inventory (build plates + nozzles) and print hardware edits."""
from __future__ import annotations

import contextlib
import pathlib
import sqlite3
import sys
import tempfile
import unittest

REPO = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / "ha-config"))
sys.path.insert(0, str(REPO / "vault"))

import prints_schema  # noqa: E402
import hardware_store  # noqa: E402
import server as vault_server  # noqa: E402


class TestHardwareInventory(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.db_path = pathlib.Path(self._tmp.name) / "prints.db"
        with contextlib.closing(sqlite3.connect(str(self.db_path))) as conn:
            # Build up to v10, insert legacy prints, then migrate to v11 to test backfill
            for ver, fn in prints_schema.MIGRATIONS:
                if ver <= 10:
                    fn(conn)
                    conn.execute(f"PRAGMA user_version = {ver}")
            conn.execute(
                """
                INSERT INTO prints (
                    printer_id, print_name, status, started_at, finished_at, duration,
                    filament_weight_g, bed_type, left_nozzle, right_nozzle, left_weight_g
                ) VALUES
                    ('x2d', 'Gridfinity Bin', 'Success', '2026-12-01T10:00:00', '2026-12-01T11:30:00', '1h 30m',
                     50.0, 'Textured Plate', 'Bambu 0.4mm Hardened (Stock #1)', '', 50.0),
                    ('ender_s1_plus', 'Ender Bracket', 'Success', '2026-12-02T10:00:00', '2026-12-02T11:00:00', '1h 0m',
                     30.0, 'PEI', 'Ender S1+ 0.4mm', '', 30.0)
                """
            )
            conn.commit()
            before_v, after_v = prints_schema.ensure_schema(conn)
            self.assertEqual(before_v, 10)
            self.assertEqual(after_v, prints_schema.LATEST_VERSION)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_seed_and_backfill(self) -> None:
        code, data = hardware_store.list_hardware(self.db_path)
        self.assertEqual(code, 200)
        names = {it["name"] for it in data["items"]}
        self.assertIn("Bambu Textured PEI Plate", names)
        self.assertIn("BIQU CryoGrip Pro Glacier", names)
        self.assertIn("Bambu 0.4mm Hardened (Stock #1)", names)
        self.assertIn("Ender S1+ PEI Sheet", names)
        self.assertEqual(data["installed"]["x2d:plate"]["name"], "Bambu Textured PEI Plate")
        self.assertEqual(data["installed"]["x2d:left"]["name"], "Bambu 0.4mm Hardened (Stock #1)")

        # Verify legacy prints were backfilled with plate_id and left_nozzle_id
        with contextlib.closing(sqlite3.connect(str(self.db_path))) as conn:
            conn.row_factory = sqlite3.Row
            rows = conn.execute("SELECT id, printer_id, plate_id, left_nozzle_id FROM prints ORDER BY id ASC").fetchall()
        self.assertIsNotNone(rows[0]["plate_id"])
        self.assertIsNotNone(rows[0]["left_nozzle_id"])
        self.assertIsNotNone(rows[1]["plate_id"])
        self.assertIsNotNone(rows[1]["left_nozzle_id"])

        # Usage stats should reflect backfilled prints
        pei = next(it for it in data["items"] if it["name"] == "Bambu Textured PEI Plate")
        self.assertEqual(pei["stats"]["prints"], 1)
        self.assertEqual(pei["stats"]["success_rate"], 100.0)
        self.assertEqual(pei["stats"]["last_print_id"], 1)
        self.assertEqual(pei["stats"]["last_print_name"], "Gridfinity Bin")

    def test_install_slot_and_crud(self) -> None:
        _, data = hardware_store.list_hardware(self.db_path)
        glacier = next(it for it in data["items"] if it["name"] == "BIQU CryoGrip Pro Glacier")
        code, res = hardware_store.install_hardware_slot(self.db_path, "x2d:plate", glacier["id"])
        self.assertEqual(code, 200)
        self.assertEqual(res["item"]["installed_slot"], "x2d:plate")

        # Previous plate should no longer be installed
        _, after = hardware_store.list_hardware(self.db_path)
        self.assertEqual(after["installed"]["x2d:plate"]["name"], "BIQU CryoGrip Pro Glacier")
        old_pei = next(it for it in after["items"] if it["name"] == "Bambu Textured PEI Plate")
        self.assertEqual(old_pei["installed_slot"], "")

        # Create a new plate and delete it (unused -> hard delete)
        c2, created = hardware_store.create_hardware_item(
            self.db_path,
            {"kind": "plate", "printer_id": "x2d", "name": "Bambu Smooth PEI", "visual_style": "bambu_smooth_pei"},
        )
        self.assertEqual(c2, 201)
        c3, del_res = hardware_store.delete_hardware_item(self.db_path, created["item"]["id"])
        self.assertEqual(c3, 200)
        self.assertTrue(del_res.get("deleted"))

        # Deleting a plate used by a print should retire it instead of hard deleting
        c4, ret_res = hardware_store.delete_hardware_item(self.db_path, old_pei["id"])
        self.assertEqual(c4, 200)
        self.assertTrue(ret_res.get("retired"))
        self.assertEqual(ret_res["item"]["status"], "retired")

    def test_update_print_record_hardware_and_also_install(self) -> None:
        orig_db = vault_server.PRINTS_DB_PATH
        orig_state = vault_server.STATE_DIR
        try:
            vault_server.PRINTS_DB_PATH = self.db_path
            vault_server.STATE_DIR = pathlib.Path(self._tmp.name)
            _, data = hardware_store.list_hardware(self.db_path)
            glacier = next(it for it in data["items"] if it["name"] == "BIQU CryoGrip Pro Glacier")
            noz_06 = next(it for it in data["items"] if it["name"] == "Sahvaim 0.6mm Hardened")

            code, res = vault_server.update_print_record(
                1,
                {
                    "plate_id": glacier["id"],
                    "left_nozzle_id": noz_06["id"],
                    "also_install": True,
                },
            )
            self.assertEqual(code, 200)
            upd = res["updated"]
            self.assertEqual(upd["bed"], "BIQU CryoGrip Pro Glacier")
            self.assertEqual(upd["plate_style"], "biqu_glacier")
            self.assertEqual(upd["left_nozzle"], "Sahvaim 0.6mm Hardened")

            _, after = hardware_store.list_hardware(self.db_path)
            self.assertEqual(after["installed"]["x2d:plate"]["id"], glacier["id"])
            self.assertEqual(after["installed"]["x2d:left"]["id"], noz_06["id"])
        finally:
            vault_server.PRINTS_DB_PATH = orig_db
            vault_server.STATE_DIR = orig_state

    def test_hardware_details_and_service_reset(self) -> None:
        _, data = hardware_store.list_hardware(self.db_path)
        pei = next(it for it in data["items"] if it["name"] == "Bambu Textured PEI Plate")
        noz = next(it for it in data["items"] if it["name"] == "Bambu 0.4mm Hardened (Stock #1)")

        code, det = hardware_store.get_hardware_details(self.db_path, pei["id"])
        self.assertEqual(code, 200)
        self.assertEqual(det["item"]["stats"]["prints"], 1)
        self.assertEqual(det["item"]["stats"]["prints_since_service"], 1)
        self.assertIsNone(det["wear"])
        self.assertEqual(len(det["recent_prints"]), 1)
        self.assertEqual(det["recent_prints"][0]["name"], "Gridfinity Bin")

        # Mark washed -> resets prints_since_service for past prints
        sc, sres = hardware_store.mark_hardware_serviced(self.db_path, pei["id"], "Washed with Dawn")
        self.assertEqual(sc, 200)
        self.assertTrue(bool(sres["item"]["last_serviced_at"]))
        _, det_after = hardware_store.get_hardware_details(self.db_path, pei["id"])
        self.assertEqual(det_after["item"]["stats"]["prints_since_service"], 0)

        # Nozzle details should include wear summary
        nc, ndet = hardware_store.get_hardware_details(self.db_path, noz["id"])
        self.assertEqual(nc, 200)
        self.assertIsNotNone(ndet["wear"])
        self.assertEqual(ndet["wear"]["tier"], "Hardened Steel")
        self.assertEqual(ndet["wear"]["total_g"], 50.0)


if __name__ == "__main__":
    unittest.main()
