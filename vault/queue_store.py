"""Atomic Print Queue persistence and mutation helpers for Project Vault."""
import json
import pathlib
import re
import sys
import time
import uuid

_SAFE_QUEUE_ID_RE = re.compile(r"^[A-Za-z0-9-]{1,32}$")


def normalize_queue_priority(val) -> str:
    s = str(val or "Normal").strip().lower()
    if s == "high":
        return "High"
    if s == "low":
        return "Low"
    return "Normal"


def normalize_queue_printer_id(val) -> str:
    s = str(val or "").strip().lower().replace("-", "_").replace(" ", "_")
    if s in ("ender", "ender_s1_plus", "ender3_s1_plus", "ender_3_s1_plus", "ender3s1plus", "s1", "s1+", "s1_plus", "s1plus"):
        return "ender_s1_plus"
    return "x2d"


def _quarantine_corrupt_file(path: pathlib.Path, exc: Exception) -> None:
    stamp = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
    backup = path.with_name(f"{path.stem}.corrupt-{stamp}{path.suffix}")
    idx = 1
    while backup.exists():
        idx += 1
        backup = path.with_name(f"{path.stem}.corrupt-{stamp}-{idx}{path.suffix}")
    try:
        path.replace(backup)
        sys.stderr.write(f"[vault] quarantined corrupt {path} -> {backup}: {exc}\n")
    except OSError as mv_exc:
        sys.stderr.write(f"[vault] failed quarantining {path}: {mv_exc}\n")


def load_queue_unlocked(q_path: pathlib.Path) -> dict:
    if q_path.exists():
        raw = q_path.read_text(encoding="utf-8")  # OSError propagates so callers never overwrite on read error
        try:
            d = json.loads(raw)
            if isinstance(d, dict) and isinstance(d.get("items"), list):
                return d
            _quarantine_corrupt_file(q_path, ValueError("unexpected queue JSON shape"))
        except ValueError as exc:
            _quarantine_corrupt_file(q_path, exc)
    return {"items": [], "updated_ms": 0}


def read_queue_data(www_dir: pathlib.Path, lock_ctx) -> dict:
    www_dir = pathlib.Path(www_dir)
    q_path = www_dir / "print_queue.json"
    with lock_ctx(www_dir):
        return load_queue_unlocked(q_path)


def mutate_queue_data(www_dir: pathlib.Path, lock_ctx, atomic_write, action: str, payload: dict) -> tuple[int, dict]:
    www_dir = pathlib.Path(www_dir)
    q_path = www_dir / "print_queue.json"
    act = str(action or "").strip().lower()
    if not isinstance(payload, dict):
        payload = {}

    with lock_ctx(www_dir):
        data = load_queue_unlocked(q_path)
        items = data["items"]

        if act in ("add", "restore"):
            name = str(payload.get("name") or "").strip()
            if not name:
                return 400, {"error": "Job name is required"}
            raw_sid = payload.get("spool_id")
            spool_id = None if raw_sid in (None, "") else raw_sid
            raw_src_pid = payload.get("source_print_id")
            source_print_id = None if raw_src_pid in (None, "") else raw_src_pid
            req_id = str(payload.get("id") or "").strip()
            existing_ids = {str(x.get("id") or "") for x in items}
            item_id = req_id if (_SAFE_QUEUE_ID_RE.match(req_id) and req_id not in existing_ids) else uuid.uuid4().hex[:8]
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
                "printer_id": normalize_queue_printer_id(payload.get("printer_id")),
                "name": name[:120],
                "priority": normalize_queue_priority(payload.get("priority")),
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
            raw_idx = payload.get("index") if act == "restore" else None
            inserted = False
            if raw_idx is not None:
                try:
                    req_idx = max(0, min(len(items), int(raw_idx)))
                    items.insert(req_idx, item)
                    inserted = True
                except (TypeError, ValueError):
                    inserted = False
            if not inserted:
                if item["status"] == "done":
                    items.append(item)
                elif item["priority"] == "High":
                    idx = 0
                    while idx < len(items) and items[idx].get("status") == "queued" and items[idx].get("priority") == "High":
                        idx += 1
                    items.insert(idx, item)
                else:
                    idx = len(items)
                    for i, it in enumerate(items):
                        if it.get("status") == "done":
                            idx = i
                            break
                    items.insert(idx, item)
            data["updated_ms"] = int(time.time() * 1000)
            atomic_write(q_path, json.dumps(data, indent=2))
            return 200, {"ok": True, "item": item, "queue": data}

        if act == "delete":
            tid = str(payload.get("id") or "")
            data["items"] = [x for x in items if str(x.get("id")) != tid]
            data["updated_ms"] = int(time.time() * 1000)
            atomic_write(q_path, json.dumps(data, indent=2))
            return 200, {"ok": True, "queue": data}

        if act == "status":
            tid = str(payload.get("id") or "")
            new_st = "done" if str(payload.get("status") or "done").strip().lower() == "done" else "queued"
            target = None
            for i, it in enumerate(items):
                if str(it.get("id")) == tid:
                    it["status"] = new_st
                    it["completed_ms"] = int(time.time() * 1000) if new_st == "done" else None
                    target = items.pop(i)
                    break
            if target is not None:
                if new_st == "done":
                    items.append(target)
                else:
                    items.insert(0, target)
            data["updated_ms"] = int(time.time() * 1000)
            atomic_write(q_path, json.dumps(data, indent=2))
            return 200, {"ok": True, "queue": data}

        if act == "move":
            tid = str(payload.get("id") or "")
            before_id = str(payload.get("before_id") or "").strip()
            after_id = str(payload.get("after_id") or "").strip()
            if before_id or after_id:
                anchor_id = before_id or after_id
                src_idx = next((k for k, x in enumerate(items) if str(x.get("id")) == tid), None)
                anc_idx = next((k for k, x in enumerate(items) if str(x.get("id")) == anchor_id), None)
                if src_idx is not None and anc_idx is not None and src_idx != anc_idx:
                    moving = items.pop(src_idx)
                    if src_idx < anc_idx:
                        anc_idx -= 1
                    dest_idx = anc_idx if before_id else anc_idx + 1
                    items.insert(dest_idx, moving)
            else:
                try:
                    direction = -1 if int(payload.get("dir") or -1) < 0 else 1
                except (TypeError, ValueError):
                    direction = -1
                raw_pf = str(payload.get("printer_id") or "").strip().lower()
                pf = normalize_queue_printer_id(raw_pf) if raw_pf and raw_pf != "all" else "all"
                for i, it in enumerate(items):
                    if str(it.get("id")) == tid:
                        if it.get("status") == "done":
                            break
                        j = i + direction
                        while 0 <= j < len(items):
                            cand = items[j]
                            if cand.get("status") != "done" and (pf == "all" or normalize_queue_printer_id(cand.get("printer_id")) == pf):
                                items[i], items[j] = items[j], items[i]
                                break
                            j += direction
                        break
            data["updated_ms"] = int(time.time() * 1000)
            atomic_write(q_path, json.dumps(data, indent=2))
            return 200, {"ok": True, "queue": data}

        if act == "clear_done":
            raw_pf = str(payload.get("printer_id") or "").strip().lower()
            if raw_pf and raw_pf != "all":
                pf = normalize_queue_printer_id(raw_pf)
                data["items"] = [x for x in items if x.get("status") != "done" or normalize_queue_printer_id(x.get("printer_id")) != pf]
            else:
                data["items"] = [x for x in items if x.get("status") != "done"]
            data["updated_ms"] = int(time.time() * 1000)
            atomic_write(q_path, json.dumps(data, indent=2))
            return 200, {"ok": True, "queue": data}

        return 400, {"error": f"Unsupported queue action: {act}"}
