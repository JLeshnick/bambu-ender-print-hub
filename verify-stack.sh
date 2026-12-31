#!/usr/bin/env bash
set -euo pipefail
WITH_CAMERA=0
for arg in "$@"; do
  [ "$arg" = "--with-camera" ] && WITH_CAMERA=1
done

cd "$HOME/3dprint-stack"
echo "=== 1. Docker Containers ==="
docker compose ps

echo ""
echo "=== 2. Automated Stack & Logger Checks ==="
WITH_CAMERA="$WITH_CAMERA" python3 - << 'PYEOF'
import importlib.util, io, json, os, pathlib, re, sys, time, urllib.request, zipfile

stack = pathlib.Path.home() / "3dprint-stack"
spec = importlib.util.spec_from_file_location("logger", stack / "ha-config/log_print.py")
logger = importlib.util.module_from_spec(spec)
spec.loader.exec_module(logger)

ha_url = os.environ.get("HA_URL", "http://127.0.0.1:8123").rstrip("/")
vault_url = os.environ.get("VAULT_URL", "http://127.0.0.1:8124").rstrip("/")
spoolman_url = os.environ.get("SPOOLMAN_URL", "http://127.0.0.1:7912").rstrip("/")
spoolmansync_url = os.environ.get("SPOOLMANSYNC_URL", "http://127.0.0.1:3000").rstrip("/")
syncthing_url = os.environ.get("SYNCTHING_URL", "http://127.0.0.1:8384").rstrip("/")
if "HA_URL" in os.environ:
    logger.HA_URL = ha_url

printers = {p.strip().lower() for p in (logger.ENV.get("PRINTERS") or "bambu,ender").split(",") if p.strip()}
has_bambu, has_ender = "bambu" in printers, "ender" in printers
profiles = {p.strip() for p in (logger.ENV.get("COMPOSE_PROFILES") or "").split(",")}

failures = 0
warnings = 0
def check(name, cond, detail=""):
    global failures
    if not cond:
        failures += 1
    tag = "PASS" if cond else "FAIL"
    print(f"[{tag}] {name}" + (f" — {detail}" if detail else ""))

def warn_check(name, cond, detail=""):
    global warnings
    if not cond:
        warnings += 1
    tag = "PASS" if cond else "WARN"
    print(f"[{tag}] {name}" + (f" — {detail}" if detail else ""))

# 1. Service HTTP endpoints
for svc, url, needs_auth in [
    ("Home Assistant (:8123)", f"{ha_url}/api/", True),
    ("Syncthing (:8384)", f"{syncthing_url}/rest/noauth/health", False),
    ("Print Log Export (:8124/api/export/prints.csv, authed)", f"{vault_url}/api/export/prints.csv", True),
    ("Spoolman (:7912)", f"{spoolman_url}/api/v1/info", False),
    ("SpoolmanSync (:3000)", f"{spoolmansync_url}/api/settings", False),
    ("Project Vault (:8124)", f"{vault_url}/api/health", False),
]:
    if ("Syncthing" in svc and "sync" not in profiles) or ("SpoolmanSync" in svc and not has_bambu):
        continue
    try:
        headers = {"Authorization": f"Bearer {logger.HA_TOKEN}"} if needs_auth else {}
        with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=10) as r:
            check(f"HTTP health: {svc}", r.status == 200, f"HTTP {r.status}")
    except Exception as exc:
        check(f"HTTP health: {svc}", False, str(exc))

try:
    with urllib.request.urlopen(urllib.request.Request(f"{vault_url}/api/health"), timeout=5) as _hr:
        _hdata = json.loads(_hr.read().decode("utf-8"))
    if "prints_db_ok" in _hdata:
        check("Vault DB readiness (/api/health)", bool(_hdata.get("prints_db_ok")) and int(_hdata.get("user_version") or 0) >= 8,
              f"db_ok={_hdata.get('prints_db_ok')}, user_version={_hdata.get('user_version')}, prints={_hdata.get('print_count')}")
except Exception as exc:
    check("Vault DB readiness (/api/health)", False, str(exc))

try:
    urllib.request.urlopen(urllib.request.Request(f"{vault_url}/api/export/prints.csv"), timeout=5)
    check("Vault auth guard (:8124/api/export/prints.csv unauthed == 401)", False, "Expected 401, got 200")
except urllib.error.HTTPError as exc:
    check("Vault auth guard (:8124/api/export/prints.csv unauthed == 401)", exc.code == 401, f"HTTP {exc.code}")
except Exception as exc:
    check("Vault auth guard (:8124/api/export/prints.csv unauthed == 401)", False, str(exc))

# 2. Bambu Cloud / Hybrid mode & automations
# The API answers before integrations and automations finish loading, so wait for "RUNNING".
for attempt in range(60):
    try:
        ha_state = json.loads(logger.ha_get("/api/config")[0].decode()).get("state", "RUNNING")
    except (OSError, ValueError, AttributeError):
        break  # the checks below report a real failure
    if ha_state == "RUNNING":
        break
    if attempt == 0:
        print("[INFO] Home Assistant is still starting; waiting up to 2 minutes...", flush=True)
    time.sleep(2)
raw_states, _ = logger.ha_get("/api/states")
states = {s["entity_id"]: s for s in json.loads(raw_states.decode())}
lan_mode = states.get(f"binary_sensor.{logger.PRINTER_PREFIX}_developer_lan_mode", {}).get("state")
online = states.get(f"binary_sensor.{logger.PRINTER_PREFIX}_online", {}).get("state")
mqtt_mode = states.get(f"sensor.{logger.PRINTER_PREFIX}_mqtt_connection_mode", {}).get("state")
if not has_bambu:
    print("[INFO] No Bambu configured; skipping Bambu checks")
elif lan_mode == "off":
    check("Bambu Handy compatibility (developer_lan_mode == off)", True, f"lan_mode={lan_mode}, online={online}, mqtt={mqtt_mode}")
elif lan_mode == "on":
    check("Bambu Handy compatibility (developer_lan_mode == off)", False, f"lan_mode={lan_mode}, online={online}, mqtt={mqtt_mode}")
else:
    warn_check("Bambu Handy compatibility (developer_lan_mode == off)", False, f"lan_mode={lan_mode}, online={online}, mqtt={mqtt_mode}")

req = urllib.request.Request(f"{ha_url}/api/config/core/check_config", method="POST", headers={"Authorization": f"Bearer {logger.HA_TOKEN}"})
cfg_res = json.loads(urllib.request.urlopen(req, timeout=15).read())
check("HA configuration.yaml valid", cfg_res.get("result") == "valid", str(cfg_res))

auto_ids = re.findall(r"(?m)^-\s+id:\s*([A-Za-z0-9_\-]+)", (stack / "ha-config/automations.yaml").read_text())
ha_autos_by_id = {
    s.get("attributes", {}).get("id"): s
    for eid, s in states.items()
    if eid.startswith("automation.") and s.get("attributes", {}).get("id")
}
on_ids = [aid for aid in auto_ids if ha_autos_by_id.get(aid, {}).get("state") == "on"]
off_ids = [aid for aid in auto_ids if ha_autos_by_id.get(aid, {}).get("state") == "off"]
missing_or_unavail = [
    aid for aid in auto_ids
    if aid not in ha_autos_by_id or ha_autos_by_id[aid].get("state") in ("unavailable", "unknown", None, "")
]
check(f"All {len(auto_ids)} automations loaded", bool(auto_ids) and not missing_or_unavail,
      f"{len(on_ids)} on, {len(off_ids)} off, {len(missing_or_unavail)} missing/unavailable"
      + (f" (missing/unavailable: {missing_or_unavail})" if missing_or_unavail else ""))
if off_ids:
    print(f"[INFO] disabled by user: {', '.join(off_ids)}")

# Dashboard labels use one unit, so every temperature sensor must match it
site_js = (stack / "ha-config/www/bambu-hub/core/site-config.js")
unit = "°C" if site_js.is_file() and 'tempUnit: "°C"' in site_js.read_text(encoding="utf-8") else "°F"
temp_units = {
    k: v.get("attributes", {}).get("unit_of_measurement")
    for k, v in states.items()
    if k.startswith(f"sensor.{logger.PRINTER_PREFIX}_") and k.endswith("_temperature")
}
bad_temp_units = {k: u for k, u in temp_units.items() if u != unit}
if has_bambu:
    check(f"All Bambu temperature sensors use {unit}", bool(temp_units) and not bad_temp_units,
          f"checked={len(temp_units)}, mismatched={bad_temp_units}")

ender_temp_units = {
    k: v.get("attributes", {}).get("unit_of_measurement")
    for k, v in states.items()
    if k.startswith("sensor.ender_s1_plus_") and k.endswith("_temperature") and v.get("state") not in ("unavailable", "unknown", "")
}
if not has_ender:
    print("[INFO] No Ender configured; skipping Ender checks")
elif ender_temp_units:
    bad_ender_u = {k: u for k, u in ender_temp_units.items() if u != unit}
    check(f"Online Ender temperature sensors use {unit}", not bad_ender_u, f"checked={len(ender_temp_units)}, mismatched={bad_ender_u}")
else:
    print("[INFO] Ender S1+ offline or powered off — skipping Ender temp unit check (degraded-but-valid)")

# Render automations.yaml Jinja templates against HA /api/template
auto_yaml = (stack / "ha-config/automations.yaml").read_text()
tpl_ok = True
tpl_errs = []
auto_tpls = re.findall(r"(\{\{.*?\}\}|\{%.*?%\}.*)", auto_yaml)
for tpl in auto_tpls:
    test_expr = tpl
    if "trigger." in test_expr:
        test_expr = (
            "{% set trigger = {'id': 'finish_or_fail', 'entity_id': 'binary_sensor.test', "
            "'to_state': {'state': 'finish', 'attributes': {'friendly_name': 'X2D Test'}}} %}"
            + test_expr
        )
    try:
        logger.ha_post("/api/template", {"template": test_expr}).decode().strip()
    except Exception as exc:
        tpl_ok = False
        tpl_errs.append(f"{tpl[:40]} -> {exc}")
check("HA automation Jinja templates render cleanly", tpl_ok, f"{len(auto_tpls)} checked, errs={tpl_errs}")

# Render EVERY Jinja template in dashboard-3d-printing.json against HA /api/template
dash_obj = json.loads((stack / "ha-config/dashboard-3d-printing.json").read_text(encoding="utf-8"))
def _walk_dash(node, path=""):
    if isinstance(node, dict):
        label = node.get("title") or node.get("heading") or node.get("type", "")
        cur = f"{path}/{label}"
        if isinstance(node.get("content"), str) and ("{{" in node["content"] or "{%" in node["content"]):
            yield cur, node["content"]
        for k, v in node.items():
            if k != "content":
                yield from _walk_dash(v, cur)
    elif isinstance(node, list):
        for idx, item in enumerate(node):
            yield from _walk_dash(item, f"{path}[{idx}]")

dash_ok = True
dash_errs = []
dash_cnt = 0
for cpath, dtpl in _walk_dash(dash_obj):
    dash_cnt += 1
    try:
        logger.ha_post("/api/template", {"template": dtpl}).decode("utf-8")
    except Exception as exc:
        dash_ok = False
        dash_errs.append(f"{cpath}: {exc}")
check("Dashboard Jinja templates render cleanly", dash_ok, f"{dash_cnt} checked, errs={dash_errs}")

ha_log_path = stack / "ha-config/home-assistant.log"
ha_log = ha_log_path.read_text(errors="ignore") if ha_log_path.is_file() else ""
bt_cnt = sum(1 for l in ha_log.splitlines() if "bluetooth_auto_recovery" in l)
warn_check("Bluetooth auto-recovery log spam (advisory)", bt_cnt == 0, f"{bt_cnt} warnings in home-assistant.log")

# 3. Secrets & backup hygiene across all tracked files
import subprocess as _sp
tracked_files = _sp.check_output(["git", "ls-files"], cwd=stack, text=True).splitlines()
tracked_secret_leak = any(
    tok in (stack / rel).read_text(errors="ignore")
    for rel in tracked_files if rel != "verify-stack.sh" and (stack / rel).is_file()
    for tok in ("nc_pat_", "eyJhbGci", "discord.com/api/webhooks/")
)
check("Zero hardcoded tokens/webhooks in tracked files", not tracked_secret_leak, f"{len(tracked_files)} files scanned")

root_tarballs = [p.name for p in (stack / "backups").glob("*.tar.gz") if p.stat().st_uid == 0]
check("Backup tarballs owned by non-root user", len(root_tarballs) == 0, f"root-owned: {root_tarballs}")

# 4. Parser & weight scaling unit checks
k_dl = logger._clean_match_key("936657-Benchy Bambu Pla Basic.gcode.gcode")
k_pl = logger._clean_match_key("/data/Metadata/plate_1.gcode")
check("Cloud filename matching", k_dl == "benchybambuplabasic" and k_pl == "")

mock_find = lambda dom, suf, default="": {"state": {"print_progress": "25", "current_layer": "50", "total_layer_count": "200"}.get(suf, default), "attributes": {}}
w_c, n_c = logger.compute_weight_and_notes(mock_find, "Cancelled", 80.0)
check("Failed/Cancelled weight scaling", w_c == 20.0 and "Cancelled at 25%" in n_c, f"{w_c}g | {n_c}")

buf = io.BytesIO()
with zipfile.ZipFile(buf, "w") as zf:
    zf.writestr("Metadata/project_settings.config", json.dumps({"print_settings_id": ["0.20mm Standard @BBL X2D"], "filament_settings_id": ["PLA 1", "PETG Support"]}))
    zf.writestr("Metadata/slice_info.config", '<config><plate><metadata key="weight" value="42.5"/><filament id="1" type="PLA" color="#112233FF" used_g="35.0" used_m="11.5"/><filament id="2" type="PETG" color="#FFFFFFFF" used_g="7.5" used_for_object="false" used_for_support="true"/><nozzle id="0" extruder_id="1" nozzle_diameter="0.4" volume_type="Standard"/><nozzle id="1" extruder_id="0" nozzle_diameter="0.4" volume_type="High Flow"/></plate></config>')
ptxt, pwt = logger.parse_slicer_metadata(buf.getvalue())
check("X2D dual-nozzle & multi-filament .3mf parser", "#112233" in ptxt and "Support Only" in ptxt and "Left 0.4 mm + Right 0.4 mm High Flow" in ptxt and pwt == 42.5)

# 5. Optional live chamber light + camera frame test (with RTSPS cold-wake retry & guaranteed restore)
if has_bambu and os.environ.get("WITH_CAMERA") == "1":
    light_eid = f"light.{logger.PRINTER_PREFIX}_chamber_light"
    cam_eid = f"camera.{logger.PRINTER_PREFIX}_camera"
    orig = states.get(light_eid, {}).get("state")
    turned_on = False
    try:
        try:
            b_before, _ = logger.fetch_camera_frame(cam_eid, attempts=2, retry_delay=2.5)
        except Exception:
            b_before = b""
        if orig == "off":
            logger.ha_post("/api/services/light/turn_on", {"entity_id": light_eid})
            turned_on = True
            time.sleep(2.0)
            try:
                logger.fetch_camera_frame(cam_eid, attempts=1, retry_delay=1.0)
            except Exception:
                pass
            time.sleep(2.5)
        b_lit, _ = logger.fetch_camera_frame(cam_eid, attempts=3, retry_delay=2.5)
        check("Live chamber-light camera snapshot", len(b_lit) > 30000, f"before={len(b_before)}B, lit={len(b_lit)}B, restored={orig}")
    except Exception as exc:
        check("Live chamber-light camera snapshot", False, f"RTSPS camera error (is Bambu Handy streaming simultaneously?): {exc}")
    finally:
        if turned_on:
            try:
                logger.ha_post("/api/services/light/turn_off", {"entity_id": light_eid})
            except Exception:
                pass


sys.exit(1 if failures else 0)
PYEOF

echo ""
echo "=== 2b. Deploy Integrity (Dashboard & Frontend Dist Sync) ==="
python3 - << "PYEOF"
import hashlib, json, os, pathlib, re, subprocess, sys

strict = os.environ.get("STRICT_DEPLOY_CHECK") == "1"
root = pathlib.Path.cwd()
failures = 0

def report(name, ok, detail=""):
    global failures
    if ok:
        print(f"  [PASS] {name}" + (f" ({detail})" if detail else ""))
    elif strict:
        print(f"  [FAIL] {name}" + (f" ({detail})" if detail else ""))
        failures += 1
    else:
        print(f"  [WARN] {name}" + (f" ({detail})" if detail else ""))

# 1. Dashboard JSON drift check
dash_py = root / "ops" / "dashboard.py"
if dash_py.exists():
    r = subprocess.run([sys.executable, str(dash_py), "diff"], capture_output=True, text=True)
    report("Live dashboard matches dashboard-3d-printing.json", r.returncode == 0, "in sync" if r.returncode == 0 else "drift detected — run ./deploy.sh or ops/dashboard.py push")

# 2. Frontend dist hash matches live ?v=N
res_path = root / "ha-config" / ".storage" / "lovelace_resources"
src_dir = root / "ha-config" / "www" / "bambu-hub"
if res_path.exists() and src_dir.exists():
    js_ver = os.environ.get("EXPECTED_JS_VER", "").strip() or None
    if not js_ver:
        try:
            items = json.loads(res_path.read_text(encoding="utf-8")).get("data", {}).get("items", [])
            for it in items:
                m = re.search(r"bambu-hub-cards\.js\?v=(\d+)", it.get("url", ""))
                if m:
                    js_ver = m.group(1)
                    break
        except Exception:
            pass
    if js_ver:
        dist_dir = root / "ha-config" / "www" / "bambu-hub-dist" / f"v{js_ver}"
        def dir_digest(d: pathlib.Path) -> str:
            h = hashlib.sha256()
            for f in sorted(d.rglob("*")):
                if f.is_file():
                    h.update(f.relative_to(d).as_posix().encode("utf-8") + b" ")
                    h.update(f.read_bytes() + b" ")
            return h.hexdigest()
        ok = dist_dir.is_dir() and dir_digest(src_dir) == dir_digest(dist_dir)
        report(f"Frontend dist v{js_ver} matches ha-config/www/bambu-hub", ok, f"v{js_ver}" if ok else f"v{js_ver} out of sync")


# 3. Alert config check (webhook configured, HA_PUBLIC_URL absolute if set)
env_path = root / ".env"
env_map = {}
if env_path.exists():
    for ln in env_path.read_text(encoding="utf-8").splitlines():
        ln = ln.strip()
        if ln and not ln.startswith("#") and "=" in ln:
            k, v = ln.split("=", 1)
            env_map[k.strip()] = v.strip().strip('"').strip("'")
wh_file = root / "ha-config" / ".discord_webhook"
wh_ok = env_map.get("DISCORD_WEBHOOK_URL", "").startswith("http") or (
    wh_file.exists() and any(ln.strip().startswith("http") for ln in wh_file.read_text(encoding="utf-8").splitlines() if not ln.strip().startswith("#"))
)
print(f"  [INFO] Discord alerts: {'configured' if wh_ok else 'off (no webhook set)'}")
pub_url = env_map.get("HA_PUBLIC_URL", "")
pub_ok = (not pub_url) or pub_url.startswith(("http://", "https://"))
report("HA_PUBLIC_URL valid", pub_ok, pub_url or "not set")

sys.exit(1 if failures else 0)
PYEOF

echo ""
echo "=== 3. Container Dry-Run Check ==="
if ! grep -Eq '^PRINTERS=.*bambu' .env 2>/dev/null && grep -q '^PRINTERS=.' .env 2>/dev/null; then
  echo "No Bambu configured; skipped."
  exit 0
fi
docker exec homeassistant python3 -c "
import subprocess, sys
p = subprocess.run([sys.executable, '/config/log_print.py', '--dry-run'], capture_output=True, text=True, check=True)
if p.stderr:
    print(p.stderr.strip())
for line in p.stdout.splitlines()[:12]:
    print(line)
print('... (dry-run succeeded)')
"
