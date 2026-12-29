#!/usr/bin/env bash
# ops/restore-test.sh — Non-destructive backup restore drill for ~/3dprint-stack.
# Unpacks the latest apps-db-*.tar.gz and stack-config-*.tar.gz into a temporary
# directory, validates tarball age (<=48h), skew (<=30m), SQLite PRAGMA
# integrity_check, schemas, user_version, non-zero row counts, row-count drop
# (<=5% vs previous .last_backup_status.json), required .env, core configs, and
# presence/freshness of an HA backup tar.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STACK_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
ALLOW_LEGACY="${ALLOW_LEGACY_SCHEMA:-0}"
ALLOW_EMPTY_DB="${ALLOW_EMPTY_DB:-0}"
ALLOW_STALE_BACKUP="${ALLOW_STALE_BACKUP:-0}"
ALLOW_ROW_DROP="${ALLOW_ROW_DROP:-0}"
ALLOW_MISSING_HA_BACKUP="${ALLOW_MISSING_HA_BACKUP:-0}"
FROM_DRIVE=0
NOTIFY_DISCORD=0
BACKUP_DIR=""

for arg in "$@"; do
  case "$arg" in
    --allow-legacy) ALLOW_LEGACY="1" ;;
    --from-drive) FROM_DRIVE=1 ;;
    --notify) NOTIFY_DISCORD=1 ;;
    *)
      if [[ -z "$BACKUP_DIR" ]]; then
        BACKUP_DIR="$arg"
      fi
      ;;
  esac
done

BACKUP_DIR="${BACKUP_DIR:-$STACK_DIR/backups}"
HA_BACKUPS_DIR="${HA_BACKUPS_DIR:-$STACK_DIR/ha-config/backups}"
BACKUP_STATUS_PATH="${BACKUP_STATUS_PATH:-$STACK_DIR/ha-config/.last_backup_status.json}"
DRIVE_REMOTE="${RCLONE_REMOTE:-${BACKUP_REMOTE:-}}"
if [[ -z "$DRIVE_REMOTE" && -f "$STACK_DIR/.env" ]]; then
  DRIVE_REMOTE="$({ grep -E '^BACKUP_REMOTE=' "$STACK_DIR/.env" || true; } | tail -n 1 | cut -d= -f2- | tr -d "\"'\r")"
fi
DRIVE_REMOTE="${DRIVE_REMOTE%/}"
if [[ "$FROM_DRIVE" -eq 1 && -z "$DRIVE_REMOTE" ]]; then
  echo "BACKUP_REMOTE is blank, so there is no off-site copy to test. Skipping."
  exit 0
fi
DB_CFG_REMOTE="${BACKUP_CRYPT_REMOTE:-}"
if [[ -z "$DB_CFG_REMOTE" && -f "$STACK_DIR/.env" ]]; then
  DB_CFG_REMOTE="$(python3 - "$STACK_DIR/.env" << 'ENV_EOF'
import pathlib, sys
for ln in pathlib.Path(sys.argv[1]).read_text(encoding="utf-8", errors="ignore").splitlines():
    s = ln.strip()
    if s.startswith("BACKUP_CRYPT_REMOTE="):
        print(s.split("=", 1)[1].strip().strip('"').strip("'"))
        break
ENV_EOF
)"
fi
if [[ -z "$DB_CFG_REMOTE" ]]; then
  DB_CFG_REMOTE="$DRIVE_REMOTE/db-and-config-backups"
fi

TMP_DIR="$(mktemp -d)"
DRILL_ERR=""
notify_on_exit() {
  local rc=$?
  rm -rf "$TMP_DIR"
  if [[ "$NOTIFY_DISCORD" -eq 1 && -f "$STACK_DIR/ha-config/notify_discord.py" ]]; then
    if [[ "$rc" -eq 0 ]]; then
      python3 "$STACK_DIR/ha-config/notify_discord.py" --alert "Monthly Restore Drill PASSED" \
        "Latest DB, config, .env, and HA backup verified cleanly." ok >/dev/null 2>&1 || true
    else
      python3 "$STACK_DIR/ha-config/notify_discord.py" --alert "Monthly Restore Drill FAILED" \
        "ops/restore-test.sh exited with code $rc. ${DRILL_ERR:-Check logs/restore-drill.log.}" error >/dev/null 2>&1 || true
    fi
  fi
}
trap notify_on_exit EXIT

if [[ "$FROM_DRIVE" -eq 1 ]]; then
  echo "=== Downloading latest backup set from $DRIVE_REMOTE ==="
  DRIVE_DIR="$TMP_DIR/drive"
  DRIVE_HA_DIR="$DRIVE_DIR/ha-backups"
  mkdir -p "$DRIVE_DIR" "$DRIVE_HA_DIR"
  LATEST_REMOTE_DB="$(rclone lsf --files-only "$DB_CFG_REMOTE" | grep '^apps-db-.*\.tar\.gz$' | sort -r | head -n 1 || true)"
  LATEST_REMOTE_CFG="$(rclone lsf --files-only "$DB_CFG_REMOTE" | grep '^stack-config-.*\.tar\.gz$' | sort -r | head -n 1 || true)"
  LATEST_REMOTE_HA="$(rclone lsf --files-only "$DRIVE_REMOTE/ha-backups" | grep '\.tar$' | sort -r | head -n 1 || true)"
  if [[ -z "$LATEST_REMOTE_DB" || -z "$LATEST_REMOTE_CFG" ]]; then
    DRILL_ERR="Missing apps-db or stack-config tarball on Drive"
    echo "FAIL: $DRILL_ERR" >&2
    exit 1
  fi
  rclone copyto "$DB_CFG_REMOTE/$LATEST_REMOTE_DB" "$DRIVE_DIR/$LATEST_REMOTE_DB"
  rclone copyto "$DB_CFG_REMOTE/$LATEST_REMOTE_CFG" "$DRIVE_DIR/$LATEST_REMOTE_CFG"
  if [[ -n "$LATEST_REMOTE_HA" ]]; then
    rclone copyto "$DRIVE_REMOTE/ha-backups/$LATEST_REMOTE_HA" "$DRIVE_HA_DIR/$LATEST_REMOTE_HA"
  fi
  BACKUP_DIR="$DRIVE_DIR"
  HA_BACKUPS_DIR="$DRIVE_HA_DIR"
fi

LATEST_DB="$(ls -1t "$BACKUP_DIR"/apps-db-*.tar.gz 2>/dev/null | head -n 1 || true)"
LATEST_CFG="$(ls -1t "$BACKUP_DIR"/stack-config-*.tar.gz 2>/dev/null | head -n 1 || true)"

if [[ -z "$LATEST_DB" || ! -s "$LATEST_DB" ]]; then
  DRILL_ERR="No non-empty apps-db-*.tar.gz found in $BACKUP_DIR"
  echo "FAIL: $DRILL_ERR" >&2
  exit 1
fi
if [[ -z "$LATEST_CFG" || ! -s "$LATEST_CFG" ]]; then
  DRILL_ERR="No non-empty stack-config-*.tar.gz found in $BACKUP_DIR"
  echo "FAIL: $DRILL_ERR" >&2
  exit 1
fi

echo "=== Bambu Stack Backup Restore Drill ==="
echo "  DB tarball : $(basename "$LATEST_DB")"
echo "  Cfg tarball: $(basename "$LATEST_CFG")"

mkdir -p "$TMP_DIR/db" "$TMP_DIR/cfg"
tar xzf "$LATEST_DB" -C "$TMP_DIR/db"
tar xzf "$LATEST_CFG" -C "$TMP_DIR/cfg"

python3 - "$TMP_DIR/db" "$TMP_DIR/cfg" "$(basename "$LATEST_DB")" "$(basename "$LATEST_CFG")" "$ALLOW_EMPTY_DB" "$ALLOW_LEGACY" "$ALLOW_STALE_BACKUP" "$ALLOW_ROW_DROP" "$BACKUP_STATUS_PATH" "$HA_BACKUPS_DIR" "$ALLOW_MISSING_HA_BACKUP" << 'PYEOF'
import contextlib, datetime, json, pathlib, re, sqlite3, sys, time

db_root = pathlib.Path(sys.argv[1])
cfg_root = pathlib.Path(sys.argv[2])
db_name = sys.argv[3]
cfg_name = sys.argv[4]
allow_empty = sys.argv[5] == "1"
allow_legacy = len(sys.argv) > 6 and sys.argv[6] == "1"
allow_stale = len(sys.argv) > 7 and sys.argv[7] == "1"
allow_row_drop = len(sys.argv) > 8 and sys.argv[8] == "1"
status_path = pathlib.Path(sys.argv[9]) if len(sys.argv) > 9 and sys.argv[9] else None
ha_backups_dir = pathlib.Path(sys.argv[10]) if len(sys.argv) > 10 and sys.argv[10] else None
allow_missing_ha = len(sys.argv) > 11 and sys.argv[11] == "1"
failures = 0

# 1. Verify DB and config tarballs belong to the same backup window (<= 30 minutes apart) and are <= 48h old
def parse_stamp(fn: str):
    m = re.search(r"(\d{4}-\d{2}-\d{2})(?:_(\d{2}-\d{2}))?\.tar\.gz$", fn)
    if not m:
        return None, False
    try:
        if m.group(2):
            return datetime.datetime.strptime(f"{m.group(1)}_{m.group(2)}", "%Y-%m-%d_%H-%M"), True
        return datetime.datetime.strptime(m.group(1), "%Y-%m-%d"), False
    except ValueError:
        return None, False

dt_db, db_has_time = parse_stamp(db_name)
dt_cfg, cfg_has_time = parse_stamp(cfg_name)
if dt_db and dt_cfg and not (db_has_time and cfg_has_time):
    if dt_db.date() != dt_cfg.date():
        print(f"  [FAIL] Legacy tarball dates differ: {db_name} vs {cfg_name}")
        failures += 1
    else:
        print(f"  [PASS] Snapshot date alignment (legacy date-only names, {dt_db.date()})")
elif dt_db and dt_cfg:
    skew_min = abs((dt_db - dt_cfg).total_seconds()) / 60.0
    if skew_min > 30:
        print(f"  [FAIL] Tarball timestamp skew too large: {db_name} vs {cfg_name} ({skew_min:.1f}m apart)")
        failures += 1
    else:
        print(f"  [PASS] Snapshot timestamp alignment (skew={skew_min:.1f}m)")
else:
    print(f"  [FAIL] Could not parse YYYY-MM-DD[_HH-MM] stamps from {db_name} / {cfg_name}")
    failures += 1

if dt_db and not allow_stale:
    age_h = (datetime.datetime.now() - dt_db).total_seconds() / 3600.0
    if age_h > 48.0:
        print(f"  [FAIL] Backup is older than 48 hours ({age_h:.1f}h old: {db_name})")
        failures += 1
    else:
        print(f"  [PASS] Backup age within 48h ({age_h:.1f}h old)")

# Load previous row counts for >5% drop check (OPS-7)
prev_counts = {}
if status_path and status_path.is_file():
    try:
        prev_counts = json.loads(status_path.read_text(encoding="utf-8")).get("db_row_counts") or {}
    except (OSError, ValueError):
        prev_counts = {}

# 2. Verify SQLite integrity, schema tables/columns, user_version, and row counts
prints_req_cols = {"id", "print_name", "status", "started_at", "makerworld_url", "spool_id"}
if not allow_legacy:
    prints_req_cols |= {"printer_id", "run_key"}
checks = [
    ("prints/prints.db", "prints", prints_req_cols, 3 if allow_legacy else 8, "prints"),
    ("spoolman/spoolman.db", "spool", {"id"}, 0, "spools"),
    ("spoolmansync/spoolmansync.db", None, set(), 0, None),
]

for rel, table, req_cols, min_uv, count_key in checks:
    p = db_root / rel
    if not p.is_file():
        print(f"  [FAIL] Missing DB in tarball: {rel}")
        failures += 1
        continue
    try:
        with contextlib.closing(sqlite3.connect(f"file:{p}?mode=ro", uri=True)) as con:
            ic = con.execute("PRAGMA integrity_check").fetchone()
            if not ic or str(ic[0]).lower() != "ok":
                print(f"  [FAIL] {rel}: PRAGMA integrity_check = {ic}")
                failures += 1
                continue
            uv = int(con.execute("PRAGMA user_version").fetchone()[0] or 0)
            if uv < min_uv:
                print(f"  [FAIL] {rel}: PRAGMA user_version = {uv} (expected >= {min_uv})")
                failures += 1
                continue
            tables = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
            if not tables:
                print(f"  [FAIL] {rel}: database contains 0 tables")
                failures += 1
                continue
            if rel == "prints/prints.db" and not allow_legacy:
                missing_aux = {"print_spools", "print_pauses"} - tables
                if missing_aux:
                    print(f"  [FAIL] {rel}: missing required v8 tables {sorted(missing_aux)}")
                    failures += 1
                    continue
            if table:
                if table not in tables:
                    print(f"  [FAIL] {rel}: missing required table '{table}' (found: {sorted(tables)})")
                    failures += 1
                    continue
                cols = {r[1] for r in con.execute(f'PRAGMA table_info("{table}")').fetchall()}
                missing_cols = req_cols - cols
                if missing_cols:
                    print(f"  [FAIL] {rel}: table '{table}' missing columns {sorted(missing_cols)}")
                    failures += 1
                    continue
                cnt = int(con.execute(f'SELECT COUNT(*) FROM "{table}"').fetchone()[0])
                if cnt <= 0 and not allow_empty:
                    print(f"  [FAIL] {rel}: table '{table}' has 0 rows (expected >= 1; pass ALLOW_EMPTY_DB=1 for empty drill)")
                    failures += 1
                    continue
                if count_key and not allow_row_drop and count_key in prev_counts:
                    prev_cnt = int(prev_counts[count_key] or 0)
                    if prev_cnt > 0 and cnt < prev_cnt * 0.95:
                        drop_pct = ((prev_cnt - cnt) / prev_cnt) * 100.0
                        print(f"  [FAIL] {rel}: row count drop >5% ({prev_cnt} -> {cnt}, -{drop_pct:.1f}%; pass ALLOW_ROW_DROP=1 to override)")
                        failures += 1
                        continue
                detail = f"integrity=ok, user_version={uv}, {table}={cnt} rows"
            else:
                detail = f"integrity=ok, tables={len(tables)}"
            print(f"  [PASS] {rel} ({detail})")
    except Exception as exc:
        print(f"  [FAIL] {rel}: {exc}")
        failures += 1

# 3. Verify core stack config, .env, & frontend entrypoints exist and are non-empty
required_cfg = [
    ".env",
    "docker-compose.yml",
    "ha-config/configuration.yaml",
    "ha-config/automations.yaml",
    "ha-config/dashboard-3d-printing.json",
    "ha-config/www/bambu-hub/index.js",
    "ha-config/www/bambu-3d-viewer.js",
    "vault/server.py",
    "ops/crontab.txt",
]
for rel in required_cfg:
    p = cfg_root / rel
    if p.is_file() and p.stat().st_size > 0:
        print(f"  [PASS] config: {rel} ({p.stat().st_size} B)")
    else:
        print(f"  [FAIL] config missing/empty: {rel}")
        failures += 1

ender_cfg = cfg_root / "backups/ender-config/printer.cfg"
if (cfg_root / "backups/ender-config").is_dir():
    if ender_cfg.is_file() and ender_cfg.stat().st_size > 0:
        print(f"  [PASS] config: backups/ender-config/printer.cfg ({ender_cfg.stat().st_size} B)")
    else:
        print("  [FAIL] backups/ender-config present but printer.cfg is missing/empty")
        failures += 1

# 4. Verify at least one non-empty HA backup tar exists (and is <=48h old unless allowed stale)
if ha_backups_dir is not None and not allow_missing_ha:
    ha_tars = sorted(ha_backups_dir.glob("*.tar"), key=lambda p: p.stat().st_mtime, reverse=True) if ha_backups_dir.is_dir() else []
    non_empty = [p for p in ha_tars if p.stat().st_size > 0]
    if not non_empty:
        print(f"  [FAIL] HA backup tar missing/empty in {ha_backups_dir}")
        failures += 1
    else:
        ha_age_h = (time.time() - non_empty[0].stat().st_mtime) / 3600.0
        if not allow_stale and ha_age_h > 48.0:
            print(f"  [FAIL] HA backup tar older than 48 hours ({ha_age_h:.1f}h old: {non_empty[0].name})")
            failures += 1
        else:
            print(f"  [PASS] HA backup tar: {non_empty[0].name} ({non_empty[0].stat().st_size} B, {ha_age_h:.1f}h old)")

if failures:
    print(f"RESTORE DRILL FAILED ({failures} error(s))", file=sys.stderr)
    sys.exit(1)
print("RESTORE DRILL PASSED: All databases & core configs verified cleanly.")
PYEOF
