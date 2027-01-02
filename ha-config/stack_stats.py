#!/usr/bin/env python3
"""Lightweight stats fetcher for Home Assistant command_line sensors (SQLite Prints, Spoolman, Backup)."""
import sqlite3
import contextlib, datetime, json, os, pathlib, re, shutil, sys, tempfile, time, urllib.error, urllib.request
try:
    import fcntl
except ImportError:  # Windows test runner fallback
    fcntl = None
from zoneinfo import ZoneInfo

CONFIG_DIR = pathlib.Path("/config") if pathlib.Path("/config/configuration.yaml").exists() else pathlib.Path(__file__).resolve().parent
STATE_DIR = (
    pathlib.Path(os.environ["STATE_DIR"])
    if os.environ.get("STATE_DIR")
    else (pathlib.Path("/data/state") if pathlib.Path("/data/state").exists() else pathlib.Path(__file__).resolve().parent.parent / "files/state")
)


def load_env():
    env = dict(os.environ)
    for cand in (CONFIG_DIR / ".env", pathlib.Path(__file__).resolve().parent.parent / ".env"):
        if cand.exists():
            try:
                for line in cand.read_text(encoding="utf-8").splitlines():
                    line = line.strip()
                    if line and not line.startswith("#") and "=" in line:
                        k, v = line.split("=", 1)
                        env.setdefault(k.strip(), v.strip().strip("'\""))
            except OSError as exc:
                print(f"[stack_stats] failed reading {cand}: {exc}", file=sys.stderr)
    return env


def parse_duration_mins(dur):
    if not dur:
        return 0.0
    h = re.search(r"(\d+)\s*h", str(dur))
    m = re.search(r"(\d+)\s*m", str(dur))
    s = re.search(r"(\d+)\s*s", str(dur))
    return (int(h.group(1)) * 60 if h else 0) + (int(m.group(1)) if m else 0) + (int(s.group(1)) / 60.0 if s else 0)


def fmt_mins(mins):
    mins = int(round(mins))
    h, m = divmod(max(0, mins), 60)
    return f"{h}h {m}m" if h else f"{m}m"


def to_local_dt(raw, tz):
    if not raw:
        return None
    s = str(raw).strip().replace(" ", "T")
    try:
        dt = datetime.datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=datetime.timezone.utc)
        return dt.astimezone(tz)
    except ValueError:
        return None


def _clean_hex_list(raw):
    if not raw:
        return []
    out = []
    for part in str(raw).split(","):
        s = part.strip().lstrip("#")
        if len(s) == 8:
            s = s[:6]
        if len(s) == 6 and all(c in "0123456789ABCDEFabcdef" for c in s):
            h = f"#{s.upper()}"
            if h not in out:
                out.append(h)
    return out


def _clean_hex(raw):
    lst = _clean_hex_list(raw)
    return lst[0] if lst else ""


def _bar_visible_color(hex_color, fallback="#3B82F6"):
    c = _clean_hex(hex_color) or fallback
    if c in ("#000000", "#050505", "#0A0A0A", "#111111", "#161616"):
        return "#4B5563"
    return c


def _snap_dir():
    d = CONFIG_DIR / "www/snapshots"
    if not d.exists():
        d = pathlib.Path(__file__).resolve().parent.parent / "files/snapshots"
    return d


def latest_snapshot_url():
    snap_dir = _snap_dir()
    if not snap_dir.exists():
        return ""
    imgs = [p for p in snap_dir.iterdir() if p.is_file() and p.suffix.lower() in (".jpg", ".jpeg", ".png") and p.name != "latest.jpg"]
    if not imgs:
        return ""
    newest = max(imgs, key=lambda p: p.stat().st_mtime)
    return f"/local/snapshots/{newest.name}"


def _timelapse_dir():
    tl_dir = pathlib.Path("/media/timelapses")
    if not tl_dir.exists():
        tl_dir = pathlib.Path(__file__).resolve().parent.parent / "files/timelapses"
    return tl_dir


def harvest_new_timelapses():
    """Copy any newly finished .mp4 timelapses from ha-bambulab cache into files/timelapses atomically."""
    tl_dir = _timelapse_dir()
    media_base = CONFIG_DIR / "www/media/ha-bambulab"
    if not tl_dir.exists() or not media_base.exists():
        return 0
    copied = 0
    for src in media_base.rglob("*.mp4"):
        try:
            st = src.stat()
            if st.st_size < 10000:
                continue
            dest = tl_dir / src.name
            if not dest.exists() or dest.stat().st_size != st.st_size:
                tmp = tl_dir / f".{src.name}.{os.getpid()}.tmp"
                shutil.copy2(src, tmp)
                os.replace(tmp, dest)
                copied += 1
        except OSError:
            pass
    return copied


def _index_snapshots(tz):
    snap_dir = _snap_dir()
    out = []
    if not snap_dir.exists():
        return out
    for p in snap_dir.iterdir():
        if not p.is_file() or p.suffix.lower() not in (".jpg", ".jpeg", ".png") or p.name == "latest.jpg":
            continue
        ts_sec = None
        m = re.match(r"^(\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2})_", p.name)
        if m:
            try:
                dt = datetime.datetime.strptime(m.group(1), "%Y-%m-%d_%H-%M-%S").replace(tzinfo=tz)
                ts_sec = dt.timestamp()
            except ValueError:
                pass
        if ts_sec is None:
            ts_sec = p.stat().st_mtime
        out.append((ts_sec, f"/local/snapshots/{p.name}"))
    return out


def _index_timelapses(tl_dir):
    out = []
    if not tl_dir or not tl_dir.exists():
        return out
    tz_cn = datetime.datetime.now().astimezone().tzinfo
    try:
        import zoneinfo
        tz_cn = zoneinfo.ZoneInfo("Asia/Shanghai")
    except Exception:
        tz_cn = datetime.timezone(datetime.timedelta(hours=8))
    for p in tl_dir.iterdir():
        if p.is_file() and p.suffix.lower() == ".mp4":
            try:
                st = p.stat()
                if st.st_size < 10000:
                    continue
                fn_ts = None
                m = re.search(r"(\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2})", p.name)
                if m:
                    try:
                        fn_ts = datetime.datetime.strptime(m.group(1), "%Y-%m-%d_%H-%M-%S").replace(tzinfo=tz_cn).timestamp()
                    except ValueError:
                        pass
                out.append((fn_ts, st.st_mtime, p.name))
            except OSError:
                pass
    return out


@contextlib.contextmanager
def _timeline_lock(www_dir):
    lock_path = www_dir / ".print_timeline.lock"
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


def _normalize_printer_id(val) -> str:
    s = str(val or "").strip().lower().replace("-", "_").replace(" ", "_")
    if s in ("ender", "ender_s1_plus", "ender3_s1_plus", "ender_3_s1_plus", "ender3s1plus", "s1", "s1+", "s1_plus", "s1plus"):
        return "ender_s1_plus"
    return "x2d"


def summarize_by_printer(rows: list) -> dict:
    """Roll up per-printer KPI totals so unified views stay consistent."""
    buckets = {}
    for r in rows:
        pid = _normalize_printer_id(r.get("Printer ID"))
        b = buckets.setdefault(
            pid,
            {"total": 0, "ok": 0, "fail": 0, "canc": 0, "grams": 0.0, "cost": 0.0, "mins": 0.0},
        )
        b["total"] += 1
        st = str(r.get("Status") or "")
        if st == "Success":
            b["ok"] += 1
        elif st == "Cancelled":
            b["canc"] += 1
        else:
            b["fail"] += 1
        b["grams"] += float(r.get("Filament Weight (g)") or 0.0)
        b["cost"] += float(r.get("Filament Cost ($)") or 0.0)
        b["mins"] += parse_duration_mins(r.get("Duration"))
    out = {}
    for pid, b in buckets.items():
        denom = b["ok"] + b["fail"]
        out[pid] = {
            "total_prints": b["total"],
            "success_count": b["ok"],
            "failed_count": b["fail"],
            "cancelled_count": b["canc"],
            "success_rate": round(100.0 * b["ok"] / denom, 1) if denom else None,
            "total_grams": round(b["grams"], 1),
            "total_cost": round(b["cost"], 2),
            "total_hours": round(b["mins"] / 60.0, 1),
        }
    return out


def _timeline_comparable_json(payload):
    comp = {k: v for k, v in payload.items() if k != "generated_ms"}
    return json.dumps(comp, separators=(",", ":"), sort_keys=True)


def write_print_timeline(timeline_items, tz_name, by_printer=None, hold_lock=True):
    state_dir = pathlib.Path(STATE_DIR)
    try:
        state_dir.mkdir(parents=True, exist_ok=True)
    except OSError:
        return False
    out_path = state_dir / "print_timeline.json"
    first_ms = min((x["start_ms"] for x in timeline_items), default=int(time.time() * 1000))
    payload = {
        "generated_ms": int(time.time() * 1000),
        "tz": tz_name,
        "total_prints": len(timeline_items),
        "first_print_ms": first_ms,
        "prints": timeline_items,
    }
    if by_printer is not None:
        payload["by_printer"] = by_printer
    new_comp = _timeline_comparable_json(payload)
    tmp_name = None
    try:
        ctx = _timeline_lock(state_dir) if hold_lock else contextlib.nullcontext()
        with ctx:
            if out_path.is_file():
                try:
                    existing = json.loads(out_path.read_text(encoding="utf-8"))
                    if isinstance(existing, dict) and _timeline_comparable_json(existing) == new_comp:
                        return False
                except (OSError, ValueError):
                    pass
            fd, tmp_name = tempfile.mkstemp(dir=state_dir, prefix=".print_timeline.", suffix=".tmp")
            os.fchmod(fd, 0o644)
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(json.dumps(payload, separators=(",", ":")))
                fh.flush()
                os.fsync(fh.fileno())
            os.replace(tmp_name, out_path)
            tmp_name = None
            return True
    except OSError as exc:
        if tmp_name:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
        print(f"[stack_stats] failed writing {out_path}: {exc}", file=sys.stderr)
        return False


def fetch_prints(env):
    tz_name = env.get("TZ", "America/Chicago")
    tz = ZoneInfo(tz_name)
    now_local = datetime.datetime.now(tz)

    db_candidates = [
        pathlib.Path(os.environ.get("PRINTS_DB_PATH", "/data/db/prints.db")),
        pathlib.Path(__file__).resolve().parent.parent / "files/db/prints.db",
    ]
    db_path = next((p for p in db_candidates if p.exists()), None)
    if db_path is None:
        return {"total_prints": 0, "error": "missing_prints_db"}

    # Fetch Spoolman colors BEFORE acquiring _timeline_lock so slow HTTP never stalls Vault edits.
    fil_colors = {}
    try:
        sp_url = env.get("SPOOLMAN_URL", "http://127.0.0.1:7912").rstrip("/")
        with urllib.request.urlopen(f"{sp_url}/api/v1/filament", timeout=4) as fr:
            for fl in json.loads(fr.read().decode("utf-8")):
                clist = _clean_hex_list(fl.get("color_hex")) or _clean_hex_list(fl.get("multi_color_hexes"))
                if clist:
                    fil_colors[str(fl.get("id"))] = clist
    except (OSError, urllib.error.URLError, ValueError) as exc:
        print(f"[stack_stats] failed fetching Spoolman colors: {exc}", file=sys.stderr)

    state_dir = pathlib.Path(STATE_DIR)
    try:
        state_dir.mkdir(parents=True, exist_ok=True)
    except OSError:
        pass
    _tl_cm = _timeline_lock(state_dir) if state_dir.exists() else contextlib.nullcontext()
    _tl_cm.__enter__()
    try:
        return _fetch_prints_locked(db_path, tz, tz_name, now_local, env, fil_colors)
    finally:
        _tl_cm.__exit__(None, None, None)


def _fetch_prints_locked(db_path, tz, tz_name, now_local, env, fil_colors):
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=10)
    conn.row_factory = sqlite3.Row
    # Explicit columns: raw_telemetry is omitted, and once migrated to v4 (print_spools),
    # slicer_settings text blobs are also skipped on 60s polls (lazy-loaded via /api/print/<id>/details).
    _tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    _uv = int(conn.execute("PRAGMA user_version").fetchone()[0] or 0)
    _pcols = {r[1] for r in conn.execute("PRAGMA table_info(prints)")}
    _sp_sel = " spool_id," if "spool_id" in _pcols else ""
    _has_ps_table = "print_spools" in _tables and _uv >= 4
    _ss_sel = (
        " CASE WHEN slicer_settings IS NOT NULL AND slicer_settings != '' THEN 1 ELSE 0 END AS has_slicer"
        if _has_ps_table
        else " slicer_settings"
    )
    _ha_log_sel = (
        ", CASE WHEN ha_event_log IS NOT NULL AND ha_event_log != '' THEN 1 ELSE 0 END AS has_ha_log"
        if "ha_event_log" in _pcols
        else ""
    )
    _snap_sel = ", snapshot_file" if "snapshot_file" in _pcols else ""
    _hw_sel = (
        ", plate_id, left_nozzle_id, right_nozzle_id"
        if {"plate_id", "left_nozzle_id", "right_nozzle_id"}.issubset(_pcols)
        else ""
    )
    raw_rows = conn.execute(
        "SELECT id, print_name, status, started_at, finished_at, duration, filament,"
        " filament_id," + _sp_sel + " filament_weight_g, filament_cost, bed_type, left_nozzle,"
        " right_nozzle, left_weight_g, right_weight_g, left_k_value, right_k_value,"
        " tags, notes," + _ss_sel +
        (", left_flow_rate, right_flow_rate, pa_calibrated_at" if "left_flow_rate" in _pcols else "") +
        (", flow_cal_mode" if "flow_cal_mode" in _pcols else "") +
        (", printer_id" if "printer_id" in _pcols else "") +
        _snap_sel +
        _ha_log_sel +
        _hw_sel +
        " FROM prints ORDER BY id ASC"
    ).fetchall()
    hw_by_id = {}
    if "hardware_items" in _tables:
        for hr in conn.execute(
            "SELECT id, kind, name, visual_style, accent_color FROM hardware_items"
        ).fetchall():
            hw_by_id[int(hr["id"])] = {
                "kind": str(hr["kind"] or ""),
                "name": str(hr["name"] or ""),
                "visual_style": str(hr["visual_style"] or ""),
                "accent_color": str(hr["accent_color"] or ""),
            }
    ps_by_print = {}
    if _has_ps_table:
        _pscols = {r[1] for r in conn.execute("PRAGMA table_info(print_spools)").fetchall()}
        _has_ps_cal = {"k_value", "flow_rate", "pa_nozzle", "pa_calibrated_at", "cal_meta"}.issubset(_pscols)
        _ps_extra = ", k_value, flow_rate, pa_nozzle, pa_calibrated_at, cal_meta" if _has_ps_cal else ""
        for psr in conn.execute(
            "SELECT print_id, seq, spool_id, filament_id, filament_name, material, color_hex, slot_key, extruder, grams"
            + _ps_extra + " FROM print_spools ORDER BY print_id ASC, seq ASC"
        ).fetchall():
            _cm = {}
            if _has_ps_cal and psr["cal_meta"]:
                try:
                    _parsed = json.loads(psr["cal_meta"])
                    if isinstance(_parsed, dict):
                        _cm = _parsed
                except (ValueError, TypeError):
                    _cm = {}
            _entry = {
                "spool_id": psr["spool_id"],
                "filament_id": psr["filament_id"],
                "name": psr["filament_name"] or "",
                "material": psr["material"] or "",
                "color": psr["color_hex"] or "",
                "slot": psr["slot_key"] or "",
                "extruder": psr["extruder"] or "",
                "grams": round(float(psr["grams"] or 0), 2),
            }
            if _has_ps_cal:
                _entry["k_value"] = psr["k_value"] or ""
                _entry["flow_rate"] = psr["flow_rate"] or ""
                _entry["pa_nozzle"] = psr["pa_nozzle"] or ""
                _entry["pa_calibrated_at"] = psr["pa_calibrated_at"] or ""
                if _cm:
                    _entry["cal_meta"] = _cm
            ps_by_print.setdefault(int(psr["print_id"]), []).append(_entry)
    # 11E.4: pause/resume intervals (schema v5). Small table; read whole for interruption stats.
    pauses_by_print = {}
    pause_rows_all = []
    if "print_pauses" in _tables and _uv >= 5:
        for pr in conn.execute(
            "SELECT id, print_id, paused_at, resumed_at, paused_s, progress_pct, layer, total_layers,"
            " hms_code, error_code, reason, end_reason FROM print_pauses ORDER BY paused_at ASC"
        ).fetchall():
            ent = {
                "id": pr["id"],
                "at": pr["paused_at"] or "",
                "s": round(float(pr["paused_s"] or 0), 1),
                "pct": pr["progress_pct"],
                "layer": pr["layer"],
                "layers": pr["total_layers"],
                "hms": pr["hms_code"] or "",
                "err": pr["error_code"] or "",
                "reason": pr["reason"] or "",
                "end": pr["end_reason"] or ("open" if not pr["resumed_at"] else "resumed"),
            }
            pause_rows_all.append(ent)
            if pr["print_id"] is not None:
                pauses_by_print.setdefault(int(pr["print_id"]), []).append(ent)
    # v10: structured print events (AMS auto-refills, HMS errors)
    events_by_print = {}
    if "print_events" in _tables:
        for er in conn.execute(
            "SELECT id, print_id, event_type, event_at, progress_pct, layer,"
            " from_slot, to_slot, from_spool_id, to_spool_id, hms_code, summary"
            " FROM print_events ORDER BY event_at ASC, id ASC"
        ).fetchall():
            e_ent = {
                "id": er["id"],
                "type": er["event_type"] or "",
                "at": er["event_at"] or "",
                "pct": er["progress_pct"],
                "layer": er["layer"],
                "from_slot": er["from_slot"] or "",
                "to_slot": er["to_slot"] or "",
                "from_spool_id": er["from_spool_id"],
                "to_spool_id": er["to_spool_id"],
                "hms": er["hms_code"] or "",
                "summary": er["summary"] or "",
            }
            if er["print_id"] is not None:
                events_by_print.setdefault(int(er["print_id"]), []).append(e_ent)
    conn.close()
    rows = []
    for rr in raw_rows:
        rk = rr.keys()
        pid_hw = rr["plate_id"] if "plate_id" in rk else None
        lid_hw = rr["left_nozzle_id"] if "left_nozzle_id" in rk else None
        rid_hw = rr["right_nozzle_id"] if "right_nozzle_id" in rk else None
        p_hw = hw_by_id.get(int(pid_hw)) if pid_hw is not None else None
        l_hw = hw_by_id.get(int(lid_hw)) if lid_hw is not None else None
        r_hw = hw_by_id.get(int(rid_hw)) if rid_hw is not None else None
        rows.append({
            "Id": rr["id"],
            "Printer ID": _normalize_printer_id(rr["printer_id"]) if "printer_id" in rk else "x2d",
            "Print Name": rr["print_name"],
            "Status": rr["status"],
            "Started At": rr["started_at"],
            "Finished At": rr["finished_at"],
            "Duration": rr["duration"],
            "Filament": rr["filament"],
            "Filament ID": rr["filament_id"],
            "Spool ID": rr["spool_id"] if "spool_id" in rk else "",
            "Filament Weight (g)": rr["filament_weight_g"],
            "Filament Cost ($)": rr["filament_cost"],
            "Bed Type": (p_hw["name"] if p_hw and p_hw["name"] else rr["bed_type"]),
            "Plate ID": int(pid_hw) if pid_hw is not None else None,
            "Plate Style": p_hw["visual_style"] if p_hw else "",
            "Plate Color": p_hw["accent_color"] if p_hw else "",
            "Left Nozzle": (l_hw["name"] if l_hw and l_hw["name"] else rr["left_nozzle"]),
            "Right Nozzle": (r_hw["name"] if r_hw and r_hw["name"] else rr["right_nozzle"]),
            "Left Nozzle ID": int(lid_hw) if lid_hw is not None else None,
            "Right Nozzle ID": int(rid_hw) if rid_hw is not None else None,
            "Left Weight (g)": rr["left_weight_g"],
            "Right Weight (g)": rr["right_weight_g"],
            "Left K-Value": rr["left_k_value"] if rr["left_k_value"] != "" else None,
            "Right K-Value": rr["right_k_value"] if rr["right_k_value"] != "" else None,
            "Left Flow Rate": rr["left_flow_rate"] if "left_flow_rate" in rr.keys() and rr["left_flow_rate"] != "" else None,
            "Right Flow Rate": rr["right_flow_rate"] if "right_flow_rate" in rr.keys() and rr["right_flow_rate"] != "" else None,
            "PA Calibrated": rr["pa_calibrated_at"] if "pa_calibrated_at" in rr.keys() and rr["pa_calibrated_at"] != "" else None,
            "Flow Cal Mode": rr["flow_cal_mode"] if "flow_cal_mode" in rr.keys() and rr["flow_cal_mode"] != "" else None,
            "Tags": rr["tags"],
            "Notes": rr["notes"],
            "Has Slicer": bool(rr["has_slicer"]) if "has_slicer" in rk else bool(str(rr["slicer_settings"] or "").strip()),
            "Has HA Log": bool(rr["has_ha_log"]) if "has_ha_log" in rk else False,
            "Snapshot File": str(rr["snapshot_file"] or "").strip() if "snapshot_file" in rk else "",
            "Slicer Settings": rr["slicer_settings"] if "slicer_settings" in rk else "",
            "Spool Rows": ps_by_print.get(int(rr["id"]), []),
            "Pauses": pauses_by_print.get(int(rr["id"]), []),
            "Events": events_by_print.get(int(rr["id"]), []),
        })
    tl_dir = _timelapse_dir()
    snap_idx = _index_snapshots(tz)
    snap_dir = _snap_dir()
    # C-6: track explicitly recorded snapshot_file names so empty retries never steal a neighbor's photo.
    claimed_snaps = {
        pathlib.Path(str(r.get("Snapshot File") or "")).name
        for r in rows
        if str(r.get("Snapshot File") or "").strip()
    }
    first_snap_id = min(
        (int(r["Id"]) for r in rows if str(r.get("Snapshot File") or "").strip()),
        default=None,
    )
    tl_idx = _index_timelapses(tl_dir)
    used_tls = set()
    proj_map = {}
    proj_idx_path = pathlib.Path(STATE_DIR) / "print_projects.json"
    if proj_idx_path.exists():
        try:
            raw_pm = json.loads(proj_idx_path.read_text(encoding="utf-8"))
            if isinstance(raw_pm, dict):
                proj_map = raw_pm
        except (OSError, ValueError) as exc:
            print(f"[stack_stats] failed reading {proj_idx_path}: {exc}", file=sys.stderr)

    total = len(rows)
    succ = sum(1 for r in rows if r.get("Status") == "Success")
    fail = sum(1 for r in rows if r.get("Status") == "Failed")
    canc = sum(1 for r in rows if r.get("Status") == "Cancelled")
    denom = succ + fail
    rate = round((succ / denom) * 100, 1) if denom else None
    total_g = round(sum(float(r.get("Filament Weight (g)") or 0) for r in rows), 1)
    total_cost = round(sum(float(r.get("Filament Cost ($)") or 0) for r in rows), 2)
    avg_cost = round(total_cost / total, 2) if total else 0.0
    total_lb = round(total_g / 453.592, 2)

    durs = [parse_duration_mins(r.get("Duration")) for r in rows]
    valid_durs = [d for d in durs if d > 0]
    total_mins = sum(valid_durs)
    avg_dur = fmt_mins(total_mins / len(valid_durs)) if valid_durs else "-"
    longest_dur = fmt_mins(max(valid_durs)) if valid_durs else "-"

    prints_today = 0
    prints_7d = 0
    recent = []
    timeline_items = []
    tag_map = {}

    for r in rows:
        dt_start = to_local_dt(r.get("Started At") or r.get("Date"), tz)
        dt_end = to_local_dt(r.get("Finished At"), tz)
        d_mins = parse_duration_mins(r.get("Duration"))
        if dt_start and not dt_end:
            dt_end = dt_start + datetime.timedelta(minutes=max(1.0, d_mins))
        elif dt_end and not dt_start:
            dt_start = dt_end - datetime.timedelta(minutes=max(1.0, d_mins))

        if dt_start:
            if dt_start.date() == now_local.date():
                prints_today += 1
            if 0 <= (now_local - dt_start).total_seconds() < 7 * 86400:
                prints_7d += 1

        raw_ids = [x.strip() for x in str(r.get("Filament ID") or "").split(",") if x.strip()]
        p_colors = []
        for fid in raw_ids:
            for ch in fil_colors.get(fid, []):
                if ch not in p_colors:
                    p_colors.append(ch)
        for sr in (r.get("Spool Rows") or []):
            for ch in _clean_hex_list(sr.get("color")):
                if ch not in p_colors:
                    p_colors.append(ch)
        primary_color = p_colors[0] if p_colors else ("#00AE42" if r.get("Status") == "Success" else "#E05252")

        # Match cover image (cached locally), result snapshot, and timelapse mp4
        rid = r.get("Id")
        cover_path = _snap_dir() / "covers" / f"{rid}.png"
        cover_url = f"/local/snapshots/covers/{rid}.png" if (cover_path.exists() and cover_path.stat().st_size > 200) else ""

        snapshot_url = ""
        timelapse_file = ""
        if _normalize_printer_id(r.get("Printer ID")) == "x2d":
            rec_snap = str(r.get("Snapshot File") or "").strip()
            if rec_snap:
                rec_name = pathlib.Path(rec_snap).name
                if rec_name and (snap_dir / rec_name).is_file():
                    snapshot_url = f"/local/snapshots/{rec_name}"
            elif dt_end and (first_snap_id is None or int(rid) < first_snap_id):
                end_s = dt_end.timestamp()
                avail_snaps = [x for x in snap_idx if pathlib.Path(x[1]).name not in claimed_snaps]
                if avail_snaps:
                    best_s = min(avail_snaps, key=lambda x: abs(x[0] - end_s))
                    if abs(best_s[0] - end_s) <= 300:
                        snapshot_url = best_s[1]
        if dt_end and _normalize_printer_id(r.get("Printer ID")) == "x2d":
            end_s = dt_end.timestamp()
            if tl_idx:
                start_s = dt_start.timestamp() if dt_start else (end_s - 3600)
                fn_cands = [
                    x for x in tl_idx
                    if x[2] not in used_tls and x[0] is not None and (start_s - 120) <= x[0] <= (end_s + 60)
                ]
                if fn_cands:
                    # Bambu stamps timelapse filename at recording start (~5-10m after print start)
                    target_s = min(end_s, start_s + 480)
                    best_t = min(fn_cands, key=lambda x: abs(x[0] - target_s))
                    timelapse_file = best_t[2]
                    used_tls.add(best_t[2])
                else:
                    # Only use mtime fallback for files lacking a parseable filename timestamp
                    mt_cands = [
                        x for x in tl_idx
                        if x[2] not in used_tls and x[0] is None and -120 <= (x[1] - end_s) <= 360
                    ]
                    if mt_cands:
                        best_t = min(mt_cands, key=lambda x: abs(x[1] - end_s))
                        timelapse_file = best_t[2]
                        used_tls.add(best_t[2])

        raw_tags = str(r.get("Tags") or "").strip()
        tags_list = [t.strip() for t in raw_tags.split(",") if t.strip()] if raw_tags else []

        if dt_start and dt_end:
            s_ms = int(dt_start.timestamp() * 1000)
            st_l = str(r.get("Status") or "").lower()
            w_g = float(r.get("Filament Weight (g)") or 0)
            c_usd = float(r.get("Filament Cost ($)") or 0)
            for tg in (tags_list if tags_list else ["Untagged"]):
                ent = tag_map.setdefault(tg, {"tag": tg, "prints": 0, "ok": 0, "fail": 0, "grams": 0.0, "cost": 0.0, "mins": 0.0})
                ent["prints"] += 1
                if st_l == "success":
                    ent["ok"] += 1
                elif st_l != "cancelled":
                    ent["fail"] += 1
                ent["grams"] += w_g
                ent["cost"] += c_usd
                ent["mins"] += d_mins

            e_ms = max(s_ms + 30000, int(dt_end.timestamp() * 1000))
            timeline_items.append({
                "id": rid,
                "printer_id": _normalize_printer_id(r.get("Printer ID")),
                "name": str(r.get("Print Name") or "Untitled Print"),
                "status": str(r.get("Status") or "Success"),
                "start_ms": s_ms,
                "end_ms": e_ms,
                "duration": str(r.get("Duration") or fmt_mins(d_mins)),
                "duration_mins": round(d_mins, 1),
                "weight_g": round(float(r.get("Filament Weight (g)") or 0), 2),
                "left_g": round(float(r.get("Left Weight (g)") or 0), 2),
                "right_g": round(float(r.get("Right Weight (g)") or 0), 2),
                "cost": round(float(r.get("Filament Cost ($)") or 0), 2),
                "filament": str(r.get("Filament") or ""),
                "filament_id": str(r.get("Filament ID") or ""),
                "spool_id": str(r.get("Spool ID") or ""),
                "color": primary_color,
                "bar_color": _bar_visible_color(primary_color),
                "colors": p_colors,
                "left_nozzle": str(r.get("Left Nozzle") or ""),
                "right_nozzle": str(r.get("Right Nozzle") or ""),
                "left_nozzle_id": r.get("Left Nozzle ID"),
                "right_nozzle_id": r.get("Right Nozzle ID"),
                "left_k": r.get("Left K-Value"),
                "right_k": r.get("Right K-Value"),
                "left_flow": r.get("Left Flow Rate"),
                "right_flow": r.get("Right Flow Rate"),
                "pa_calibrated_at": r.get("PA Calibrated"),
                "flow_cal_mode": r.get("Flow Cal Mode"),
                "bed": str(r.get("Bed Type") or ""),
                "plate_id": r.get("Plate ID"),
                "plate_style": str(r.get("Plate Style") or ""),
                "plate_color": str(r.get("Plate Color") or ""),
                "notes": str(r.get("Notes") or ""),
                "has_slicer": bool(r.get("Has Slicer")),
                "has_ha_log": bool(r.get("Has HA Log")),
                "spools": r.get("Spool Rows") or [],
                "pauses": r.get("Pauses") or [],
                "events": r.get("Events") or [],
                "cover_url": cover_url,
                "snapshot_url": snapshot_url,
                "timelapse_file": timelapse_file,
                "tags": tags_list,
                "project_files": proj_map.get(str(rid), []),
            })

        # every row is collected; trimmed to the 12 newest after the loop (rows are id ASC)
        date_str = dt_start.strftime("%b %d, %I:%M %p").replace(" 0", " ") if dt_start else str(r.get("Started At") or r.get("Date") or "")[:10]
        recent.append({
            "id": rid,
            "printer_id": _normalize_printer_id(r.get("Printer ID")),
            "name": str(r.get("Print Name") or "")[:40],
            "status": r.get("Status") or "",
            "duration": r.get("Duration") or "-",
            "weight_g": round(float(r.get("Filament Weight (g)") or 0), 1),
            "cost": round(float(r.get("Filament Cost ($)") or 0), 2),
            "bed": r.get("Bed Type") or "-",
            "filament": str(r.get("Filament") or ""),
            "color": primary_color,
            "tags": tags_list,
            "date": date_str,
        })

    by_printer = summarize_by_printer(rows)
    write_print_timeline(timeline_items, tz_name, by_printer=by_printer, hold_lock=False)

    # rows are ordered id ASC (daily_history/cumulative stats need that), so the
    # newest print is the LAST row and recent_prints must be the tail, newest first.
    recent = list(reversed(recent[-12:]))
    last = rows[-1] if rows else {}
    last_dt = to_local_dt(last.get("Finished At") or last.get("Started At") or last.get("Date"), tz)

    noz_map = {}
    for r in rows:
        dur_h = parse_duration_mins(r.get("Duration")) / 60.0
        l_noz = str(r.get("Left Nozzle") or "").strip()
        r_noz = str(r.get("Right Nozzle") or "").strip()
        l_wt = float(r.get("Left Weight (g)") or 0.0)
        r_wt = float(r.get("Right Weight (g)") or 0.0)
        if l_noz:
            e = noz_map.setdefault(l_noz, {"nozzle": l_noz, "prints": 0, "grams": 0.0, "hours": 0.0})
            e["prints"] += 1
            e["grams"] += l_wt
            e["hours"] += dur_h
        if r_noz:
            e = noz_map.setdefault(r_noz, {"nozzle": r_noz, "prints": 0, "grams": 0.0, "hours": 0.0})
            e["prints"] += 1
            e["grams"] += r_wt
            e["hours"] += dur_h
    nozzle_usage = [
        {
            "nozzle": v["nozzle"],
            "prints": v["prints"],
            "grams": round(v["grams"], 1),
            "hours": round(v["hours"], 1),
        }
        for v in sorted(noz_map.values(), key=lambda x: (-x["grams"], -x["prints"]))
    ]

    by_day = {}
    mat_map = {}
    fil_map = {}
    dur_buckets = {"< 30m": 0, "30m – 2h": 0, "2h – 6h": 0, "6h+": 0}

    for r in rows:
        dt_loc = to_local_dt(r.get("Started At") or r.get("Date"), tz)
        w = float(r.get("Filament Weight (g)") or 0.0)
        c = float(r.get("Filament Cost ($)") or 0.0)
        mins = parse_duration_mins(r.get("Duration"))
        h = mins / 60.0
        st_val = str(r.get("Status") or "")

        if mins < 30:
            dur_buckets["< 30m"] += 1
        elif mins < 120:
            dur_buckets["30m – 2h"] += 1
        elif mins < 360:
            dur_buckets["2h – 6h"] += 1
        else:
            dur_buckets["6h+"] += 1

        if dt_loc:
            dkey = dt_loc.date()
            b = by_day.setdefault(dkey, {"grams": 0.0, "hours": 0.0, "cost": 0.0, "ok": 0, "fail": 0, "canc": 0})
            b["grams"] += w
            b["cost"] += c
            if st_val == "Success":
                b["ok"] += 1
            elif st_val == "Cancelled":
                b["canc"] += 1
            else:
                b["fail"] += 1
            dt_end_loc = to_local_dt(r.get("Finished At"), tz)
            if dt_end_loc and dt_end_loc > dt_loc:
                cur_dt = dt_loc
                guard = 0
                while cur_dt < dt_end_loc and guard < 400:
                    guard += 1
                    next_day = cur_dt.date() + datetime.timedelta(days=1)
                    next_mid = datetime.datetime(next_day.year, next_day.month, next_day.day, 0, 0, tzinfo=tz)
                    seg_end = min(dt_end_loc, next_mid)
                    seg_hrs = max(0.0, (seg_end - cur_dt).total_seconds() / 3600.0)
                    hb = by_day.setdefault(cur_dt.date(), {"grams": 0.0, "hours": 0.0, "cost": 0.0, "ok": 0, "fail": 0, "canc": 0})
                    hb["hours"] += seg_hrs
                    cur_dt = seg_end
            else:
                b["hours"] += h

        spool_rows = r.get("Spool Rows") or []
        if spool_rows:
            tot_ps_g = sum(float(sr.get("grams") or 0) for sr in spool_rows)
            scale_ps = (w / tot_ps_g) if tot_ps_g > 0 else (1.0 / len(spool_rows))
            seen_m = set()
            ok = st_val == "Success"
            seen_fil = set()
            for sr in spool_rows:
                mtype = str(sr.get("material") or "PLA").strip().upper() or "PLA"
                sg = (float(sr.get("grams") or 0) * scale_ps) if tot_ps_g > 0 else (w * scale_ps)
                me = mat_map.setdefault(mtype, {"material": mtype, "prints": 0, "grams": 0.0})
                if mtype not in seen_m:
                    me["prints"] += 1
                    seen_m.add(mtype)
                me["grams"] += sg

                fname = str(sr.get("name") or "").strip()
                if fname:
                    fid = str(sr.get("filament_id") or "")
                    clist = fil_colors.get(fid, [])
                    swatch = clist[0] if clist else (sr.get("color") or "#4F8BFF")
                    fe = fil_map.setdefault(
                        fname,
                        {"filament": fname, "color": swatch, "bar_color": _bar_visible_color(swatch, "#4F8BFF"), "prints": 0, "ok": 0, "fail": 0, "grams": 0.0, "cost": 0.0},
                    )
                    if fname not in seen_fil:
                        fe["prints"] += 1
                        if ok:
                            fe["ok"] += 1
                        elif st_val != "Cancelled":
                            fe["fail"] += 1
                        seen_fil.add(fname)
                    ratio = (sg / w) if w > 0 else (1.0 / len(spool_rows))
                    fe["grams"] += sg
                    fe["cost"] += c * ratio
        else:
            ss = str(r.get("Slicer Settings") or "")
            found_mats = []
            for m in re.finditer(r"Filament(?:\s+\d+)?:\s*([A-Za-z0-9+_-]+).*?\[([^\]]+)\]", ss):
                mtype = m.group(1).upper()
                gm = re.search(r"([0-9.]+)g", m.group(2))
                mg = float(gm.group(1)) if gm else 0.0
                found_mats.append((mtype, mg))
            if found_mats:
                tot_m = sum(mg for _, mg in found_mats)
                scale_m = (w / tot_m) if tot_m > 0 else 0.0
                seen_m = set()
                for mtype, mg in found_mats:
                    me = mat_map.setdefault(mtype, {"material": mtype, "prints": 0, "grams": 0.0})
                    if mtype not in seen_m:
                        me["prints"] += 1
                        seen_m.add(mtype)
                    me["grams"] += mg * scale_m
            elif w > 0:
                me = mat_map.setdefault("PLA", {"material": "PLA", "prints": 0, "grams": 0.0})
                me["prints"] += 1
                me["grams"] += w

            raw_fil = str(r.get("Filament") or "").strip()
            if raw_fil:
                raw_ids = [x.strip() for x in str(r.get("Filament ID") or "").split(",") if x.strip()]
                ok = st_val == "Success"
                parts = [x.strip() for x in raw_fil.split(",") if x.strip()]
                sliced_gs = [mg for _, mg in found_mats if mg > 0]
                tot_sg = sum(sliced_gs)
                use_prop = len(sliced_gs) == len(parts) and tot_sg > 0
                for idx, fname in enumerate(parts):
                    ratio = (sliced_gs[idx] / tot_sg) if use_prop else (1.0 / len(parts))
                    fid = raw_ids[idx] if idx < len(raw_ids) else ""
                    clist = fil_colors.get(fid, [])
                    swatch = clist[0] if clist else "#4F8BFF"
                    fe = fil_map.setdefault(
                        fname,
                        {"filament": fname, "color": swatch, "bar_color": _bar_visible_color(swatch, "#4F8BFF"), "prints": 0, "ok": 0, "fail": 0, "grams": 0.0, "cost": 0.0},
                    )
                    fe["prints"] += 1
                    if ok:
                        fe["ok"] += 1
                    elif st_val != "Cancelled":
                        fe["fail"] += 1
                    fe["grams"] += w * ratio
                    fe["cost"] += c * ratio

    daily_history = []
    if by_day:
        d_cur = min(by_day.keys())
        d_end = max(max(by_day.keys()), now_local.date())
        cum_g = 0.0
        cum_h = 0.0
        cum_c = 0.0
        cum_ok = 0
        cum_tot = 0
        while d_cur <= d_end:
            b = by_day.get(d_cur, {"grams": 0.0, "hours": 0.0, "cost": 0.0, "ok": 0, "fail": 0, "canc": 0})
            cum_g += b["grams"]
            cum_h += b["hours"]
            cum_c += b["cost"]
            cum_ok += b["ok"]
            cum_tot += b["ok"] + b["fail"]
            noon_ts = int(datetime.datetime(d_cur.year, d_cur.month, d_cur.day, 12, 0, tzinfo=tz).timestamp() * 1000)
            daily_history.append({
                "d": d_cur.isoformat(),
                "ts": noon_ts,
                "grams": round(b["grams"], 1),
                "hours": round(b["hours"], 2),
                "cost": round(b["cost"], 2),
                "ok": b["ok"],
                "fail": b["fail"],
                "canc": b["canc"],
                "cum_grams": round(cum_g, 1),
                "cum_hours": round(cum_h, 1),
                "cum_cost": round(cum_c, 2),
                "cum_rate": round(100.0 * cum_ok / cum_tot, 1) if cum_tot else None,
            })
            d_cur += datetime.timedelta(days=1)

    material_stats = [
        {"material": v["material"], "prints": v["prints"], "grams": round(v["grams"], 1)}
        for v in sorted(mat_map.values(), key=lambda x: -x["grams"])
    ]

    filament_stats = [
        {
            "filament": v["filament"],
            "color": v["color"],
            "bar_color": v["bar_color"],
            "prints": v["prints"],
            "grams": round(v["grams"], 1),
            "cost": round(v["cost"], 2),
            "success_rate": round(100.0 * v["ok"] / (v["ok"] + v["fail"]), 1) if (v["ok"] + v["fail"]) else None,
        }
        for v in sorted(fil_map.values(), key=lambda x: (-x["grams"], -x["prints"]))
    ]

    tag_stats = [
        {
            "tag": v["tag"],
            "prints": v["prints"],
            "success_rate": round(100.0 * v["ok"] / (v["ok"] + v["fail"]), 1) if (v["ok"] + v["fail"]) else None,
            "grams": round(v["grams"], 1),
            "cost": round(v["cost"], 2),
            "hours": round(v["mins"] / 60.0, 1),
            "avg_cost": round(v["cost"] / v["prints"], 2) if v["prints"] else 0.0,
            "avg_grams": round(v["grams"] / v["prints"], 1) if v["prints"] else 0.0,
        }
        for v in sorted(tag_map.values(), key=lambda x: (-x["prints"], -x["grams"]))
    ]

    return {
        "total_prints": total,
        "success_count": succ,
        "failed_count": fail,
        "cancelled_count": canc,
        "success_rate": rate,
        "total_grams": total_g,
        "total_lbs": total_lb,
        "total_cost": total_cost,
        "avg_cost": avg_cost,
        "total_hours": round(total_mins / 60.0, 1),
        "avg_duration": avg_dur,
        "longest_duration": longest_dur,
        "prints_today": prints_today,
        "prints_7d": prints_7d,
        "last_print": last.get("Print Name") or "None",
        "last_status": last.get("Status") or "-",
        "last_duration": last.get("Duration") or "-",
        "last_date": last_dt.strftime("%b %d, %I:%M %p %Z").replace(" 0", " ") if last_dt else "-",
        "latest_snapshot": latest_snapshot_url(),
        "recent_prints": recent,
        "nozzle_usage": nozzle_usage,
        "filament_stats": filament_stats,
        "duration_buckets": [{"label": k, "prints": v} for k, v in dur_buckets.items()],
        "daily_history": daily_history,
        "material_stats": material_stats,
        "tag_stats": tag_stats,
        "pause_stats": summarize_pauses(pause_rows_all, [r.get("Status") for r in rows]),
        "by_printer": by_printer,
    }


def summarize_pauses(pause_rows: list, statuses: list) -> dict:
    """Compact (HA-attribute-safe) interruption summary for 11E.4 Analytics.

    Kept separate from terminal failures: a print that paused for a tangle and then
    succeeded counts toward interruption rate, never toward the failure rate.
    """
    n_prints = len(statuses)
    total_s = sum(float(p.get("s") or 0) for p in pause_rows)
    reasons = {}
    for p in pause_rows:
        key = (p.get("reason") or p.get("hms") or p.get("err") or "unlabeled").strip() or "unlabeled"
        reasons[key] = reasons.get(key, 0) + 1
    buckets = [0] * 10  # layer-% deciles (feeds A.6 histogram)
    for p in pause_rows:
        pct = p.get("pct")
        if pct is None and p.get("layer") is not None and p.get("layers"):
            pct = 100.0 * float(p["layer"]) / float(p["layers"])
        if pct is not None:
            buckets[min(9, max(0, int(float(pct) // 10)))] += 1
    return {
        "count": len(pause_rows),
        "lost_minutes": round(total_s / 60.0, 1),
        "avg_minutes": round(total_s / 60.0 / len(pause_rows), 1) if pause_rows else 0.0,
        "open": sum(1 for p in pause_rows if p.get("end") == "open"),
        "ended_paused": sum(1 for p in pause_rows if p.get("end") == "ended_paused"),
        "per_100_prints": round(100.0 * len(pause_rows) / n_prints, 1) if n_prints else 0.0,
        "top_reasons": [{"reason": k, "count": v} for k, v in sorted(reasons.items(), key=lambda kv: -kv[1])[:5]],
        "pct_buckets": buckets,
    }


def _extra_str(extra, key):
    if not isinstance(extra, dict):
        return ""
    val = extra.get(key)
    if val is None:
        return ""
    return str(val).strip('"').strip()


def _extra_num(extra, key):
    raw = (extra or {}).get(key)
    if raw is None or raw == "":
        return None
    try:
        v = json.loads(raw) if isinstance(raw, str) else raw
        return round(float(v), 4) if v not in (None, "") else None
    except Exception:
        return None


_SPOOLS_ATTR_BUDGET = 13000  # bytes; HA recorder skips attribute sets > 16384 bytes


def _fit_spools(items):
    """Return every spool that fits the HA attribute size budget (loaded rolls first).

    Replaces a hard [:25] cap that silently dropped the newest spools. Null
    fields are omitted to keep the payload compact.
    """
    out, used = [], 0
    for it in items:
        slim = {k: v for k, v in it.items() if v is not None}
        n = len(json.dumps(slim)) + 2
        if used + n > _SPOOLS_ATTR_BUDGET:
            break
        out.append(slim)
        used += n
    return out


def _is_spool_loaded(loc, act_tray):
    """Return True only when a spool is actively loaded in a printer slot/holder."""
    if str(act_tray or "").strip():
        return True
    s = str(loc or "").strip().lower()
    if not s or s == "unassigned":
        return False
    if re.search(r"\btray\s*[1-4]\b", s) or re.search(r"\bexternal\s*2?\b", s):
        return True
    if re.search(r"\bender\b|\bs1\+|\bs1\s*plus\b|\bs1_plus\b", s):
        return True
    return False


def fetch_spoolman(env):
    url = env.get("SPOOLMAN_URL", "http://127.0.0.1:7912").rstrip("/")
    req = urllib.request.Request(f"{url}/api/v1/spool?allow_archived=false")
    with urllib.request.urlopen(req, timeout=10) as resp:
        spools = json.loads(resp.read().decode("utf-8"))

    total_rem = round(sum(float(s.get("remaining_weight") or 0) for s in spools), 1)
    low_groups = {}
    all_items = []
    for s in spools:
        fil = s.get("filament") or {}
        vendor = (fil.get("vendor") or {}).get("name") or ""
        name = fil.get("name") or f"Spool #{s.get('id')}"
        mat = fil.get("material") or ""
        rem = round(float(s.get("remaining_weight") or 0), 1)
        init = round(float(s.get("initial_weight") or fil.get("weight") or 1000), 1)
        pct = max(0, min(100, round((rem / init) * 100))) if init > 0 else 0
        raw_loc = str(s.get("location") or "").strip()
        loc = re.sub(r"^X2D_[A-Z0-9]+\s*-\s*", "", raw_loc).strip() or "Unassigned"
        act_tray = str((s.get("extra") or {}).get("active_tray") or "").strip("\"")
        if loc == "Unassigned" and act_tray:
            m_tr = re.search(r"tray_(\d+)", act_tray, re.IGNORECASE)
            if m_tr:
                loc = f"AMS 1 Tray {m_tr.group(1)}"
            elif "external" in act_tray.lower():
                loc = "External 2"
        clist = _clean_hex_list(fil.get("color_hex")) or _clean_hex_list(fil.get("multi_color_hexes"))
        swatch = clist[0] if clist else ""
        label = name if (vendor and name.lower().startswith(vendor.lower())) else f"{vendor} {name}".strip()
        all_items.append({
            "id": s.get("id"),
            "label": label,
            "short_name": name,
            "vendor": vendor,
            "material": mat,
            "remaining_g": rem,
            "initial_g": init,
            "pct": pct,
            "location": loc,
            "active_tray": act_tray.lower(),
            "assigned": _is_spool_loaded(loc, act_tray),
            "k_value_left": _extra_num(fil.get("extra"), "k_value_left"),
            "k_value_right": _extra_num(fil.get("extra"), "k_value_right"),
            "flow_rate_left": _extra_num(fil.get("extra"), "flow_rate_left"),
            "flow_rate_right": _extra_num(fil.get("extra"), "flow_rate_right"),
            "pa_nozzle": _extra_str(fil.get("extra"), "pa_nozzle"),
            "pa_nozzle_left": _extra_str(fil.get("extra"), "pa_nozzle_left"),
            "pa_nozzle_right": _extra_str(fil.get("extra"), "pa_nozzle_right"),
            "pa_calibrated_at": _extra_str(fil.get("extra"), "pa_calibrated_at"),
            "color": swatch,
            "colors": clist,
            "bar_color": _bar_visible_color(swatch, "#3B82F6"),
        })
        # C-7: ignore used-up rolls (<= 5g awaiting archive) and group usable stock by filament
        if rem > 5:
            fil_id = fil.get("id")
            gkey = f"fil:{fil_id}" if fil_id is not None else f"name:{label.lower()}|{mat.lower()}"
            grp = low_groups.setdefault(gkey, {"label": label, "total_g": 0.0, "rolls": []})
            grp["total_g"] += rem
            grp["rolls"].append((s.get("id"), rem))

    all_items.sort(key=lambda x: (0 if x["assigned"] else 1, x["location"], x["id"] or 0))

    tray_pcts = {"tray_1": 0, "tray_2": 0, "tray_3": 0, "tray_4": 0, "external_2": 0}
    tray_slots = []
    slot_defs = [
        ("tray_1", "AMS Tray 1", "tray 1"),
        ("tray_2", "AMS Tray 2", "tray 2"),
        ("tray_3", "AMS Tray 3", "tray 3"),
        ("tray_4", "AMS Tray 4", "tray 4"),
        ("external_2", "Right Aux (Ext 2)", "external 2"),
    ]
    for tkey, slot_title, match_s in slot_defs:
        t_us = match_s.replace(" ", "_")
        matched = next(
            (
                it for it in all_items
                if it.get("active_tray") and (
                    t_us in it["active_tray"]
                    or (tkey == "external_2" and ("externalspool2" in it["active_tray"] or "external_2" in it["active_tray"]))
                )
            ),
            None,
        )
        if matched is None:
            matched = next(
                (it for it in all_items if not it.get("active_tray") and match_s in it["location"].lower()),
                None,
            )
        if matched:
            tray_pcts[tkey] = matched["pct"]
            tray_slots.append({
                "key": tkey,
                "slot": slot_title,
                "empty": False,
                "spool_id": matched["id"],
                "label": matched["label"],
                "vendor": matched["vendor"],
                "material": matched["material"],
                "pct": matched["pct"],
                "remaining_g": matched["remaining_g"],
                "initial_g": matched["initial_g"],
                "color": matched["color"] or "#3B82F6",
                "colors": matched["colors"],
                "bar_color": matched["bar_color"],
                "k_value_left": matched["k_value_left"],
                "k_value_right": matched["k_value_right"],
                "flow_rate_left": matched["flow_rate_left"],
                "flow_rate_right": matched["flow_rate_right"],
                "pa_nozzle": matched["pa_nozzle"],
                "pa_nozzle_left": matched["pa_nozzle_left"],
                "pa_nozzle_right": matched["pa_nozzle_right"],
                "pa_calibrated_at": matched["pa_calibrated_at"],
            })
        else:
            tray_slots.append({
                "key": tkey,
                "slot": slot_title,
                "empty": True,
                "spool_id": None,
                "label": "Empty",
                "vendor": "",
                "material": "-",
                "pct": 0,
                "remaining_g": 0.0,
                "initial_g": 1000.0,
                "color": "#2A303C",
                "colors": [],
                "bar_color": "#2A303C",
                "k_value_left": None,
                "k_value_right": None,
                "flow_rate_left": None,
                "flow_rate_right": None,
                "pa_nozzle": "",
                "pa_nozzle_left": "",
                "pa_nozzle_right": "",
                "pa_calibrated_at": "",
            })

    low = []
    low_sig_parts = []
    for gkey in sorted(low_groups):
        grp = low_groups[gkey]
        if grp["total_g"] < 150:
            rolls = sorted(grp["rolls"], key=lambda r: (r[0] or 0))
            if len(rolls) == 1:
                sid, rg = rolls[0]
                id_s = f"#{sid}: " if sid is not None else ""
                low.append(f"{grp['label']} ({id_s}{rg:.0f}g left)")
            else:
                parts = ", ".join(f"#{sid}: {rg:.0f}g" if sid is not None else f"{rg:.0f}g" for sid, rg in rolls)
                low.append(f"{grp['label']} ({parts} — {grp['total_g']:.0f}g total)")
            low_sig_parts.append(f"{gkey}:{','.join(str(sid) for sid, _ in rolls)}")
    import hashlib
    low_spool_sig = hashlib.sha256("|".join(low_sig_parts).encode("utf-8")).hexdigest()[:16] if low_sig_parts else ""

    return {
        "active_spools": len(spools),
        "total_remaining_g": total_rem,
        "total_remaining_lbs": round(total_rem / 453.592, 2),
        "low_spool_count": len(low),
        "low_spools": low,
        "low_spool_sig": low_spool_sig,
        "tray_pcts": tray_pcts,
        "tray_slots": tray_slots,
        "spools": _fit_spools(all_items),
    }


def _probe_http_ok(url, timeout=2):
    try:
        with urllib.request.urlopen(url, timeout=timeout) as resp:
            return 200 <= resp.status < 300, ""
    except Exception as exc:
        return False, str(exc)


def fetch_backup(env):
    tz = ZoneInfo(env.get("TZ", "America/Chicago"))
    status_file = CONFIG_DIR / ".last_backup_status.json"
    if status_file.exists():
        data = json.loads(status_file.read_text(encoding="utf-8"))
        ts = float(data.get("ts") or 0)
        age_h = round((time.time() - ts) / 3600.0, 1) if ts else -1
        state = data.get("status", "OK")
        if age_h > 26:
            state = "Stale"
        data["state"] = state
        data["age_hours"] = age_h
        if ts:
            data["last_run_local"] = datetime.datetime.fromtimestamp(ts, tz).strftime("%b %d, %I:%M %p %Z").replace(" 0", " ")
    else:
        data = {"state": "Unknown", "last_run": "Never", "age_hours": -1}
    try:
        du = shutil.disk_usage("/")
        data["disk_used_gb"] = round(du.used / (1024 ** 3), 1)
        data["disk_avail_gb"] = round(du.free / (1024 ** 3), 1)
        data["disk_use_pct"] = round((du.used / du.total) * 100.0, 1)
    except OSError as exc:
        print(f"[stack_stats] failed reading disk usage: {exc}", file=sys.stderr)
    vault_url = env.get("VAULT_URL", "http://127.0.0.1:8124").rstrip("/")
    sp_url = env.get("SPOOLMAN_URL", "http://127.0.0.1:7912").rstrip("/")
    v_ok, v_err = _probe_http_ok(f"{vault_url}/api/health")
    s_ok, _ = _probe_http_ok(f"{sp_url}/api/v1/info")
    data["vault_ok"] = v_ok
    data["vault_error"] = v_err[:120] if v_err else ""
    data["spoolman_ok"] = s_ok
    return data


def _stats_cache_path(mode):
    safe = re.sub(r"[^a-z0-9_-]", "", str(mode or "prints").lower()) or "prints"
    return CONFIG_DIR / f".stack_stats_cache_{safe}.json"


def _save_stats_cache(mode, payload):
    path = _stats_cache_path(mode)
    tmp_name = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        entry = {"ts": int(time.time()), "payload": payload}
        fd, tmp_name = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.", suffix=".tmp")
        os.fchmod(fd, 0o644)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(json.dumps(entry, separators=(",", ":")))
            fh.flush()
        os.replace(tmp_name, path)
        tmp_name = None
    except OSError as exc:
        if tmp_name:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
        print(f"[stack_stats] failed saving cache {path}: {exc}", file=sys.stderr)


def _load_stats_cache(mode):
    path = _stats_cache_path(mode)
    if not path.exists():
        return None, None
    try:
        entry = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(entry, dict) and isinstance(entry.get("payload"), dict):
            return entry["payload"], entry.get("ts")
    except (OSError, ValueError) as exc:
        print(f"[stack_stats] failed reading cache {path}: {exc}", file=sys.stderr)
    return None, None


def run_mode(mode, env=None):
    """Execute one sensor mode, returning cached last-good payload with stale=True on error (STAT-9)."""
    if env is None:
        env = load_env()
    if mode == "harvest":
        try:
            return {"harvested": harvest_new_timelapses(), "tl_dir": str(_timelapse_dir())}
        except Exception as exc:
            return {"error": str(exc), "stale": True}
    try:
        if mode == "prints":
            out = fetch_prints(env)
        elif mode == "spoolman":
            out = fetch_spoolman(env)
        else:
            out = fetch_backup(env)
        if isinstance(out, dict) and out.get("error"):
            raise RuntimeError(str(out["error"]))
        out["stale"] = False
        out["error"] = ""
        _save_stats_cache(mode, out)
        return out
    except Exception as exc:
        err_msg = str(exc)
        cached, cache_ts = _load_stats_cache(mode)
        if cached is not None:
            stale_out = dict(cached)
            stale_out["stale"] = True
            stale_out["error"] = err_msg
            stale_out["stale_since"] = cache_ts
            return stale_out
        return {"error": err_msg, "stale": True}


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "prints"
    env = load_env()
    print(json.dumps(run_mode(mode, env)))


if __name__ == "__main__":
    main()
