#!/usr/bin/env python3
"""Nightly diagnostic log archiver & retention manager (zero bloat).

Retention policy:
- Raw HA / Bambu printer logs: gzipped daily (logs/raw-ha-YYYY-MM-DD.log.gz), kept 7 days.
- Filtered warnings/errors across all 5 containers + backup.log: logs/errors-YYYY-MM-DD.log, kept 30 days.
- 5-minute Pi performance telemetry (logs/telemetry-YYYY-MM-DD.jsonl): gzipped after 2 days, kept 30 days.
"""
import datetime
import gzip
import pathlib
import re
import subprocess
import time

STACK_DIR = pathlib.Path(__file__).resolve().parent.parent
LOGS_DIR = STACK_DIR / "logs"
CONTAINERS = ["homeassistant", "syncthing", "spoolman", "spoolmansync-app", "project-vault"]
ISSUE_RE = re.compile(r"\b(ERROR|CRITICAL|WARNING|WARN|Traceback|Exception|HMS|mismatch|RATE_LIMIT_EXCEEDED|Failed|Timeout)\b", re.I)
NOISE_RE = re.compile(r"(We found a custom integration|has not been tested by Home Assistant|Setting up .* took|Updating .* took|Setup of .* is taking|s6-rc-compile|habluetooth\.manager|CONCENTRATION_MICROGRAMS_PER_CUBIC_METER|via_device_id|uvicorn\.error\s+INFO|mjpeg\.go:126|NAT-PMP|UPnP)", re.I)


def fetch_docker_logs(cname: str, timeout: int) -> tuple[str, str | None]:
    """Return (stdout, error). Never raises: a hung or binary log stream must not skip retention."""
    try:
        proc = subprocess.run(
            ["docker", "logs", "--since", "24h", "--timestamps", cname],
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            errors="replace",
            timeout=timeout,
        )
        return proc.stdout or "", None
    except subprocess.TimeoutExpired as exc:
        partial = exc.stdout or ""
        if isinstance(partial, bytes):
            partial = partial.decode("utf-8", errors="replace")
        return partial, f"docker logs {cname} timed out after {timeout}s"
    except OSError as exc:
        return "", f"docker logs {cname} failed: {exc}"


def main():
    LOGS_DIR.mkdir(parents=True, exist_ok=True)
    today = datetime.datetime.now().strftime("%Y-%m-%d")
    now = time.time()

    # 1. Archive raw HA + Bambu printer logs (last 24h, gzipped, 7-day retention)
    raw_out = LOGS_DIR / f"raw-ha-{today}.log.gz"
    raw_text, raw_err = fetch_docker_logs("homeassistant", 30)
    with gzip.open(raw_out, "wt", encoding="utf-8") as gz:
        gz.write(raw_text)
        if raw_err:
            gz.write(f"\n[{raw_err}]\n")

    # 2. Extract filtered warnings & errors across all 5 containers (30-day retention)
    err_lines = []
    if raw_err:
        err_lines.append(f"[homeassistant] {raw_err}")
    for cname in CONTAINERS:
        text, fetch_err = fetch_docker_logs(cname, 20)
        if fetch_err:
            err_lines.append(f"[{cname}] {fetch_err}")
        for line in text.splitlines():
            if ISSUE_RE.search(line) and not NOISE_RE.search(line):
                err_lines.append(f"[{cname}] {line}")

    # Include recent backup.log errors if present
    blog = STACK_DIR / "backups/backup.log"
    if blog.exists():
        tail = blog.read_text(encoding="utf-8", errors="ignore").splitlines()[-400:]
        for line in tail:
            if ISSUE_RE.search(line):
                err_lines.append(f"[backup] {line}")

    err_out = LOGS_DIR / f"errors-{today}.log"
    err_out.write_text("\n".join(err_lines) + ("\n" if err_lines else ""), encoding="utf-8")

    # 3. Gzip telemetry files older than 2 days
    for tf in LOGS_DIR.glob("telemetry-*.jsonl"):
        age_days = (now - tf.stat().st_mtime) / 86400.0
        if age_days >= 2.0:
            gz_path = tf.with_suffix(".jsonl.gz")
            with tf.open("rb") as src, gzip.open(gz_path, "wb") as dst:
                dst.write(src.read())
            tf.unlink()

    # 4. Enforce retention limits
    for f in LOGS_DIR.iterdir():
        if not f.is_file():
            continue
        age_days = (now - f.stat().st_mtime) / 86400.0
        if f.name.startswith("raw-ha-") and age_days > 7.5:
            f.unlink()
        elif (f.name.startswith("errors-") or f.name.startswith("telemetry-")) and age_days > 30.5:
            f.unlink()

    print(f"Archived diagnostics for {today}: {len(err_lines)} warning/error lines, raw HA log {raw_out.stat().st_size // 1024} KB gz.")


if __name__ == "__main__":
    main()
