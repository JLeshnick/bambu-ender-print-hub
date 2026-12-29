"""Swap Log JSONL persistence and print_spools session enrichment."""
import contextlib
import datetime
import json
import pathlib
import sqlite3

SLOT_LABELS = {
    "tray_1": "AMS Tray 1",
    "tray_2": "AMS Tray 2",
    "tray_3": "AMS Tray 3",
    "tray_4": "AMS Tray 4",
    "external_2": "Right Aux (Ext 2)",
    "ender_spool": "Ender S1+",
}


def spool_display_label(sp: dict | None, spool_id: int | None = None) -> str:
    if isinstance(sp, dict):
        if sp.get("label"):
            return str(sp["label"])
        fil = sp.get("filament") or {}
        vendor = str((fil.get("vendor") or {}).get("name") or "").strip()
        name = str(fil.get("name") or "").strip()
        if vendor and name and not name.lower().startswith(vendor.lower()):
            return f"{vendor} {name}"
        if name:
            return name
    return f"Spool #{spool_id}" if spool_id else ""


def log_spool_event(
    events_file: pathlib.Path,
    action: str,
    spool_id: int,
    label: str = "",
    slot_key: str = "",
    detail: str = "",
    prev_spool_id: int | None = None,
) -> None:
    try:
        events_file.parent.mkdir(parents=True, exist_ok=True)
        ev = {
            "ts": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
            "action": action,
            "spool_id": int(spool_id),
            "label": label,
            "slot_key": slot_key,
            "slot_label": SLOT_LABELS.get(slot_key, slot_key) if slot_key else "",
        }
        if detail:
            ev["detail"] = str(detail)
        if prev_spool_id is not None and int(prev_spool_id) > 0:
            ev["prev_spool_id"] = int(prev_spool_id)
        with open(events_file, "a", encoding="utf-8") as fh:
            fh.write(json.dumps(ev) + chr(10))
    except Exception as exc:
        print(f"[vault] failed to log spool event: {exc}", flush=True)


def read_spool_events(events_file: pathlib.Path, prints_db_path: pathlib.Path, limit: int = 50) -> list[dict]:
    if not events_file.is_file():
        return []
    out = []
    for line in events_file.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            out.append(json.loads(line))
        except Exception:
            continue
    try:
        ps_rows = []
        if prints_db_path.is_file():
            with contextlib.closing(sqlite3.connect(str(prints_db_path), timeout=5)) as con:
                ps_rows = con.execute(
                    "SELECT ps.spool_id, p.started_at, ps.grams "
                    "FROM print_spools ps JOIN prints p ON p.id = ps.print_id "
                    "WHERE ps.spool_id != '' AND p.started_at != '' AND ps.grams > 0"
                ).fetchall()

        def _to_epoch(raw: str) -> float | None:
            try:
                return datetime.datetime.fromisoformat(str(raw).strip().replace("Z", "+00:00").replace(" ", "T")).timestamp()
            except Exception:
                return None

        by_sid: dict[int, list[tuple[float, float]]] = {}
        for sid_s, started_s, grams in ps_rows:
            ep = _to_epoch(started_s)
            if ep is None:
                continue
            try:
                by_sid.setdefault(int(sid_s), []).append((ep, float(grams or 0)))
            except Exception:
                continue

        last_load_ts: dict[int, float] = {}
        for ev in out:
            sid = ev.get("spool_id")
            if not isinstance(sid, int):
                continue
            ep = _to_epoch(ev.get("ts") or "")
            if ep is None:
                continue
            if ev.get("action") == "loaded":
                last_load_ts[sid] = ep
            elif ev.get("action") == "unloaded":
                t0 = last_load_ts.get(sid)
                if t0 is not None and ep >= t0:
                    used = sum(g for (pt_ep, g) in by_sid.get(sid, ()) if t0 - 300 <= pt_ep <= ep + 300)
                    if used > 0:
                        ev["used_g"] = round(used, 1)
                last_load_ts.pop(sid, None)
    except Exception:
        pass
    out.reverse()
    return out[:limit]
