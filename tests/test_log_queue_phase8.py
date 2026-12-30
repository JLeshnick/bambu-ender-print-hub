"""Phase 8 behavioral tests for queue_store move/restore & id validation."""
import contextlib
import pathlib
import sys
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
if str(ROOT / "vault") not in sys.path:
    sys.path.insert(0, str(ROOT / "vault"))

import queue_store as qs  # noqa: E402


class TestQueueStorePhase8(unittest.TestCase):
    def _mutate(self, tdp, action, payload):
        return qs.mutate_queue_data(
            tdp,
            lambda _d: contextlib.nullcontext(),
            lambda p, s: p.write_text(s, encoding="utf-8"),
            action,
            payload,
        )

    def test_move_before_and_after_id_respects_filtered_neighbors(self):
        """FEL-13: moving X2 up while X2D filter hides E1/E2 places it before X1 in one click."""
        with tempfile.TemporaryDirectory() as td:
            tdp = pathlib.Path(td)
            for req_id, printer, name in [
                ("x1", "x2d", "X1"),
                ("e1", "ender_s1_plus", "E1"),
                ("e2", "ender_s1_plus", "E2"),
                ("x2", "x2d", "X2"),
            ]:
                code, _ = self._mutate(tdp, "add", {"id": req_id, "printer_id": printer, "name": name})
                self.assertEqual(code, 200)

            code, res = self._mutate(tdp, "move", {"id": "x2", "before_id": "x1", "dir": -1, "printer_id": "x2d"})
            self.assertEqual(code, 200)
            ids = [it["id"] for it in res["queue"]["items"]]
            self.assertEqual(ids, ["x2", "x1", "e1", "e2"])

            code, res = self._mutate(tdp, "move", {"id": "x2", "after_id": "x1", "dir": 1, "printer_id": "x2d"})
            self.assertEqual(code, 200)
            ids = [it["id"] for it in res["queue"]["items"]]
            self.assertEqual(ids, ["x1", "x2", "e1", "e2"])

    def test_restore_with_index_preserves_original_position(self):
        """FEL-13: Undo delete puts the item back at its original index instead of the bottom."""
        with tempfile.TemporaryDirectory() as td:
            tdp = pathlib.Path(td)
            for req_id, name in [("a", "A"), ("b", "B"), ("c", "C"), ("d", "D")]:
                self._mutate(tdp, "add", {"id": req_id, "name": name})

            self._mutate(tdp, "delete", {"id": "a"})
            code, res = self._mutate(tdp, "restore", {"id": "a", "name": "A", "index": 0})
            self.assertEqual(code, 200)
            ids = [it["id"] for it in res["queue"]["items"]]
            self.assertEqual(ids, ["a", "b", "c", "d"])

            self._mutate(tdp, "delete", {"id": "c"})
            code, res = self._mutate(tdp, "restore", {"id": "c", "name": "C", "index": 2})
            self.assertEqual(code, 200)
            ids = [it["id"] for it in res["queue"]["items"]]
            self.assertEqual(ids, ["a", "b", "c", "d"])

    def test_unsafe_queue_id_is_replaced(self):
        """FEL-30: queue_store accepts only [A-Za-z0-9-]{1,32} for item ids."""
        with tempfile.TemporaryDirectory() as td:
            tdp = pathlib.Path(td)
            code, res = self._mutate(tdp, "add", {"id": 'x" onclick="alert(1)', "name": "Safe"})
            self.assertEqual(code, 200)
            self.assertRegex(res["item"]["id"], r"^[A-Za-z0-9-]{1,32}$")


@unittest.skipIf(sys.version_info < (3, 10), "vault/server.py uses Python 3.10+ union syntax")
class TestVaultLive3mfPhase8(unittest.TestCase):
    def test_live_case_insensitive_and_no_stale_fallback(self):
        """VAULT-4 & VAULT-20: accept 'LIVE'/'live' and never return previous print's cached file."""
        import server as vs
        with tempfile.TemporaryDirectory() as td:
            tdp = pathlib.Path(td)
            cdir = tdp / "media" / "ha-bambulab" / "00M00A000000000" / "prints" / "cache"
            cdir.mkdir(parents=True)
            prev = cdir / "Old_Benchy.gcode.3mf"
            prev.write_bytes(b"PK\x03\x04old")
            orig_www = vs.WWW_DIR
            try:
                vs.WWW_DIR = tdp
                # Unmatched named job must return None instead of Old_Benchy.gcode.3mf
                self.assertIsNone(vs._find_live_cache_3mf(task="New_Duck", gcode="New_Duck.gcode.3mf"))
                res_miss = vs._resolve_viewer_sources("LIVE", task_hint="New_Duck")
                self.assertFalse(res_miss["has_gcode"])
                # Matched named job works with both "LIVE" and "live"
                res_upper = vs._resolve_viewer_sources("LIVE", task_hint="Old_Benchy")
                res_lower = vs._resolve_viewer_sources("live", task_hint="Old_Benchy")
                self.assertEqual(res_upper["archive_name"], "Old_Benchy.gcode.3mf")
                self.assertEqual(res_lower["archive_name"], "Old_Benchy.gcode.3mf")
            finally:
                vs.WWW_DIR = orig_www


if __name__ == "__main__":
    unittest.main()
