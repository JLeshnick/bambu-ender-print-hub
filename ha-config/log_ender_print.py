#!/usr/bin/env python3
"""Ender 3 S1 Plus (Klipper/Moonraker) print outcome & pause logger.

Writes directly into the shared WAL SQLite prints.db with printer_id='ender_s1_plus'
so X2D capture logic (log_print.py) stays completely untouched.

CLI modes:
  log_ender_print.py start [--dry-run]
  log_ender_print.py log [--status Success|Failed|Cancelled] [--dry-run] [--no-notify]
  log_ender_print.py reconcile [--limit 20] [--dry-run]
  log_ender_print.py pause [--reason "..."] [--dry-run]
  log_ender_print.py resume [--dry-run]
  log_ender_print.py alert --title "..." --body "..." [--level warning|error|info]

Moonraker URL resolves from --moonraker-url, $ENDER_MOONRAKER_URL, or .env ENDER_MOONRAKER_URL.
For offline testing, pass --moonraker-json <file> or --spoolman-json <file>.
"""
import argparse
import contextlib
import datetime
import hashlib
import json
import math
import os
import pathlib
import sqlite3
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from zoneinfo import ZoneInfo

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
CONFIG_DIR = pathlib.Path("/config") if pathlib.Path("/config/configuration.yaml").exists() else SCRIPT_DIR
COVERS_DIR = CONFIG_DIR / "www" / "snapshots" / "covers"
PRINTER_ID = "ender_s1_plus"
DEFAULT_SPOOLMAN_URL = "http://127.0.0.1:7912"
DEFAULT_HA_URL = "http://127.0.0.1:8123"
NORMAL_TERMINAL_STATES = {"completed", "complete", "cancelled", "canceled", "error"}
CRASH_TERMINAL_STATES = {"klippy_shutdown", "klippy_disconnect", "interrupted", "server_exit"}
TERMINAL_MOONRAKER_STATES = NORMAL_TERMINAL_STATES | CRASH_TERMINAL_STATES
DEFAULT_DENSITY_BY_MAT = {
    "PLA": 1.24,
    "PLA-CF": 1.29,
    "PETG": 1.27,
    "PETG-CF": 1.29,
    "ABS": 1.04,
    "ASA": 1.07,
    "TPU": 1.21,
    "PA": 1.14,
    "PA-CF": 1.20,
    "PC": 1.20,
}


def load_env() -> dict:
    env = dict(os.environ)
    for cand in (SCRIPT_DIR.parent / ".env", CONFIG_DIR / ".env"):
        if not cand.exists():
            continue
        try:
            for line in cand.read_text(encoding="utf-8").splitlines():
                s = line.strip()
                if not s or s.startswith("#") or "=" not in s:
                    continue
                k, v = s.split("=", 1)
                env.setdefault(k.strip(), v.strip().strip("'\""))
        except OSError:
            pass
    return env


def _db_path(env: dict) -> pathlib.Path:
    if env.get("PRINTS_DB_PATH"):
        return pathlib.Path(env["PRINTS_DB_PATH"])
    for cand in (pathlib.Path("/data/db/prints.db"), SCRIPT_DIR.parent / "files/db/prints.db"):
        if cand.parent.exists():
            return cand
    return SCRIPT_DIR.parent / "files/db/prints.db"


def _start_marker_path(env: dict) -> pathlib.Path:
    if env.get("ENDER_START_MARKER"):
        return pathlib.Path(env["ENDER_START_MARKER"])
    return CONFIG_DIR / ".ender_print_start.json"


def _load_prints_schema():
    if str(SCRIPT_DIR) not in sys.path:
        sys.path.insert(0, str(SCRIPT_DIR))
    import prints_schema
    return prints_schema


def _parse_dt_aware(raw: str, tz: ZoneInfo) -> datetime.datetime | None:
    s = str(raw or "").strip()
    if not s:
        return None
    try:
        dt = datetime.datetime.fromisoformat(s.replace(" ", "T"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=tz)
        return dt.astimezone(tz)
    except ValueError:
        return None


def _http_json(url: str, timeout: int = 8) -> dict:
    req = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": "BambuHub-Ender/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _http_bytes(url: str, timeout: int = 10) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "BambuHub-Ender/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def format_duration(total_seconds: float) -> str:
    sec = max(0, int(round(float(total_seconds or 0))))
    h, rem = divmod(sec, 3600)
    m = rem // 60
    if h > 0:
        return f"{h}h {m}m"
    if m > 0:
        return f"{m}m"
    return f"{sec}s"


def filament_mm_to_grams(
    length_mm: float,
    diameter_mm: float = 1.75,
    density_g_cm3: float = 1.24,
    material: str = "PLA",
) -> float:
    mm = float(length_mm or 0.0)
    if mm <= 0:
        return 0.0
    dens = float(density_g_cm3 or 0.0)
    if dens <= 0:
        dens = DEFAULT_DENSITY_BY_MAT.get(str(material or "").strip().upper(), 1.24)
    radius_cm = (float(diameter_mm or 1.75) / 2.0) / 10.0
    length_cm = mm / 10.0
    volume_cm3 = math.pi * (radius_cm ** 2) * length_cm
    return round(volume_cm3 * dens, 2)


def normalize_status(raw_status: str) -> str:
    s = str(raw_status or "").strip().lower()
    if s in ("complete", "completed", "success", "finish", "finished", "done"):
        return "Success"
    if s in ("cancelled", "canceled", "abort", "aborted"):
        return "Cancelled"
    return "Failed"


def build_run_key(filename: str, start_ts: float | int | str, job_id: str | None = None) -> str:
    jid = str(job_id or "").strip()
    if jid:
        try:
            st_num = int(round(float(start_ts)))
            if st_num > 0:
                return f"ender:job:{jid}:{st_num}"
        except (TypeError, ValueError):
            pass
        return f"ender:job:{jid}"
    clean_name = pathlib.Path(str(filename or "print")).name
    digest = hashlib.sha1(f"{clean_name}|{start_ts}".encode("utf-8")).hexdigest()[:16]
    return f"ender:{digest}"


def _clean_print_name(filename: str) -> str:
    base = pathlib.Path(str(filename or "Untitled Ender Print")).name
    for ext in (".gcode", ".gco", ".g"):
        if base.lower().endswith(ext):
            base = base[: -len(ext)]
            break
    return base.replace("_", " ").strip() or "Untitled Ender Print"


if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))
from spool_format import (  # noqa: E402
    estimate_spool_cost as _shared_estimate_spool_cost,
    format_filament_name as _shared_format_filament_name,
)


def _spool_display_name(spool: dict | None) -> str:
    if not spool:
        return ""
    fil = spool.get("filament") or {}
    return _shared_format_filament_name(fil)


def _estimate_spool_cost(spool: dict | None, grams: float) -> float:
    return _shared_estimate_spool_cost(spool, grams)


def _pick_history_job(jobs: list[dict], ps: dict, now_ts: float | None = None) -> dict:
    """Select the Moonraker history job matching current print_stats safely."""
    if not jobs:
        return {}
    now_ts = time.time() if now_ts is None else now_ts
    ps_filename = str((ps or {}).get("filename") or "").strip()
    ps_state = str((ps or {}).get("state") or "").strip().lower()
    want_terminal = ps_state in TERMINAL_MOONRAKER_STATES or ps_state in ("standby", "")

    if ps_filename:
        same_file = [j for j in jobs if isinstance(j, dict) and str(j.get("filename") or "").strip() == ps_filename]
        if same_file:
            newest = max(same_file, key=lambda j: float(j.get("start_time") or j.get("end_time") or 0.0))
            newest_st = str(newest.get("status") or "").strip().lower()
            if want_terminal and newest_st != "in_progress":
                return newest
            if want_terminal:
                term = [j for j in same_file if str(j.get("status") or "").strip().lower() in TERMINAL_MOONRAKER_STATES]
                if term:
                    return max(term, key=lambda j: float(j.get("start_time") or j.get("end_time") or 0.0))
            return newest
        return {}

    # Empty print_stats.filename (e.g. SDCARD_RESET_FILE): only accept a very recently ended job
    newest = max((j for j in jobs if isinstance(j, dict)), key=lambda j: float(j.get("end_time") or j.get("start_time") or 0.0), default={})
    if not newest:
        return {}
    end_t = float(newest.get("end_time") or 0.0)
    if end_t > 0 and abs(now_ts - end_t) <= 300:
        return newest
    return {}


def _is_recent_terminal_job(job: dict, now_ts: float, max_age_s: float = 180.0) -> bool:
    if not job:
        return False
    st = str(job.get("status") or "").strip().lower()
    if st not in TERMINAL_MOONRAKER_STATES:
        return False
    end_t = float(job.get("end_time") or 0.0)
    return end_t > 0 and abs(now_ts - end_t) <= max_age_s


def _read_start_marker(filename: str, job_id: str, env: dict, job_start_ts: float | None = None):
    mp = _start_marker_path(env)
    if not mp.exists():
        return None
    try:
        data = json.loads(mp.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            return None
        ts = float(data.get("ts") or 0.0)
        if ts and (time.time() - ts) > 48 * 3600:
            return None
        m_jid = str(data.get("job_id") or "").strip()
        m_file = str(data.get("filename") or "").strip()
        if job_id and m_jid and m_jid == job_id:
            return data.get("spool_id")
        if filename and m_file and m_file == filename:
            # END-19: if both job IDs are known and differ, require marker ts close to job start_time
            if job_id and m_jid and m_jid != job_id:
                if job_start_ts is not None and ts and abs(ts - float(job_start_ts)) <= 300.0:
                    return data.get("spool_id")
                return None
            return data.get("spool_id")
    except (OSError, ValueError, TypeError):
        return None
    return None


def record_start_marker(snapshot: dict, env: dict) -> dict:
    ps = ((snapshot or {}).get("status") or {}).get("print_stats") or {}
    hist = (snapshot or {}).get("history_job") or {}
    filename = str(ps.get("filename") or hist.get("filename") or "").strip()
    job_id = str(hist.get("job_id") or "").strip()
    payload = {
        "filename": filename,
        "job_id": job_id,
        "spool_id": (snapshot or {}).get("spool_id"),
        "ts": time.time(),
    }
    mp = _start_marker_path(env)
    mp.parent.mkdir(parents=True, exist_ok=True)
    mp.write_text(json.dumps(payload), encoding="utf-8")
    return payload


def fetch_moonraker_snapshot(
    moonraker_url: str,
    override_file: str | None = None,
    wait_for_history: bool = False,
) -> dict:
    if override_file:
        return json.loads(pathlib.Path(override_file).read_text(encoding="utf-8"))
    base = moonraker_url.rstrip("/")
    query = (
        f"{base}/printer/objects/query"
        "?print_stats&virtual_sdcard&extruder&heater_bed&spoolman&display_status"
    )
    status = _http_json(query, timeout=8).get("result", {}).get("status", {})
    spool_id = None
    try:
        sp = _http_json(f"{base}/server/spoolman/spool_id", timeout=5)
        spool_id = (sp.get("result") or {}).get("spool_id")
    except (OSError, urllib.error.URLError, ValueError):
        spool_id = (status.get("spoolman") or {}).get("spool_id")

    ps = status.get("print_stats") or {}
    jobs = []
    history_job = {}
    attempts = 4 if wait_for_history else 1
    for idx in range(attempts):
        try:
            hist = _http_json(f"{base}/server/history/list?limit=20", timeout=5)
            jobs = [j for j in ((hist.get("result") or {}).get("jobs") or []) if isinstance(j, dict)]
        except (OSError, urllib.error.URLError, ValueError):
            jobs = []
        now_ts = time.time()
        history_job = _pick_history_job(jobs, ps, now_ts)
        if not wait_for_history or _is_recent_terminal_job(history_job, now_ts):
            break
        if idx < attempts - 1:
            time.sleep(0.5)

    filename = str(ps.get("filename") or history_job.get("filename") or "").strip()
    meta = {}
    if filename:
        try:
            q_name = urllib.parse.quote(filename, safe="")
            meta = _http_json(f"{base}/server/files/metadata?filename={q_name}", timeout=5).get("result", {})
        except (OSError, urllib.error.URLError, ValueError):
            meta = {}
    if not meta and isinstance(history_job.get("metadata"), dict):
        meta = dict(history_job["metadata"])
    return {
        "status": status,
        "spool_id": spool_id,
        "metadata": meta,
        "history_job": history_job,
        "history_jobs": jobs,
        "base_url": base,
    }


def fetch_spoolman_spool(spoolman_url: str, spool_id, override_file: str | None = None) -> dict | None:
    if override_file:
        raw = json.loads(pathlib.Path(override_file).read_text(encoding="utf-8"))
        return raw if isinstance(raw, dict) and raw else None
    if spool_id in (None, "", 0, "0"):
        return None
    try:
        return _http_json(f"{spoolman_url.rstrip('/')}/api/v1/spool/{int(spool_id)}", timeout=6)
    except (OSError, urllib.error.URLError, ValueError):
        return None


def _thumbnail_candidate_paths(filename: str, rel_path: str) -> list[str]:
    rel = str(rel_path or "").lstrip("/")
    if not rel:
        return []
    out = []
    if filename:
        parent = pathlib.PurePosixPath(str(filename).lstrip("/")).parent
        if str(parent) not in ("", ".") and not rel.startswith(f"{parent}/"):
            out.append(f"{parent}/{rel}")
    out.append(rel)
    return out


def _save_thumbnail_cover(snapshot: dict, print_id: int, covers_dir: pathlib.Path = COVERS_DIR) -> str:
    meta = snapshot.get("metadata") or {}
    thumbs = meta.get("thumbnails") or []
    base = str(snapshot.get("base_url") or "").rstrip("/")
    if not thumbs or not base:
        return ""
    best = max((t for t in thumbs if t.get("relative_path")), key=lambda t: int(t.get("width") or 0), default=None)
    if not best:
        return ""
    ps = (snapshot.get("status") or {}).get("print_stats") or {}
    hist = snapshot.get("history_job") or {}
    filename = str(ps.get("filename") or hist.get("filename") or meta.get("filename") or "")
    for cand in _thumbnail_candidate_paths(filename, best["relative_path"]):
        try:
            raw = _http_bytes(f"{base}/server/files/gcodes/{urllib.parse.quote(cand, safe='/')}", timeout=8)
            if not raw:
                continue
            covers_dir.mkdir(parents=True, exist_ok=True)
            out = covers_dir / f"{print_id}.png"
            out.write_bytes(raw)
            return out.name
        except (OSError, urllib.error.URLError, ValueError):
            continue
    return ""


def _extract_history_spool_ids(job: dict) -> list[int]:
    """Extract all valid positive Spoolman spool IDs from a Moonraker history job in order."""
    out: list[int] = []
    if not isinstance(job, dict):
        return out
    direct = job.get("spool_id")
    if direct not in (None, "", 0, "0"):
        try:
            iv = int(direct)
            if iv > 0 and iv not in out:
                out.append(iv)
        except (TypeError, ValueError):
            pass
    aux = job.get("auxiliary_data")
    if isinstance(aux, list):
        for entry in aux:
            if not isinstance(entry, dict):
                continue
            prov = str(entry.get("provider") or "").strip().lower()
            name = str(entry.get("name") or "").strip().lower()
            if prov == "spoolman" or name in ("spool_ids", "spool_id"):
                val = entry.get("value")
                vals = val if isinstance(val, (list, tuple)) else [val]
                for item in vals:
                    if item in (None, "", 0, "0"):
                        continue
                    try:
                        iv = int(item)
                        if iv > 0 and iv not in out:
                            out.append(iv)
                    except (TypeError, ValueError):
                        continue
    return out


def _extract_history_spool_id(job: dict):
    """Extract active Spoolman spool_id from a Moonraker history job.

    Moonraker v0.11+ stores spool IDs under job["auxiliary_data"] as
    {"provider": "spoolman", "name": "spool_ids", "value": [25]}, while older
    fixtures/wrappers may set a top-level "spool_id" key.
    """
    if not isinstance(job, dict):
        return None
    direct = job.get("spool_id")
    if direct not in (None, "", 0, "0"):
        try:
            iv = int(direct)
            if iv > 0:
                return iv
        except (TypeError, ValueError):
            pass
    aux = job.get("auxiliary_data")
    if isinstance(aux, list):
        for entry in aux:
            if not isinstance(entry, dict):
                continue
            prov = str(entry.get("provider") or "").strip().lower()
            name = str(entry.get("name") or "").strip().lower()
            if prov == "spoolman" or name in ("spool_ids", "spool_id"):
                val = entry.get("value")
                vals = val if isinstance(val, (list, tuple)) else [val]
                for item in vals:
                    if item in (None, "", 0, "0"):
                        continue
                    try:
                        iv = int(item)
                        if iv > 0:
                            return iv
                    except (TypeError, ValueError):
                        continue
    return None


def _resolve_snapshot_spool_id(snapshot: dict, env: dict, allow_live_fallback: bool = True):
    ps = (snapshot.get("status") or {}).get("print_stats") or {}
    hist = snapshot.get("history_job") or {}
    ps_filename = str(ps.get("filename") or "").strip()
    hist_filename = str(hist.get("filename") or "").strip()
    use_hist = bool(hist_filename and (not ps_filename or ps_filename == hist_filename))
    filename = ps_filename or (hist_filename if use_hist else "")
    job_id = str(hist.get("job_id") or "").strip() if use_hist else ""

    hist_sid = _extract_history_spool_id(hist) if use_hist else None
    if hist_sid not in (None, "", 0, "0"):
        return hist_sid
    job_st = hist.get("start_time") if use_hist else None
    marker_sid = _read_start_marker(filename, job_id, env, job_start_ts=job_st)
    if marker_sid not in (None, "", 0, "0"):
        return marker_sid
    if allow_live_fallback:
        return snapshot.get("spool_id")
    return None


def _legacy_run_key_for_snapshot(snapshot: dict, rec: dict, env: dict) -> str:
    tz = ZoneInfo(env.get("TZ", "America/Chicago"))
    ps = (snapshot.get("status") or {}).get("print_stats") or {}
    hist = snapshot.get("history_job") or {}
    meta = snapshot.get("metadata") or {}
    ps_filename = str(ps.get("filename") or "").strip()
    hist_filename = str(hist.get("filename") or "").strip()
    use_hist = bool(hist_filename and (not ps_filename or ps_filename == hist_filename))
    filename = ps_filename or (hist_filename if use_hist else "") or str(meta.get("filename") or "ender_print.gcode")
    start_ts = (hist.get("start_time") if use_hist else None) or meta.get("print_start_time")
    if start_ts:
        return build_run_key(filename, start_ts)
    dt_start = _parse_dt_aware(rec.get("started_at", ""), tz)
    if dt_start:
        return build_run_key(filename, dt_start.strftime("%Y-%m-%d %H:%M"))
    return ""


def _build_record(snapshot: dict, spool: dict | None, status_override: str | None, env: dict) -> tuple[dict, list[dict]]:
    tz = ZoneInfo(env.get("TZ", "America/Chicago"))
    now = datetime.datetime.now(tz)
    ps = (snapshot.get("status") or {}).get("print_stats") or {}
    hist = snapshot.get("history_job") or {}
    meta = snapshot.get("metadata") or {}
    if not meta and isinstance(hist.get("metadata"), dict):
        meta = dict(hist["metadata"])
    info = ps.get("info") or {}

    ps_filename = str(ps.get("filename") or "").strip()
    hist_filename = str(hist.get("filename") or "").strip()
    use_hist = bool(hist_filename and (not ps_filename or ps_filename == hist_filename))
    filename = ps_filename or (hist_filename if use_hist else "") or str(meta.get("filename") or "ender_print.gcode")
    print_name = _clean_print_name(filename)
    final_status = normalize_status(status_override or ps.get("state") or (hist.get("status") if use_hist else "") or "complete")

    print_dur_s = float(ps.get("print_duration") or (hist.get("print_duration") if use_hist else 0.0) or 0.0)
    total_wall_s = float(ps.get("total_duration") or (hist.get("total_duration") if use_hist else 0.0) or 0.0)
    total_dur_s = print_dur_s or total_wall_s
    if total_dur_s <= 0 and final_status == "Success":
        total_dur_s = float(meta.get("estimated_time") or 0.0)
    wall_for_start = total_wall_s or total_dur_s

    start_ts = (hist.get("start_time") if use_hist else None) or meta.get("print_start_time")
    if start_ts:
        dt_start = datetime.datetime.fromtimestamp(float(start_ts), tz)
    else:
        dt_start = now - datetime.timedelta(seconds=max(0.0, wall_for_start))
    end_ts = hist.get("end_time") if (use_hist and hist.get("end_time")) else None
    dt_end = datetime.datetime.fromtimestamp(float(end_ts), tz) if end_ts else now
    if dt_end < dt_start:
        dt_end = now

    fil_info = (spool or {}).get("filament") or {}
    mat = str(fil_info.get("material") or meta.get("filament_type") or "PLA").strip().upper()
    if ";" in mat:
        mat = mat.split(";", 1)[0].strip() or "PLA"
    density = float(fil_info.get("density") or 0.0)
    diameter = float(fil_info.get("diameter") or 1.75)

    fil_used_mm = float(ps.get("filament_used") or 0.0)
    if fil_used_mm <= 0 and use_hist and hist.get("filament_used") is not None:
        fil_used_mm = float(hist.get("filament_used") or 0.0)
    grams = filament_mm_to_grams(fil_used_mm, diameter_mm=diameter, density_g_cm3=density, material=mat)
    # Never copy 100% planned slicer weight onto a 0 mm cancelled/failed job
    if grams <= 0 and fil_used_mm <= 0 and final_status == "Success" and meta.get("filament_weight_total"):
        grams = round(float(meta["filament_weight_total"]), 2)
    cost = _estimate_spool_cost(spool, grams)
    fil_name = _spool_display_name(spool) or str(meta.get("filament_name") or mat)
    hist_sids = _extract_history_spool_ids(hist) if use_hist else []
    if len(hist_sids) > 1:
        spool_id = hist_sids[0]
        spool_id_str = ", ".join(str(x) for x in hist_sids)
    else:
        spool_id = (spool or {}).get("id") if spool else snapshot.get("spool_id")
        spool_id_str = str(spool_id) if spool_id not in (None, "", 0, "0") else ""
    fil_id_str = str(fil_info.get("id")) if fil_info.get("id") not in (None, "") else ""
    color_hex = str(fil_info.get("color_hex") or "").strip().lstrip("#")
    color_css = f"#{color_hex.upper()}" if len(color_hex) in (3, 6) else ""

    nozzle_dia = meta.get("nozzle_diameter") or 0.4
    nozzle_str = f"Ender S1+ {nozzle_dia}mm"
    job_id = str(hist.get("job_id") or "").strip() if use_hist else ""
    run_key = build_run_key(filename, start_ts or dt_start.strftime("%Y-%m-%d %H:%M"), job_id=job_id)

    slicer_lines = []
    if meta.get("slicer"):
        slicer_lines.append(f"Slicer: {meta['slicer']} {meta.get('slicer_version') or ''}".strip())
    if meta.get("layer_height"):
        slicer_lines.append(f"Layer Height: {meta['layer_height']}mm")
    if info.get("total_layer") or meta.get("layer_count"):
        slicer_lines.append(f"Layers: {info.get('current_layer') or 0}/{info.get('total_layer') or meta.get('layer_count')}")
    if meta.get("first_layer_extr_temp"):
        slicer_lines.append(f"Nozzle Temp: {meta['first_layer_extr_temp']}C")
    if meta.get("first_layer_bed_temp"):
        slicer_lines.append(f"Bed Temp: {meta['first_layer_bed_temp']}C")

    raw_tel = json.dumps({
        "printer_id": PRINTER_ID,
        "filename": filename,
        "job_id": job_id,
        "print_stats": ps,
        "spool_id": spool_id_str,
    }, separators=(",", ":"))

    stamp = now.isoformat(timespec="seconds")
    rec = {
        "printer_id": PRINTER_ID,
        "print_name": print_name,
        "status": final_status,
        "started_at": dt_start.isoformat(timespec="seconds"),
        "finished_at": dt_end.isoformat(timespec="seconds"),
        "duration": format_duration(total_dur_s),
        "filament": fil_name,
        "filament_id": fil_id_str,
        "spool_id": spool_id_str,
        "filament_weight_g": grams,
        "filament_cost": cost,
        "bed_type": str(meta.get("bed_type") or "PEI"),
        "left_nozzle": nozzle_str,
        "right_nozzle": "",
        "left_weight_g": grams,
        "right_weight_g": 0.0,
        "left_k_value": "",
        "right_k_value": "",
        "tags": "",
        "notes": (f"Needs review: mid-print spool swap ({spool_id_str}); gram split estimated" if len(hist_sids) > 1 else ""),
        "slicer_settings": "\n".join(slicer_lines),
        "raw_telemetry": raw_tel,
        "cover_file": "",
        "snapshot_file": "",
        "run_key": run_key,
        "created_at": stamp,
        "updated_at": stamp,
    }
    spool_rows = []
    if len(hist_sids) > 1:
        split_g = round(grams / len(hist_sids), 2)
        for idx_s, s_int in enumerate(hist_sids):
            g_part = split_g if idx_s < len(hist_sids) - 1 else round(max(0.0, grams - split_g * (len(hist_sids) - 1)), 2)
            spool_rows.append({
                "seq": idx_s,
                "spool_id": int(s_int),
                "filament_id": int(fil_id_str) if (idx_s == 0 and fil_id_str.isdigit()) else None,
                "filament_name": fil_name if idx_s == 0 else f"Spool #{s_int}",
                "material": mat,
                "color_hex": color_css if idx_s == 0 else "",
                "slot_key": "ender_spool",
                "extruder": "left",
                "grams": g_part,
            })
    elif grams > 0 or spool_id_str:
        spool_rows.append({
            "seq": 0,
            "spool_id": int(spool_id) if spool_id_str.isdigit() else None,
            "filament_id": int(fil_id_str) if fil_id_str.isdigit() else None,
            "filament_name": fil_name,
            "material": mat,
            "color_hex": color_css,
            "slot_key": "ender_spool",
            "extruder": "left",
            "grams": grams,
        })
    return rec, spool_rows


def insert_ender_print(
    db_path: pathlib.Path,
    rec: dict,
    spool_rows: list[dict],
    tz_name: str = "America/Chicago",
    legacy_run_key: str = "",
) -> tuple[int, bool]:
    """Insert print row idempotently by run_key (or legacy SHA1 run_key); returns (print_id, inserted_bool)."""
    ps = _load_prints_schema()
    tz = ZoneInfo(tz_name or "America/Chicago")
    db_path.parent.mkdir(parents=True, exist_ok=True)
    with contextlib.closing(sqlite3.connect(str(db_path), timeout=30)) as conn:
        ps.ensure_schema(conn)
        existing = conn.execute("SELECT id FROM prints WHERE run_key = ?", (rec["run_key"],)).fetchone()
        # END-5: accept a legacy bare ender:job:<id> match ONLY if started_at is within 5 min
        if not existing and rec.get("run_key", "").startswith("ender:job:") and rec["run_key"].count(":") >= 3:
            bare_rk = ":".join(rec["run_key"].split(":")[:3])
            cand = conn.execute("SELECT id, started_at FROM prints WHERE run_key = ? LIMIT 1", (bare_rk,)).fetchone()
            if cand:
                c_dt = _parse_dt_aware(cand[1], tz)
                r_dt = _parse_dt_aware(rec.get("started_at", ""), tz)
                if c_dt and r_dt and abs((c_dt - r_dt).total_seconds()) <= 300.0:
                    existing = (cand[0],)
        if not existing and legacy_run_key and legacy_run_key != rec["run_key"]:
            existing = conn.execute("SELECT id FROM prints WHERE run_key = ?", (legacy_run_key,)).fetchone()
        if existing:
            return int(existing[0]), False
        with conn:
            inst_hw = ps.resolve_installed_hardware(conn, PRINTER_ID)
            plate_id = inst_hw["plate"][0] if "plate" in inst_hw else None
            bed_val = inst_hw["plate"][1] if "plate" in inst_hw else rec["bed_type"]
            noz_id = inst_hw["nozzle"][0] if "nozzle" in inst_hw else None
            noz_val = inst_hw["nozzle"][1] if "nozzle" in inst_hw else rec["left_nozzle"]
            rec["bed_type"] = bed_val
            rec["left_nozzle"] = noz_val
            cur = conn.execute(
                """
                INSERT INTO prints (
                    printer_id, print_name, status, started_at, finished_at, duration,
                    filament, filament_id, spool_id, filament_weight_g, filament_cost,
                    bed_type, left_nozzle, right_nozzle, left_weight_g, right_weight_g,
                    left_k_value, right_k_value, tags, notes, slicer_settings, raw_telemetry,
                    cover_file, snapshot_file, run_key, created_at, updated_at,
                    plate_id, left_nozzle_id
                ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                """,
                (
                    rec["printer_id"], rec["print_name"], rec["status"], rec["started_at"], rec["finished_at"],
                    rec["duration"], rec["filament"], rec["filament_id"], rec["spool_id"],
                    rec["filament_weight_g"], rec["filament_cost"], bed_val, noz_val,
                    rec["right_nozzle"], rec["left_weight_g"], rec["right_weight_g"], rec["left_k_value"],
                    rec["right_k_value"], rec["tags"], rec["notes"], rec["slicer_settings"], rec["raw_telemetry"],
                    rec["cover_file"], rec["snapshot_file"], rec["run_key"], rec["created_at"], rec["updated_at"],
                    plate_id, noz_id,
                ),
            )
            pid = int(cur.lastrowid)
            if spool_rows:
                conn.executemany(
                    """
                    INSERT INTO print_spools (
                        print_id, seq, spool_id, filament_id, filament_name,
                        material, color_hex, slot_key, extruder, grams
                    ) VALUES (?,?,?,?,?,?,?,?,?,?)
                    """,
                    [
                        (
                            pid, s["seq"], s["spool_id"], s["filament_id"], s["filament_name"],
                            s["material"], s["color_hex"], s["slot_key"], s["extruder"], s["grams"],
                        )
                        for s in spool_rows
                    ],
                )
            # 1. END-6: Close open Ender pauses ONLY when matching this print's run_key or [start, finish] window
            fin_dt = _parse_dt_aware(rec["finished_at"], tz)
            st_dt_win = _parse_dt_aware(rec["started_at"], tz)
            match_rks = {k for k in (rec.get("run_key"), legacy_run_key) if k}
            open_rows = conn.execute(
                "SELECT id, paused_at, run_key FROM print_pauses "
                "WHERE printer_id = ? AND (resumed_at = '' OR resumed_at IS NULL)",
                (PRINTER_ID,),
            ).fetchall()
            for p_id, p_at, p_rk in open_rows:
                p_dt = _parse_dt_aware(p_at, tz)
                rk_match = bool(p_rk and p_rk in match_rks)
                win_match = bool(
                    st_dt_win and fin_dt and p_dt
                    and (st_dt_win.timestamp() - 30.0) <= p_dt.timestamp() <= (fin_dt.timestamp() + 60.0)
                )
                if not (rk_match or win_match):
                    continue
                paused_s = round(max(0.0, (fin_dt - p_dt).total_seconds()), 1) if (fin_dt and p_dt) else 0.0
                conn.execute(
                    "UPDATE print_pauses "
                    "SET print_id = ?, resumed_at = ?, paused_s = ?, end_reason = 'ended_paused', updated_at = ? "
                    "WHERE id = ?",
                    (pid, rec["finished_at"], paused_s, rec["updated_at"], int(p_id)),
                )
            # 2. Link unlinked (including resumed) Ender pauses by run_key, legacy_run_key, or [started_at, finished_at] window
            rk_list = [k for k in (rec.get("run_key"), legacy_run_key) if k]
            for rk in rk_list:
                conn.execute(
                    "UPDATE print_pauses SET print_id = ?, updated_at = ? "
                    "WHERE printer_id = ? AND print_id IS NULL AND run_key = ?",
                    (pid, rec["updated_at"], PRINTER_ID, rk),
                )
            st_dt = _parse_dt_aware(rec["started_at"], tz)
            if st_dt and fin_dt:
                s_ts = st_dt.timestamp() - 30.0
                e_ts = fin_dt.timestamp() + 60.0
                for p_id, p_at in conn.execute(
                    "SELECT id, paused_at FROM print_pauses WHERE printer_id = ? AND print_id IS NULL",
                    (PRINTER_ID,),
                ).fetchall():
                    p_dt = _parse_dt_aware(p_at, tz)
                    if p_dt and s_ts <= p_dt.timestamp() <= e_ts:
                        conn.execute(
                            "UPDATE print_pauses SET print_id = ?, updated_at = ? WHERE id = ?",
                            (pid, rec["updated_at"], int(p_id)),
                        )
        return pid, True


def log_pause(db_path: pathlib.Path, action: str, snapshot: dict | None = None, reason: str = "", env: dict | None = None) -> dict:
    env = env or load_env()
    tz = ZoneInfo(env.get("TZ", "America/Chicago"))
    now = datetime.datetime.now(tz)
    stamp = now.isoformat(timespec="seconds")
    ps = _load_prints_schema()
    ps_obj = ((snapshot or {}).get("status") or {}).get("print_stats") or {}
    ds_obj = ((snapshot or {}).get("status") or {}).get("display_status") or {}
    meta_obj = (snapshot or {}).get("metadata") or {}
    hist_obj = (snapshot or {}).get("history_job") or {}
    info = ps_obj.get("info") or {}
    filename = str(ps_obj.get("filename") or hist_obj.get("filename") or "")
    task = _clean_print_name(filename) if filename else ""
    start_ts = hist_obj.get("start_time") or meta_obj.get("print_start_time")
    job_id = str(hist_obj.get("job_id") or "").strip()
    run_key = build_run_key(filename, start_ts, job_id=job_id) if (job_id or (filename and start_ts)) else ""
    pct = round(float(ds_obj.get("progress") or 0.0) * 100.0, 1) if ds_obj else None
    spool_id = (snapshot or {}).get("spool_id")
    sid_val = int(spool_id) if str(spool_id or "").isdigit() else None

    with contextlib.closing(sqlite3.connect(str(db_path), timeout=30)) as conn:
        ps.ensure_schema(conn)
        with conn:
            if action == "pause":
                open_rows = conn.execute(
                    "SELECT id, run_key, task_name FROM print_pauses WHERE printer_id = ? AND (resumed_at = '' OR resumed_at IS NULL) "
                    "ORDER BY id DESC",
                    (PRINTER_ID,),
                ).fetchall()
                for o_id, o_rk, o_task in open_rows:
                    same_job = (run_key and o_rk == run_key) or (not run_key and not o_rk and o_task == task)
                    if same_job:
                        return {"ok": True, "action": "pause", "pause_id": int(o_id), "already_open": True}
                    conn.execute(
                        "UPDATE print_pauses SET resumed_at = ?, paused_s = 0.0, end_reason = 'abandoned', updated_at = ? WHERE id = ?",
                        (stamp, stamp, int(o_id)),
                    )
                cur = conn.execute(
                    """
                    INSERT INTO print_pauses (
                        printer_id, run_key, task_name, paused_at, progress_pct, layer, total_layers,
                        active_tray, spool_id, reason, created_at, updated_at
                    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
                    """,
                    (
                        PRINTER_ID, run_key, task, stamp, pct,
                        info.get("current_layer"), info.get("total_layer"),
                        "ender_spool", sid_val, str(reason or ""), stamp, stamp,
                    ),
                )
                return {"ok": True, "action": "pause", "pause_id": int(cur.lastrowid)}
            row = conn.execute(
                "SELECT id, paused_at FROM print_pauses WHERE printer_id = ? AND (resumed_at = '' OR resumed_at IS NULL) "
                "ORDER BY id DESC LIMIT 1",
                (PRINTER_ID,),
            ).fetchone()
            if not row:
                return {"ok": True, "action": "resume", "closed": False}
            pid, p_at = row
            paused_s = 0.0
            dt_p = _parse_dt_aware(p_at, tz)
            if dt_p:
                paused_s = max(0.0, (now - dt_p).total_seconds())
            conn.execute(
                "UPDATE print_pauses SET resumed_at = ?, paused_s = ?, end_reason = 'resumed', updated_at = ? WHERE id = ?",
                (stamp, round(paused_s, 1), stamp, pid),
            )
            return {"ok": True, "action": "resume", "closed": True, "pause_id": int(pid), "paused_s": round(paused_s, 1)}


def _refresh_ha_sensors(env: dict) -> bool:
    """Trigger immediate HA refresh of print log + Spoolman sensors so UI updates without waiting for poll."""
    tok = str(env.get("HA_TOKEN") or "").strip()
    if not tok:
        return False
    ha_url = str(env.get("HA_URL") or DEFAULT_HA_URL).strip().rstrip("/")
    body = json.dumps({"entity_id": ["sensor.x2d_print_log_stats", "sensor.spoolman_inventory_stats"]}).encode("utf-8")
    req = urllib.request.Request(
        f"{ha_url}/api/services/homeassistant/update_entity",
        data=body,
        headers={
            "Authorization": f"Bearer {tok}",
            "Content-Type": "application/json",
            "User-Agent": "BambuHub-Ender/1.0",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            return 200 <= resp.status < 300
    except (OSError, urllib.error.URLError, ValueError) as exc:
        print(f"[log_ender_print] HA sensor refresh skipped: {exc}", file=sys.stderr)
        return False


def _send_discord(title: str, body: str, level: str = "info") -> tuple[bool, str]:
    try:
        if str(SCRIPT_DIR) not in sys.path:
            sys.path.insert(0, str(SCRIPT_DIR))
        import notify_discord
        if str(level or "").strip().lower() in ("error", "warning"):
            ok, info = notify_discord.send_urgent_alert(title, body, level=level, printer_label="Ender 3 S1 Plus")
        else:
            ok, info = notify_discord.send_alert(f"[Ender S1+] {title}", body, level)
        if not ok:
            print(f"[log_ender_print] discord alert failed: {info}", file=sys.stderr)
        return bool(ok), str(info)
    except Exception as exc:
        print(f"[log_ender_print] discord alert skipped: {exc}", file=sys.stderr)
        return False, str(exc)


def _format_ender_spool_remaining(spool: dict | None, spool_id) -> str:
    if not spool:
        return ""
    sid = spool.get("id") or spool_id
    rem = spool.get("remaining_weight")
    if rem is None:
        return f"#{sid}" if sid else ""
    try:
        return f"#{sid}: {float(rem):.0f}g left"
    except (TypeError, ValueError):
        return f"#{sid}" if sid else ""


def _send_ender_print_discord(rec: dict, pid: int, cover_path: pathlib.Path | None, spool: dict | None) -> tuple[bool, str]:
    try:
        if str(SCRIPT_DIR) not in sys.path:
            sys.path.insert(0, str(SCRIPT_DIR))
        import notify_discord
        notif_rec = {
            "printer_id": PRINTER_ID,
            "Print Name": rec["print_name"],
            "Status": rec["status"],
            "Duration": rec["duration"],
            "Filament Weight (g)": rec["filament_weight_g"],
            "Filament Cost ($)": rec["filament_cost"],
            "Bed Type": rec["bed_type"],
            "Filament": rec["filament"],
            "Filament ID": rec["filament_id"],
            "Left Nozzle": rec["left_nozzle"],
            "Left Weight (g)": rec["left_weight_g"],
            "Right Nozzle": "",
            "Right Weight (g)": 0.0,
        }
        rem_str = _format_ender_spool_remaining(spool, rec.get("spool_id"))
        ok, info = notify_discord.send_print_notification(
            notif_rec,
            snapshot_path=cover_path if (cover_path and cover_path.exists()) else None,
            spool_remaining_str=rem_str,
            print_id=pid,
            printer_label="Ender 3 S1 Plus",
        )
        if not ok:
            print(f"[log_ender_print] discord print notify failed: {info}", file=sys.stderr)
        return bool(ok), str(info)
    except Exception as exc:
        print(f"[log_ender_print] discord print notify skipped: {exc}", file=sys.stderr)
        return False, str(exc)


def _job_to_snapshot(job: dict, base_url: str, env: dict, live_spool_id=None) -> dict:
    filename = str(job.get("filename") or "").strip()
    meta = dict(job.get("metadata") or {}) if isinstance(job.get("metadata"), dict) else {}
    if not meta and filename and base_url:
        try:
            q_name = urllib.parse.quote(filename, safe="")
            meta = _http_json(f"{base_url.rstrip('/')}/server/files/metadata?filename={q_name}", timeout=5).get("result", {})
        except (OSError, urllib.error.URLError, ValueError):
            meta = {}
    job_id = str(job.get("job_id") or "").strip()
    sid = _extract_history_spool_id(job)
    if sid in (None, "", 0, "0"):
        sid = _read_start_marker(filename, job_id, env)
    if sid in (None, "", 0, "0"):
        sid = live_spool_id
    return {
        "status": {
            "print_stats": {
                "filename": filename,
                "state": str(job.get("status") or ""),
                "print_duration": float(job.get("print_duration") or 0.0),
                "total_duration": float(job.get("total_duration") or 0.0),
                "filament_used": float(job.get("filament_used") or 0.0),
            }
        },
        "spool_id": sid,
        "metadata": meta,
        "history_job": job,
        "base_url": base_url.rstrip("/"),
    }


def reconcile_history_jobs(
    db_path: pathlib.Path,
    jobs: list[dict],
    base_url: str,
    spoolman_url: str,
    env: dict,
    spoolman_json: str | None = None,
    dry_run: bool = False,
    exclude_job_ids: set[str] | None = None,
    active_filename: str = "",
    active_state: str = "",
) -> list[dict]:
    """Backfill missed terminal Moonraker history jobs idempotently without Discord spam."""
    excl = exclude_job_ids or set()
    ordered = sorted(
        (j for j in (jobs or []) if isinstance(j, dict) and str(j.get("status") or "").strip().lower() in TERMINAL_MOONRAKER_STATES),
        key=lambda j: float(j.get("start_time") or j.get("end_time") or 0.0),
    )
    results = []
    for job in ordered:
        jid = str(job.get("job_id") or "").strip()
        if jid and jid in excl:
            continue
        j_stat = str(job.get("status") or "").strip().lower()
        j_file = str(job.get("filename") or "").strip()
        if j_stat == "server_exit" and active_state in ("printing", "paused") and j_file and j_file == active_filename:
            continue
        snap = _job_to_snapshot(job, base_url, env, live_spool_id=None)
        sid = _resolve_snapshot_spool_id(snap, env, allow_live_fallback=False)
        spool = fetch_spoolman_spool(spoolman_url, sid, spoolman_json)
        rec, spool_rows = _build_record(snap, spool, None, env)
        legacy_rk = _legacy_run_key_for_snapshot(snap, rec, env)
        if dry_run:
            results.append({"job_id": jid, "run_key": rec["run_key"], "status": rec["status"], "dry_run": True})
            continue
        pid, inserted = insert_ender_print(
            db_path, rec, spool_rows, tz_name=env.get("TZ", "America/Chicago"), legacy_run_key=legacy_rk
        )
        if inserted:
            cover = _save_thumbnail_cover(snap, pid)
            if cover:
                with contextlib.closing(sqlite3.connect(str(db_path), timeout=30)) as conn:
                    with conn:
                        conn.execute("UPDATE prints SET cover_file = ? WHERE id = ?", (cover, pid))
        results.append({"job_id": jid, "id": pid, "inserted": inserted, "status": rec["status"]})
    return results


def main(argv: list[str] | None = None) -> int:
    env = load_env()
    parser = argparse.ArgumentParser(description="Ender 3 S1 Plus print/pause logger")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_start = sub.add_parser("start")
    p_start.add_argument("--moonraker-url", default=env.get("ENDER_MOONRAKER_URL", ""))
    p_start.add_argument("--moonraker-json", default=None)
    p_start.add_argument("--dry-run", action="store_true")

    p_log = sub.add_parser("log")
    p_log.add_argument("--status", default=None)
    p_log.add_argument("--moonraker-url", default=env.get("ENDER_MOONRAKER_URL", ""))
    p_log.add_argument("--spoolman-url", default=env.get("SPOOLMAN_URL", DEFAULT_SPOOLMAN_URL))
    p_log.add_argument("--moonraker-json", default=None)
    p_log.add_argument("--spoolman-json", default=None)
    p_log.add_argument("--dry-run", action="store_true")
    p_log.add_argument("--no-notify", action="store_true")

    p_rec = sub.add_parser("reconcile")
    p_rec.add_argument("--limit", type=int, default=20)
    p_rec.add_argument("--moonraker-url", default=env.get("ENDER_MOONRAKER_URL", ""))
    p_rec.add_argument("--spoolman-url", default=env.get("SPOOLMAN_URL", DEFAULT_SPOOLMAN_URL))
    p_rec.add_argument("--moonraker-json", default=None)
    p_rec.add_argument("--spoolman-json", default=None)
    p_rec.add_argument("--dry-run", action="store_true")

    p_pause = sub.add_parser("pause")
    p_pause.add_argument("--reason", default="")
    p_pause.add_argument("--moonraker-url", default=env.get("ENDER_MOONRAKER_URL", ""))
    p_pause.add_argument("--moonraker-json", default=None)
    p_pause.add_argument("--dry-run", action="store_true")

    p_res = sub.add_parser("resume")
    p_res.add_argument("--dry-run", action="store_true")

    p_al = sub.add_parser("alert")
    p_al.add_argument("--title", required=True)
    p_al.add_argument("--body", required=True)
    p_al.add_argument("--level", default="warning")

    args = parser.parse_args(argv)
    db_path = _db_path(env)

    if args.cmd == "alert":
        ok, info = _send_discord(args.title, args.body, args.level)
        print(json.dumps({"ok": ok, "info": info}))
        return 0 if ok else 1

    if args.cmd == "start":
        snap = {}
        if args.moonraker_json or args.moonraker_url:
            snap = fetch_moonraker_snapshot(args.moonraker_url, args.moonraker_json)
        if args.dry_run:
            print(json.dumps({"ok": True, "dry_run": True, "action": "start"}))
            return 0
        marker = record_start_marker(snap, env)
        print(json.dumps({"ok": True, "action": "start", "marker": marker}))
        return 0

    if args.cmd == "pause":
        snap = {}
        if args.moonraker_json or args.moonraker_url:
            snap = fetch_moonraker_snapshot(args.moonraker_url, args.moonraker_json)
        if args.dry_run:
            print(json.dumps({"ok": True, "dry_run": True, "action": "pause"}))
            return 0
        print(json.dumps(log_pause(db_path, "pause", snap, args.reason, env)))
        return 0

    if args.cmd == "resume":
        if args.dry_run:
            print(json.dumps({"ok": True, "dry_run": True, "action": "resume"}))
            return 0
        print(json.dumps(log_pause(db_path, "resume", None, "", env)))
        return 0

    if not args.moonraker_json and not args.moonraker_url:
        print(json.dumps({"ok": False, "error": "missing_moonraker_url"}))
        return 1

    if args.cmd == "reconcile":
        if args.moonraker_json:
            raw = json.loads(pathlib.Path(args.moonraker_json).read_text(encoding="utf-8"))
            jobs = raw.get("history_jobs") or (raw.get("result") or {}).get("jobs") or []
            base_url = str(raw.get("base_url") or "")
        else:
            base_url = args.moonraker_url.rstrip("/")
            hist = _http_json(f"{base_url}/server/history/list?limit={max(1, int(args.limit))}", timeout=8)
            jobs = (hist.get("result") or {}).get("jobs") or []
        act_fn, act_st = "", ""
        if not args.moonraker_json and base_url:
            try:
                q = _http_json(f"{base_url}/printer/objects/query?print_stats", timeout=4)
                ps_live = ((q.get("result") or {}).get("status") or {}).get("print_stats") or {}
                act_fn = str(ps_live.get("filename") or "").strip()
                act_st = str(ps_live.get("state") or "").strip().lower()
            except (OSError, urllib.error.URLError, ValueError):
                pass
        res = reconcile_history_jobs(
            db_path, jobs, base_url, args.spoolman_url, env,
            spoolman_json=args.spoolman_json, dry_run=args.dry_run,
            active_filename=act_fn, active_state=act_st,
        )
        if not args.dry_run and any(r.get("inserted") for r in res):
            _refresh_ha_sensors(env)
        print(json.dumps({"ok": True, "reconciled": res}))
        return 0

    snap = fetch_moonraker_snapshot(args.moonraker_url, args.moonraker_json, wait_for_history=not args.moonraker_json)
    hist_cur = snap.get("history_job") or {}
    ps_cur = ((snap.get("status") or {}).get("print_stats") or {})
    cur_h_st = str(hist_cur.get("status") or "").strip().lower()
    cur_p_st = str(ps_cur.get("state") or "").strip().lower()
    if cur_h_st == "in_progress" or (not cur_h_st and cur_p_st in ("printing", "paused")):
        ended_cands = [
            j for j in (snap.get("history_jobs") or [])
            if isinstance(j, dict) and str(j.get("status") or "").strip().lower() in TERMINAL_MOONRAKER_STATES
        ]
        if not ended_cands:
            print(json.dumps({"ok": True, "inserted": False, "skipped": "in_progress"}))
            return 0
        newest_ended = max(ended_cands, key=lambda j: float(j.get("end_time") or j.get("start_time") or 0.0))
        snap = dict(
            _job_to_snapshot(newest_ended, str(snap.get("base_url") or ""), env, live_spool_id=snap.get("spool_id")),
            history_jobs=snap.get("history_jobs") or [],
        )
    eff_spool_id = _resolve_snapshot_spool_id(snap, env, allow_live_fallback=True)
    if eff_spool_id not in (None, "", 0, "0"):
        snap = dict(snap, spool_id=eff_spool_id)
    spool = fetch_spoolman_spool(args.spoolman_url, snap.get("spool_id"), args.spoolman_json)
    rec, spool_rows = _build_record(snap, spool, args.status, env)
    legacy_rk = _legacy_run_key_for_snapshot(snap, rec, env)

    if args.dry_run:
        print(json.dumps({"ok": True, "dry_run": True, "record": rec, "spool_rows": spool_rows}, indent=2))
        return 0

    pid, inserted = insert_ender_print(
        db_path, rec, spool_rows, tz_name=env.get("TZ", "America/Chicago"), legacy_run_key=legacy_rk
    )
    cover_path = None
    if inserted:
        cover = _save_thumbnail_cover(snap, pid)
        if cover:
            cover_path = COVERS_DIR / cover
            with contextlib.closing(sqlite3.connect(str(db_path), timeout=30)) as conn:
                with conn:
                    conn.execute("UPDATE prints SET cover_file = ? WHERE id = ?", (cover, pid))
        if not args.no_notify:
            _send_ender_print_discord(rec, pid, cover_path, spool)

    cur_jid = str(((snap.get("history_job") or {}).get("job_id") or "")).strip()
    reconciled = []
    if snap.get("history_jobs"):
        reconciled = reconcile_history_jobs(
            db_path,
            snap.get("history_jobs") or [],
            str(snap.get("base_url") or ""),
            args.spoolman_url,
            env,
            spoolman_json=args.spoolman_json,
            dry_run=False,
            exclude_job_ids={cur_jid} if cur_jid else None,
        )

    if inserted or any(r.get("inserted") for r in reconciled):
        _refresh_ha_sensors(env)

    print(json.dumps({
        "ok": True,
        "id": pid,
        "inserted": inserted,
        "printer_id": PRINTER_ID,
        "status": rec["status"],
        "reconciled_count": sum(1 for r in reconciled if r.get("inserted")),
    }))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
