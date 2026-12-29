#!/usr/bin/env python3
"""Behavioral tests for Phase 4: alerts, watchdogs, and monitoring."""
import contextlib
import http.server
import io
import json
import pathlib
import sys
import tempfile
import threading
import unittest
from unittest import mock

ROOT = pathlib.Path(__file__).resolve().parent.parent
HA_CONFIG = ROOT / "ha-config"
if str(HA_CONFIG) not in sys.path:
    sys.path.insert(0, str(HA_CONFIG))

import log_ender_print  # noqa: E402
import notify_discord  # noqa: E402


class _MockWebhookServer:
    """Local HTTP server simulating Discord webhook responses."""

    def __init__(self, responses):
        self.responses = list(responses)
        self.requests = []
        server_ref = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length)
                server_ref.requests.append({
                    "path": self.path,
                    "content_type": self.headers.get("Content-Type", ""),
                    "body": body,
                })
                if server_ref.responses:
                    item = server_ref.responses.pop(0)
                else:
                    item = (204, {}, b"")
                code, headers, resp_body = item
                self.send_response(code)
                for k, v in (headers or {}).items():
                    self.send_header(k, v)
                self.end_headers()
                if resp_body:
                    self.wfile.write(resp_body)

            def log_message(self, format, *args):
                pass

        self.httpd = http.server.HTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.httpd.server_port}/webhook"
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, exc_type, exc, tb):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=2)


class TestEnd10DiscordRetryAndEnderResult(unittest.TestCase):
    def test_retries_429_honoring_retry_after_then_succeeds(self):
        with tempfile.TemporaryDirectory() as td:
            outbox = pathlib.Path(td) / ".discord_outbox.jsonl"
            sleeps = []
            with _MockWebhookServer([
                (429, {"Retry-After": "1"}, b"rate limited"),
                (204, {}, b""),
            ]) as srv:
                with (
                    mock.patch.object(notify_discord, "load_webhook_url", return_value=srv.url),
                    mock.patch.object(notify_discord, "OUTBOX_PATH", outbox),
                    mock.patch("time.sleep", side_effect=sleeps.append),
                ):
                    ok, info = notify_discord._post_discord({"content": "retry-429"})
            self.assertTrue(ok, info)
            self.assertEqual(len(srv.requests), 2)
            self.assertEqual(sleeps, [1.0])
            self.assertFalse(outbox.exists())

    def test_retries_5xx_then_succeeds(self):
        with tempfile.TemporaryDirectory() as td:
            outbox = pathlib.Path(td) / ".discord_outbox.jsonl"
            sleeps = []
            with _MockWebhookServer([
                (500, {}, b"err"),
                (502, {}, b"bad gw"),
                (204, {}, b""),
            ]) as srv:
                with (
                    mock.patch.object(notify_discord, "load_webhook_url", return_value=srv.url),
                    mock.patch.object(notify_discord, "OUTBOX_PATH", outbox),
                    mock.patch("time.sleep", side_effect=sleeps.append),
                ):
                    ok, info = notify_discord._post_discord({"content": "retry-5xx"})
            self.assertTrue(ok, info)
            self.assertEqual(len(srv.requests), 3)
            self.assertEqual(len(sleeps), 2)
            self.assertFalse(outbox.exists())

    def test_does_not_retry_400_and_does_not_queue_outbox(self):
        with tempfile.TemporaryDirectory() as td:
            outbox = pathlib.Path(td) / ".discord_outbox.jsonl"
            sleeps = []
            with _MockWebhookServer([
                (400, {}, b"bad request"),
            ]) as srv:
                with (
                    mock.patch.object(notify_discord, "load_webhook_url", return_value=srv.url),
                    mock.patch.object(notify_discord, "OUTBOX_PATH", outbox),
                    mock.patch("time.sleep", side_effect=sleeps.append),
                ):
                    ok, info = notify_discord._post_discord({"content": "bad"})
            self.assertFalse(ok)
            self.assertIn("400", info)
            self.assertEqual(len(srv.requests), 1)
            self.assertEqual(sleeps, [])
            self.assertFalse(outbox.exists())

    def test_queues_to_outbox_after_exhausted_retries_and_flushes(self):
        with tempfile.TemporaryDirectory() as td:
            outbox = pathlib.Path(td) / ".discord_outbox.jsonl"
            with _MockWebhookServer([
                (503, {}, b"down"),
                (503, {}, b"down"),
                (503, {}, b"down"),
            ]) as srv:
                with (
                    mock.patch.object(notify_discord, "load_webhook_url", return_value=srv.url),
                    mock.patch.object(notify_discord, "OUTBOX_PATH", outbox),
                    mock.patch("time.sleep"),
                ):
                    ok, info = notify_discord._post_discord({"content": "queued-msg"})
            self.assertFalse(ok)
            self.assertIn("503", info)
            self.assertEqual(len(srv.requests), 3)
            self.assertTrue(outbox.exists())
            lines = outbox.read_text(encoding="utf-8").strip().splitlines()
            self.assertEqual(len(lines), 1)

            with _MockWebhookServer([(204, {}, b"")]) as srv2:
                with (
                    mock.patch.object(notify_discord, "load_webhook_url", return_value=srv2.url),
                    mock.patch.object(notify_discord, "OUTBOX_PATH", outbox),
                    mock.patch("time.sleep"),
                ):
                    res = notify_discord.flush_outbox()
            self.assertEqual(res["sent"], 1)
            self.assertEqual(res["remaining"], 0)
            self.assertEqual(len(srv2.requests), 1)
            self.assertEqual(json.loads(srv2.requests[0]["body"])["content"], "queued-msg")

    def test_ender_alert_returns_nonzero_when_webhook_fails_or_missing(self):
        with tempfile.TemporaryDirectory() as td:
            outbox = pathlib.Path(td) / ".discord_outbox.jsonl"
            stdout, stderr = io.StringIO(), io.StringIO()
            with (
                mock.patch.object(notify_discord, "load_webhook_url", return_value=""),
                mock.patch.object(notify_discord, "OUTBOX_PATH", outbox),
                contextlib.redirect_stdout(stdout),
                contextlib.redirect_stderr(stderr),
            ):
                rc = log_ender_print.main(["alert", "--title", "Pause", "--body", "Test", "--level", "warning"])
            self.assertEqual(rc, 1)
            data = json.loads(stdout.getvalue())
            self.assertFalse(data["ok"])
            self.assertTrue(stderr.getvalue().strip())

            stdout, stderr = io.StringIO(), io.StringIO()
            with _MockWebhookServer([
                (429, {"Retry-After": "0"}, b""),
                (429, {"Retry-After": "0"}, b""),
                (429, {"Retry-After": "0"}, b""),
            ]) as srv:
                with (
                    mock.patch.object(notify_discord, "load_webhook_url", return_value=srv.url),
                    mock.patch.object(notify_discord, "OUTBOX_PATH", outbox),
                    mock.patch("time.sleep"),
                    contextlib.redirect_stdout(stdout),
                    contextlib.redirect_stderr(stderr),
                ):
                    rc = log_ender_print.main(["alert", "--title", "Err", "--body", "Fail", "--level", "error"])
            self.assertEqual(rc, 1)
            data = json.loads(stdout.getvalue())
            self.assertFalse(data["ok"])
            self.assertIn("429", data["info"])

    def test_ender_print_discord_returns_tuple_and_logs_stderr_on_failure(self):
        stderr = io.StringIO()
        rec = {
            "print_name": "cube.gcode",
            "status": "Success",
            "duration": "10m",
            "filament_weight_g": 5.0,
            "filament_cost": 0.1,
            "bed_type": "Textured",
            "filament": "PLA",
            "filament_id": "1",
            "left_nozzle": "0.4mm",
            "left_weight_g": 5.0,
            "spool_id": None,
        }
        with (
            mock.patch.object(notify_discord, "send_print_notification", return_value=(False, "HTTP 500")),
            contextlib.redirect_stderr(stderr),
        ):
            res = log_ender_print._send_ender_print_discord(rec, 42, None, None)
        self.assertEqual(res, (False, "HTTP 500"))
        self.assertIn("HTTP 500", stderr.getvalue())


if __name__ == "__main__":
    unittest.main()


class TestEnd12HmsHints(unittest.TestCase):
    def setUp(self):
        import remote_triage
        self.rt = remote_triage
        self.orig_prefix = remote_triage.ltn.PRINTER_PREFIX
        remote_triage.ltn.PRINTER_PREFIX = "x2d_00m00a000000000"

    def tearDown(self):
        self.rt.ltn.PRINTER_PREFIX = self.orig_prefix

    def test_integration_description_overrides_hint_for_hms_and_print_error(self):
        states = {
            "binary_sensor.x2d_00m00a000000000_hms_errors": {
                "state": "on",
                "attributes": {
                    "Count": 1,
                    "1-Error": "HMS_0700_2000_0002_0001: AMS A Slot 1 filament has run out.",
                },
            },
            "binary_sensor.x2d_00m00a000000000_print_error": {
                "state": "on",
                "attributes": {
                    "code": "0300_8008",
                    "error": "Printing stopped because of a nozzle temperature problem",
                },
            },
        }
        lines, primary, pe = self.rt.decode_hms(self.rt.make_find_state(states))
        self.assertEqual(primary, "0700_2000_0002_0001")
        self.assertEqual(pe, "0300_8008")
        self.assertIn("filament has run out", lines[0])
        self.assertNotIn("tangled", lines[0].lower())
        self.assertIn("nozzle temperature problem", lines[1])
        self.assertNotIn("build plate", lines[1].lower())

    def test_fallback_hints_match_ha_bambulab_and_do_not_guess_4part_hms(self):
        cases = [
            ("0300_8008", "nozzle temperature"),
            ("0700_8010", "motor"),
            ("0700_8011", "ran out"),
            ("0300_400C", "cancel"),
            ("1200_8001", "cutting"),
            ("07FF_8010", "stuck"),
        ]
        for code, expected in cases:
            states = {
                "binary_sensor.x2d_00m00a000000000_hms_errors": {"state": "off", "attributes": {}},
                "binary_sensor.x2d_00m00a000000000_print_error": {"state": "on", "attributes": {"code": code}},
            }
            lines, _, _ = self.rt.decode_hms(self.rt.make_find_state(states))
            self.assertIn(expected, lines[0].lower(), f"code {code} -> {lines[0]!r}")

        # 4-part HMS code with no integration text must NOT fall back to a wrong 2-part guess
        states = {
            "binary_sensor.x2d_00m00a000000000_hms_errors": {
                "state": "on",
                "attributes": {"Count": 1, "1-Error": "HMS_0700_2000_0001_0082"},
            },
            "binary_sensor.x2d_00m00a000000000_print_error": {"state": "off", "attributes": {}},
        }
        lines, _, _ = self.rt.decode_hms(self.rt.make_find_state(states))
        self.assertIn("see bambu wiki", lines[0].lower())
        self.assertNotIn("tangled", lines[0].lower())


def _load_automations():
    import yaml
    return yaml.safe_load((HA_CONFIG / "automations.yaml").read_text(encoding="utf-8"))


def _auto_by_id(aid):
    for a in _load_automations():
        if a.get("id") == aid:
            return a
    raise AssertionError(f"automation {aid} not found")


def _trigger_matches_state(trig, entity_id, old_state, new_state, old_attrs=None, new_attrs=None):
    if trig.get("platform") != "state":
        return False
    eids = trig.get("entity_id")
    if isinstance(eids, str):
        eids = [eids]
    if entity_id not in (eids or []):
        return False
    attr = trig.get("attribute")
    if attr:
        old_val = (old_attrs or {}).get(attr)
        new_val = (new_attrs or {}).get(attr)
        if old_val == new_val:
            return False
    else:
        old_val, new_val = old_state, new_state
    if "from" in trig:
        fvals = trig["from"] if isinstance(trig["from"], list) else [trig["from"]]
        if old_val not in fvals:
            return False
    if "not_from" in trig:
        nfvals = trig["not_from"] if isinstance(trig["not_from"], list) else [trig["not_from"]]
        if old_val in nfvals:
            return False
    if "to" in trig:
        to_val = trig["to"]
        if to_val is None:
            # HA `to: ~` matches state string changes only, ignoring attribute-only updates
            if old_state == new_state:
                return False
        else:
            tvals = to_val if isinstance(to_val, list) else [to_val]
            if new_val not in tvals:
                return False
    return True


class TestCap7FilamentMismatch(unittest.TestCase):
    def _run(self, states, spools, existing_state=None, force=False):
        import check_filament_mismatch as cfm
        sent = []
        with tempfile.TemporaryDirectory() as td:
            sf = pathlib.Path(td) / ".filament_mismatch_alert_state.json"
            if existing_state is not None:
                sf.write_text(json.dumps(existing_state), encoding="utf-8")
            orig_argv = sys.argv
            sys.argv = ["check_filament_mismatch.py"] + (["--force"] if force else [])
            try:
                with (
                    mock.patch.object(cfm, "STATE_FILE", sf),
                    mock.patch.object(cfm.ltn, "PRINTER_PREFIX", "x2d_00m00a000000000"),
                    mock.patch.object(cfm.ltn, "ha_get", return_value=(json.dumps(list(states.values())).encode("utf-8"), {})),
                    mock.patch.object(cfm.ltn, "fetch_spoolman_spools", return_value=spools),
                    mock.patch.object(cfm.notify_discord, "send_urgent_alert", side_effect=lambda *a, **k: (sent.append((a, k)) or (True, "HTTP 204"))),
                ):
                    cfm.main()
            finally:
                sys.argv = orig_argv
            after = json.loads(sf.read_text(encoding="utf-8")) if sf.exists() else None
        return sent, after

    def _tray(self, idx, state="PLA", mat="PLA", color="000000FF", empty=False):
        eid = f"sensor.x2d_00m00a000000000_ams_1_tray_{idx}"
        return eid, {"entity_id": eid, "state": state, "attributes": {"type": mat, "color": color, "empty": empty, "name": mat}}

    def _spool(self, sid, tray, mat="PLA", color="000000", archived=False):
        return {
            "id": sid,
            "archived": archived,
            "location": f"AMS 1 Tray {tray}",
            "extra": {"active_tray": f"\"tray_{tray}\""},
            "filament": {"material": mat, "color_hex": color, "name": f"Black {mat}", "vendor": {"name": "Bambu"}},
        }

    def test_unavailable_trays_skip_and_preserve_dedupe_state(self):
        states = {"sensor.x2d_00m00a000000000_print_status": {"entity_id": "sensor.x2d_00m00a000000000_print_status", "state": "idle", "attributes": {}}}
        spools = []
        for i in range(1, 5):
            eid, obj = self._tray(i, state="unavailable", mat="", color="")
            states[eid] = obj
            spools.append(self._spool(i, i))
        prior = {"sig": "keep-me", "mismatches": ["old"]}
        sent, after = self._run(states, spools, existing_state=prior)
        self.assertEqual(sent, [])
        self.assertEqual(after, prior)

    def test_unavailable_print_status_skips_entire_check(self):
        states = {"sensor.x2d_00m00a000000000_print_status": {"entity_id": "sensor.x2d_00m00a000000000_print_status", "state": "unavailable", "attributes": {}}}
        eid, obj = self._tray(1, state="PETG", mat="PETG", color="FFFFFF")
        states[eid] = obj
        prior = {"sig": "keep-me", "mismatches": ["old"]}
        sent, after = self._run(states, [self._spool(1, 1, mat="PLA", color="000000")], existing_state=prior)
        self.assertEqual(sent, [])
        self.assertEqual(after, prior)

    def test_missing_external_spool_entity_is_not_treated_as_empty(self):
        states = {"sensor.x2d_00m00a000000000_print_status": {"entity_id": "sensor.x2d_00m00a000000000_print_status", "state": "idle", "attributes": {}}}
        ext_spool = {
            "id": 9,
            "archived": False,
            "location": "External 2",
            "extra": {"active_tray": "\"external_2\""},
            "filament": {"material": "PETG", "color_hex": "000000", "name": "Black PETG", "vendor": {"name": "Sunlu"}},
        }
        sent, _ = self._run(states, [ext_spool])
        self.assertEqual(sent, [])

    def test_pla_vs_pla_silk_matches_and_archived_spool_ignored(self):
        states = {"sensor.x2d_00m00a000000000_print_status": {"entity_id": "sensor.x2d_00m00a000000000_print_status", "state": "idle", "attributes": {}}}
        eid1, obj1 = self._tray(1, state="PLA", mat="PLA", color="111111FF")
        eid2, obj2 = self._tray(2, state="Empty", mat="", color="", empty=True)
        states[eid1] = obj1
        states[eid2] = obj2
        spools = [
            self._spool(1, 1, mat="PLA Silk", color="111111"),
            self._spool(2, 2, mat="PLA", color="111111", archived=True),
        ]
        sent, _ = self._run(states, spools)
        self.assertEqual(sent, [])

    def test_real_mismatch_still_alerts(self):
        states = {"sensor.x2d_00m00a000000000_print_status": {"entity_id": "sensor.x2d_00m00a000000000_print_status", "state": "idle", "attributes": {}}}
        eid1, obj1 = self._tray(1, state="PETG", mat="PETG", color="FFFFFF")
        states[eid1] = obj1
        sent, after = self._run(states, [self._spool(1, 1, mat="PLA", color="000000")])
        self.assertEqual(len(sent), 1)
        self.assertIsNotNone(after)


class TestEnd11AlertLoudness(unittest.TestCase):
    def test_send_urgent_alert_uses_printer_label(self):
        captured = []
        with mock.patch.object(notify_discord, "_post_discord", side_effect=lambda p, **k: (captured.append(p) or (True, "HTTP 204"))):
            ok, _ = notify_discord.send_urgent_alert("Print Paused", "Layer 5", level="warning", printer_label="Ender 3 S1 Plus")
        self.assertTrue(ok)
        self.assertIn("Ender 3 S1 Plus", captured[0]["embeds"][0]["author"]["name"])
        self.assertNotIn("X2D", captured[0]["embeds"][0]["author"]["name"])
        self.assertIn("URGENT ACTION REQUIRED", captured[0]["content"])

    def test_ender_pause_and_error_send_urgent_info_sends_normal(self):
        urgent_calls, normal_calls = [], []
        with (
            mock.patch.object(notify_discord, "send_urgent_alert", side_effect=lambda *a, **k: (urgent_calls.append((a, k)) or (True, "HTTP 204"))),
            mock.patch.object(notify_discord, "send_alert", side_effect=lambda *a, **k: (normal_calls.append((a, k)) or (True, "HTTP 204"))),
        ):
            log_ender_print._send_discord("Print Paused", "stuck", "warning")
            log_ender_print._send_discord("Print Error", "heater", "error")
            log_ender_print._send_discord("Reconciled", "1 job", "info")
        self.assertEqual(len(urgent_calls), 2)
        self.assertEqual(urgent_calls[0][1].get("printer_label"), "Ender 3 S1 Plus")
        self.assertEqual(len(normal_calls), 1)

    def test_normal_reminders_use_notify_discord_alert(self):
        def collect_services(steps):
            found = []
            for step in steps or []:
                if not isinstance(step, dict):
                    continue
                if step.get("service"):
                    found.append(step["service"])
                for branch in step.get("choose") or []:
                    found.extend(collect_services(branch.get("sequence")))
                found.extend(collect_services(step.get("default")))
            return found

        for aid in ("x2d_urgent_nozzle_mismatch", "x2d_urgent_backup_stale", "x2d_urgent_stack_health_alert", "x2d_low_spool_alert"):
            auto = _auto_by_id(aid)
            svcs = collect_services(auto.get("action", []))
            self.assertIn("shell_command.notify_discord_alert", svcs, f"{aid} should use normal alert service")
            self.assertNotIn("shell_command.notify_discord_urgent", svcs, f"{aid} must not use urgent alert service")


class TestEnd14AndV2DedupeAndAutomations(unittest.TestCase):
    def setUp(self):
        import remote_triage
        self.rt = remote_triage
        self.orig_prefix = remote_triage.ltn.PRINTER_PREFIX
        remote_triage.ltn.PRINTER_PREFIX = "x2d_00m00a000000000"

    def tearDown(self):
        self.rt.ltn.PRINTER_PREFIX = self.orig_prefix

    def _states(self, hms_code="", pe_code="", task="Benchy", status="pause"):
        hms_attrs = {"Count": 1, "1-Error": f"HMS_{hms_code}: Fault text"} if hms_code else {"Count": 0}
        return {
            "sensor.x2d_00m00a000000000_task_name": {"state": task, "attributes": {}},
            "sensor.x2d_00m00a000000000_print_status": {"state": status, "attributes": {}},
            "sensor.x2d_00m00a000000000_print_progress": {"state": "45", "attributes": {}},
            "binary_sensor.x2d_00m00a000000000_hms_errors": {"state": "on" if hms_code else "off", "attributes": hms_attrs},
            "binary_sensor.x2d_00m00a000000000_print_error": {"state": "on" if pe_code else "off", "attributes": {"code": pe_code, "error": "Err"} if pe_code else {}},
            "switch.x2d_00m00a000000000_camera": {"state": "off", "attributes": {}},
        }

    def test_one_fault_sends_one_message_and_reconnect_does_not_repeat(self):
        sent = []
        with tempfile.TemporaryDirectory() as td:
            sf = pathlib.Path(td) / ".remote_triage_alert_state.json"
            with (
                mock.patch.object(self.rt, "ALERT_STATE_FILE", sf),
                mock.patch.object(self.rt, "load_states", return_value=self._states("0700_2000_0002_0001", "0700_8011")),
                mock.patch.object(self.rt.notify_discord, "send_urgent_alert", side_effect=lambda *a, **k: (sent.append(a[0]) or (True, "HTTP 204"))),
                mock.patch.object(self.rt.time, "time", return_value=1000.0),
            ):
                self.assertEqual(self.rt.cmd_alert("error"), 0)
                self.assertEqual(self.rt.cmd_alert("error"), 0)
                self.assertEqual(self.rt.cmd_alert("pause"), 0)
            self.assertEqual(len(sent), 1)

            # Reconnect blip 5 min later with same error code -> still suppressed
            with (
                mock.patch.object(self.rt, "ALERT_STATE_FILE", sf),
                mock.patch.object(self.rt, "load_states", return_value=self._states("0700_2000_0002_0001", "0700_8011")),
                mock.patch.object(self.rt.notify_discord, "send_urgent_alert", side_effect=lambda *a, **k: (sent.append(a[0]) or (True, "HTTP 204"))),
                mock.patch.object(self.rt.time, "time", return_value=1300.0),
            ):
                self.assertEqual(self.rt.cmd_alert("error"), 0)
            self.assertEqual(len(sent), 1)

            # Different fault code -> sends immediately
            with (
                mock.patch.object(self.rt, "ALERT_STATE_FILE", sf),
                mock.patch.object(self.rt, "load_states", return_value=self._states("0300_8003", "0300_8003")),
                mock.patch.object(self.rt.notify_discord, "send_urgent_alert", side_effect=lambda *a, **k: (sent.append(a[0]) or (True, "HTTP 204"))),
                mock.patch.object(self.rt.time, "time", return_value=1310.0),
            ):
                self.assertEqual(self.rt.cmd_alert("error"), 0)
            self.assertEqual(len(sent), 2)

            # stuck_pause escalation is NOT suppressed by pause/error
            with (
                mock.patch.object(self.rt, "ALERT_STATE_FILE", sf),
                mock.patch.object(self.rt, "load_states", return_value=self._states("0300_8003", "0300_8003")),
                mock.patch.object(self.rt.notify_discord, "send_urgent_alert", side_effect=lambda *a, **k: (sent.append(a[0]) or (True, "HTTP 204"))),
                mock.patch.object(self.rt.time, "time", return_value=1320.0),
            ):
                self.assertEqual(self.rt.cmd_alert("stuck_pause"), 0)
            self.assertEqual(len(sent), 3)

    def test_resume_closes_open_x2d_pause_even_if_run_key_changed(self):
        import contextlib, sqlite3, prints_schema
        with tempfile.TemporaryDirectory() as td:
            db = pathlib.Path(td) / "prints.db"
            with contextlib.closing(sqlite3.connect(str(db))) as conn:
                prints_schema.ensure_schema(conn)
                self.rt.open_pause(conn, {"task": "Benchy"}, "run:old:Benchy", "", "", now_iso="2026-12-28T10:00:00-06:00")
            with (
                mock.patch.object(self.rt, "load_states", return_value=self._states(status="running")),
                mock.patch.object(self.rt, "current_run_key", return_value="run:new:Benchy"),
                mock.patch.object(self.rt, "_db", side_effect=lambda: sqlite3.connect(str(db))),
            ):
                self.assertEqual(self.rt.cmd_pause_event("resume"), 0)
            with contextlib.closing(sqlite3.connect(str(db))) as conn:
                left_open = conn.execute("SELECT COUNT(*) FROM print_pauses WHERE end_reason = ''").fetchone()[0]
            self.assertEqual(left_open, 0)

    def test_automation_triggers_cover_ender_offline_shutdown_hms_and_resume(self):
        off = _auto_by_id("ender_watchdog_offline_mid_print")
        self.assertTrue(any(_trigger_matches_state(t, "sensor.ender_s1_plus_current_print_state", "printing", "unavailable") for t in off["trigger"]))
        self.assertFalse(any(_trigger_matches_state(t, "sensor.ender_s1_plus_current_print_state", "standby", "unavailable") for t in off["trigger"]))

        shut = _auto_by_id("ender_urgent_klipper_shutdown")
        self.assertTrue(any(_trigger_matches_state(t, "sensor.ender_s1_plus_printer_state", "ready", "shutdown") for t in shut["trigger"]))

        hms = _auto_by_id("x2d_urgent_printer_error")
        self.assertTrue(any(
            _trigger_matches_state(t, "binary_sensor.x2d_00m00a000000000_hms_errors", "on", "on", {"Count": 1}, {"Count": 2})
            for t in hms["trigger"]
        ))

        x2d_p = _auto_by_id("x2d_pause_log")
        self.assertTrue(any(
            t.get("id") == "resumed" and _trigger_matches_state(t, "sensor.x2d_00m00a000000000_print_status", "unavailable", "running")
            for t in x2d_p["trigger"]
        ))

        ender_p = _auto_by_id("ender_pause_log")
        self.assertTrue(any(
            t.get("id") == "resumed" and _trigger_matches_state(t, "sensor.ender_s1_plus_current_print_state", "unavailable", "printing")
            for t in ender_p["trigger"]
        ))


class TestEnd13AndC7BackupAndLowSpools(unittest.TestCase):
    def test_backup_stale_trigger_ignores_attribute_only_changes(self):
        auto = _auto_by_id("x2d_urgent_backup_stale")
        state_trigs = [t for t in auto["trigger"] if t.get("platform") == "state"]
        self.assertTrue(state_trigs, "expected a state trigger")
        # Attribute-only update while staying 'Stale' must NOT match
        self.assertFalse(any(
            _trigger_matches_state(t, "sensor.stack_backup_status", "Stale", "Stale", {"age_hours": 30.1}, {"age_hours": 30.2})
            for t in state_trigs
        ))
        # Actual state transition OK -> Stale MUST match
        self.assertTrue(any(
            _trigger_matches_state(t, "sensor.stack_backup_status", "OK", "Stale", {"age_hours": 23.9}, {"age_hours": 24.0})
            for t in state_trigs
        ))

    def test_low_spools_ignores_empty_groups_by_filament_and_includes_ids(self):
        import stack_stats

        spools = [
            # Used-up black PLA roll (0 g) + full black PLA roll (820 g) -> NOT low
            {"id": 1, "remaining_weight": 0, "initial_weight": 1000, "location": "Shelf", "extra": {}, "filament": {"id": 10, "name": "PLA Basic Black", "material": "PLA", "vendor": {"name": "Bambu"}, "color_hex": "000000"}},
            {"id": 2, "remaining_weight": 820, "initial_weight": 1000, "location": "AMS 1 Tray 1", "extra": {"active_tray": "\"tray_1\""}, "filament": {"id": 10, "name": "PLA Basic Black", "material": "PLA", "vendor": {"name": "Bambu"}, "color_hex": "000000"}},
            # Single used-up spool (3 g) with no replacement -> ignored (<= 5g, awaiting archive)
            {"id": 3, "remaining_weight": 3, "initial_weight": 1000, "location": "Shelf", "extra": {}, "filament": {"id": 11, "name": "PLA Matte Red", "material": "PLA", "vendor": {"name": "Bambu"}, "color_hex": "FF0000"}},
            # Low PETG spool (120 g) -> IS low, with #id and grams
            {"id": 4, "remaining_weight": 120, "initial_weight": 1000, "location": "AMS 1 Tray 2", "extra": {"active_tray": "\"tray_2\""}, "filament": {"id": 12, "name": "PETG Clear", "material": "PETG", "vendor": {"name": "Sunlu"}, "color_hex": "FFFFFF"}},
            # Two small rolls of same TPU filament totalling 160g (>= 150g combined) -> NOT low
            {"id": 5, "remaining_weight": 80, "initial_weight": 1000, "location": "Shelf", "extra": {}, "filament": {"id": 13, "name": "TPU 95A", "material": "TPU", "vendor": {"name": "Overture"}, "color_hex": "00FF00"}},
            {"id": 6, "remaining_weight": 80, "initial_weight": 1000, "location": "Shelf", "extra": {}, "filament": {"id": 13, "name": "TPU 95A", "material": "TPU", "vendor": {"name": "Overture"}, "color_hex": "00FF00"}},
        ]

        class FakeResp:
            def __enter__(self):
                return self
            def __exit__(self, *a):
                return False
            def read(self):
                return json.dumps(spools).encode("utf-8")

        with mock.patch.object(stack_stats.urllib.request, "urlopen", return_value=FakeResp()):
            res = stack_stats.fetch_spoolman({"SPOOLMAN_URL": "http://127.0.0.1:7912"})

        self.assertEqual(res["low_spool_count"], 1)
        self.assertEqual(len(res["low_spools"]), 1)
        self.assertIn("Sunlu PETG Clear", res["low_spools"][0])
        self.assertIn("#4", res["low_spools"][0])
        self.assertIn("120", res["low_spools"][0])
        self.assertTrue(res.get("low_spool_sig"))

    def test_low_spool_automation_dedupes_via_sig_and_uses_normal_alert(self):
        auto = _auto_by_id("x2d_low_spool_alert")
        raw = json.dumps(auto)
        self.assertIn("notify_discord_alert", raw)
        self.assertIn("low_spool_sig", raw)
        self.assertIn("low_spool_last_alert_sig", raw)


class TestDoc6V2End18Config(unittest.TestCase):
    def test_empty_ha_public_url_falls_back_to_default(self):
        import importlib
        with mock.patch.dict("os.environ", {"HA_PUBLIC_URL": ""}, clear=False):
            importlib.reload(notify_discord)
            try:
                self.assertTrue(notify_discord.HA_PUBLIC_URL.startswith("http://"))
                self.assertTrue(notify_discord.PRINT_LOG_URL.startswith("http://"))
                captured = []
                with mock.patch.object(notify_discord, "_post_discord", side_effect=lambda p, **k: (captured.append(p) or (True, "HTTP 204"))):
                    notify_discord.send_urgent_alert("T", "M")
                self.assertTrue(captured[0]["embeds"][0]["url"].startswith("http://"))
            finally:
                with mock.patch.dict("os.environ", {}, clear=False):
                    importlib.reload(notify_discord)

    def test_load_webhook_url_falls_back_to_dotenv_file(self):
        with tempfile.TemporaryDirectory() as td:
            td_p = pathlib.Path(td)
            ha_dir = td_p / "ha-config"
            ha_dir.mkdir()
            (td_p / ".env").write_text("DISCORD_WEBHOOK_URL=https://discord.example/from-env\n", encoding="utf-8")
            with (
                mock.patch.dict("os.environ", {"DISCORD_WEBHOOK_URL": ""}, clear=False),
                mock.patch.object(notify_discord, "CONFIG_DIR", ha_dir),
                mock.patch.object(notify_discord, "SCRIPT_DIR", ha_dir),
            ):
                self.assertEqual(notify_discord.load_webhook_url(), "https://discord.example/from-env")

    def test_every_include_target_in_configuration_yaml_is_tracked(self):
        import re, subprocess
        cfg = (HA_CONFIG / "configuration.yaml").read_text(encoding="utf-8")
        targets = re.findall(r"!include\s+(\S+)", cfg)
        self.assertTrue(targets)
        for rel in targets:
            path = f"ha-config/{rel}"
            r = subprocess.run(["git", "ls-files", "--error-unmatch", path], cwd=str(ROOT), capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, f"!include target {path} is not tracked by git")

    def test_compose_passes_discord_webhook_url(self):
        compose = (ROOT / "docker-compose.yml").read_text(encoding="utf-8")
        self.assertIn("DISCORD_WEBHOOK_URL: ${DISCORD_WEBHOOK_URL:-}", compose)


class TestC2ErrorScanAndVaultLogging(unittest.TestCase):
    def test_scan_recent_issues_caps_per_container_and_keeps_counting(self):
        scripts_dir = str(ROOT / "scripts")
        if scripts_dir not in sys.path:
            sys.path.insert(0, scripts_dir)
        import collect_pi_health as cph

        calls = []

        def fake_run(cmd, **kwargs):
            cname = cmd[-1]
            calls.append(cmd)
            if cname == "homeassistant":
                lines = [f"2026-12-28T12:00:{i:02d}Z ERROR ha boom {i}" for i in range(25)]
            elif cname == "project-vault":
                lines = [f"2026-12-28T12:05:{i:02d}Z ERROR vault fail {i}" for i in range(8)]
            else:
                lines = []

            class P:
                stdout = "\n".join(lines)
            return P()

        with tempfile.TemporaryDirectory() as td:
            with (
                mock.patch.object(cph, "STACK_DIR", pathlib.Path(td)),
                mock.patch.object(cph.subprocess, "run", side_effect=fake_run),
            ):
                res = cph.scan_recent_issues()

        # Must count ALL 25 + 8 = 33 errors, not stop at 15
        self.assertEqual(res["errors_24h"], 33)
        # Must include items from BOTH containers (not starved by HA)
        svcs = {it["svc"] for it in res["items"]}
        self.assertIn("homeassistant", svcs)
        self.assertIn("project-vault", svcs)
        # Must use a larger tail (or no --tail 300 cap)
        for cmd in calls:
            if "--tail" in cmd:
                tail_val = int(cmd[cmd.index("--tail") + 1])
                self.assertGreaterEqual(tail_val, 2000)

    def test_vault_log_message_suppresses_successful_health_gets(self):
        vault_dir = str(ROOT / "vault")
        if vault_dir not in sys.path:
            sys.path.insert(0, vault_dir)
        import server as vault_server

        h = vault_server.VaultHandler.__new__(vault_server.VaultHandler)
        buf = io.StringIO()
        with contextlib.redirect_stderr(buf):
            h.log_message('"%s" %s %s', "GET /api/health HTTP/1.1", "200", "-")
            h.log_message('"%s" %s %s', "GET /api/health HTTP/1.1", "500", "-")
            h.log_message('"%s" %s %s', "POST /api/queue HTTP/1.1", "200", "-")
        out = buf.getvalue()
        self.assertNotIn("GET /api/health HTTP/1.1\" 200", out)
        self.assertIn("GET /api/health HTTP/1.1\" 500", out)
        self.assertIn("POST /api/queue HTTP/1.1\" 200", out)


class TestEnd2OutsideWatchdog(unittest.TestCase):
    def test_alerts_once_after_threshold_and_sends_recovery(self):
        scripts_dir = str(ROOT / "scripts")
        if scripts_dir not in sys.path:
            sys.path.insert(0, scripts_dir)
        import outside_watchdog as ow

        urgent_calls, ok_calls = [], []
        with tempfile.TemporaryDirectory() as td:
            sf = pathlib.Path(td) / "state.json"
            targets = [("Home Assistant", "http://127.0.0.1:1/manifest.json")]

            def fail_probe(url, timeout=5.0):
                return False, "connection refused"

            def ok_probe(url, timeout=5.0):
                return True, "HTTP 200"

            with (
                mock.patch.object(ow, "_probe_http", side_effect=fail_probe),
                mock.patch.object(ow.notify_discord, "send_urgent_alert", side_effect=lambda *a, **k: (urgent_calls.append(a[0]) or (True, "HTTP 204"))),
                mock.patch.object(ow.notify_discord, "send_alert", side_effect=lambda *a, **k: (ok_calls.append(a[0]) or (True, "HTTP 204"))),
            ):
                # 4 failures: below threshold -> no alert
                for _ in range(4):
                    ow.run_checks(targets, state_file=sf, threshold=5, sender_label="print-pi")
                self.assertEqual(urgent_calls, [])
                # 5th failure: triggers ONE urgent alert
                ow.run_checks(targets, state_file=sf, threshold=5, sender_label="print-pi")
                self.assertEqual(len(urgent_calls), 1)
                # 6th & 7th failure: still suppressed (no spam)
                ow.run_checks(targets, state_file=sf, threshold=5, sender_label="print-pi")
                ow.run_checks(targets, state_file=sf, threshold=5, sender_label="print-pi")
                self.assertEqual(len(urgent_calls), 1)

            # Recovery -> ONE ok alert and state cleared
            with (
                mock.patch.object(ow, "_probe_http", side_effect=ok_probe),
                mock.patch.object(ow.notify_discord, "send_urgent_alert", side_effect=lambda *a, **k: (urgent_calls.append(a[0]) or (True, "HTTP 204"))),
                mock.patch.object(ow.notify_discord, "send_alert", side_effect=lambda *a, **k: (ok_calls.append(a[0]) or (True, "HTTP 204"))),
            ):
                ow.run_checks(targets, state_file=sf, threshold=5, sender_label="print-pi")
                ow.run_checks(targets, state_file=sf, threshold=5, sender_label="print-pi")
            self.assertEqual(len(ok_calls), 1)
            self.assertIn("Recovered", ok_calls[0])

    def test_crontab_schedules_outside_watchdog(self):
        cron = (ROOT / "ops/crontab.txt").read_text(encoding="utf-8")
        self.assertIn("outside_watchdog.py", cron)
