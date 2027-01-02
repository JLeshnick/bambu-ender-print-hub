"""T1 offline unit tests for the Bambu 3D Print Stack.

Runs anywhere (Pi, Mac, Windows, GitHub Actions) with zero Docker, HA, or printer dependencies.
"""
import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _load_module(name: str, rel_path: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / rel_path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


def _make_sample_3mf_bytes() -> bytes:
    """Build a tiny valid Bambu dual-nozzle .gcode.3mf zip in memory."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(
            "Metadata/slice_info.config",
            """<?xml version="1.0" encoding="UTF-8"?>
<config>
  <plate>
    <metadata key="index" value="1"/>
    <metadata key="prediction" value="3600"/>
    <metadata key="weight" value="42.5"/>
    <nozzle id="0" extruder_id="1"/>
    <nozzle id="1" extruder_id="2"/>
    <filament id="1" group_id="0" type="PLA" color="#FF5500" used_g="30.0"/>
    <filament id="2" group_id="1" type="PETG" color="#00AAFF" used_g="12.5"/>
  </plate>
</config>""",
        )
        zf.writestr(
            "3D/3dmodel.model",
            """<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <resources>
    <object id="1" type="model">
      <mesh>
        <vertices>
          <vertex x="0" y="0" z="0"/>
          <vertex x="10" y="0" z="0"/>
          <vertex x="0" y="10" z="0"/>
          <vertex x="0" y="0" z="10"/>
        </vertices>
        <triangles>
          <triangle v1="0" v2="1" v3="2"/>
          <triangle v1="0" v2="1" v3="3"/>
          <triangle v1="1" v2="2" v3="3"/>
          <triangle v1="0" v2="2" v3="3"/>
        </triangles>
      </mesh>
    </object>
  </resources>
  <build>
    <item objectid="1"/>
  </build>
</model>""",
        )
        zf.writestr(
            "Metadata/plate_1.gcode",
            "\n".join([
                "; CHANGE_LAYER",
                "; Z_HEIGHT: 0.2",
                "; FEATURE: Outer wall",
                "G1 X10 Y10 E0.5",
                "G1 X20 Y10 E1.0",
                "G1 X20 Y20 E1.5",
                "; CHANGE_LAYER",
                "; Z_HEIGHT: 0.4",
                "; FEATURE: Outer wall",
                "G1 X10 Y10 E2.0",
                "G1 X20 Y20 E2.5",
            ]),
        )
    return buf.getvalue()


class TestVaultHelpers(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmp = tempfile.TemporaryDirectory()
        os.environ["PROJECTS_DIR"] = cls._tmp.name
        os.environ["ARCHIVED_DIR"] = cls._tmp.name
        os.environ["PRINTS_DB_PATH"] = str(Path(cls._tmp.name) / "prints.db")
        os.environ["WWW_DIR"] = cls._tmp.name
        os.environ["HA_STORAGE_DIR"] = cls._tmp.name
        cls.vault = _load_module("vault_server_test", "vault/server.py")

    @classmethod
    def tearDownClass(cls):
        cls._tmp.cleanup()

    def test_sanitize_filename_strips_browser_dupes_and_traversal(self):
        self.assertEqual(self.vault.sanitize_filename("Bench (1).3mf"), "Bench.3mf")
        self.assertEqual(self.vault.sanitize_filename("../../evil (2).3mf"), "evil.3mf")
        self.assertTrue(self.vault.sanitize_filename("my_part").endswith(".3mf"))

    def test_clean_match_key(self):
        self.assertEqual(
            self.vault._clean_match_key("Desk Cable Clip_plate_1.gcode.3mf"),
            self.vault._clean_match_key("Desk Cable Clip"),
        )

    def test_inspect_3mf(self):
        raw = _make_sample_3mf_bytes()
        meta = self.vault.inspect_3mf(raw)
        self.assertTrue(meta["has_gcode"])
        self.assertFalse(meta["editable"])
        with self.assertRaises(ValueError):
            self.vault.inspect_3mf(b"not a zip")
        # 10.2: server-side mesh/toolpath extraction was dead code (the browser viewer parses
        # raw3mf/rawgcode itself) and was removed along with /api/preview3d & /api/live-preview.
        self.assertFalse(hasattr(self.vault, "_extract_mesh_from_3mf"))
        self.assertFalse(hasattr(self.vault, "get_preview3d"))

    def test_cors_allowlist_and_token_guard(self):
        os.environ["VAULT_ALLOWED_ORIGINS"] = "https://custom.example.ts.net"
        self.assertTrue(self.vault.is_allowed_origin("http://homeassistant.local:8123"))
        self.assertTrue(self.vault.is_allowed_origin("https://custom.example.ts.net"))
        self.assertFalse(self.vault.is_allowed_origin("https://evil.example.com"))
        self.assertFalse(self.vault.verify_ha_token(""))
        self.assertFalse(self.vault.verify_ha_token("Basic abc123"))

    def test_atomic_links_db_concurrent_writes(self):
        import concurrent.futures
        def write_i(i):
            self.vault._save_links_db({"links": {str(i): f"model_{i}.3mf"}, "unlinked": {}})
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as ex:
            list(ex.map(write_i, range(20)))
        db = self.vault._load_links_db()
        self.assertIn("links", db)
        self.assertIsInstance(db["links"], dict)

    def test_vault_get_print_details(self):
        import sqlite3
        db_p = Path(os.environ["PRINTS_DB_PATH"])
        conn = sqlite3.connect(db_p)
        conn.execute(
            "CREATE TABLE IF NOT EXISTS prints (id INTEGER PRIMARY KEY, slicer_settings TEXT, raw_telemetry TEXT)"
        )
        conn.execute(
            "INSERT OR REPLACE INTO prints (id, slicer_settings, raw_telemetry) VALUES (?, ?, ?)",
            (42, "layer_height = 0.2", '{"ok":1}'),
        )
        conn.commit()
        conn.close()
        det = self.vault.get_print_details(42)
        self.assertEqual(det["id"], 42)
        self.assertEqual(det["slicer_settings"], "layer_height = 0.2")
        self.assertEqual(det["raw_telemetry"], '{"ok":1}')
        self.assertIsNone(self.vault.get_print_details(999999))


class TestLogPrintHelpers(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.lp = _load_module("log_print_test", "ha-config/log_print.py")

    def test_parse_extruder_weights_dual_nozzle(self):
        res = self.lp.parse_extruder_weights(_make_sample_3mf_bytes())
        left_w, right_w = res[0], res[1]
        self.assertAlmostEqual(left_w, 30.0, places=1)
        self.assertAlmostEqual(right_w, 12.5, places=1)

    def test_cancelled_weight_scaling(self):
        fake = {
            "print_progress": "25",
            "current_layer": "50",
            "total_layer_count": "200",
        }
        def fake_find(domain, suffix, default=""):
            return {"state": fake.get(suffix, default), "attributes": {}}
        w, notes = self.lp.compute_weight_and_notes(fake_find, "Cancelled", 80.0)
        self.assertAlmostEqual(w, 20.0, places=1)
        self.assertIn("25%", notes)

    def test_ams_unit_guard(self):
        self.assertTrue(self.lp._is_valid_ams_unit(0))
        self.assertFalse(self.lp._is_valid_ams_unit(254))
        self.assertFalse(self.lp._is_valid_ams_unit(255))
        self.assertFalse(self.lp._is_valid_ams_unit(-1))


class TestFilamentMismatchHelpers(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.fm = _load_module("mismatch_test", "ha-config/check_filament_mismatch.py")

    def test_hex_normalization_and_distance(self):
        self.assertEqual(self.fm._norm_hex("#ff5500ff"), "FF5500")
        self.assertEqual(self.fm._norm_hex("00aaff"), "00AAFF")
        self.assertEqual(self.fm._hex_dist("FF0000", "FF0000"), 0.0)
        self.assertGreater(self.fm._hex_dist("FF0000", "0000FF"), 300.0)


class TestQueueManager(unittest.TestCase):
    def test_queue_load_save_roundtrip(self):
        qm = _load_module("queue_mgr_test", "ha-config/queue_manager.py")
        with tempfile.TemporaryDirectory() as td:
            qm.QUEUE_FILE = Path(td) / "print_queue.json"
            qm.WWW_DIR = Path(td)
            self.assertEqual(qm._load_queue()["items"], [])
            sample = {"items": [{"id": "q1", "name": "Test Part", "status": "queued"}]}
            qm._save_queue(sample)
            self.assertEqual(qm._load_queue()["items"], sample["items"])


class TestDeployScript(unittest.TestCase):
    @unittest.skipIf(os.name == "nt", "deploy.sh needs POSIX bash + python3 (runs in CI / on the Pi)")
    def test_print_version_json(self):
        out = subprocess.check_output(
            ["bash", str(ROOT / "deploy.sh"), "--print-version"],
            cwd=ROOT,
            text=True,
        )
        data = json.loads(out)
        for key in ("version", "branch", "commit", "dirty", "deployed_by"):
            self.assertIn(key, data)
        self.assertEqual(data["verify_status"], "dry-run")



class TestDeployTriggerValidation(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ph = _load_module("pi_health_test", "scripts/collect_pi_health.py")

    def test_validate_deploy_ref(self):
        self.assertEqual(self.ph.validate_deploy_ref("master"), "master")
        self.assertEqual(self.ph.validate_deploy_ref("feat/2.3-vault-auth"), "feat/2.3-vault-auth")
        self.assertEqual(self.ph.validate_deploy_ref("deploy-2026-12-15-1700"), "deploy-2026-12-15-1700")
        self.assertEqual(self.ph.validate_deploy_ref("../etc/passwd"), "")
        self.assertEqual(self.ph.validate_deploy_ref("master; rm -rf /"), "")
        self.assertEqual(self.ph.validate_deploy_ref(""), "")
        self.assertEqual(self.ph.validate_deploy_ref("-evil"), "")
        self.assertEqual(self.ph.validate_deploy_ref("--force"), "")



class TestStackStatsAndCleanup(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ss = _load_module("stack_stats_test", "ha-config/stack_stats.py")

    def test_harvest_new_timelapses_atomic_and_skips_tiny(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            cfg = root / "ha-config"
            tl = root / "files/timelapses"
            media = cfg / "www/media/ha-bambulab/20P/timelapse"
            media.mkdir(parents=True)
            tl.mkdir(parents=True)
            (media / "tiny.mp4").write_bytes(b"0" * 100)
            (media / "real.mp4").write_bytes(b"A" * 20000)

            orig_cfg = self.ss.CONFIG_DIR
            orig_fn = self.ss._timelapse_dir
            try:
                self.ss.CONFIG_DIR = cfg
                self.ss._timelapse_dir = lambda: tl
                copied = self.ss.harvest_new_timelapses()
                self.assertEqual(copied, 1)
                self.assertTrue((tl / "real.mp4").exists())
                self.assertFalse((tl / "tiny.mp4").exists())
                self.assertEqual([p for p in tl.iterdir() if p.suffix == ".tmp"], [])
                # Second run skips already-copied file
                self.assertEqual(self.ss.harvest_new_timelapses(), 0)
            finally:
                self.ss.CONFIG_DIR = orig_cfg
                self.ss._timelapse_dir = orig_fn

    def test_nocodb_and_dead_js_removed(self):
        ss_src = (ROOT / "ha-config/stack_stats.py").read_text(encoding="utf-8")
        lp_src = (ROOT / "ha-config/log_print.py").read_text(encoding="utf-8")
        hub_dir = ROOT / "ha-config/www/bambu-hub"
        js_src = "\n".join(
            p.read_text(encoding="utf-8")
            for p in [ROOT / "ha-config/www/bambu-hub-cards.js", *sorted(hub_dir.rglob("*.js"))]
        )
        self.assertNotIn("fetch_all_nocodb_rows", ss_src)
        self.assertNotIn("_cache_nocodb_cover", ss_src)
        self.assertNotIn("NOCODB_URL", lp_src)
        self.assertNotIn("upload_attachment", lp_src)
        self.assertNotIn("mountModal3DViewer", js_src)
        self.assertNotIn("SPOOLMAN_URL", js_src)
        self.assertNotIn("bambu-telemetry-v3", js_src)
        self.assertIn("DEFAULT_TAG_PRESETS", js_src)
        self.assertIn("getTagPresets", js_src)
        util_src = (hub_dir / "core/util.js").read_text(encoding="utf-8")
        self.assertIn("let _activeCustomMenu", util_src)
        self.assertIn("let _activeCustomAnchor", util_src)
        self.assertFalse((ROOT / "ha-config/www/bambu-hub-cards.legacy.js").exists(), "legacy bundle was removed in 10.2; git history is the rollback")
        self.assertFalse((hub_dir / "cards/printer-control.js").exists(), "retired off-dashboard printer-control.js was removed in 11A.5")
        self.assertTrue((hub_dir / "index.js").exists())
        self.assertEqual(len(list((hub_dir / "cards").glob("*.js"))), 15)
        bd_src = (hub_dir / "cards/breakdown.js").read_text(encoding="utf-8")
        self.assertIn("loadPrintTimeline", bd_src)
        self.assertNotIn("fetch(`/local/print_timeline.json", bd_src)
        for card_path in sorted((hub_dir / "cards").glob("*.js")):
            card_txt = card_path.read_text(encoding="utf-8")
            self.assertNotIn("attachShadow", card_txt, f"duplicate attachShadow in {card_path.name}")
            if "disconnectedCallback(" in card_txt:
                self.assertIn("super.disconnectedCallback()", card_txt, f"missing super.disconnectedCallback in {card_path.name}")


    def test_fetch_backup_probes_services_and_handles_missing_status(self):
        with tempfile.TemporaryDirectory() as td:
            orig_cfg = self.ss.CONFIG_DIR
            orig_probe = self.ss._probe_http_ok
            try:
                self.ss.CONFIG_DIR = Path(td)
                self.ss._probe_http_ok = lambda url, timeout=2: (False, "conn refused") if "8124" in url else (True, "")
                res = self.ss.fetch_backup({"TZ": "America/Chicago"})
                self.assertEqual(res["state"], "Unknown")
                self.assertFalse(res["vault_ok"])
                self.assertIn("conn refused", res["vault_error"])
                self.assertTrue(res["spoolman_ok"])
                self.assertIn("disk_use_pct", res)
            finally:
                self.ss.CONFIG_DIR = orig_cfg
                self.ss._probe_http_ok = orig_probe

    def test_hybrid_iframe_alert_banner_and_hourly_alerts(self):
        dash = json.loads((ROOT / "ha-config/dashboard-3d-printing.json").read_text(encoding="utf-8"))
        for v in dash["views"]:
            if v.get("type") == "sections":
                cards = [c.get("type") for s in v.get("sections", []) for c in s.get("cards", [])]
                self.assertIn("custom:bambu-alert-banner-v4", cards, f"missing banner on {v.get('path')}")
            elif v.get("path") in ("spoolman", "spoolmansync"):
                self.assertEqual(v["cards"][0]["type"], "custom:bambu-iframe-v4")
        auto_txt = (ROOT / "ha-config/automations.yaml").read_text(encoding="utf-8")
        self.assertIn("x2d_urgent_backup_stale", auto_txt)
        self.assertIn("x2d_urgent_stack_health_alert", auto_txt)
        self.assertGreaterEqual(auto_txt.count("platform: time_pattern"), 2)

    def test_local_ui_harness_files(self):
        harness = (ROOT / "dev/harness.html").read_text(encoding="utf-8")
        fixtures = (ROOT / "dev/fixtures.js").read_text(encoding="utf-8")
        pw_test = (ROOT / "tests/playwright_ui.mjs").read_text(encoding="utf-8")
        self.assertIn("runLeakCheck", harness)
        self.assertIn("bambu-alert-banner-v4", harness)
        self.assertIn("makeFakeHass", fixtures)
        self.assertIn("FIXTURE_TIMELINE", fixtures)
        self.assertIn("runLeakCheck", pw_test)


    def test_slim_print_timeline_omits_blobs(self):
        ss_src = (ROOT / "ha-config/stack_stats.py").read_text(encoding="utf-8")
        self.assertIn('"has_slicer":', ss_src)
        self.assertNotIn('"slicer_settings": str(', ss_src)
        self.assertNotIn('"raw_telemetry": str(', ss_src)
        dep_src = (ROOT / "deploy.sh").read_text(encoding="utf-8")
        self.assertIn("--dev)", dep_src)
        self.assertIn("get_live_js_version", dep_src)


    def test_phase6_visual_consistency_and_mobile(self):
        theme_txt = (ROOT / "ha-config/themes/bambu_dark.yaml").read_text(encoding="utf-8")
        for tok in ("bh-fs-xs:", "bh-fs-sm:", "bh-fs-md:", "bh-fs-lg:", "bh-fs-xl:", "bh-accent-fg:", "bh-text:"):
            self.assertGreaterEqual(theme_txt.count(tok), 4, f"expected {tok} in dark/light sections of both themes")
        hub = ROOT / "ha-config/www/bambu-hub"
        styles_txt = (hub / "core/styles.js").read_text(encoding="utf-8")
        self.assertIn("--bh-fs-sm: 12px", styles_txt)
        self.assertIn("@media (pointer: coarse)", styles_txt)
        self.assertIn("min-height: 28px", styles_txt)
        self.assertIn(".scrub-bar", styles_txt)
        util_txt = (hub / "core/util.js").read_text(encoding="utf-8")
        self.assertIn("export function mdiIcon(", util_txt)
        self.assertIn("<ha-icon", util_txt)
        for p in sorted((hub / "cards").glob("*.js")) + sorted((hub / "modal").glob("*.js")):
            src = p.read_text(encoding="utf-8")
            for emoji in ("🖨", "📷", "💡", "⚠", "✓", "✕"):
                self.assertNotIn(emoji, src, f"unexpected UI emoji {emoji} in {p.name}")
        for rel in ("cards/print-log.js", "cards/print-queue.js", "cards/ams-graphic.js", "modal/print-modal.js", "modal/vault-browser.js"):
            src = (hub / rel).read_text(encoding="utf-8")
            self.assertIn("@media (max-width:", src, f"missing responsive @media rule in {rel}")


    def test_dist_sync_numeric_pruning_and_dev_container_path(self):
        dep_src = (ROOT / "deploy.sh").read_text(encoding="utf-8")
        self.assertNotIn('ls -1dt "$dist_root"/v*', dep_src)
        self.assertNotIn('ls -1dt "$DEV_ROOT"/v*', dep_src)
        self.assertIn('touch "$target"', dep_src)
        self.assertIn("_dev_dashboard.json", dep_src)
        pm_src = (ROOT / "ha-config/www/bambu-hub/modal/print-modal.js").read_text(encoding="utf-8")
        self.assertIn("Failed to load print details from Project Vault", pm_src)
        bc_src = (ROOT / "ha-config/www/bambu-hub/core/base-card.js").read_text(encoding="utf-8")
        self.assertIn("if (!this.shadowRoot) this.attachShadow", bc_src)
        bh_src = (ROOT / "ha-config/www/bambu-hub-cards.js").read_text(encoding="utf-8")
        self.assertIn("distFallback", bh_src)
        self.assertIn('sync_frontend_dist "$((CUR_JS_VER + 1))"', dep_src)


    def test_light_mode_tooltips_custom_dropdowns_and_mobile_scrub(self):
        hub = ROOT / "ha-config/www/bambu-hub"
        # No native <select> elements should remain in cards or modals
        for p in sorted((hub / "cards").glob("*.js")) + sorted((hub / "modal").glob("*.js")):
            src = p.read_text(encoding="utf-8")
            self.assertNotIn("<select", src, f"native <select> found in {p.name}; use openCustomSelectMenu")

        util_txt = (hub / "core/util.js").read_text(encoding="utf-8")
        self.assertIn("isLightElement(", util_txt)
        self.assertIn('role", "listbox"', util_txt)
        self.assertIn('role", "option"', util_txt)

        pm_txt = (hub / "modal/print-modal.js").read_text(encoding="utf-8")
        self.assertIn(".backdrop.light-theme", pm_txt)
        self.assertIn("--bh-tooltip-bg", pm_txt)
        self.assertIn("attachChartTouchScrub", pm_txt)
        self.assertIn("export function attachChartTouchScrub(", util_txt)
        self.assertIn("touchend", util_txt)
        self.assertIn("touchcancel", util_txt)
        self.assertIn("export function showToast(", util_txt)
        te_txt = (hub / "cards/telemetry-explorer.js").read_text(encoding="utf-8")
        self.assertIn("attachChartTouchScrub(", te_txt)
        self.assertIn("sb-thermals", te_txt)
        self.assertIn("attachChartTouchScrub(", (hub / "cards/analytics-explorer.js").read_text(encoding="utf-8"))
        self.assertIn("_checkDeepLink", (hub / "cards/print-log.js").read_text(encoding="utf-8"))

        pl_txt = (hub / "cards/print-log.js").read_text(encoding="utf-8")
        self.assertIn("isLightTheme(this._hass)", pl_txt)
        self.assertIn("pl-filter-toggle", pl_txt)

        bd_txt = (hub / "cards/breakdown.js").read_text(encoding="utf-8")
        self.assertIn("--bh-tooltip-bg", bd_txt)

        an_txt = (hub / "cards/analytics-explorer.js").read_text(encoding="utf-8")
        self.assertIn("minmax(min(420px, 100%), 1fr)", an_txt)

        pq_txt = (hub / "cards/print-queue.js").read_text(encoding="utf-8")
        self.assertGreater(pq_txt.index("@media (max-width:"), pq_txt.index(".q-list {"))


    def test_tooltip_seconds_and_fast_spoolman_polling(self):
        hub = ROOT / "ha-config/www/bambu-hub"
        util_txt = (hub / "core/util.js").read_text(encoding="utf-8")
        self.assertIn("withSeconds = false", util_txt)
        self.assertIn("second", util_txt)

        te_txt = (hub / "cards/telemetry-explorer.js").read_text(encoding="utf-8")
        self.assertIn("fmtClock(this._hoverTs, true, true)", te_txt)
        pm_txt = (hub / "modal/print-modal.js").read_text(encoding="utf-8")
        self.assertIn("fmtClock(ts, false, true)", pm_txt)

        api_txt = (hub / "core/api.js").read_text(encoding="utf-8")
        self.assertIn("export function triggerSpoolmanRefresh(", api_txt)
        ag_txt = (hub / "cards/ams-graphic.js").read_text(encoding="utf-8")
        self.assertIn("triggerSpoolmanRefresh(", ag_txt)
        self.assertIn("btn-ams-sync", ag_txt)

        cfg_txt = (ROOT / "ha-config/configuration.yaml").read_text(encoding="utf-8")
        self.assertIn("scan_interval: 60", cfg_txt)
        auto_txt = (ROOT / "ha-config/automations.yaml").read_text(encoding="utf-8")
        self.assertIn("x2d_refresh_spoolman_on_tray_change", auto_txt)


    def test_theme_flash_badge_colors_and_modal_safe_area(self):
        hub = ROOT / "ha-config/www/bambu-hub"
        st_txt = (hub / "core/styles.js").read_text(encoding="utf-8")
        self.assertIn(":host(.light-theme)", st_txt)
        self.assertNotIn("ha-card.light-theme .badge {", st_txt)
        self.assertNotIn("ha-card.light-theme .pill-btn,", st_txt)
        self.assertIn("user-select: none;", st_txt)

        sh_txt = (hub / "cards/system-health.js").read_text(encoding="utf-8")
        self.assertIn("this.syncTheme();", sh_txt)
        self.assertIn(":host(.light-theme) .tog.on", sh_txt)

        pm_txt = (hub / "modal/print-modal.js").read_text(encoding="utf-8")
        self.assertIn("safe-area-inset-top", pm_txt)
        self.assertIn("show-mob-info", pm_txt)
        self.assertIn("m-tab-mob", pm_txt)
        self.assertGreater(pm_txt.index("@media (max-width: 780px)"), pm_txt.index(".m-info {"))
        pl_txt = (hub / "cards/print-log.js").read_text(encoding="utf-8")
        self.assertIn("@media (hover: hover) { tr.click-row:hover td", pl_txt)
        self.assertIn("--app-header-background-color", pm_txt)

    def test_cancelled_status_reclassification_and_deploy_hardening(self):
        import importlib.util

        spec = importlib.util.spec_from_file_location("log_print_mod", ROOT / "ha-config/log_print.py")
        lp = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(lp)

        # 0500_400E -> Cancelled
        def f_code(dom, suf, default=""):
            if suf == "print_error":
                return {"state": "on", "attributes": {"code": "0500_400E", "error": "Printing was cancelled."}}
            return {"state": "off", "attributes": {"Count": 0}}
        self.assertEqual(lp.resolve_final_status("Failed", f_code), "Cancelled")

        # Manual abort with no error/HMS -> Cancelled
        def f_noerr(dom, suf, default=""):
            return {"state": "off", "attributes": {"Count": 0}}
        self.assertEqual(lp.resolve_final_status("Failed", f_noerr), "Cancelled")

        # Real slicer error -> stays Failed
        def f_real(dom, suf, default=""):
            if suf == "print_error":
                return {"state": "on", "attributes": {"code": "0500_4014", "error": "Slicing failed"}}
            return {"state": "off", "attributes": {"Count": 0}}
        self.assertEqual(lp.resolve_final_status("Failed", f_real), "Failed")

        # Success passthrough
        self.assertEqual(lp.resolve_final_status("Success", f_noerr), "Success")

        # Deploy baseline & immutable dist checks
        deploy_txt = (ROOT / "deploy.sh").read_text(encoding="utf-8")
        self.assertIn("LAST_DEPLOY_SHA", deploy_txt)
        self.assertIn("frontend_dist_needs_bump", deploy_txt)
        self.assertIn("STRICT_DEPLOY_CHECK=1", deploy_txt)

        # Throttled git fetch in collect_pi_health.py
        cph_txt = (ROOT / "scripts/collect_pi_health.py").read_text(encoding="utf-8")
        self.assertIn("print-pi-last-git-fetch", cph_txt)
        self.assertIn("--force-fetch", cph_txt)

    def test_makerworld_generic_guard_and_archive_matching(self):
        import importlib.util, tempfile, datetime

        spec = importlib.util.spec_from_file_location("vault_srv_mod", ROOT / "vault/server.py")
        vs = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(vs)

        # 1. Generic print names ('unknown') must never match MakerWorld or poison siblings
        prints = [
            {"id": 89, "name": "unknown", "start_ms": 1765900000000},
            {"id": 78, "name": "unknown", "start_ms": 1765800000000},
            {"id": 90, "name": "T-shirt_holder", "start_ms": 1765900100000},
        ]
        cloud = [
            {
                "designId": 3624624,
                "profileId": 999,
                "designTitle": "T-shirt holder",
                "title": "T-shirt_holder",
                "modelId": "US123",
                "startTime": datetime.datetime.fromtimestamp(1765900100, tz=datetime.timezone.utc).isoformat(),
            }
        ]
        mw = vs._resolve_makerworld_map(prints, cloud)
        self.assertIn("90", mw)
        self.assertNotIn("89", mw)
        self.assertNotIn("78", mw)

        # 2. Archive matching handles UTC folder timestamp & repeat prints >2h apart
        with tempfile.TemporaryDirectory() as td:
            tdp = Path(td)
            arch_dir = tdp / "printed-3mf"
            media_dir = tdp / "ha-media"
            # Folder timestamp is UTC 18:50:01 while local TZ is UTC-6
            fdir = arch_dir / "2026-12-09_18-50-01_Wave - glasses holder"
            fdir.mkdir(parents=True)
            import zipfile as _zf; _zbuf = io.BytesIO()
            with _zf.ZipFile(_zbuf, "w") as _z:
                _z.writestr("Metadata/plate_1.gcode", "G28\n" * 300)
            (fdir / "12345-Wave - glasses holder.gcode.3mf").write_bytes(_zbuf.getvalue())

            orig_arch, orig_media = vs.ARCHIVED_DIR, vs.HA_MEDIA_DIR
            try:
                vs.ARCHIVED_DIR, vs.HA_MEDIA_DIR = arch_dir, media_dir
                s_utc = int(datetime.datetime(2026, 12, 9, 18, 29, 37, tzinfo=datetime.timezone.utc).timestamp() * 1000)
                s_later = s_utc + 86400 * 1000 * 3  # 3 days later (repeat print)
                res = vs._match_archived_3mfs([
                    {"id": 47, "name": "Wave - glasses holder", "start_ms": s_utc},
                    {"id": 92, "name": "Wave - glasses holder", "start_ms": s_later},
                ])
                self.assertIn("47", res)
                self.assertIn("92", res)
            finally:
                vs.ARCHIVED_DIR, vs.HA_MEDIA_DIR = orig_arch, orig_media

        # 3. Verify vault streaming, refresh_cloud & log_print vault ping
        v_txt = (ROOT / "vault/server.py").read_text(encoding="utf-8")
        self.assertIn("def _stream_file(", v_txt)
        self.assertIn("refresh_cloud", v_txt)
        self.assertIn("_archive_ha_media_3mfs", v_txt)
        lp_txt = (ROOT / "ha-config/log_print.py").read_text(encoding="utf-8")
        self.assertIn("/api/projects?force=1&refresh_cloud=1", lp_txt)

    def test_batch_c_ui_polish_targets_and_printer_strip(self):
        hub = ROOT / "ha-config/www/bambu-hub"
        pm = (hub / "modal/print-modal.js").read_text(encoding="utf-8")
        # 8.5 Info & Tags hidden on desktop after .m-tab
        self.assertGreater(pm.index(".m-tab.m-tab-mob { display: none; }"), pm.index(".m-tab.active {"))
        # 8.6 Renamed Preview
        self.assertIn('label: "Preview"', pm)
        self.assertNotIn("CAD / Plate Preview", pm)
        # 8.7 Finished spec in modal
        self.assertIn('p.isLive ? "ETA" : "Finished"', pm)

        pl = (hub / "cards/print-log.js").read_text(encoding="utf-8")
        # 8.8 No (CT), stacked date, no Media column
        self.assertNotIn("Date (CT)", pl)
        self.assertNotIn("<th>Media</th>", pl)
        self.assertIn("dt-stack", pl)
        self.assertIn("showToast(", pl)

        te = (hub / "cards/telemetry-explorer.js").read_text(encoding="utf-8")
        # 8.7 Swimlane Finished/ETA + 8.9 step-after active-only target shelves
        self.assertIn('found.isLive ? "ETA" : "Finished"', te)
        self.assertIn("if (!(cur.v > 35)) continue;", te)
        self.assertIn("H${x2.toFixed(1)}", te)

    def test_batch_d_zoom_3d_viewer_and_polish(self):
        hub = ROOT / "ha-config/www/bambu-hub"
        # AMS aux neutral border
        ams = (hub / "cards/ams-graphic.js").read_text(encoding="utf-8")
        self.assertNotIn("rgba(168,85,247,0.40)", ams)
        self.assertIn("openCameraModal", ams)
        self.assertIn("openScreenModal", ams)

        # Print Log merged search header + tightened status col
        pl = (hub / "cards/print-log.js").read_text(encoding="utf-8")
        self.assertNotIn("<span>Print History Log</span>", pl)
        self.assertIn("width:1%;white-space:nowrap;", pl)

        # 8.11 Image zoom/lightbox + dynamic 3D viewer URL
        pm = (hub / "modal/print-modal.js").read_text(encoding="utf-8")
        self.assertIn("mountZoomableImage", pm)
        self.assertIn("iz-lightbox", pm)
        self.assertNotIn("bambu-3d-viewer.js?v=5", pm)

        # 8.12/8.13/9.2 3D viewer paint_color, printed colors, multi-plate & on-demand render
        v3 = (ROOT / "ha-config/www/bambu-3d-viewer.js").read_text(encoding="utf-8")
        self.assertIn("function decodePaintExtruder(", v3)
        self.assertIn("negative_part", v3)
        self.assertIn("v3-plate", v3)
        self.assertIn("v3-pcol", v3)
        self.assertIn("function requestRender(", v3)
        self.assertIn("new AbortController()", v3)
        self.assertIn("showHexes.length > 1", v3)

        # Vault printed_plate in /api/viewer-meta
        vs = (ROOT / "vault/server.py").read_text(encoding="utf-8")
        self.assertIn('"printed_plate": printed_plate', vs)

    def test_batch_e_hardening_vault_browser_and_deeplinks(self):
        bk = (ROOT / "backup-3dprints.sh").read_text(encoding="utf-8")
        self.assertIn("python:3.12-alpine", bk)
        self.assertNotIn("home-assistant:2026.12.0", bk)
        self.assertIn("PRAGMA integrity_check", bk)
        self.assertIn("print-pi-backup.lock", bk)
        self.assertIn('- /db/**', bk)
        self.assertIn('- /syncthing-config/key.pem', bk)

        vs = (ROOT / "vault/server.py").read_text(encoding="utf-8")
        self.assertIn("JSON body too large (max {max_bytes // 1024} KB)", vs)

        vb = (ROOT / "ha-config/www/bambu-hub/modal/vault-browser.js").read_text(encoding="utf-8")
        ms = (ROOT / "ha-config/www/bambu-hub/core/modal-shell.js").read_text(encoding="utf-8")
        self.assertNotIn("list.slice(0, 60)", vb)
        self.assertIn("mountModalShell(", vb)
        self.assertIn('ev.key === "Escape"', ms)

        nd = (ROOT / "ha-config/notify_discord.py").read_text(encoding="utf-8")
        self.assertIn("/3d-printing/history", nd)
        self.assertIn("?print={print_id}", nd)

        ut = (ROOT / "ha-config/www/bambu-hub/core/util.js").read_text(encoding="utf-8")
        self.assertIn("export function detectMaterial(", ut)
        for rel in (
            "ha-config/www/bambu-hub/cards/breakdown.js",
            "ha-config/www/bambu-hub/cards/print-log.js",
            "ha-config/www/bambu-hub/cards/telemetry-explorer.js",
        ):
            src = (ROOT / rel).read_text(encoding="utf-8")
            self.assertIn("detectMaterial", src, f"{rel} should use shared detectMaterial")

    def test_batch_f_undo_toast_and_restore_drill(self):
        ut = (ROOT / "ha-config/www/bambu-hub/core/util.js").read_text(encoding="utf-8")
        self.assertIn('typeof opts === "string"', ut)
        self.assertIn("PROJECT VAULT OFFLINE", ut)

        pm = (ROOT / "ha-config/www/bambu-hub/modal/print-modal.js").read_text(encoding="utf-8")
        self.assertIn("Restored link to ${item.name}", pm)
        self.assertIn("onUndo:", pm)

        rd = ROOT / "ops/restore-test.sh"
        self.assertTrue(rd.is_file())
        rd_txt = rd.read_text(encoding="utf-8")
        self.assertIn("PRAGMA integrity_check", rd_txt)
        self.assertIn("apps-db-*.tar.gz", rd_txt)

    def test_batch_g_migrations_compose_skeletons_and_quoting(self):
        import contextlib, importlib.util, tempfile, sqlite3, shlex

        # 7.1 SQLite migrations: fresh DB -> LATEST_VERSION, then idempotent re-run
        spec = importlib.util.spec_from_file_location("migrate_db_mod", ROOT / "ops/migrate_db.py")
        md = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(md)
        with tempfile.TemporaryDirectory() as td:
            dbp = Path(td) / "prints.db"
            b1, a1 = md.migrate(dbp, backup_dir=None)
            self.assertEqual(b1, 0)
            self.assertEqual(a1, md.LATEST_VERSION)
            b2, a2 = md.migrate(dbp, backup_dir=None)
            self.assertEqual((b2, a2), (md.LATEST_VERSION, md.LATEST_VERSION))
            with contextlib.closing(sqlite3.connect(str(dbp))) as con:
                col_types = {r[1]: r[2].upper() for r in con.execute("PRAGMA table_info(prints)").fetchall()}
                self.assertIn("makerworld_url", col_types)
                self.assertEqual(col_types["left_k_value"], "TEXT")
                self.assertEqual(col_types["right_k_value"], "TEXT")
                idxs = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='prints'").fetchall()}
                self.assertIn("idx_prints_started_at", idxs)
                self.assertIn("idx_prints_status", idxs)
                self.assertEqual(con.execute("PRAGMA journal_mode").fetchone()[0].lower(), "wal")

        # 10.2.3 log_print.py delegates to ha-config/prints_schema.py (no duplicate CREATE TABLE)
        lp_txt = (ROOT / "ha-config/log_print.py").read_text(encoding="utf-8")
        self.assertNotIn("CREATE TABLE IF NOT EXISTS prints", lp_txt)
        self.assertIn("prints_schema.py", lp_txt)

        # 9.9 docker-compose printed-3mf rw + mem_limit + healthcheck
        dc = (ROOT / "docker-compose.yml").read_text(encoding="utf-8")
        self.assertNotIn("./files/printed-3mf:/data/printed-3mf:ro", dc)
        self.assertIn("./files/printed-3mf:/data/printed-3mf", dc)
        self.assertIn("mem_limit:", dc)
        self.assertIn("healthcheck:", dc)

        # 9.12 shell_command double-quote escaping handles apostrophes cleanly under shlex.split
        cfg = (ROOT / "ha-config/configuration.yaml").read_text(encoding="utf-8")
        self.assertNotIn("'\"'\"'", cfg)
        sample_cmd = r"""python3 /config/queue_manager.py add "{\"name\": \"Mom's Gift\"}" """.strip()
        parts = shlex.split(sample_cmd)
        self.assertEqual(parts[3], '{"name": "Mom\'s Gift"}')

        # 6.13 & 9.7 skeletons & sensor-driven timeline refresh
        st = (ROOT / "ha-config/www/bambu-hub/core/styles.js").read_text(encoding="utf-8")
        self.assertIn(".bh-skel", st)
        pl = (ROOT / "ha-config/www/bambu-hub/cards/print-log.js").read_text(encoding="utf-8")
        self.assertIn("bh-skel", pl)
        self.assertIn("this._lastStatsUpd", pl)

if __name__ == "__main__":
    unittest.main()
