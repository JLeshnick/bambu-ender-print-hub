#!/usr/bin/env bash
set -euo pipefail

if command -v flock >/dev/null 2>&1; then
  exec 9>/tmp/print-pi-backup.lock
  if ! flock -n 9; then
    echo "ERROR: Another backup-3dprints.sh run is already active (/tmp/print-pi-backup.lock)." >&2
    exit 3
  fi
fi

STACK_DIR="${STACK_DIR:-$HOME/3dprint-stack}"
BACKUP_DIR="${BACKUP_DIR:-$STACK_DIR/backups}"
DATE="$(date +%Y-%m-%d_%H-%M)"
HOST_UID="$(id -u)"
HOST_GID="$(id -g)"
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# Discord "Nightly Backup Failed" alert on any non-zero exit (set -e abort, failed
# snapshot, etc.). Pre-11B behavior restored: the 11B rewrite dropped this trap, so a
# broken [2/5] snapshot would only surface ~26h later via the stale-backup sensor.
cleanup() {
  local rc=$?
  rm -f /tmp/backup-3dprints-log.snap /tmp/backup-harvest-status.$$
  if [ "$rc" -ne 0 ]; then
    python3 "$SELF_DIR/ha-config/notify_discord.py" --alert "Nightly Backup Failed" \
      "backup-3dprints.sh exited with status $rc. Check ~/3dprint-stack/backups/backup.log." error >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

# Read one setting: process environment first, then .env
env_value() {
  local key="$1"
  if [ -n "${!key:-}" ]; then
    printf '%s' "${!key}"
  elif [ -f "$STACK_DIR/.env" ]; then
    { grep -E "^${key}=" "$STACK_DIR/.env" || true; } | tail -n 1 | cut -d= -f2- | tr -d "\"'\r"
  fi
}
PRINTERS="$(env_value PRINTERS)"
PRINTERS="${PRINTERS:-bambu,ender}"
HAS_BAMBU=0
[[ ",${PRINTERS// /}," == *",bambu,"* ]] && HAS_BAMBU=1
# rclone destination such as "gdrive:3DPrinting". Blank keeps backups on this machine only.
BACKUP_REMOTE="$(env_value BACKUP_REMOTE)"
BACKUP_REMOTE="${BACKUP_REMOTE%/}"

mkdir -p "$BACKUP_DIR" "$STACK_DIR/files/printed-3mf" "$STACK_DIR/files/timelapses"

echo "=== Bambu 3D Print Backup ($DATE) ==="

echo "[2/5] Online SQLite hot-snapshot of Spoolman, SpoolmanSync, and Print Log DB (zero downtime)..."
# Note: /prints_db is mounted rw so WAL-mode prints.db can safely create/map its -shm index during sqlite3.backup().
DB_DOCKER_ARGS=(
  --rm -i --entrypoint python3
  -v 3dprint-stack_spoolman_data:/spoolman
  -v 3dprint-stack_spoolmansync_data:/spoolmansync
  -v "$STACK_DIR/files/db:/prints_db"
  -v "$BACKUP_DIR":/backup
  python:3.12-alpine - "$DATE" "$HOST_UID" "$HOST_GID" "$HAS_BAMBU"
)
docker run "${DB_DOCKER_ARGS[@]}" << 'PYEOF'
import contextlib, os, pathlib, sqlite3, sys, tarfile, tempfile

date_str, uid, gid = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
has_sync = len(sys.argv) < 5 or sys.argv[4] == "1"  # SpoolmanSync only runs with a Bambu/AMS
out_tar = pathlib.Path(f"/backup/apps-db-{date_str}.tar.gz")

def backup_sqlite(src: pathlib.Path, dst: pathlib.Path):
    if not src.is_file():
        raise FileNotFoundError(f"Expected SQLite database missing: {src}")
    dst.parent.mkdir(parents=True, exist_ok=True)
    with contextlib.closing(sqlite3.connect(str(src), timeout=30)) as s_con, contextlib.closing(sqlite3.connect(str(dst))) as d_con:
        s_con.backup(d_con)
    with contextlib.closing(sqlite3.connect(str(dst))) as chk:
        res = chk.execute("PRAGMA integrity_check").fetchone()
        if not res or str(res[0]).lower() != "ok":
            raise RuntimeError(f"SQLite integrity_check failed for {src.name}: {res}")

with tempfile.TemporaryDirectory() as tmp:
    root = pathlib.Path(tmp)
    # 1. Spoolman
    backup_sqlite(pathlib.Path("/spoolman/spoolman.db"), root / "spoolman/spoolman.db")
    # 2. SpoolmanSync
    if has_sync:
        backup_sqlite(pathlib.Path("/spoolmansync/spoolmansync.db"), root / "spoolmansync/spoolmansync.db")
    # 3. Native SQLite Print Log DB (prints.db)
    backup_sqlite(pathlib.Path("/prints_db/prints.db"), root / "prints/prints.db")
    ev_src = pathlib.Path("/prints_db/spool_events.jsonl")
    if ev_src.is_file():
        import shutil as _sh
        _sh.copy2(ev_src, root / "prints/spool_events.jsonl")

    tmp_tar = out_tar.with_suffix(".tar.gz.part")
    try:
        with tarfile.open(tmp_tar, "w:gz") as tf:
            for sub in ("spoolman", "spoolmansync", "prints"):
                if (root / sub).is_dir():
                    tf.add(root / sub, arcname=sub)
        os.replace(tmp_tar, out_tar)
    finally:
        if tmp_tar.exists():
            tmp_tar.unlink(missing_ok=True)

os.chown(out_tar, uid, gid)
print(f"  Snapshot created: {out_tar.name} ({out_tar.stat().st_size / 1048576:.2f} MB)")
PYEOF

echo "[3/5] Archiving stack config (all tracked repo files + runtime secrets/state)..."
# Non-fatal Ender 3 S1 Plus (klipper-pi) Moonraker config snapshot (skipped cleanly when powered off)
python3 - "$STACK_DIR" "$BACKUP_DIR/ender-config" << 'ENDER_EOF' || true
import json, os, pathlib, sys, urllib.parse, urllib.request
stack = pathlib.Path(sys.argv[1])
out = pathlib.Path(sys.argv[2])
base = os.environ.get("ENDER_MOONRAKER_URL", "").strip()
if not base and (stack / ".env").exists():
    for line in (stack / ".env").read_text(encoding="utf-8", errors="ignore").splitlines():
        s = line.strip()
        if s.startswith("ENDER_MOONRAKER_URL="):
            base = s.split("=", 1)[1].strip().strip("\"'")
            break
base = base.rstrip("/")
if not base:
    sys.exit(0)
try:
    listing = json.loads(urllib.request.urlopen(f"{base}/server/files/list?root=config", timeout=4).read())
    files = [f["path"] for f in listing.get("result", []) if f.get("path", "").endswith((".cfg", ".conf")) and not f["path"].startswith(".")]
    if files:
        import shutil, tempfile
        out.parent.mkdir(parents=True, exist_ok=True)
        stage_dir = pathlib.Path(tempfile.mkdtemp(prefix=".ender-config-stage-", dir=str(out.parent)))
        saved = 0
        try:
            for name in files:
                try:
                    raw = urllib.request.urlopen(f"{base}/server/files/config/{urllib.parse.quote(name, safe='/')}", timeout=4).read()
                    dest = stage_dir / name
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    dest.write_bytes(raw)
                    saved += 1
                except Exception:
                    pass
            pcfg = stage_dir / "printer.cfg"
            if saved > 0 and pcfg.is_file() and pcfg.stat().st_size > 0:
                old_bak = out.parent / f".ender-config-prev-{os.getpid()}"
                if out.exists():
                    os.replace(out, old_bak)
                os.replace(stage_dir, out)
                shutil.rmtree(old_bak, ignore_errors=True)
                print(f"  klipper-pi config snapshot (staged): saved {saved}/{len(files)} files from {base}")
            else:
                shutil.rmtree(stage_dir, ignore_errors=True)
                print("  [INFO] klipper-pi config snapshot incomplete (missing printer.cfg); keeping previous snapshot.")
        except Exception:
            shutil.rmtree(stage_dir, ignore_errors=True)
            raise
except Exception as exc:
    print(f"  [INFO] klipper-pi offline ({exc}); keeping previous config snapshot if present.")
ENDER_EOF
# Generate custom_components version manifest for disaster recovery (OPS-3)
python3 - "$STACK_DIR/ha-config/custom_components" "$BACKUP_DIR/custom_components_manifest.json" << 'CC_EOF' || true
import json, pathlib, sys
cc_dir = pathlib.Path(sys.argv[1])
out_file = pathlib.Path(sys.argv[2])
items = []
if cc_dir.is_dir():
    for mp in sorted(cc_dir.glob("*/manifest.json")):
        try:
            data = json.loads(mp.read_text(encoding="utf-8", errors="ignore"))
            items.append({
                "dir": mp.parent.name,
                "domain": data.get("domain", mp.parent.name),
                "name": data.get("name", ""),
                "version": data.get("version", ""),
                "documentation": data.get("documentation", ""),
                "requirements": data.get("requirements", []),
            })
        except (OSError, ValueError):
            pass
out_file.parent.mkdir(parents=True, exist_ok=True)
out_file.write_text(json.dumps(items, indent=2) + "\n", encoding="utf-8")
CC_EOF
EXTRA_CFG_RELS=(
  .env
  ha-config/.discord_webhook
  ha-config/scenes.yaml
  ha-config/www/print_queue.json
  ha-config/.last_deploy.json
  ha-config/.last_deploy_attempt.json
  ha-config/www/stack_version.json
  ha-config/www/bambu-hub-cards.js
  ha-config/www/bambu-3d-viewer.js
  ha-config/www/vendor
  ops
  backups/ender-config
  files/syncthing-config/config.xml
  backups/custom_components_manifest.json
)
CFG_LIST_FILE="$(mktemp)"
{
  if git -C "$STACK_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    git -C "$STACK_DIR" ls-files
  fi
  for rel in "${EXTRA_CFG_RELS[@]}"; do
    if [ -e "$STACK_DIR/$rel" ]; then
      echo "$rel"
    fi
  done
} | awk '!seen[$0]++' | while IFS= read -r f; do
  if [ -e "$STACK_DIR/$f" ]; then
    printf '%s\0' "$f"
  fi
done > "$CFG_LIST_FILE"
TMP_CFG_TAR="$BACKUP_DIR/.stack-config-$DATE.tar.gz.part"
tar czf "$TMP_CFG_TAR" -C "$STACK_DIR" --null -T "$CFG_LIST_FILE"
mv -f "$TMP_CFG_TAR" "$BACKUP_DIR/stack-config-$DATE.tar.gz"
rm -f "$CFG_LIST_FILE"
# OPS-8: save one monthly snapshot (keep newest 12 months) alongside 14-day nightly retention
MONTH_KEY="$(date +%Y-%m)"
MONTHLY_DIR="$BACKUP_DIR/monthly"
mkdir -p "$MONTHLY_DIR"
if [ -s "$BACKUP_DIR/apps-db-$DATE.tar.gz" ] && [ ! -s "$MONTHLY_DIR/apps-db-$MONTH_KEY.tar.gz" ]; then
  cp "$BACKUP_DIR/apps-db-$DATE.tar.gz" "$MONTHLY_DIR/apps-db-$MONTH_KEY.tar.gz"
  echo "  Saved monthly DB archive: monthly/apps-db-$MONTH_KEY.tar.gz"
fi
if [ -s "$BACKUP_DIR/stack-config-$DATE.tar.gz" ] && [ ! -s "$MONTHLY_DIR/stack-config-$MONTH_KEY.tar.gz" ]; then
  cp "$BACKUP_DIR/stack-config-$DATE.tar.gz" "$MONTHLY_DIR/stack-config-$MONTH_KEY.tar.gz"
  echo "  Saved monthly config archive: monthly/stack-config-$MONTH_KEY.tar.gz"
fi
find "$BACKUP_DIR" -maxdepth 1 -type f -name "*.tar.gz" -mtime +14 -delete
for prefix in apps-db stack-config; do
  ls -1 "$MONTHLY_DIR"/${prefix}-*.tar.gz 2>/dev/null | sort -r | tail -n +13 | xargs -r rm -f
done

echo "[1/5] Harvesting newly cached .3mf & .mp4 files from HA Bambu Lab cache..."
HARVEST_SKIPPED=0
HARVEST_WARN=""
HARVEST_STAT="/tmp/backup-harvest-status.$$"
if ! python3 - "$STACK_DIR" "$HARVEST_STAT" << 'PYEOF'
import datetime, ftplib, hashlib, json, os, pathlib, re, shutil, socket, ssl, sys, urllib.request

stack = pathlib.Path(sys.argv[1])
media_base = stack / "ha-config/www/media/ha-bambulab"
out_3mf = stack / "files/printed-3mf"
out_tl = stack / "files/timelapses"
out_3mf.mkdir(parents=True, exist_ok=True)
out_tl.mkdir(parents=True, exist_ok=True)

def load_env():
    env = {}
    env_file = stack / ".env"
    if env_file.exists():
        for line in env_file.read_text(encoding="utf-8", errors="ignore").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            env[k.strip()] = v.strip().strip('"').strip("'")
    return env

def is_printer_idle(env: dict) -> tuple[bool, str]:
    """Fail closed: only return True when HA confirms an explicitly safe non-printing state."""
    prefix = env.get("PRINTER_PREFIX", "x2d_00m00a000000000")
    ha_tok = env.get("HA_TOKEN", "")
    ha_url = os.environ.get("HA_URL", "http://127.0.0.1:8123")
    if not ha_tok:
        return False, "missing_ha_token"
    try:
        req = urllib.request.Request(
            f"{ha_url}/api/states/sensor.{prefix}_print_status",
            headers={"Authorization": f"Bearer {ha_tok}"},
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            pstate = str(json.loads(resp.read()).get("state") or "").strip().lower()
        if pstate in ("idle", "finish", "failed", "offline"):
            return True, pstate
        return False, pstate or "unknown"
    except (OSError, ValueError) as exc:
        return False, f"ha_error:{exc}"

existing_3mf = set()
for p in out_3mf.rglob("*.3mf"):
    try:
        sz = p.stat().st_size
        existing_3mf.add((p.name, sz))
        existing_3mf.add((re.sub(r"^\d+-", "", p.name), sz))
    except OSError:
        pass

copied_3mf = 0
copied_tl = 0
skipped_files = 0

if media_base.exists():
    for src in sorted(media_base.rglob("*.3mf")):
        try:
            st = src.stat()
        except OSError:
            continue
        stripped = re.sub(r"^\d+-", "", src.name)
        if (src.name, st.st_size) not in existing_3mf and (stripped, st.st_size) not in existing_3mf:
            # Keep the "<YYYY-MM-DD_HH-MM-SS>_<name>/" folder layout: vault/server.py
            # _match_archived_3mfs() parses this prefix for tight (<=300s) print matching.
            clean = stripped
            for ext in (".gcode.3mf", ".3mf"):
                if clean.lower().endswith(ext):
                    clean = clean[:-len(ext)]
            clean = clean.strip() or "print"
            stamp = datetime.datetime.fromtimestamp(st.st_mtime).strftime("%Y-%m-%d_%H-%M-%S")
            dest_dir = out_3mf / f"{stamp}_{clean}"
            dest_dir.mkdir(parents=True, exist_ok=True)
            dest = dest_dir / src.name
            tmp = dest_dir / f".{src.name}.part.{os.getpid()}"
            try:
                shutil.copy2(src, tmp)
                os.replace(tmp, dest)
                existing_3mf.add((src.name, st.st_size))
                existing_3mf.add((stripped, st.st_size))
                copied_3mf += 1
            except OSError as exc:
                skipped_files += 1
                print(f"  [WARN] Skipped unreadable .3mf {src.name}: {exc}")
            finally:
                if tmp.exists():
                    tmp.unlink(missing_ok=True)

    for src in sorted(media_base.rglob("*.mp4")):
        try:
            st = src.stat()
        except OSError:
            continue
        if st.st_size < 65536:
            continue
        dest = out_tl / src.name
        if not dest.exists() or dest.stat().st_size != st.st_size:
            tmp = out_tl / f".{src.name}.part.{os.getpid()}"
            try:
                shutil.copy2(src, tmp)
                os.replace(tmp, dest)
                copied_tl += 1
            except OSError as exc:
                skipped_files += 1
                print(f"  [WARN] Skipped unreadable .mp4 {src.name}: {exc}")
            finally:
                if tmp.exists():
                    tmp.unlink(missing_ok=True)

# Optional fast ImplicitFTPS harvest ONLY when HA confirms printer is idle (pruning happens in [5/5])
env = load_env()
printer_idle, pstate_info = is_printer_idle(env)

if printer_idle:
    host, access_code = "", ""
    cfg_path = stack / "ha-config/.storage/core.config_entries"
    if cfg_path.exists():
        try:
            for e in json.loads(cfg_path.read_text(encoding="utf-8")).get("data", {}).get("entries", []):
                if "bambu" in e.get("domain", "").lower():
                    d = {**e.get("data", {}), **e.get("options", {})}
                    host = d.get("host") or d.get("ip_address") or host
                    access_code = d.get("access_code") or access_code
                    if access_code:
                        break
        except (OSError, ValueError, TypeError):
            pass

    if access_code:
        class ImplicitFTPS(ftplib.FTP_TLS):
            def connect(self, host="", port=990, timeout=-999, source_address=None):
                if host:
                    self.host = host
                if port > 0:
                    self.port = port
                if timeout != -999:
                    self.timeout = timeout
                if source_address is not None:
                    self.source_address = source_address
                self.sock = socket.create_connection((self.host, self.port), self.timeout, source_address=self.source_address)
                self.af = self.sock.family
                self.sock = self.context.wrap_socket(self.sock, server_hostname=self.host)
                self.file = self.sock.makefile("r", encoding=self.encoding)
                self.welcome = self.getresp()
                return self.welcome
            def ntransfercmd(self, cmd, rest=None):
                conn, size = ftplib.FTP.ntransfercmd(self, cmd, rest)
                if self._prot_p:
                    conn = self.context.wrap_socket(conn, server_hostname=self.host, session=self.sock.session)
                return conn, size

        ctx = ssl.create_default_context()
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        ftp = ImplicitFTPS(context=ctx)
        try:
            ftp.connect(host, 990, timeout=10)
            pin = (load_env().get("BAMBU_FTPS_CERT_SHA256") or os.environ.get("BAMBU_FTPS_CERT_SHA256") or "").strip().replace(":", "").lower()
            if pin:
                der = ftp.sock.getpeercert(binary_form=True) if ftp.sock else None
                if hashlib.sha256(der or b"").hexdigest() != pin:
                    raise ssl.SSLError("Bambu FTPS certificate fingerprint mismatch")
            ftp.login("bblp", access_code)
            ftp.prot_p()
            ftp.cwd("/timelapse")
            lines = []
            ftp.retrlines("LIST", lines.append)
            for line in lines:
                parts = line.split(None, 8)
                if len(parts) >= 9 and parts[8].strip().lower().endswith(".mp4"):
                    remote_name = parts[8].strip()
                    fn = pathlib.Path(remote_name).name
                    if not fn or fn != remote_name:
                        continue
                    exp_sz = int(parts[4]) if parts[4].isdigit() else 0
                    dest = out_tl / fn
                    if dest.exists() and dest.stat().st_size > 0 and (exp_sz == 0 or dest.stat().st_size == exp_sz):
                        continue
                    part = out_tl / f".{fn}.part.{os.getpid()}"
                    try:
                        with open(part, "wb") as f:
                            ftp.retrbinary(f"RETR /timelapse/{fn}", f.write)
                            f.flush()
                            os.fsync(f.fileno())
                        got_sz = part.stat().st_size
                        if got_sz <= 0 or (exp_sz > 0 and got_sz != exp_sz):
                            raise IOError(f"Incomplete FTPS download for {fn}: got {got_sz}B, expected {exp_sz}B")
                        os.replace(part, dest)
                        copied_tl += 1
                    finally:
                        if part.exists():
                            part.unlink(missing_ok=True)
        except Exception as exc:
            print(f"  FTPS harvest skipped: {exc}")
        finally:
            try:
                ftp.quit()
            except Exception:
                pass
else:
    print(f"  Printer not confirmed idle ({pstate_info}) — skipped direct FTPS harvest (local cache harvest still ran).")

print(f"  Harvested {copied_3mf} new .3mf, {copied_tl} new .mp4 (skipped {skipped_files}).")
if len(sys.argv) > 2:
    pathlib.Path(sys.argv[2]).write_text(str(skipped_files), encoding="utf-8")
PYEOF
then
  HARVEST_WARN="harvest script exited non-zero (DB & config backups unaffected)"
  echo "  [WARN] $HARVEST_WARN"
fi
if [ -f "$HARVEST_STAT" ]; then
  HARVEST_SKIPPED="$(cat "$HARVEST_STAT" 2>/dev/null || echo 0)"
  if [ "${HARVEST_SKIPPED:-0}" -gt 0 ] && [ -z "$HARVEST_WARN" ]; then
    HARVEST_WARN="skipped ${HARVEST_SKIPPED} unreadable cached file(s)"
  fi
  rm -f "$HARVEST_STAT"
fi

if [ -n "$BACKUP_REMOTE" ]; then
  echo "[4/5] Syncing to $BACKUP_REMOTE..."
else
  echo "[4/5] Off-site copy skipped (BACKUP_REMOTE is blank)."
fi
BACKUP_CRYPT_REMOTE="${BACKUP_CRYPT_REMOTE:-}"
if [ -z "$BACKUP_CRYPT_REMOTE" ] && [ -f "$STACK_DIR/.env" ]; then
  BACKUP_CRYPT_REMOTE="$(python3 - "$STACK_DIR/.env" << 'ENV_EOF'
import pathlib, sys
for ln in pathlib.Path(sys.argv[1]).read_text(encoding="utf-8", errors="ignore").splitlines():
    s = ln.strip()
    if s.startswith("BACKUP_CRYPT_REMOTE="):
        print(s.split("=", 1)[1].strip().strip('"').strip("'"))
        break
ENV_EOF
)"
fi
ENCRYPTED_UPLOAD="false"
DB_CFG_REMOTE="$BACKUP_REMOTE/db-and-config-backups"
if [ -n "$BACKUP_REMOTE" ] && [ -n "$BACKUP_CRYPT_REMOTE" ]; then
  case "$BACKUP_CRYPT_REMOTE" in
    *:*) ;;
    *) BACKUP_CRYPT_REMOTE="${BACKUP_CRYPT_REMOTE}:" ;;
  esac
  CRYPT_ROOT="${BACKUP_CRYPT_REMOTE%%:*}:"
  if ! rclone listremotes 2>/dev/null | grep -Fxq "$CRYPT_ROOT"; then
    echo "ERROR: BACKUP_CRYPT_REMOTE=$BACKUP_CRYPT_REMOTE is set, but rclone remote '$CRYPT_ROOT' is not configured." >&2
    exit 1
  fi
  DB_CFG_REMOTE="${BACKUP_CRYPT_REMOTE%/}"
  ENCRYPTED_UPLOAD="true"
  echo "  Using encrypted rclone remote for DB/config archives: $DB_CFG_REMOTE"
fi
RCLONE_FLAGS=(
  --fast-list
  --transfers 1
  --checkers 2
  --tpslimit 1
  --tpslimit-burst 1
  --drive-chunk-size 64M
  --drive-pacer-min-sleep 200ms
  --retries 6
  --retries-sleep 30s
  --low-level-retries 15
  --stats-one-line
  -v
)
GDRIVE_OK="true"
GDRIVE_ERR=""

if [ -n "$BACKUP_REMOTE" ] && ! rclone copy "$BACKUP_DIR" "$DB_CFG_REMOTE" --exclude "backup.log" --exclude ".*" --exclude "preflight-*/**" "${RCLONE_FLAGS[@]}"; then
  GDRIVE_OK="false"
  GDRIVE_ERR="${GDRIVE_ERR}db-and-config-backups failed; "
fi
if [ -n "$BACKUP_REMOTE" ] && ! rclone copy "$STACK_DIR/ha-config/backups" "$BACKUP_REMOTE/ha-backups" "${RCLONE_FLAGS[@]}"; then
  GDRIVE_OK="false"
  GDRIVE_ERR="${GDRIVE_ERR}ha-backups failed; "
fi
if [ -n "$BACKUP_REMOTE" ] && ! rclone copy "$STACK_DIR/files" "$BACKUP_REMOTE/files" --filter "- /**/.*.part*" --filter "- /.x2d-3mf-cache/**" --filter "- /projects/.cache3d/**" --filter "- /projects/.uploads/**" --filter "- /projects/.cloud_tasks_cache.json" --filter "- /state/.bambu_cloud_token.json" --filter "- /db/**" --filter "- /syncthing-config/key.pem" --filter "- /syncthing-config/config.xml" "${RCLONE_FLAGS[@]}"; then
  GDRIVE_OK="false"
  GDRIVE_ERR="${GDRIVE_ERR}files failed; "
fi

# Inspect local HA backup count & freshness (OPS-4)
read -r HA_BACKUP_COUNT HA_BACKUP_AGE_H HA_BACKUP_FRESH < <(python3 - "$STACK_DIR/ha-config/backups" << 'PYEOF'
import pathlib, sys, time
bdir = pathlib.Path(sys.argv[1])
tars = sorted(bdir.glob("*.tar"), key=lambda p: p.stat().st_mtime, reverse=True) if bdir.is_dir() else []
if not tars:
    print("0 -1 false")
else:
    age_h = round(max(0.0, (time.time() - tars[0].stat().st_mtime) / 3600.0), 1)
    fresh = "true" if age_h <= 36.0 else "false"
    print(f"{len(tars)} {age_h} {fresh}")
PYEOF
)

# Prune dated tarballs >14 days on Drive ONLY when today's backup + Drive sync succeeded
if [ -n "$BACKUP_REMOTE" ] && [ "$GDRIVE_OK" = "true" ] && [ -s "$BACKUP_DIR/apps-db-$DATE.tar.gz" ] && [ -s "$BACKUP_DIR/stack-config-$DATE.tar.gz" ]; then
  echo "  Pruning nightly Drive tarballs older than 14 days (keeping monthly/ and files/ intact)..."
  rclone delete "$DB_CFG_REMOTE" --max-depth 1 --min-age 14d --exclude "backup.log" --exclude "monthly/**" "${RCLONE_FLAGS[@]}" || true

  # Prune remote monthly/ archives beyond newest 12 per prefix (OPS-8)
  python3 - "$DB_CFG_REMOTE" "${RCLONE_FLAGS[*]}" << 'PYEOF' || true
import subprocess, sys
remote_base = sys.argv[1].rstrip("/")
flags = sys.argv[2].split() if len(sys.argv) > 2 and sys.argv[2] else []
out = subprocess.run(["rclone", "lsf", "--files-only", f"{remote_base}/monthly"], capture_output=True, text=True)
if out.returncode == 0:
    files = [ln.strip() for ln in out.stdout.splitlines() if ln.strip().endswith(".tar.gz")]
    for prefix in ("apps-db-", "stack-config-"):
        grp = sorted([f for f in files if f.startswith(prefix)], reverse=True)
        for old in grp[12:]:
            subprocess.run(["rclone", "deletefile", f"{remote_base}/monthly/{old}", *flags], check=False)
PYEOF

  # OPS-4: Only prune Drive ha-backups when local HA backup is fresh (<=36h), and NEVER below newest 5
  if [ "$HA_BACKUP_FRESH" = "true" ]; then
    python3 - "${RCLONE_FLAGS[*]}" "$BACKUP_REMOTE" << 'PYEOF' || true
import datetime, re, subprocess, sys
flags = sys.argv[1].split() if len(sys.argv) > 1 and sys.argv[1] else []
remote = sys.argv[2]
KEEP_MIN = 5
MAX_AGE_DAYS = 14
out = subprocess.run(["rclone", "lsf", "--files-only", f"{remote}/ha-backups"], capture_output=True, text=True)
if out.returncode != 0:
    raise SystemExit(0)
files = [ln.strip() for ln in out.stdout.splitlines() if ln.strip().endswith(".tar")]
def sort_key(name: str):
    m = re.search(r"(\d{4}-\d{2}-\d{2})_(\d{2}\.\d{2})", name)
    if m:
        return (m.group(1), m.group(2), name)
    return ("0000-00-00", "00.00", name)
files.sort(key=sort_key, reverse=True)
cutoff = datetime.datetime.now() - datetime.timedelta(days=MAX_AGE_DAYS)
for fn in files[KEEP_MIN:]:
    m = re.search(r"(\d{4}-\d{2}-\d{2})_(\d{2}\.\d{2})", fn)
    if m:
        try:
            dt = datetime.datetime.strptime(f"{m.group(1)}_{m.group(2)}", "%Y-%m-%d_%H.%M")
            if dt >= cutoff:
                continue
        except ValueError:
            continue
    subprocess.run(["rclone", "deletefile", f"{remote}/ha-backups/{fn}", *flags], check=False)
PYEOF
  else
    echo "  [WARN] Skipping Drive ha-backups prune: no local HA backup newer than 36h (count=$HA_BACKUP_COUNT, age_h=$HA_BACKUP_AGE_H)."
  fi
fi

echo "[5/5] Post-backup X2D USB janitor (runs only after verified local snapshots + fresh idle recheck)..."
if [ "$HAS_BAMBU" = "1" ] && [ -s "$BACKUP_DIR/apps-db-$DATE.tar.gz" ] && [ -s "$BACKUP_DIR/stack-config-$DATE.tar.gz" ]; then
  python3 - "$STACK_DIR" << 'PYEOF' || true
import ftplib, hashlib, json, os, pathlib, re, socket, ssl, sys, urllib.request

stack = pathlib.Path(sys.argv[1])
out_3mf = stack / "files/printed-3mf"
out_tl = stack / "files/timelapses"

env = {}
env_file = stack / ".env"
if env_file.exists():
    for line in env_file.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        env[k.strip()] = v.strip().strip('"').strip("'")

prefix = env.get("PRINTER_PREFIX", "x2d_00m00a000000000")
ha_tok = env.get("HA_TOKEN", "")
ha_url = os.environ.get("HA_URL", "http://127.0.0.1:8123")
if not ha_tok:
    print("  Janitor skipped: missing HA_TOKEN.")
    sys.exit(0)

try:
    req = urllib.request.Request(
        f"{ha_url}/api/states/sensor.{prefix}_print_status",
        headers={"Authorization": f"Bearer {ha_tok}"},
    )
    with urllib.request.urlopen(req, timeout=5) as resp:
        pstate = str(json.loads(resp.read()).get("state") or "").strip().lower()
except (OSError, ValueError) as exc:
    print(f"  Janitor skipped: HA state check failed ({exc}).")
    sys.exit(0)

if pstate not in ("idle", "finish", "failed", "offline"):
    print(f"  Janitor skipped: printer is active or ambiguous (state={pstate or 'unknown'}).")
    sys.exit(0)

host, access_code = "", ""
cfg_path = stack / "ha-config/.storage/core.config_entries"
if cfg_path.exists():
    try:
        for e in json.loads(cfg_path.read_text(encoding="utf-8")).get("data", {}).get("entries", []):
            if "bambu" in e.get("domain", "").lower():
                d = {**e.get("data", {}), **e.get("options", {})}
                host = d.get("host") or d.get("ip_address") or host
                access_code = d.get("access_code") or access_code
                if access_code:
                    break
    except (OSError, ValueError, TypeError):
        pass

if not access_code:
    sys.exit(0)

existing_3mf = set()
for p in out_3mf.rglob("*.3mf"):
    try:
        existing_3mf.add((p.name, p.stat().st_size))
    except OSError:
        pass

class ImplicitFTPS(ftplib.FTP_TLS):
    def connect(self, host="", port=990, timeout=-999, source_address=None):
        if host:
            self.host = host
        if port > 0:
            self.port = port
        if timeout != -999:
            self.timeout = timeout
        if source_address is not None:
            self.source_address = source_address
        self.sock = socket.create_connection((self.host, self.port), self.timeout, source_address=self.source_address)
        self.af = self.sock.family
        self.sock = self.context.wrap_socket(self.sock, server_hostname=self.host)
        self.file = self.sock.makefile("r", encoding=self.encoding)
        self.welcome = self.getresp()
        return self.welcome
    def ntransfercmd(self, cmd, rest=None):
        conn, size = ftplib.FTP.ntransfercmd(self, cmd, rest)
        if self._prot_p:
            conn = self.context.wrap_socket(conn, server_hostname=self.host, session=self.sock.session)
        return conn, size

ctx = ssl.create_default_context()
ctx.check_hostname = False
ctx.verify_mode = ssl.CERT_NONE
ftp = ImplicitFTPS(context=ctx)
pruned_tl, pruned_ipcam, pruned_cache, pruned_bytes = 0, 0, 0, 0
try:
    ftp.connect(host, 990, timeout=10)
    pin = (env.get("BAMBU_FTPS_CERT_SHA256") or os.environ.get("BAMBU_FTPS_CERT_SHA256") or "").strip().replace(":", "").lower()
    if pin:
        der = ftp.sock.getpeercert(binary_form=True) if ftp.sock else None
        if hashlib.sha256(der or b"").hexdigest() != pin:
            raise ssl.SSLError("Bambu FTPS certificate fingerprint mismatch")
    ftp.login("bblp", access_code)
    ftp.prot_p()

    # 1. Prune old /timelapse .mp4 files (keep newest 5, ONLY delete if size-verified on Pi)
    try:
        ftp.cwd("/timelapse")
        lines = []
        ftp.retrlines("LIST", lines.append)
        mp4s = []
        for line in lines:
            parts = line.split(None, 8)
            if len(parts) >= 9 and parts[8].strip().lower().endswith(".mp4"):
                fn = pathlib.Path(parts[8].strip()).name
                sz = int(parts[4]) if parts[4].isdigit() else 0
                if fn:
                    mp4s.append((fn, sz))
        mp4s.sort(key=lambda x: x[0])
        for fn, sz in mp4s[:-5]:
            local_f = out_tl / fn
            if local_f.exists() and local_f.stat().st_size > 0 and (sz == 0 or local_f.stat().st_size == sz):
                try:
                    ftp.delete(f"/timelapse/{fn}")
                    pruned_tl += 1
                    pruned_bytes += sz
                    try:
                        ftp.delete(f"/timelapse/{fn[:-4]}.jpg")
                    except ftplib.all_errors:
                        pass
                except ftplib.all_errors:
                    pass
    except ftplib.all_errors:
        pass

    # 2. Prune continuous /ipcam rolling recordings (keep newest 8 GiB on USB flash drive)
    try:
        ftp.cwd("/ipcam")
        ip_lines = []
        ftp.retrlines("LIST", ip_lines.append)
        ip_files = []
        for line in ip_lines:
            parts = line.split(None, 8)
            if len(parts) >= 9 and not line.startswith("d"):
                fn = pathlib.Path(parts[8].strip()).name
                sz = int(parts[4]) if parts[4].isdigit() else 0
                if fn and fn not in (".", ".."):
                    ip_files.append((fn, sz))
        ip_files.sort(key=lambda x: x[0], reverse=True)
        kept_bytes = 0
        IPCAM_KEEP_BYTES = 8 * 1024 * 1024 * 1024
        for fn, sz in ip_files:
            if kept_bytes + sz <= IPCAM_KEEP_BYTES:
                kept_bytes += sz
            else:
                try:
                    ftp.delete(f"/ipcam/{fn}")
                    pruned_ipcam += 1
                    pruned_bytes += sz
                except ftplib.all_errors:
                    pass
    except ftplib.all_errors:
        pass

    # 3. Prune old /cache .gcode.3mf files (keep newest 10, ONLY delete if archived in files/printed-3mf)
    try:
        ftp.cwd("/cache")
        c_lines = []
        ftp.retrlines("LIST", c_lines.append)
        c_files = []
        for line in c_lines:
            parts = line.split(None, 8)
            if len(parts) >= 9 and parts[8].strip().lower().endswith(".3mf"):
                fn = pathlib.Path(parts[8].strip()).name
                sz = int(parts[4]) if parts[4].isdigit() else 0
                if fn:
                    c_files.append((fn, sz))
        c_files.sort(key=lambda x: x[0])
        for fn, sz in c_files[:-10]:
            stripped = re.sub(r"^\d+-", "", fn)
            if (fn, sz) in existing_3mf or (stripped, sz) in existing_3mf:
                try:
                    ftp.delete(f"/cache/{fn}")
                    pruned_cache += 1
                    pruned_bytes += sz
                except ftplib.all_errors:
                    pass
    except ftplib.all_errors:
        pass

    if pruned_tl or pruned_ipcam or pruned_cache:
        print(f"  X2D USB janitor: pruned {pruned_tl} timelapses, {pruned_ipcam} ipcam clips, {pruned_cache} cached .3mf (~{pruned_bytes / 1048576:.1f} MB freed).")
except Exception as exc:
    print(f"  X2D USB janitor warning: {exc}")
finally:
    try:
        ftp.quit()
    except Exception:
        pass
PYEOF
fi

python3 - "$STACK_DIR" "$BACKUP_DIR/apps-db-$DATE.tar.gz" "$BACKUP_DIR/stack-config-$DATE.tar.gz" "$GDRIVE_OK" "$GDRIVE_ERR" "${HA_BACKUP_COUNT:-0}" "${HA_BACKUP_AGE_H:--1}" "${HA_BACKUP_FRESH:-false}" "${HARVEST_SKIPPED:-0}" "${HARVEST_WARN:-}" "${ALLOW_ROW_DROP:-0}" "${ENCRYPTED_UPLOAD:-false}" << 'PYEOF'
import contextlib, datetime, json, pathlib, sqlite3, sys, tarfile, tempfile, time
stack = pathlib.Path(sys.argv[1])
db_tar = pathlib.Path(sys.argv[2])
cfg_tar = pathlib.Path(sys.argv[3])
gdrive_ok = sys.argv[4].lower() == "true"
gdrive_err = sys.argv[5].strip().rstrip(";")
ha_cnt = int(sys.argv[6] or 0)
ha_age_h = float(sys.argv[7] if sys.argv[7] != "" else -1)
ha_fresh = sys.argv[8].lower() == "true"
harvest_skipped = int(sys.argv[9] or 0)
harvest_warn = sys.argv[10].strip()
allow_row_drop = sys.argv[11] == "1"
encrypted_upload = sys.argv[12].lower() == "true"

# Extract row counts from the new DB tarball for OPS-7 drop detection
db_row_counts = {}
if db_tar.is_file():
    try:
        with tempfile.TemporaryDirectory() as td:
            with tarfile.open(db_tar, "r:gz") as tf:
                for member, tbl, key in (
                    ("prints/prints.db", "prints", "prints"),
                    ("spoolman/spoolman.db", "spool", "spools"),
                ):
                    try:
                        info = tf.getmember(member)
                        out_f = pathlib.Path(td) / f"{key}.db"
                        with tf.extractfile(info) as src_f:
                            out_f.write_bytes(src_f.read())
                        with contextlib.closing(sqlite3.connect(f"file:{out_f}?mode=ro", uri=True)) as con:
                            db_row_counts[key] = int(con.execute(f'SELECT COUNT(*) FROM "{tbl}"').fetchone()[0])
                    except (KeyError, sqlite3.Error, OSError):
                        pass
    except (tarfile.TarError, OSError):
        pass

status_path = stack / "ha-config/.last_backup_status.json"
prev_counts = {}
if status_path.is_file():
    try:
        prev_counts = json.loads(status_path.read_text(encoding="utf-8")).get("db_row_counts") or {}
    except (OSError, ValueError):
        prev_counts = {}

row_drop_warn = ""
if not allow_row_drop:
    drops = []
    for k, cur in db_row_counts.items():
        prev = int(prev_counts.get(k) or 0)
        if prev > 0 and cur < prev * 0.95:
            drops.append(f"{k}: {prev}->{cur}")
    if drops:
        row_drop_warn = "; ".join(drops)

now = time.time()
issues = []
if not gdrive_ok:
    issues.append("Drive Error")
if not ha_fresh:
    issues.append("HA Backup Stale")
if row_drop_warn:
    issues.append("Row Count Drop")
status_str = "; ".join(issues) if issues else "OK"
status = {
    "status": status_str,
    "local_ok": True,
    "gdrive_ok": gdrive_ok,
    "gdrive_error": gdrive_err,
    "ha_backup_count": ha_cnt,
    "ha_backup_age_h": ha_age_h,
    "harvest_skipped": harvest_skipped,
    "harvest_warning": harvest_warn,
    "db_row_counts": db_row_counts,
    "row_drop_warning": row_drop_warn,
    "encrypted_upload": encrypted_upload,
    "ts": int(now),
    "last_run": datetime.datetime.now().strftime("%Y-%m-%d %H:%M"),
    "db_size_mb": round(db_tar.stat().st_size / 1048576, 2) if db_tar.exists() else 0.0,
    "config_size_kb": round(cfg_tar.stat().st_size / 1024, 1) if cfg_tar.exists() else 0.0,
}
tmp_st = stack / "ha-config/.last_backup_status.json.tmp"
tmp_st.write_text(json.dumps(status, indent=2) + chr(10), encoding="utf-8")
tmp_st.replace(stack / "ha-config/.last_backup_status.json")
PYEOF

if [ "$GDRIVE_OK" != "true" ]; then
  echo "[WARN] Off-site sync failed: $GDRIVE_ERR"
  NOTIFY_ARGS=(
    --urgent
    "Backup Warning: Off-site Sync Failed"
    "Local DB/config backups succeeded, but off-site sync failed (${GDRIVE_ERR}). Check backups/backup.log (often rclone shared OAuth rate limit)."
    "warning"
  )
  docker exec homeassistant python3 /config/notify_discord.py "${NOTIFY_ARGS[@]}" >/dev/null 2>&1 || true
fi

echo "Done!"
if [ -n "$BACKUP_REMOTE" ] && [ -f "$BACKUP_DIR/backup.log" ]; then
  cp "$BACKUP_DIR/backup.log" /tmp/backup-3dprints-log.snap
  rclone copyto /tmp/backup-3dprints-log.snap "$BACKUP_REMOTE/db-and-config-backups/backup.log" --tpslimit=2 >/dev/null 2>&1 || true
  rm -f /tmp/backup-3dprints-log.snap
fi
