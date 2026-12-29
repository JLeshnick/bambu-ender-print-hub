#!/usr/bin/env bash
# deploy.sh — Safe, selective deployment and rollback for ~/3dprint-stack on print-pi.
#
# Usage:
#   ./deploy.sh [ref] [--force] [--dry-run] [--deployed-by <ssh|ha-ui>]
#   ./deploy.sh --print-version [--deployed-by <ssh|ha-ui>]
#
# Rules:
#   - Refuses to run if the working tree has uncommitted edits.
#   - Refuses to run while a print is active unless --force is passed.
#   - Restarts/reloads only the services affected by the git diff.
#   - Bumps Lovelace ?v=N automatically when frontend JS changes.
#   - Pushes dashboard-3d-printing.json live over HA WebSocket when it changes.
#   - Installs ops/crontab.txt automatically when present and changed.
#   - Runs ./verify-stack.sh, writes ha-config/.last_deploy.json and
#     ha-config/www/stack_version.json, and tags deploy-YYYY-MM-DD-HHMM on master.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

REF=""
FORCE=0
DRY_RUN=0
DEV_MODE=0
PRINT_VERSION=0
DEPLOYED_BY="ssh"

usage() {
  cat <<USAGE
Usage: $0 [ref] [--force] [--dry-run] [--dev] [--deployed-by <ssh|ha-ui>]
       $0 --print-version [--deployed-by <ssh|ha-ui>]

Examples:
  $0 master
  $0 fix/2.3-vault-auth
  $0 deploy-2026-12-15-1700
  $0 master --dry-run
  $0 --print-version
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --force) FORCE=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --dev) DEV_MODE=1; shift ;;
    --print-version) PRINT_VERSION=1; shift ;;
    --deployed-by)
      DEPLOYED_BY="${2:-ssh}"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    -*)
      echo "ERROR: Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
    *)
      if [[ -z "$REF" ]]; then
        REF="$1"
      else
        echo "ERROR: Unexpected argument: $1" >&2
        usage >&2
        exit 2
      fi
      shift
      ;;
  esac
done

REF="${REF:-master}"

DEPLOY_STEP="preflight"
if [[ ! "$REF" =~ ^[A-Za-z0-9._/-]+$ ]]; then
  DEPLOY_RESULT="REFUSED"
  DEPLOY_ERROR="Invalid ref name: $REF"
  echo "ERROR: Invalid ref name: $REF" >&2
  exit 2
fi

# Load .env safely (no eval)
HA_TOKEN=""
PRINTER_PREFIX="x2d_00m00a000000000"
PRINTERS="bambu,ender"
ENDER_MOONRAKER_URL=""
if [[ -f "$SCRIPT_DIR/.env" ]]; then
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ -z "$line" || "$line" =~ ^[[:space:]]*# ]] && continue
    key="${line%%=*}"
    val="${line#*=}"
    key="${key//[[:space:]]/}"
    val="${val#\"}" ; val="${val%\"}"
    val="${val#\'}" ; val="${val%\'}"
    case "$key" in
      HA_TOKEN) HA_TOKEN="$val" ;;
      PRINTER_PREFIX) PRINTER_PREFIX="$val" ;;
      PRINTERS) PRINTERS="${val:-$PRINTERS}" ;;
      ENDER_MOONRAKER_URL) ENDER_MOONRAKER_URL="$val" ;;
    esac
  done < "$SCRIPT_DIR/.env"
fi

HA_URL="${HA_URL:-http://127.0.0.1:8123}"
has_printer() { [[ ",${PRINTERS// /}," == *",$1,"* ]]; }
LAST_DEPLOY_JSON="$SCRIPT_DIR/ha-config/.last_deploy.json"
LAST_ATTEMPT_JSON="$SCRIPT_DIR/ha-config/.last_deploy_attempt.json"
APPLIED_STATE_JSON="$SCRIPT_DIR/ha-config/.applied_state.json"
STACK_VERSION_JSON="$SCRIPT_DIR/ha-config/www/stack_version.json"

DEPLOY_STEP="init"
DEPLOY_RESULT=""
DEPLOY_ERROR=""
LAST_ATTEMPT_RECORDED=0
SKIP_OUTCOME_RECORD=0
DEV_STAGE=""
DEV_DIR=""
PREV_REF=""
PREV_COMMIT=""
DEPLOY_TAG=""
LIVE_JS_VER=""
ACTIONS=()

send_deploy_discord() {
  local result="$1"
  local step="$2"
  local err="$3"
  local level="error"
  [[ "$result" == "REFUSED" ]] && level="warning"
  local notify="$SCRIPT_DIR/ha-config/notify_discord.py"
  if [[ -f "$notify" ]]; then
    local msg="Ref: ${REF} | Step: ${step}"
    if [[ -n "$err" ]]; then
      msg="${msg} | Error: ${err}"
    fi
    python3 "$notify" --alert "Deploy ${result}: ${REF}" "$msg" "$level" >/dev/null 2>&1 || true
  fi
}

write_deploy_attempt() {
  local result="$1"
  local step="$2"
  local err="$3"
  local tag="${4:-}"
  local actions_csv
  actions_csv="$(IFS=,; echo "${ACTIONS[*]:-}")"
  local json_out
  json_out="$(emit_version_json "$DEPLOYED_BY" "${PREV_REF:-}" "${PREV_COMMIT:0:7}" "$tag" "$result" "$actions_csv" "${LIVE_JS_VER:-}" "$REF" "$step" "$err" 2>/dev/null || true)"
  if [[ -z "$json_out" ]]; then
    return 0
  fi
  local tmp_a="${LAST_ATTEMPT_JSON}.tmp.$$"
  local tmp_v="${STACK_VERSION_JSON}.tmp.$$"
  mkdir -p "$(dirname "$LAST_ATTEMPT_JSON")" "$(dirname "$STACK_VERSION_JSON")"
  echo "$json_out" > "$tmp_a" && mv -f "$tmp_a" "$LAST_ATTEMPT_JSON"
  echo "$json_out" > "$tmp_v" && mv -f "$tmp_v" "$STACK_VERSION_JSON"
  if [[ "$result" == "PASS" ]]; then
    local tmp_l="${LAST_DEPLOY_JSON}.tmp.$$"
    echo "$json_out" > "$tmp_l" && mv -f "$tmp_l" "$LAST_DEPLOY_JSON"
  fi
  LAST_ATTEMPT_RECORDED=1
}

on_err() {
  local rc=$?
  local line="${1:-0}"
  local cmd="${2:-unknown}"
  if [[ -z "$DEPLOY_ERROR" ]]; then
    DEPLOY_ERROR="step=${DEPLOY_STEP} line=${line} exit=${rc}: ${cmd}"
  fi
}

on_exit() {
  local rc=$?
  if [[ -n "$DEV_STAGE" && -d "$DEV_STAGE" ]]; then
    rm -rf "$DEV_STAGE"
  fi
  if [[ -n "$DEV_DIR" && -f "$DEV_DIR/_dev_dashboard.json" ]]; then
    rm -f "$DEV_DIR/_dev_dashboard.json"
  fi
  if [[ "$PRINT_VERSION" -eq 1 || "$DRY_RUN" -eq 1 || "$DEV_MODE" -eq 1 || "$SKIP_OUTCOME_RECORD" -eq 1 ]]; then
    return 0
  fi
  if [[ "$LAST_ATTEMPT_RECORDED" -eq 0 ]]; then
    if [[ -z "$DEPLOY_RESULT" ]]; then
      if [[ "$rc" -eq 0 ]]; then
        DEPLOY_RESULT="PASS"
      else
        DEPLOY_RESULT="ABORTED"
      fi
    fi
    if [[ "$DEPLOY_RESULT" != "PASS" && -z "$DEPLOY_ERROR" ]]; then
      DEPLOY_ERROR="step=${DEPLOY_STEP} exited with code ${rc}"
    fi
    write_deploy_attempt "$DEPLOY_RESULT" "$DEPLOY_STEP" "$DEPLOY_ERROR" "${DEPLOY_TAG:-}"
  fi
  if [[ "$DEPLOY_RESULT" != "PASS" ]]; then
    send_deploy_discord "$DEPLOY_RESULT" "$DEPLOY_STEP" "$DEPLOY_ERROR"
  fi
}

trap 'on_err "$LINENO" "$BASH_COMMAND"' ERR
trap 'on_exit' EXIT

emit_version_json() {
  local deployed_by="$1"
  local prev_ref="$2"
  local prev_commit="$3"
  local deploy_tag="$4"
  local verify_status="$5"
  local actions_csv="$6"
  local js_ver_override="${7:-}"
  local requested_ref="${8:-}"
  local deploy_step="${9:-}"
  local deploy_error="${10:-}"
  python3 - "$SCRIPT_DIR" "$deployed_by" "$prev_ref" "$prev_commit" "$deploy_tag" "$verify_status" "$actions_csv" "$js_ver_override" "$requested_ref" "$deploy_step" "$deploy_error" << 'PYEOF'
import datetime, json, re, subprocess, sys
from pathlib import Path

root = Path(sys.argv[1])
deployed_by, prev_ref, prev_commit, deploy_tag, verify_status, actions_csv, js_ver_override, requested_ref, deploy_step, deploy_error = sys.argv[2:12]

def git(*args):
    return subprocess.check_output(["git", *args], cwd=root, text=True).strip()

version = (root / "VERSION").read_text().strip() if (root / "VERSION").exists() else "2.0.0"
commit = git("rev-parse", "--short", "HEAD")
full_commit = git("rev-parse", "HEAD")
subject = git("log", "-1", "--pretty=%s")
branch = git("symbolic-ref", "--short", "HEAD") if subprocess.run(
    ["git", "symbolic-ref", "-q", "HEAD"], cwd=root, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
).returncode == 0 else "detached"
dirty = bool(git("status", "--porcelain"))

js_version = int(js_ver_override) if js_ver_override.isdigit() else None
res_path = root / "ha-config/.storage/lovelace_resources"
if js_version is None and res_path.exists():
    try:
        items = json.loads(res_path.read_text()).get("data", {}).get("items", [])
        for it in items:
            url = it.get("url", "")
            if "bambu-hub-cards.js" in url:
                m = re.search(r"[?&]v=(\d+)", url)
                if m:
                    js_version = int(m.group(1))
    except Exception:
        pass

payload = {
    "version": version,
    "branch": branch,
    "commit": commit,
    "full_commit": full_commit,
    "subject": subject,
    "deployed_at": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
    "deployed_by": deployed_by,
    "dirty": dirty,
    "previous_ref": prev_ref or None,
    "previous_commit": prev_commit or None,
    "deploy_tag": deploy_tag or None,
    "js_version": js_version,
    "verify_status": verify_status or None,
    "result": verify_status or None,
    "ref": requested_ref or branch,
    "step": deploy_step or None,
    "error": deploy_error or None,
    "actions": [a for a in actions_csv.split(",") if a],
}
print(json.dumps(payload, indent=2))
PYEOF
}

if [[ "$PRINT_VERSION" -eq 1 ]]; then
  emit_version_json "$DEPLOYED_BY" "" "" "" "dry-run" ""
  exit 0
fi

# 1. Clean working tree guard (not required for isolated --dev deployments)
DEPLOY_STEP="preflight"
if [[ "$DEV_MODE" -ne 1 && -n "$(git status --porcelain)" ]]; then
  DEPLOY_RESULT="REFUSED"
  DEPLOY_ERROR="Working tree has uncommitted changes"
  echo "ERROR: Working tree has uncommitted changes. Commit, stash, or revert them before deploying." >&2
  git status --short >&2
  exit 2
fi

# 2. Active print safety guard
check_print_status() {
  if ! has_printer bambu; then
    echo "idle"
    return
  fi
  if [[ -z "$HA_TOKEN" ]]; then
    echo "unknown"
    return
  fi
  python3 - "$HA_URL" "$HA_TOKEN" "$PRINTER_PREFIX" << 'PYEOF'
import json, sys, urllib.request
url, tok, prefix = sys.argv[1:4]
try:
    req = urllib.request.Request(
        f"{url}/api/states/sensor.{prefix}_print_status",
        headers={"Authorization": f"Bearer {tok}"},
    )
    with urllib.request.urlopen(req, timeout=5) as r:
        print(json.loads(r.read()).get("state", "unknown").lower())
except Exception:
    print("unknown")
PYEOF
}

check_ender_print_status() {
  if ! has_printer ender; then
    echo "standby"
    return
  fi
  python3 - "$HA_URL" "$HA_TOKEN" "$ENDER_MOONRAKER_URL" << 'PYEOF'
import json, sys, urllib.request
ha_url, tok, moonraker = sys.argv[1:4]
moonraker = (moonraker or "").strip().rstrip("/")
active = {"printing", "paused"}

def ha_state():
    if not tok:
        return ""
    try:
        req = urllib.request.Request(
            f"{ha_url}/api/states/sensor.ender_s1_plus_current_print_state",
            headers={"Authorization": f"Bearer {tok}"},
        )
        with urllib.request.urlopen(req, timeout=5) as r:
            return str(json.loads(r.read()).get("state", "")).strip().lower()
    except Exception:
        return ""

ha = ha_state()
if ha in active:
    print(ha)
    raise SystemExit(0)

if moonraker:
    try:
        with urllib.request.urlopen(f"{moonraker}/printer/objects/query?print_stats", timeout=5) as r:
            ps = (json.loads(r.read()).get("result") or {}).get("status", {}).get("print_stats") or {}
        st = str(ps.get("state") or "").strip().lower()
        print(st or "unknown")
        raise SystemExit(0)
    except SystemExit:
        raise
    except Exception:
        print("unknown")
        raise SystemExit(0)

print(ha or "standby")
PYEOF
}

# Acquire exclusive deploy lock so concurrent SSH / HA UI deploys never race
if [[ "$DRY_RUN" -ne 1 && "$PRINT_VERSION" -ne 1 ]] && command -v flock >/dev/null 2>&1; then
  exec 9>/tmp/print-pi-deploy.lock
  if ! flock -n 9; then
    SKIP_OUTCOME_RECORD=1
    echo "ERROR: Another deploy is already in progress (/tmp/print-pi-deploy.lock)." >&2
    exit 3
  fi
fi

is_safe_idle_status() {
  case "${1:-}" in
    idle|finish|failed|offline) return 0 ;;
    *) return 1 ;;
  esac
}

is_safe_ender_status() {
  case "${1:-}" in
    printing|paused) return 1 ;;
    *) return 0 ;;
  esac
}

get_applied_commit() {
  local svc="$1"
  python3 - "$APPLIED_STATE_JSON" "$svc" << 'PYEOF'
import json, pathlib, sys
p = pathlib.Path(sys.argv[1])
svc = sys.argv[2]
if not p.exists():
    print("")
    raise SystemExit(0)
try:
    d = json.loads(p.read_text(encoding="utf-8"))
    print(d.get(svc) or "")
except Exception:
    print("")
PYEOF
}

set_applied_commit() {
  local svc="$1"
  local sha="$2"
  [[ -n "$sha" ]] || return 0
  python3 - "$APPLIED_STATE_JSON" "$svc" "$sha" << 'PYEOF'
import json, pathlib, sys
p = pathlib.Path(sys.argv[1])
svc, sha = sys.argv[2], sys.argv[3]
p.parent.mkdir(parents=True, exist_ok=True)
try:
    d = json.loads(p.read_text(encoding="utf-8")) if p.exists() else {}
except Exception:
    d = {}
d[svc] = sha
tmp = p.with_suffix(".tmp")
tmp.write_text(json.dumps(d, indent=2) + "\n", encoding="utf-8")
tmp.replace(p)
PYEOF
}

set_all_applied_commits() {
  local sha="$1"
  [[ -n "$sha" ]] || return 0
  python3 - "$APPLIED_STATE_JSON" "$sha" << 'PYEOF'
import json, pathlib, sys
p = pathlib.Path(sys.argv[1])
sha = sys.argv[2]
p.parent.mkdir(parents=True, exist_ok=True)
keys = ("compose", "vault", "ha", "ha_automations", "ha_scripts", "ha_themes", "crontab", "last_pass")
d = {k: sha for k in keys}
tmp = p.with_suffix(".tmp")
tmp.write_text(json.dumps(d, indent=2) + "\n", encoding="utf-8")
tmp.replace(p)
PYEOF
}

service_changed() {
  local svc="$1"
  local pattern="$2"
  if has_changed "$pattern"; then
    return 0
  fi
  local app_sha
  app_sha="$(get_applied_commit "$svc")"
  if [[ -n "$app_sha" && "$app_sha" != "$TARGET_COMMIT" ]]; then
    if ! git rev-parse --verify --quiet "${app_sha}^{commit}" >/dev/null; then
      return 0
    fi
    if git diff --name-only "$app_sha" "$TARGET_COMMIT" | grep -Eq "$pattern"; then
      return 0
    fi
  fi
  return 1
}

assert_printer_safe_for_deploy() {
  local phase="${1:-preflight}"
  PRINT_STATUS="$(check_print_status)"
  ENDER_STATUS="$(check_ender_print_status)"
  if is_safe_idle_status "$PRINT_STATUS" && is_safe_ender_status "$ENDER_STATUS"; then
    return 0
  fi
  if ! is_safe_ender_status "$ENDER_STATUS"; then
    PRINT_STATUS="ender:${ENDER_STATUS}"
  fi
  if [[ "$DEV_MODE" -eq 1 ]]; then
    echo "INFO: Printer state is '$PRINT_STATUS' ($phase); --dev updates only the isolated dev dashboard without restarting HA."
    return 0
  fi
  if [[ "$DRY_RUN" -eq 1 ]]; then
    echo "INFO: Printer state is '$PRINT_STATUS' ($phase); --dry-run inspects diff without restarting services."
    return 0
  fi
  if [[ "$FORCE" -eq 1 ]]; then
    echo "WARNING: Printer state is '$PRINT_STATUS' ($phase), continuing due to --force." >&2
    return 0
  fi
  if [[ "$phase" == "preflight" ]]; then
    DEPLOY_RESULT="REFUSED"
  else
    DEPLOY_RESULT="ABORTED"
    ACTIONS+=("${phase}-aborted-not-idle")
  fi
  DEPLOY_STEP="$phase"
  DEPLOY_ERROR="Printer not confirmed idle (print_status=$PRINT_STATUS) during $phase"
  echo "ERROR: Refusing to deploy during $phase because printer is not confirmed idle (print_status=$PRINT_STATUS)." >&2
  echo "Wait for an explicit idle/finish/failed/offline state in Home Assistant, use --dev for safe UI preview, or pass --force." >&2
  exit 2
}

assert_printer_safe_for_deploy "preflight"

# Baseline diff against the last actually-deployed production commit (not local HEAD),
# so merging a feature branch already checked out on the Pi still diffs cleanly.
HEAD_COMMIT="$(git rev-parse HEAD)"
PREV_REF="$(git symbolic-ref --short HEAD 2>/dev/null || git rev-parse --short HEAD)"
PREV_COMMIT="$HEAD_COMMIT"
if [[ "$DEV_MODE" -ne 1 && -f "$LAST_DEPLOY_JSON" ]]; then
  LAST_DEPLOY_SHA="$(python3 - "$LAST_DEPLOY_JSON" << 'PYEOF'
import json, sys
try:
    d = json.loads(open(sys.argv[1], encoding="utf-8").read())
    print(d.get("full_commit") or d.get("commit") or "")
except Exception:
    print("")
PYEOF
)"
  if [[ -n "$LAST_DEPLOY_SHA" ]] && git rev-parse --verify --quiet "${LAST_DEPLOY_SHA}^{commit}" >/dev/null; then
    PREV_COMMIT="$(git rev-parse "${LAST_DEPLOY_SHA}^{commit}")"
  fi
fi
echo "==> Deploying ref: $REF (HEAD: $PREV_REF @ ${HEAD_COMMIT:0:7}, baseline: ${PREV_COMMIT:0:7}, print_status: $PRINT_STATUS)"

# 3. Fetch and resolve ref
DEPLOY_STEP="fetch"
FETCH_OK=0
for fetch_try in 1 2 3; do
  if git fetch --tags --prune origin; then
    FETCH_OK=1
    break
  fi
  echo "WARNING: git fetch failed (attempt ${fetch_try}/3), retrying..." >&2
  sleep 2
done
if [[ "$FETCH_OK" -ne 1 ]]; then
  DEPLOY_RESULT="ABORTED"
  DEPLOY_ERROR="git fetch --tags --prune origin failed after 3 attempts"
  echo "ERROR: $DEPLOY_ERROR" >&2
  exit 1
fi

TARGET_COMMIT=""
IS_ORIGIN_BRANCH=0
if git rev-parse --verify --quiet "refs/remotes/origin/$REF" >/dev/null; then
  TARGET_COMMIT="$(git rev-parse "refs/remotes/origin/$REF")"
  IS_ORIGIN_BRANCH=1
elif git rev-parse --verify --quiet "refs/tags/$REF" >/dev/null; then
  TARGET_COMMIT="$(git rev-parse "refs/tags/$REF^{commit}")"
elif git rev-parse --verify --quiet "$REF^{commit}" >/dev/null; then
  TARGET_COMMIT="$(git rev-parse "$REF^{commit}")"
else
  DEPLOY_RESULT="REFUSED"
  DEPLOY_ERROR="Ref not found locally or on origin: $REF"
  echo "ERROR: Ref not found locally or on origin: $REF" >&2
  exit 1
fi

CHANGED_FILES="$(git diff --name-only "$PREV_COMMIT" "$TARGET_COMMIT" || true)"
echo "==> Target commit: ${TARGET_COMMIT:0:7}"
if [[ -n "$CHANGED_FILES" ]]; then
  echo "==> Changed files:"
  echo "$CHANGED_FILES" | sed 's/^/    /'
else
  echo "==> No file differences between ${PREV_COMMIT:0:7} and ${TARGET_COMMIT:0:7}."
fi

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "==> Dry run complete. No changes were applied."
  exit 0
fi

if [[ "$DEV_MODE" -eq 1 ]]; then
  echo "==> Deploying isolated Dev Dashboard from $REF (${TARGET_COMMIT:0:7})..."
  DEV_TS="$(date +%s)"
  DEV_STAGE="$(mktemp -d)"
  git archive "$TARGET_COMMIT" ha-config/www/bambu-hub ha-config/www/bambu-3d-viewer.js ha-config/dashboard-3d-printing.json | tar -x -C "$DEV_STAGE"
  DEV_ROOT="$SCRIPT_DIR/ha-config/www/bambu-hub-dev"
  DEV_DIR="$DEV_ROOT/v$DEV_TS"
  mkdir -p "$DEV_DIR"
  cp -a "$DEV_STAGE/ha-config/www/bambu-hub/." "$DEV_DIR/"
  cp "$DEV_STAGE/ha-config/www/bambu-3d-viewer.js" "$DEV_DIR/bambu-3d-viewer.js"
  cp "$DEV_STAGE/ha-config/dashboard-3d-printing.json" "$DEV_DIR/_dev_dashboard.json"
  touch "$DEV_DIR"
  ls -1 "$DEV_ROOT" 2>/dev/null \
    | sed -n 's/^v\([0-9][0-9]*\)$/\1/p' \
    | sort -rn \
    | tail -n +3 \
    | while read -r old_v; do rm -rf "$DEV_ROOT/v$old_v"; done
  DEV_RES_URL="/local/bambu-hub-dev/v$DEV_TS/index.js?suffix=-dev"
  docker exec -i homeassistant python3 - "$HA_TOKEN" "$DEV_RES_URL" "/config/www/bambu-hub-dev/v$DEV_TS/_dev_dashboard.json" << 'PYEOF'
import asyncio, json, sys, aiohttp
from pathlib import Path

token, res_url, dash_path = sys.argv[1:4]
cfg = json.loads(Path(dash_path).read_text(encoding="utf-8"))

def suffix_cards(obj):
    if isinstance(obj, list):
        return [suffix_cards(x) for x in obj]
    if isinstance(obj, dict):
        out = {k: suffix_cards(v) for k, v in obj.items()}
        t = out.get("type")
        if isinstance(t, str) and t.startswith("custom:bambu-") and not t.endswith("-dev"):
            out["type"] = f"{t}-dev"
        return out
    return obj

dev_cfg = suffix_cards(cfg)
dev_cfg["title"] = "Bambu Hub (Dev)"

async def main():
    async with aiohttp.ClientSession() as s:
        async with s.ws_connect("http://127.0.0.1:8123/api/websocket") as ws:
            await ws.receive_json()
            await ws.send_json({"type": "auth", "access_token": token})
            auth = await ws.receive_json()
            if auth.get("type") != "auth_ok":
                raise RuntimeError(f"HA WS auth failed: {auth}")

            await ws.send_json({"id": 1, "type": "lovelace/resources"})
            res = await ws.receive_json()
            items = res.get("result", [])
            dev_res = next((i for i in items if "bambu-hub-dev/" in i.get("url", "") or "suffix=-dev" in i.get("url", "")), None)
            if dev_res:
                await ws.send_json({
                    "id": 2,
                    "type": "lovelace/resources/update",
                    "resource_id": dev_res["id"],
                    "url": res_url,
                    "res_type": "module",
                })
            else:
                await ws.send_json({
                    "id": 2,
                    "type": "lovelace/resources/create",
                    "url": res_url,
                    "res_type": "module",
                })
            upd = await ws.receive_json()
            if not upd.get("success"):
                raise RuntimeError(f"Dev resource update failed: {upd}")

            await ws.send_json({"id": 3, "type": "lovelace/dashboards/list"})
            dl = await ws.receive_json()
            existing = next((d for d in dl.get("result", []) if d.get("url_path") == "3d-printing-dev"), None)
            if not existing:
                await ws.send_json({
                    "id": 4,
                    "type": "lovelace/dashboards/create",
                    "url_path": "3d-printing-dev",
                    "title": "Bambu Hub (Dev)",
                    "icon": "mdi:flask-outline",
                    "show_in_sidebar": False,
                    "require_admin": False,
                })
                cr = await ws.receive_json()
                if not cr.get("success"):
                    raise RuntimeError(f"Dev dashboard create failed: {cr}")

            await ws.send_json({
                "id": 5,
                "type": "lovelace/config/save",
                "url_path": "3d-printing-dev",
                "config": dev_cfg,
            })
            sv = await ws.receive_json()
            if not sv.get("success"):
                raise RuntimeError(f"Dev dashboard save failed: {sv}")
            print(f"Dev dashboard updated: /3d-printing-dev -> {res_url}")

asyncio.run(main())
PYEOF
  rm -f "$DEV_DIR/_dev_dashboard.json"
  echo "==> Dev deploy finished: ref=$REF commit=${TARGET_COMMIT:0:7} url=/3d-printing-dev"
  exit 0
fi

# Checkout target
DEPLOY_STEP="checkout"
if [[ "$IS_ORIGIN_BRANCH" -eq 1 ]]; then
  if git rev-parse --verify --quiet "refs/heads/$REF" >/dev/null; then
    AHEAD_CNT="$(git rev-list --count "refs/remotes/origin/$REF..refs/heads/$REF" 2>/dev/null || echo 0)"
    if [[ "$AHEAD_CNT" -gt 0 ]]; then
      RESCUE_BRANCH="rescue/${REF//\//-}-$(date +%Y%m%d-%H%M%S)"
      git branch "$RESCUE_BRANCH" "refs/heads/$REF"
      ACTIONS+=("rescue-branch:${RESCUE_BRANCH}")
      echo "WARNING: Saved ${AHEAD_CNT} unpushed local commit(s) on '$REF' to branch '$RESCUE_BRANCH' before updating." >&2
    fi
  fi
  git checkout -B "$REF" "refs/remotes/origin/$REF"
else
  git checkout --detach "$TARGET_COMMIT"
fi

# 4. Selective restarts & live reloads

has_changed() {
  local pattern="$1"
  echo "$CHANGED_FILES" | grep -Eq "$pattern"
}

ha_service() {
  local domain="$1"
  local service="$2"
  curl -fsS -X POST \
    -H "Authorization: Bearer $HA_TOKEN" \
    -H "Content-Type: application/json" \
    "$HA_URL/api/services/$domain/$service" >/dev/null
}

bump_lovelace_version() {
  docker exec -i homeassistant python3 - "$HA_TOKEN" << 'PYEOF'
import asyncio, json, re, sys, aiohttp

token = sys.argv[1]

async def main():
    async with aiohttp.ClientSession() as s:
        async with s.ws_connect("http://127.0.0.1:8123/api/websocket") as ws:
            await ws.receive_json()
            await ws.send_json({"type": "auth", "access_token": token})
            auth = await ws.receive_json()
            if auth.get("type") != "auth_ok":
                raise RuntimeError(f"HA WS auth failed: {auth}")
            await ws.send_json({"id": 1, "type": "lovelace/resources"})
            res = await ws.receive_json()
            items = res.get("result", [])
            target = next((i for i in items if "bambu-hub-cards.js" in i.get("url", "")), None)
            if not target:
                raise RuntimeError("bambu-hub-cards.js resource not found in lovelace/resources")
            old_url = target["url"]
            m = re.search(r"([?&]v=)(\d+)", old_url)
            if m:
                new_v = int(m.group(2)) + 1
                new_url = old_url[:m.start(2)] + str(new_v) + old_url[m.end(2):]
            else:
                sep = "&" if "?" in old_url else "?"
                new_url = f"{old_url}{sep}v=1"
            await ws.send_json({
                "id": 2,
                "type": "lovelace/resources/update",
                "resource_id": target["id"],
                "url": new_url,
                "res_type": target.get("type", "module"),
            })
            upd = await ws.receive_json()
            if not upd.get("success"):
                raise RuntimeError(f"Resource update failed: {upd}")
            print(f"Bumped Lovelace resource: {old_url} -> {new_url}")

asyncio.run(main())
PYEOF
}

push_dashboard_json() {
  docker exec -i homeassistant python3 - "$HA_TOKEN" << 'PYEOF'
import asyncio, json, sys, aiohttp
from pathlib import Path

token = sys.argv[1]
cfg = json.loads(Path("/config/dashboard-3d-printing.json").read_text())

async def main():
    async with aiohttp.ClientSession() as s:
        async with s.ws_connect("http://127.0.0.1:8123/api/websocket") as ws:
            await ws.receive_json()
            await ws.send_json({"type": "auth", "access_token": token})
            auth = await ws.receive_json()
            if auth.get("type") != "auth_ok":
                raise RuntimeError(f"HA WS auth failed: {auth}")
            await ws.send_json({
                "id": 1,
                "type": "lovelace/config/save",
                "url_path": "3d-printing",
                "config": cfg,
            })
            res = await ws.receive_json()
            if not res.get("success"):
                raise RuntimeError(f"Dashboard save failed: {res}")
            print("Pushed dashboard-3d-printing.json live via HA WebSocket")

asyncio.run(main())
PYEOF
}

wait_for_ha() {
  local probe="$HA_URL/api/"
  if has_printer bambu; then
    probe="$HA_URL/api/states/sensor.${PRINTER_PREFIX}_print_status"
  fi
  echo "==> Waiting for Home Assistant API & printer entities..."
  for _ in $(seq 1 60); do
    if curl -fsS -H "Authorization: Bearer $HA_TOKEN" "$probe" >/dev/null 2>&1; then
      echo "==> Home Assistant is back online and integrations loaded."
      return 0
    fi
    sleep 2
  done
  echo "ERROR: Timed out waiting for Home Assistant API." >&2
  return 1
}

# Run SQLite schema migrations & pre-migrate snapshots BEFORE restarting any DB writers
if [[ -f "$SCRIPT_DIR/ops/migrate_db.py" ]]; then
  DEPLOY_STEP="migrate-db"
  echo "==> Checking SQLite schema migrations (pre-restart)..."
  python3 "$SCRIPT_DIR/ops/migrate_db.py"
fi

if service_changed compose '^docker-compose\.yml$'; then
  assert_printer_safe_for_deploy "docker-compose-up"
  DEPLOY_STEP="compose-up"
  set_applied_commit compose "$TARGET_COMMIT"
  echo "==> Updating Docker Compose stack..."
  docker compose up -d
  ACTIONS+=("docker-compose-up")
  wait_for_ha
fi

if service_changed vault '^vault/'; then
  DEPLOY_STEP="restart-vault"
  set_applied_commit vault "$TARGET_COMMIT"
  echo "==> Restarting project-vault..."
  docker compose restart project-vault
  for _ in $(seq 1 20); do
    if curl -fsS "http://127.0.0.1:8124/api/health" >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
  ACTIONS+=("restart-vault")
fi

if service_changed ha '^ha-config/configuration\.yaml$'; then
  assert_printer_safe_for_deploy "ha-restart"
  DEPLOY_STEP="ha-restart"
  set_applied_commit ha "$TARGET_COMMIT"
  echo "==> Restarting Home Assistant (configuration.yaml changed)..."
  ha_service homeassistant restart
  sleep 4
  wait_for_ha
  ACTIONS+=("ha-restart")
else
  if service_changed ha_automations '^ha-config/automations\.yaml$'; then
    DEPLOY_STEP="ha-reload"
    set_applied_commit ha_automations "$TARGET_COMMIT"
    echo "==> Reloading HA automations..."
    ha_service automation reload
    ACTIONS+=("reload-automations")
  fi
  if service_changed ha_scripts '^ha-config/scripts\.yaml$'; then
    DEPLOY_STEP="ha-reload"
    set_applied_commit ha_scripts "$TARGET_COMMIT"
    echo "==> Reloading HA scripts..."
    ha_service script reload
    ACTIONS+=("reload-scripts")
  fi
  if service_changed ha_themes '^ha-config/themes/'; then
    DEPLOY_STEP="ha-reload"
    set_applied_commit ha_themes "$TARGET_COMMIT"
    echo "==> Reloading HA themes..."
    ha_service frontend reload_themes
    ACTIONS+=("reload-themes")
  fi
fi

get_live_js_version() {
  docker exec -i homeassistant python3 - "$HA_TOKEN" << 'PYEOF' 2>/dev/null || true
import asyncio, re, sys, aiohttp

token = sys.argv[1]

async def main():
    async with aiohttp.ClientSession() as s:
        async with s.ws_connect("http://127.0.0.1:8123/api/websocket") as ws:
            await ws.receive_json()
            await ws.send_json({"type": "auth", "access_token": token})
            auth = await ws.receive_json()
            if auth.get("type") != "auth_ok":
                return
            await ws.send_json({"id": 1, "type": "lovelace/resources"})
            res = await ws.receive_json()
            for it in res.get("result", []):
                url = it.get("url", "")
                if "bambu-hub-cards.js" in url:
                    m = re.search(r"[?&]v=(\d+)", url)
                    if m:
                        print(m.group(1))
                        return

asyncio.run(main())
PYEOF
}

sync_frontend_dist() {
  local src_dir="$SCRIPT_DIR/ha-config/www/bambu-hub"
  [[ -d "$src_dir" ]] || return 0
  local js_ver="${1:-}"
  if [[ -z "$js_ver" ]]; then
    js_ver="$(get_live_js_version)"
  fi
  if [[ -z "$js_ver" ]]; then
    js_ver="$(python3 - "$SCRIPT_DIR/ha-config/.storage/lovelace_resources" << 'PYEOF'
import json, re, sys
from pathlib import Path
p = Path(sys.argv[1])
if p.exists():
    for it in json.loads(p.read_text()).get("data", {}).get("items", []):
        if "bambu-hub-cards.js" in it.get("url", ""):
            m = re.search(r"[?&]v=(\d+)", it["url"])
            if m:
                print(m.group(1))
                break
PYEOF
)"
  fi
  [[ -n "$js_ver" ]] || return 0
  local dist_root="$SCRIPT_DIR/ha-config/www/bambu-hub-dist"
  local target="$dist_root/v$js_ver"
  mkdir -p "$target"
  cp -a "$src_dir/." "$target/"
  touch "$target"
  # Keep the 2 highest-numbered dist folders (never sort by cp -a directory mtime)
  ls -1 "$dist_root" 2>/dev/null \
    | sed -n 's/^v\([0-9][0-9]*\)$/\1/p' \
    | sort -rn \
    | tail -n +3 \
    | while read -r old_v; do rm -rf "$dist_root/v$old_v"; done
  echo "Synced frontend modules -> bambu-hub-dist/v$js_ver"
  LIVE_JS_VER="$js_ver"
}

frontend_dist_needs_bump() {
  local src_dir="$SCRIPT_DIR/ha-config/www/bambu-hub"
  local cur_v="$1"
  [[ -d "$src_dir" ]] || return 1
  [[ "$cur_v" =~ ^[0-9]+$ ]] || return 0
  local dist_dir="$SCRIPT_DIR/ha-config/www/bambu-hub-dist/v$cur_v"
  [[ -d "$dist_dir" ]] || return 0
  python3 - "$src_dir" "$dist_dir" << 'PYEOF'
import hashlib, pathlib, sys
def dir_digest(root: pathlib.Path) -> str:
    h = hashlib.sha256()
    for p in sorted(root.rglob("*")):
        if p.is_file():
            rel = p.relative_to(root).as_posix()
            h.update(rel.encode("utf-8") + b"\0")
            h.update(p.read_bytes() + b"\0")
    return h.hexdigest()
src, dst = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
sys.exit(0 if dir_digest(src) != dir_digest(dst) else 1)
PYEOF
}

CUR_JS_VER="$(get_live_js_version)"
if has_changed '^ha-config/www/(bambu-hub-cards\.js|bambu-3d-viewer\.js|bambu-hub/)' || frontend_dist_needs_bump "${CUR_JS_VER:-}"; then
  DEPLOY_STEP="frontend-dist"
  echo "==> Syncing immutable dist & bumping Lovelace ?v= cache buster..."
  if [[ "${CUR_JS_VER:-}" =~ ^[0-9]+$ ]]; then
    sync_frontend_dist "$((CUR_JS_VER + 1))"
  fi
  bump_lovelace_version
  sync_frontend_dist
  ACTIONS+=("bump-lovelace-v")
else
  LIVE_JS_VER="${CUR_JS_VER:-}"
fi

DASHBOARD_DRIFT=0
if [[ -f "$SCRIPT_DIR/ops/dashboard.py" ]]; then
  if ! python3 "$SCRIPT_DIR/ops/dashboard.py" diff >/dev/null 2>&1; then
    DASHBOARD_DRIFT=1
  fi
fi
if has_changed '^ha-config/dashboard-3d-printing\.json$' || [[ "$DASHBOARD_DRIFT" -eq 1 ]]; then
  DEPLOY_STEP="dashboard-push"
  echo "==> Pushing dashboard-3d-printing.json live..."
  push_dashboard_json
  ACTIONS+=("push-dashboard")
fi

if [[ -f "$SCRIPT_DIR/ops/crontab.txt" ]] && service_changed crontab '^ops/crontab\.txt$'; then
  DEPLOY_STEP="crontab"
  set_applied_commit crontab "$TARGET_COMMIT"
  echo "==> Installing ops/crontab.txt..."
  crontab "$SCRIPT_DIR/ops/crontab.txt"
  ACTIONS+=("install-crontab")
fi

# 5. Run T2 verification
DEPLOY_STEP="verify"
echo "==> Running verify-stack.sh..."
VERIFY_STATUS="PASS"
if ! STRICT_DEPLOY_CHECK=1 EXPECTED_JS_VER="${LIVE_JS_VER:-}" "$SCRIPT_DIR/verify-stack.sh"; then
  VERIFY_STATUS="FAIL"
  DEPLOY_RESULT="FAIL"
  DEPLOY_ERROR="verify-stack.sh returned non-zero"
  echo "ERROR: verify-stack.sh failed!" >&2
else
  DEPLOY_RESULT="PASS"
  DEPLOY_STEP="complete"
fi

# 6. Tag deploy-* on master if verification passed
DEPLOY_TAG=""
CURRENT_BRANCH="$(git symbolic-ref --short HEAD 2>/dev/null || echo detached)"
if [[ "$CURRENT_BRANCH" == "master" && "$VERIFY_STATUS" == "PASS" ]]; then
  DEPLOY_STEP="tag"
  DEPLOY_TAG="deploy-$(date +%Y-%m-%d-%H%M)"
  if ! git rev-parse --verify --quiet "refs/tags/$DEPLOY_TAG" >/dev/null; then
    git tag -a "$DEPLOY_TAG" -m "Deploy master $(git rev-parse --short HEAD) via $DEPLOYED_BY"
    echo "==> Created tag: $DEPLOY_TAG"
  fi
  DEPLOY_STEP="complete"
fi

# 7. Write state files atomically (.last_deploy.json advances ONLY when VERIFY_STATUS == PASS)
write_deploy_attempt "$VERIFY_STATUS" "$DEPLOY_STEP" "$DEPLOY_ERROR" "$DEPLOY_TAG"
if [[ "$VERIFY_STATUS" == "PASS" ]]; then
  set_all_applied_commits "$TARGET_COMMIT"
  echo "==> Baseline .last_deploy.json advanced to $(git rev-parse --short HEAD)."
else
  echo "WARNING: Keeping previous .last_deploy.json baseline intact so retrying $REF re-runs pending actions." >&2
fi

# Immediately refresh full stack_version.json (branch_info, tag_info, js_version, clear deploying_ref)
if [[ -f "$SCRIPT_DIR/scripts/collect_pi_health.py" ]]; then
  python3 "$SCRIPT_DIR/scripts/collect_pi_health.py" --force-fetch >/dev/null 2>&1 || true
fi

echo "==> Deploy finished: ref=$REF commit=$(git rev-parse --short HEAD) verify=$VERIFY_STATUS"
if [[ "$VERIFY_STATUS" != "PASS" ]]; then
  exit 1
fi
