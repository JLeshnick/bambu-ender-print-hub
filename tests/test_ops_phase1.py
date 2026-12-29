"""Behavioral tests for Phase 1 (deploy safety net, backups, recovery)."""
from __future__ import annotations

import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from ops_harness import StubStack


class TestOpsVerifyStack(unittest.TestCase):
    def test_verify_ignores_user_disabled_automation_and_bt_spam(self):
        with StubStack() as st:
            st.update_state(ha_automations={"x2d_low_spool_alert": "off"})
            (st.pi_dir / "ha-config/home-assistant.log").write_text(
                "2026-12-28 WARNING bluetooth_auto_recovery failed\n", encoding="utf-8"
            )
            res = st.run_verify()
            self.assertEqual(res.returncode, 0, msg=res.stdout + "\n" + res.stderr)
            self.assertIn("[INFO]", res.stdout)
            self.assertIn("x2d_low_spool_alert", res.stdout)
            self.assertIn("[WARN]", res.stdout)
            self.assertIn("Bluetooth auto-recovery", res.stdout)

    def test_verify_fails_on_unavailable_or_missing_automation(self):
        with StubStack() as st:
            st.update_state(ha_automations={"x2d_low_spool_alert": "unavailable"})
            res = st.run_verify()
            self.assertNotEqual(res.returncode, 0, msg=res.stdout + "\n" + res.stderr)
            self.assertIn("[FAIL]", res.stdout)
            self.assertIn("x2d_low_spool_alert", res.stdout)


    def test_verify_fails_on_missing_automation_and_lan_mode_on(self):
        with StubStack() as st:
            st.update_state(ha_automations={"x2d_low_spool_alert": "__MISSING__"}, developer_lan_mode="on")
            res = st.run_verify()
            self.assertNotEqual(res.returncode, 0, msg=res.stdout)
            self.assertIn("x2d_low_spool_alert", res.stdout)
            self.assertIn("lan_mode=on", res.stdout)

    def test_verify_warns_not_fails_on_lan_mode_unavailable(self):
        with StubStack() as st:
            st.update_state(developer_lan_mode="unavailable")
            res = st.run_verify()
            self.assertEqual(res.returncode, 0, msg=res.stdout)
            self.assertIn("[WARN]", res.stdout)
            self.assertIn("lan_mode=unavailable", res.stdout)

class TestOpsDeployOutcomes(unittest.TestCase):
    def test_failed_verify_records_fail_survives_collector_and_alerts(self):
        import json
        with StubStack(stub_verify=True) as st:
            st.commit_on_origin("feat/bad", {"vault/server.py": "# bad\n"}, "bad vault change", create_from="master")
            st.update_state(verify_exit_code=1)
            res = st.run_deploy("feat/bad")
            self.assertEqual(res.returncode, 1, msg=res.stdout + res.stderr)
            attempt = json.loads((st.pi_dir / "ha-config/.last_deploy_attempt.json").read_text(encoding="utf-8"))
            self.assertEqual(attempt.get("result"), "FAIL")
            self.assertEqual(attempt.get("verify_status"), "FAIL")
            self.assertEqual(attempt.get("step"), "verify")
            sv = json.loads((st.pi_dir / "ha-config/www/stack_version.json").read_text(encoding="utf-8"))
            self.assertEqual(sv.get("verify_status"), "FAIL", msg=f"collector overwrote verify_status: {sv}")
            self.assertEqual((sv.get("last_attempt") or {}).get("result"), "FAIL")
            self.assertTrue(st.calls("notify_discord"), "Expected Discord alert on failed deploy")

    def test_mid_deploy_abort_records_aborted_step_and_error(self):
        import json
        with StubStack(stub_verify=True) as st:
            st.commit_on_origin("feat/mig-fail", {"vault/server.py": "# mig\n"}, "mig fail", create_from="master")
            st.update_state(migrate_db_exit_code=1)
            res = st.run_deploy("feat/mig-fail")
            self.assertNotEqual(res.returncode, 0)
            attempt = json.loads((st.pi_dir / "ha-config/.last_deploy_attempt.json").read_text(encoding="utf-8"))
            self.assertEqual(attempt.get("result"), "ABORTED")
            self.assertEqual(attempt.get("step"), "migrate-db")
            self.assertTrue(attempt.get("error"), f"Expected non-empty error: {attempt}")
            self.assertTrue(st.calls("notify_discord"), "Expected Discord alert on aborted deploy")

    def test_refused_deploy_records_refused_and_alerts(self):
        import json
        with StubStack(stub_verify=True) as st:
            st.update_state(printer_state="running")
            res = st.run_deploy("master")
            self.assertEqual(res.returncode, 2)
            attempt = json.loads((st.pi_dir / "ha-config/.last_deploy_attempt.json").read_text(encoding="utf-8"))
            self.assertEqual(attempt.get("result"), "REFUSED")
            self.assertEqual(attempt.get("step"), "preflight")
            self.assertTrue(st.calls("notify_discord"), "Expected Discord alert on refused deploy")

    def test_active_deploy_ref_window_and_pid_cmdline_guard(self):
        import importlib.util, json, os, time
        spec = importlib.util.spec_from_file_location("collect_pi_health", pathlib.Path(__file__).resolve().parent.parent / "scripts/collect_pi_health.py")
        cph = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cph)
        import tempfile
        with tempfile.TemporaryDirectory() as td:
            lock = pathlib.Path(td) / "deploying.json"
            cph.DEPLOY_LOCK_PATH = lock
            # Current python process does NOT have deploy.sh in cmdline -> must be ignored as reused PID
            lock.write_text(json.dumps({"ref": "master", "pid": os.getpid(), "started_at": time.time() - 10}), encoding="utf-8")
            self.assertIsNone(cph.get_active_deploy_ref())

class TestOpsRollbackAndSafety(unittest.TestCase):
    def test_good_bad_rollback_restarts_services_touched_by_bad_deploy(self):
        with StubStack(stub_verify=True) as st:
            r0 = st.run_deploy("master")
            self.assertEqual(r0.returncode, 0, msg=r0.stdout + r0.stderr)

            st.commit_on_origin(
                "feat/bad",
                {
                    "vault/server.py": "# bad vault\n",
                    "ha-config/configuration.yaml": "# bad ha\n",
                    "ops/crontab.txt": "# bad cron\n",
                },
                "bad deploy touching vault ha cron",
                create_from="master",
            )
            st.update_state(verify_exit_code=1)
            r1 = st.run_deploy("feat/bad")
            self.assertEqual(r1.returncode, 1, msg=r1.stdout + r1.stderr)

            st.clear_calls()
            st.update_state(verify_exit_code=0)
            r2 = st.run_deploy("master")
            self.assertEqual(r2.returncode, 0, msg=r2.stdout + r2.stderr)

            docker_calls = [c["args"] for c in st.calls("docker")]
            ha_calls = [c["args"][0] for c in st.calls("ha_service")]
            cron_calls = st.calls("crontab")
            self.assertIn(["compose", "restart", "project-vault"], docker_calls, msg=f"docker={docker_calls}")
            self.assertIn("homeassistant/restart", ha_calls, msg=f"ha={ha_calls}")
            self.assertTrue(cron_calls, "Expected crontab reinstall on rollback")

    def test_bad_ha_then_bad_vault_then_rollback_restarts_both(self):
        with StubStack(stub_verify=True) as st:
            self.assertEqual(st.run_deploy("master").returncode, 0)

            st.commit_on_origin(
                "feat/bad-ha",
                {"ha-config/configuration.yaml": "# bad ha\n"},
                "bad ha",
                create_from="master",
            )
            st.update_state(verify_exit_code=1)
            self.assertEqual(st.run_deploy("feat/bad-ha").returncode, 1)

            # C aborts during migrate-db (BEFORE HA restart), so HA is still running B
            st.commit_on_origin(
                "feat/bad-vault",
                {"vault/server.py": "# bad vault\n"},
                "bad vault",
                create_from="master",
            )
            st.update_state(migrate_db_exit_code=1)
            self.assertNotEqual(st.run_deploy("feat/bad-vault").returncode, 0)

            st.clear_calls()
            st.update_state(migrate_db_exit_code=0, verify_exit_code=0)
            r = st.run_deploy("master")
            self.assertEqual(r.returncode, 0, msg=r.stdout + r.stderr)
            ha_calls = [c["args"][0] for c in st.calls("ha_service")]
            self.assertIn("homeassistant/restart", ha_calls, msg=f"ha={ha_calls}")

    def test_ha_restart_rechecks_ender_status_and_aborts(self):
        import json
        with StubStack(stub_verify=True) as st:
            self.assertEqual(st.run_deploy("master").returncode, 0)
            st.commit_on_origin(
                "feat/ha-and-vault",
                {
                    "vault/server.py": "# v2\n",
                    "ha-config/configuration.yaml": "# cfg2\n",
                },
                "vault and ha change",
                create_from="master",
            )
            st.clear_calls()
            st.update_state(ender_state_after_vault_restart="printing")
            r = st.run_deploy("feat/ha-and-vault")
            self.assertEqual(r.returncode, 2, msg=r.stdout + r.stderr)
            ha_calls = [c["args"][0] for c in st.calls("ha_service")]
            self.assertNotIn("homeassistant/restart", ha_calls, msg=f"HA restarted mid-Ender-print: {ha_calls}")
            attempt = json.loads((st.pi_dir / "ha-config/.last_deploy_attempt.json").read_text(encoding="utf-8"))
            self.assertEqual(attempt.get("result"), "ABORTED")
            self.assertIn("ender:printing", attempt.get("error", ""))

class TestOpsRescueAndFetchLock(unittest.TestCase):
    def test_unpushed_pi_commit_is_saved_to_rescue_branch(self):
        import json, subprocess
        with StubStack(stub_verify=True) as st:
            hotfix_sha = st.commit_on_pi({"vault/server.py": "# unpushed hotfix\n"}, "Hotfix on Pi not pushed")
            res = st.run_deploy("master")
            self.assertEqual(res.returncode, 0, msg=res.stdout + res.stderr)
            branches = subprocess.check_output(
                ["git", "branch", "--list", "rescue/*"], cwd=st.pi_dir, text=True
            ).splitlines()
            self.assertTrue(branches, msg=f"No rescue branch created! stdout={res.stdout}")
            rescue_name = branches[0].strip().lstrip("* ")
            rescue_sha = subprocess.check_output(
                ["git", "rev-parse", rescue_name], cwd=st.pi_dir, text=True
            ).strip()
            self.assertEqual(rescue_sha, hotfix_sha)
            attempt = json.loads((st.pi_dir / "ha-config/.last_deploy_attempt.json").read_text(encoding="utf-8"))
            self.assertTrue(any(a.startswith("rescue-branch:") for a in attempt.get("actions", [])), msg=attempt)

    def test_collector_skips_fetch_when_deploy_active_or_locked(self):
        import importlib.util, subprocess
        from unittest import mock
        spec = importlib.util.spec_from_file_location(
            "collect_pi_health", pathlib.Path(__file__).resolve().parent.parent / "scripts/collect_pi_health.py"
        )
        cph = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cph)
        with StubStack(stub_verify=True) as st:
            cph.STACK_DIR = st.pi_dir
            calls = []
            real_run = subprocess.run
            def spy_run(cmd, *a, **kw):
                calls.append(list(cmd))
                return real_run(cmd, *a, **kw)
            with mock.patch.object(cph.sys, "argv", ["collect_pi_health.py", "--force-fetch"]), mock.patch.object(cph, "get_active_deploy_ref", return_value="master"),                  mock.patch.object(cph.subprocess, "run", side_effect=spy_run):
                cph.refresh_stack_version()
            self.assertFalse(any("fetch" in c for c in calls), msg=f"fetch ran during active deploy: {calls}")

def _seed_backup_dbs(st: StubStack):
    import sqlite3
    for rel, ddl in [
        (st.docker_vols_dir / "spoolman/spoolman.db", "CREATE TABLE spool (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO spool VALUES (1, 'PLA');"),
        (st.docker_vols_dir / "spoolmansync/spoolmansync.db", "CREATE TABLE settings (k TEXT PRIMARY KEY, v TEXT); INSERT INTO settings VALUES ('a', 'b');"),
        (st.pi_dir / "files/db/prints.db", "CREATE TABLE prints (id INTEGER PRIMARY KEY, print_name TEXT, status TEXT, started_at TEXT, makerworld_url TEXT, spool_id TEXT, printer_id TEXT, run_key TEXT); INSERT INTO prints VALUES (1, 'benchy', 'Success', '2026-12-28 10:00:00', '', '', 'x2d', 'rk1'); CREATE TABLE print_spools (id INTEGER PRIMARY KEY); CREATE TABLE print_pauses (id INTEGER PRIMARY KEY); PRAGMA user_version = 8;"),
    ]:
        rel.parent.mkdir(parents=True, exist_ok=True)
        con = sqlite3.connect(str(rel))
        con.executescript(ddl)
        con.commit()
        con.close()


class TestOpsBackups(unittest.TestCase):
    def test_backup_succeeds_without_ender_config_and_saves_monthly(self):
        import json
        with StubStack(stub_verify=True) as st:
            _seed_backup_dbs(st)
            ha_bk = st.pi_dir / "ha-config/backups"
            ha_bk.mkdir(parents=True, exist_ok=True)
            (ha_bk / "Automatic_backup_2026.12.2_2026-12-28_05.12_45002834.tar").write_bytes(b"tar-data")
            # Intentionally no backups/ender-config directory (OPS-5)
            res = st.run_backup()
            self.assertEqual(res.returncode, 0, msg=res.stdout + "\n" + res.stderr)
            cfgs = list((st.pi_dir / "backups").glob("stack-config-*.tar.gz"))
            self.assertTrue(cfgs, "stack-config tarball missing when ender-config absent")
            monthly_db = list((st.pi_dir / "backups/monthly").glob("apps-db-*.tar.gz"))
            monthly_cfg = list((st.pi_dir / "backups/monthly").glob("stack-config-*.tar.gz"))
            self.assertTrue(monthly_db, "Expected monthly DB tarball copy (OPS-8)")
            self.assertTrue(monthly_cfg, "Expected monthly config tarball copy (OPS-8)")
            status = json.loads((st.pi_dir / "ha-config/.last_backup_status.json").read_text(encoding="utf-8"))
            self.assertEqual(status.get("status"), "OK")
            self.assertEqual(status.get("ha_backup_count"), 1)

    def test_backup_skips_pruning_ha_backups_when_empty_and_flags_stale(self):
        import json
        with StubStack(stub_verify=True) as st:
            _seed_backup_dbs(st)
            (st.pi_dir / "backups/ender-config").mkdir(parents=True, exist_ok=True)
            (st.pi_dir / "backups/ender-config/printer.cfg").write_text("[printer]\n", encoding="utf-8")
            (st.pi_dir / "ha-config/backups").mkdir(parents=True, exist_ok=True)
            res = st.run_backup()
            self.assertEqual(res.returncode, 0, msg=res.stdout + "\n" + res.stderr)
            rclone_calls = [c["args"] for c in st.calls("rclone")]
            ha_deletes = [a for a in rclone_calls if a and a[0] in ("delete", "deletefile") and any("ha-backups" in x for x in a)]
            self.assertFalse(ha_deletes, msg=f"Pruned Drive ha-backups with no local HA backup: {ha_deletes}")
            status = json.loads((st.pi_dir / "ha-config/.last_backup_status.json").read_text(encoding="utf-8"))
            self.assertIn("HA Backup Stale", status.get("status", ""))
            self.assertEqual(status.get("ha_backup_count"), 0)

    def test_backup_snapshots_db_even_with_unreadable_3mf(self):
        import json, os
        if os.geteuid() == 0:
            self.skipTest("chmod 000 does not block root")
        with StubStack(stub_verify=True) as st:
            _seed_backup_dbs(st)
            (st.pi_dir / "backups/ender-config").mkdir(parents=True, exist_ok=True)
            (st.pi_dir / "backups/ender-config/printer.cfg").write_text("[printer]\n", encoding="utf-8")
            ha_bk = st.pi_dir / "ha-config/backups"
            ha_bk.mkdir(parents=True, exist_ok=True)
            (ha_bk / "Automatic_backup_2026.12.2_2026-12-28_05.12_45002834.tar").write_bytes(b"tar-data")
            bad_3mf = st.pi_dir / "ha-config/www/media/ha-bambulab/bad.3mf"
            bad_3mf.parent.mkdir(parents=True, exist_ok=True)
            bad_3mf.write_bytes(b"secret")
            bad_3mf.chmod(0o000)
            try:
                res = st.run_backup()
                self.assertEqual(res.returncode, 0, msg=res.stdout + "\n" + res.stderr)
                self.assertTrue(list((st.pi_dir / "backups").glob("apps-db-*.tar.gz")))
                self.assertTrue(list((st.pi_dir / "backups").glob("stack-config-*.tar.gz")))
                status = json.loads((st.pi_dir / "ha-config/.last_backup_status.json").read_text(encoding="utf-8"))
                self.assertGreaterEqual(int(status.get("harvest_skipped") or 0), 1)
            finally:
                bad_3mf.chmod(0o644)

    def test_backup_never_prunes_drive_ha_backups_below_five(self):
        import os, time
        with StubStack(stub_verify=True) as st:
            _seed_backup_dbs(st)
            (st.pi_dir / "backups/ender-config").mkdir(parents=True, exist_ok=True)
            (st.pi_dir / "backups/ender-config/printer.cfg").write_text("[printer]\n", encoding="utf-8")
            ha_bk = st.pi_dir / "ha-config/backups"
            ha_bk.mkdir(parents=True, exist_ok=True)
            (ha_bk / "Automatic_backup_2026.12.2_2026-12-28_05.12_00000006.tar").write_bytes(b"new")
            # Seed 6 old files on fake Drive (older than 14 days) + 1 fresh -> total 7; keep newest 5 -> delete only 2 oldest
            remote_ha = st.gdrive_dir / "gdrive/3DPrinting/ha-backups"
            remote_ha.mkdir(parents=True, exist_ok=True)
            old_ts = time.time() - 30 * 86400
            for i in range(1, 7):
                p = remote_ha / f"Automatic_backup_2026.11.1_2026-11-0{i}_05.00_0000000{i}.tar"
                p.write_bytes(b"old")
                os.utime(p, (old_ts, old_ts))
            res = st.run_backup()
            self.assertEqual(res.returncode, 0, msg=res.stdout + "\n" + res.stderr)
            remaining = sorted(p.name for p in remote_ha.iterdir() if p.is_file())
            self.assertGreaterEqual(len(remaining), 5, msg=f"Pruned below 5: {remaining}")

def _make_restore_tarballs(bk_dir: pathlib.Path, stamp: str, *, include_env: bool = True, print_rows: int = 10, spool_rows: int = 5):
    import sqlite3, tarfile, tempfile
    bk_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as td:
        td = pathlib.Path(td)
        db_root = td / "db"
        cfg_root = td / "cfg"
        for sub in ("prints", "spoolman", "spoolmansync"):
            (db_root / sub).mkdir(parents=True, exist_ok=True)
        con = sqlite3.connect(str(db_root / "prints/prints.db"))
        con.executescript(
            "CREATE TABLE prints (id INTEGER PRIMARY KEY, print_name TEXT, status TEXT, started_at TEXT, makerworld_url TEXT, spool_id TEXT, printer_id TEXT, run_key TEXT);"
            "CREATE TABLE print_spools (id INTEGER PRIMARY KEY);"
            "CREATE TABLE print_pauses (id INTEGER PRIMARY KEY);"
            "PRAGMA user_version = 8;"
        )
        for i in range(print_rows):
            con.execute("INSERT INTO prints VALUES (?, ?, 'Success', '2026-12-28 10:00:00', '', '', 'x2d', ?)", (i + 1, f"p{i}", f"rk{i}"))
        con.commit()
        con.close()

        con = sqlite3.connect(str(db_root / "spoolman/spoolman.db"))
        con.execute("CREATE TABLE spool (id INTEGER PRIMARY KEY)")
        for i in range(spool_rows):
            con.execute("INSERT INTO spool VALUES (?)", (i + 1,))
        con.commit()
        con.close()

        con = sqlite3.connect(str(db_root / "spoolmansync/spoolmansync.db"))
        con.execute("CREATE TABLE settings (k TEXT PRIMARY KEY, v TEXT)")
        con.commit()
        con.close()

        with tarfile.open(bk_dir / f"apps-db-{stamp}.tar.gz", "w:gz") as tf:
            for sub in ("prints", "spoolman", "spoolmansync"):
                tf.add(db_root / sub, arcname=sub)

        reqs = [
            "docker-compose.yml",
            "ha-config/configuration.yaml",
            "ha-config/automations.yaml",
            "ha-config/dashboard-3d-printing.json",
            "ha-config/www/bambu-hub/index.js",
            "ha-config/www/bambu-3d-viewer.js",
            "vault/server.py",
            "ops/crontab.txt",
        ]
        if include_env:
            reqs.append(".env")
        for rel in reqs:
            fp = cfg_root / rel
            fp.parent.mkdir(parents=True, exist_ok=True)
            fp.write_text("# stub\n", encoding="utf-8")
        with tarfile.open(bk_dir / f"stack-config-{stamp}.tar.gz", "w:gz") as tf:
            for p in cfg_root.rglob("*"):
                if p.is_file():
                    tf.add(p, arcname=str(p.relative_to(cfg_root)))


class TestOpsRestoreDrill(unittest.TestCase):
    def _run_drill(self, st: StubStack, extra_args=None, env_extra=None):
        import subprocess
        env = st.base_env(env_extra)
        return subprocess.run(
            [str(pathlib.Path(__file__).resolve().parent.parent / "ops/restore-test.sh"), *(extra_args or [])],
            cwd=st.pi_dir, env=env, text=True, capture_output=True,
        )

    def test_restore_drill_fails_on_stale_backup(self):
        with StubStack(stub_verify=True) as st:
            bk = st.pi_dir / "backups"
            _make_restore_tarballs(bk, "2020-01-01_05-30", include_env=True, print_rows=5)
            r = self._run_drill(st, [str(bk)])
            self.assertNotEqual(r.returncode, 0, msg=r.stdout + r.stderr)
            self.assertIn("older than 48", r.stdout.lower())

    def test_restore_drill_fails_without_env(self):
        import datetime
        stamp = datetime.datetime.now().strftime("%Y-%m-%d_%H-%M")
        with StubStack(stub_verify=True) as st:
            bk = st.pi_dir / "backups"
            _make_restore_tarballs(bk, stamp, include_env=False, print_rows=5)
            ha_bk = st.pi_dir / "ha-config/backups"
            ha_bk.mkdir(parents=True, exist_ok=True)
            (ha_bk / "Automatic_backup_2026.12.2_2026-12-28_05.12_45002834.tar").write_bytes(b"tar")
            r = self._run_drill(st, [str(bk)], env_extra={"HA_BACKUPS_DIR": str(ha_bk)})
            self.assertNotEqual(r.returncode, 0, msg=r.stdout + r.stderr)
            self.assertIn(".env", r.stdout)

    def test_restore_drill_fails_on_row_drop_and_missing_ha_backup(self):
        import datetime, json
        stamp = datetime.datetime.now().strftime("%Y-%m-%d_%H-%M")
        with StubStack(stub_verify=True) as st:
            bk = st.pi_dir / "backups"
            _make_restore_tarballs(bk, stamp, include_env=True, print_rows=10, spool_rows=5)
            status_path = st.pi_dir / "ha-config/.last_backup_status.json"
            status_path.write_text(json.dumps({"db_row_counts": {"prints": 100, "spools": 5}}), encoding="utf-8")
            ha_bk = st.pi_dir / "ha-config/backups"
            ha_bk.mkdir(parents=True, exist_ok=True)
            r = self._run_drill(st, [str(bk)], env_extra={"BACKUP_STATUS_PATH": str(status_path), "HA_BACKUPS_DIR": str(ha_bk)})
            self.assertNotEqual(r.returncode, 0, msg=r.stdout + r.stderr)
            self.assertIn("drop", r.stdout.lower())
            self.assertIn("ha backup", r.stdout.lower())

    def test_backup_records_row_counts_and_flags_row_drop(self):
        import json
        with StubStack(stub_verify=True) as st:
            _seed_backup_dbs(st)
            ha_bk = st.pi_dir / "ha-config/backups"
            ha_bk.mkdir(parents=True, exist_ok=True)
            (ha_bk / "Automatic_backup_2026.12.2_2026-12-28_05.12_45002834.tar").write_bytes(b"tar")
            (st.pi_dir / "ha-config/.last_backup_status.json").write_text(
                json.dumps({"db_row_counts": {"prints": 100, "spools": 1}}), encoding="utf-8"
            )
            res = st.run_backup()
            self.assertEqual(res.returncode, 0, msg=res.stdout + res.stderr)
            status = json.loads((st.pi_dir / "ha-config/.last_backup_status.json").read_text(encoding="utf-8"))
            self.assertEqual(status.get("db_row_counts"), {"prints": 1, "spools": 1})
            self.assertIn("Row Count Drop", status.get("status", ""))

    def test_backup_includes_scenes_and_custom_components_manifest(self):
        import json, tarfile
        with StubStack(stub_verify=True) as st:
            _seed_backup_dbs(st)
            ha_bk = st.pi_dir / "ha-config/backups"
            ha_bk.mkdir(parents=True, exist_ok=True)
            (ha_bk / "Automatic_backup_2026.12.2_2026-12-28_05.12_45002834.tar").write_bytes(b"tar")
            (st.pi_dir / "ha-config/scenes.yaml").write_text("", encoding="utf-8")
            cc = st.pi_dir / "ha-config/custom_components/bambu_lab"
            cc.mkdir(parents=True, exist_ok=True)
            (cc / "manifest.json").write_text(json.dumps({"domain": "bambu_lab", "name": "Bambu Lab", "version": "0.0.0"}), encoding="utf-8")
            res = st.run_backup()
            self.assertEqual(res.returncode, 0, msg=res.stdout + "\n" + res.stderr)
            cfg_tar = next((st.pi_dir / "backups").glob("stack-config-*.tar.gz"))
            with tarfile.open(cfg_tar, "r:gz") as tf:
                names = set(tf.getnames())
                self.assertIn("ha-config/scenes.yaml", names)
                self.assertIn("backups/custom_components_manifest.json", names)
                manifest = json.loads(tf.extractfile("backups/custom_components_manifest.json").read().decode("utf-8"))
                self.assertEqual(manifest[0]["domain"], "bambu_lab")

class TestOpsBackupEncryption(unittest.TestCase):
    def test_backup_uses_rclone_crypt_remote_when_configured(self):
        import json
        with StubStack(stub_verify=True) as st:
            _seed_backup_dbs(st)
            st.update_state(rclone_remotes=["gdrive:", "gdrive-crypt:"])
            ha_bk = st.pi_dir / "ha-config/backups"
            ha_bk.mkdir(parents=True, exist_ok=True)
            (ha_bk / "Automatic_backup_2026.12.2_2026-12-28_05.12_45002834.tar").write_bytes(b"tar")
            res = st.run_backup(env_extra={"BACKUP_CRYPT_REMOTE": "gdrive-crypt:"})
            self.assertEqual(res.returncode, 0, msg=res.stdout + "\n" + res.stderr)
            rclone_calls = [c["args"] for c in st.calls("rclone")]
            self.assertTrue(
                any(a[0] == "copy" and any(x.startswith("gdrive-crypt:") for x in a) for a in rclone_calls),
                msg=f"Expected encrypted upload to gdrive-crypt:, got {rclone_calls}",
            )
            status = json.loads((st.pi_dir / "ha-config/.last_backup_status.json").read_text(encoding="utf-8"))
            self.assertTrue(status.get("encrypted_upload"))

    def test_backup_fails_closed_when_crypt_remote_missing(self):
        with StubStack(stub_verify=True) as st:
            _seed_backup_dbs(st)
            st.update_state(rclone_remotes=["gdrive:"])
            ha_bk = st.pi_dir / "ha-config/backups"
            ha_bk.mkdir(parents=True, exist_ok=True)
            (ha_bk / "Automatic_backup_2026.12.2_2026-12-28_05.12_45002834.tar").write_bytes(b"tar")
            res = st.run_backup(env_extra={"BACKUP_CRYPT_REMOTE": "gdrive-crypt:"})
            self.assertNotEqual(res.returncode, 0, msg=res.stdout + "\n" + res.stderr)
            self.assertIn("gdrive-crypt:", res.stdout + res.stderr)

class TestOpsSmallFixes(unittest.TestCase):
    def test_debug_slice_reads_raw_ha_gzip_archive_utc_to_local(self):
        import datetime, gzip, subprocess
        with StubStack(stub_verify=True) as st:
            # Build a window around 2026-12-24 08:15 local time
            local_target = datetime.datetime(2026, 12, 24, 8, 15).astimezone()
            utc_hit = local_target.astimezone(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000000000Z")
            utc_miss = (local_target + datetime.timedelta(hours=3)).astimezone(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000000000Z")
            gz_path = st.pi_dir / "logs/raw-ha-2026-12-24.log.gz"
            with gzip.open(gz_path, "wt", encoding="utf-8") as fh:
                fh.write(f"{utc_hit} ERROR test_archived_hit_line\n")
                fh.write(f"{utc_miss} ERROR test_archived_miss_line\n")
            st.update_state(docker_logs_output="")
            proc = subprocess.run(
                [sys.executable, str(st.pi_dir / "scripts/debug-slice.py"), "2026-12-24 08:15", "-w", "15"],
                cwd=st.pi_dir, env=st.base_env(), text=True, capture_output=True,
            )
            self.assertEqual(proc.returncode, 0, msg=proc.stderr)
            self.assertIn("test_archived_hit_line", proc.stdout, msg=proc.stdout)
            self.assertNotIn("test_archived_miss_line", proc.stdout, msg=proc.stdout)

    def test_makefile_lint_sh_fails_on_first_bad_script(self):
        import subprocess
        mk = (pathlib.Path(__file__).resolve().parent.parent / "Makefile").read_text(encoding="utf-8")
        # Extract the lint-sh loop line and execute it with bad.sh followed by good.sh
        line = next(ln.strip().lstrip("@") for ln in mk.splitlines() if "bash -n" in ln)
        with StubStack(stub_verify=True) as st:
            bad = st.root / "bad.sh"
            good = st.root / "good.sh"
            bad.write_text("if then broken\n", encoding="utf-8")
            good.write_text("echo ok\n", encoding="utf-8")
            cmd = line.replace("$(SH_FILES)", f"{bad} {good}").replace("$$f", "$f")
            proc = subprocess.run(["sh", "-c", cmd], text=True, capture_output=True)
            self.assertNotEqual(proc.returncode, 0, msg="lint-sh loop exited 0 despite syntax error in first script!")

if __name__ == "__main__":
    unittest.main()
