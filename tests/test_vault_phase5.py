"""HTTP behavioral tests for Phase 5 (Vault and Spoolman data correctness).

Spins up vault/server.py on an ephemeral localhost port against stub Spoolman,
Home Assistant, and Moonraker HTTP servers plus an isolated temp prints.db.
"""
import contextlib
import http.server
import importlib.util
import json
import os
import pathlib
import sqlite3
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from unittest import mock

ROOT = pathlib.Path(__file__).resolve().parent.parent


def _load_vault_server(mod_name="vault_server_p5"):
    spec = importlib.util.spec_from_file_location(mod_name, ROOT / "vault" / "server.py")
    mod = importlib.util.module_from_spec(spec)
    sys.modules[mod_name] = mod
    spec.loader.exec_module(mod)
    return mod


def _load_prints_schema():
    ha_dir = str(ROOT / "ha-config")
    if ha_dir not in sys.path:
        sys.path.insert(0, ha_dir)
    import prints_schema  # noqa: E402
    return prints_schema


def _init_temp_db(db_path: pathlib.Path):
    ps = _load_prints_schema()
    with contextlib.closing(sqlite3.connect(str(db_path))) as conn:
        ps.ensure_schema(conn)
        conn.commit()


class StubState:
    def __init__(self):
        self.lock = threading.Lock()
        self.spools: dict[int, dict] = {}
        self.use_calls: list[tuple[int, float]] = []
        self.spoolman_get_hook = None
        self.spoolman_put_hook = None
        self.spoolman_patch_hook = None
        self.ha_auth_code = 200
        self.ha_auth_error = None
        self.ha_states: dict[str, str] = {
            "sensor.x2d_00m00a000000000_print_status": "idle",
        }
        self.ha_state_code = 200
        self.ha_state_hook = None
        self.ender_spool_id: int | None = None
        self.ender_get_code = 200
        self.ender_post_code = 200
        self.ender_post_calls: list[int | None] = []
        self.ender_post_hook = None
        self.spoolmansync_calls: list[tuple[str, str, dict]] = []
        self.spoolmansync_code = 200
        self.spoolmansync_post_hook = None
        self.trays: dict[str, int | None] = {
            'tray_1': None, 'tray_2': None, 'tray_3': None, 'tray_4': None, 'external_2': None,
        }

    def add_spool(self, sid: int, name="Matte Black", vendor="Hatchbox", material="PLA",
                  color_hex="111111", price=20.0, initial_weight=1000.0,
                  used_weight=100.0, location="", active_tray="", fil_id=None,
                  archived=False, extra=None):
        ext = dict(extra or {})
        if active_tray:
            ext["active_tray"] = json.dumps(active_tray)
        with self.lock:
            self.spools[sid] = {
                "id": sid,
                "filament": {
                    "id": fil_id if fil_id is not None else sid,
                    "name": name,
                    "material": material,
                    "color_hex": color_hex,
                    "price": price,
                    "weight": initial_weight,
                    "vendor": {"name": vendor} if vendor else None,
                    "extra": {},
                },
                "price": price,
                "initial_weight": initial_weight,
                "used_weight": used_weight,
                "remaining_weight": round(initial_weight - used_weight, 2),
                "location": location,
                "archived": archived,
                "extra": ext,
            }


def _make_stub_handler(state: StubState, kind: str):
    class _H(http.server.BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            pass

        def _send(self, code: int, obj):
            raw = json.dumps(obj).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def _read_json(self):
            n = int(self.headers.get("Content-Length") or "0")
            if n <= 0:
                return {}
            return json.loads(self.rfile.read(n).decode("utf-8"))

        def do_GET(self):
            path = self.path.split("?", 1)[0]
            if kind == "ha":
                if path == "/api/":
                    if state.ha_auth_error == "drop":
                        self.connection.close()
                        return
                    if state.ha_auth_code != 200:
                        self._send(state.ha_auth_code, {"message": "ha auth err"})
                        return
                    self._send(200, {"message": "API running."})
                    return
                if path.startswith("/api/states/"):
                    eid = path[len("/api/states/"):]
                    if state.ha_state_hook:
                        res = state.ha_state_hook(eid)
                        if res is not None:
                            self._send(res[0], res[1])
                            return
                    if state.ha_state_code != 200:
                        self._send(state.ha_state_code, {"message": "ha err"})
                        return
                    st = state.ha_states.get(eid)
                    if st is None:
                        self._send(404, {"message": "Entity not found"})
                    else:
                        self._send(200, {"entity_id": eid, "state": st})
                    return
                self._send(404, {"error": "unknown"})
                return

            if kind == "moonraker":
                if path == "/server/spoolman/spool_id":
                    if state.ender_get_code != 200:
                        self._send(state.ender_get_code, {"error": "mr down"})
                        return
                    self._send(200, {"result": {"spool_id": state.ender_spool_id}})
                    return
                if path == "/printer/objects/query":
                    if state.ender_get_code != 200:
                        self._send(state.ender_get_code, {"error": "mr down"})
                        return
                    self._send(200, {"result": {"status": {"print_stats": {"state": getattr(state, "ender_print_state", "standby")}}}})
                    return
                self._send(404, {"error": "unknown"})
                return

            if kind == "spoolmansync":
                if path == "/api/printers":
                    with state.lock:
                        ams_trays = []
                        for n in (1, 2, 3, 4):
                            sk = f"tray_{n}"
                            sid = state.trays.get(sk)
                            ams_trays.append({
                                "entity_id": f"sensor.x2d_ams_1_tray_{n}",
                                "unique_id": f"uid_{sk}",
                                "tray_number": n,
                                "assigned_spool": {"id": sid} if sid else None,
                            })
                        ext_sid = state.trays.get("external_2")
                        out = {"printers": [{
                            "ams_units": [{"trays": ams_trays}],
                            "external_spools": [{
                                "entity_id": "sensor.externalspool2_external_spool",
                                "unique_id": "uid_external_2",
                                "assigned_spool": {"id": ext_sid} if ext_sid else None,
                            }],
                        }]}
                    self._send(200, out)
                    return
                if path == "/api/spools":
                    with state.lock:
                        out_sp = []
                        for s in state.spools.values():
                            if s.get("archived"):
                                continue
                            sc = json.loads(json.dumps(s))
                            out_sp.append(sc)
                    self._send(200, {"spools": out_sp})
                    return
                self._send(404, {"error": "unknown"})
                return

            if kind == "spoolman":
                if path == "/api/v1/spool":
                    with state.lock:
                        out = [json.loads(json.dumps(s)) for s in state.spools.values()]
                    self._send(200, out)
                    return
                if path.startswith("/api/v1/spool/"):
                    sid = int(path.rsplit("/", 1)[-1])
                    if state.spoolman_get_hook:
                        res = state.spoolman_get_hook(sid)
                        if res is not None:
                            self._send(res[0], res[1])
                            return
                    with state.lock:
                        sp = state.spools.get(sid)
                        if sp is None:
                            self._send(404, {"message": f"Spool {sid} not found"})
                            return
                        self._send(200, json.loads(json.dumps(sp)))
                    return
                self._send(404, {"error": "unknown"})
                return

            self._send(404, {"error": "unknown"})

        def do_PUT(self):
            path = self.path.split("?", 1)[0]
            body = self._read_json()
            if kind == "spoolman" and path.startswith("/api/v1/spool/") and path.endswith("/use"):
                sid = int(path.split("/")[4])
                uw = float(body.get("use_weight", 0.0))
                if state.spoolman_put_hook:
                    res = state.spoolman_put_hook(sid, uw)
                    if res is not None:
                        self._send(res[0], res[1])
                        return
                with state.lock:
                    sp = state.spools.get(sid)
                    if sp is None:
                        self._send(404, {"message": "not found"})
                        return
                    state.use_calls.append((sid, round(uw, 4)))
                    sp["used_weight"] = round(sp["used_weight"] + uw, 4)
                    sp["remaining_weight"] = round(sp["initial_weight"] - sp["used_weight"], 4)
                    self._send(200, json.loads(json.dumps(sp)))
                return
            self._send(404, {"error": "unknown"})

        def do_PATCH(self):
            path = self.path.split("?", 1)[0]
            body = self._read_json()
            if kind == "spoolman" and path.startswith("/api/v1/spool/"):
                sid = int(path.split("/")[4])
                if state.spoolman_patch_hook:
                    res = state.spoolman_patch_hook(sid, body)
                    if res is not None:
                        self._send(res[0], res[1])
                        return
                with state.lock:
                    sp = state.spools.get(sid)
                    if sp is None:
                        self._send(404, {"message": "not found"})
                        return
                    for k, v in body.items():
                        if k == "extra" and isinstance(v, dict):
                            sp.setdefault("extra", {}).update(v)
                        else:
                            sp[k] = v
                    self._send(200, json.loads(json.dumps(sp)))
                return
            self._send(404, {"error": "unknown"})

        def do_POST(self):
            path = self.path.split("?", 1)[0]
            body = self._read_json()
            if kind == "moonraker" and path == "/server/spoolman/spool_id":
                sid = body.get("spool_id")
                if state.ender_post_hook:
                    res = state.ender_post_hook(sid)
                    if res is not None:
                        self._send(res[0], res[1])
                        return
                with state.lock:
                    state.ender_post_calls.append(sid)
                    if state.ender_post_code != 200:
                        self._send(state.ender_post_code, {"error": "mr post err"})
                        return
                    state.ender_spool_id = sid
                self._send(200, {"result": {"spool_id": sid}})
                return
            if kind == "spoolmansync":
                if state.spoolmansync_post_hook:
                    res = state.spoolmansync_post_hook(path, body)
                    if res is not None:
                        self._send(res[0], res[1])
                        return
                with state.lock:
                    state.spoolmansync_calls.append(("POST", path, body))
                    if state.spoolmansync_code != 200:
                        self._send(state.spoolmansync_code, {"error": "sms err"})
                        return
                    if path == "/api/spools":
                        sid = body.get("spoolId")
                        tid = str(body.get("trayId") or "")
                        sk = tid.replace("uid_", "")
                        for k, v in list(state.trays.items()):
                            if v == sid:
                                state.trays[k] = None
                        if sk in state.trays:
                            state.trays[sk] = sid
                        if sid in state.spools:
                            state.spools[sid].setdefault("extra", {})["active_tray"] = json.dumps(tid)
                self._send(200, {"ok": True})
                return
            self._send(404, {"error": "unknown"})

        def do_DELETE(self):
            path = self.path.split("?", 1)[0]
            body = self._read_json()
            if kind == "spoolmansync":
                with state.lock:
                    state.spoolmansync_calls.append(("DELETE", path, body))
                    if path == "/api/spools":
                        sid = body.get("spoolId")
                        for k, v in list(state.trays.items()):
                            if v == sid:
                                state.trays[k] = None
                        if sid in state.spools:
                            state.spools[sid].setdefault("extra", {}).pop("active_tray", None)
                self._send(state.spoolmansync_code, {"ok": True})
                return
            self._send(404, {"error": "unknown"})

    return _H


class _VaultTestEnv:
    def __init__(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.base = pathlib.Path(self.tmp.name)
        self.projects = self.base / "projects"
        self.library = self.projects / "library"
        self.archived = self.base / "archived"
        self.www = self.base / "www"
        self.db_dir = self.base / "db"
        self.ha_storage = self.base / "ha-storage"
        for d in (self.library, self.archived, self.www, self.db_dir, self.ha_storage):
            d.mkdir(parents=True, exist_ok=True)
        self.db_path = self.db_dir / "prints.db"
        _init_temp_db(self.db_path)

        self.stub = StubState()
        self.servers = []
        self.threads = []
        self.ha_port = self._start_stub("ha")
        self.sm_port = self._start_stub("spoolman")
        self.mr_port = self._start_stub("moonraker")
        self.sms_port = self._start_stub("spoolmansync")

        self.mod = _load_vault_server(f"vault_srv_{id(self)}")
        self.mod.PROJECTS_DIR = self.projects
        self.mod.LIBRARY_DIR = self.library
        self.mod.ARCHIVED_DIR = self.archived
        self.mod.WWW_DIR = self.www
        self.mod.HA_STORAGE_DIR = self.ha_storage
        self.mod.PRINTS_DB_PATH = self.db_path
        self.mod.INDEX_PATH = self.www / "print_projects.json"
        self.mod.LINKS_OUT_PATH = self.www / "print_links.json"
        self.mod.TIMELINE_PATH = self.www / "print_timeline.json"
        self.mod._SPOOL_EVENTS_FILE = self.db_dir / "spool_events.jsonl"
        self.mod.LINKS_DB_PATH = self.projects / "links.json"
        self.mod.ARCHIVE_MAP_PATH = self.projects / ".archive_map.json"
        self.mod.CLOUD_CACHE_PATH = self.projects / ".cloud_tasks_cache.json"
        self.mod.HA_API_URL = f"http://127.0.0.1:{self.ha_port}/api/"
        self.mod.SPOOLMAN_URL = f"http://127.0.0.1:{self.sm_port}"
        self.mod.SPOOLMANSYNC_URL = f"http://127.0.0.1:{self.sms_port}"
        self.mod.ENDER_MOONRAKER_URL = f"http://127.0.0.1:{self.mr_port}"

        self.vault_srv = self.mod.ThreadingHTTPServer(("127.0.0.1", 0), self.mod.VaultHandler) if hasattr(self.mod, "ThreadingHTTPServer") else http.server.ThreadingHTTPServer(("127.0.0.1", 0), self.mod.VaultHandler)
        self.vault_port = self.vault_srv.server_address[1]
        t = threading.Thread(target=self.vault_srv.serve_forever, daemon=True)
        t.start()
        self.servers.append(self.vault_srv)
        self.threads.append(t)

    def _start_stub(self, kind: str) -> int:
        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _make_stub_handler(self.stub, kind))
        port = srv.server_address[1]
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        self.servers.append(srv)
        self.threads.append(t)
        return port

    def close(self):
        for srv in self.servers:
            srv.shutdown()
            srv.server_close()
        self.tmp.cleanup()

    def db(self):
        con = sqlite3.connect(str(self.db_path))
        con.row_factory = sqlite3.Row
        return contextlib.closing(con)

    def req(self, method: str, path: str, body=None, token="test-tok", headers=None):
        url = f"http://127.0.0.1:{self.vault_port}{path}"
        hdrs = {"Authorization": f"Bearer {token}"} if token else {}
        if headers:
            hdrs.update(headers)
        data = None
        if body is not None:
            data = json.dumps(body).encode("utf-8")
            hdrs.setdefault("Content-Type", "application/json")
        r = urllib.request.Request(url, data=data, headers=hdrs, method=method)
        try:
            with urllib.request.urlopen(r, timeout=15) as resp:
                raw = resp.read().decode("utf-8")
                return resp.status, (json.loads(raw) if raw else {})
        except urllib.error.HTTPError as e:
            raw = e.read().decode("utf-8")
            try:
                parsed = json.loads(raw) if raw else {}
            except ValueError:
                parsed = {"raw": raw}
            return e.code, parsed


class TestCommit1SpoolAllocation(unittest.TestCase):
    def setUp(self):
        self.env = _VaultTestEnv()
        self.env.stub.add_spool(1, name="Red PLA", vendor="Bambu", material="PLA", color_hex="FF0000", price=20.0, used_weight=100.0)
        self.env.stub.add_spool(2, name="Blue PLA", vendor="Bambu", material="PLA", color_hex="0000FF", price=25.0, used_weight=100.0)
        with self.env.db() as con:
            con.execute(
                "INSERT INTO prints (id, print_name, status, started_at, finished_at, duration, filament, filament_id, spool_id, filament_weight_g, filament_cost, left_weight_g, right_weight_g, printer_id)"
                " VALUES (1, 'Dual Test', 'Success', '2026-12-20T10:00:00Z', '2026-12-20T11:00:00Z', 3600,"
                " 'Bambu PLA - Red PLA, Bambu PLA - Blue PLA', '1, 2', '1, 2', 100.0, 2.2, 60.0, 40.0, 'x2d')"
            )
            con.execute(
                "INSERT INTO print_spools (print_id, seq, spool_id, filament_id, filament_name, material, color_hex, slot_key, extruder, grams, k_value, flow_rate, pa_nozzle, pa_calibrated_at, cal_meta)"
                " VALUES (1, 0, 1, 1, 'Bambu PLA - Red PLA', 'PLA', '#FF0000', 'tray_1', 'left', 60.0, '0.021', '0.98', '0.4', '2026-12-19', '{\"src\":\"manual\"}')"
            )
            con.execute(
                "INSERT INTO print_spools (print_id, seq, spool_id, filament_id, filament_name, material, color_hex, slot_key, extruder, grams, k_value, flow_rate, pa_nozzle, pa_calibrated_at, cal_meta)"
                " VALUES (1, 1, 2, 2, 'Bambu PLA - Blue PLA', 'PLA', '#0000FF', 'external_2', 'right', 40.0, '0.032', '0.95', '0.6', '2026-12-18', '{\"src\":\"auto\"}')"
            )
            con.commit()

    def tearDown(self):
        self.env.close()

    def test_2_to_1_removes_phantom_and_prevents_over_deduct(self):
        """VAULT-1: Reducing 2 rolls (60/40) to 1 roll (#1) keeps 1 row with 100g,
        then editing 100g -> 110g deducts 10g (not 60g)."""
        code, res = self.env.req("POST", "/api/print/1/update", {
            "spool_id": "1", "weight_g": 100.0, "reconcile_spoolman": True,
        })
        self.assertEqual(code, 200, res)
        self.assertEqual(sorted(self.env.stub.use_calls), [(1, 40.0), (2, -40.0)])

        with self.env.db() as con:
            ps = [dict(r) for r in con.execute(
                "SELECT spool_id, grams, slot_key, extruder, k_value, flow_rate, cal_meta"
                " FROM print_spools WHERE print_id=1 ORDER BY seq"
            ).fetchall()]
            pr = dict(con.execute("SELECT left_weight_g, right_weight_g FROM prints WHERE id=1").fetchone())

        self.assertEqual(len(ps), 1, f"Expected 1 row, got {ps}")
        self.assertEqual(ps[0]["spool_id"], 1)
        self.assertAlmostEqual(ps[0]["grams"], 100.0, places=2)
        self.assertEqual(ps[0]["slot_key"], "tray_1")
        self.assertEqual(ps[0]["extruder"], "left")
        # VAULT-18: calibration preserved for surviving roll #1, nozzle grams recomputed
        self.assertEqual(ps[0]["k_value"], "0.021")
        self.assertEqual(ps[0]["flow_rate"], "0.98")
        self.assertEqual(json.loads(ps[0]["cal_meta"]), {"src": "manual"})
        self.assertAlmostEqual(pr["left_weight_g"], 100.0, places=2)
        self.assertAlmostEqual(pr["right_weight_g"], 0.0, places=2)

        # Follow-up weight edit: 100 -> 110 must deduct exactly 10g from #1
        self.env.stub.use_calls.clear()
        code2, res2 = self.env.req("POST", "/api/print/1/update", {
            "spool_id": "1", "weight_g": 110.0, "reconcile_spoolman": True,
        })
        self.assertEqual(code2, 200, res2)
        self.assertEqual(self.env.stub.use_calls, [(1, 10.0)])

    def test_2_to_1_remove_first_roll_keeps_second_metadata_and_cal(self):
        """VAULT-1 second check + VAULT-18: Removing the FIRST roll (#1) keeps #2
        with external_2/right and #2 calibration, NOT #1 slot/extruder/cal."""
        code, res = self.env.req("POST", "/api/print/1/update", {
            "spool_id": "2", "weight_g": 100.0, "reconcile_spoolman": True,
        })
        self.assertEqual(code, 200, res)
        with self.env.db() as con:
            ps = [dict(r) for r in con.execute(
                "SELECT spool_id, grams, slot_key, extruder, k_value, flow_rate, pa_nozzle, pa_calibrated_at, cal_meta"
                " FROM print_spools WHERE print_id=1 ORDER BY seq"
            ).fetchall()]
            pr = dict(con.execute("SELECT left_weight_g, right_weight_g FROM prints WHERE id=1").fetchone())

        self.assertEqual(len(ps), 1, f"Expected 1 row, got {ps}")
        self.assertEqual(ps[0]["spool_id"], 2)
        self.assertAlmostEqual(ps[0]["grams"], 100.0, places=2)
        self.assertEqual(ps[0]["slot_key"], "external_2")
        self.assertEqual(ps[0]["extruder"], "right")
        self.assertEqual(ps[0]["k_value"], "0.032")
        self.assertEqual(ps[0]["flow_rate"], "0.95")
        self.assertEqual(ps[0]["pa_nozzle"], "0.6")
        self.assertEqual(ps[0]["pa_calibrated_at"], "2026-12-18")
        self.assertEqual(json.loads(ps[0]["cal_meta"]), {"src": "auto"})
        self.assertAlmostEqual(pr["left_weight_g"], 0.0, places=2)
        self.assertAlmostEqual(pr["right_weight_g"], 100.0, places=2)

        # Returned spools payload includes v7 cal fields
        ret_spools = res["updated"]["spools"]
        self.assertEqual(len(ret_spools), 1)
        self.assertEqual(ret_spools[0]["k_value"], "0.032")
        self.assertEqual(ret_spools[0]["cal_meta"], {"src": "auto"})

    def test_swap_roll_blanks_calibration_for_new_roll(self):
        """VAULT-18: Swapping roll #1 for roll #3 must NOT keep #1 calibration on #3."""
        self.env.stub.add_spool(3, name="Green PLA", vendor="Bambu", material="PLA", color_hex="00FF00", price=20.0, used_weight=50.0)
        code, res = self.env.req("POST", "/api/print/1/update", {
            "spool_id": "3, 2", "weight_g": 100.0, "reconcile_spoolman": True,
        })
        self.assertEqual(code, 200, res)
        with self.env.db() as con:
            ps = [dict(r) for r in con.execute(
                "SELECT spool_id, k_value, flow_rate, pa_nozzle, pa_calibrated_at, cal_meta"
                " FROM print_spools WHERE print_id=1 ORDER BY seq"
            ).fetchall()]
        self.assertEqual(ps[0]["spool_id"], 3)
        self.assertEqual(ps[0]["k_value"], "")
        self.assertEqual(ps[0]["flow_rate"], "")
        self.assertEqual(ps[0]["cal_meta"], "")
        # Surviving roll #2 keeps its calibration
        self.assertEqual(ps[1]["spool_id"], 2)
        self.assertEqual(ps[1]["k_value"], "0.032")
        self.assertEqual(json.loads(ps[1]["cal_meta"]), {"src": "auto"})

    def test_1_to_2_and_zero_weight_edit_updates_nozzle_grams(self):
        """VAULT-1 + VAULT-18: 1->2 splits evenly; 0->85g updates left_weight_g."""
        with self.env.db() as con:
            con.execute(
                "INSERT INTO prints (id, print_name, status, started_at, finished_at, duration, filament, filament_id, spool_id, filament_weight_g, filament_cost, left_weight_g, right_weight_g, printer_id)"
                " VALUES (2, 'Zero Wt', 'Success', '2026-12-21T10:00:00Z', '2026-12-21T11:00:00Z', 1800,"
                " 'Bambu PLA - Red PLA', '1', '1', 0.0, 0.0, 0.0, 0.0, 'x2d')"
            )
            con.execute(
                "INSERT INTO print_spools (print_id, seq, spool_id, filament_id, filament_name, material, color_hex, slot_key, extruder, grams)"
                " VALUES (2, 0, 1, 1, 'Bambu PLA - Red PLA', 'PLA', '#FF0000', 'tray_1', 'left', 0.0)"
            )
            con.commit()

        # 0 -> 85g on single-nozzle (left) print
        code, res = self.env.req("POST", "/api/print/2/update", {
            "weight_g": 85.0, "reconcile_spoolman": True,
        })
        self.assertEqual(code, 200, res)
        with self.env.db() as con:
            pr = dict(con.execute("SELECT left_weight_g, right_weight_g FROM prints WHERE id=2").fetchone())
        self.assertAlmostEqual(pr["left_weight_g"], 85.0, places=2)
        self.assertAlmostEqual(pr["right_weight_g"], 0.0, places=2)

        # 1 -> 2 rolls
        code2, res2 = self.env.req("POST", "/api/print/2/update", {
            "spool_id": "1, 2", "weight_g": 85.0, "reconcile_spoolman": True,
        })
        self.assertEqual(code2, 200, res2)
        with self.env.db() as con:
            ps = [dict(r) for r in con.execute("SELECT spool_id, grams FROM print_spools WHERE print_id=2 ORDER BY seq").fetchall()]
        self.assertEqual([r["spool_id"] for r in ps], [1, 2])
        self.assertAlmostEqual(sum(r["grams"] for r in ps), 85.0, places=2)



class TestCommit2PrintEdits(unittest.TestCase):
    def setUp(self):
        self.env = _VaultTestEnv()
        self.env.stub.add_spool(1, name="Red PLA", vendor="Bambu", material="PLA", color_hex="FF0000", price=45.0, used_weight=100.0)
        self.env.stub.add_spool(2, name="Blue PLA", vendor="Bambu", material="PLA", color_hex="0000FF", price=45.0, used_weight=100.0)
        with self.env.db() as con:
            con.execute(
                "INSERT INTO prints (id, print_name, status, started_at, finished_at, duration, filament, filament_id, spool_id, filament_weight_g, filament_cost, left_weight_g, right_weight_g, printer_id)"
                " VALUES (1, 'Box', 'Success', '2026-12-20T10:00:00Z', '2026-12-20T11:00:00Z', 3600,"
                " 'Bambu PLA - Red PLA', '1', '1', 100.0, 4.5, 100.0, 0.0, 'x2d')"
            )
            con.execute(
                "INSERT INTO print_spools (print_id, seq, spool_id, filament_id, filament_name, material, color_hex, slot_key, extruder, grams)"
                " VALUES (1, 0, 1, 1, 'Bambu PLA - Red PLA', 'PLA', '#FF0000', 'tray_1', 'left', 100.0)"
            )
            con.commit()

    def tearDown(self):
        self.env.close()

    def test_vault2_concurrent_edits_no_double_deduct(self):
        """VAULT-2: Two simultaneous 100->120 edits only deduct +20g total."""
        # Slow down PUT slightly so both requests overlap without a lock
        def _slow_put(sid, uw):
            time.sleep(0.15)
            return None
        self.env.stub.spoolman_put_hook = _slow_put

        results = []
        def _worker():
            results.append(self.env.req("POST", "/api/print/1/update", {
                "weight_g": 120.0, "reconcile_spoolman": True,
                "expected_weight_g": 100.0, "expected_spool_id": "1",
            }))

        t1 = threading.Thread(target=_worker)
        t2 = threading.Thread(target=_worker)
        t1.start(); t2.start()
        t1.join(); t2.join()

        codes = sorted(r[0] for r in results)
        self.assertEqual(codes, [200, 409], results)
        self.assertEqual(self.env.stub.use_calls, [(1, 20.0)])
        self.assertAlmostEqual(self.env.stub.spools[1]["used_weight"], 120.0, places=2)

    def test_vault2_db_busy_reverses_spoolman_delta(self):
        """VAULT-2: If SQLite commit fails (locked DB), Spoolman delta is reversed."""
        self.env.mod._DB_WRITE_TIMEOUT_S = 0.5 if hasattr(self.env.mod, "_DB_WRITE_TIMEOUT_S") else 0.5
        locker = sqlite3.connect(str(self.env.db_path), timeout=5)
        locker.execute("BEGIN IMMEDIATE")
        try:
            code, res = self.env.req("POST", "/api/print/1/update", {
                "weight_g": 120.0, "reconcile_spoolman": True,
            })
        finally:
            locker.rollback()
            locker.close()

        self.assertIn(code, (500, 503), res)
        # Reversed back to 100.0 (either +20 then -20)
        self.assertAlmostEqual(self.env.stub.spools[1]["used_weight"], 100.0, places=2)
        with self.env.db() as con:
            w = con.execute("SELECT filament_weight_g FROM prints WHERE id=1").fetchone()[0]
        self.assertAlmostEqual(w, 100.0, places=2)

    def test_vault2_put_timeout_rereads_before_deciding(self):
        """VAULT-2 second check: If PUT applied +20g then timed out, re-read detects it."""
        orig_req = self.env.mod._spoolman_request
        def _timeout_after_apply(method, path, payload=None, timeout=10):
            if method == "PUT" and path.endswith("/use"):
                # Mutate stub as if Spoolman applied it, then raise TimeoutError
                sid = int(path.split("/")[4])
                uw = float((payload or {}).get("use_weight", 0.0))
                with self.env.stub.lock:
                    self.env.stub.use_calls.append((sid, round(uw, 4)))
                    sp = self.env.stub.spools[sid]
                    sp["used_weight"] = round(sp["used_weight"] + uw, 4)
                    sp["remaining_weight"] = round(sp["initial_weight"] - sp["used_weight"], 4)
                raise TimeoutError("simulated read timeout after apply")
            return orig_req(method, path, payload=payload)

        self.env.mod._spoolman_request = _timeout_after_apply
        try:
            code, res = self.env.req("POST", "/api/print/1/update", {
                "weight_g": 120.0, "reconcile_spoolman": True,
            })
        finally:
            self.env.mod._spoolman_request = orig_req

        self.assertEqual(code, 200, res)
        self.assertEqual(self.env.stub.use_calls, [(1, 20.0)])
        self.assertAlmostEqual(self.env.stub.spools[1]["used_weight"], 120.0, places=2)
        with self.env.db() as con:
            w = con.execute("SELECT filament_weight_g FROM prints WHERE id=1").fetchone()[0]
        self.assertAlmostEqual(w, 120.0, places=2)

    def test_vault11_dry_run_proportional_and_real_price(self):
        """VAULT-11: dry_run returns proportional deltas (+18/+2) and real $45/kg cost."""
        with self.env.db() as con:
            con.execute("UPDATE prints SET spool_id='1, 2', filament_id='1, 2' WHERE id=1")
            con.execute("UPDATE print_spools SET grams=90.0 WHERE print_id=1 AND spool_id=1")
            con.execute(
                "INSERT INTO print_spools (print_id, seq, spool_id, filament_id, filament_name, material, color_hex, slot_key, extruder, grams)"
                " VALUES (1, 1, 2, 2, 'Bambu PLA - Blue PLA', 'PLA', '#0000FF', 'tray_2', 'left', 10.0)"
            )
            con.commit()

        code, res = self.env.req("POST", "/api/print/1/preview", {
            "spool_id": "1, 2", "weight_g": 120.0, "reconcile_spoolman": True,
            "recalc_cost": True,
        })
        self.assertEqual(code, 200, res)
        self.assertTrue(res.get("dry_run"), res)
        deltas = {int(d["spool_id"]): d["delta_g"] for d in res["deltas"]}
        self.assertEqual(deltas, {1: 18.0, 2: 2.0})
        self.assertAlmostEqual(res["est_cost"], 5.40, places=2)
        self.assertEqual(self.env.stub.use_calls, [])
        # Zero DB mutation
        with self.env.db() as con:
            w = con.execute("SELECT filament_weight_g FROM prints WHERE id=1").fetchone()[0]
        self.assertAlmostEqual(w, 100.0, places=2)

        # User-typed cost respected when recalc_cost=False
        code2, res2 = self.env.req("POST", "/api/print/1/update", {
            "spool_id": "1, 2", "weight_g": 120.0, "cost": 7.77,
            "reconcile_spoolman": True, "recalc_cost": False, "dry_run": True,
        })
        self.assertEqual(code2, 200, res2)
        self.assertAlmostEqual(res2["final_cost"], 7.77, places=2)

    def test_vault_v2_deleted_old_spool_404_still_allows_edit(self):
        """vault/V-2: 404 on a deleted old spool skips refund with warning; 404 on new spool fails."""
        with self.env.db() as con:
            con.execute("UPDATE prints SET spool_id='99' WHERE id=1")
            con.execute("UPDATE print_spools SET spool_id=99 WHERE print_id=1")
            con.commit()

        # Re-link from deleted #99 to live #2
        code, res = self.env.req("POST", "/api/print/1/update", {
            "spool_id": "2", "weight_g": 100.0, "reconcile_spoolman": True,
        })
        self.assertEqual(code, 200, res)
        self.assertEqual(self.env.stub.use_calls, [(2, 100.0)])
        self.assertTrue(any("99" in w for w in res.get("warnings", [])), res)

        # Selecting a non-existent new spool #888 still fails cleanly
        code2, res2 = self.env.req("POST", "/api/print/1/update", {
            "spool_id": "888", "weight_g": 100.0, "reconcile_spoolman": True,
        })
        self.assertEqual(code2, 404, res2)

    def test_vault_v3_record_only_refreshes_metadata(self):
        """vault/V-3: reconcile_spoolman=False updates spool metadata without charging Spoolman."""
        with self.env.db() as con:
            con.execute("UPDATE prints SET spool_id='', filament='', filament_id='', filament_weight_g=80.0 WHERE id=1")
            con.execute("DELETE FROM print_spools WHERE print_id=1")
            con.commit()

        code, res = self.env.req("POST", "/api/print/1/update", {
            "spool_id": "2", "weight_g": 80.0, "reconcile_spoolman": False,
        })
        self.assertEqual(code, 200, res)
        self.assertEqual(self.env.stub.use_calls, [])
        with self.env.db() as con:
            pr = dict(con.execute("SELECT filament, filament_id FROM prints WHERE id=1").fetchone())
            ps = [dict(r) for r in con.execute("SELECT spool_id, filament_id, filament_name, color_hex FROM print_spools WHERE print_id=1").fetchall()]
        self.assertIn("Blue PLA", pr["filament"])
        self.assertEqual(pr["filament_id"], "2")
        self.assertEqual(ps[0]["spool_id"], 2)
        self.assertEqual(ps[0]["color_hex"], "#0000FF")

    def test_c4_adjusted_event_uses_detail_field(self):
        """C-4: Weight adjustment logs detail field instead of putting text in slot_key."""
        code, res = self.env.req("POST", "/api/print/1/update", {
            "weight_g": 120.0, "reconcile_spoolman": True,
        })
        self.assertEqual(code, 200, res)
        ev_file = self.env.mod._SPOOL_EVENTS_FILE
        lines = [json.loads(ln) for ln in ev_file.read_text(encoding="utf-8").splitlines() if ln.strip()]
        adj = [e for e in lines if e.get("action") == "adjusted"]
        self.assertEqual(len(adj), 1, lines)
        self.assertEqual(adj[0]["slot_key"], "")
        self.assertIn("print #1", adj[0].get("detail", ""))
        self.assertIn("-20.0g", adj[0].get("detail", ""))


class TestCommit3SpoolAssign(unittest.TestCase):
    def setUp(self):
        self.env = _VaultTestEnv()
        self.env.stub.add_spool(1, name="Red", vendor="Bambu", used_weight=100.0)
        self.env.stub.add_spool(2, name="Blue", vendor="Bambu", used_weight=100.0)
        self.env.stub.add_spool(3, name="Ender Roll", vendor="Sunlu", location="Ender S1+ - Spool Holder", used_weight=100.0)
        self.env.stub.add_spool(4, name="Race Roll", vendor="Sunlu", used_weight=100.0)

    def tearDown(self):
        self.env.close()

    def test_vault7_ender_offline_falls_back_to_spoolman_location(self):
        """VAULT-7: With Moonraker down, Spoolman location still blocks assigning #3 to X2D."""
        self.env.stub.ender_get_code = 503
        code, res = self.env.req("POST", "/api/spoolman/assign", {"spool_id": 3, "slot_key": "tray_2"})
        self.assertEqual(code, 409, res)
        self.assertTrue(res.get("can_move"), res)
        self.assertIn("offline", res.get("error", "").lower())
        self.assertIsNone(self.env.stub.trays["tray_2"])

    def test_vault7_concurrent_x2d_and_ender_assign_serialized(self):
        """VAULT-7: Simultaneous X2D and Ender assigns of #4 cannot leave it on both printers."""
        def _slow_post(path, body):
            time.sleep(0.15)
            return None
        self.env.stub.spoolmansync_post_hook = _slow_post

        out = []
        t1 = threading.Thread(target=lambda: out.append(("x2d", *self.env.req("POST", "/api/spoolman/assign", {"spool_id": 4, "slot_key": "tray_1"}))))
        t2 = threading.Thread(target=lambda: out.append(("ender", *self.env.req("POST", "/api/ender/spool", {"spool_id": 4}))))
        t1.start(); t2.start()
        t1.join(); t2.join()

        codes = sorted(r[1] for r in out)
        self.assertEqual(codes, [200, 409], out)
        on_x2d = (self.env.stub.trays["tray_1"] == 4)
        on_ender = (self.env.stub.ender_spool_id == 4)
        self.assertNotEqual(on_x2d, on_ender, f"Spool #4 on_x2d={on_x2d}, on_ender={on_ender}")

    def test_vault7_move_x2d_to_ender_rolls_back_on_moonraker_failure(self):
        """VAULT-7: Failed Moonraker POST during move restores spool #2 back to X2D tray_2."""
        self.env.stub.trays["tray_2"] = 2
        self.env.stub.spools[2]["extra"]["active_tray"] = json.dumps("uid_tray_2")
        self.env.stub.ender_post_code = 502

        code, res = self.env.req("POST", "/api/ender/spool", {"spool_id": 2, "move": True})
        self.assertEqual(code, 502, res)
        self.assertEqual(self.env.stub.trays["tray_2"], 2, f"Expected #2 restored to tray_2, got {self.env.stub.trays}")
        self.assertIsNone(self.env.stub.ender_spool_id)

    def test_spool_list_falls_back_to_spoolman_until_spoolmansync_is_connected(self):
        """A new install lists its spools even though SpoolmanSync still answers 400 (not configured)."""
        real = self.env.mod._spoolmansync_request

        def not_configured(method, path, *a, **k):
            raise urllib.error.HTTPError(path, 400, "Not configured", {}, None)

        self.env.mod._spoolmansync_request = not_configured
        try:
            with mock.patch.object(self.env.mod, "_spoolman_request", return_value=[{"id": 9, "remaining_weight": 500, "filament": {"id": 1, "name": "Demo"}}]):
                state = self.env.mod._fetch_spoolman_state()
        finally:
            self.env.mod._spoolmansync_request = real
        self.assertIn(9, [s["id"] for s in state["spools"]])
        self.assertEqual(state["trays"], {})

    def test_vault6_ha_503_and_unavailable_fail_closed(self):
        """VAULT-6: HA 503 blocks swap with 503; unavailable allows override_offline."""
        self.env.stub.ha_state_code = 503
        code, res = self.env.req("POST", "/api/spoolman/assign", {"spool_id": 1, "slot_key": "tray_1"})
        self.assertEqual(code, 503, res)
        self.assertTrue(res.get("can_override_offline"), res)

        self.env.stub.ha_state_code = 200
        self.env.stub.ha_states["sensor.x2d_00m00a000000000_print_status"] = "slicing"
        code_sl, res_sl = self.env.req("POST", "/api/spoolman/assign", {"spool_id": 1, "slot_key": "tray_1"})
        self.assertEqual(code_sl, 409, res_sl)

        self.env.stub.ha_states["sensor.x2d_00m00a000000000_print_status"] = "unavailable"
        code_un, res_un = self.env.req("POST", "/api/spoolman/assign", {"spool_id": 1, "slot_key": "tray_1"})
        self.assertEqual(code_un, 503, res_un)
        code_ov, res_ov = self.env.req("POST", "/api/spoolman/assign", {"spool_id": 1, "slot_key": "tray_1", "override_offline": True})
        self.assertEqual(code_ov, 200, res_ov)

    def test_vault10_direct_swap_logs_unloaded_and_prev_spool_id(self):
        """VAULT-10: Assigning #2 directly over #1 in tray_1 logs unloaded #1 and prev_spool_id=1 on #2."""
        c1, r1 = self.env.req("POST", "/api/spoolman/assign", {"spool_id": 1, "slot_key": "tray_1"})
        self.assertEqual(c1, 200, r1)
        c2, r2 = self.env.req("POST", "/api/spoolman/assign", {"spool_id": 2, "slot_key": "tray_1"})
        self.assertEqual(c2, 200, r2)

        lines = [json.loads(ln) for ln in self.env.mod._SPOOL_EVENTS_FILE.read_text(encoding="utf-8").splitlines() if ln.strip()]
        unloaded_1 = [e for e in lines if e.get("action") == "unloaded" and e.get("spool_id") == 1 and e.get("slot_key") == "tray_1"]
        loaded_2 = [e for e in lines if e.get("action") == "loaded" and e.get("spool_id") == 2 and e.get("slot_key") == "tray_1"]
        self.assertEqual(len(unloaded_1), 1, lines)
        self.assertEqual(len(loaded_2), 1, lines)
        self.assertEqual(loaded_2[0].get("prev_spool_id"), 1, lines)

    def test_arch9_dual_printer_conflict_surfaced(self):
        """ARCH-9: /api/spoolman/spools surfaces dual_conflicts when a spool is on both printers."""
        self.env.stub.trays["tray_1"] = 1
        self.env.stub.spools[1]["extra"]["active_tray"] = json.dumps("uid_tray_1")
        self.env.stub.ender_spool_id = 1
        code, res = self.env.req("GET", "/api/spoolman/spools")
        self.assertEqual(code, 200, res)
        conflicts = res.get("dual_conflicts") or []
        self.assertEqual(len(conflicts), 1, res)
        self.assertEqual(conflicts[0]["spool_id"], 1)


class TestCommit4FilamentNamingAndPrice(unittest.TestCase):
    def _load(self, name, rel):
        spec = importlib.util.spec_from_file_location(name, ROOT / rel)
        mod = importlib.util.module_from_spec(spec)
        sys.modules[name] = mod
        spec.loader.exec_module(mod)
        return mod

    def test_stat6_shared_name_and_price_parity(self):
        """STAT-6: X2D logger, Ender logger, and Vault produce identical filament names and prices."""
        lp = self._load("lp_p5", "ha-config/log_print.py")
        le = self._load("le_p5", "ha-config/log_ender_print.py")
        vs = self._load("vs_p5_c4", "vault/server.py")

        cases = [
            ({"vendor": {"name": "Hatchbox"}, "material": "PLA", "name": "Matte Black"}, "Hatchbox PLA - Matte Black"),
            ({"vendor": {"name": "Sunlu"}, "material": "PLA", "name": "Sunlu Matte Orange"}, "Sunlu Matte Orange (PLA)"),
            ({"vendor": {"name": "Bambu"}, "material": "PETG", "name": "Bambu Basic Black"}, "Bambu Basic Black (PETG)"),
            ({"vendor": {"name": "Sunlu"}, "material": "PLA", "name": ""}, "Sunlu PLA"),
            ({}, ""),
        ]
        for fil, expected in cases:
            sp = {"id": 9, "filament": fil}
            self.assertEqual(lp._format_filament_name(fil), expected, fil)
            self.assertEqual(le._spool_display_name(sp), expected, fil)
            self.assertEqual(vs._fmt_sm_fil_name(fil), expected, fil)

        unpriced = {"id": 9, "price": None, "initial_weight": 1000.0, "filament": {"vendor": {"name": "Hatchbox"}, "material": "PLA", "name": "Matte Black", "price": None, "weight": 1000.0}}
        unpriced_zero = {"id": 10, "price": 0, "initial_weight": 1000.0, "filament": {"price": 0, "weight": 1000.0}}
        priced = {"id": 11, "price": 30.0, "initial_weight": 1000.0, "filament": {"price": 30.0, "weight": 1000.0}}

        self.assertAlmostEqual(le._estimate_spool_cost(unpriced, 100.0), 1.80, places=2)
        self.assertAlmostEqual(le._estimate_spool_cost(unpriced_zero, 100.0), 1.80, places=2)
        self.assertAlmostEqual(le._estimate_spool_cost(priced, 100.0), 3.00, places=2)
        self.assertAlmostEqual(vs._spool_cost_per_gram(unpriced), 0.018, places=4)
        self.assertAlmostEqual(vs._spool_cost_per_gram(unpriced_zero), 0.018, places=4)
        self.assertAlmostEqual(vs._spool_cost_per_gram(priced), 0.030, places=4)



class TestCommit5LibrarySafety(unittest.TestCase):
    def setUp(self):
        self.env = _VaultTestEnv()

    def tearDown(self):
        self.env.close()

    def _make_3mf_bytes(self, title="Part", with_gcode=False):
        import io, zipfile
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as zf:
            zf.writestr("[Content_Types].xml", "<Types/>")
            zf.writestr("3D/3dmodel.model", f"<model><metadata name=\"Title\">{title}</metadata></model>")
            if with_gcode:
                zf.writestr("Metadata/plate_1.gcode", "G28\n" + "G1 X1 Y1\n" * 200)
        return buf.getvalue()

    def _upload(self, filename, data, headers=None, token="test-tok"):
        hdrs = {
            "X-Filename": urllib.parse.quote(filename),
            "Content-Type": "application/octet-stream",
        }
        if token:
            hdrs["Authorization"] = f"Bearer {token}"
        if headers:
            hdrs.update(headers)
        r = urllib.request.Request(
            f"http://127.0.0.1:{self.env.vault_port}/api/master",
            data=data, headers=hdrs, method="POST",
        )
        try:
            with urllib.request.urlopen(r, timeout=10) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read().decode("utf-8"))

    def test_vault5_non_latin_long_name_and_conflict(self):
        """VAULT-5: Non-Latin filenames stay distinct, long names keep .3mf, conflicts return 409."""
        b1 = self._make_3mf_bytes("BenchJP")
        b2 = self._make_3mf_bytes("StandCN")
        n1 = self.env.mod.sanitize_filename("ベンチ.3mf")
        n2 = self.env.mod.sanitize_filename("手机支架.3mf")
        self.assertNotEqual(n1, n2)
        self.assertTrue(n1.endswith(".3mf") and n2.endswith(".3mf"))
        long_n = self.env.mod.sanitize_filename("A" * 185 + ".3mf")
        self.assertTrue(long_n.endswith(".3mf"), long_n)
        self.assertLessEqual(len(long_n), 160)

        c1, r1 = self._upload("Widget.3mf", b1)
        self.assertEqual(c1, 200, r1)
        # Same content -> reused cleanly
        c_same, r_same = self._upload("Widget.3mf", b1)
        self.assertEqual(c_same, 200, r_same)
        # Different content -> 409 conflict (no silent overwrite)
        c_conf, r_conf = self._upload("Widget.3mf", b2)
        self.assertEqual(c_conf, 409, r_conf)
        self.assertTrue(r_conf.get("conflict"), r_conf)
        # keep_both saves a distinct second file
        c_both, r_both = self._upload("Widget.3mf", b2, headers={"X-Conflict-Policy": "keep_both"})
        self.assertEqual(c_both, 200, r_both)
        self.assertNotEqual(r_both["file"], "Widget.3mf")
        self.assertTrue((self.env.library / "Widget.3mf").exists())
        self.assertTrue((self.env.library / r_both["file"]).exists())

    def test_vault9_short_name_does_not_false_auto_link(self):
        """VAULT-9: Cap.3mf must NOT auto-link to Landscape Rake Handle or Escape Room Box,
        but MUST still link to exact print name 'Cap'."""
        (self.env.library / "Cap.3mf").write_bytes(self._make_3mf_bytes("Cap"))
        tl = {"prints": [
            {"id": 1, "name": "Landscape Rake Handle", "start_ms": 1000, "printer_id": "x2d"},
            {"id": 2, "name": "Escape Room Box", "start_ms": 2000, "printer_id": "x2d"},
            {"id": 3, "name": "Cap", "start_ms": 3000, "printer_id": "x2d"},
        ]}
        self.env.mod.TIMELINE_PATH.write_text(json.dumps(tl), encoding="utf-8")
        res = self.env.mod.rebuild_index()
        self.assertEqual(res["projects"].get("1", []), [], res["projects"])
        self.assertEqual(res["projects"].get("2", []), [], res["projects"])
        self.assertEqual(len(res["projects"].get("3", [])), 1, res["projects"])

    def test_vault17_broken_symlink_does_not_crash_rebuild(self):
        """VAULT-17: Broken symlink in library must not raise during rebuild_index."""
        bad = self.env.library / "broken_link.3mf"
        bad.symlink_to("/nonexistent/missing_target.3mf")
        (self.env.library / "Good.3mf").write_bytes(self._make_3mf_bytes("Good"))
        res = self.env.mod.rebuild_index()
        names = [m["name"] for m in res["master_files"]]
        self.assertIn("Good.3mf", names)
        self.assertNotIn("broken_link.3mf", names)

    def test_vault21_archiver_skips_partial_zip_and_prefers_valid(self):
        """VAULT-21: Archiver rejects half-written .3mf and matching picks the valid copy."""
        media_dir = self.env.www / "media/ha-bambulab"
        media_dir.mkdir(parents=True, exist_ok=True)
        self.env.mod.HA_MEDIA_DIR = media_dir
        partial = media_dir / "100-Widget.gcode.3mf"
        partial.write_bytes(b"PK\x03\x04partial-truncated" * 120)
        good_data = self._make_3mf_bytes("Widget", with_gcode=True)
        good = media_dir / "200-Widget.gcode.3mf"
        good.write_bytes(good_data)
        self.env.mod._archive_ha_media_3mfs()
        archived_files = list(self.env.archived.rglob("*.3mf"))
        import zipfile
        self.assertTrue(archived_files)
        for af in archived_files:
            self.assertTrue(zipfile.is_zipfile(af), f"Partial zip archived: {af}")
        matched = self.env.mod._match_archived_3mfs([{"id": 1, "name": "Widget", "start_ms": int(time.time() * 1000), "printer_id": "x2d"}])
        self.assertIn("1", matched)
        self.assertTrue(zipfile.is_zipfile(matched["1"]["abs_path"]))

    def test_vault23_ha_down_503_and_tags_validation(self):
        """VAULT-23: Unreachable HA returns 503 (not 401); tags validates input and missing print_id."""
        self.env.stub.ha_auth_error = "drop"
        code, res = self.env.req("GET", "/api/projects", token="fresh-uncached-tok")
        self.assertEqual(code, 503, res)
        self.env.stub.ha_auth_error = None

        code_bad, res_bad = self.env.req("POST", "/api/print/tags", {"print_id": 1, "tags": 12345})
        self.assertEqual(code_bad, 400, res_bad)

        code_404, res_404 = self.env.req("POST", "/api/print/tags", {"print_id": 9999, "tags": ["test"]})
        self.assertEqual(code_404, 404, res_404)

    def test_c8_delete_moves_to_trash_outside_library(self):
        """C-8: Deleting a master file moves it to PROJECTS_DIR/.trash (30d retention)."""
        f = self.env.library / "KeepMe.3mf"
        f.write_bytes(self._make_3mf_bytes("KeepMe"))
        self.env.mod.rebuild_index()
        code, res = self.env.req("DELETE", "/api/master/KeepMe.3mf")
        self.assertEqual(code, 200, res)
        self.assertEqual(res.get("status"), "trashed", res)
        self.assertFalse(f.exists())
        trash_dir = self.env.projects / ".trash"
        self.assertTrue(trash_dir.is_dir())
        trashed = list(trash_dir.glob("*KeepMe.3mf"))
        self.assertEqual(len(trashed), 1, list(trash_dir.iterdir()))
        # Retention prune removes files older than 30 days
        old_ts = time.time() - (31 * 86400)
        os.utime(trashed[0], (old_ts, old_ts))
        removed = self.env.mod._prune_trash(30)
        self.assertEqual(removed, 1)
        self.assertFalse(trashed[0].exists())


class TestCommit6QueueAndTimeline(unittest.TestCase):
    def _load(self, name, rel):
        spec = importlib.util.spec_from_file_location(name, ROOT / rel)
        mod = importlib.util.module_from_spec(spec)
        sys.modules[name] = mod
        spec.loader.exec_module(mod)
        return mod

    def test_end17_corrupt_queue_and_links_are_quarantined(self):
        """END-17: Corrupt print_queue.json / links.json are backed up to .corrupt-* before overwriting."""
        qs = self._load("qs_p5", "vault/queue_store.py")
        qm = self._load("qm_p5", "ha-config/queue_manager.py")
        with tempfile.TemporaryDirectory() as td:
            tdp = pathlib.Path(td)
            qf = tdp / "print_queue.json"
            qf.write_text("{broken json!!!", encoding="utf-8")
            atomic = lambda p, s: p.write_text(s, encoding="utf-8")
            code, res = qs.mutate_queue_data(tdp, lambda _: contextlib.nullcontext(), atomic, "add", {"name": "NewJob"})
            self.assertEqual(code, 200, res)
            backups = list(tdp.glob("print_queue.corrupt-*.json"))
            self.assertEqual(len(backups), 1, list(tdp.iterdir()))
            self.assertEqual(backups[0].read_text(encoding="utf-8"), "{broken json!!!")

            # Same guarantee in queue_manager.py
            td2 = pathlib.Path(td) / "qm"
            td2.mkdir()
            qf2 = td2 / "print_queue.json"
            qf2.write_text("{not valid", encoding="utf-8")
            orig_dir, orig_file = qm.WWW_DIR, qm.QUEUE_FILE
            try:
                qm.WWW_DIR, qm.QUEUE_FILE = td2, qf2
                data = qm._load_queue()
                self.assertEqual(data["items"], [])
                backups2 = list(td2.glob("print_queue.corrupt-*.json"))
                self.assertEqual(len(backups2), 1, list(td2.iterdir()))
            finally:
                qm.WWW_DIR, qm.QUEUE_FILE = orig_dir, orig_file

            # And vault links.json
            env = _VaultTestEnv()
            try:
                env.mod.LINKS_DB_PATH.write_text("{bad links", encoding="utf-8")
                with env.mod._edit_links_db() as db:
                    db["links"]["1"] = ["Part.3mf"]
                l_backups = list(env.projects.glob("links.corrupt-*.json"))
                self.assertEqual(len(l_backups), 1, list(env.projects.iterdir()))
                self.assertEqual(l_backups[0].read_text(encoding="utf-8"), "{bad links")
            finally:
                env.close()

    def test_vault19_queue_move_respects_printer_filter_and_done_boundary(self):
        """VAULT-19: Up with X2D filter skips hidden Ender item; down never crosses into done."""
        qs = self._load("qs_p5_move", "vault/queue_store.py")
        with tempfile.TemporaryDirectory() as td:
            tdp = pathlib.Path(td)
            qf = tdp / "print_queue.json"
            items = [
                {"id": "x1", "printer_id": "x2d", "status": "queued", "name": "X1"},
                {"id": "e1", "printer_id": "ender_s1_plus", "status": "queued", "name": "E1"},
                {"id": "x2", "printer_id": "x2d", "status": "queued", "name": "X2"},
                {"id": "d1", "printer_id": "x2d", "status": "done", "name": "D1"},
            ]
            qf.write_text(json.dumps({"items": items, "updated_ms": 1}), encoding="utf-8")
            atomic = lambda p, s: p.write_text(s, encoding="utf-8")

            # Move x2 UP while filtered to x2d -> must jump over e1 to swap with x1
            code, res = qs.mutate_queue_data(tdp, lambda _: contextlib.nullcontext(), atomic, "move", {"id": "x2", "dir": -1, "printer_id": "x2d"})
            self.assertEqual(code, 200, res)
            ids = [x["id"] for x in res["queue"]["items"]]
            self.assertLess(ids.index("x2"), ids.index("x1"), ids)

            # Move last queued item (x1) DOWN -> must NOT cross below done item d1
            code2, res2 = qs.mutate_queue_data(tdp, lambda _: contextlib.nullcontext(), atomic, "move", {"id": "x1", "dir": 1, "printer_id": "x2d"})
            self.assertEqual(code2, 200, res2)
            ids2 = [x["id"] for x in res2["queue"]["items"]]
            self.assertLess(ids2.index("x1"), ids2.index("d1"), ids2)

            # Also exercise ha-config/queue_manager.py move CLI with printer_id filter
            qm = self._load("qm_p5_move", "ha-config/queue_manager.py")
            td_qm = pathlib.Path(td) / "qm_mv"
            td_qm.mkdir()
            qf_qm = td_qm / "print_queue.json"
            qf_qm.write_text(json.dumps({"items": items, "updated_ms": 1}), encoding="utf-8")
            orig_dir, orig_file, orig_argv, orig_pub = qm.WWW_DIR, qm.QUEUE_FILE, sys.argv, qm._refresh_ha_sensor
            try:
                qm.WWW_DIR, qm.QUEUE_FILE = td_qm, qf_qm
                qm._refresh_ha_sensor = lambda: None
                sys.argv = ["queue_manager.py", "move", json.dumps({"id": "x2", "dir": -1, "printer_id": "x2d"})]
                qm.main()
                qm_ids = [x["id"] for x in json.loads(qf_qm.read_text(encoding="utf-8"))["items"]]
                self.assertLess(qm_ids.index("x2"), qm_ids.index("x1"), qm_ids)
            finally:
                qm.WWW_DIR, qm.QUEUE_FILE, sys.argv, qm._refresh_ha_sensor = orig_dir, orig_file, orig_argv, orig_pub

    def test_vault14_fetch_prints_holds_timeline_lock_across_db_read(self):
        """VAULT-14: fetch_prints acquires _timeline_lock BEFORE reading prints.db."""
        ss = self._load("ss_p5", "ha-config/stack_stats.py")
        events = []
        orig_lock = ss._timeline_lock
        orig_connect = ss.sqlite3.connect

        @contextlib.contextmanager
        def _spy_lock(www_dir):
            events.append("lock_enter")
            with orig_lock(www_dir):
                yield
            events.append("lock_exit")

        def _spy_connect(*args, **kwargs):
            events.append("db_connect")
            return orig_connect(*args, **kwargs)

        with tempfile.TemporaryDirectory() as td:
            tdp = pathlib.Path(td)
            (tdp / "www").mkdir()
            dbp = tdp / "prints.db"
            _init_temp_db(dbp)
            orig_cfg = ss.CONFIG_DIR
            orig_db_env = os.environ.get("PRINTS_DB_PATH")
            os.environ["PRINTS_DB_PATH"] = str(dbp)
            ss.CONFIG_DIR = tdp
            ss._timeline_lock = _spy_lock
            ss.sqlite3.connect = _spy_connect
            try:
                ss.fetch_prints({"SPOOLMAN_URL": "http://127.0.0.1:1"})
            finally:
                ss.CONFIG_DIR = orig_cfg
                ss._timeline_lock = orig_lock
                ss.sqlite3.connect = orig_connect
                if orig_db_env is None:
                    os.environ.pop("PRINTS_DB_PATH", None)
                else:
                    os.environ["PRINTS_DB_PATH"] = orig_db_env

        self.assertIn("lock_enter", events, events)
        self.assertIn("db_connect", events, events)
        self.assertLess(events.index("lock_enter"), events.index("db_connect"), events)

if __name__ == "__main__":
    unittest.main()
