#!/usr/bin/env python3
"""End-to-end behavioural tests for Phase 3 print capture reliability (X2D & Ender).

Uses real local HTTP servers (fake HA + fake Spoolman), temp SQLite DBs, and a
lightweight HA state-trigger simulator for automations.yaml. Never touches live
printers or production prints.db.
"""
import contextlib
import datetime
import http.server
import io
import json
import pathlib
import sqlite3
import sys
import tempfile
import threading
import time
import unittest
import unittest.mock
import zipfile

import yaml

ROOT = pathlib.Path(__file__).resolve().parent.parent
HA_DIR = ROOT / "ha-config"
if str(HA_DIR) not in sys.path:
    sys.path.insert(0, str(HA_DIR))

import log_print  # noqa: E402
import prints_schema  # noqa: E402
import remote_triage  # noqa: E402


PRINTER = "x2d_00m00a000000000"


def _matching_triggers(automations, entity_id, old_state, new_state):
    """Return list of (automation_id, trigger_id) matching an HA state transition."""
    hits = []
    for auto in automations:
        aid = auto.get("id", "")
        trigs = auto.get("trigger") or auto.get("triggers") or []
        if isinstance(trigs, dict):
            trigs = [trigs]
        for trig in trigs:
            if (trig.get("platform") or trig.get("trigger")) != "state":
                continue
            eids = trig.get("entity_id")
            if isinstance(eids, str):
                eids = [eids]
            if entity_id not in (eids or []):
                continue
            if "from" in trig:
                vals = trig["from"] if isinstance(trig["from"], list) else [trig["from"]]
                if old_state not in vals:
                    continue
            if "not_from" in trig:
                vals = trig["not_from"] if isinstance(trig["not_from"], list) else [trig["not_from"]]
                if old_state in vals:
                    continue
            if "to" in trig:
                vals = trig["to"] if isinstance(trig["to"], list) else [trig["to"]]
                if new_state not in vals:
                    continue
            if "not_to" in trig:
                vals = trig["not_to"] if isinstance(trig["not_to"], list) else [trig["not_to"]]
                if new_state in vals:
                    continue
            hits.append((aid, trig.get("id")))
    return hits


def _make_fake_ha_state(
    *,
    task="Test Widget",
    status="finish",
    start_ts=None,
    end_ts=None,
    weight=42.5,
    progress=100,
    gcode_file="/data/Metadata/plate_1.gcode",
    gcode_dl="",
    print_type="cloud",
    active_nozzle="left",
    print_error_state="off",
    print_error_attrs=None,
    hms_state="off",
    hms_attrs=None,
    print_weight_attrs=None,
    ams_mapping=None,
    active_tray_index=0,
    active_ams_index=0,
    camera_switch="on",
    light_state="on",
    extra_states=None,
):
    now = time.time()
    tz = datetime.timezone.utc
    start_iso = (
        datetime.datetime.fromtimestamp(start_ts, tz=tz).isoformat()
        if start_ts is not None
        else "unknown"
    )
    end_iso = (
        datetime.datetime.fromtimestamp(end_ts, tz=tz).isoformat()
        if end_ts is not None
        else "unknown"
    )
    items = [
        {"entity_id": f"sensor.{PRINTER}_print_status", "state": status, "attributes": {}},
        {
            "entity_id": f"sensor.{PRINTER}_task_name",
            "state": task,
            "attributes": {"ams_mapping": ams_mapping} if ams_mapping is not None else {},
        },
        {"entity_id": f"sensor.{PRINTER}_start_time", "state": start_iso, "attributes": {}},
        {"entity_id": f"sensor.{PRINTER}_end_time", "state": end_iso, "attributes": {}},
        {
            "entity_id": f"sensor.{PRINTER}_print_weight",
            "state": str(weight),
            "attributes": print_weight_attrs or {},
        },
        {"entity_id": f"sensor.{PRINTER}_print_progress", "state": str(progress), "attributes": {}},
        {"entity_id": f"sensor.{PRINTER}_gcode_filename", "state": gcode_file, "attributes": {}},
        {"entity_id": f"sensor.{PRINTER}_gcode_file_downloaded", "state": gcode_dl, "attributes": {}},
        {"entity_id": f"sensor.{PRINTER}_print_type", "state": print_type, "attributes": {}},
        {"entity_id": f"sensor.{PRINTER}_active_nozzle", "state": active_nozzle, "attributes": {}},
        {
            "entity_id": f"sensor.{PRINTER}_active_tray",
            "state": "PLA",
            "attributes": {"ams_index": active_ams_index, "tray_index": active_tray_index},
        },
        {
            "entity_id": f"binary_sensor.{PRINTER}_print_error",
            "state": print_error_state,
            "attributes": print_error_attrs or {},
        },
        {
            "entity_id": f"binary_sensor.{PRINTER}_hms_errors",
            "state": hms_state,
            "attributes": hms_attrs or {"Count": 0},
        },
        {"entity_id": f"light.{PRINTER}_chamber_light", "state": light_state, "attributes": {}},
        {"entity_id": f"switch.{PRINTER}_camera", "state": camera_switch, "attributes": {}},
        {"entity_id": f"sensor.{PRINTER}_print_bed_type", "state": "textured_plate", "attributes": {}},
        {"entity_id": "input_select.x2d_left_nozzle", "state": "Bambu 0.4mm Hardened (Stock #1)", "attributes": {}},
        {"entity_id": "input_select.x2d_right_nozzle", "state": "Bambu 0.4mm Hardened (Stock #2)", "attributes": {}},
        {"entity_id": "sensor.spoolman_inventory_stats", "state": "2", "attributes": {"low_spools": []}},
    ]
    if extra_states:
        by_id = {x["entity_id"]: x for x in items}
        for obj in extra_states:
            by_id[obj["entity_id"]] = obj
        items = list(by_id.values())
    _ = now
    return items


class FakeStackServer:
    """Runs fake HA and fake Spoolman HTTP servers on localhost ephemeral ports."""

    def __init__(self, states=None, spools=None):
        self.states = states or []
        self.spools = spools or []
        self.posts = []
        self.spool_uses = []
        self.ha_get_failures_left = 0
        self.camera_bytes = b"\xff\xd8\xff" + b"0" * 600
        self.camera_delay_s = 0.0
        self.camera_status = 200
        self.spool_fetch_hook = None
        parent = self

        class HAHandler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                if self.path == "/api/states":
                    if parent.ha_get_failures_left > 0:
                        parent.ha_get_failures_left -= 1
                        self.send_response(503)
                        self.end_headers()
                        self.wfile.write(b"busy")
                        return
                    body = json.dumps(parent.states).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
                if self.path.startswith("/api/camera_proxy/"):
                    if parent.camera_delay_s > 0:
                        time.sleep(parent.camera_delay_s)
                    if parent.camera_status != 200:
                        self.send_response(parent.camera_status)
                        self.end_headers()
                        return
                    self.send_response(200)
                    self.send_header("Content-Type", "image/jpeg")
                    self.send_header("Content-Length", str(len(parent.camera_bytes)))
                    self.end_headers()
                    self.wfile.write(parent.camera_bytes)
                    return
                self.send_response(404)
                self.end_headers()

            def do_POST(self):
                length = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(length) if length else b"{}"
                try:
                    payload = json.loads(raw.decode("utf-8"))
                except ValueError:
                    payload = {}
                parent.posts.append((self.path, payload))
                body = b"[]"
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        class SpoolmanHandler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                if self.path.startswith("/api/v1/spool"):
                    if parent.spool_fetch_hook:
                        parent.spool_fetch_hook()
                    body = json.dumps(parent.spools).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
                self.send_response(404)
                self.end_headers()

            def do_PUT(self):
                length = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(length) if length else b"{}"
                payload = json.loads(raw.decode("utf-8"))
                parent.spool_uses.append((self.path, payload))
                body = json.dumps({"ok": True}).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        self.ha_server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), HAHandler)
        self.spool_server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), SpoolmanHandler)
        self.ha_url = f"http://127.0.0.1:{self.ha_server.server_address[1]}"
        self.spool_url = f"http://127.0.0.1:{self.spool_server.server_address[1]}"
        self._threads = [
            threading.Thread(target=self.ha_server.serve_forever, daemon=True),
            threading.Thread(target=self.spool_server.serve_forever, daemon=True),
        ]

    def __enter__(self):
        for t in self._threads:
            t.start()
        return self

    def __exit__(self, *args):
        self.ha_server.shutdown()
        self.ha_server.server_close()
        self.spool_server.shutdown()
        self.spool_server.server_close()


def _spool(sid, tray_num=1, material="PLA", color="00AE42", remaining=500.0, price=20.0, weight=1000.0, active_tray=None):
    extra = {}
    if active_tray is not None:
        extra["active_tray"] = json.dumps(active_tray)
    elif tray_num is not None:
        extra["active_tray"] = json.dumps(f"sensor.{PRINTER}_ams_1_tray_{tray_num}")
    return {
        "id": sid,
        "location": f"AMS 1 Tray {tray_num}" if tray_num else "",
        "remaining_weight": remaining,
        "initial_weight": weight,
        "archived": False,
        "price": price,
        "extra": extra,
        "filament": {
            "id": sid + 100,
            "name": f"Test {material} #{sid}",
            "material": material,
            "color_hex": color,
            "weight": weight,
            "price": price,
            "vendor": {"name": "Bambu"},
            "extra": {},
        },
    }


def _make_3mf_bytes(slice_info_xml: str, project_settings: dict | None = None) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("Metadata/slice_info.config", slice_info_xml)
        zf.writestr("Metadata/project_settings.config", json.dumps(project_settings or {"print_settings_id": "0.20mm Standard"}))
    return buf.getvalue()


class Phase3CaptureTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.tmp.name)
        self.db_path = self.root / "prints.db"
        self.snap_dir = self.root / "snapshots"
        self.cfg_dir = self.root / "config"
        self.cfg_dir.mkdir(parents=True, exist_ok=True)
        self.marker = self.cfg_dir / ".last_print_start"
        self.dedup = self.cfg_dir / ".last_logged_print.json"
        self.automations = yaml.safe_load((HA_DIR / "automations.yaml").read_text(encoding="utf-8"))
        self.discord_calls = []

    def tearDown(self):
        self.tmp.cleanup()

    def _run_log_print(self, server: FakeStackServer, argv: list[str], extra_patches=None, raw_3mf=None):
        fake_discord = unittest.mock.MagicMock()

        def _send(record, **kwargs):
            self.discord_calls.append((dict(record), kwargs))
            return True, "ok"

        fake_discord.send_print_notification.side_effect = _send
        env = dict(log_print.ENV)
        env["SPOOLMAN_URL"] = server.spool_url
        real_urlopen = log_print.urllib.request.urlopen

        def _guarded_urlopen(req, *args, **kwargs):
            url = req.full_url if hasattr(req, "full_url") else str(req)
            if ":8124/" in url:
                return io.BytesIO(b"{}")
            return real_urlopen(req, *args, **kwargs)

        patches = [
            unittest.mock.patch.object(log_print.urllib.request, "urlopen", side_effect=_guarded_urlopen),
            unittest.mock.patch.object(log_print, "HA_URL", server.ha_url),
            unittest.mock.patch.object(log_print, "HA_TOKEN", "test-token"),
            unittest.mock.patch.object(log_print, "CONFIG_DIR", self.cfg_dir),
            unittest.mock.patch.object(log_print, "SNAPSHOT_DIR", self.snap_dir),
            unittest.mock.patch.object(log_print, "START_MARKER", self.marker),
            unittest.mock.patch.object(log_print, "DEDUP_FILE", self.dedup),
            unittest.mock.patch.object(log_print, "ENV", env),
            unittest.mock.patch.object(log_print, "_resolve_prints_db", return_value=self.db_path),
            unittest.mock.patch.object(sys, "argv", ["log_print.py"] + argv),
            unittest.mock.patch.dict(sys.modules, {"notify_discord": fake_discord}),
            unittest.mock.patch.object(log_print, "fetch_latest_3mf", return_value=raw_3mf),
        ]
        if extra_patches:
            patches.extend(extra_patches)
        with contextlib.ExitStack() as stack:
            for p in patches:
                stack.enter_context(p)
            log_print.main()

    def test_cap2_mid_print_blip_does_not_fire_mark_start_automation(self):
        eid = f"sensor.{PRINTER}_print_status"
        for bad_from in ("unavailable", "offline", "unknown", "pause", "paused"):
            hits = [aid for aid, _ in _matching_triggers(self.automations, eid, bad_from, "running")]
            self.assertNotIn("x2d_mark_print_start", hits, f"{bad_from}->running must not reset start marker")
        for good_from in ("idle", "prepare", "finish", "failed"):
            hits = [aid for aid, _ in _matching_triggers(self.automations, eid, good_from, "running")]
            self.assertIn("x2d_mark_print_start", hits, f"{good_from}->running must fire start marker")

    def test_cap2_main_preserves_5h_duration_and_pause_link_after_blip(self):
        now = time.time()
        real_start = now - 5 * 3600
        blip_marker = now - 20 * 60
        self.marker.write_text(str(blip_marker))

        # Seed a pause row with the real run key (taken before the blip)
        with contextlib.closing(sqlite3.connect(str(self.db_path))) as con:
            prints_schema.ensure_schema(con)
            real_run_key = f"run:{int(round(real_start))}:Long_Print"
            pause_iso = datetime.datetime.fromtimestamp(real_start + 3600, tz=log_print.LOCAL_TZ).isoformat(timespec="seconds")
            remote_triage.open_pause(
                con,
                {"task": "Long Print", "progress": 20.0, "layer": 40, "total_layers": 200, "active_tray": "tray_1"},
                real_run_key,
                "",
                "",
                now_iso=pause_iso,
            )
            remote_triage.close_open_pauses(
                con,
                real_run_key,
                end_reason="resumed",
                now_iso=datetime.datetime.fromtimestamp(real_start + 3900, tz=log_print.LOCAL_TZ).isoformat(timespec="seconds"),
            )

        states = _make_fake_ha_state(task="Long Print", status="finish", start_ts=real_start, end_ts=now, weight=50.0)
        with FakeStackServer(states=states, spools=[_spool(1)]) as srv:
            self._run_log_print(srv, ["Success"])

        with contextlib.closing(sqlite3.connect(str(self.db_path))) as con:
            row = con.execute("SELECT id, duration, started_at, run_key FROM prints").fetchone()
            self.assertIsNotNone(row)
            pid, dur, _, rk = row
            self.assertTrue(dur.startswith("5h"), f"Expected ~5h duration after blip, got {dur!r} (rk={rk})")
            linked = con.execute("SELECT print_id FROM print_pauses").fetchone()[0]
            self.assertEqual(linked, pid, "Earlier pause must remain linked to the 5h print")

    def test_cap2_stale_sensor_start_before_last_logged_print_is_ignored(self):
        now = time.time()
        # Previous print ran 6h ago -> ended 5h ago
        prev_start = now - 6 * 3600
        prev_end = now - 5 * 3600
        with contextlib.closing(sqlite3.connect(str(self.db_path))) as con:
            prints_schema.ensure_schema(con)
            con.execute(
                "INSERT INTO prints (print_name, status, started_at, finished_at, printer_id) VALUES (?,?,?,?,?)",
                (
                    "Prev Print",
                    "Success",
                    datetime.datetime.fromtimestamp(prev_start, tz=log_print.LOCAL_TZ).isoformat(timespec="seconds"),
                    datetime.datetime.fromtimestamp(prev_end, tz=log_print.LOCAL_TZ).isoformat(timespec="seconds"),
                    "x2d",
                ),
            )
            con.commit()

        # New print really started 30m ago (marker matches), but sensor_start_time is stuck on Prev Print
        new_marker = now - 30 * 60
        self.marker.write_text(str(new_marker))
        states = _make_fake_ha_state(task="New Print", status="finish", start_ts=prev_start, end_ts=now, weight=10.0)
        with FakeStackServer(states=states, spools=[_spool(1)]) as srv:
            self._run_log_print(srv, ["Success"])

        with contextlib.closing(sqlite3.connect(str(self.db_path))) as con:
            dur = con.execute("SELECT duration FROM prints WHERE print_name = ?", ("New Print",)).fetchone()[0]
            self.assertIn("30m", dur, f"Stale sensor_start must be ignored; got {dur!r}")

    def test_cap1_start_creates_print_run_and_reconcile_recovers_missed_finish(self):
        now = time.time()
        start_ts = now - 3600
        states_running = _make_fake_ha_state(
            task="Outage Print",
            status="running",
            start_ts=start_ts,
            weight=30.0,
            progress=10,
            gcode_file="/data/Metadata/plate_2.gcode",
            ams_mapping=[{"ams": 0, "tray": 0}],
        )
        with FakeStackServer(states=states_running, spools=[_spool(1, tray_num=1)]) as srv:
            self._run_log_print(srv, ["start"])
            # Mid-print blip calling start again must NOT overwrite start_ts
            states_later = _make_fake_ha_state(
                task="Outage Print",
                status="running",
                start_ts=now - 120,
                weight=30.0,
                progress=80,
                gcode_file="/data/Metadata/plate_2.gcode",
                ams_mapping=[{"ams": 0, "tray": 0}],
            )
            srv.states = states_later
            self._run_log_print(srv, ["start"])

            with contextlib.closing(sqlite3.connect(str(self.db_path))) as con:
                runs = con.execute("SELECT task_name, status, plate_index, start_ts, spool_snapshot FROM print_runs").fetchall()
                self.assertEqual(len(runs), 1)
                self.assertEqual(runs[0][0], "Outage Print")
                self.assertEqual(runs[0][1], "active")
                self.assertEqual(runs[0][2], 2)
                self.assertAlmostEqual(runs[0][3], start_ts, delta=5.0)
                snaps = json.loads(runs[0][4])
                self.assertGreaterEqual(len(snaps), 1)

            # Now simulate running -> unavailable -> finish (missed end event)
            srv.states = _make_fake_ha_state(
                task="Outage Print",
                status="finish",
                start_ts=start_ts,
                end_ts=now - 60,
                weight=30.0,
                progress=100,
                gcode_file="/data/Metadata/plate_2.gcode",
                ams_mapping=[{"ams": 0, "tray": 0}],
            )
            self._run_log_print(srv, ["reconcile"])
            # Re-running reconcile must NOT duplicate
            self._run_log_print(srv, ["reconcile"])

            bed_calls = [p for path, p in srv.posts if path == "/api/services/input_boolean/turn_on" and p.get("entity_id") == "input_boolean.x2d_bed_occupied"]
            self.assertGreaterEqual(len(bed_calls), 1, "reconcile must set x2d_bed_occupied ON")

        with contextlib.closing(sqlite3.connect(str(self.db_path))) as con:
            rows = con.execute("SELECT print_name, status, notes FROM prints").fetchall()
            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0][0], "Outage Print")
            self.assertEqual(rows[0][1], "Success")
            self.assertIn("Needs review:", rows[0][2])
            rstat, rrev = con.execute("SELECT status, needs_review FROM print_runs").fetchone()
            self.assertEqual(rstat, "recovered")
            self.assertEqual(rrev, 1)

    def test_cap1_reconcile_offline_to_idle_power_cut(self):
        now = time.time()
        start_ts = now - 1800
        with FakeStackServer(
            states=_make_fake_ha_state(task="Power Cut Job", status="running", start_ts=start_ts, progress=45),
            spools=[_spool(1)],
        ) as srv:
            self._run_log_print(srv, ["start"])
            srv.states = _make_fake_ha_state(task="Power Cut Job", status="idle", start_ts=None, end_ts=None, progress=0)
            self._run_log_print(srv, ["reconcile"])

        with contextlib.closing(sqlite3.connect(str(self.db_path))) as con:
            row = con.execute("SELECT print_name, status, notes FROM prints").fetchone()
            self.assertIsNotNone(row)
            self.assertEqual(row[0], "Power Cut Job")
            self.assertEqual(row[1], "Failed")
            self.assertIn("Needs review:", row[2])

    def test_cap1_retries_ha_states_and_sqlite_locked(self):
        now = time.time()
        states = _make_fake_ha_state(task="Retry Job", status="finish", start_ts=now - 600, end_ts=now, weight=12.0)
        real_insert = log_print._insert_sqlite_print
        attempts = {"n": 0}

        def _flaky_insert(*args, **kwargs):
            attempts["n"] += 1
            if attempts["n"] <= 2:
                raise sqlite3.OperationalError("database is locked")
            return real_insert(*args, **kwargs)

        with FakeStackServer(states=states, spools=[_spool(1)]) as srv:
            srv.ha_get_failures_left = 2
            with unittest.mock.patch.object(log_print, "time") as mock_time:
                mock_time.time.side_effect = time.time
                mock_time.monotonic.side_effect = time.monotonic
                mock_time.sleep.return_value = None
                self._run_log_print(
                    srv,
                    ["Success"],
                    extra_patches=[unittest.mock.patch.object(log_print, "_insert_sqlite_print", side_effect=_flaky_insert)],
                )

        self.assertEqual(attempts["n"], 3)
        with contextlib.closing(sqlite3.connect(str(self.db_path))) as con:
            cnt = con.execute("SELECT count(*) FROM prints WHERE print_name = ?", ("Retry Job",)).fetchone()[0]
            self.assertEqual(cnt, 1)

    def test_cap6_bed_occupied_at_start_and_reconcile_triggers(self):
        eid = f"sensor.{PRINTER}_print_status"
        hits_start = [aid for aid, _ in _matching_triggers(self.automations, eid, "idle", "running")]
        self.assertIn("x2d_bed_occupied_on_finish", hits_start, "bed occupied flag must turn ON at print start")
        for src in ("unavailable", "unknown", "offline"):
            for dst in ("finish", "failed", "idle"):
                hits = [aid for aid, _ in _matching_triggers(self.automations, eid, src, dst)]
                self.assertIn("x2d_reconcile_prints", hits, f"{src}->{dst} must trigger x2d_reconcile_prints")
        reconcile = next((a for a in self.automations if a.get("id") == "x2d_reconcile_prints"), None)
        self.assertIsNotNone(reconcile)
        trigs = reconcile.get("trigger") or []
        self.assertTrue(any(t.get("platform") == "homeassistant" and t.get("event") == "start" for t in trigs))
        self.assertTrue(any(t.get("platform") == "time_pattern" for t in trigs))

    def test_cap12_concurrent_schema_upgrade_is_serialized(self):
        # Seed a v3 DB (pre run_key/print_spools/print_runs) and upgrade concurrently on two threads
        with contextlib.closing(sqlite3.connect(str(self.db_path))) as con:
            prints_schema._mig_1(con)
            prints_schema._mig_2(con)
            prints_schema._mig_3(con)
            con.execute("PRAGMA user_version = 3")
            con.commit()

        errors = []
        barrier = threading.Barrier(2)

        def _worker():
            with contextlib.closing(sqlite3.connect(str(self.db_path), timeout=15)) as con:
                barrier.wait()
                try:
                    prints_schema.ensure_schema(con)
                except Exception as exc:
                    errors.append(exc)

        t1 = threading.Thread(target=_worker)
        t2 = threading.Thread(target=_worker)
        t1.start()
        t2.start()
        t1.join()
        t2.join()
        self.assertEqual(errors, [], f"Concurrent schema upgrade raised: {errors}")
        with contextlib.closing(sqlite3.connect(str(self.db_path))) as con:
            uv = con.execute("PRAGMA user_version").fetchone()[0]
            self.assertEqual(uv, prints_schema.LATEST_VERSION)

    def test_cap13_prepare_cancel_triggers_and_stale_marker_not_24h(self):
        eid = f"sensor.{PRINTER}_print_status"
        hits_cancel = [aid for aid, tid in _matching_triggers(self.automations, eid, "prepare", "idle") if tid == "cancelled"]
        self.assertIn("x2d_log_print_outcome", hits_cancel, "prepare->idle must fire cancelled trigger")
        hits_prep = [aid for aid, _ in _matching_triggers(self.automations, eid, "idle", "prepare")]
        self.assertIn("x2d_mark_print_start", hits_prep, "idle->prepare must record print start")

        now = time.time()
        # Previous print ran 24h ago and finished 23h ago; marker & sensor_start are stale from it
        prev_start = now - 86400
        prev_end = now - 23 * 3600
        with contextlib.closing(sqlite3.connect(str(self.db_path))) as con:
            prints_schema.ensure_schema(con)
            con.execute(
                "INSERT INTO prints (print_name, status, started_at, finished_at, printer_id) VALUES (?,?,?,?,?)",
                (
                    "Yesterday Print",
                    "Success",
                    datetime.datetime.fromtimestamp(prev_start, tz=log_print.LOCAL_TZ).isoformat(timespec="seconds"),
                    datetime.datetime.fromtimestamp(prev_end, tz=log_print.LOCAL_TZ).isoformat(timespec="seconds"),
                    "x2d",
                ),
            )
            con.commit()
        self.marker.write_text(str(prev_start))
        states = _make_fake_ha_state(task="Aborted Prep", status="idle", start_ts=prev_start, end_ts=None, weight=0.0, progress=0)
        with FakeStackServer(states=states, spools=[_spool(1)]) as srv:
            self._run_log_print(srv, ["Cancelled"])
        with contextlib.closing(sqlite3.connect(str(self.db_path))) as con:
            dur = con.execute("SELECT duration FROM prints WHERE print_name = ?", ("Aborted Prep",)).fetchone()[0]
            self.assertNotIn("24h", dur, f"Stale marker must not produce 24h duration, got {dur!r}")

    def test_cap14_force_keeps_run_key_updates_existing_and_skips_deduct(self):
        now = time.time()
        start_ts = now - 1200
        slice_xml = (
            "<config><plate>"
            "<metadata key=\"index\" value=\"1\"/>"
            "<metadata key=\"weight\" value=\"20.0\"/>"
            "<filament id=\"1\" group_id=\"0\" used_g=\"20.0\"/>"
            "<nozzle id=\"0\" extruder_id=\"1\"/>"
            "</plate></config>"
        )
        raw_3mf = _make_3mf_bytes(slice_xml)
        states = _make_fake_ha_state(
            task="Force Reprint",
            status="finish",
            start_ts=start_ts,
            end_ts=now,
            weight=0.0,
            progress=100,
            ams_mapping=[{"ams": 0, "tray": 0}],
        )
        with FakeStackServer(states=states, spools=[_spool(1, tray_num=1)]) as srv:
            self._run_log_print(srv, ["Success"], raw_3mf=raw_3mf)
            self.assertEqual(len(srv.spool_uses), 1)
            self._run_log_print(srv, ["--force", "Success"], raw_3mf=raw_3mf)
            self.assertEqual(len(srv.spool_uses), 1, "--force must not double-deduct without --deduct")

        with contextlib.closing(sqlite3.connect(str(self.db_path))) as con:
            rows = con.execute("SELECT id, run_key FROM prints WHERE print_name = ?", ("Force Reprint",)).fetchall()
            self.assertEqual(len(rows), 1, f"--force must not insert duplicate row: {rows}")
            self.assertTrue(rows[0][1].startswith("run:"), "--force must preserve run_key")

    def test_c5_enrichment_does_not_overwrite_user_edit(self):
        now = time.time()
        states = _make_fake_ha_state(task="Quick Edit", status="finish", start_ts=now - 600, end_ts=now, weight=100.0)
        real_update = log_print._update_sqlite_enrichment

        def _edit_then_enrich(print_id, record, cover_bytes, snap_file, spool_rows, *args, **kwargs):
            # Simulate user editing weight & notes in Print Log while camera/3MF ran
            later_iso = (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(seconds=30)).isoformat(timespec="seconds")
            with contextlib.closing(sqlite3.connect(str(self.db_path))) as con:
                con.execute(
                    "UPDATE prints SET filament_weight_g = 60.0, notes = 'User fixed weight', updated_at = ? WHERE id = ?",
                    (later_iso, print_id),
                )
                con.commit()
            return real_update(print_id, record, cover_bytes, snap_file, spool_rows, *args, **kwargs)

        with FakeStackServer(states=states, spools=[_spool(1)]) as srv:
            self._run_log_print(
                srv,
                ["Success"],
                extra_patches=[unittest.mock.patch.object(log_print, "_update_sqlite_enrichment", side_effect=_edit_then_enrich)],
            )

        with contextlib.closing(sqlite3.connect(str(self.db_path))) as con:
            w, notes = con.execute("SELECT filament_weight_g, notes FROM prints WHERE print_name = ?", ("Quick Edit",)).fetchone()
            self.assertEqual(w, 60.0, "Enrichment must not overwrite user-edited weight")
            self.assertEqual(notes, "User fixed weight", "Enrichment must not overwrite user-edited notes")

    def test_cap3_multi_plate_uses_printed_plate_and_normalizes_weights(self):
        xml_3plates = (
            "<config>"
            "<plate><metadata key=\"index\" value=\"1\"/><metadata key=\"weight\" value=\"20.0\"/>"
            "<filament id=\"1\" group_id=\"0\" used_g=\"20.0\"/><nozzle id=\"0\" extruder_id=\"1\"/></plate>"
            "<plate><metadata key=\"index\" value=\"2\"/><metadata key=\"weight\" value=\"30.0\"/>"
            "<filament id=\"1\" group_id=\"0\" used_g=\"30.0\"/><nozzle id=\"0\" extruder_id=\"1\"/></plate>"
            "<plate><metadata key=\"index\" value=\"3\"/><metadata key=\"weight\" value=\"50.0\"/>"
            "<filament id=\"1\" group_id=\"0\" used_g=\"50.0\"/><nozzle id=\"0\" extruder_id=\"1\"/></plate>"
            "</config>"
        )
        raw_3mf = _make_3mf_bytes(xml_3plates)
        now = time.time()
        # Case A: 0g reprint of plate 1 -> row weight 20g, Spoolman deducted 20g (NOT 100g)
        states_0g = _make_fake_ha_state(
            task="Multi Plate Test",
            status="finish",
            start_ts=now - 600,
            end_ts=now,
            weight=0.0,
            gcode_file="/data/Metadata/plate_1.gcode",
            ams_mapping=[{"ams": 0, "tray": 0}],
        )
        with FakeStackServer(states=states_0g, spools=[_spool(1, tray_num=1)]) as srv:
            self._run_log_print(srv, ["Success"], raw_3mf=raw_3mf)
            self.assertEqual(len(srv.spool_uses), 1)
            self.assertAlmostEqual(srv.spool_uses[0][1]["use_weight"], 20.0, places=2)
        with contextlib.closing(sqlite3.connect(str(self.db_path))) as con:
            w, lw = con.execute("SELECT filament_weight_g, left_weight_g FROM prints WHERE print_name = ?", ("Multi Plate Test",)).fetchone()
            self.assertAlmostEqual(w, 20.0, places=2)
            self.assertAlmostEqual(lw, 20.0, places=2)

        # Case B: HA reports 20g, but file has 100g on plate 1 -> left_weight normalized to 20g
        xml_big = (
            "<config><plate><metadata key=\"index\" value=\"1\"/><metadata key=\"weight\" value=\"100.0\"/>"
            "<filament id=\"1\" group_id=\"0\" used_g=\"100.0\"/><nozzle id=\"0\" extruder_id=\"1\"/></plate></config>"
        )
        states_20g = _make_fake_ha_state(
            task="Normalized Test",
            status="finish",
            start_ts=now - 300,
            end_ts=now,
            weight=20.0,
            gcode_file="/data/Metadata/plate_1.gcode",
            ams_mapping=[{"ams": 0, "tray": 0}],
        )
        with FakeStackServer(states=states_20g, spools=[_spool(1, tray_num=1)]) as srv:
            self._run_log_print(srv, ["Success"], raw_3mf=_make_3mf_bytes(xml_big))
        with contextlib.closing(sqlite3.connect(str(self.db_path))) as con:
            w, lw = con.execute("SELECT filament_weight_g, left_weight_g FROM prints WHERE print_name = ?", ("Normalized Test",)).fetchone()
            self.assertAlmostEqual(w, 20.0, places=2)
            self.assertAlmostEqual(lw, 20.0, places=2)

    def test_cap4_exact_match_beats_newer_short_substring(self):
        arch_dir = self.cfg_dir / ".x2d-3mf-cache"
        arch_dir.mkdir(parents=True, exist_ok=True)
        good_xml = (
            "<config><plate><metadata key=\"index\" value=\"1\"/><metadata key=\"weight\" value=\"10.56\"/>"
            "<filament id=\"1\" group_id=\"0\" used_g=\"10.56\"/><nozzle id=\"0\" extruder_id=\"1\"/></plate></config>"
        )
        bad_xml = (
            "<config><plate><metadata key=\"index\" value=\"1\"/><metadata key=\"weight\" value=\"200.0\"/>"
            "<filament id=\"1\" group_id=\"0\" used_g=\"200.0\"/><nozzle id=\"0\" extruder_id=\"1\"/></plate></config>"
        )
        good_file = arch_dir / "Wrapping_Paper_Roll_Clip.gcode.3mf"
        bad_file = arch_dir / "Clip.gcode.3mf"
        good_file.write_bytes(_make_3mf_bytes(good_xml))
        bad_file.write_bytes(_make_3mf_bytes(bad_xml))
        now = time.time()
        # Make the unrelated short file NEWER than the exact file
        import os
        os.utime(good_file, (now - 3600, now - 3600))
        os.utime(bad_file, (now, now))
        with unittest.mock.patch.object(log_print, "CONFIG_DIR", self.cfg_dir), unittest.mock.patch.object(log_print, "SCRIPT_DIR", self.root):
            data = log_print.fetch_latest_3mf("Wrapping Paper Roll Clip", "/data/Metadata/plate_1.gcode", "Wrapping_Paper_Roll_Clip.gcode.3mf")
        self.assertIsNotNone(data)
        self.assertAlmostEqual(log_print.parse_slicer_metadata(data)[1], 10.56, places=2)

    def test_vcap1_multicolor_0g_reprint_uses_per_filament_grams(self):
        xml_2col = (
            "<config><plate><metadata key=\"index\" value=\"1\"/><metadata key=\"weight\" value=\"100.0\"/>"
            "<filament id=\"1\" group_id=\"0\" used_g=\"90.0\"/>"
            "<filament id=\"2\" group_id=\"0\" used_g=\"10.0\"/>"
            "<nozzle id=\"0\" extruder_id=\"1\"/></plate></config>"
        )
        now = time.time()
        states = _make_fake_ha_state(
            task="Two Colour Reprint",
            status="finish",
            start_ts=now - 1200,
            end_ts=now,
            weight=0.0,
            gcode_file="/data/Metadata/plate_1.gcode",
            ams_mapping=[{"ams": 0, "tray": 0}, {"ams": 0, "tray": 1}],
        )
        with FakeStackServer(states=states, spools=[_spool(1, tray_num=1), _spool(2, tray_num=2)]) as srv:
            self._run_log_print(srv, ["Success"], raw_3mf=_make_3mf_bytes(xml_2col))
            uses = {path: payload["use_weight"] for path, payload in srv.spool_uses}
            self.assertAlmostEqual(uses.get("/api/v1/spool/1/use", 0.0), 90.0, places=2)
            self.assertAlmostEqual(uses.get("/api/v1/spool/2/use", 0.0), 10.0, places=2)

    def test_cap8_unmapped_tray_keeps_null_spool_row_and_does_not_overcharge(self):
        now = time.time()
        states = _make_fake_ha_state(
            task="Unmapped Tray Print",
            status="finish",
            start_ts=now - 600,
            end_ts=now,
            weight=100.0,
            print_weight_attrs={"AMS 1 Tray 1": 10.0, "AMS 1 Tray 2": 90.0},
            ams_mapping=[{"ams": 0, "tray": 0}, {"ams": 0, "tray": 1}],
        )
        # Only tray 1 has a Spoolman spool; tray 2 is unmapped
        with FakeStackServer(states=states, spools=[_spool(1, tray_num=1)]) as srv:
            self._run_log_print(srv, ["Success"])
        with contextlib.closing(sqlite3.connect(str(self.db_path))) as con:
            ps_rows = con.execute("SELECT slot_key, spool_id, grams FROM print_spools ORDER BY seq ASC").fetchall()
            self.assertEqual(len(ps_rows), 2, f"Expected both mapped and unmapped rows, got {ps_rows}")
            self.assertEqual(ps_rows[0], ("tray_1", 1, 10.0))
            self.assertEqual(ps_rows[1], ("tray_2", None, 90.0))
            notes = con.execute("SELECT notes FROM prints WHERE print_name = ?", ("Unmapped Tray Print",)).fetchone()[0]
            self.assertIn("Needs review:", notes)

        # Also check 0g fallback only deducts 10g from spool #1 (not 100g)
        xml_2col = (
            "<config><plate><metadata key=\"index\" value=\"1\"/><metadata key=\"weight\" value=\"100.0\"/>"
            "<filament id=\"1\" group_id=\"0\" used_g=\"10.0\"/>"
            "<filament id=\"2\" group_id=\"0\" used_g=\"90.0\"/>"
            "<nozzle id=\"0\" extruder_id=\"1\"/></plate></config>"
        )
        states_0g = _make_fake_ha_state(
            task="Unmapped 0g Reprint",
            status="finish",
            start_ts=now - 300,
            end_ts=now,
            weight=0.0,
            ams_mapping=[{"ams": 0, "tray": 0}, {"ams": 0, "tray": 1}],
        )
        with FakeStackServer(states=states_0g, spools=[_spool(1, tray_num=1)]) as srv:
            self._run_log_print(srv, ["Success"], raw_3mf=_make_3mf_bytes(xml_2col))
            uses = {path: payload["use_weight"] for path, payload in srv.spool_uses}
            self.assertAlmostEqual(uses.get("/api/v1/spool/1/use", 0.0), 10.0, places=2)

    def test_cap9_mid_print_spool_swap_flagged_and_pause_records_spool(self):
        now = time.time()
        start_ts = now - 3600
        states_start = _make_fake_ha_state(
            task="Swap Print",
            status="running",
            start_ts=start_ts,
            weight=100.0,
            progress=10,
            ams_mapping=[{"ams": 0, "tray": 0}],
        )
        with FakeStackServer(states=states_start, spools=[_spool(1, tray_num=1)]) as srv:
            self._run_log_print(srv, ["start"])
            # Mid-print pause while spool #2 is now loaded in tray 1
            srv.spools = [_spool(2, tray_num=1)]
            srv.states = _make_fake_ha_state(
                task="Swap Print",
                status="pause",
                start_ts=start_ts,
                weight=100.0,
                progress=50,
                ams_mapping=[{"ams": 0, "tray": 0}],
            )
            env = dict(log_print.ENV)
            env["SPOOLMAN_URL"] = srv.spool_url
            with (
                unittest.mock.patch.object(log_print, "HA_URL", srv.ha_url),
                unittest.mock.patch.object(log_print, "HA_TOKEN", "test-token"),
                unittest.mock.patch.object(log_print, "START_MARKER", self.marker),
                unittest.mock.patch.object(log_print, "ENV", env),
                unittest.mock.patch.object(log_print, "_resolve_prints_db", return_value=self.db_path),
            ):
                remote_triage.cmd_pause_event("pause")
            with contextlib.closing(sqlite3.connect(str(self.db_path))) as con:
                pp_sid = con.execute("SELECT spool_id FROM print_pauses ORDER BY id DESC LIMIT 1").fetchone()[0]
                self.assertEqual(pp_sid, 2, "open_pause should fill print_pauses.spool_id")

            # Finish with spool #2 loaded
            srv.states = _make_fake_ha_state(
                task="Swap Print",
                status="finish",
                start_ts=start_ts,
                end_ts=now,
                weight=100.0,
                progress=100,
                ams_mapping=[{"ams": 0, "tray": 0}],
            )
            self._run_log_print(srv, ["Success"])
        with contextlib.closing(sqlite3.connect(str(self.db_path))) as con:
            notes = con.execute("SELECT notes FROM prints WHERE print_name = ?", ("Swap Print",)).fetchone()[0]
            self.assertIn("Needs review:", notes)
            self.assertIn("swap", notes.lower())

    def test_cap10_discord_uses_post_deduction_remaining_grams(self):
        now = time.time()
        states = _make_fake_ha_state(
            task="Fresh Remaining Test",
            status="finish",
            start_ts=now - 600,
            end_ts=now,
            weight=50.0,
            ams_mapping=[{"ams": 0, "tray": 0}],
        )
        fetch_count = {"n": 0}
        with FakeStackServer(states=states, spools=[_spool(1, tray_num=1, remaining=300.0)]) as srv:
            def _deduct_after_first():
                fetch_count["n"] += 1
                if fetch_count["n"] >= 2:
                    srv.spools = [_spool(1, tray_num=1, remaining=250.0)]

            srv.spool_fetch_hook = _deduct_after_first
            self._run_log_print(srv, ["Success"])
        self.assertTrue(self.discord_calls)
        rem_str = self.discord_calls[-1][1].get("spool_remaining_str", "")
        self.assertIn("250.0g left", rem_str, f"Expected post-deduction remaining grams, got {rem_str!r}")

    def test_vcap2_phantom_unknown_glitch_skipped_when_error_sensors_off(self):
        now = time.time()
        states = _make_fake_ha_state(
            task="unknown",
            status="failed",
            start_ts=now - 22,
            end_ts=now,
            weight=0.0,
            progress=0,
            gcode_file="unknown",
            gcode_dl="unknown",
            print_error_state="off",
            hms_state="off",
        )
        with FakeStackServer(states=states, spools=[_spool(1)]) as srv:
            self._run_log_print(srv, ["Failed"])
        self.assertEqual(len(self.discord_calls), 0, "Phantom glitch with error sensors off must not send Discord")
        with contextlib.closing(sqlite3.connect(str(self.db_path))) as con:
            tables = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
            cnt = con.execute("SELECT count(*) FROM prints").fetchone()[0] if "prints" in tables else 0
            self.assertEqual(cnt, 0, "Phantom glitch with error sensors off must not log a print row")

    def test_c9_camera_off_skips_fetch_and_notes_in_print_and_alert(self):
        now = time.time()
        states = _make_fake_ha_state(
            task="Cam Off Print",
            status="finish",
            start_ts=now - 600,
            end_ts=now,
            weight=15.0,
            camera_switch="off",
            extra_states=[{"entity_id": f"camera.{PRINTER}_camera", "state": "idle", "attributes": {}}],
        )
        with FakeStackServer(states=states, spools=[_spool(1)]) as srv:
            srv.camera_delay_s = 1.5
            t0 = time.monotonic()
            self._run_log_print(srv, ["Success"])
            elapsed = time.monotonic() - t0
        self.assertLess(elapsed, 3.0, f"Camera off should skip slow retries, took {elapsed:.2f}s")
        with contextlib.closing(sqlite3.connect(str(self.db_path))) as con:
            notes = con.execute("SELECT notes FROM prints WHERE print_name = ?", ("Cam Off Print",)).fetchone()[0]
            self.assertIn("camera is off", notes.lower())

        # Also check remote_triage.build_alert / cmd_alert
        fs = log_print._make_find_state({x["entity_id"]: x for x in states})
        ctx = remote_triage.job_context(fs)
        _, msg, _, fields = remote_triage.build_alert("pause", ctx, [], camera_off=True)
        self.assertTrue(any("off" in str(f.get("value", "")).lower() for f in fields) or "camera is off" in msg.lower())

    def test_cap5_camera_deadline_bounds_runtime_and_saves_3mf_before_camera(self):
        now = time.time()
        states = _make_fake_ha_state(
            task="Slow Cam Print",
            status="finish",
            start_ts=now - 600,
            end_ts=now,
            weight=0.0,
            camera_switch="on",
            extra_states=[{"entity_id": f"camera.{PRINTER}_camera", "state": "streaming", "attributes": {}}],
        )
        xml = (
            "<config><plate><metadata key=\"index\" value=\"1\"/><metadata key=\"weight\" value=\"33.0\"/>"
            "<filament id=\"1\" group_id=\"0\" used_g=\"33.0\"/><nozzle id=\"0\" extruder_id=\"1\"/></plate></config>"
        )
        seen_weight_at_camera = {}

        def _cam_hook(*args, **kwargs):
            with contextlib.closing(sqlite3.connect(str(self.db_path))) as con:
                row = con.execute("SELECT filament_weight_g FROM prints WHERE print_name = ?", ("Slow Cam Print",)).fetchone()
                seen_weight_at_camera["w"] = row[0] if row else None
            return None

        with FakeStackServer(states=states, spools=[_spool(1)]) as srv:
            self._run_log_print(
                srv,
                ["Success"],
                raw_3mf=_make_3mf_bytes(xml),
                extra_patches=[unittest.mock.patch.object(log_print, "capture_chamber_photo", side_effect=_cam_hook)],
            )
        self.assertAlmostEqual(seen_weight_at_camera.get("w") or 0.0, 33.0, places=2, msg="3MF enrichment must persist BEFORE camera step")

        # Verify fetch_camera_frame respects a short deadline even with multiple attempts
        with unittest.mock.patch.object(log_print, "ha_get", side_effect=OSError("stalled")):
            t0 = time.monotonic()
            try:
                res = log_print.fetch_camera_frame("cam.x", attempts=5, retry_delay=5.0, deadline=t0 + 0.5)
                self.assertEqual(res, (b"", ""))
            except OSError:
                pass
            self.assertLess(time.monotonic() - t0, 1.0, "fetch_camera_frame must respect deadline")

    def test_end1_klipper_crash_statuses_logged_and_not_masked(self):
        import log_ender_print as le
        now = time.time()
        jobs = [
            {"job_id": "0A", "filename": "cube.gcode", "status": "completed", "start_time": now - 7200, "end_time": now - 6600, "print_duration": 600, "total_duration": 600, "filament_used": 500},
            {"job_id": "0B", "filename": "cube.gcode", "status": "klippy_shutdown", "start_time": now - 1200, "end_time": now - 900, "print_duration": 300, "total_duration": 300, "filament_used": 200},
            {"job_id": "0C", "filename": "part2.gcode", "status": "klippy_disconnect", "start_time": now - 800, "end_time": now - 700, "print_duration": 100, "total_duration": 100, "filament_used": 50},
            {"job_id": "0D", "filename": "part3.gcode", "status": "interrupted", "start_time": now - 600, "end_time": now - 500, "print_duration": 100, "total_duration": 100, "filament_used": 50},
            {"job_id": "0E", "filename": "part4.gcode", "status": "server_exit", "start_time": now - 400, "end_time": now - 300, "print_duration": 100, "total_duration": 100, "filament_used": 50},
        ]
        # 1. Reconcile logs all 5 (skipping server_exit only if actively printing that file)
        res = le.reconcile_history_jobs(self.db_path, jobs, "", "http://127.0.0.1:1", {"TZ": "America/Chicago"}, spoolman_json=None)
        inserted_jids = {r["job_id"] for r in res if r.get("inserted")}
        self.assertEqual(inserted_jids, {"0A", "0B", "0C", "0D", "0E"}, f"Missing crash statuses: {res}")
        # 2. _pick_history_job must NOT mask newer klippy_shutdown with older completed run of cube.gcode
        picked = le._pick_history_job(jobs[:2], {"filename": "cube.gcode", "state": "error"}, now_ts=now)
        self.assertEqual(picked.get("job_id"), "0B")

    def test_end1_server_exit_skipped_while_file_still_printing(self):
        import log_ender_print as le
        now = time.time()
        jobs = [
            {"job_id": "S1", "filename": "live.gcode", "status": "server_exit", "start_time": now - 300, "end_time": now - 10, "print_duration": 290, "total_duration": 290, "filament_used": 100},
        ]
        res = le.reconcile_history_jobs(
            self.db_path, jobs, "", "http://127.0.0.1:1", {"TZ": "America/Chicago"},
            active_filename="live.gcode", active_state="printing",
        )
        self.assertEqual([r for r in res if r.get("inserted")], [])

    def test_end4_reconcile_automation_is_wired(self):
        reconcile = next((a for a in self.automations if a.get("id") == "ender_reconcile_prints"), None)
        self.assertIsNotNone(reconcile, "ender_reconcile_prints automation must exist")
        trigs = reconcile.get("trigger") or []
        self.assertTrue(any(t.get("platform") == "homeassistant" and t.get("event") == "start" for t in trigs))
        self.assertTrue(any(t.get("platform") == "time_pattern" for t in trigs))
        hits = [aid for aid, _ in _matching_triggers(self.automations, "sensor.ender_s1_plus_current_print_state", "printing", "standby")]
        self.assertIn("ender_reconcile_prints", hits)

    def test_end5_reflash_reused_job_id_not_rejected_as_duplicate(self):
        import log_ender_print as le
        env = {"TZ": "America/Chicago"}
        now = time.time()
        old_snap = {
            "base_url": "", "spool_id": 1,
            "status": {"print_stats": {"filename": "old.gcode", "state": "complete", "print_duration": 300, "total_duration": 300, "filament_used": 500}},
            "history_job": {"job_id": "000001", "filename": "old.gcode", "status": "completed", "start_time": now - 864000, "end_time": now - 863700, "print_duration": 300, "total_duration": 300, "filament_used": 500},
            "metadata": {"nozzle_diameter": 0.4},
        }
        new_snap = {
            "base_url": "", "spool_id": 1,
            "status": {"print_stats": {"filename": "brand_new.gcode", "state": "complete", "print_duration": 300, "total_duration": 300, "filament_used": 500}},
            "history_job": {"job_id": "000001", "filename": "brand_new.gcode", "status": "completed", "start_time": now - 600, "end_time": now - 300, "print_duration": 300, "total_duration": 300, "filament_used": 500},
            "metadata": {"nozzle_diameter": 0.4},
        }
        r1, sr1 = le._build_record(old_snap, None, None, env)
        r2, sr2 = le._build_record(new_snap, None, None, env)
        # Simulate pre-END-5 bare run_key in DB
        r1_bare = dict(r1, run_key="ender:job:000001")
        _, ins1 = le.insert_ender_print(self.db_path, r1_bare, sr1)
        _, ins2 = le.insert_ender_print(self.db_path, r2, sr2)
        self.assertTrue(ins1)
        self.assertTrue(ins2, "Reflashed klipper-pi reusing job_id 000001 must NOT be rejected as duplicate")

    def test_end6_and_v1_pause_orphan_and_backfill_isolation(self):
        import log_ender_print as le
        env = {"TZ": "America/Chicago"}
        now = time.time()
        # 1. Open pause on live print
        live_snap = {
            "status": {"print_stats": {"filename": "live.gcode", "state": "paused"}},
            "history_job": {"job_id": "L1", "filename": "live.gcode", "start_time": now - 60},
        }
        p1 = le.log_pause(self.db_path, "pause", live_snap, env=env)
        self.assertTrue(p1["ok"])
        # Backfill an old job from yesterday -> MUST NOT close live pause!
        old_snap = {
            "base_url": "", "spool_id": 1,
            "status": {"print_stats": {"filename": "old.gcode", "state": "complete", "print_duration": 300, "total_duration": 300, "filament_used": 500}},
            "history_job": {"job_id": "O1", "filename": "old.gcode", "status": "completed", "start_time": now - 86400, "end_time": now - 86100, "print_duration": 300, "total_duration": 300, "filament_used": 500},
            "metadata": {"nozzle_diameter": 0.4},
        }
        ro, sro = le._build_record(old_snap, None, None, env)
        le.insert_ender_print(self.db_path, ro, sro)
        with contextlib.closing(sqlite3.connect(str(self.db_path))) as con:
            resumed_at, end_reason = con.execute("SELECT resumed_at, end_reason FROM print_pauses WHERE id = ?", (p1["pause_id"],)).fetchone()
            self.assertEqual(resumed_at or "", "", f"Backfilling old job must NOT close live pause (end_reason={end_reason})")

        # 2. V-1: pausing a DIFFERENT job closes the orphan as abandoned and opens a new pause row
        next_snap = {
            "status": {"print_stats": {"filename": "next.gcode", "state": "paused"}},
            "history_job": {"job_id": "N1", "filename": "next.gcode", "start_time": now - 10},
        }
        p2 = le.log_pause(self.db_path, "pause", next_snap, env=env)
        self.assertNotEqual(p2["pause_id"], p1["pause_id"], "Orphan pause must not swallow next job pause")
        self.assertFalse(p2.get("already_open", False))
        with contextlib.closing(sqlite3.connect(str(self.db_path))) as con:
            old_reason = con.execute("SELECT end_reason FROM print_pauses WHERE id = ?", (p1["pause_id"],)).fetchone()[0]
            self.assertEqual(old_reason, "abandoned")

    def test_end15_quick_reprint_does_not_log_in_progress_job(self):
        import log_ender_print as le
        now = time.time()
        mr_file = self.root / "mr.json"
        sp_file = self.root / "sp.json"
        sp_file.write_text(json.dumps({"id": 1, "remaining_weight": 500, "initial_weight": 1000, "filament": {"id": 1, "name": "PLA", "material": "PLA"}}))
        mr_file.write_text(json.dumps({
            "base_url": "",
            "spool_id": 1,
            "status": {"print_stats": {"filename": "next.gcode", "state": "printing", "print_duration": 2, "total_duration": 2, "filament_used": 0}},
            "history_jobs": [
                {"job_id": "C0", "filename": "prev.gcode", "status": "cancelled", "start_time": now - 600, "end_time": now - 5, "print_duration": 595, "total_duration": 595, "filament_used": 1000},
                {"job_id": "C1", "filename": "next.gcode", "status": "in_progress", "start_time": now - 2, "end_time": None, "print_duration": 2, "total_duration": 2, "filament_used": 0},
            ],
        }))
        with unittest.mock.patch.dict("os.environ", {"PRINTS_DB_PATH": str(self.db_path), "ENDER_START_MARKER": str(self.root / "em.json")}):
            le.main(["log", "--status", "Cancelled", "--moonraker-json", str(mr_file), "--spoolman-json", str(sp_file), "--no-notify"])
        with contextlib.closing(sqlite3.connect(str(self.db_path))) as con:
            names = [r[0] for r in con.execute("SELECT print_name FROM prints").fetchall()]
            self.assertNotIn("next", names, f"in_progress job must not be logged as finished: {names}")
            self.assertIn("prev", names, f"Previous ended job should be logged instead: {names}")

    def test_end19_multi_spool_credit_and_stale_marker_rejected(self):
        import log_ender_print as le
        now = time.time()
        job = {
            "job_id": "M1",
            "filename": "swap.gcode",
            "status": "completed",
            "start_time": now - 600,
            "end_time": now - 10,
            "print_duration": 590,
            "total_duration": 590,
            "filament_used": 2000,
            "auxiliary_data": [{"provider": "spoolman", "name": "spool_ids", "value": [25, 31]}],
        }
        self.assertEqual(le._extract_history_spool_ids(job), [25, 31])
        snap = le._job_to_snapshot(job, "", {"TZ": "America/Chicago"})
        rec, srows = le._build_record(snap, None, None, {"TZ": "America/Chicago"})
        self.assertEqual(rec["spool_id"], "25, 31")
        self.assertEqual([r["spool_id"] for r in srows], [25, 31])
        self.assertIn("Needs review:", rec["notes"])

        # Stale marker from different job_id and far-away timestamp must NOT match
        env = {"ENDER_START_MARKER": str(self.root / "em_stale.json")}
        (self.root / "em_stale.json").write_text(json.dumps({"filename": "repeat.gcode", "job_id": "0000F0", "spool_id": 19, "ts": now - 7200}))
        self.assertIsNone(le._read_start_marker("repeat.gcode", "000001", env, job_start_ts=now - 600))


if __name__ == "__main__":
    unittest.main()
