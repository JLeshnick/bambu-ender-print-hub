import contextlib
"""Behavioral regression tests (Phase 10.1).

Unlike much of test_stack.py, these EXECUTE the code under test against real
temp files, SQLite DBs and git repos, instead of grepping source text. Each test
names the audit finding it guards.
"""
import importlib.util
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _load(name: str, rel: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / rel)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


def _git(cwd, *args):
    subprocess.run(
        ["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", *args],
        cwd=cwd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )


@unittest.skipUnless(shutil.which("git"), "git not installed")
class TestRefreshStackVersion(unittest.TestCase):
    """§2.1 — refresh_stack_version() must actually write the branch list."""

    def test_writes_branches_branch_info_and_refreshed_at(self):
        ph = _load("pi_health_behav", "scripts/collect_pi_health.py")
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            origin, stack = td / "origin.git", td / "stack"
            _git(td, "init", "-q", "--bare", "-b", "master", str(origin))
            _git(td, "init", "-q", "-b", "master", str(stack))
            (stack / "VERSION").write_text("9.9.9\n", encoding="utf-8")
            (stack / "ha-config/www").mkdir(parents=True)
            _git(stack, "add", "VERSION")
            _git(stack, "commit", "-q", "-m", "init")
            _git(stack, "remote", "add", "origin", str(origin))
            _git(stack, "push", "-q", "origin", "master")
            _git(stack, "push", "-q", "origin", "master:feat/x-test")

            orig_dir, orig_argv = ph.STACK_DIR, sys.argv
            try:
                ph.STACK_DIR = stack
                sys.argv = ["collect_pi_health.py", "--force-fetch"]
                ph.refresh_stack_version()
            finally:
                ph.STACK_DIR, sys.argv = orig_dir, orig_argv

            out = stack / "ha-config/www/stack_version.json"
            self.assertTrue(out.exists(), "stack_version.json was never written (swallowed exception?)")
            sv = json.loads(out.read_text(encoding="utf-8"))
            self.assertEqual(sv["version"], "9.9.9")
            self.assertEqual(sv["branches"][0], "master")
            self.assertIn("feat/x-test", sv["branches"])
            self.assertTrue(any(b["name"] == "feat/x-test" for b in sv["branch_info"]))
            self.assertIn("refreshed_at", sv)

    def test_programming_error_is_reported_not_swallowed(self):
        """10.3.2: expected git/IO failures stay quiet; a NameError must reach stderr."""
        import contextlib
        import io
        ph = _load("pi_health_behav2", "scripts/collect_pi_health.py")
        with tempfile.TemporaryDirectory() as td:
            stack = Path(td) / "stack"
            _git(Path(td), "init", "-q", "-b", "master", str(stack))
            (stack / "VERSION").write_text("1.0.0\n", encoding="utf-8")
            (stack / "ha-config/www").mkdir(parents=True)
            _git(stack, "add", "VERSION")
            _git(stack, "commit", "-q", "-m", "init")

            def boom():
                return undefined_name_for_test  # noqa: F821  (deliberate NameError)

            orig = (ph.STACK_DIR, sys.argv, ph.get_active_deploy_ref)
            err = io.StringIO()
            try:
                ph.STACK_DIR, sys.argv, ph.get_active_deploy_ref = stack, ["x"], boom
                with contextlib.redirect_stderr(err):
                    ph.refresh_stack_version()  # must not raise (cron safety)
            finally:
                ph.STACK_DIR, sys.argv, ph.get_active_deploy_ref = orig
            self.assertIn("NameError", err.getvalue())

            # Non-repo dir = expected failure: silent.
            err2 = io.StringIO()
            try:
                ph.STACK_DIR, sys.argv = Path(td) / "not-a-repo", ["x"]
                (Path(td) / "not-a-repo").mkdir()
                with contextlib.redirect_stderr(err2):
                    ph.refresh_stack_version()
            finally:
                ph.STACK_DIR, sys.argv = orig[0], orig[1]
            self.assertEqual(err2.getvalue(), "")


class TestVaultLiveViewerSources(unittest.TestCase):
    """§2.2 — the 'live' pid path must resolve the ha-bambulab cache, not NameError."""

    def test_live_pid_resolves_cached_gcode_3mf(self):
        with tempfile.TemporaryDirectory() as td:
            env = {k: td for k in ("PROJECTS_DIR", "ARCHIVED_DIR", "WWW_DIR", "HA_STORAGE_DIR")}
            env["PRINTS_DB_PATH"] = str(Path(td) / "prints.db")
            saved = {k: os.environ.get(k) for k in env}
            os.environ.update(env)
            try:
                vault = _load("vault_behav", "vault/server.py")
            finally:
                for k, v in saved.items():
                    if v is None:
                        os.environ.pop(k, None)
                    else:
                        os.environ[k] = v
            cache = Path(td) / "media/ha-bambulab/SERIAL123/prints/cache"
            cache.mkdir(parents=True)
            import zipfile
            with zipfile.ZipFile(cache / "Benchy.gcode.3mf", "w") as zf:
                zf.writestr("Metadata/plate_1.gcode", "G1 X1 Y1 E1\n")
            src = vault._resolve_viewer_sources("live", "Benchy", "Benchy.gcode")
            self.assertIsNotNone(src["archive_path"])
            self.assertEqual(src["archive_path"].name, "Benchy.gcode.3mf")
            self.assertTrue(src["has_gcode"])


class TestStackStatsFetchPrints(unittest.TestCase):
    """§2.3 / §2.4 — newest-first recents, correct last_print, per-row tags."""

    def _make_db(self, path: Path, rows):
        con = sqlite3.connect(str(path))
        try:
            con.execute(
                "CREATE TABLE prints (id INTEGER PRIMARY KEY, print_name TEXT, status TEXT,"
                " started_at TEXT, finished_at TEXT, duration TEXT, filament TEXT, filament_id TEXT,"
                " filament_weight_g REAL, filament_cost REAL, bed_type TEXT, left_nozzle TEXT,"
                " right_nozzle TEXT, left_weight_g REAL, right_weight_g REAL, left_k_value TEXT,"
                " right_k_value TEXT, tags TEXT, notes TEXT, slicer_settings TEXT, raw_telemetry TEXT)"
            )
            for r in rows:
                con.execute(
                    "INSERT INTO prints (id, print_name, status, started_at, finished_at, duration, tags,"
                    " filament_weight_g, filament_cost, left_k_value, right_k_value)"
                    " VALUES (?,?,?,?,?,?,?,0,0,'','')",
                    r,
                )
            con.commit()
        finally:
            con.close()

    def test_last_and_recent_are_newest_and_tags_do_not_leak(self):
        ss = _load("stack_stats_behav", "ha-config/stack_stats.py")
        rows = [
            (i, f"Print {i}", "Success", f"2026-12-{i:02d}T10:00:00-06:00",
             f"2026-12-{i:02d}T11:00:00-06:00", "1h 0m", "Personal" if i == 14 else "")
            for i in range(1, 16)
        ]
        # Row 15: no parseable timestamps -> previously inherited row 14's "Personal" tag
        rows[14] = (15, "Print 15", "Failed", "", "", "", "")
        with tempfile.TemporaryDirectory() as td:
            db = Path(td) / "prints.db"
            self._make_db(db, rows)
            orig_env, orig_cfg = os.environ.get("PRINTS_DB_PATH"), ss.CONFIG_DIR
            os.environ["PRINTS_DB_PATH"] = str(db)
            ss.CONFIG_DIR = Path(td)  # no www/ -> skips timeline write
            try:
                out = ss.fetch_prints({"TZ": "America/Chicago", "SPOOLMAN_URL": "http://127.0.0.1:9"})
            finally:
                ss.CONFIG_DIR = orig_cfg
                if orig_env is None:
                    os.environ.pop("PRINTS_DB_PATH", None)
                else:
                    os.environ["PRINTS_DB_PATH"] = orig_env

        self.assertNotIn("error", out)
        self.assertEqual(out["last_print"], "Print 15")
        self.assertEqual(out["last_status"], "Failed")
        recent = out["recent_prints"]
        self.assertEqual(len(recent), 12)
        self.assertEqual([r["id"] for r in recent], list(range(15, 3, -1)))
        by_id = {r["id"]: r for r in recent}
        self.assertEqual(by_id[14]["tags"], ["Personal"])
        self.assertEqual(by_id[15]["tags"], [], "tags leaked from the previous row")
        # daily_history must stay chronological (ascending)
        days = [d["d"] for d in out["daily_history"]]
        self.assertEqual(days, sorted(days))



class TestBatch1HygieneAndMaterials(unittest.TestCase):
    """10.3.2, 10.3.4, 10.2.8 follow-up."""

    def test_no_silent_broad_excepts_in_non_vault_scripts(self):
        import ast
        targets = [
            "ha-config/log_print.py",
            "ha-config/stack_stats.py",
            "ha-config/queue_manager.py",
            "ha-config/notify_discord.py",
            "scripts/collect_pi_health.py",
            "scripts/debug-slice.py",
        ]
        found = []
        for rel in targets:
            tree = ast.parse((ROOT / rel).read_text(encoding="utf-8"))
            for node in ast.walk(tree):
                if isinstance(node, ast.Try):
                    for h in node.handlers:
                        is_broad = h.type is None or (
                            isinstance(h.type, ast.Name) and h.type.id in ("Exception", "BaseException")
                        )
                        is_silent = len(h.body) == 1 and isinstance(h.body[0], ast.Pass)
                        if is_broad and is_silent:
                            found.append(f"{rel}:{node.lineno}")
        self.assertEqual(found, [], f"Silent broad except blocks remain: {found}")

    def test_ci_runs_playwright_job(self):
        ci = (ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8")
        self.assertIn("playwright:", ci)
        self.assertIn("make test-ui", ci)
        self.assertIn("npx playwright install --with-deps chromium", ci)

    @unittest.skipUnless(shutil.which("node"), "node not installed")
    def test_detect_material_behavior(self):
        js = (
            "globalThis.window = { location: { hostname: 'localhost', protocol: 'http:' } };"
            "const { detectMaterial } = await import('./ha-config/www/bambu-hub/core/util.js');"
            "const cases = ["
            "  ['Bambu PETG-CF Black', 'PETG-CF'],"
            "  ['Bambu PLA-CF', 'PLA-CF'],"
            "  ['PA-CF Core', 'PA-CF'],"
            "  ['Generic PETG Translucent', 'PETG'],"
            "  ['Sunlu PLA+ White', 'PLA'],"
            "  ['eSUN ABS', 'ABS'],"
            "  ['Polymaker ASA', 'ASA'],"
            "  ['Bambu TPU 95A', 'TPU'],"
            "  ['Nylon PA12', 'PA'],"
            "  ['Prusament PC Blend', 'PC'],"
            "  ['Mystery Spool', 'Other'],"
            "  ['', 'Other'],"
            "];"
            "for (const [inp, exp] of cases) {"
            "  const got = detectMaterial(inp);"
            "  if (got !== exp) throw new Error(`${inp}: expected ${exp}, got ${got}`);"
            "}"
        )
        res = subprocess.run(
            ["node", "--input-type=module", "-e", js],
            cwd=ROOT,
            capture_output=True,
            text=True,
        )
        self.assertEqual(res.returncode, 0, res.stderr or res.stdout)


class TestBatch2VaultRoutesAndLocking(unittest.TestCase):
    """10.3.1, 7.2, 9.6 gap, 10.3.2 (vault/server.py)."""

    def test_no_silent_broad_excepts_in_vault(self):
        import ast
        tree = ast.parse((ROOT / "vault/server.py").read_text(encoding="utf-8"))
        found = []
        for node in ast.walk(tree):
            if isinstance(node, ast.Try):
                for h in node.handlers:
                    is_broad = h.type is None or (
                        isinstance(h.type, ast.Name) and h.type.id in ("Exception", "BaseException")
                    )
                    is_silent = len(h.body) == 1 and isinstance(h.body[0], ast.Pass)
                    if is_broad and is_silent:
                        found.append(f"vault/server.py:{node.lineno}")
        self.assertEqual(found, [], f"Silent broad except blocks remain: {found}")

    def test_resolve_safe_child_blocks_traversal(self):
        vs = _load("vault_safe_child_behav", "vault/server.py")
        with tempfile.TemporaryDirectory() as td:
            base = Path(td)
            ok = vs._resolve_safe_child(base, "model.3mf")
            self.assertEqual(ok, (base / "model.3mf").resolve())
            self.assertIsNone(vs._resolve_safe_child(base, "../etc/passwd"))
            self.assertIsNone(vs._resolve_safe_child(base, "/etc/passwd"))
            self.assertIsNone(vs._resolve_safe_child(base, "."))
            self.assertIsNone(vs._resolve_safe_child(base, ""))

    def test_vault_route_table_streaming_upload_download_delete(self):
        import http.client
        import io
        import threading
        import zipfile
        from unittest import mock

        vs = _load("vault_http_behav", "vault/server.py")
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as zf:
            zf.writestr("[Content_Types].xml", "<Types/>")
            zf.writestr("Metadata/model_settings.config", '<config><plate/></config>')
        sample_3mf = buf.getvalue()

        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            orig = (vs.PROJECTS_DIR, vs.LIBRARY_DIR, vs.WWW_DIR, vs.LINKS_DB_PATH, vs.INDEX_PATH, vs.LINKS_OUT_PATH, vs.ARCHIVE_MAP_PATH, vs.TIMELINE_PATH)
            vs.PROJECTS_DIR = td / "projects"
            vs.LIBRARY_DIR = td / "projects/library"
            vs.WWW_DIR = td / "www"
            vs.LINKS_DB_PATH = td / "projects/links.json"
            vs.INDEX_PATH = td / "www/print_projects.json"
            vs.LINKS_OUT_PATH = td / "www/print_links.json"
            vs.ARCHIVE_MAP_PATH = td / "projects/.archive_map.json"
            vs.TIMELINE_PATH = td / "www/print_timeline.json"
            vs.LIBRARY_DIR.mkdir(parents=True, exist_ok=True)
            vs.WWW_DIR.mkdir(parents=True, exist_ok=True)
            vs.TIMELINE_PATH.write_text('{"prints":[]}', encoding="utf-8")

            server = vs.ThreadingVaultServer(("127.0.0.1", 0), vs.VaultHandler)
            port = server.server_address[1]
            t = threading.Thread(target=server.serve_forever, daemon=True)
            t.start()
            try:
                with mock.patch.object(vs, "verify_ha_token", lambda h: h == "Bearer ok"):
                    # /api/health is public
                    c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                    c.request("GET", "/api/health")
                    r = c.getresponse(); body = r.read(); c.close()
                    self.assertEqual(r.status, 200)
                    h_body = json.loads(body)
                    self.assertEqual(h_body.get("status"), "ok")
                    self.assertIn("prints_db_ok", h_body)

                    # Auth guard on route table
                    c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                    c.request("GET", "/api/master")
                    r = c.getresponse(); r.read(); c.close()
                    self.assertEqual(r.status, 401)

                    # Streaming upload via POST /api/master
                    c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                    c.request("POST", "/api/master", body=sample_3mf, headers={
                        "Authorization": "Bearer ok",
                        "X-Filename": "stream_test.3mf",
                        "Content-Length": str(len(sample_3mf)),
                    })
                    r = c.getresponse(); up = json.loads(r.read()); c.close()
                    self.assertEqual(r.status, 200)
                    self.assertEqual(up["file"], "stream_test.3mf")
                    self.assertTrue(up["info"]["editable"])
                    self.assertFalse(list(vs.LIBRARY_DIR.glob(".upload.*.tmp")))

                    # Download back byte-for-byte
                    c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                    c.request("GET", "/api/master/stream_test.3mf", headers={"Authorization": "Bearer ok"})
                    r = c.getresponse(); dl = r.read(); c.close()
                    self.assertEqual(r.status, 200)
                    self.assertEqual(dl, sample_3mf)

                    # Traversal blocked
                    c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                    c.request("GET", "/api/master/..%2Flinks.json", headers={"Authorization": "Bearer ok"})
                    r = c.getresponse(); r.read(); c.close()
                    self.assertEqual(r.status, 404)

                    # Oversized JSON body returns 413
                    c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                    c.request("POST", "/api/link", body=b"x" * 70000, headers={
                        "Authorization": "Bearer ok",
                        "Content-Length": "70000",
                    })
                    r = c.getresponse(); err = json.loads(r.read()); c.close()
                    self.assertEqual(r.status, 413)
                    self.assertIn("64 KB", err["error"])

                    # Delete master file
                    c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                    c.request("DELETE", "/api/master/stream_test.3mf", headers={"Authorization": "Bearer ok"})
                    r = c.getresponse(); d = json.loads(r.read()); c.close()
                    self.assertEqual(r.status, 200)
                    self.assertEqual(d["status"], "trashed")
                    self.assertFalse((vs.LIBRARY_DIR / "stream_test.3mf").exists())
            finally:
                server.shutdown()
                server.server_close()
                t.join(timeout=2)
                (vs.PROJECTS_DIR, vs.LIBRARY_DIR, vs.WWW_DIR, vs.LINKS_DB_PATH, vs.INDEX_PATH, vs.LINKS_OUT_PATH, vs.ARCHIVE_MAP_PATH, vs.TIMELINE_PATH) = orig

    def test_queue_and_timeline_use_unique_tmp_and_leave_no_leaks(self):
        qm = _load("qm_lock_behav", "ha-config/queue_manager.py")
        ss = _load("ss_lock_behav", "ha-config/stack_stats.py")
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            qm.WWW_DIR = td
            qm.QUEUE_FILE = td / "print_queue.json"
            qm._save_queue({"items": [{"id": "1", "name": "Part"}]})
            self.assertEqual(list(td.glob("*.tmp")), [])
            self.assertTrue(qm.QUEUE_FILE.exists())

            state_dir = td / "state"
            state_dir.mkdir()
            orig_cfg, orig_state = ss.CONFIG_DIR, ss.STATE_DIR
            ss.CONFIG_DIR, ss.STATE_DIR = td, state_dir
            try:
                ss.write_print_timeline([{"id": 1, "start_ms": 1000}], "America/Chicago")
            finally:
                ss.CONFIG_DIR, ss.STATE_DIR = orig_cfg, orig_state
            self.assertEqual(list(state_dir.glob("*.tmp")), [])
            self.assertTrue((state_dir / "print_timeline.json").exists())


class TestBatch11ABugsLocksAndCleanup(unittest.TestCase):
    """Behavioral regression tests for Phase 11 Batch 11A (11A.1 - 11A.6)."""

    def test_queue_restore_preserves_all_fields_and_done_status(self):
        import io
        from contextlib import redirect_stdout

        qm = _load("qm_11a_behav", "ha-config/queue_manager.py")
        qm._refresh_ha_sensor = lambda: None
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            qm.WWW_DIR = td
            qm.QUEUE_FILE = td / "print_queue.json"

            # Add an active High-priority job with full metadata
            buf = io.StringIO()
            with redirect_stdout(buf):
                qm._run_action("add", {
                    "name": "Cable Clip",
                    "priority": "High",
                    "material": "PETG",
                    "filament": "Bambu PETG HF Black",
                    "color": "#111111",
                    "spool_id": 24,
                    "nozzle": "0.6mm",
                    "est_grams": 42.6,
                    "est_duration": "1h 25m",
                    "notes": r'Path C:\models\"clip"',
                    "cover_url": "/local/snapshots/clip.jpg",
                    "source_print_id": 88,
                })
            added = json.loads(buf.getvalue())["item"]
            self.assertEqual(added["est_grams"], 42.6)
            self.assertEqual(added["est_duration"], "1h 25m")
            self.assertEqual(added["spool_id"], 24)
            self.assertEqual(added["source_print_id"], 88)

            # Delete and restore (Undo Delete) -> every field + original id/created_ms preserved
            with redirect_stdout(io.StringIO()):
                qm._run_action("delete", {"id": added["id"]})
            self.assertEqual(qm._load_queue()["items"], [])

            with redirect_stdout(io.StringIO()):
                qm._run_action("restore", added)
            restored = qm._load_queue()["items"][0]
            self.assertEqual(restored["id"], added["id"])
            self.assertEqual(restored["status"], "queued")
            self.assertEqual(restored["priority"], "High")
            self.assertEqual(restored["nozzle"], "0.6mm")
            self.assertEqual(restored["est_grams"], 42.6)
            self.assertEqual(restored["est_duration"], "1h 25m")
            self.assertEqual(restored["cover_url"], "/local/snapshots/clip.jpg")
            self.assertEqual(restored["source_print_id"], 88)
            self.assertEqual(restored["spool_id"], 24)

            # Mark done, clear_done, and restore (Undo Clear Done) -> preserves 'done' status
            with redirect_stdout(io.StringIO()):
                qm._run_action("status", {"id": added["id"], "status": "done"})
            done_snap = qm._load_queue()["items"][0]
            self.assertEqual(done_snap["status"], "done")
            with redirect_stdout(io.StringIO()):
                qm._run_action("clear_done", {})
            self.assertEqual(qm._load_queue()["items"], [])
            with redirect_stdout(io.StringIO()):
                qm._run_action("restore", {**done_snap, "spool_id": ""})
            restored_done = qm._load_queue()["items"][0]
            self.assertEqual(restored_done["status"], "done")
            self.assertIsNone(restored_done["spool_id"])

    def test_discord_spool_remaining_uses_physical_spool_id_first(self):
        lp = _load("lp_11a_behav", "ha-config/log_print.py")
        spools = [
            {"id": 14, "archived": True, "remaining_weight": 0.0, "filament": {"id": 13}},
            {"id": 29, "archived": False, "remaining_weight": 1000.0, "filament": {"id": 13}},
            {"id": 24, "archived": False, "remaining_weight": 612.4, "filament": {"id": 13}},
            {"id": 31, "archived": False, "remaining_weight": 440.0, "filament": {"id": 19}},
        ]
        # Physical spool #24 wins over archived #14 and shelf #29 sharing filament F13
        self.assertEqual(
            lp.format_used_spool_remaining(spools, "24", "13"),
            "#24: 612.4g left",
        )
        # Dual-spool print preserves physical spool order
        self.assertEqual(
            lp.format_used_spool_remaining(spools, "31, 24", "19, 13"),
            "#31: 440.0g left, #24: 612.4g left",
        )
        # Legacy fallback without spool_id skips archived spool #14
        self.assertEqual(
            lp.format_used_spool_remaining(spools, "", "13"),
            "1000.0g left, 612.4g left",
        )

    def test_vault_concurrent_links_and_makerworld_sqlite_persistence(self):
        import contextlib
        import sqlite3
        import threading

        vs = _load("vault_11a_behav", "vault/server.py")
        ps = _load("ps_11a_behav", "ha-config/prints_schema.py")
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            orig = (vs.PROJECTS_DIR, vs.LIBRARY_DIR, vs.LINKS_DB_PATH, vs.PRINTS_DB_PATH)
            vs.PROJECTS_DIR = td / "projects"
            vs.LIBRARY_DIR = td / "projects/library"
            vs.LINKS_DB_PATH = td / "projects/links.json"
            vs.PRINTS_DB_PATH = td / "prints.db"
            try:
                # 1. Concurrent _edit_links_db transactions must never clobber sibling updates
                barrier = threading.Barrier(8)
                errors = []

                def worker(i: int):
                    try:
                        barrier.wait(timeout=5)
                        with vs._edit_links_db() as db:
                            db["links"][str(100 + i)] = [f"part_{i}.3mf"]
                    except Exception as exc:
                        errors.append(exc)

                threads = [threading.Thread(target=worker, args=(i,)) for i in range(8)]
                for t in threads:
                    t.start()
                for t in threads:
                    t.join(timeout=5)
                self.assertEqual(errors, [])
                saved = vs._load_links_db()["links"]
                self.assertEqual(len(saved), 8)

                # 2. _sync_makerworld_urls_db writes new URLs to SQLite and restores rotated cloud entries
                with contextlib.closing(sqlite3.connect(str(vs.PRINTS_DB_PATH))) as conn:
                    ps.ensure_schema(conn)
                    conn.execute(
                        "INSERT INTO prints (id, print_name, status, started_at, makerworld_url) VALUES (1, 'Gridfinity Bin', 'Success', '2026-12-20T10:00:00', '')"
                    )
                    conn.execute(
                        "INSERT INTO prints (id, print_name, status, started_at, makerworld_url) VALUES (2, 'Old Clip', 'Success', '2026-11-01T10:00:00', 'https://makerworld.com/en/models/99999')"
                    )
                    conn.commit()

                merged = vs._sync_makerworld_urls_db({
                    "1": {"url": "https://makerworld.com/en/models/12345#profileId-678", "title": "Gridfinity Bin", "model_id": "12345"}
                })
                self.assertEqual(merged["2"]["url"], "https://makerworld.com/en/models/99999")
                with contextlib.closing(sqlite3.connect(str(vs.PRINTS_DB_PATH))) as conn:
                    r1 = conn.execute("SELECT makerworld_url FROM prints WHERE id = 1").fetchone()[0]
                    self.assertEqual(r1, "https://makerworld.com/en/models/12345#profileId-678")
            finally:
                (vs.PROJECTS_DIR, vs.LIBRARY_DIR, vs.LINKS_DB_PATH, vs.PRINTS_DB_PATH) = orig

    def test_shell_command_backslash_and_quote_escaping(self):
        import shlex

        cfg = (ROOT / "ha-config/configuration.yaml").read_text(encoding="utf-8")
        self.assertNotIn("card-mod.js", cfg)
        self.assertIn("replace('\\\\', '\\\\\\\\') | replace('\"', '\\\\\"')", cfg)

        # Simulate Jinja's | replace('\\', '\\\\') | replace('"', '\\"') on tricky JSON containing \ and "
        raw_json = json.dumps({"name": '1/4" Adapter', "notes": r"C:\prints\test"})
        escaped = raw_json.replace("\\", "\\\\").replace('"', '\\"')
        rendered_cmd = f'python3 /config/queue_manager.py add "{escaped}"'
        parts = shlex.split(rendered_cmd)
        self.assertEqual(json.loads(parts[3]), {"name": '1/4" Adapter', "notes": r"C:\prints\test"})

    def test_frontend_batch_11a_undo_search_zoom_and_h2h(self):
        hub = ROOT / "ha-config/www/bambu-hub"
        self.assertFalse((hub / "cards/printer-control.js").exists())
        idx = (hub / "index.js").read_text(encoding="utf-8")
        self.assertNotIn("printer-control", idx)

        pq = (hub / "cards/print-queue.js").read_text(encoding="utf-8")
        self.assertNotIn("est_hours", pq)
        self.assertIn('callQueueAction(this._hass, "restore"', pq)
        self.assertIn("source_print_id: it.source_print_id ?? null", pq)

        ams = (hub / "cards/ams-graphic.js").read_text(encoding="utf-8")
        ss = (hub / "core/spool-shelf-shared.js").read_text(encoding="utf-8")
        self.assertIn("renderSharedShelfInnerHtml", ams)
        self.assertIn('id="inv-no-match"', ss)

        pm = (hub / "modal/print-modal.js").read_text(encoding="utf-8")
        self.assertIn("background: var(--bh-tooltip-bg,", pm)

        bd = (hub / "cards/breakdown.js").read_text(encoding="utf-8")
        self.assertIn("showShare = true", bd)
        self.assertIn('${tot > 0 ? `${gp}%` : "—"}', bd)


class TestBatch11BDeployBackupAndRestore(unittest.TestCase):
    """Behavioral regression tests for Phase 11 Batch 11B (11B.1 - 11B.3)."""

    def test_deploy_fail_closed_guard_and_attempt_tracking(self):
        dep = (ROOT / "deploy.sh").read_text(encoding="utf-8")
        self.assertIn("is_safe_idle_status()", dep)
        self.assertIn("idle|finish|failed|offline) return 0 ;;", dep)
        self.assertIn('assert_printer_safe_for_deploy "preflight"', dep)
        self.assertIn('assert_printer_safe_for_deploy "docker-compose-up"', dep)
        self.assertIn("LAST_ATTEMPT_JSON=", dep)
        self.assertIn('if [[ "$VERIFY_STATUS" == "PASS" ]]; then', dep)

    def test_backup_wal_rw_mount_atomic_part_and_post_snapshot_janitor(self):
        bkp = (ROOT / "backup-3dprints.sh").read_text(encoding="utf-8")
        # 11B.2: WAL prints.db directory must NOT be mounted :ro
        self.assertNotIn("/prints_db:ro", bkp)
        self.assertIn('-v "$STACK_DIR/files/db:/prints_db"', bkp)
        # Fail-closed HA idle check
        self.assertIn('return False, "missing_ha_token"', bkp)
        self.assertIn('if pstate in ("idle", "finish", "failed", "offline"):', bkp)
        # Atomic FTPS .part download + size check before os.replace
        self.assertIn('part = out_tl / f".{fn}.part.{os.getpid()}"', bkp)
        self.assertIn("Incomplete FTPS download", bkp)
        # Step [5/5] USB janitor runs AFTER Step [2/5] DB snapshot and Step [3/5] config archive
        self.assertLess(bkp.index("[2/5] Online SQLite"), bkp.index("[5/5] Post-backup X2D USB janitor"))

    def test_restore_drill_validates_schema_rows_and_timestamp_skew(self):
        import contextlib
        import re
        import shutil
        import sqlite3
        import tarfile

        ps = _load("ps_11b_behav", "ha-config/prints_schema.py")
        restore_py_src = (ROOT / "ops/restore-test.sh").read_text(encoding="utf-8")
        m_heredoc = re.search(r"<< 'PYEOF'\n(.*?)\nPYEOF", restore_py_src, re.S)
        self.assertIsNotNone(m_heredoc)
        embedded_py = m_heredoc.group(1)

        import datetime as _dt
        _now_s = _dt.datetime.now().strftime("%Y-%m-%d_%H-%M")
        def build_fixture(td: Path, print_rows: int = 1, db_stamp: str = _now_s, cfg_stamp: str = _now_s, uv_override: int | None = None):
            db_dir = td / "db_unpack"
            cfg_dir = td / "cfg_unpack"
            if db_dir.exists():
                shutil.rmtree(db_dir)
            if cfg_dir.exists():
                shutil.rmtree(cfg_dir)
            (db_dir / "prints").mkdir(parents=True)
            (db_dir / "spoolman").mkdir(parents=True)
            (db_dir / "spoolmansync").mkdir(parents=True)

            with contextlib.closing(sqlite3.connect(str(db_dir / "prints/prints.db"))) as c:
                ps.ensure_schema(c)
                if uv_override is not None:
                    c.execute(f"PRAGMA user_version = {uv_override}")
                for i in range(print_rows):
                    c.execute(
                        "INSERT INTO prints (print_name, status, started_at) VALUES (?, 'Success', '2026-12-21T10:00:00')",
                        (f"Part {i}",),
                    )
                c.commit()
            with contextlib.closing(sqlite3.connect(str(db_dir / "spoolman/spoolman.db"))) as c:
                c.execute("CREATE TABLE spool (id INTEGER PRIMARY KEY, archived BOOLEAN)")
                c.execute("INSERT INTO spool (id, archived) VALUES (1, 0)")
                c.commit()
            with contextlib.closing(sqlite3.connect(str(db_dir / "spoolmansync/spoolmansync.db"))) as c:
                c.execute("CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT)")
                c.commit()

            for rel in (
                ".env",
                "docker-compose.yml",
                "ha-config/configuration.yaml",
                "ha-config/automations.yaml",
                "ha-config/dashboard-3d-printing.json",
                "ha-config/www/bambu-hub/index.js",
                "ha-config/www/bambu-3d-viewer.js",
                "vault/server.py",
                "ops/crontab.txt",
            ):
                fp = cfg_dir / rel
                fp.parent.mkdir(parents=True, exist_ok=True)
                fp.write_text("# fixture\n", encoding="utf-8")

            # Verify tarballs also pack cleanly for completeness
            with tarfile.open(td / f"apps-db-{db_stamp}.tar.gz", "w:gz") as tf:
                for sub in ("prints", "spoolman", "spoolmansync"):
                    tf.add(db_dir / sub, arcname=sub)
            return db_dir, cfg_dir, f"apps-db-{db_stamp}.tar.gz", f"stack-config-{cfg_stamp}.tar.gz"

        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            # 1. Valid backup -> exits 0
            db_d, cfg_d, db_n, cfg_n = build_fixture(td, print_rows=2)
            r_ok = subprocess.run(
                [sys.executable, "-c", embedded_py, str(db_d), str(cfg_d), db_n, cfg_n, "0"],
                capture_output=True, text=True,
            )
            self.assertEqual(r_ok.returncode, 0, r_ok.stdout + r_ok.stderr)
            self.assertIn("RESTORE DRILL PASSED", r_ok.stdout)

            # 2. Empty prints table -> exits 1
            db_d, cfg_d, db_n, cfg_n = build_fixture(td, print_rows=0)
            r_empty = subprocess.run(
                [sys.executable, "-c", embedded_py, str(db_d), str(cfg_d), db_n, cfg_n, "0"],
                capture_output=True, text=True,
            )
            self.assertNotEqual(r_empty.returncode, 0)
            self.assertIn("has 0 rows", r_empty.stdout)

            # 3. Stale timestamp skew (>30m) -> exits 1
            db_d, cfg_d, db_n, cfg_n = build_fixture(td, print_rows=1, db_stamp="2026-12-20_03-00", cfg_stamp="2026-12-21_03-00")
            r_skew = subprocess.run(
                [sys.executable, "-c", embedded_py, str(db_d), str(cfg_d), db_n, cfg_n, "0"],
                capture_output=True, text=True,
            )
            self.assertNotEqual(r_skew.returncode, 0)
            self.assertIn("timestamp skew too large", r_skew.stdout)

            # 4. Outdated schema user_version -> exits 1
            db_d, cfg_d, db_n, cfg_n = build_fixture(td, print_rows=1, uv_override=1)
            r_uv = subprocess.run(
                [sys.executable, "-c", embedded_py, str(db_d), str(cfg_d), db_n, cfg_n, "0"],
                capture_output=True, text=True,
            )
            self.assertNotEqual(r_uv.returncode, 0)
            self.assertIn("user_version", r_uv.stdout)


class TestBatch11CModalEditorNavAndVaultQueue(unittest.TestCase):
    """Behavioral regression tests for Phase 11 Batch 11C (11C.1 - 11C.3)."""

    def test_vault_queue_and_print_update_http_end_to_end(self):
        import contextlib
        import sqlite3
        import threading
        import urllib.error
        import urllib.request

        vs = _load("vault_11c_behav", "vault/server.py")
        ps = _load("ps_11c_behav", "ha-config/prints_schema.py")

        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            orig = (vs.WWW_DIR, vs.PRINTS_DB_PATH, vs.verify_ha_token)
            vs.WWW_DIR = td / "www"
            vs.PRINTS_DB_PATH = td / "prints.db"
            vs.WWW_DIR.mkdir(parents=True, exist_ok=True)
            vs.verify_ha_token = lambda h: h == "Bearer test-ok"

            with contextlib.closing(sqlite3.connect(str(vs.PRINTS_DB_PATH))) as conn:
                ps.ensure_schema(conn)
                conn.execute(
                    "INSERT INTO prints (id, print_name, status, started_at, filament_weight_g, filament_cost, spool_id, notes) "
                    "VALUES (7, 'AMS Riser', 'Failed', '2026-12-21T08:00:00', 120.0, 2.40, '19', '')"
                )
                conn.commit()
            (vs.WWW_DIR / "print_timeline.json").write_text(
                json.dumps({"prints": [{"id": 7, "name": "AMS Riser", "status": "Failed", "weight_g": 120.0, "cost": 2.40, "spool_id": "19", "notes": ""}]}),
                encoding="utf-8",
            )

            srv = vs.ThreadingVaultServer(("127.0.0.1", 0), vs.VaultHandler)
            port = srv.server_address[1]
            t = threading.Thread(target=srv.serve_forever, daemon=True)
            t.start()
            try:
                def req_json(method: str, path: str, body: dict | None = None):
                    data = json.dumps(body).encode("utf-8") if body is not None else None
                    r = urllib.request.Request(
                        f"http://127.0.0.1:{port}{path}",
                        data=data,
                        headers={"Authorization": "Bearer test-ok", "Content-Type": "application/json"},
                        method=method,
                    )
                    try:
                        with urllib.request.urlopen(r, timeout=5) as resp:
                            return resp.status, json.loads(resp.read())
                    except urllib.error.HTTPError as e:
                        return e.code, json.loads(e.read())

                # 11C.3: Queue CRUD over HTTP
                code, q0 = req_json("GET", "/api/queue")
                self.assertEqual(code, 200)
                self.assertEqual(q0["items"], [])

                code, q_add = req_json("POST", "/api/queue", {
                    "action": "add",
                    "payload": {"name": "Nozzle Wiper", "priority": "High", "est_grams": 14.5, "est_duration": "32m", "spool_id": 24},
                })
                self.assertEqual(code, 200)
                item = q_add["item"]
                self.assertEqual(item["est_grams"], 14.5)
                self.assertEqual(len(q_add["queue"]["items"]), 1)

                code, q_st = req_json("POST", "/api/queue", {"action": "status", "payload": {"id": item["id"], "status": "done"}})
                self.assertEqual(code, 200)
                self.assertEqual(q_st["queue"]["items"][0]["status"], "done")

                code, q_clr = req_json("POST", "/api/queue", {"action": "clear_done", "payload": {}})
                self.assertEqual(code, 200)
                self.assertEqual(q_clr["queue"]["items"], [])

                code, q_res = req_json("POST", "/api/queue", {"action": "restore", "payload": q_st["queue"]["items"][0]})
                self.assertEqual(code, 200)
                self.assertEqual(q_res["queue"]["items"][0]["status"], "done")
                self.assertEqual(q_res["queue"]["items"][0]["est_duration"], "32m")

                # 11C.1: Inline Print Record Update over HTTP + timeline sync + validation
                code, upd = req_json("POST", "/api/print/7/update", {
                    "status": "Cancelled",
                    "weight_g": 64.2,
                    "cost": 1.28,
                    "spool_id": "#24, 31",
                    "notes": "Stopped early after test fit",
                })
                self.assertEqual(code, 200)
                self.assertEqual(upd["updated"]["status"], "Cancelled")
                self.assertEqual(upd["updated"]["spool_id"], "24, 31")

                with contextlib.closing(sqlite3.connect(str(vs.PRINTS_DB_PATH))) as conn:
                    row = conn.execute("SELECT status, filament_weight_g, filament_cost, spool_id, notes FROM prints WHERE id = 7").fetchone()
                self.assertEqual(row, ("Cancelled", 64.2, 1.28, "24, 31", "Stopped early after test fit"))

                tl = json.loads((vs.WWW_DIR / "print_timeline.json").read_text(encoding="utf-8"))
                self.assertEqual(tl["prints"][0]["status"], "Cancelled")
                self.assertEqual(tl["prints"][0]["spool_id"], "24, 31")
                self.assertEqual(tl["prints"][0]["notes"], "Stopped early after test fit")

                # Validation & 404 checks
                code_bad, _ = req_json("POST", "/api/print/7/update", {"status": "InvalidStatus"})
                self.assertEqual(code_bad, 400)
                code_bad_sid, _ = req_json("POST", "/api/print/7/update", {"spool_id": "abc"})
                self.assertEqual(code_bad_sid, 400)
                code_404, _ = req_json("POST", "/api/print/999/update", {"notes": "ghost"})
                self.assertEqual(code_404, 404)
            finally:
                srv.shutdown()
                srv.server_close()
                (vs.WWW_DIR, vs.PRINTS_DB_PATH, vs.verify_ha_token) = orig

    def test_frontend_11c_modal_nav_editor_and_dev_fallback(self):
        hub = ROOT / "ha-config/www/bambu-hub"
        pm = (hub / "modal/print-modal.js").read_text(encoding="utf-8")
        self.assertNotIn("<select", pm)
        self.assertIn("btn-prev-p", pm)
        self.assertIn("btn-next-p", pm)
        self.assertIn("ArrowLeft", pm)
        self.assertIn("ArrowRight", pm)
        self.assertIn("edit-print-box", pm)
        self.assertIn("updatePrintRecord(hass, p.id", pm)

        pl = (hub / "cards/print-log.js").read_text(encoding="utf-8")
        self.assertIn("this._lastFiltered = filtered;", pl)
        self.assertIn("bambu-print-updated", pl)

        api = (hub / "core/api.js").read_text(encoding="utf-8")
        self.assertIn('vaultFetch(hass, "/api/queue"', api)
        self.assertIn('manage_print_queue', api)  # automatic --dev fallback preserved


class TestBatch11DCaptureSpoolsAndMismatch(unittest.TestCase):
    """Behavioral regression tests for Phase 11 Batch 11D (11D.1 - 11D.3)."""

    def test_schema_v4_backfill_and_blob_free_stack_stats(self):
        import contextlib
        import sqlite3

        ps = _load("ps_11d_behav", "ha-config/prints_schema.py")
        ss = _load("ss_11d_behav", "ha-config/stack_stats.py")

        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            db_path = td / "prints.db"
            cfg_dir = td / "cfg"
            (cfg_dir / "www").mkdir(parents=True)

            # Build a v3 DB with a multi-spool same-profile print and a dual-material print, then migrate -> v4
            with contextlib.closing(sqlite3.connect(str(db_path))) as conn:
                for ver, fn in ps.MIGRATIONS[:3]:
                    with conn:
                        fn(conn)
                        conn.execute(f"PRAGMA user_version = {ver}")
                conn.execute(
                    "INSERT INTO prints (id, print_name, status, started_at, finished_at, duration, filament, filament_id, spool_id, filament_weight_g, filament_cost, slicer_settings) "
                    "VALUES (1, 'Auto Refill Job', 'Success', '2026-12-20T10:00:00-06:00', '2026-12-20T11:00:00-06:00', '1h 0m', 'Bambu PLA Basic Green', '13', '19, 24', 80.0, 1.60, 'Filament 1: PLA [80g]')"
                )
                conn.execute(
                    "INSERT INTO prints (id, print_name, status, started_at, finished_at, duration, filament, filament_id, spool_id, filament_weight_g, filament_cost, slicer_settings) "
                    "VALUES (2, 'Dual Bracket', 'Success', '2026-12-21T09:00:00-06:00', '2026-12-21T10:30:00-06:00', '1h 30m', 'Bambu PETG HF Black, Bambu PLA Support', '21, 30', '31, 35', 100.0, 2.50, 'Filament 1: PETG [75g] | Filament 2: PLA [25g]')"
                )
                conn.commit()

            before_v, after_v = ps.migrate(db_path, verbose=False)
            self.assertEqual((before_v, after_v), (3, ps.LATEST_VERSION))

            with contextlib.closing(sqlite3.connect(str(db_path))) as conn:
                ps_rows_1 = conn.execute("SELECT spool_id, filament_id, material, grams FROM print_spools WHERE print_id = 1 ORDER BY seq ASC").fetchall()
                self.assertEqual(ps_rows_1, [(19, 13, "PLA", 40.0), (24, 13, "PLA", 40.0)])
                ps_rows_2 = conn.execute("SELECT spool_id, filament_id, material, grams FROM print_spools WHERE print_id = 2 ORDER BY seq ASC").fetchall()
                self.assertEqual(ps_rows_2, [(31, 21, "PETG", 75.0), (35, 30, "PLA", 25.0)])

            orig_cfg, orig_state = ss.CONFIG_DIR, ss.STATE_DIR
            orig_env = os.environ.get("PRINTS_DB_PATH")
            ss.CONFIG_DIR = cfg_dir
            ss.STATE_DIR = cfg_dir / "state"
            os.environ["PRINTS_DB_PATH"] = str(db_path)
            try:
                stats = ss.fetch_prints({"TZ": "America/Chicago", "SPOOLMAN_URL": "http://127.0.0.1:9"})
                mats = {m["material"]: m["grams"] for m in stats["material_stats"]}
                self.assertAlmostEqual(mats["PLA"], 105.0, places=1)
                self.assertAlmostEqual(mats["PETG"], 75.0, places=1)

                tl = json.loads((cfg_dir / "state/print_timeline.json").read_text(encoding="utf-8"))
                self.assertTrue(tl["prints"][0]["has_slicer"])
                self.assertNotIn("slicer_settings", tl["prints"][0])
                self.assertEqual([s["spool_id"] for s in tl["prints"][0]["spools"]], [19, 24])
            finally:
                ss.CONFIG_DIR, ss.STATE_DIR = orig_cfg, orig_state
                if orig_env is None:
                    os.environ.pop("PRINTS_DB_PATH", None)
                else:
                    os.environ["PRINTS_DB_PATH"] = orig_env

    def test_run_key_dedupe_insert_before_enrichment_and_index_aligned_spools(self):
        import contextlib
        import sqlite3

        lp = _load("lp_11d_behav", "ha-config/log_print.py")

        # 1. Two quick back-to-back runs with different start_ts produce distinct run_keys
        def fake_find_state(dom, suf, default=""):
            if suf == "print_weight":
                return {"state": "50", "attributes": {"tray 1": 20.0, "tray 2": 30.0}}
            return {"state": default, "attributes": {}}

        rk1 = lp.build_run_key(fake_find_state, 1766320000.0, "Quick Clip")
        rk2 = lp.build_run_key(fake_find_state, 1766320180.0, "Quick Clip")
        self.assertNotEqual(rk1, rk2)
        self.assertEqual(rk1, lp.build_run_key(fake_find_state, 1766320000.0, "Quick Clip"))

        # 2. Two rolls sharing Filament ID 13 stay index-aligned across filament_ids, names, spool_ids, and spool_rows
        spools = [
            {"id": 19, "location": "AMS Tray 1", "extra": {}, "filament": {"id": 13, "name": "PLA Matte Green", "material": "PLA", "color_hex": "00AE42", "vendor": {"name": "Bambu Lab"}}},
            {"id": 24, "location": "AMS Tray 2", "extra": {}, "filament": {"id": 13, "name": "PLA Matte Green", "material": "PLA", "color_hex": "00AE42", "vendor": {"name": "Bambu Lab"}}},
        ]
        fids, fnames, sids, srows = lp.resolve_used_spool_rows({}, fake_find_state, spools, True, False, 50.0, 0.0)
        self.assertEqual(fids, "13, 13")
        self.assertEqual(sids, "19, 24")
        self.assertEqual(len([x.strip() for x in fnames.split(",")]), 2)
        self.assertEqual([(r["spool_id"], r["grams"]) for r in srows], [(19, 20.0), (24, 30.0)])

        # 3. Core insert succeeds before enrichment, UNIQUE(run_key) blocks duplicate, and enrichment updates cleanly
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            orig_db_env = os.environ.get("PRINTS_DB_PATH")
            orig_snap = lp.SNAPSHOT_DIR
            os.environ["PRINTS_DB_PATH"] = str(td / "prints.db")
            lp.SNAPSHOT_DIR = td / "snaps"
            lp.SNAPSHOT_DIR.mkdir(parents=True)
            try:
                rec = {
                    "Print Name": "Quick Clip",
                    "Status": "Success",
                    "Started At": "2026-12-21T11:00:00-06:00",
                    "Finished At": "2026-12-21T11:05:00-06:00",
                    "Duration": "5m",
                    "Filament": fnames,
                    "Filament ID": fids,
                    "Spool ID": sids,
                    "Filament Weight (g)": 50.0,
                    "Filament Cost ($)": 1.0,
                    "Slicer Settings": "",
                }
                pid = lp._insert_sqlite_print(rec, run_key=rk1, spool_rows=srows)
                self.assertGreater(pid, 0)

                # Duplicate run_key raises IntegrityError
                with self.assertRaises(sqlite3.IntegrityError):
                    lp._insert_sqlite_print(rec, run_key=rk1, spool_rows=srows)

                # Enrichment attaches slicer_settings, cover, and snapshot afterward
                snap = lp.SNAPSHOT_DIR / "clip.jpg"
                snap.write_bytes(b"\xff\xd8\xff" + b"x" * 300)
                rec["Slicer Settings"] = "Layer: 0.2mm | Filament 1: PLA [50g]"
                lp._update_sqlite_enrichment(pid, rec, b"\x89PNG" + b"y" * 300, snap, srows)

                with contextlib.closing(sqlite3.connect(str(td / "prints.db"))) as conn:
                    row = conn.execute("SELECT slicer_settings, cover_file, snapshot_file, run_key FROM prints WHERE id = ?", (pid,)).fetchone()
                    ps_cnt = conn.execute("SELECT COUNT(*) FROM print_spools WHERE print_id = ?", (pid,)).fetchone()[0]
                self.assertEqual(row, ("Layer: 0.2mm | Filament 1: PLA [50g]", f"covers/{pid}.png", "clip.jpg", rk1))
                self.assertEqual(ps_cnt, 2)
            finally:
                lp.SNAPSHOT_DIR = orig_snap
                if orig_db_env is None:
                    os.environ.pop("PRINTS_DB_PATH", None)
                else:
                    os.environ["PRINTS_DB_PATH"] = orig_db_env

    def test_ams_graphic_physical_spool_last_print_and_mismatch_strip(self):
        ams = (ROOT / "ha-config/www/bambu-hub/cards/ams-graphic.js").read_text(encoding="utf-8")
        # 11D.2: Shelf Last Print indexes by physical spool_id and does not bleed onto unused rolls (via shared shelf)
        ss = (ROOT / "ha-config/www/bambu-hub/core/spool-shelf-shared.js").read_text(encoding="utf-8")
        self.assertIn("renderSharedShelfInnerHtml", ams)
        self.assertIn("bySpool", ss)
        self.assertIn("No print recorded for #${spool.id}", ss)
        # 11D.3: Stale vs conflict distinction, 120 threshold parity, tooltip warning, and Fix Slot strip
        self.assertIn("hexDist(hwColor, c) > 120", ams)
        self.assertIn("syncStale", ams)
        self.assertIn("ams-mismatch-strip", ams)
        self.assertIn("btn-fix-slot", ams)


if __name__ == "__main__":
    unittest.main()


class TestBatch11ReviewFixes(unittest.TestCase):
    """Regressions found in the independent 11A-11D cross-validation pass."""

    def test_vault_and_queue_manager_share_one_queue_lock(self):
        # R.1: Vault /api/queue and the HA shell_command fallback must flock the SAME file
        vs = _load("vault_r1_behav", "vault/server.py")
        qm_src = (ROOT / "ha-config/queue_manager.py").read_text(encoding="utf-8")
        self.assertIn(f'WWW_DIR / "{vs.QUEUE_LOCK_NAME}"', qm_src)

    @unittest.skipUnless(hasattr(os, "chmod") and os.name == "posix", "POSIX permissions")
    def test_vault_lock_opens_read_only_lock_file_owned_by_other_uid(self):
        # R.1b: HA (root) creates .print_queue.lock 0644; Vault (uid 1000) must still lock it
        vs = _load("vault_r1b_behav", "vault/server.py")
        with tempfile.TemporaryDirectory() as td:
            lock = Path(td) / vs.QUEUE_LOCK_NAME
            lock.write_text("", encoding="utf-8")
            os.chmod(lock, 0o444)
            with vs._queue_file_lock(Path(td)):
                pass

    def test_notes_only_edit_preserves_print_spools_attribution(self):
        # R.2: the modal always posts every field; a notes-only edit must not rewrite material
        import contextlib

        vs = _load("vault_r2_behav", "vault/server.py")
        ps = _load("ps_r2_behav", "ha-config/prints_schema.py")
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            orig = (vs.PRINTS_DB_PATH, vs.WWW_DIR, vs.SPOOLMAN_URL)
            vs.PRINTS_DB_PATH, vs.WWW_DIR, vs.SPOOLMAN_URL = td / "prints.db", td, "http://127.0.0.1:1"
            try:
                with contextlib.closing(sqlite3.connect(str(vs.PRINTS_DB_PATH))) as c:
                    for ver, fn in ps.MIGRATIONS[:3]:
                        with c:
                            fn(c)
                            c.execute(f"PRAGMA user_version = {ver}")
                    c.execute(
                        "INSERT INTO prints (id, print_name, status, started_at, filament, filament_id, spool_id,"
                        " filament_weight_g, slicer_settings) VALUES (5, 'Bracket', 'Success', '2026-12-21', "
                        "'Polymaker PETG Black, Bambu PLA Support', '12, 30', '', 100, "
                        "'Filament 1: PETG [75g] | Filament 2: PLA [25g]')"
                    )
                    c.commit()
                    ps.ensure_schema(c)
                    before = c.execute("SELECT material, grams FROM print_spools WHERE print_id=5 ORDER BY seq").fetchall()
                self.assertEqual(before, [("PETG", 75.0), ("PLA", 25.0)])

                code, res = vs.update_print_record(5, {"status": "Success", "weight_g": 100, "cost": 0, "spool_id": "", "notes": "post-mortem"})
                self.assertEqual(code, 200)
                self.assertNotIn("spools", res["updated"])  # nothing attribution-related changed
                with contextlib.closing(sqlite3.connect(str(vs.PRINTS_DB_PATH))) as c:
                    after = c.execute("SELECT material, grams FROM print_spools WHERE print_id=5 ORDER BY seq").fetchall()
                self.assertEqual(after, before)

                # Assigning spool IDs keeps material + proportional grams, only swaps spool_id
                code, res = vs.update_print_record(5, {"spool_id": "31, 35", "weight_g": 80})
                self.assertEqual(code, 200)
                self.assertEqual([(s["spool_id"], s["material"], s["grams"]) for s in res["updated"]["spools"]],
                                 [(31, "PETG", 60.0), (35, "PLA", 20.0)])

                code, _ = vs.update_print_record(999, {"notes": "ghost"})
                self.assertEqual(code, 404)
            finally:
                vs.PRINTS_DB_PATH, vs.WWW_DIR, vs.SPOOLMAN_URL = orig

    def test_restore_drill_accepts_legacy_date_only_tarball_names(self):
        # R.3: pre-11B backups are named apps-db-YYYY-MM-DD.tar.gz (date +%F)
        import re

        src = (ROOT / "ops/restore-test.sh").read_text(encoding="utf-8")
        embedded = re.search(r"<< 'PYEOF'\n(.*?)\nPYEOF", src, re.S).group(1)
        ns: dict = {}
        fn_src = re.search(r"(def parse_stamp\(fn: str\):.*?)\n\n", embedded, re.S).group(1)
        exec("import datetime, re\n" + fn_src, ns)
        self.assertEqual(ns["parse_stamp"]("apps-db-2026-12-20.tar.gz")[1], False)
        self.assertIsNotNone(ns["parse_stamp"]("apps-db-2026-12-20.tar.gz")[0])
        self.assertEqual(ns["parse_stamp"]("stack-config-2026-12-21_05-30.tar.gz")[1], True)

    def test_backup_keeps_failure_trap_and_timestamped_archive_dirs(self):
        # R.4 / R.5: 11B rewrite dropped the Discord failure trap and the
        # "<stamp>_<name>/" layout vault/_match_archived_3mfs() depends on
        src = (ROOT / "backup-3dprints.sh").read_text(encoding="utf-8")
        self.assertIn("trap cleanup EXIT", src)
        self.assertIn('--alert "Nightly Backup Failed"', src)
        self.assertIn('dest_dir = out_3mf / f"{stamp}_{clean}"', src)
        self.assertNotIn("out_3mf / src.parent.name", src)
        vault_src = (ROOT / "vault/server.py").read_text(encoding="utf-8")
        self.assertIn(r'(\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2})_', vault_src)

    def test_frontend_dev_fallbacks_and_notes_display(self):
        # R.6 - R.8: --dev preview traps + invalid style.display value
        hub = ROOT / "ha-config/www/bambu-hub"
        api = (hub / "core/api.js").read_text(encoding="utf-8")
        self.assertIn("print not found", api.lower())
        self.assertNotIn("(!data || !data.error)", api)
        self.assertIn('restore: "add"', api)
        self.assertNotIn('err.message.startsWith("Queue HTTP ")', api)
        pm = (hub / "modal/print-modal.js").read_text(encoding="utf-8")
        self.assertNotIn('"display:none;";', pm)


class TestBatch11ERemoteSafetyPack(unittest.TestCase):
    """Behavioral tests for Phase 11 Batch 11E (remote triage, bed interlock, watchdogs, print_pauses)."""

    def _fresh_db(self, td: Path):
        import contextlib
        ps = _load("ps_11e_behav", "ha-config/prints_schema.py")
        db = td / "prints.db"
        with contextlib.closing(sqlite3.connect(str(db))) as c:
            ps.ensure_schema(c)
        return ps, db

    def test_schema_v5_print_pauses_and_lifecycle_linking(self):
        import contextlib

        rt = _load("rt_11e_behav", "ha-config/remote_triage.py")
        with tempfile.TemporaryDirectory() as td:
            ps, db = self._fresh_db(Path(td))
            self.assertGreaterEqual(ps.LATEST_VERSION, 5)
            with contextlib.closing(sqlite3.connect(str(db))) as c:
                cols = {r[1] for r in c.execute("PRAGMA table_info(print_pauses)")}
                self.assertTrue({"print_id", "run_key", "paused_at", "resumed_at", "paused_s", "reason", "end_reason", "hms_code"} <= cols)
                ctx = {"task": "Gridfinity Bin", "progress": 42.0, "layer": 120, "total_layers": 300, "active_tray": "AMS 1 Tray 2"}
                rk = "run:1766320000:job"
                p1 = rt.open_pause(c, ctx, rk, "0700_2000_0002_0001", "", now_iso="2026-12-21T10:00:00-06:00")
                # Re-fired automation is idempotent
                self.assertEqual(rt.open_pause(c, ctx, rk, "", "", now_iso="2026-12-21T10:00:05-06:00"), p1)
                self.assertEqual(rt.close_open_pauses(c, rk, now_iso="2026-12-21T10:12:30-06:00"), 1)
                p2 = rt.open_pause(c, ctx, rk, "", "", now_iso="2026-12-21T11:00:00-06:00")
                self.assertNotEqual(p1, p2)
                # Print ends while still paused -> log_print closes it as ended_paused
                self.assertEqual(rt.close_open_pauses(c, None, end_reason="ended_paused", now_iso="2026-12-21T11:05:00-06:00"), 1)
                c.execute("INSERT INTO prints (id, print_name, status, started_at) VALUES (9, 'Gridfinity Bin', 'Cancelled', '2026-12-21T09:30:00-06:00')")
                c.commit()
                self.assertEqual(rt.link_pauses_to_print(c, 9, rk, "2026-12-21T09:30:00-06:00", "2026-12-21T11:05:00-06:00"), 2)
                rows = c.execute("SELECT print_id, paused_s, end_reason, resumed_at != '' FROM print_pauses ORDER BY id").fetchall()
            self.assertEqual(rows, [(9, 750.0, "resumed", 1), (9, 300.0, "ended_paused", 1)])

    def test_time_window_linking_without_run_key(self):
        import contextlib

        rt = _load("rt_11e_win", "ha-config/remote_triage.py")
        with tempfile.TemporaryDirectory() as td:
            _, db = self._fresh_db(Path(td))
            with contextlib.closing(sqlite3.connect(str(db))) as c:
                rt.open_pause(c, {"task": "A"}, "", "", "", now_iso="2026-12-21T10:30:00-06:00")
                rt.open_pause(c, {"task": "B"}, "other", "", "", now_iso="2026-12-22T10:30:00-06:00")
                rt.close_open_pauses(c, None, now_iso="2026-12-22T10:40:00-06:00")
                n = rt.link_pauses_to_print(c, 1, "", "2026-12-21T10:00:00-06:00", "2026-12-21T12:00:00-06:00")
                self.assertEqual(n, 1)
                self.assertEqual(c.execute("SELECT COUNT(*) FROM print_pauses WHERE print_id IS NULL").fetchone()[0], 1)

    def test_hms_decode_and_alert_text(self):
        rt = _load("rt_11e_hms", "ha-config/remote_triage.py")
        states = {
            "binary_sensor.x2d_00m00a000000000_hms_errors": {"state": "on", "attributes": {
                "Count": 1, "1-Error": "HMS_0700_2000_0002_0001: AMS1 Slot2 filament may be tangled", "1-Wiki": "https://wiki"}},
            "binary_sensor.x2d_00m00a000000000_print_error": {"state": "off", "attributes": {}},
            "sensor.x2d_00m00a000000000_task_name": {"state": "Benchy", "attributes": {}},
            "sensor.x2d_00m00a000000000_print_progress": {"state": "37", "attributes": {}},
            "sensor.x2d_00m00a000000000_current_layer": {"state": "88", "attributes": {}},
            "sensor.x2d_00m00a000000000_total_layer_count": {"state": "240", "attributes": {}},
        }
        orig = rt.ltn.PRINTER_PREFIX
        rt.ltn.PRINTER_PREFIX = "x2d_00m00a000000000"
        try:
            fs = rt.make_find_state(states)
            lines, primary, pe = rt.decode_hms(fs)
            self.assertEqual(primary, "0700_2000_0002_0001")
            self.assertEqual(pe, "")
            self.assertEqual(len(lines), 1)
            self.assertIn("tangled", lines[0])
            title, msg, level, _ = rt.build_alert("stuck_pause", rt.job_context(fs), lines)
            self.assertIn("30+", title)
            self.assertIn("37% · layer 88/240", msg)
            self.assertIn("• HMS 0700_2000_0002_0001", msg)
            self.assertEqual(level, "error")
            self.assertEqual(rt._norm_code("hms_0300-8003"), "0300_8003")
        finally:
            rt.ltn.PRINTER_PREFIX = orig

    def test_pause_reason_endpoint_and_pause_stats(self):
        import contextlib

        vs = _load("vault_11e_behav", "vault/server.py")
        ss = _load("ss_11e_behav", "ha-config/stack_stats.py")
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            _, db = self._fresh_db(td)
            orig = (vs.PRINTS_DB_PATH, vs.WWW_DIR)
            vs.PRINTS_DB_PATH, vs.WWW_DIR = db, td
            try:
                with contextlib.closing(sqlite3.connect(str(db))) as c:
                    c.execute("INSERT INTO prints (id, print_name, status, started_at) VALUES (3, 'Clip', 'Success', '2026-12-21')")
                    c.execute("INSERT INTO print_pauses (id, print_id, paused_at, paused_s, progress_pct) VALUES (11, 3, '2026-12-21T10:00:00', 600, 55)")
                    c.commit()
                (td / "print_timeline.json").write_text(json.dumps({"prints": [{"id": 3, "pauses": [{"id": 11, "reason": ""}]}]}), encoding="utf-8")
                code, res = vs.update_pause_reason(11, "Spool tangle / jam" + "x" * 200)
                self.assertEqual(code, 200)
                self.assertEqual(len(res["reason"]), 80)
                tl = json.loads((td / "print_timeline.json").read_text(encoding="utf-8"))
                self.assertTrue(tl["prints"][0]["pauses"][0]["reason"].startswith("Spool tangle"))
                self.assertEqual(vs.update_pause_reason(999, "x")[0], 404)
            finally:
                vs.PRINTS_DB_PATH, vs.WWW_DIR = orig

        st = ss.summarize_pauses(
            [{"s": 600, "pct": 55, "reason": "Spool tangle / jam", "end": "resumed"},
             {"s": 120, "layer": 10, "layers": 100, "hms": "0700_8010", "end": "ended_paused"}],
            ["Success", "Cancelled", "Success", "Failed"],
        )
        self.assertEqual((st["count"], st["lost_minutes"], st["ended_paused"], st["per_100_prints"]), (2, 12.0, 1, 50.0))
        self.assertEqual(st["pct_buckets"][5], 1)
        self.assertEqual(st["pct_buckets"][1], 1)

    def test_v4_db_reports_409_for_pause_reason(self):
        import contextlib

        vs = _load("vault_11e_409", "vault/server.py")
        ps = _load("ps_11e_409", "ha-config/prints_schema.py")
        with tempfile.TemporaryDirectory() as td:
            db = Path(td) / "prints.db"
            with contextlib.closing(sqlite3.connect(str(db))) as c:
                for ver, fn in ps.MIGRATIONS[:4]:
                    with c:
                        fn(c)
                        c.execute(f"PRAGMA user_version = {ver}")
            orig = vs.PRINTS_DB_PATH
            vs.PRINTS_DB_PATH = db
            try:
                self.assertEqual(vs.update_pause_reason(1, "x")[0], 409)
            finally:
                vs.PRINTS_DB_PATH = orig

    def test_ha_config_wires_safety_pack(self):
        auto = (ROOT / "ha-config/automations.yaml").read_text(encoding="utf-8")
        for aid in ("x2d_bed_occupied_on_finish", "x2d_bed_occupied_clear_on_door_cycle", "x2d_pause_log",
                    "x2d_watchdog_stuck_pause", "x2d_watchdog_offline_mid_print"):
            self.assertIn(f"- id: {aid}", auto)
        self.assertEqual(auto.count("service: shell_command.remote_triage_alert"), 4)
        cfg = (ROOT / "ha-config/configuration.yaml").read_text(encoding="utf-8")
        self.assertIn("x2d_bed_occupied:", cfg)
        self.assertIn("remote_triage.py alert", cfg)
        self.assertIn("regex_replace('[^a-z_]', '')", cfg)  # kind can never inject argv

    @unittest.skipUnless(shutil.which("node"), "node not installed")
    def test_preflight_js_behavior(self):
        mod = (ROOT / "ha-config/www/bambu-hub/core/preflight.js").resolve().as_uri()
        r = subprocess.run(["node", str(ROOT / "tests/js/preflight.test.mjs"), mod], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("all 9 behavioral checks passed", r.stdout)

    @unittest.skipUnless(shutil.which("node"), "node not installed")
    def test_color_js_behavior(self):
        mod = (ROOT / "ha-config/www/bambu-hub/core/color.js").resolve().as_uri()
        r = subprocess.run(["node", str(ROOT / "tests/js/color.test.mjs"), mod], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("all checks passed", r.stdout)

    @unittest.skipUnless(shutil.which("node"), "node not installed")
    def test_printer_filter_js_behavior(self):
        pf = (ROOT / "ha-config/www/bambu-hub/core/printer-filter.js").resolve().as_uri()
        ea = (ROOT / "ha-config/www/bambu-hub/core/ender-assets.js").resolve().as_uri()
        r = subprocess.run(
            ["node", str(ROOT / "tests/js/printer-filter.test.mjs"), pf, ea],
            capture_output=True, text=True,
        )
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("all behavioral checks passed", r.stdout)

    def test_every_config_python_script_is_tracked_by_git(self):
        # ha-config/* is gitignored by default; a new /config/*.py referenced by a shell_command
        # or command_line sensor that is not whitelisted would silently never reach the Pi.
        import re
        cfg = (ROOT / "ha-config/configuration.yaml").read_text(encoding="utf-8")
        scripts = sorted(set(re.findall(r"/config/([A-Za-z0-9_]+\.py)", cfg)))
        self.assertIn("remote_triage.py", scripts)
        for name in scripts:
            r = subprocess.run(["git", "check-ignore", "-q", f"ha-config/{name}"], cwd=ROOT)
            self.assertNotEqual(r.returncode, 0, f"ha-config/{name} is gitignored but referenced by configuration.yaml")

    @unittest.skipUnless(os.name == "posix" and shutil.which("bash"), "POSIX bash")
    def test_backup_failure_trap_fires_on_early_mkdir_failure(self):
        # R.4: trap must be installed before the first mkdir and use the script's own notifier
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            (td / "ha-config").mkdir()
            src = (ROOT / "backup-3dprints.sh").read_text(encoding="utf-8").replace(
                "exec 9>/tmp/print-pi-backup.lock", f"exec 9>{td}/lock")
            (td / "backup-3dprints.sh").write_text(src, encoding="utf-8")
            (td / "ha-config/notify_discord.py").write_text(
                "import sys, pathlib\npathlib.Path(__file__).with_name('called.txt').write_text(' '.join(sys.argv[1:]))\n",
                encoding="utf-8")
            (td / "blocker").write_text("", encoding="utf-8")
            r = subprocess.run(["bash", str(td / "backup-3dprints.sh")], env={**os.environ, "STACK_DIR": str(td / "blocker/sub")},
                               capture_output=True, text=True)
            self.assertNotEqual(r.returncode, 0)
            self.assertIn("Nightly Backup Failed", (td / "ha-config/called.txt").read_text(encoding="utf-8"))


class TestMultiPrinterPrep(unittest.TestCase):
    """Multi-printer printer_id prep."""

    def test_mig_8_upgrades_v7_db_with_backup_and_defaults(self):
        ps = _load("prints_schema_mp_test", "ha-config/prints_schema.py")
        self.assertGreaterEqual(ps.LATEST_VERSION, 8)
        self.assertEqual(ps.normalize_printer_id("Ender 3 S1 Plus"), "ender_s1_plus")
        self.assertEqual(ps.normalize_printer_id("S1+"), "ender_s1_plus")
        self.assertEqual(ps.normalize_printer_id(""), "x2d")
        self.assertEqual(ps.normalize_printer_id("unknown"), "x2d")

        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            db = td / "prints.db"
            bak_dir = td / "backups"
            conn = sqlite3.connect(str(db))
            for ver, fn in ps.MIGRATIONS:
                if ver <= 7:
                    fn(conn)
                    conn.execute(f"PRAGMA user_version = {ver}")
            conn.execute(
                "INSERT INTO prints (print_name, status, started_at, filament_weight_g, filament_cost) "
                "VALUES ('Legacy X2D Print', 'Success', '2026-12-01 10:00:00', 42.5, 1.25)"
            )
            conn.execute(
                "INSERT INTO print_pauses (print_id, paused_at) VALUES (1, '2026-12-01 10:15:00')"
            )
            conn.commit()
            conn.close()

            before, after = ps.migrate(db, backup_dir=bak_dir, verbose=False)
            self.assertEqual((before, after), (7, ps.LATEST_VERSION))
            baks = list(bak_dir.glob("pre-migrate-v7-*.db"))
            self.assertEqual(len(baks), 1, "expected pre-migrate-v7 snapshot")

            # Re-run is idempotent
            self.assertEqual(ps.migrate(db, backup_dir=bak_dir, verbose=False), (ps.LATEST_VERSION, ps.LATEST_VERSION))

            conn = sqlite3.connect(str(db))
            row = conn.execute("SELECT printer_id FROM prints WHERE id = 1").fetchone()
            prow = conn.execute("SELECT printer_id FROM print_pauses WHERE id = 1").fetchone()
            idxs = {r[1] for r in conn.execute("PRAGMA index_list(prints)").fetchall()}
            conn.close()
            self.assertEqual(row[0], "x2d")
            self.assertEqual(prow[0], "x2d")
            self.assertIn("idx_prints_printer_id", idxs)

    def test_queue_manager_and_vault_preserve_printer_id(self):
        qm = _load("queue_manager_mp_test", "ha-config/queue_manager.py")
        vs = _load("vault_server_mp_test", "vault/server.py")
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            qm.WWW_DIR = td
            qm.WWW_DIR = td
            qm.QUEUE_FILE = td / "print_queue.json"
            qm._refresh_ha_sensor = lambda: None
            vs.WWW_DIR = str(td)

            qm._run_action("add", {"name": "X2D Box"})
            qm._run_action("add", {"name": "Ender Vase", "printer_id": "S1+"})
            status, res = vs.mutate_queue_data("add", {"name": "Ender Bracket", "printer_id": "ender_s1_plus"})
            self.assertEqual(status, 200)
            self.assertEqual(res["item"]["printer_id"], "ender_s1_plus")

            items = {it["name"]: it for it in vs.read_queue_data()["items"]}
            self.assertEqual(items["X2D Box"]["printer_id"], "x2d")
            self.assertEqual(items["Ender Vase"]["printer_id"], "ender_s1_plus")
            self.assertEqual(items["Ender Bracket"]["printer_id"], "ender_s1_plus")

    def test_stack_stats_emits_printer_id_and_by_printer(self):
        ps = _load("prints_schema_ss_test", "ha-config/prints_schema.py")
        ss = _load("stack_stats_mp_test", "ha-config/stack_stats.py")
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            (td / "www").mkdir()
            db = td / "prints.db"
            ps.migrate(db, verbose=False)
            conn = sqlite3.connect(str(db))
            conn.execute(
                "INSERT INTO prints (printer_id, print_name, status, started_at, finished_at, duration, filament_weight_g, filament_cost) "
                "VALUES ('x2d', 'Plate A', 'Success', '2026-12-20 10:00:00', '2026-12-20 11:00:00', '1h 0m', 50.0, 1.50)"
            )
            conn.execute(
                "INSERT INTO prints (printer_id, print_name, status, started_at, finished_at, duration, filament_weight_g, filament_cost) "
                "VALUES ('ender_s1_plus', 'Benchy', 'Success', '2026-12-21 12:00:00', '2026-12-21 12:30:00', '30m', 12.0, 0.30)"
            )
            conn.execute(
                "INSERT INTO prints (printer_id, print_name, status, started_at, finished_at, duration, filament_weight_g, filament_cost) "
                "VALUES ('ender_s1_plus', 'Failed Cube', 'Failed', '2026-12-22 09:00:00', '2026-12-22 09:15:00', '15m', 4.0, 0.10)"
            )
            conn.commit()
            conn.close()

            orig_cfg, orig_state = ss.CONFIG_DIR, ss.STATE_DIR
            orig_env = os.environ.get("PRINTS_DB_PATH")
            try:
                ss.CONFIG_DIR = td
                ss.STATE_DIR = td / "state"
                os.environ["PRINTS_DB_PATH"] = str(db)
                stats = ss.fetch_prints({"TZ": "America/Chicago"})
            finally:
                ss.CONFIG_DIR, ss.STATE_DIR = orig_cfg, orig_state
                if orig_env is None:
                    os.environ.pop("PRINTS_DB_PATH", None)
                else:
                    os.environ["PRINTS_DB_PATH"] = orig_env

            self.assertEqual(stats["total_prints"], 3)
            self.assertEqual(stats["by_printer"]["x2d"]["total_prints"], 1)
            self.assertEqual(stats["by_printer"]["x2d"]["success_rate"], 100.0)
            self.assertEqual(stats["by_printer"]["ender_s1_plus"]["total_prints"], 2)
            self.assertEqual(stats["by_printer"]["ender_s1_plus"]["success_rate"], 50.0)
            self.assertAlmostEqual(stats["by_printer"]["ender_s1_plus"]["total_grams"], 16.0, places=1)
            tl = json.loads((td / "state/print_timeline.json").read_text(encoding="utf-8"))
            self.assertEqual(tl["by_printer"]["ender_s1_plus"]["failed_count"], 1)
            self.assertEqual({p["printer_id"] for p in tl["prints"]}, {"x2d", "ender_s1_plus"})
            self.assertEqual({r["printer_id"] for r in stats["recent_prints"]}, {"x2d", "ender_s1_plus"})


class TestEnderLogger(unittest.TestCase):
    """Behavioral tests for ha-config/log_ender_print.py (Phase 3B)."""

    def test_filament_math_and_duration_formatting(self):
        le = _load("log_ender_print_math", "ha-config/log_ender_print.py")
        # 1000mm of 1.75mm PLA (~2.405 cm3 * 1.24 g/cm3 ~= 2.98g)
        g = le.filament_mm_to_grams(1000.0, 1.75, 1.24, "PLA")
        self.assertAlmostEqual(g, 2.98, places=2)
        self.assertEqual(le.filament_mm_to_grams(0, 1.75, 1.24, "PLA"), 0.0)
        self.assertEqual(le.format_duration(3720), "1h 2m")
        self.assertEqual(le.format_duration(180), "3m")
        self.assertEqual(le.normalize_status("complete"), "Success")
        self.assertEqual(le.normalize_status("cancelled"), "Cancelled")
        self.assertEqual(le.normalize_status("error"), "Failed")

    def test_log_pause_resume_and_idempotent_insert(self):
        le = _load("log_ender_print_flow", "ha-config/log_ender_print.py")
        ps = _load("prints_schema_el_test", "ha-config/prints_schema.py")
        env = {"TZ": "America/Chicago"}
        snap = {
            "base_url": "",
            "spool_id": 14,
            "status": {
                "print_stats": {
                    "filename": "calibration_benchy.gcode",
                    "state": "complete",
                    "print_duration": 2700.0,
                    "filament_used": 4100.0,
                    "info": {"current_layer": 120, "total_layer": 120},
                },
                "display_status": {"progress": 0.45},
            },
            "metadata": {
                "print_start_time": 1766400000,
                "slicer": "OrcaSlicer",
                "layer_height": 0.2,
                "nozzle_diameter": 0.4,
            },
        }
        spool = {
            "id": 14,
            "price": 20.0,
            "initial_weight": 1000.0,
            "filament": {
                "id": 7,
                "name": "PLA Matte Black",
                "material": "PLA",
                "color_hex": "111111",
                "density": 1.24,
                "diameter": 1.75,
                "vendor": {"name": "ELEGOO"},
            },
        }

        with tempfile.TemporaryDirectory() as td:
            db = Path(td) / "prints.db"
            ps.migrate(db, verbose=False)

            p_res = le.log_pause(db, "pause", snap, "filament swap", env)
            self.assertTrue(p_res["ok"])

            rec, spool_rows = le._build_record(snap, spool, None, env)
            self.assertEqual(rec["printer_id"], "ender_s1_plus")
            self.assertEqual(rec["print_name"], "calibration benchy")
            self.assertEqual(rec["filament"], "ELEGOO PLA Matte Black")
            self.assertEqual(rec["spool_id"], "14")
            self.assertAlmostEqual(rec["filament_weight_g"], 12.23, places=1)
            self.assertAlmostEqual(rec["filament_cost"], 0.24, places=2)

            pid1, ins1 = le.insert_ender_print(db, rec, spool_rows)
            pid2, ins2 = le.insert_ender_print(db, rec, spool_rows)
            self.assertTrue(ins1)
            self.assertFalse(ins2)
            self.assertEqual(pid1, pid2)

            conn = sqlite3.connect(str(db))
            p_row = conn.execute("SELECT printer_id, status, spool_id FROM prints WHERE id = ?", (pid1,)).fetchone()
            sp_row = conn.execute("SELECT spool_id, material, color_hex FROM print_spools WHERE print_id = ?", (pid1,)).fetchone()
            pz_row = conn.execute("SELECT print_id, end_reason FROM print_pauses WHERE id = ?", (p_res["pause_id"],)).fetchone()
            conn.close()

            self.assertEqual(p_row, ("ender_s1_plus", "Success", "14"))
            self.assertEqual(sp_row, (14, "PLA", "#111111"))
            self.assertEqual(pz_row, (pid1, "ended_paused"))


class TestEnderAuditFixes(unittest.TestCase):
    """Regression tests for multi-printer audit fixes (tz, pause isolation, Vault proxy, backups, UI)."""

    def test_ender_timestamps_iso_tz_zero_drift_with_stack_stats(self):
        le = _load("log_ender_tz_test", "ha-config/log_ender_print.py")
        ss = _load("stack_stats_tz_test", "ha-config/stack_stats.py")
        import datetime
        from zoneinfo import ZoneInfo

        tz = ZoneInfo("America/Chicago")
        # 2026-12-22 20:00:00-06:00 (epoch 1797991200)
        start_epoch = int(datetime.datetime(2026, 12, 22, 20, 0, 0, tzinfo=tz).timestamp())
        end_epoch = start_epoch + 1800
        snap = {
            "base_url": "",
            "spool_id": 7,
            "status": {
                "print_stats": {
                    "filename": "folder/test_cube.gcode",
                    "state": "complete",
                    "print_duration": 1800.0,
                    "total_duration": 1920.0,
                    "filament_used": 2000.0,
                }
            },
            "history_job": {
                "filename": "folder/test_cube.gcode",
                "start_time": start_epoch,
                "end_time": end_epoch,
            },
            "metadata": {"nozzle_diameter": 0.4},
        }
        rec, _ = le._build_record(snap, None, "Success", {"TZ": "America/Chicago"})
        self.assertIn("-06:00", rec["started_at"])
        self.assertIn("-06:00", rec["finished_at"])
        self.assertEqual(rec["left_nozzle"], "Ender S1+ 0.4mm")

        # stack_stats.to_local_dt must preserve exact 20:00 local hour (no 6h UTC shift!)
        dt_start = ss.to_local_dt(rec["started_at"], tz)
        dt_end = ss.to_local_dt(rec["finished_at"], tz)
        self.assertEqual((dt_start.hour, dt_start.minute), (20, 0))
        self.assertEqual((dt_end.hour, dt_end.minute), (20, 30))

    def test_simultaneous_x2d_and_ender_pause_isolation_and_linking(self):
        le = _load("log_ender_iso_test", "ha-config/log_ender_print.py")
        rt = _load("remote_triage_iso_test", "ha-config/remote_triage.py")
        ps = _load("prints_schema_iso_test", "ha-config/prints_schema.py")
        import datetime
        from zoneinfo import ZoneInfo

        tz = ZoneInfo("America/Chicago")
        env = {"TZ": "America/Chicago"}
        now_dt = datetime.datetime.now(tz)
        t_start = (now_dt - datetime.timedelta(minutes=20)).isoformat(timespec="seconds")
        t_pause = (now_dt - datetime.timedelta(minutes=10)).isoformat(timespec="seconds")
        t_finish = (now_dt + datetime.timedelta(seconds=5)).isoformat(timespec="seconds")

        snap = {
            "base_url": "",
            "spool_id": 7,
            "status": {
                "print_stats": {
                    "filename": "dual_test.gcode",
                    "state": "complete",
                    "print_duration": 1200.0,
                    "total_duration": 1200.0,
                    "filament_used": 1000.0,
                },
                "display_status": {"progress": 0.5},
            },
            "metadata": {},
        }

        with tempfile.TemporaryDirectory() as td:
            db = Path(td) / "prints.db"
            ps.migrate(db, verbose=False)

            # 1. Ender pauses (and duplicate pause trigger must be idempotent)
            e_p1 = le.log_pause(db, "pause", snap, "runout", env)
            e_p1_dup = le.log_pause(db, "pause", snap, "runout", env)
            self.assertEqual(e_p1["pause_id"], e_p1_dup["pause_id"])
            self.assertTrue(e_p1_dup.get("already_open"))

            # 2. Simultaneously X2D pauses, then X2D print finishes
            conn = sqlite3.connect(str(db))
            x_p1 = rt.open_pause(conn, {"task": "X2D Box", "progress": 50}, "x2d:run1", "", "", now_iso=t_pause)
            cur = conn.execute(
                "INSERT INTO prints (printer_id, print_name, status, started_at, finished_at, duration) "
                "VALUES ('x2d', 'X2D Box', 'Success', ?, ?, '20m')",
                (t_start, t_finish),
            )
            x2d_pid = int(cur.lastrowid)
            conn.commit()
            closed = rt.close_open_pauses(conn, None, end_reason="ended_paused", now_iso=t_finish)
            linked = rt.link_pauses_to_print(conn, x2d_pid, "x2d:run1", t_start, t_finish)
            self.assertEqual(closed, 1)
            self.assertEqual(linked, 1)

            # Ender's open pause must remain untouched (still open & unlinked)!
            ep_row = conn.execute(
                "SELECT print_id, resumed_at, end_reason FROM print_pauses WHERE id = ?",
                (e_p1["pause_id"],),
            ).fetchone()
            self.assertEqual(ep_row, (None, "", ""))
            conn.close()

            # 3. Ender resumes pause #1, then opens pause #2 and finishes while paused
            res = le.log_pause(db, "resume", None, "", env)
            self.assertTrue(res["closed"])
            e_p2 = le.log_pause(db, "pause", snap, "cancelled mid-pause", env)
            self.assertNotEqual(e_p2["pause_id"], e_p1["pause_id"])

            rec, spool_rows = le._build_record(snap, None, "Cancelled", env)
            ender_pid, ins = le.insert_ender_print(db, rec, spool_rows, tz_name="America/Chicago")
            self.assertTrue(ins)

            conn = sqlite3.connect(str(db))
            rows = {
                r[0]: r[1:]
                for r in conn.execute(
                    "SELECT id, printer_id, print_id, end_reason, paused_s FROM print_pauses"
                ).fetchall()
            }
            conn.close()
            # X2D pause stayed attached to x2d_pid
            self.assertEqual(rows[x_p1][0], "x2d")
            self.assertEqual(rows[x_p1][1], x2d_pid)
            # BOTH resumed pause #1 AND ended_paused pause #2 linked to ender_pid!
            self.assertEqual(rows[e_p1["pause_id"]][1], ender_pid)
            self.assertEqual(rows[e_p1["pause_id"]][2], "resumed")
            self.assertEqual(rows[e_p2["pause_id"]][1], ender_pid)
            self.assertEqual(rows[e_p2["pause_id"]][2], "ended_paused")
            self.assertIsNotNone(rows[e_p2["pause_id"]][3])

    def test_ender_history_fallback_and_subfolder_thumbnail_paths(self):
        le = _load("log_ender_hist_test", "ha-config/log_ender_print.py")
        self.assertEqual(
            le._thumbnail_candidate_paths("cal/benchy.gcode", ".thumbs/benchy-300x300.png"),
            ["cal/.thumbs/benchy-300x300.png", ".thumbs/benchy-300x300.png"],
        )
        # Simulates SDCARD_RESET_FILE clearing print_stats.filename on cancel
        snap = {
            "base_url": "",
            "spool_id": 7,
            "status": {"print_stats": {"filename": "", "state": "standby", "print_duration": 0.0, "filament_used": 0.0}},
            "history_job": {
                "filename": "parts/bracket_v2.gcode",
                "status": "cancelled",
                "print_duration": 600.0,
                "total_duration": 660.0,
                "filament_used": 1500.0,
                "start_time": 1797990000,
                "end_time": 1797990660,
            },
            "metadata": {},
        }
        rec, _ = le._build_record(snap, None, "Cancelled", {"TZ": "America/Chicago"})
        self.assertEqual(rec["print_name"], "bracket v2")
        self.assertEqual(rec["status"], "Cancelled")
        self.assertEqual(rec["duration"], "10m")
        self.assertGreater(rec["filament_weight_g"], 4.0)

    def test_vault_ender_spool_endpoint_guard_location_and_csv_printer_id(self):
        import http.server
        import threading
        import urllib.error
        import urllib.request

        vs = _load("vault_ender_ep_test", "vault/server.py")
        ps = _load("prints_schema_ve_test", "ha-config/prints_schema.py")

        mock_state = {
            "mr_state": "printing",
            "mr_spool_id": 10,
            "spools": {
                10: {"id": 10, "location": "Ender S1+ - Spool Holder", "remaining_weight": 500.0, "archived": False},
                12: {"id": 12, "location": "AMS 1 - Slot 2", "remaining_weight": 400.0, "archived": False},
                14: {"id": 14, "location": "", "remaining_weight": 800.0, "archived": False},
            },
            "patches": [],
        }

        class MockBackend(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):
                return

            def _send(self, code, obj):
                raw = json.dumps(obj).encode("utf-8")
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def do_GET(self):
                if self.path.startswith("/printer/objects/query"):
                    return self._send(200, {"result": {"status": {"print_stats": {"state": mock_state["mr_state"]}}}})
                if self.path == "/server/spoolman/spool_id":
                    return self._send(200, {"result": {"spool_id": mock_state["mr_spool_id"]}})
                if self.path.startswith("/api/v1/spool/"):
                    sid = int(self.path.rsplit("/", 1)[1])
                    if sid in mock_state["spools"]:
                        return self._send(200, mock_state["spools"][sid])
                    return self._send(404, {"error": "not found"})
                return self._send(404, {})

            def do_POST(self):
                ln = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(ln) or b"{}")
                if self.path == "/server/spoolman/spool_id":
                    mock_state["mr_spool_id"] = body.get("spool_id")
                    return self._send(200, {"result": {"spool_id": mock_state["mr_spool_id"]}})
                return self._send(200, {"ok": True})

            def do_PATCH(self):
                ln = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(ln) or b"{}")
                if self.path.startswith("/api/v1/spool/"):
                    sid = int(self.path.rsplit("/", 1)[1])
                    mock_state["spools"][sid].update(body)
                    mock_state["patches"].append((sid, body))
                    return self._send(200, mock_state["spools"][sid])
                return self._send(404, {})

        mock_srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), MockBackend)
        mock_port = mock_srv.server_address[1]
        threading.Thread(target=mock_srv.serve_forever, daemon=True).start()

        with tempfile.TemporaryDirectory() as td:
            db = Path(td) / "prints.db"
            ps.migrate(db, verbose=False)
            conn = sqlite3.connect(str(db))
            conn.execute("INSERT INTO prints (printer_id, print_name, status) VALUES ('ender_s1_plus', 'Cube', 'Success')")
            conn.commit()
            conn.close()

            orig_db, orig_mr, orig_sm, orig_verify = (
                vs.PRINTS_DB_PATH, vs.ENDER_MOONRAKER_URL, vs.SPOOLMAN_URL, vs.verify_ha_token,
            )
            vs.PRINTS_DB_PATH = db
            vs.ENDER_MOONRAKER_URL = f"http://127.0.0.1:{mock_port}"
            vs.SPOOLMAN_URL = f"http://127.0.0.1:{mock_port}"
            vs.SPOOLMANSYNC_URL = f"http://127.0.0.1:{mock_port}"
            vs.verify_ha_token = lambda auth: auth == "Bearer test-tok"

            vault_srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), vs.VaultHandler)
            vault_port = vault_srv.server_address[1]
            threading.Thread(target=vault_srv.serve_forever, daemon=True).start()
            try:
                def call_spool(payload):
                    req = urllib.request.Request(
                        f"http://127.0.0.1:{vault_port}/api/ender/spool",
                        data=json.dumps(payload).encode("utf-8"),
                        headers={"Authorization": "Bearer test-tok", "Content-Type": "application/json"},
                        method="POST",
                    )
                    try:
                        with urllib.request.urlopen(req, timeout=5) as r:
                            return r.status, json.loads(r.read().decode("utf-8"))
                    except urllib.error.HTTPError as e:
                        return e.code, json.loads(e.read().decode("utf-8"))

                # Blocked while printing
                code, res = call_spool({"spool_id": 14})
                self.assertEqual(code, 409)
                self.assertIn("active", res["error"].lower())

                # Allowed when idle; clears old Ender location and sets new one
                mock_state["mr_state"] = "standby"
                code, res = call_spool({"spool_id": 14})
                self.assertEqual(code, 200)
                self.assertEqual(mock_state["mr_spool_id"], 14)
                self.assertEqual(mock_state["spools"][10]["location"], "")
                self.assertEqual(mock_state["spools"][14]["location"], "Ender S1+ - Spool Holder")

                # If previous spool has an X2D AMS location, switching away must NOT clobber it
                mock_state["mr_spool_id"] = 12
                code, res = call_spool({"spool_id": 14})
                self.assertEqual(code, 200)
                self.assertEqual(mock_state["spools"][12]["location"], "AMS 1 - Slot 2")

                # CSV export includes printer_id column
                req_csv = urllib.request.Request(
                    f"http://127.0.0.1:{vault_port}/api/export/prints.csv",
                    headers={"Authorization": "Bearer test-tok"},
                )
                with urllib.request.urlopen(req_csv, timeout=5) as r:
                    csv_lines = r.read().decode("utf-8").splitlines()
                self.assertIn("printer_id", csv_lines[0].split(","))
                self.assertIn("ender_s1_plus", csv_lines[1])
            finally:
                vault_srv.shutdown()
                vault_srv.server_close()
                mock_srv.shutdown()
                mock_srv.server_close()
                vs.PRINTS_DB_PATH, vs.ENDER_MOONRAKER_URL, vs.SPOOLMAN_URL, vs.verify_ha_token = (
                    orig_db, orig_mr, orig_sm, orig_verify,
                )

    def test_compose_backup_and_frontend_audit_guards(self):
        dc = (ROOT / "docker-compose.yml").read_text(encoding="utf-8")
        self.assertGreaterEqual(dc.count("ENDER_MOONRAKER_URL: ${ENDER_MOONRAKER_URL:-}"), 2)
        bkp = (ROOT / "backup-3dprints.sh").read_text(encoding="utf-8")
        self.assertIn('if not base and (stack / ".env").exists():', bkp)
        ec = (ROOT / "ha-config/www/bambu-hub/cards/ender-card.js").read_text(encoding="utf-8")
        self.assertIn("_buildShell()", ec)
        self.assertIn("this.syncTheme(hass)", ec)
        self.assertIn("isEnderPrintActive", ec)
        ss = (ROOT / "ha-config/www/bambu-hub/core/spool-shelf-shared.js").read_text(encoding="utf-8")
        self.assertIn('"/api/ender/spool"', ss)
        ph = (ROOT / "ha-config/www/bambu-hub/cards/printer-hub.js").read_text(encoding="utf-8")
        self.assertNotIn("position: fixed;", ph)

    def test_bambu_hub_es_imports_resolve_all_named_exports(self):
        import re
        root = ROOT / "ha-config/www/bambu-hub"
        exports_by_file = {}
        for js_file in root.rglob("*.js"):
            txt = js_file.read_text(encoding="utf-8")
            ex = set()
            for m in re.finditer(r"\bexport\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z0-9_$]+)", txt):
                ex.add(m.group(1))
            for m in re.finditer(r"\bexport\s*\{([^}]+)\}", txt):
                for part in m.group(1).split(","):
                    tok = part.strip()
                    if tok:
                        ex.add(tok.split(" as ", 1)[1].strip() if " as " in tok else tok)
            exports_by_file[js_file.resolve()] = ex
        missing = []
        for js_file in sorted(root.rglob("*.js")):
            txt = js_file.read_text(encoding="utf-8")
            for m in re.finditer(r"import\s*\{([^}]+)\}\s*from\s*[\"']([^\"']+)[\"']", txt):
                names, rel = m.group(1), m.group(2)
                target = (js_file.parent / rel).resolve()
                if target not in exports_by_file:
                    missing.append(f"{js_file.relative_to(root)} -> missing file {rel}")
                    continue
                avail = exports_by_file[target]
                for part in names.split(","):
                    tok = part.strip()
                    if not tok:
                        continue
                    imp = tok.split(" as ", 1)[0].strip()
                    if imp not in avail:
                        missing.append(f"{js_file.relative_to(root)} imports {imp} from {rel}")
        self.assertEqual(missing, [], f"Broken ES module imports: {missing}")


class TestBatch12ADualPrinterDataAndModal(unittest.TestCase):
    """Phase 1 (12A) regressions: Ender job_id, 0mm cancel, media/MakerWorld isolation, modal/queue/analytics."""

    def test_ender_repeat_same_file_distinct_job_ids_and_legacy_dedupe(self):
        le = _load("log_ender_repeat_test", "ha-config/log_ender_print.py")
        ps = _load("prints_schema_repeat_test", "ha-config/prints_schema.py")
        env = {"TZ": "America/Chicago"}

        def make_snap(job_id: str, start_ts: int):
            return {
                "base_url": "",
                "spool_id": 25,
                "status": {
                    "print_stats": {
                        "filename": "cal_cube.gcode",
                        "state": "complete",
                        "print_duration": 600.0,
                        "total_duration": 640.0,
                        "filament_used": 1000.0,
                    }
                },
                "history_job": {
                    "job_id": job_id,
                    "filename": "cal_cube.gcode",
                    "status": "completed",
                    "start_time": start_ts,
                    "end_time": start_ts + 640,
                    "print_duration": 600.0,
                    "total_duration": 640.0,
                    "filament_used": 1000.0,
                },
                "metadata": {"nozzle_diameter": 0.4},
            }

        with tempfile.TemporaryDirectory() as td:
            db = Path(td) / "prints.db"
            conn = sqlite3.connect(str(db))
            ps.ensure_schema(conn)
            conn.close()

            s1 = make_snap("000010", 1798000000)
            r1, sr1 = le._build_record(s1, None, None, env)
            self.assertEqual(r1["run_key"], "ender:job:000010:1798000000")
            self.assertEqual(r1["tags"], "")
            pid1, ins1 = le.insert_ender_print(db, r1, sr1)
            self.assertTrue(ins1)

            # Repeat print of same filename with new job_id inserts a second distinct row
            s2 = make_snap("000011", 1798002000)
            r2, sr2 = le._build_record(s2, None, None, env)
            self.assertEqual(r2["run_key"], "ender:job:000011:1798002000")
            pid2, ins2 = le.insert_ender_print(db, r2, sr2)
            self.assertTrue(ins2)
            self.assertNotEqual(pid1, pid2)

            # Legacy SHA1 dedupe: pre-existing ender:<sha1> row blocks duplicate insert when reconciled with job_id
            s3 = make_snap("000012", 1798005000)
            r3_job, sr3 = le._build_record(s3, None, None, env)
            legacy_rk = le._legacy_run_key_for_snapshot(s3, r3_job, env)
            r3_legacy = dict(r3_job, run_key=legacy_rk)
            pid3, ins3 = le.insert_ender_print(db, r3_legacy, sr3)
            self.assertTrue(ins3)
            pid3_dup, ins3_dup = le.insert_ender_print(db, r3_job, sr3, legacy_run_key=legacy_rk)
            self.assertFalse(ins3_dup)
            self.assertEqual(pid3, pid3_dup)

    def test_ender_zero_mm_cancel_logs_zero_weight_and_reconcile(self):
        le = _load("log_ender_cancel_test", "ha-config/log_ender_print.py")
        ps = _load("prints_schema_cancel_test", "ha-config/prints_schema.py")
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            env = {"TZ": "America/Chicago", "ENDER_START_MARKER": str(td / ".ender_start.json")}
            le.record_start_marker({
                "spool_id": 19,
                "history_job": {"job_id": "000021"},
                "status": {"print_stats": {"filename": "bracket.gcode"}},
            }, env)
            snap_cancel = {
                "base_url": "",
                "spool_id": 99,
                "status": {
                    "print_stats": {
                        "filename": "bracket.gcode",
                        "state": "cancelled",
                        "print_duration": 15.0,
                        "filament_used": 0.0,
                    }
                },
                "history_job": {
                    "job_id": "000021",
                    "filename": "bracket.gcode",
                    "status": "cancelled",
                    "start_time": 1798010000,
                    "end_time": 1798010020,
                    "filament_used": 0.0,
                },
                "metadata": {"filament_weight_total": 24.0, "filament_type": "PETG"},
            }
            eff_sid = le._resolve_snapshot_spool_id(snap_cancel, env)
            self.assertEqual(eff_sid, 19)
            rec, sr = le._build_record(snap_cancel, None, "Cancelled", env)
            self.assertEqual(rec["status"], "Cancelled")
            self.assertEqual(rec["filament_weight_g"], 0.0)
            self.assertEqual(rec["filament_cost"], 0.0)

            db = td / "prints.db"
            conn = sqlite3.connect(str(db))
            ps.ensure_schema(conn)
            conn.close()
            jobs = [
                {
                    "job_id": "000022",
                    "filename": "catchup.gcode",
                    "status": "completed",
                    "start_time": 1798020000,
                    "end_time": 1798020600,
                    "print_duration": 600.0,
                    "total_duration": 600.0,
                    "filament_used": 1000.0,
                    "metadata": {"filament_type": "PLA"},
                }
            ]
            res = le.reconcile_history_jobs(db, jobs, "", "http://127.0.0.1:7912", env)
            self.assertEqual(len(res), 1)
            self.assertTrue(res[0]["inserted"])
            res_again = le.reconcile_history_jobs(db, jobs, "", "http://127.0.0.1:7912", env)
            self.assertFalse(res_again[0]["inserted"])

    def test_cross_printer_media_and_makerworld_isolation(self):
        ss = _load("stack_stats_iso_f3", "ha-config/stack_stats.py")
        ps = _load("prints_schema_iso_f3", "ha-config/prints_schema.py")
        vs = _load("vault_iso_f3", "vault/server.py")

        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            db = td / "prints.db"
            www = td / "www"
            snaps = www / "snapshots"
            tls = td / "timelapses"
            snaps.mkdir(parents=True)
            tls.mkdir(parents=True)

            # Matching epoch 1798030000 -> 2026-12-23T...
            import datetime
            from zoneinfo import ZoneInfo
            tz = ZoneInfo("America/Chicago")
            dt_s = datetime.datetime(2026, 12, 23, 10, 0, 0, tzinfo=tz)
            dt_e = datetime.datetime(2026, 12, 23, 10, 30, 0, tzinfo=tz)
            tl_name = f"video_{dt_s.astimezone(ZoneInfo('Asia/Shanghai')).strftime('%Y-%m-%d_%H-%M-%S')}.mp4"
            (tls / tl_name).write_bytes(b"0" * 50000)
            snap_name = f"{dt_e.strftime('%Y-%m-%d_%H-%M-%S')}_result.jpg"
            (snaps / snap_name).write_bytes(b"jpg" * 500)

            conn = sqlite3.connect(str(db))
            ps.ensure_schema(conn)
            # Ender row finishes FIRST in DB order, overlapping the X2D print window
            conn.execute(
                "INSERT INTO prints (printer_id, print_name, status, started_at, finished_at, duration, filament_weight_g, filament_cost, makerworld_url) "
                "VALUES ('ender_s1_plus', 'Gridfinity Bin', 'Success', ?, ?, '25m', 12.0, 0.30, '')",
                (dt_s.isoformat(timespec="seconds"), dt_e.isoformat(timespec="seconds")),
            )
            conn.execute(
                "INSERT INTO prints (printer_id, print_name, status, started_at, finished_at, duration, filament_weight_g, filament_cost, makerworld_url) "
                "VALUES ('x2d', 'Gridfinity Bin', 'Success', ?, ?, '30m', 40.0, 0.90, '')",
                (dt_s.isoformat(timespec="seconds"), dt_e.isoformat(timespec="seconds")),
            )
            conn.commit()
            conn.close()

            orig_cfg, orig_state, orig_tl, orig_env = ss.CONFIG_DIR, ss.STATE_DIR, ss._timelapse_dir, os.environ.get("PRINTS_DB_PATH")
            try:
                ss.CONFIG_DIR = td
                ss.STATE_DIR = td / "state"
                ss._timelapse_dir = lambda: tls
                os.environ["PRINTS_DB_PATH"] = str(db)
                ss.fetch_prints({"TZ": "America/Chicago", "PRINTS_DB_PATH": str(db)})
            finally:
                ss.CONFIG_DIR, ss.STATE_DIR, ss._timelapse_dir = orig_cfg, orig_state, orig_tl
                if orig_env is None:
                    os.environ.pop("PRINTS_DB_PATH", None)
                else:
                    os.environ["PRINTS_DB_PATH"] = orig_env

            tl_data = json.loads((td / "state/print_timeline.json").read_text(encoding="utf-8"))
            by_pid = {p["printer_id"]: p for p in tl_data["prints"]}
            self.assertEqual(by_pid["ender_s1_plus"]["snapshot_url"], "")
            self.assertEqual(by_pid["ender_s1_plus"]["timelapse_file"], "")
            self.assertEqual(by_pid["x2d"]["snapshot_url"], f"/local/snapshots/{snap_name}")
            self.assertEqual(by_pid["x2d"]["timelapse_file"], tl_name)

            # MakerWorld resolution and DB sync must skip ender_s1_plus rows
            cloud_tasks = [{
                "designId": 54040,
                "profileId": 999,
                "title": "Gridfinity Bin",
                "designTitle": "Gridfinity Bin",
                "modelId": "M123",
                "startTime": dt_s.astimezone(datetime.timezone.utc).isoformat().replace("+00:00", "Z"),
            }]
            mw_map = vs._resolve_makerworld_map(tl_data["prints"], cloud_tasks)
            self.assertNotIn(str(by_pid["ender_s1_plus"]["id"]), mw_map)
            self.assertIn(str(by_pid["x2d"]["id"]), mw_map)

            orig_vdb = vs.PRINTS_DB_PATH
            try:
                vs.PRINTS_DB_PATH = db
                vs._sync_makerworld_urls_db(mw_map)
            finally:
                vs.PRINTS_DB_PATH = orig_vdb

            conn = sqlite3.connect(str(db))
            rows = dict(conn.execute("SELECT printer_id, makerworld_url FROM prints").fetchall())
            conn.close()
            self.assertEqual(rows["ender_s1_plus"], "")
            self.assertIn("makerworld.com", rows["x2d"])

    def test_scoped_clear_done_and_frontend_phase1_guards(self):
        qm = _load("qm_clear_scope", "ha-config/queue_manager.py")
        vs = _load("vs_clear_scope", "vault/server.py")
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            qm.WWW_DIR = td
            qm.QUEUE_FILE = td / "print_queue.json"
            qm._refresh_ha_sensor = lambda: None
            vs.WWW_DIR = str(td)

            qm._run_action("add", {"name": "X2D Done", "printer_id": "x2d", "status": "done"})
            qm._run_action("add", {"name": "Ender Done", "printer_id": "ender_s1_plus", "status": "done"})
            st, res = vs.mutate_queue_data("clear_done", {"printer_id": "ender_s1_plus"})
            self.assertEqual(st, 200)
            names = [it["name"] for it in res["queue"]["items"]]
            self.assertEqual(names, ["X2D Done"])

            qm._run_action("clear_done", {"printer_id": "x2d"})
            self.assertEqual(vs.read_queue_data()["items"], [])

        pm = (ROOT / "ha-config/www/bambu-hub/modal/print-modal.js").read_text(encoding="utf-8")
        self.assertIn("getEnderTelemetrySeriesDefs", pm)
        pmt = (ROOT / "ha-config/www/bambu-hub/modal/print-modal-telemetry.js").read_text(encoding="utf-8")
        self.assertIn("Host (MCU/RAM)", pmt)
        self.assertIn("setPrinterFilter(pPid)", pm)
        self.assertIn("printer_id: normalizePrinterId(p.printer_id)", pm)

        pq = (ROOT / "ha-config/www/bambu-hub/cards/print-queue.js").read_text(encoding="utf-8")
        self.assertIn("Clear Done (${printerFilterLabel(this._printerFilter)})", pq)
        self.assertIn("hasExactSpoolId", pq)

        ae = (ROOT / "ha-config/www/bambu-hub/cards/analytics-explorer.js").read_text(encoding="utf-8")
        self.assertIn("todayNoon", ae)
        self.assertIn("cur.setDate(cur.getDate() + 1)", ae)

        bd = (ROOT / "ha-config/www/bambu-hub/cards/breakdown.js").read_text(encoding="utf-8")
        self.assertIn("Array.isArray(pr.spools)", bd)


class TestReview202612Fixes(unittest.TestCase):
    """Regressions from the 2026-12-27 review of commit 141b5b9."""

    def test_update_print_record_reconcile_binds_print_id_last(self):
        import contextlib

        vs = _load("vault_reconcile_sql", "vault/server.py")
        ps = _load("ps_reconcile_sql", "ha-config/prints_schema.py")
        neighbor_id = 77
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            orig = (vs.PRINTS_DB_PATH, vs.WWW_DIR, vs._spoolman_request, vs._log_spool_event)
            vs.PRINTS_DB_PATH, vs.WWW_DIR = td / "prints.db", td
            vs._log_spool_event = lambda *a, **k: None

            def fake_sm(method, path, payload=None, timeout=10):
                if method == "GET" and path.startswith("/api/v1/spool/"):
                    sid = int(path.rsplit("/", 1)[-1])
                    return {
                        "id": sid,
                        "price": 20.0,
                        "initial_weight": 1000.0,
                        "filament": {
                            "id": neighbor_id,
                            "name": "Black",
                            "material": "PLA",
                            "vendor": {"name": "Bambu"},
                            "price": 20.0,
                            "weight": 1000.0,
                            "color_hex": "000000",
                        },
                    }
                if method == "PUT":
                    return {}
                raise AssertionError(f"unexpected Spoolman call {method} {path}")

            vs._spoolman_request = fake_sm
            try:
                with contextlib.closing(sqlite3.connect(str(vs.PRINTS_DB_PATH))) as conn:
                    ps.ensure_schema(conn)
                    conn.execute(
                        "INSERT INTO prints (id, print_name, status, started_at, filament, filament_id, spool_id,"
                        " filament_weight_g, filament_cost) VALUES (5, 'Bracket', 'Success', '2026-12-21',"
                        " 'Old Filament', '12', '24', 40, 0.80)"
                    )
                    conn.execute(
                        "INSERT INTO prints (id, print_name, status, started_at, filament, filament_id, spool_id,"
                        " filament_weight_g, filament_cost) VALUES (?, 'Neighbor', 'Success', '2026-12-20',"
                        " 'Keep Me', '99', '31', 10, 0.20)",
                        (neighbor_id,),
                    )
                    conn.commit()

                code, res = vs.update_print_record(5, {
                    "spool_id": "24",
                    "weight_g": 50,
                    "reconcile_spoolman": True,
                    "recalc_cost": True,
                })
                self.assertEqual(code, 200, res)
                with contextlib.closing(sqlite3.connect(str(vs.PRINTS_DB_PATH))) as conn:
                    target = conn.execute(
                        "SELECT filament, filament_id, filament_cost, filament_weight_g, spool_id FROM prints WHERE id = 5"
                    ).fetchone()
                    neighbor = conn.execute(
                        "SELECT print_name, filament, filament_id, filament_cost FROM prints WHERE id = ?",
                        (neighbor_id,),
                    ).fetchone()
                self.assertEqual(target[0], "Bambu PLA - Black")
                self.assertEqual(target[1], str(neighbor_id))
                self.assertAlmostEqual(target[2], 1.00, places=2)
                self.assertAlmostEqual(target[3], 50.0, places=1)
                self.assertEqual(target[4], "24")
                self.assertEqual(neighbor, ("Neighbor", "Keep Me", "99", 0.20))
            finally:
                vs.PRINTS_DB_PATH, vs.WWW_DIR, vs._spoolman_request, vs._log_spool_event = orig

    def test_zip_member_size_caps(self):
        import io
        import zipfile

        vs = _load("vault_zip_caps", "vault/server.py")
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as zf:
            zf.writestr("[Content_Types].xml", "<Types></Types>")
            zf.writestr("Metadata/model_settings.config", "<config>" + ("x" * (vs.MAX_3MF_CONFIG_BYTES + 10)) + "</config>")
            zf.writestr("3D/3dmodel.model", "<model></model>")
        info = vs.inspect_3mf(buf.getvalue())
        self.assertEqual(info["plate_count"], 1)

        buf2 = io.BytesIO()
        with zipfile.ZipFile(buf2, "w") as zf:
            zf.writestr("Metadata/plate_1.gcode", "G1 X0\n")
        with zipfile.ZipFile(io.BytesIO(buf2.getvalue())) as zf:
            gz = vs._gzip_zip_member(zf, "Metadata/plate_1.gcode", vs.MAX_GCODE_UNCOMPRESSED_BYTES)
        self.assertTrue(gz.startswith(b"\x1f\x8b"))
        with zipfile.ZipFile(io.BytesIO(buf2.getvalue())) as zf:
            with self.assertRaises(ValueError):
                vs._gzip_zip_member(zf, "Metadata/plate_1.gcode", 2)

    def test_token_cache_hard_cap(self):
        vs = _load("vault_token_cap", "vault/server.py")
        vs._TOKEN_CACHE.clear()

        class _Resp:
            status = 200
            def __enter__(self):
                return self
            def __exit__(self, *a):
                return False

        orig = vs.urllib.request.urlopen
        vs.urllib.request.urlopen = lambda *a, **k: _Resp()
        try:
            for i in range(300):
                self.assertTrue(vs.verify_ha_token(f"Bearer tok-{i}"))
            self.assertLessEqual(len(vs._TOKEN_CACHE), 256)
        finally:
            vs.urllib.request.urlopen = orig
            vs._TOKEN_CACHE.clear()

    def test_notify_discord_returns_tuple_on_network_error(self):
        nd = _load("notify_discord_review", "ha-config/notify_discord.py")
        orig_load = nd.load_webhook_url
        orig_open = nd.urllib.request.urlopen
        orig_sleep = nd.time.sleep
        orig_outbox = nd.OUTBOX_PATH
        with tempfile.TemporaryDirectory() as td:
            nd.load_webhook_url = lambda: "https://example.invalid/webhook"
            nd.urllib.request.urlopen = lambda *a, **k: (_ for _ in ()).throw(nd.urllib.error.URLError("down"))
            nd.time.sleep = lambda *a, **k: None
            nd.OUTBOX_PATH = Path(td) / ".discord_outbox.jsonl"
            try:
                ok, info = nd._post_discord({"content": "x"})
            finally:
                nd.load_webhook_url = orig_load
                nd.urllib.request.urlopen = orig_open
                nd.time.sleep = orig_sleep
                nd.OUTBOX_PATH = orig_outbox
        self.assertFalse(ok)
        self.assertIn("down", info)

        src = (ROOT / "ha-config/notify_discord.py").read_text(encoding="utf-8")
        self.assertIn('img_name = "cover.png" if image_path.suffix.lower() == ".png" else "chamber.jpg"', src)

    def test_queue_manager_rejects_non_object_payload_and_bad_dir(self):
        qm = _load("qm_payload_review", "ha-config/queue_manager.py")
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            qm.WWW_DIR = td
            qm.QUEUE_FILE = td / "print_queue.json"
            qm._refresh_ha_sensor = lambda: None
            qm._run_action("add", {"name": "Job A"})
            qm._run_action("add", {"name": "Job B"})
            qm._run_action("move", {"id": qm._load_queue()["items"][0]["id"], "dir": "nope"})
            items = qm._load_queue()["items"]
            self.assertEqual(len(items), 2)
            qid = items[0]["id"]
            qm._run_action("status", {"id": qid, "status": "weird"})
            self.assertEqual(qm._load_queue()["items"][-1]["status"], "queued")

            orig_argv = sys.argv
            try:
                sys.argv = ["queue_manager.py", "status", "[]"]
                qm.main()
            finally:
                sys.argv = orig_argv

    def test_archive_diagnostics_continues_after_timeout(self):
        ad = _load("archive_diag_review", "scripts/archive_diagnostics.py")
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            orig = (ad.STACK_DIR, ad.LOGS_DIR, ad.fetch_docker_logs)
            ad.STACK_DIR = td
            ad.LOGS_DIR = td / "logs"
            calls = {"n": 0}

            def fake_fetch(cname, timeout):
                calls["n"] += 1
                if cname == "syncthing":
                    return "", "docker logs syncthing timed out after 20s"
                return "INFO ok\nERROR boom\n", None

            ad.fetch_docker_logs = fake_fetch
            try:
                stale = ad.LOGS_DIR
                stale.mkdir(parents=True)
                old = stale / "errors-1999-01-01.log"
                old.write_text("old\n", encoding="utf-8")
                os.utime(old, (1, 1))
                ad.main()
                self.assertTrue((ad.LOGS_DIR / f"errors-{__import__('datetime').datetime.now().strftime('%Y-%m-%d')}.log").exists())
                self.assertFalse(old.exists())
                err = (ad.LOGS_DIR / f"errors-{__import__('datetime').datetime.now().strftime('%Y-%m-%d')}.log").read_text(encoding="utf-8")
                self.assertIn("timed out", err)
                self.assertGreaterEqual(calls["n"], 5)
            finally:
                ad.STACK_DIR, ad.LOGS_DIR, ad.fetch_docker_logs = orig

    def test_print_modal_keeps_empty_spool_slots(self):
        src = (ROOT / "ha-config/www/bambu-hub/modal/print-modal.js").read_text(encoding="utf-8")
        self.assertIn("draftSpoolSlots", src)
        self.assertIn("draftSpoolSlots.push(\"\")", src)
        self.assertNotIn("sIn.value = cur.join(\", \");\n      renderSpoolPickers();", src)

    def test_dashboard_push_keeps_token_out_of_argv(self):
        src = (ROOT / "ops/dashboard.py").read_text(encoding="utf-8")
        self.assertIn('"-e", "HA_TOKEN"', src)
        self.assertNotIn('"python3", "-", token', src)
class TestPhase12BCaptureFixes(unittest.TestCase):
    def test_ender_extracts_spool_id_from_moonraker_auxiliary_data(self):
        lep = _load("log_ender_print_12b", "ha-config/log_ender_print.py")
        job = {
            "job_id": "000042",
            "filename": "cube.gcode",
            "status": "completed",
            "start_time": 1798000000.0,
            "end_time": 1798001500.0,
            "print_duration": 1400.0,
            "filament_used": 1373.9,
            "auxiliary_data": [
                {"provider": "spoolman", "name": "spool_ids", "value": [25]},
            ],
        }
        self.assertEqual(lep._extract_history_spool_id(job), 25)
        snap = {
            "status": {"print_stats": {"filename": "cube.gcode"}},
            "history_job": job,
            "spool_id": 99,
        }
        self.assertEqual(lep._resolve_snapshot_spool_id(snap, {}, allow_live_fallback=True), 25)
        jsnap = lep._job_to_snapshot(job, "", {}, live_spool_id=99)
        self.assertEqual(jsnap["spool_id"], 25)

    def test_ender_start_marker_automation_is_wired(self):
        cfg = (ROOT / "ha-config/configuration.yaml").read_text(encoding="utf-8")
        auto = (ROOT / "ha-config/automations.yaml").read_text(encoding="utf-8")
        self.assertIn("ender_log_start:", cfg)
        self.assertIn("log_ender_print.py start", cfg)
        self.assertIn("id: ender_mark_print_start", auto)
        self.assertIn("shell_command.ender_log_start", auto)

    def test_log_print_phantom_unknown_guard_and_prior_weight_recovery(self):
        import contextlib
        lp = _load("log_print_12b", "ha-config/log_print.py")
        self.assertEqual(lp._valid_sensor_text("unknown"), "")
        self.assertEqual(lp._valid_sensor_text("unavailable"), "")
        self.assertEqual(lp._valid_sensor_text("Bench.gcode"), "Bench.gcode")
        self.assertTrue(lp._should_skip_phantom_failure("Failed", False, 9.0, 0.0, 0.0))
        self.assertFalse(lp._should_skip_phantom_failure("Failed", True, 9.0, 0.0, 0.0))
        self.assertFalse(lp._should_skip_phantom_failure("Success", False, 9.0, 0.0, 0.0))
        self.assertFalse(lp._should_skip_phantom_failure("Failed", False, 120.0, 0.0, 0.0))
        with tempfile.TemporaryDirectory() as td:
            db = Path(td) / "prints.db"
            ps = _load("prints_schema_12b", "ha-config/prints_schema.py")
            with contextlib.closing(sqlite3.connect(str(db))) as con:
                ps.ensure_schema(con)
                con.execute(
                    "INSERT INTO prints (print_name, status, filament_weight_g, printer_id) VALUES (?, ?, ?, ?)",
                    ("Wrapping Paper Roll Clip", "Success", 18.5, "x2d"),
                )
                con.execute(
                    "INSERT INTO prints (print_name, status, filament_weight_g, printer_id) VALUES (?, ?, ?, ?)",
                    ("Wrapping Paper Roll Clip", "Success", 0.0, "x2d"),
                )
                con.commit()
            self.assertEqual(lp._recover_prior_print_weight("Wrapping Paper Roll Clip", "Success", db_path=db), 18.5)
            self.assertEqual(lp._recover_prior_print_weight("Wrapping Paper Roll Clip", "Failed", db_path=db), 0.0)
class TestPhase12CUnifiedShelfAndOwnership(unittest.TestCase):
    def test_tray_lookup_prefers_active_tray_over_location(self):
        lp = _load("log_print_12c", "ha-config/log_print.py")
        spools = [
            {"id": 10, "location": "Ender S1+ - Spool Holder", "extra": {"active_tray": '"ams_1_tray_2"'}},
            {"id": 11, "location": "X2D - AMS 1 Tray 2", "extra": {}},
        ]
        # Spool #10 has authoritative extra.active_tray=ams_1_tray_2 so it must win even if location says Ender
        found = lp._find_spool_for_tray(spools, "tray 2")
        self.assertIsNotNone(found)
        self.assertEqual(found["id"], 10)

    def test_vault_cross_printer_ownership_409_and_ender_swap_log(self):
        from unittest import mock
        vs = _load("vault_12c", "vault/server.py")
        self.assertEqual(vs._SLOT_LABELS.get("ender_spool"), "Ender S1+")
        with tempfile.TemporaryDirectory() as td:
            ev_file = Path(td) / "spool_events.jsonl"
            orig_ev = vs._SPOOL_EVENTS_FILE
            orig_mr = vs.ENDER_MOONRAKER_URL
            vs._SPOOL_EVENTS_FILE = ev_file
            vs.ENDER_MOONRAKER_URL = "http://192.168.1.20:7125"
            try:
                sent = []
                class FakeHandler:
                    headers = {"Authorization": "Bearer test"}
                    def _read_json_body(self):
                        return self._body
                    def _send_json(self, code, payload):
                        sent.append((code, payload))
                    def _is_print_active(self):
                        return False

                class FakeResp:
                    def __init__(self, obj):
                        self._b = json.dumps(obj).encode("utf-8")
                    def read(self):
                        return self._b
                    def __enter__(self):
                        return self
                    def __exit__(self, *a):
                        return False

                def fake_urlopen(req, timeout=4):
                    url = req.full_url if hasattr(req, "full_url") else str(req)
                    if "print_stats" in url:
                        return FakeResp({"result": {"status": {"print_stats": {"state": "standby"}}}})
                    if "/server/spoolman/spool_id" in url:
                        return FakeResp({"result": {"spool_id": 25}})
                    return FakeResp({"result": {}})

                h = FakeHandler()
                h._body = {"spool_id": 12}
                with mock.patch.object(vs.urllib.request, "urlopen", side_effect=fake_urlopen),                      mock.patch.object(vs, "_spoolman_request", return_value={"id": 12, "remaining_weight": 500, "archived": False, "location": "X2D - AMS 1 Tray 1", "filament": {"name": "Matte Black"}}),                      mock.patch.object(vs, "_fetch_spoolman_state", return_value={"spools": [{"id": 12, "tray_key": "tray_1", "label": "Sunlu Matte Black"}], "trays": {}}):
                    vs.VaultHandler._post_ender_spool(h, None, None)
                self.assertEqual(sent[-1][0], 409)
                self.assertTrue(sent[-1][1].get("can_move"))
                self.assertEqual(sent[-1][1].get("current_holder"), "x2d")

                # Now retry with move=True: unloads X2D tray_1, logs unload+load to Swap Log
                sent.clear()
                h._body = {"spool_id": 12, "move": True}
                with mock.patch.object(vs.urllib.request, "urlopen", side_effect=fake_urlopen),                      mock.patch.object(vs, "_spoolman_request", return_value={"id": 12, "remaining_weight": 500, "archived": False, "location": "", "filament": {"name": "Matte Black"}}),                      mock.patch.object(vs, "_fetch_spoolman_state", return_value={"spools": [{"id": 12, "tray_key": "tray_1", "label": "Sunlu Matte Black"}], "trays": {}}),                      mock.patch.object(vs, "_spoolmansync_request", return_value={"ok": True}),                      mock.patch.object(vs, "_ping_ha_entity_async"):
                    vs.VaultHandler._post_ender_spool(h, None, None)
                self.assertEqual(sent[-1][0], 200)
                ev_lines = [json.loads(l) for l in ev_file.read_text(encoding="utf-8").splitlines() if l.strip()]
                self.assertTrue(any(e["slot_key"] == "ender_spool" and e["action"] == "loaded" and e["spool_id"] == 12 for e in ev_lines))
                self.assertTrue(any(e["slot_key"] == "tray_1" and e["action"] == "unloaded" and e["spool_id"] == 12 for e in ev_lines))
            finally:
                vs._SPOOL_EVENTS_FILE = orig_ev
                vs.ENDER_MOONRAKER_URL = orig_mr

    def test_frontend_unified_shelf_mobile_clamp_and_spool_deck(self):
        hub = ROOT / "ha-config/www/bambu-hub"
        ss = (hub / "core/spool-shelf-shared.js").read_text(encoding="utf-8")
        ag = (hub / "cards/ams-graphic.js").read_text(encoding="utf-8")
        ec = (hub / "cards/ender-card.js").read_text(encoding="utf-8")
        ph = (hub / "cards/printer-hub.js").read_text(encoding="utf-8")
        sd = (hub / "cards/spool-deck.js").read_text(encoding="utf-8")
        self.assertIn("shelfAdvice(", ss)
        self.assertIn("data-sheet-x2d", ss)
        self.assertIn("confirmCrossPrinterMove", ss)
        self.assertIn("renderSharedShelfInnerHtml", ag)
        self.assertIn("includeAll: false", ph)
        self.assertIn("left: min(390px, 46%)", ec)
        self.assertIn("shelf-open-card", ec)
        self.assertIn("getEnderActiveSpoolId", sd)
class TestPhase12DEnderStateAndSafety(unittest.TestCase):
    def test_preflight_unavailable_bed_clear_and_ender_watchdog(self):
        pf = (ROOT / "ha-config/www/bambu-hub/core/preflight.js").read_text(encoding="utf-8")
        auto = (ROOT / "ha-config/automations.yaml").read_text(encoding="utf-8")
        ut = (ROOT / "ha-config/www/bambu-hub/core/util.js").read_text(encoding="utf-8")
        ec = (ROOT / "ha-config/www/bambu-hub/cards/ender-card.js").read_text(encoding="utf-8")
        te = (ROOT / "ha-config/www/bambu-hub/cards/telemetry-explorer.js").read_text(encoding="utf-8")
        ps = (ROOT / "ha-config/www/bambu-hub/cards/print-schedule.js").read_text(encoding="utf-8")
        self.assertIn("statusUnavail", pf)
        self.assertIn("Printer status unavailable", pf)
        self.assertIn("id: ender_watchdog_stuck_pause", auto)
        self.assertIn("- idle", auto)
        self.assertIn("readEnderSnapshot", ut)
        self.assertIn("enderSnap.isFault", ut)
        self.assertIn("PSU OFF", ec)
        self.assertIn("extractLiveEnderPrint", te)
        self.assertIn("extractLiveEnderPrint", ps)

    def test_ender_state_js_behavior(self):
        if not shutil.which("node"):
            self.skipTest("node not installed")
        uri = (ROOT / "ha-config/www/bambu-hub/core/ender-state.js").resolve().as_uri()
        r = subprocess.run(["node", str(ROOT / "tests/js/ender-state.test.mjs"), uri], capture_output=True, text=True, check=False)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
class TestPhase12EModularVaultAndOpsHardening(unittest.TestCase):
    def test_vault_health_probe_and_authed_feeds(self):
        vs = _load("vault_12e", "vault/server.py")
        with tempfile.TemporaryDirectory() as td:
            db = Path(td) / "prints.db"
            www = Path(td) / "www"
            www.mkdir()
            (www / "print_timeline.json").write_text(json.dumps({"prints": [{"id": 1}]}), encoding="utf-8")
            (www / "pi_health.json").write_text(json.dumps({"cpu_pct": 12.5}), encoding="utf-8")
            (www / "stack_version.json").write_text(json.dumps({"version": "2.9.6"}), encoding="utf-8")
            ps = _load("prints_schema_12e", "ha-config/prints_schema.py")
            with contextlib.closing(sqlite3.connect(str(db))) as con:
                ps.ensure_schema(con)
                con.execute("INSERT INTO prints (print_name, status, finished_at) VALUES ('Test', 'Success', '2026-12-27T20:00:00-06:00')")
                con.commit()
            h = vs._vault_feeds.probe_db_health(db)
            self.assertTrue(h["prints_db_ok"])
            self.assertGreaterEqual(h["user_version"], 8)
            self.assertEqual(h["print_count"], 1)
            tl = vs._vault_feeds.read_json_feed(www, "print_timeline.json", {"prints": []})
            self.assertEqual(len(tl["prints"]), 1)

    def test_deploy_migration_before_restart_and_backup_fail_closed(self):
        dep = (ROOT / "deploy.sh").read_text(encoding="utf-8")
        self.assertLess(dep.index("ops/migrate_db.py"), dep.index("docker compose up -d"))
        bk = (ROOT / "backup-3dprints.sh").read_text(encoding="utf-8")
        self.assertIn("Expected SQLite database missing", bk)
        self.assertIn(".ender-config-stage-", bk)
        rt = (ROOT / "ops/restore-test.sh").read_text(encoding="utf-8")
        self.assertIn("--allow-legacy", rt)
        self.assertIn("print_spools", rt)
        self.assertIn("print_pauses", rt)
        vs_sh = (ROOT / "verify-stack.sh").read_text(encoding="utf-8")
        self.assertIn("Vault DB readiness (/api/health)", vs_sh)
        api = (ROOT / "ha-config/www/bambu-hub/core/api.js").read_text(encoding="utf-8")
        self.assertIn("/api/timeline", api)
        self.assertIn("/api/system/health", api)


class TestPhase12FNavConsolidationAndFreshness(unittest.TestCase):
    def test_six_tab_dashboard_consolidation_and_freshness_strip(self):
        dash = json.loads((ROOT / "ha-config/dashboard-3d-printing.json").read_text(encoding="utf-8"))
        paths = [v["path"] for v in dash["views"]]
        self.assertEqual(paths, ["overview", "queue", "history", "analytics", "telemetry", "spoolman", "system"])
        for v in dash["views"]:
            self.assertTrue(v.get("show_icon_and_title"), f"view {v['path']} missing show_icon_and_title")
        self.assertEqual(dash["views"][5]["icon"], "mdi:circle-double")
        sp_card = dash["views"][5]["cards"][0]
        self.assertEqual(sp_card["type"], "custom:bambu-iframe-v4")
        # setup.py drops the AMS tab when there is no Bambu (Spoolman + AMS Sync + Hardware)
        site = (ROOT / "ha-config/www/bambu-hub/core/site-config.js").read_text(encoding="utf-8")
        has_bambu = '"bambu"' in site.split("printers:", 1)[1].splitlines()[0]
        self.assertEqual(len(sp_card.get("tabs") or []), 3 if has_bambu else 2)
        sh = (ROOT / "ha-config/www/bambu-hub/cards/system-health.js").read_text(encoding="utf-8")
        self.assertIn("sys-fresh-strip", sh)
        self.assertIn("Last Captured Print", sh)
        self.assertIn("prints.db Readiness", sh)
        ifr = (ROOT / "ha-config/www/bambu-hub/cards/iframe.js").read_text(encoding="utf-8")
        self.assertIn("if-tab-btn", ifr)
        self.assertIn("this.syncTheme(hass);", ifr)
        ec = (ROOT / "ha-config/www/bambu-hub/cards/ender-card.js").read_text(encoding="utf-8")
        self.assertIn("shelfSignature,", ec)
        self.assertIn("assignEnderSpoolWithMove,", ec)
        self.assertIn("Printer PSU Off · MCU Standby", ec)
        ag = (ROOT / "ha-config/www/bambu-hub/cards/ams-graphic.js").read_text(encoding="utf-8")
        ph = (ROOT / "ha-config/www/bambu-hub/cards/printer-hub.js").read_text(encoding="utf-8")
        self.assertIn("showSpoolTooltipHtml(this.shadowRoot", ag)
        self.assertNotIn('classList.add("show")', ag)
        self.assertIn("Boolean(this._shelfOpen || this._sharedShelfOpen)", ag)
        self.assertIn("bambu-toggle-shared-shelf", ag)
        self.assertIn("includeAll: false", ph)
        self.assertIn("silent: true", ag)
class TestPhase12GZeroGramFallbackAndMakerWorldGuards(unittest.TestCase):
    def test_docker_compose_mounts_printed_3mf_for_ha_and_spoolman_fallback_deducts_only_on_zero_ha_weight(self):
        from unittest import mock
        dc = (ROOT / "docker-compose.yml").read_text(encoding="utf-8")
        self.assertIn("./files/printed-3mf:/media/printed-3mf:ro", dc)
        lp = _load("log_print_12g", "ha-config/log_print.py")
        calls = []

        class FakeResp:
            def read(self, n=-1): return b"{}"
            def __enter__(self): return self
            def __exit__(self, *a): return False

        def fake_open(req, timeout=6):
            calls.append((req.full_url, req.get_method(), json.loads(req.data.decode("utf-8"))))
            return FakeResp()

        rows = [{"spool_id": 12, "grams": 10.56}]
        with mock.patch.object(lp.urllib.request, "urlopen", side_effect=fake_open):
            # Normal print (HA reported weight > 0): must NOT double-deduct!
            self.assertEqual(lp._deduct_fallback_spoolman_usage(rows, 10.56, 10.56, "Success", "http://127.0.0.1:7912"), [])
            self.assertEqual(len(calls), 0)
            # Failed/Cancelled print: must NOT deduct
            self.assertEqual(lp._deduct_fallback_spoolman_usage(rows, 0.0, 10.56, "Cancelled", "http://127.0.0.1:7912"), [])
            self.assertEqual(len(calls), 0)
            # Success print where HA reported 0g and log_print recovered 10.56g: MUST deduct once!
            res = lp._deduct_fallback_spoolman_usage(rows, 0.0, 10.56, "Success", "http://127.0.0.1:7912")
            self.assertEqual(res, [(12, 10.56)])
            self.assertEqual(len(calls), 1)
            self.assertEqual(calls[0][0], "http://127.0.0.1:7912/api/v1/spool/12/use")
            self.assertEqual(calls[0][1], "PUT")
            self.assertEqual(calls[0][2], {"use_weight": 10.56})

    def test_makerworld_never_cross_matches_ender_or_generic_calibration_cube_siblings(self):
        vs = _load("vault_12g", "vault/server.py")
        tasks = [{
            "designId": 54040,
            "profileId": 66134939,
            "designTitle": "XYZ Calibration Cube",
            "title": "XYZ Calibration Cube",
            "startTime": "2026-12-22T21:09:00-06:00",
        }]
        prints = [
            {"id": 131, "printer_id": "x2d", "name": "XYZ Calibration Cube", "start_ms": 1797995340000},
            {"id": 132, "printer_id": "ender_s1_plus", "name": "xyzCalibration cube PLA 25m32s", "start_ms": 1797996540000},
            # Later X2D print of a Thingiverse calibration cube 2 hours later must NOT inherit #131 via sibling fallback
            {"id": 200, "printer_id": "x2d", "name": "XYZ Calibration Cube", "start_ms": 1797995340000 + 7200000},
        ]
        mw = vs._resolve_makerworld_map(prints, tasks)
        self.assertIn("131", mw)
        self.assertNotIn("132", mw)
        self.assertNotIn("200", mw)

    def test_fetch_latest_3mf_prefers_live_ftps_over_archived_copy(self):
        from unittest import mock
        lp = _load("log_print_12h_ftps", "ha-config/log_print.py")
        with tempfile.TemporaryDirectory() as td:
            td_p = Path(td)
            cfg_dir = td_p / "ha-config"
            (cfg_dir / ".storage").mkdir(parents=True)
            (cfg_dir / ".storage/core.config_entries").write_text(
                json.dumps({"data": {"entries": [{"domain": "bambu_lab", "data": {"host": "192.0.2.10", "access_code": "12345678"}}]}}),
                encoding="utf-8",
            )
            arch_dir = td_p / "files/printed-3mf"
            arch_dir.mkdir(parents=True)
            (arch_dir / "101-Widget_Holder.gcode.3mf").write_bytes(b"ARCHIVED-OLD-SLICE")

            class FakeFTPS:
                def __init__(self, context=None):
                    self.cwd_dir = "/"
                def connect(self, host, port, timeout=12):
                    pass
                def login(self, user, pwd):
                    pass
                def prot_p(self):
                    pass
                def cwd(self, folder):
                    self.cwd_dir = folder
                def retrlines(self, cmd, cb):
                    if self.cwd_dir == "/cache":
                        cb("-rw-r--r-- 1 root root 1234 Dec 27 12:00 Widget_Holder.gcode.3mf")
                def retrbinary(self, cmd, cb):
                    cb(b"LIVE-FTPS-RESLICE")
                def quit(self):
                    pass

            with mock.patch.object(lp, "CONFIG_DIR", cfg_dir),                  mock.patch.object(lp, "SCRIPT_DIR", cfg_dir),                  mock.patch.object(lp, "ImplicitFTPS", FakeFTPS),                  mock.patch.object(lp, "_assert_ftps_pin", lambda _f: None):
                got = lp.fetch_latest_3mf("Widget Holder", "Widget_Holder.gcode.3mf")
            self.assertEqual(got, b"LIVE-FTPS-RESLICE")

    def test_extract_skipped_objects_note_formats_counts_and_names(self):
        lp = _load("log_print_12h_skip", "ha-config/log_print.py")

        def mk_finder(skipped_state, skipped_objs, printable_state, printable_objs=None):
            data = {
                "skipped_objects": {"state": str(skipped_state), "attributes": {"objects": skipped_objs}},
                "printable_objects": {"state": str(printable_state), "attributes": {"objects": printable_objs or {}}},
            }
            def find_state(domain, suffix, default=""):
                return data.get(suffix, {"state": default, "attributes": {}})
            return find_state

        self.assertEqual(lp.extract_skipped_objects_note(mk_finder(0, {}, 6)), "")
        note2 = lp.extract_skipped_objects_note(
            mk_finder(2, {"11": "Clip_A", "12": "Clip_B"}, 6)
        )
        self.assertIn("Skipped 2/6 objects mid-print", note2)
        self.assertIn("Clip_A, Clip_B", note2)
        self.assertIn("credit Spoolman", note2)

        note1 = lp.extract_skipped_objects_note(
            mk_finder(1, ["Bracket_1"], 3)
        )
        self.assertIn("Skipped 1/3 object mid-print (Bracket_1)", note1)

        note5 = lp.extract_skipped_objects_note(
            mk_finder(5, ["O1", "O2", "O3", "O4", "O5"], 8)
        )
        self.assertIn("O1, O2, O3, O4 +1 more", note5)

    def test_print_log_note_badge_and_modal_open_edit_wiring(self):
        pl_src = Path("ha-config/www/bambu-hub/cards/print-log.js").read_text(encoding="utf-8")
        pm_src = Path("ha-config/www/bambu-hub/modal/print-modal.js").read_text(encoding="utf-8")
        self.assertIn("function classifyPrintNote", pl_src)
        self.assertIn("pl-note-btn", pl_src)
        self.assertIn("openEdit: true", pl_src)
        self.assertIn('${p.notes || ""}', pl_src)
        self.assertIn("opts?.openEdit", pm_src)

    def test_ci_regression_vault_helpers_log_print_db_and_playwright_selectors(self):
        vs = _load("vault_ci_reg", "vault/server.py")
        self.assertEqual(vs._sm_extra_num({"k_value_left": '"0.021"'}, "k_value_left"), 0.021)
        self.assertIsNone(vs._sm_extra_num({"k_value_left": ""}, "k_value_left"))
        self.assertEqual(vs._slot_key_from_entity_or_uid("sensor.x2d_ams_1_tray_2", ""), "tray_2")
        self.assertEqual(vs._slot_key_from_entity_or_uid("", "externalspool2_uid"), "external_2")

        lp = _load("log_print_ci_reg", "ha-config/log_print.py")
        # Calling with db_path=None must resolve via _resolve_prints_db() without NameError
        with tempfile.TemporaryDirectory() as td:
            missing_db = Path(td) / "missing.db"
            from unittest import mock
            with mock.patch.object(lp, "_resolve_prints_db", return_value=missing_db):
                self.assertEqual(lp._recover_prior_print_weight("Clip", "Success"), 0.0)

        pw_src = Path("tests/playwright_ui.mjs").read_text(encoding="utf-8")
        self.assertIn('[data-printer-filter="ender_s1_plus"]', pw_src)
        self.assertIn('[data-printer-filter="x2d"]', pw_src)
        self.assertNotIn('[data-pf="', pw_src)
        v3_src = Path("ha-config/www/bambu-3d-viewer.js").read_text(encoding="utf-8")
        self.assertIn("function animate()", v3_src)
        self.assertNotIn("const animate = () =>", v3_src)
        self.assertLess(v3_src.index("function animate()"), v3_src.index("ro.observe(wrap);"))
        ec_src = Path("ha-config/www/bambu-hub/cards/ender-card.js").read_text(encoding="utf-8")
        self.assertIn("flex-direction: column-reverse;", ec_src)
        self.assertIn("ha-card.shelf-open-card", ec_src)
        fx_src = Path("dev/fixtures.js").read_text(encoding="utf-8")
        for ep in ("/api/timeline", "/api/projects/index", "/api/links/index", "/api/system/health", "/api/queue"):
            self.assertIn(ep, fx_src)
