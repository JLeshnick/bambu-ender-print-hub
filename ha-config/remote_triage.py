#!/usr/bin/env python3
"""Remote-site triage for pause / HMS / watchdog alerts + durable pause tracking (Batch 11E).

Invoked by HA `shell_command`s (60s kill timeout; this script budgets ~20s total):

  remote_triage.py alert <kind> [title] [message]
      kind: pause | error | stuck_pause | offline
      Sends an urgent Discord alert with a live chamber frame (best effort, <=12s)
      and a decoded HMS / print-error summary so you can tell spaghetti from a
      benign runout straight from the phone notification.

  remote_triage.py pause     -> open a print_pauses row (11E.4)
  remote_triage.py resume    -> close the open print_pauses row with paused_s

`log_print.py` closes any still-open pause when the print ends and links all
pauses for the run to the new prints row (see `link_pauses_to_print`).
Every step degrades independently: no camera -> text-only alert, no DB -> alert
still sends, no webhook -> exit 1 with a clear stderr reason.
"""
import contextlib, datetime, hashlib, json, pathlib, re, sqlite3, sys, time, urllib.error

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPT_DIR))
import log_print as ltn  # noqa: E402  (shared HA/env/DB helpers)
import notify_discord  # noqa: E402

CAMERA_BUDGET_S = 12.0
ACTIVE_STATES = {"running", "pause", "paused", "prepare"}
ALERT_STATE_FILE = ltn.CONFIG_DIR / ".remote_triage_alert_state.json"
ALERT_DEDUPE_CROSS_S = 120.0
ALERT_DEDUPE_SAME_ERROR_S = 600.0

# Common X2D / H2-series HMS & print_error codes worth spelling out on a phone.
# Unknown codes are still shown raw (with the ha-bambulab description when present).
# Verified against ha-bambulab pybambu hms_en.json.gz (device_error 2-part codes).
# Used ONLY as a fallback when ha-bambulab provides no description text.
# 4-part HMS codes are looked up by full code only (never truncated to 2 parts).
HMS_HINTS = {
    "0700_8010": "AMS assist motor overloaded (entangled filament or stuck spool)",
    "0700_8011": "AMS filament ran out",
    "07FF_8010": "External filament spool or filament stuck",
    "0300_8003": "Spaghetti defects detected by AI print monitoring",
    "0300_8014": "Nozzle clumping detected",
    "0300_400C": "The task was canceled",
    "0500_400E": "Printing was cancelled",
    "0C00_8001": "First layer defects detected",
    "0300_8008": "Nozzle temperature malfunction",
    "1200_8001": "Cutting the filament failed (check if cutter is stuck)",
}


def _now_iso() -> str:
    return datetime.datetime.now(ltn.LOCAL_TZ).isoformat(timespec="seconds")


def load_states() -> dict:
    raw, _ = ltn.ha_get("/api/states", timeout=10)
    return {s["entity_id"]: s for s in json.loads(raw.decode("utf-8"))}


def make_find_state(states: dict):
    prefix = ltn.PRINTER_PREFIX

    def find_state(domain, suffix, default=""):
        eid = f"{domain}.{prefix}_{suffix}"
        if eid in states:
            return states[eid]
        for k, v in states.items():
            if k.startswith(f"{domain}.{prefix}") and k.endswith(suffix):
                return v
        return {"state": default, "attributes": {}}

    return find_state


def _norm_code(raw: str) -> str:
    s = str(raw or "").strip().upper().replace("-", "_")
    m = re.search(r"([0-9A-F]{4})_?([0-9A-F]{4})(?:_?([0-9A-F]{4})_?([0-9A-F]{4}))?", s)
    if not m:
        return ""
    if m.group(3):
        return f"{m.group(1)}_{m.group(2)}_{m.group(3)}_{m.group(4)}"
    return f"{m.group(1)}_{m.group(2)}"


def decode_hms(find_state) -> tuple[list[str], str, str]:
    """Return (human lines, primary_hms_code, print_error_code) from ha-bambulab entities.

    ha-bambulab exposes binary_sensor.<p>_hms_errors with attributes like
    {"Count": 1, "1-Error": "HMS_0700_2000_0002_0001: <description>", "1-Wiki": ...}
    and binary_sensor.<p>_print_error with {"code": "0300_8003", "error": "<desc>"}.
    Attribute names drift between integration versions, so parse defensively.
    """
    lines: list[str] = []
    primary = ""
    hms = find_state("binary_sensor", "hms_errors", "") or {}
    hattrs = hms.get("attributes") or {}
    for k, v in sorted(hattrs.items()):
        ks = str(k)
        if "wiki" in ks.lower() or ks.lower() in ("count", "friendly_name", "icon", "device_class"):
            continue
        txt = str(v or "").strip()
        code = _norm_code(txt) or _norm_code(ks)
        if not code and not re.search(r"error|hms", ks, re.I):
            continue
        hint = HMS_HINTS.get(code, "") if code else ""
        desc = re.sub(r"^HMS_[0-9A-F_]+(?::\s*|\s*$)", "", txt, flags=re.I).strip()
        if code and desc.upper().replace("-", "_") == code:
            desc = ""
        lines.append(f"HMS {code or ks}: {desc or hint or 'see Bambu wiki'}")
        primary = primary or code
    pe = find_state("binary_sensor", "print_error", "") or {}
    pattrs = pe.get("attributes") or {}
    pe_code = _norm_code(pattrs.get("code") or pattrs.get("error_code") or "")
    pe_desc = str(pattrs.get("error") or pattrs.get("description") or "").strip()
    if str(pe.get("state", "")).lower() == "on" or pe_code:
        pe_hint = HMS_HINTS.get(pe_code, "") or (HMS_HINTS.get("_".join(pe_code.split("_")[:2]), "") if pe_code else "")
        lines.append(f"Print error {pe_code or '?'}: {pe_desc or pe_hint or 'unknown'}")
    return lines[:4], primary, pe_code


def job_context(find_state) -> dict:
    def num(suffix):
        try:
            return float(find_state("sensor", suffix, "")["state"])
        except (TypeError, ValueError):
            return None

    tray = find_state("sensor", "active_tray", "") or {}
    tattrs = tray.get("attributes") or {}
    return {
        "task": str(find_state("sensor", "task_name", "")["state"] or "").strip(),
        "status": str(find_state("sensor", "print_status", "")["state"] or "").strip().lower(),
        "progress": num("print_progress"),
        "layer": num("current_layer"),
        "total_layers": num("total_layer_count"),
        "bed_temp": num("bed_temperature"),
        "bed_unit": ((find_state("sensor", "bed_temperature", "") or {}).get("attributes") or {}).get("unit_of_measurement"),
        "active_tray": str(tray.get("state") or "").strip(),
        "tray_color": str(tattrs.get("color") or "").strip(),
        "tray_type": str(tattrs.get("type") or "").strip(),
    }


def grab_frame(states: dict, deadline: float) -> pathlib.Path | None:
    """Best-effort single chamber frame within `deadline` (monotonic). Never turns the light on/off."""
    prefix = ltn.PRINTER_PREFIX
    cams = [eid for eid in states if eid.startswith(f"camera.{prefix}")]
    imgs = [eid for eid in states if eid.startswith(f"image.{prefix}") and not any(s in eid for s in ("cover_image", "pick_image"))]
    for eid in cams + imgs:
        left = deadline - time.monotonic()
        if left < 2.0:
            break
        try:
            if eid.startswith("camera."):
                data, _ = ltn.ha_get(f"/api/camera_proxy/{eid}", timeout=min(8.0, left))
            else:
                pic = (states[eid].get("attributes") or {}).get("entity_picture")
                if not pic:
                    continue
                data, _ = ltn.ha_get(pic, timeout=min(6.0, left))
        except (OSError, urllib.error.URLError, ValueError) as exc:
            print(f"[remote_triage] frame from {eid} failed: {exc}", file=sys.stderr)
            continue
        if data and len(data) >= 500:
            out_dir = ltn.SNAPSHOT_DIR / "alerts"
            out_dir.mkdir(parents=True, exist_ok=True)
            fp = out_dir / f"alert_{datetime.datetime.now().strftime('%Y%m%d_%H%M%S')}_{hashlib.sha1(data).hexdigest()[:6]}.jpg"
            fp.write_bytes(data)
            _prune_alert_frames(out_dir)
            return fp
    return None


def _prune_alert_frames(out_dir: pathlib.Path, keep: int = 40) -> None:
    frames = sorted(out_dir.glob("alert_*.jpg"))
    for old in frames[:-keep]:
        with contextlib.suppress(OSError):
            old.unlink()


def build_alert(kind: str, ctx: dict, hms_lines: list[str], title: str = "", message: str = "", camera_off: bool = False) -> tuple[str, str, str, list]:
    task = ctx.get("task") or "current job"
    prog = ctx.get("progress")
    layer, tot = ctx.get("layer"), ctx.get("total_layers")
    where = []
    if prog is not None:
        where.append(f"{prog:.0f}%")
    if layer is not None and tot:
        where.append(f"layer {int(layer)}/{int(tot)}")
    where_s = f" at {' · '.join(where)}" if where else ""
    defaults = {
        "pause": ("Print Paused — Intervention Needed", f"{task} paused{where_s}.", "warning"),
        "error": ("Printer Error / HMS Alert", f"Fault during {task}{where_s}.", "error"),
        "stuck_pause": ("Print Still Paused (30+ min)", f"{task} has been paused 30+ minutes{where_s}; bed/nozzles may still be heating.", "error"),
        "offline": ("Printer Offline Mid-Print", f"X2D telemetry has been unavailable for 5+ minutes during {task}{where_s}. Check power / Wi-Fi.", "error"),
    }
    d_title, d_msg, level = defaults.get(kind, defaults["error"])
    msg = message.strip() or d_msg
    if hms_lines:
        msg += "\n" + "\n".join(f"• {ln}" for ln in hms_lines)
    fields = []
    if ctx.get("active_tray"):
        tray_s = ctx["active_tray"] + (f" ({ctx['tray_type']} {ctx['tray_color'][:7]})" if ctx.get("tray_type") else "")
        fields.append({"name": "Active Tray", "value": tray_s[:100], "inline": True})
    if ctx.get("bed_temp") is not None:
        fields.append({"name": "Bed", "value": f"{ctx['bed_temp']:.0f}{ctx.get('bed_unit') or '°F'}", "inline": True})
    if ctx.get("status"):
        fields.append({"name": "State", "value": ctx["status"], "inline": True})
    if camera_off:
        fields.append({"name": "Camera", "value": "Off (no alert photo)", "inline": True})
    return (title.strip() or d_title), msg, level, fields


def _alert_signature(kind: str, ctx: dict, hms_lines: list[str], primary_hms: str, pe_code: str) -> tuple[str, str]:
    codes = sorted({c for c in (primary_hms, pe_code) if c})
    if not codes and hms_lines:
        codes = sorted(ln.split(":", 1)[0].strip() for ln in hms_lines)
    task = str(ctx.get("task") or "").strip()
    if kind in ("stuck_pause", "offline"):
        key = f"{kind}|{task}|{",".join(codes)}"
        return hashlib.sha256(key.encode("utf-8")).hexdigest()[:16], kind
    if codes:
        key = f"fault|{task}|{",".join(codes)}"
    else:
        key = f"{kind}|{task}|nocode"
    return hashlib.sha256(key.encode("utf-8")).hexdigest()[:16], "fault" if codes else kind


def _is_duplicate_alert(sig: str, bucket: str, kind: str, now_ts: float) -> bool:
    if not ALERT_STATE_FILE.exists():
        return False
    try:
        state = json.loads(ALERT_STATE_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    entries = state.get("recent") or {}
    rec = entries.get(sig)
    if not isinstance(rec, dict):
        return False
    last_ts = float(rec.get("ts") or 0.0)
    last_kind = str(rec.get("kind") or "")
    age = now_ts - last_ts
    if age < 0:
        return False
    if bucket == "fault" and kind == "error" and last_kind == "error":
        return age < ALERT_DEDUPE_SAME_ERROR_S
    return age < ALERT_DEDUPE_CROSS_S


def _record_alert_sent(sig: str, kind: str, now_ts: float) -> None:
    entries = {}
    if ALERT_STATE_FILE.exists():
        try:
            entries = (json.loads(ALERT_STATE_FILE.read_text(encoding="utf-8")).get("recent") or {})
        except (OSError, ValueError):
            entries = {}
    # Prune old entries beyond max dedupe window
    cutoff = now_ts - ALERT_DEDUPE_SAME_ERROR_S
    entries = {k: v for k, v in entries.items() if isinstance(v, dict) and float(v.get("ts") or 0.0) >= cutoff}
    entries[sig] = {"ts": now_ts, "kind": kind}
    try:
        ALERT_STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
        ALERT_STATE_FILE.write_text(json.dumps({"recent": entries}), encoding="utf-8")
    except OSError as exc:
        print(f"[remote_triage] alert state write failed: {exc}", file=sys.stderr)


def cmd_alert(kind: str, title: str = "", message: str = "") -> int:
    started = time.monotonic()
    now_ts = time.time()
    try:
        states = load_states()
    except (OSError, urllib.error.URLError, ValueError) as exc:
        # HA API unreachable: still alert, text-only
        print(f"[remote_triage] HA states unavailable: {exc}", file=sys.stderr)
        ok, info = notify_discord.send_urgent_alert(title or "Printer Alert", message or f"{kind} alert (HA API unreachable)", level="error")
        print(f"Discord urgent alert: ok={ok} ({info})")
        return 0 if ok else 1
    find_state = make_find_state(states)
    ctx = job_context(find_state)
    hms_lines, primary_hms, pe_code = decode_hms(find_state)
    sig, bucket = _alert_signature(kind, ctx, hms_lines, primary_hms, pe_code)
    if _is_duplicate_alert(sig, bucket, kind, now_ts):
        print(f"Discord urgent alert ({kind}): suppressed duplicate (sig={sig})")
        return 0
    cam_off = str((states.get(f"switch.{ltn.PRINTER_PREFIX}_camera") or {}).get("state") or "").strip().lower() == "off"
    t, msg, level, fields = build_alert(kind, ctx, hms_lines, title, message, camera_off=cam_off)
    frame = None if (kind == "offline" or cam_off) else grab_frame(states, started + CAMERA_BUDGET_S)
    ok, info = notify_discord.send_urgent_alert(t, msg, level=level, fields=fields, image_path=frame)
    if ok:
        _record_alert_sent(sig, kind, now_ts)
    print(f"Discord urgent alert ({kind}): ok={ok} ({info}) frame={'yes' if frame else 'no'}")
    return 0 if ok else 1


# ---------------------------------------------------------------- 11E.4 pause log

def _db():
    db_path = ltn._resolve_prints_db()
    conn = sqlite3.connect(str(db_path), timeout=10)
    ltn._ensure_prints_schema(conn)
    return conn


def _has_pauses_table(conn) -> bool:
    return bool(conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='print_pauses'").fetchone())


def _has_pause_printer_id(conn) -> bool:
    return "printer_id" in {r[1] for r in conn.execute("PRAGMA table_info(print_pauses)").fetchall()}


def current_run_key(find_state) -> str:
    start_ts = None
    if ltn.START_MARKER.exists():
        with contextlib.suppress(OSError, ValueError):
            start_ts = float(ltn.START_MARKER.read_text().strip())
    task = str(find_state("sensor", "task_name", "")["state"] or "").strip()
    return ltn.build_run_key(find_state, start_ts, task)


def open_pause(conn, ctx: dict, run_key: str, hms_code: str, err_code: str, now_iso: str | None = None, spool_id: int | None = None) -> int | None:
    if not _has_pauses_table(conn):
        return None
    now_iso = now_iso or _now_iso()
    # Idempotent: a re-fired automation must not open a second row for the same pause
    pid_clause = " AND printer_id = 'x2d'" if _has_pause_printer_id(conn) else ""
    open_row = conn.execute(
        f"SELECT id FROM print_pauses WHERE resumed_at = '' AND end_reason = '' AND run_key = ?{pid_clause} ORDER BY id DESC LIMIT 1",
        (run_key,),
    ).fetchone()
    if open_row:
        return int(open_row[0])
    pp_cols = {r[1] for r in conn.execute("PRAGMA table_info(print_pauses)").fetchall()}
    if "spool_id" in pp_cols:
        cur = conn.execute(
            """INSERT INTO print_pauses (run_key, task_name, paused_at, progress_pct, layer, total_layers,
                   active_tray, spool_id, hms_code, error_code, created_at, updated_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                run_key, ctx.get("task") or "", now_iso, ctx.get("progress"),
                int(ctx["layer"]) if ctx.get("layer") is not None else None,
                int(ctx["total_layers"]) if ctx.get("total_layers") else None,
                ctx.get("active_tray") or "", spool_id, hms_code, err_code, now_iso, now_iso,
            ),
        )
    else:
        cur = conn.execute(
            """INSERT INTO print_pauses (run_key, task_name, paused_at, progress_pct, layer, total_layers,
                   active_tray, hms_code, error_code, created_at, updated_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
            (
                run_key, ctx.get("task") or "", now_iso, ctx.get("progress"),
                int(ctx["layer"]) if ctx.get("layer") is not None else None,
                int(ctx["total_layers"]) if ctx.get("total_layers") else None,
                ctx.get("active_tray") or "", hms_code, err_code, now_iso, now_iso,
            ),
        )
    conn.commit()
    return int(cur.lastrowid)


def close_open_pauses(conn, run_key: str | None, end_reason: str = "", now_iso: str | None = None) -> int:
    """Close open pause rows (for run_key, or all open rows if run_key is None). Returns rows closed."""
    if not _has_pauses_table(conn):
        return 0
    now_iso = now_iso or _now_iso()
    q = "SELECT id, paused_at FROM print_pauses WHERE resumed_at = '' AND end_reason = ''"
    if _has_pause_printer_id(conn):
        q += " AND printer_id = 'x2d'"
    args: tuple = ()
    if run_key is not None:
        q += " AND run_key = ?"
        args = (run_key,)
    rows = conn.execute(q, args).fetchall()
    end_dt = datetime.datetime.fromisoformat(now_iso)
    for pid, paused_at in rows:
        try:
            dur = max(0.0, (end_dt - datetime.datetime.fromisoformat(paused_at)).total_seconds())
        except (TypeError, ValueError):
            dur = 0.0
        conn.execute(
            "UPDATE print_pauses SET resumed_at = ?, paused_s = ?, end_reason = ?, updated_at = ? WHERE id = ?",
            (now_iso, round(dur, 1), end_reason or "resumed", now_iso, pid),
        )
    conn.commit()
    return len(rows)


def link_pauses_to_print(conn, print_id: int, run_key: str, started_iso: str, finished_iso: str) -> int:
    """Attach unlinked pause rows to a terminal prints row by run_key, else by [start, finish] window."""
    if not _has_pauses_table(conn):
        return 0
    n = 0
    pid_clause = " AND printer_id = 'x2d'" if _has_pause_printer_id(conn) else ""
    if run_key:
        n += conn.execute(
            f"UPDATE print_pauses SET print_id = ? WHERE print_id IS NULL AND run_key = ?{pid_clause}", (print_id, run_key)
        ).rowcount
    if started_iso and finished_iso:
        try:
            s_ts = datetime.datetime.fromisoformat(started_iso).timestamp()
            e_ts = datetime.datetime.fromisoformat(finished_iso).timestamp() + 60
        except ValueError:
            s_ts = e_ts = None
        if s_ts is not None:
            for pid, paused_at in conn.execute(
                f"SELECT id, paused_at FROM print_pauses WHERE print_id IS NULL{pid_clause}"
            ).fetchall():
                try:
                    p_ts = datetime.datetime.fromisoformat(paused_at).timestamp()
                except (TypeError, ValueError):
                    continue
                if s_ts <= p_ts <= e_ts:
                    conn.execute("UPDATE print_pauses SET print_id = ? WHERE id = ?", (print_id, pid))
                    n += 1
    conn.commit()
    return n


def cmd_pause_event(event: str) -> int:
    try:
        states = load_states()
    except (OSError, urllib.error.URLError, ValueError) as exc:
        print(f"[remote_triage] HA states unavailable for pause log: {exc}", file=sys.stderr)
        return 1
    find_state = make_find_state(states)
    rk = current_run_key(find_state)
    with contextlib.closing(_db()) as conn:
        if event == "pause":
            ctx = job_context(find_state)
            _, hms_code, err_code = decode_hms(find_state)
            pause_sid = None
            spools = ltn.fetch_spoolman_spools()
            if spools:
                t_num = ltn._active_left_tray_num(find_state)
                t_sub = f"tray {t_num}" if t_num else "external 2"
                sp = ltn._find_spool_for_tray(spools, t_sub)
                if sp and sp.get("id") is not None:
                    with contextlib.suppress(ValueError, TypeError):
                        pause_sid = int(sp["id"])
                if ltn._has_print_runs_table(conn):
                    r_row = conn.execute(
                        "SELECT id, spool_snapshot FROM print_runs WHERE printer_id = 'x2d' AND status = 'active' ORDER BY id DESC LIMIT 1"
                    ).fetchone()
                    if r_row:
                        now_i = _now_iso()
                        merged = ltn._merge_spool_snapshot(r_row[1], ltn._snapshot_trays(spools), ctx.get("progress"), now_i)
                        conn.execute(
                            "UPDATE print_runs SET last_seen_at = ?, last_status = 'pause', last_progress = ?, spool_snapshot = ?, updated_at = ? WHERE id = ?",
                            (now_i, ctx.get("progress"), merged, now_i, r_row[0]),
                        )
                        conn.commit()
            pid = open_pause(conn, ctx, rk, hms_code, err_code, spool_id=pause_sid)
            print(f"Opened print_pauses row {pid} (run_key={rk or 'none'}, spool_id={pause_sid})")
        else:
            # Close all open X2D pause rows (run_key may drift after a reconnect blip)
            n = close_open_pauses(conn, None)
            print(f"Closed {n} open print_pauses row(s) (run_key={rk or 'none'})")
    return 0


def main(argv: list[str]) -> int:
    if not ltn.HA_TOKEN:
        print("Missing HA_TOKEN in environment/.env", file=sys.stderr)
        return 1
    if len(argv) < 2:
        print(__doc__)
        return 2
    cmd = argv[1].strip().lower()
    if cmd == "alert":
        kind = (argv[2] if len(argv) > 2 else "error").strip().lower()
        return cmd_alert(kind, argv[3] if len(argv) > 3 else "", argv[4] if len(argv) > 4 else "")
    if cmd in ("pause", "resume"):
        return cmd_pause_event(cmd)
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
