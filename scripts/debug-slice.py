#!/usr/bin/env python3
"""Human-friendly time-slice debugger for print-pi & X2D.

Examples:
  ~/3dprint-stack/scripts/debug-slice.py                         # Last 24h health + errors summary
  ~/3dprint-stack/scripts/debug-slice.py "2026-12-14 18:30"      # +/- 15 min around 6:30 PM
  ~/3dprint-stack/scripts/debug-slice.py "2026-12-14 18:30" -w 30
"""
import argparse
import datetime
import gzip
import json
import pathlib
import subprocess

STACK_DIR = pathlib.Path(__file__).resolve().parent.parent
LOGS_DIR = STACK_DIR / "logs"
PI_HEALTH = (
    STACK_DIR / "files/state/pi_health.json"
    if (STACK_DIR / "files/state/pi_health.json").exists()
    else STACK_DIR / "ha-config/www/pi_health.json"
)
CONTAINERS = ["homeassistant", "syncthing", "spoolman", "spoolmansync-app", "project-vault"]


def load_telemetry_for_day(day: str) -> list[dict]:
    rows = []
    p_raw = LOGS_DIR / f"telemetry-{day}.jsonl"
    p_gz = LOGS_DIR / f"telemetry-{day}.jsonl.gz"
    if p_raw.exists():
        lines = p_raw.read_text(encoding="utf-8", errors="ignore").splitlines()
    elif p_gz.exists():
        lines = gzip.open(p_gz, "rt", encoding="utf-8", errors="ignore").read().splitlines()
    else:
        return rows
    for ln in lines:
        try:
            rows.append(json.loads(ln))
        except ValueError:
            pass
    return rows


def show_recent():
    print("=== PRINT-PI LIVE HEALTH & 24H SUMMARY ===")
    if PI_HEALTH.exists():
        d = json.loads(PI_HEALTH.read_text(encoding="utf-8"))
        m = d.get("mem", {})
        s = d.get("stack_ram", {})
        v = d.get("vscode", {})
        ri = d.get("recent_issues", {})
        print(f"Model:    {d.get('model')}  |  Uptime: {d.get('uptime', {}).get('human')}")
        print(f"CPU:      {d.get('cpu_pct')}%  |  Load: {d.get('load')}  |  Temp: {d.get('temp', {}).get('f')}F ({d.get('temp', {}).get('c')}C)  |  Throttle: {d.get('throttled')}")
        print(f"Memory:   {m.get('used_mb')} / {m.get('total_mb')} MB ({m.get('used_pct')}%)  |  zram: {m.get('swap_used_mb')} MB")
        print(f"RAM Split: Stack={s.get('total_mb')}M (HA {s.get('homeassistant')}M, Syncthing {s.get('syncthing')}M, Spoolman {s.get('spoolman')}M) | VS Code={v.get('ram_mb')}M ({v.get('active')} active, {v.get('orphaned')} orphaned)")
        print(f"24h Logs: {ri.get('errors_24h', 0)} errors, {ri.get('warnings_24h', 0)} warnings")
        items = ri.get("items", [])
        if items:
            print("\n--- Latest Warnings / Errors (24h) ---")
            for it in items:
                print(f"  [{it['ts']}] [{it['svc']}] {it['lvl']}: {it['msg']}")
        else:
            print("\nNo recent warnings or errors in the last 24h.")
    else:
        print("pi_health.json not found yet.")


def show_slice(target_str: str, window_min: int):
    target = datetime.datetime.strptime(target_str, "%Y-%m-%d %H:%M")
    t_start = target - datetime.timedelta(minutes=window_min)
    t_end = target + datetime.timedelta(minutes=window_min)
    ts_lo, ts_hi = int(t_start.timestamp()), int(t_end.timestamp())

    print(f"=== DEBUG SLICE: {t_start.strftime('%Y-%m-%d %H:%M')} .. {t_end.strftime('%Y-%m-%d %H:%M')} (+/- {window_min}m) ===")

    days = sorted({t_start.strftime("%Y-%m-%d"), t_end.strftime("%Y-%m-%d")})
    samples = []
    for day in days:
        for r in load_telemetry_for_day(day):
            if ts_lo <= int(r.get("ts", 0)) <= ts_hi:
                samples.append(r)

    print(f"\n--- Pi Telemetry ({len(samples)} samples) ---")
    if samples:
        for r in samples:
            print(f"  {r.get('local', '')}  CPU={r.get('cpu')}%  Load={r.get('load1')}  RAM={r.get('ram_pct')}% ({r.get('ram_mb')}M)  Temp={r.get('temp_f')}F  Stack={r.get('stack_mb')}M  VSCode={r.get('vsc_mb')}M")
    else:
        print("  (No archived 5-minute telemetry samples in this window yet.)")

    print("\n--- Container & Printer Logs in Window ---")
    since_iso = t_start.astimezone().isoformat()
    until_iso = t_end.astimezone().isoformat()
    found = 0
    for cname in CONTAINERS:
        proc = subprocess.run(
            ["docker", "logs", "--since", since_iso, "--until", until_iso, "--timestamps", cname],
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            timeout=15,
        )
        lines = [ln for ln in proc.stdout.splitlines() if ln.strip()]
        if lines:
            found += len(lines)
            print(f"\n[{cname}] ({len(lines)} lines, showing up to 40):")
            for ln in lines[-40:]:
                print(f"  {ln}")
    if not found:
        # Check archived raw-ha-YYYY-MM-DD.log.gz covering target day (and adjacent day for UTC boundary)
        arch_days = sorted({
            (t_start - datetime.timedelta(days=1)).strftime("%Y-%m-%d"),
            *days,
            (t_end + datetime.timedelta(days=1)).strftime("%Y-%m-%d"),
        })
        lo_local = t_start.astimezone()
        hi_local = t_end.astimezone()
        arch_hits = []
        for day in arch_days:
            gz = LOGS_DIR / f"raw-ha-{day}.log.gz"
            if not gz.is_file():
                continue
            try:
                with gzip.open(gz, "rt", encoding="utf-8", errors="ignore") as fh:
                    for ln in fh:
                        ln = ln.rstrip("\n")
                        if not ln:
                            continue
                        ts_tok = ln.split(" ", 1)[0]
                        dt_local = None
                        if len(ts_tok) >= 19 and "T" in ts_tok[:11] and ts_tok.endswith("Z"):
                            try:
                                dt_local = datetime.datetime.fromisoformat(ts_tok[:19] + "+00:00").astimezone()
                            except ValueError:
                                dt_local = None
                        elif len(ln) >= 19 and ln[4] == "-" and ln[7] == "-" and ln[10] == " ":
                            try:
                                dt_local = datetime.datetime.strptime(ln[:19], "%Y-%m-%d %H:%M:%S").astimezone()
                            except ValueError:
                                dt_local = None
                        if dt_local is not None and lo_local <= dt_local <= hi_local:
                            arch_hits.append((gz.name, ln))
            except OSError:
                continue
        if arch_hits:
            print(f"\n[homeassistant raw archive] ({len(arch_hits)} lines, showing up to 40):")
            for _, ln in arch_hits[-40:]:
                print(f"  {ln}")
        else:
            for day in days:
                ef = LOGS_DIR / f"errors-{day}.log"
                if ef.exists():
                    print(f"\n(Checked archived {ef.name}:)")
                    for ln in ef.read_text(encoding="utf-8", errors="ignore").splitlines():
                        print(f"  {ln}")


def main():
    ap = argparse.ArgumentParser(description="Inspect Pi telemetry and stack/printer logs for a slice of time.")
    ap.add_argument("timestamp", nargs="?", help='Local timestamp like "2026-12-14 18:30" (omit for 24h summary)')
    ap.add_argument("-w", "--window", type=int, default=15, help="Minutes before/after timestamp (default: 15)")
    args = ap.parse_args()
    if not args.timestamp:
        show_recent()
    else:
        show_slice(args.timestamp, args.window)


if __name__ == "__main__":
    main()
