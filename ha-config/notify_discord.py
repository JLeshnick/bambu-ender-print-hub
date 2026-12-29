#!/usr/bin/env python3
"""Clean, lightweight Discord webhook notifier for Bambu X2D Hub (stdlib only)."""
import datetime, json, os, pathlib, sys, time, urllib.error, urllib.request, uuid
from zoneinfo import ZoneInfo

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
CONFIG_DIR = pathlib.Path("/config") if pathlib.Path("/config/configuration.yaml").exists() else SCRIPT_DIR
OUTBOX_PATH = CONFIG_DIR / ".discord_outbox.jsonl"
MAX_OUTBOX_ITEMS = 50
MAX_POST_ATTEMPTS = 3
RETRY_BACKOFF_S = (1.0, 2.0)
MAX_RETRY_AFTER_S = 5.0
MAX_TOTAL_RETRY_SLEEP_S = 10.0
HA_PUBLIC_URL = (os.environ.get("HA_PUBLIC_URL") or "").strip().rstrip("/") or "http://homeassistant.local:8123"
PRINT_LOG_URL = f"{HA_PUBLIC_URL}/3d-printing/history"

COLORS = {
    "Success": 0x00AE42,   # Bambu Green
    "Failed": 0xE05252,    # Red
    "Cancelled": 0xE5A00D, # Amber
    "error": 0xE05252,
    "warning": 0xE5A00D,
    "info": 0x3B82F6,
    "ok": 0x00AE42,
}


def load_webhook_url():
    url = os.environ.get("DISCORD_WEBHOOK_URL", "").strip()
    if url:
        return url
    for cand in (CONFIG_DIR / ".discord_webhook", SCRIPT_DIR / ".discord_webhook"):
        if cand.exists():
            try:
                for line in cand.read_text(encoding="utf-8").splitlines():
                    line = line.strip()
                    if line and not line.startswith("#") and line.startswith("http"):
                        return line
            except OSError as exc:
                print(f"[notify_discord] failed reading {cand}: {exc}", file=sys.stderr)
    # Fall back to repo .env for host-side callers and fresh installs following the README
    env_file = SCRIPT_DIR.parent / ".env"
    if env_file.exists():
        try:
            for line in env_file.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                if k.strip() == "DISCORD_WEBHOOK_URL":
                    val = v.strip().strip('"').strip("'")
                    if val.startswith("http"):
                        return val
        except OSError as exc:
            print(f"[notify_discord] failed reading {env_file}: {exc}", file=sys.stderr)
    return ""


def _parse_retry_after(headers) -> float | None:
    if not headers:
        return None
    raw = headers.get("Retry-After")
    if raw is None:
        return None
    try:
        val = float(str(raw).strip())
        if val >= 0:
            return min(val, MAX_RETRY_AFTER_S)
    except ValueError:
        return None
    return None


def _enqueue_outbox(payload: dict, image_path: pathlib.Path | None = None) -> None:
    entry = {
        "ts": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        "payload": payload,
        "image_path": str(image_path) if (image_path and image_path.exists()) else "",
    }
    try:
        OUTBOX_PATH.parent.mkdir(parents=True, exist_ok=True)
        existing: list[str] = []
        if OUTBOX_PATH.exists():
            existing = [ln for ln in OUTBOX_PATH.read_text(encoding="utf-8").splitlines() if ln.strip()]
        existing.append(json.dumps(entry))
        if len(existing) > MAX_OUTBOX_ITEMS:
            existing = existing[-MAX_OUTBOX_ITEMS:]
        tmp = OUTBOX_PATH.with_name(f".{OUTBOX_PATH.name}.tmp.{os.getpid()}")
        tmp.write_text("\n".join(existing) + "\n", encoding="utf-8")
        os.replace(tmp, OUTBOX_PATH)
    except OSError as exc:
        print(f"[notify_discord] outbox write failed: {exc}", file=sys.stderr)


def _post_discord(payload: dict, image_path: pathlib.Path | None = None, _allow_outbox: bool = True):
    webhook = load_webhook_url()
    if not webhook:
        return False, "No Discord webhook configured (.discord_webhook is empty)"

    headers = {"User-Agent": "BambuHub/1.0"}
    if image_path and image_path.exists() and image_path.stat().st_size > 0:
        boundary = f"----BambuHub{uuid.uuid4().hex}"
        img_bytes = image_path.read_bytes()
        is_png = image_path.suffix.lower() == ".png"
        filename = "cover.png" if is_png else "chamber.jpg"
        mime = "image/png" if is_png else "image/jpeg"
        body = (
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="payload_json"\r\n'
            f"Content-Type: application/json\r\n\r\n"
            f"{json.dumps(payload)}\r\n"
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="files[0]"; filename="{filename}"\r\n'
            f"Content-Type: {mime}\r\n\r\n"
        ).encode("utf-8") + img_bytes + f"\r\n--{boundary}--\r\n".encode("utf-8")
        headers["Content-Type"] = f"multipart/form-data; boundary={boundary}"
    else:
        body = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"

    slept = 0.0
    last_info = "unknown error"
    retryable_failure = False
    for attempt in range(MAX_POST_ATTEMPTS):
        req = urllib.request.Request(webhook, data=body, method="POST", headers=headers)
        retry_after = None
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                if 200 <= resp.status < 300:
                    return True, f"HTTP {resp.status}"
                last_info = f"HTTP {resp.status}"
                retryable_failure = resp.status == 429 or resp.status >= 500
        except urllib.error.HTTPError as exc:
            last_info = f"HTTP {exc.code}"
            if exc.code == 429 or exc.code >= 500:
                retryable_failure = True
                retry_after = _parse_retry_after(getattr(exc, "headers", None))
            else:
                return False, last_info
        except (urllib.error.URLError, OSError) as exc:
            last_info = str(exc)
            retryable_failure = True

        if not retryable_failure:
            return False, last_info
        if attempt + 1 < MAX_POST_ATTEMPTS:
            delay = retry_after if retry_after is not None else RETRY_BACKOFF_S[min(attempt, len(RETRY_BACKOFF_S) - 1)]
            remaining_budget = MAX_TOTAL_RETRY_SLEEP_S - slept
            if remaining_budget > 0:
                sleep_s = min(delay, remaining_budget)
                if sleep_s > 0:
                    time.sleep(sleep_s)
                    slept += sleep_s

    if retryable_failure and _allow_outbox:
        _enqueue_outbox(payload, image_path=image_path)
    return False, last_info


def flush_outbox() -> dict:
    if not OUTBOX_PATH.exists():
        return {"sent": 0, "remaining": 0, "dropped": 0}
    try:
        raw_lines = [ln for ln in OUTBOX_PATH.read_text(encoding="utf-8").splitlines() if ln.strip()]
    except OSError as exc:
        print(f"[notify_discord] outbox read failed: {exc}", file=sys.stderr)
        return {"sent": 0, "remaining": 0, "dropped": 0, "error": str(exc)}
    if not raw_lines:
        return {"sent": 0, "remaining": 0, "dropped": 0}

    sent = 0
    dropped = 0
    kept: list[str] = []
    for i, line in enumerate(raw_lines):
        try:
            entry = json.loads(line)
            payload = entry["payload"]
        except (ValueError, KeyError, TypeError):
            dropped += 1
            continue
        img_s = str(entry.get("image_path") or "").strip()
        img_p = pathlib.Path(img_s) if img_s else None
        if img_p and not img_p.exists():
            img_p = None
        ok, info = _post_discord(payload, image_path=img_p, _allow_outbox=False)
        if ok:
            sent += 1
        elif info.startswith("HTTP 4") and info != "HTTP 429":
            print(f"[notify_discord] dropping permanently rejected outbox item ({info})", file=sys.stderr)
            dropped += 1
        else:
            kept.append(line)
            kept.extend(raw_lines[i + 1 :])
            break

    try:
        if kept:
            tmp = OUTBOX_PATH.with_name(f".{OUTBOX_PATH.name}.tmp.{os.getpid()}")
            tmp.write_text("\n".join(kept) + "\n", encoding="utf-8")
            os.replace(tmp, OUTBOX_PATH)
        else:
            OUTBOX_PATH.unlink(missing_ok=True)
    except OSError as exc:
        print(f"[notify_discord] outbox update failed: {exc}", file=sys.stderr)
    return {"sent": sent, "remaining": len(kept), "dropped": dropped}


def send_print_notification(
    record: dict,
    snapshot_path: pathlib.Path | None = None,
    low_spools: list | None = None,
    spool_remaining_str: str = "",
    print_id: int | str | None = None,
    printer_label: str | None = None,
):
    """Send a sleek, clutter-free print completion embed (with optional chamber photo)."""
    status = str(record.get("Status") or "Success")
    name = str(record.get("Print Name") or "Untitled Print")
    duration = str(record.get("Duration") or "-")
    weight = float(record.get("Filament Weight (g)") or 0.0)
    cost = float(record.get("Filament Cost ($)") or 0.0)
    bed = str(record.get("Bed Type") or "-")
    notes = str(record.get("Notes") or "").strip()
    fil_name = str(record.get("Filament") or "").strip()
    fil_id = str(record.get("Filament ID") or "").strip()

    l_noz = str(record.get("Left Nozzle") or "").strip()
    r_noz = str(record.get("Right Nozzle") or "").strip()
    l_wt = float(record.get("Left Weight (g)") or 0.0)
    r_wt = float(record.get("Right Weight (g)") or 0.0)

    if l_noz and r_noz:
        nozzle_val = f"L: {l_noz} ({l_wt:.1f}g)\nR: {r_noz} ({r_wt:.1f}g)"
    elif r_noz:
        nozzle_val = f"R: {r_noz}"
    elif l_noz:
        nozzle_val = f"L: {l_noz}"
    else:
        nozzle_val = "-"

    fields = [
        {"name": "Duration", "value": f"`{duration}`", "inline": True},
        {"name": "Used", "value": f"`{weight:.2f} g`", "inline": True},
        {"name": "Est. Cost", "value": f"`${cost:.2f}`", "inline": True},
    ]
    if fil_name:
        fil_val = f"{fil_name}"
        if fil_id:
            fil_val += f" (`ID {fil_id}`)"
        if spool_remaining_str:
            fil_val += f" · `{spool_remaining_str}`"
        fields.append({"name": "Spool / Filament", "value": fil_val, "inline": False})
    fields.extend([
        {"name": "Nozzle", "value": nozzle_val, "inline": True},
        {"name": "Build Plate", "value": bed, "inline": True},
        {"name": "Status", "value": f"**{status}**", "inline": True},
    ])

    p_label = str(printer_label or "").strip() or (
        "Ender 3 S1 Plus" if str(record.get("printer_id") or "").lower() == "ender_s1_plus" else "Bambu Lab X2D"
    )
    short_label = "Bambu X2D" if p_label == "Bambu Lab X2D" else p_label
    tz = ZoneInfo(os.environ.get("TZ", "UTC"))
    now_str = datetime.datetime.now(tz).strftime("%b %d, %I:%M %p %Z").replace(" 0", " ")
    footer = f"{p_label}  ·  {now_str}"
    if low_spools:
        footer += f"  ·  Low spool: {', '.join(low_spools[:2])}"

    embed = {
        "author": {"name": f"{p_label}  ·  Print {status}"},
        "title": name,
        "url": f"{PRINT_LOG_URL}?print={print_id}" if print_id else PRINT_LOG_URL,
        "color": COLORS.get(status, 0x3B82F6),
        "fields": fields,
        "footer": {"text": footer},
    }
    if notes:
        embed["description"] = notes
    if snapshot_path and snapshot_path.exists() and snapshot_path.stat().st_size > 0:
        img_name = "cover.png" if snapshot_path.suffix.lower() == ".png" else "chamber.jpg"
        embed["image"] = {"url": f"attachment://{img_name}"}

    payload = {"username": "Bambu Hub", "embeds": [embed]}
    if status == "Failed":
        payload["content"] = f"🚨 URGENT ACTION REQUIRED — Print Failed on {short_label}: {name}. Check printer and build plate."
    return _post_discord(payload, image_path=snapshot_path)


def send_urgent_alert(
    title: str,
    message: str,
    level: str = "error",
    fields: list | None = None,
    image_path: pathlib.Path | None = None,
    printer_label: str | None = None,
):
    """Send an urgent, Focus-breakthrough-friendly Discord alert (optionally with a chamber frame, 11E.1)."""
    p_label = str(printer_label or "").strip() or "Bambu Lab X2D"
    tz = ZoneInfo(os.environ.get("TZ", "UTC"))
    now_str = datetime.datetime.now(tz).strftime("%b %d, %I:%M %p %Z").replace(" 0", " ")
    embed = {
        "author": {"name": f"🚨 URGENT  ·  {p_label} Action Required"},
        "title": title,
        "description": message,
        "color": COLORS.get(level, 0xE05252),
        "footer": {"text": f"Bambu Hub Urgent Alert  ·  {now_str}"},
    }
    if fields:
        embed["fields"] = fields
    has_img = bool(image_path and image_path.exists() and image_path.stat().st_size > 0)
    if has_img:
        img_name = "cover.png" if image_path.suffix.lower() == ".png" else "chamber.jpg"
        embed["image"] = {"url": f"attachment://{img_name}"}
    embed["url"] = f"{HA_PUBLIC_URL}/3d-printing/overview"
    payload = {
        "username": "Bambu Hub",
        "content": f"🚨 URGENT ACTION REQUIRED — {title}: {message.splitlines()[0][:180] if message else ''}",
        "embeds": [embed],
    }
    return _post_discord(payload, image_path=image_path if has_img else None)


def send_alert(title: str, message: str, level: str = "warning"):
    """Send a compact system/health alert embed."""
    tz = ZoneInfo(os.environ.get("TZ", "UTC"))
    now_str = datetime.datetime.now(tz).strftime("%b %d, %I:%M %p %Z").replace(" 0", " ")
    embed = {
        "author": {"name": "Bambu Hub  ·  System Alert"},
        "title": title,
        "description": message,
        "color": COLORS.get(level, 0xE5A00D),
        "footer": {"text": f"print-pi  ·  {now_str}"},
    }
    return _post_discord({"username": "Bambu Hub", "embeds": [embed]})


def main():
    if "--test" in sys.argv:
        snap = CONFIG_DIR / "www/snapshots/latest.jpg"
        if not snap.exists():
            snap = SCRIPT_DIR.parent / "files/snapshots/latest.jpg"
        sample = {
            "Print Name": "Discord Webhook Test (Latest Snapshot)",
            "Status": "Success",
            "Duration": "59m",
            "Filament Weight (g)": 26.88,
            "Filament Cost ($)": 0.51,
            "Left Nozzle": "Bambu 0.4mm Hardened (Stock #1)",
            "Right Nozzle": "",
            "Left Weight (g)": 26.88,
            "Right Weight (g)": 0.0,
            "Bed Type": "Textured Plate",
            "Notes": "Test notification from Bambu Hub.",
        }
        ok, info = send_print_notification(sample, snapshot_path=snap if snap.exists() else None)
        print(f"Discord test: ok={ok} ({info})")
        sys.exit(0 if ok else 1)

    if "--alert" in sys.argv:
        idx = sys.argv.index("--alert")
        title = sys.argv[idx + 1] if len(sys.argv) > idx + 1 else "Alert"
        msg = sys.argv[idx + 2] if len(sys.argv) > idx + 2 else ""
        level = sys.argv[idx + 3] if len(sys.argv) > idx + 3 else "warning"
        ok, info = send_alert(title, msg, level=level)
        print(f"Discord alert: ok={ok} ({info})")
        sys.exit(0 if ok else 1)

    if "--urgent" in sys.argv:
        idx = sys.argv.index("--urgent")
        title = sys.argv[idx + 1] if len(sys.argv) > idx + 1 else "Printer Attention Needed"
        msg = sys.argv[idx + 2] if len(sys.argv) > idx + 2 else "Check your Bambu X2D printer immediately."
        level = sys.argv[idx + 3] if len(sys.argv) > idx + 3 else "error"
        ok, info = send_urgent_alert(title, msg, level=level)
        print(f"Discord urgent alert: ok={ok} ({info})")
        sys.exit(0 if ok else 1)

    if "--flush-outbox" in sys.argv:
        res = flush_outbox()
        print(json.dumps(res))
        sys.exit(0 if res.get("remaining", 0) == 0 and not res.get("error") else 1)

    print("Usage: notify_discord.py --test | --alert <title> <message> [level] | --urgent <title> <message> [level] | --flush-outbox")


if __name__ == "__main__":
    main()
