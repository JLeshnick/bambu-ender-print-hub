# Notes for contributors and AI agents

Read `README.md` first for what the stack does and how it is installed.

## Rules

1. **Never commit secrets** (`.env`, HA tokens, webhooks, printer access codes) or real printer serials.
2. **Never restart Home Assistant while a print is running.** `project-vault` can be restarted at any time.
3. **Never rename `ha-bambulab` entity IDs.** SpoolmanSync and the loggers depend on them.
4. **Support all three installs:** Bambu only, Ender only, and both. Shell and Python read `PRINTERS` from `.env`; the dashboard reads `core/site-config.js`. Both are written by `setup.py`. Never hardcode an address or a prefix.
5. New files in `ha-config/` need a `!` line in `.gitignore`, or they are silently ignored.

## Where things are

Key files:
- `ha-config/log_print.py` — logs X2D prints to WAL-mode SQLite `files/db/prints.db` (`/data/db/prints.db`), saves cover PNG to `/config/www/snapshots/covers/<Id>.png`, caps RTSPS camera snapshot to 26s so HA's 60s `shell_command` kill timeout is never hit.
- `ha-config/log_ender_print.py` — logs Ender 3 S1 Plus outcomes (`ender:job:<id>`), start-of-print spool markers (`start`), Moonraker `auxiliary_data` `spool_ids`, pauses, history catch-up (`reconcile`), and Discord alerts into shared `prints.db`.
- `ha-config/stack_stats.py` — reads `/data/db/prints.db`, Spoolman (`tray_slots`, K-values, active spools), writes atomic `/config/www/print_timeline.json` (`prints` mode), and harvests `.mp4` timelapses via cron (`harvest` mode in `ops/crontab.txt`).
- `ha-config/queue_manager.py` — fallback Print Queue CLI and HA sensor publisher (`/config/www/print_queue.json`); `vault/queue_store.py` is the primary queue mutation backend.
- `ha-config/remote_triage.py` — 11E pause/HMS/watchdog Discord alerts with a live chamber frame + decoded HMS, and `print_pauses` open/close (`pause`/`resume`); `log_print.py` links pauses to the finished row.
- `vault/feeds.py`, `vault/queue_store.py`, `vault/spool_events.py` — modular stdlib Vault helpers for authenticated JSON feeds (`/api/timeline`, `/api/system/health`), `/api/health` DB readiness, atomic print queue CRUD (primary backend), and dual-printer Swap Log JSONL.
- `ha-config/www/bambu-hub-cards.js` + `ha-config/www/bambu-hub/` — modular ES suite (`core/`, `modal/`, `cards/`, `index.js`) with `deploy.sh` versioned `bambu-hub-dist/v<N>/` cache-busting (roll back with `./deploy.sh deploy-<tag>` or git history).
- `ha-config/www/bambu-hub/cards/printer-hub.js` — `custom:bambu-printer-hub-v4` rendered on the `Printer` tab; hosts the X2D (`ams-graphic.js`) and Ender S1+ (`ender-card.js`) cards and the `X2D | S1+` switcher.
- `ha-config/www/bambu-hub/cards/ams-graphic.js` — X2D live status, AMS/External spool visualization, and `camera-modal.js` / `screen-modal.js` launchers.
- `ha-config/www/bambu-hub/cards/ender-card.js` — Ender 3 S1 Plus live card, controls, and touchscreen modal.
- `ha-config/www/bambu-hub/core/preflight.js` — standalone pure Pre-Flight readiness helper (Bed/Door/Nozzles/AMS), unit-tested via `tests/js/preflight.test.mjs`; not currently imported by any card.
- `ha-config/www/bambu-hub/core/spool-shelf-shared.js` & `core/ender-state.js` — single unified Spool Shelf (shared by `printer-hub.js`, `ams-graphic.js`, `ender-card.js`) with cross-printer ownership move prompts + 4-state Ender power/readiness classifier (`Pi Offline` / `PSU Off` / `Ready|Printing|Paused` / `Fault`).
- `ha-config/www/bambu-hub/modal/print-modal-telemetry.js` — extracted telemetry curve renderer for `print-modal.js`.
- `ha-config/www/bambu-3d-viewer.js` + `ha-config/www/vendor/three/` — self-hosted Three.js `r170` + `fflate` `0.8.4` browser-GPU 3D & G-code viewer.
- `ha-config/dashboard-3d-printing.json` — canonical Lovelace dashboard config (keep `"show_icon_and_title": true` on all views).
- `ha-config/themes/bambu_dark.yaml` — `Bambu Studio Dark` theme (light + dark mode, crisp `4px` industrial styling).
- `deploy.sh <branch> --dev` — deploys an isolated `-dev` frontend copy (`ha-config/www/bambu-hub-dev/`) to the hidden `/3d-printing-dev` dashboard (`Bambu Hub (Dev)`) without touching `master` or restarting HA.
- `scripts/collect_pi_health.py` — 1-min cron collector (`* * * * *` in `ops/crontab.txt`) writing `ha-config/www/pi_health.json` and 5-min JSONL telemetry.
- `scripts/archive_diagnostics.py` & `scripts/debug-slice.py` — nightly 5:25 AM log archiver & time-slice debugger.
- `backup-3dprints.sh` — nightly 5:30 AM zero-downtime backup using online `sqlite3.backup()` + `rclone copy` to `BACKUP_REMOTE` when set.
- `setup.py` writes the per-install settings; `ops/bootstrap_ha.py` creates the dashboard on first install.
- `docs/SETUP.md` is the install guide. `tests/install/` follows it on a clean machine in CI and saves fresh screenshots as an artifact; update both together.
- `dev/showcase/` builds a demo install full of sample data and photographs it for the README (workflow "README screenshots", then `frame.py`).
- `dev/make_art.py` draws the printer illustrations; `dev/harness.html?printers=ender` previews the dashboard offline.

## Verify and deploy (`deploy.sh` + `verify-stack.sh`)

1. **Syntax + name check every modified file:**
   - Python: `python3 -m py_compile <file>` **and** `python3 -m ruff check --select F <file>` (`py_compile` only parses; it does not catch undefined names or missing imports)
   - Shell: `bash -n <file>`
   - JS: `node --check <file>` (when `node` is available)
   - JSON: `python3 -m json.tool <file> > /dev/null`
2. **Bumping frontend cache (`?v=N`):** HA serves `/local/` with `max-age=2678400` and caches `lovelace_resources` in memory. After editing `bambu-hub-cards.js`, bump `?v=N` via the HA WebSocket API (`lovelace/resources/update`) — editing `.storage/lovelace_resources` on disk alone does not take effect until HA restarts.
3. **Pushing dashboard JSON live (zero HA restart):** Push `ha-config/dashboard-3d-printing.json` via HA WebSocket `lovelace/config/save` with `url_path: "3d-printing"`.
4. **Restarting services:**
   - `project-vault` only (safe mid-print): `docker compose restart project-vault`
   - Full stack (idle printer only): `docker compose up -d`
5. **Run local CI & on-Pi verification (T1 + T2):**
   - Before every push: `make check` (runs Python compile, `bash -n`, JSON validation, and unit tests; catches CSS `@media` order regressions).
   - Safe anytime: `~/3dprint-stack/verify-stack.sh`
   - Idle printer only (toggles chamber light): `~/3dprint-stack/verify-stack.sh --with-camera`

## Known gotchas

### Bambu / MQTT / X2D
- **Bambu MQTT `ams_mapping` / `ams_index`:** Unmapped slots report `{"ams": 254, "tray": 0}` and external spool jobs report `ams_index: 255, tray_index: 0`. Always guard with `0 <= int(ams) < 16` before mapping `tray + 1` to an AMS 1 tray.
- **X2D dual-nozzle `slice_info.config`:** `<nozzle id="0" extruder_id="1"/>` is Left (`filament group_id="0"`), `<nozzle id="1" extruder_id="2"/>` is Right (`filament group_id="1"`).
- **`ha-bambulab` K-values:** `Features.K_VALUE` is disabled for `x2_printers`, so `k_value_left`, `k_value_right`, and `flow_rate_right` live as Spoolman filament extra fields.
- **Internal calibration jobs (`/usr/etc/print/`):** Hardware routines (`print_type: system`) retain stale `print_weight` from the prior print; `log_print.py` and `check_filament_mismatch.py` skip them.
- **Temperature units:** Dashboard labels come from `tempUnit` in `core/site-config.js`. They are labels, not conversions, so every temperature sensor in HA must use that unit.
- **Backup bloat:** Keep `ha-bambulab` `print_cache_count: 5`, `timelapse_cache_count: 5`, and mount timelapses/3MF caches under `/media/...` (outside `/config`).
- **`ha-bambulab` `total_usage` hours drift high** on pauses/failures (software estimate); `prints.db` duration totals track the X2D screen more closely.
- **Dual-printer spool ownership & `extra.active_tray`:** Match X2D trays by SpoolmanSync `extra.active_tray` before falling back to `location` substring. Cross-printer assignments (`/api/spoolman/assign`, `/api/ender/spool`) return `409 { can_move: true }` unless `move: true` is confirmed, and `allow_empty` never bypasses active-print guards.

### Home Assistant
- **HA 2026.12 `http:` config:** After first boot, HA stores `use_x_forwarded_for` and `trusted_proxies` (`127.0.0.1`, `::1`) in `/config/.storage/http`, ignoring `configuration.yaml`.
- **HA `/local/*` (`ha-config/www/`) is unauthenticated:** Home Assistant serves every file under `ha-config/www/` without auth. Never place secrets there, and prefer authenticated `project-vault` (`:8124`) endpoints for private data and interactive CRUD.
- **HA `shell_command` + Jinja runs without a shell:** When a `shell_command` contains `{{ ... }}`, HA `exec`s it directly (no `/bin/sh`), so `>` redirection is passed as a literal argument and silently writes nothing. Use `python3 -c "import pathlib, sys; pathlib.Path(...).write_text(...)"` instead (see `trigger_stack_deploy`).
- **Jinja `shell_command` quoting:** When passing JSON or free-text inside double-quoted `shell_command` arguments, escape `\` before `"` (`| replace('\\', '\\\\') | replace('"', '\\"')`) so `shlex.split` never breaks on embedded backslashes.
- **HA Markdown Jinja tables:** Never put a blank line between `{% for ... %}` and `| col |`.
- **Default dashboard / hide Overview (no restart):** HA WebSocket `frontend/set_system_data` (`key: "core"`, `default_panel: "3d-printing"`) + `frontend/update_panel` (`url_path: "lovelace"`, `show_in_sidebar: false`).
- **Recorder retention:** `purge_keep_days: 120` keeps raw states for 4 months; Long-Term Statistics keep hourly `min`/`mean`/`max` forever (used by the Telemetry card for >4-day spans).
- **`ha-config/*` is gitignored by default:** every new `/config/*.py` must get a `!ha-config/<name>.py` line in `.gitignore`, or it silently never reaches the Pi (`tests/test_behavior.py` asserts this for scripts referenced in `configuration.yaml`).

### Project Vault / SQLite
- **Docker stdin heredocs:** Always pass `-i` to `docker run` / `docker exec` when piping Python heredocs on stdin.
- **Never wrap a whole function in `try: ... except Exception: pass`.** Catch the specific operation that may fail, and log the rest to stderr (a broad swallow once hid a `NameError` in `collect_pi_health.py` for weeks).
- **`with sqlite3.connect(...) as con:` does not close the connection**; it only commits/rolls back. Use `contextlib.closing(sqlite3.connect(...))` when the handle must be released (e.g. before deleting the file).
- **SQLite WAL + read-only mounts:** Opening a WAL-mode database (`prints.db`) on a `:ro` Docker bind mount fails with `OperationalError` whenever SQLite needs to create or recover the `-shm` index. Keep the directory writable for `sqlite3.backup()` readers so WAL shared-memory locking works cleanly.
- **`prints.db` row order:** `stack_stats.py` reads `ORDER BY id ASC` (needed for cumulative `daily_history`), so the newest print is the **last** row.
- **Spool ID vs. Filament ID (`prints.db` schema v4+):** `ha-config/prints_schema.py` v4 maintains `prints.run_key` (`UNIQUE` when non-empty) and `print_spools(print_id, seq, spool_id, filament_id, filament_name, material, color_hex, slot_key, extruder, grams)`. Always match per-roll history (*Last Print*, Discord remaining weight) by physical `spool_id` before falling back to catalog `filament_id`, and never attribute legacy profile-only rows to unused rolls. Manual edits must only re-derive `print_spools` when `spool_id`/weight actually change, preserving per-row material/color/slot. Once at `user_version >= 4`, `stack_stats.py` skips reading `slicer_settings` text blobs on 60s polls.
- **`print_pauses` (schema v5):** a row is open while `end_reason = ''`; `remote_triage.py resume` closes it as `resumed`, and `log_print.py` closes still-open rows as `ended_paused` and links by `run_key`, then by `[started_at, finished_at]`. Pauses are interruptions, never failures, in stats.
- **Shared lock files across uids:** HA runs as root and `project-vault` as uid 1000. Locks shared between them (`.print_queue.lock`, `.print_timeline.lock`) must use the **same file name** in both processes, and Vault opens them `O_RDONLY|O_CREAT` (`_shared_flock`) so a root-owned `0644` lock never raises `PermissionError`.

### Frontend / Dashboard
- **Live Printer view uses `printer-hub.js`:** `dashboard-3d-printing.json` renders `custom:bambu-printer-hub-v4`, which builds the X2D (`ams-graphic.js` + `camera-modal.js` / `screen-modal.js`) and Ender (`ender-card.js`) cards inside it; `<bambu-printer-control-v4>` is retired/off-dashboard.
- **Dashboard 7-tab layout (`dashboard-3d-printing.json`):** Consolidated to 7 top-level tabs (`Printer`, `Queue`, `Print Log`, `Analytics`, `Telemetry`, `Spools` [Spoolman + AMS Sync toggle], `System` [+Reference + Freshness strip]). Keep `"show_icon_and_title": true` on all views.
- **Canvas DPR crash & HA `sections` layout:** Never read `canvas.getAttribute("height")` when scaling by `devicePixelRatio` (causes exponential `ResizeObserver` growth past Chrome's 32,767px GPU limit); keep logical height in `data-h`. Custom cards in HA `sections` views must return `{ columns: "full", rows: "auto", min_columns: 6 }` from `getGridOptions()`, and wide chart sections need `column_span: 2` inside `max_columns: 3`.
- **Custom element aliases:** Use unique subclasses when registering alias custom element tags.
- **CSS `@media` order:** put `@media` rules *after* base rules in card CSS, or source order overrides them.
- **`--dev` runs new JS against master's Vault + HA:** master Vault answers unknown routes `404 {"error": "Unknown (upload) route"}` (with a body), and master `queue_manager.py` only knows the pre-11A actions. Feature-detect via the 404 error text and degrade (see `updatePrintRecord`, `callQueueAction`, `savePauseReason`), and verify with `dev/harness.html?vault=master`. New HA entities (`input_boolean.x2d_bed_occupied`, 11E automations) must be optional in the UI.

### Ender 3 S1 Plus / Klipper
- **Moonraker v0.11+ `auxiliary_data` & Ender `PSU Off` state:** Live Moonraker stores job spool IDs under `job["auxiliary_data"]` (`provider == "spoolman"`, `name == "spool_ids"`). When the Ender PSU switch is off while `klipper-pi` stays powered, Klipper reports `printer_state: shutdown` (`Lost communication with MCU 'mcu'`) while `current_print_state` stays `complete` — `core/ender-state.js` classifies this as calm `psu_off` (never `IDLE · READY` and never a false global red alert).

### UI style
- Crisp and technical: 4px radii, tabular numbers, light and dark themes at parity. Use `openCustomSelectMenu`, never a native `<select>`.
