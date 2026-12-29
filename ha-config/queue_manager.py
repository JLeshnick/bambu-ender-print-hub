#!/usr/bin/env python3
"""Persistent Print Queue manager for Bambu Hub (reads/writes /config/www/print_queue.json)."""
import contextlib, json, os, pathlib, sys, tempfile, time, urllib.error, urllib.request, uuid
try:
    import fcntl
except ImportError:  # Windows test runner fallback
    fcntl = None

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
CONFIG_DIR = pathlib.Path("/config") if pathlib.Path("/config/configuration.yaml").exists() else SCRIPT_DIR
WWW_DIR = CONFIG_DIR / "www"
QUEUE_FILE = WWW_DIR / "print_queue.json"


def _quarantine_corrupt_queue(exc):
    stamp = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
    backup = QUEUE_FILE.with_name(f"{QUEUE_FILE.stem}.corrupt-{stamp}{QUEUE_FILE.suffix}")
    idx = 1
    while backup.exists():
        idx += 1
        backup = QUEUE_FILE.with_name(f"{QUEUE_FILE.stem}.corrupt-{stamp}-{idx}{QUEUE_FILE.suffix}")
    try:
        QUEUE_FILE.replace(backup)
        print(f"[queue_manager] quarantined corrupt {QUEUE_FILE} -> {backup}: {exc}", file=sys.stderr)
    except OSError as mv_exc:
        print(f"[queue_manager] failed quarantining {QUEUE_FILE}: {mv_exc}", file=sys.stderr)


def _load_queue():
    if QUEUE_FILE.exists():
        raw = QUEUE_FILE.read_text(encoding="utf-8")  # OSError aborts mutation instead of wiping queue
        try:
            data = json.loads(raw)
            if isinstance(data, dict) and isinstance(data.get("items"), list):
                return data
            _quarantine_corrupt_queue(ValueError("unexpected queue JSON shape"))
        except ValueError as exc:
            _quarantine_corrupt_queue(exc)
    return {"updated_ms": int(time.time() * 1000), "items": []}


@contextlib.contextmanager
def _queue_lock():
    WWW_DIR.mkdir(parents=True, exist_ok=True)
    # Shared with vault/server.py `_queue_file_lock()` (QUEUE_LOCK_NAME); HA runs as
    # root and project-vault as uid 1000. Vault opens the lock O_RDONLY, so 0644 is enough.
    lock_path = WWW_DIR / ".print_queue.lock"
    with lock_path.open("a+", encoding="utf-8") as lfh:
        try:
            os.chmod(lock_path, 0o644)
        except OSError:
            pass
        if fcntl is not None:
            fcntl.flock(lfh.fileno(), fcntl.LOCK_EX)
        try:
            yield
        finally:
            if fcntl is not None:
                fcntl.flock(lfh.fileno(), fcntl.LOCK_UN)


def _save_queue(data):
    WWW_DIR.mkdir(parents=True, exist_ok=True)
    data["updated_ms"] = int(time.time() * 1000)
    payload = json.dumps(data, indent=2) + "\n"
    fd, tmp_name = tempfile.mkstemp(dir=WWW_DIR, prefix=".print_queue.", suffix=".tmp")
    try:
        os.fchmod(fd, 0o644)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(payload)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_name, QUEUE_FILE)
    except OSError:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def _refresh_ha_sensor():
    ha_tok = os.environ.get("HA_TOKEN", "")
    if not ha_tok:
        env_file = SCRIPT_DIR.parent / ".env"
        if env_file.exists():
            for line in env_file.read_text(encoding="utf-8").splitlines():
                if line.startswith("HA_TOKEN="):
                    ha_tok = line.split("=", 1)[1].strip().strip("'\"")
    if not ha_tok:
        return
    try:
        req = urllib.request.Request(
            "http://127.0.0.1:8123/api/services/homeassistant/update_entity",
            data=json.dumps({"entity_id": ["sensor.bambu_print_queue"]}).encode("utf-8"),
            method="POST",
            headers={"Authorization": f"Bearer {ha_tok}", "Content-Type": "application/json"},
        )
        urllib.request.urlopen(req, timeout=4).read()
    except (OSError, urllib.error.URLError, ValueError) as exc:
        print(f"[queue_manager] failed pinging HA queue sensor: {exc}", file=sys.stderr)


def main():
    action = (sys.argv[1] if len(sys.argv) > 1 else "list").strip().lower()
    raw_payload = sys.argv[2] if len(sys.argv) > 2 else "{}"
    try:
        payload = json.loads(raw_payload) if raw_payload else {}
    except ValueError as exc:
        print(f"[queue_manager] invalid JSON payload: {exc}", file=sys.stderr)
        payload = {}
    if not isinstance(payload, dict):
        print("[queue_manager] payload must be a JSON object", file=sys.stderr)
        payload = {}

    with _queue_lock():
        _run_action(action, payload)


def _normalize_priority(val) -> str:
    s = str(val or "").strip().lower()
    if s == "high":
        return "High"
    if s == "low":
        return "Low"
    return "Normal"


def _normalize_printer_id(val) -> str:
    s = str(val or "").strip().lower().replace("-", "_").replace(" ", "_")
    if s in ("ender", "ender_s1_plus", "ender3_s1_plus", "ender_3_s1_plus", "ender3s1plus", "s1", "s1+", "s1_plus", "s1plus"):
        return "ender_s1_plus"
    return "x2d"


def _run_action(action, payload):
    data = _load_queue()
    items = data["items"]

    if action in ("add", "restore"):
        name = str(payload.get("name") or "").strip()
        if not name:
            print(json.dumps({"ok": False, "error": "empty_name"}))
            return
        raw_sid = payload.get("spool_id")
        spool_id = None if raw_sid in (None, "") else raw_sid
        raw_src_pid = payload.get("source_print_id")
        source_print_id = None if raw_src_pid in (None, "") else raw_src_pid
        req_id = str(payload.get("id") or "").strip()
        existing_ids = {str(x.get("id") or "") for x in items}
        item_id = req_id if (req_id and req_id not in existing_ids and len(req_id) <= 32) else uuid.uuid4().hex[:8]
        st_raw = str(payload.get("status") or "queued").strip().lower()
        status_val = "done" if st_raw == "done" else "queued"
        try:
            created_ms = int(payload.get("created_ms") or int(time.time() * 1000))
        except (TypeError, ValueError):
            created_ms = int(time.time() * 1000)
        try:
            est_grams = round(float(payload.get("est_grams") or 0), 1)
        except (TypeError, ValueError):
            est_grams = 0.0
        item = {
            "id": item_id,
            "printer_id": _normalize_printer_id(payload.get("printer_id")),
            "name": name[:120],
            "priority": _normalize_priority(payload.get("priority")),
            "status": status_val,
            "material": str(payload.get("material") or "PLA").strip(),
            "filament": str(payload.get("filament") or "").strip(),
            "color": str(payload.get("color") or "#00AE42").strip(),
            "spool_id": spool_id,
            "nozzle": str(payload.get("nozzle") or "0.4mm").strip(),
            "est_grams": est_grams,
            "est_duration": str(payload.get("est_duration") or "").strip(),
            "notes": str(payload.get("notes") or "").strip()[:300],
            "cover_url": str(payload.get("cover_url") or "").strip(),
            "source_print_id": source_print_id,
            "created_ms": created_ms,
        }
        if item["status"] == "done":
            items.append(item)
        elif item["priority"] == "High":
            idx = 0
            while idx < len(items) and items[idx].get("status") == "queued" and items[idx].get("priority") == "High":
                idx += 1
            items.insert(idx, item)
        else:
            # Insert before completed items
            idx = len(items)
            for i, it in enumerate(items):
                if it.get("status") == "done":
                    idx = i
                    break
            items.insert(idx, item)
        _save_queue(data)
        _refresh_ha_sensor()
        print(json.dumps({"ok": True, "item": item}))
        return

    item_id = str(payload.get("id") or "").strip()
    if action == "move" and item_id:
        try:
            direction = -1 if int(payload.get("dir", -1)) < 0 else 1
        except (TypeError, ValueError):
            direction = -1
        raw_pf = str(payload.get("printer_id") or "").strip().lower()
        pf = _normalize_printer_id(raw_pf) if raw_pf and raw_pf != "all" else "all"
        idx = next((i for i, x in enumerate(items) if x.get("id") == item_id), -1)
        if idx != -1 and items[idx].get("status") != "done":
            j = idx + direction
            while 0 <= j < len(items):
                cand = items[j]
                if cand.get("status") != "done" and (pf == "all" or _normalize_printer_id(cand.get("printer_id")) == pf):
                    items[idx], items[j] = items[j], items[idx]
                    _save_queue(data)
                    _refresh_ha_sensor()
                    break
                j += direction
    elif action == "status" and item_id:
        new_st = "done" if str(payload.get("status") or "done").strip().lower() == "done" else "queued"
        for it in items:
            if it.get("id") == item_id:
                it["status"] = new_st
                it["updated_ms"] = int(time.time() * 1000)
                break
        # Keep done items at bottom
        items.sort(key=lambda x: 1 if x.get("status") == "done" else 0)
        data["items"] = items
        _save_queue(data)
        _refresh_ha_sensor()
    elif action == "delete" and item_id:
        data["items"] = [x for x in items if x.get("id") != item_id]
        _save_queue(data)
        _refresh_ha_sensor()
    elif action == "clear_done":
        raw_pf = str(payload.get("printer_id") or "").strip().lower()
        if raw_pf and raw_pf != "all":
            pf = _normalize_printer_id(raw_pf)
            data["items"] = [x for x in items if x.get("status") != "done" or _normalize_printer_id(x.get("printer_id")) != pf]
        else:
            data["items"] = [x for x in items if x.get("status") != "done"]
        _save_queue(data)
        _refresh_ha_sensor()
    elif action == "init":
        if not QUEUE_FILE.exists():
            _save_queue(data)

    queued = [x for x in data["items"] if x.get("status") != "done"]
    print(json.dumps({
        "queued_count": len(queued),
        "total_count": len(data["items"]),
        "next_job": queued[0]["name"] if queued else "Empty",
        "updated_ms": data["updated_ms"],
    }))


if __name__ == "__main__":
    main()
