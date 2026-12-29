#!/usr/bin/env python3
"""Outside-HA health watchdog for print-pi (END-2).

Runs from host cron independently of Home Assistant (and optionally from klipper-pi
watching print-pi over LAN). Probes HTTP health endpoints, alerts Discord once
per outage after `threshold` consecutive failures, and sends a single recovery
notice when the service comes back. Also flushes the Discord outbox on local runs.
"""
import argparse
import json
import os
import pathlib
import sys
import urllib.error
import urllib.request

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
STACK_DIR = SCRIPT_DIR.parent
for _cand in (STACK_DIR / "ha-config", SCRIPT_DIR):
    if (_cand / "notify_discord.py").exists() and str(_cand) not in sys.path:
        sys.path.insert(0, str(_cand))
        break

import notify_discord  # noqa: E402

DEFAULT_STATE_FILE = pathlib.Path("/tmp/outside_watchdog_state.json")
DEFAULT_LOCAL_TARGETS = [
    ("Home Assistant", "http://127.0.0.1:8123/manifest.json"),
    ("Project Vault", "http://127.0.0.1:8124/api/health"),
    ("Spoolman", "http://127.0.0.1:7912/api/v1/info"),
]


def _probe_http(url: str, timeout: float = 5.0) -> tuple[bool, str]:
    req = urllib.request.Request(url, method="GET", headers={"User-Agent": "BambuWatchdog/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            ok = 200 <= resp.status < 300
            return ok, f"HTTP {resp.status}"
    except urllib.error.HTTPError as exc:
        return False, f"HTTP {exc.code}"
    except (urllib.error.URLError, OSError) as exc:
        return False, str(exc)


def _load_state(state_file: pathlib.Path) -> dict:
    if not state_file.exists():
        return {}
    try:
        data = json.loads(state_file.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_state(state_file: pathlib.Path, state: dict) -> None:
    try:
        state_file.parent.mkdir(parents=True, exist_ok=True)
        tmp = state_file.with_name(f".{state_file.name}.tmp.{os.getpid()}")
        tmp.write_text(json.dumps(state, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, state_file)
    except OSError as exc:
        print(f"[outside_watchdog] failed writing state {state_file}: {exc}", file=sys.stderr)


def run_checks(
    targets: list[tuple[str, str]],
    state_file: pathlib.Path = DEFAULT_STATE_FILE,
    threshold: int = 5,
    timeout: float = 5.0,
    sender_label: str = "print-pi",
    dry_run: bool = False,
) -> dict:
    state = _load_state(state_file)
    results = {}
    for name, url in targets:
        ok, info = _probe_http(url, timeout=timeout)
        entry = state.get(name) if isinstance(state.get(name), dict) else {"fails": 0, "alerted": False}
        if ok:
            if entry.get("alerted") and not dry_run:
                notify_discord.send_alert(
                    f"Recovered: {name} ({sender_label})",
                    f"{name} ({url}) is responding again ({info}).",
                    level="ok",
                )
            entry = {"fails": 0, "alerted": False}
        else:
            entry["fails"] = int(entry.get("fails") or 0) + 1
            if entry["fails"] >= threshold and not entry.get("alerted"):
                if not dry_run:
                    sent, send_info = notify_discord.send_urgent_alert(
                        f"Watchdog: {name} Unreachable",
                        f"{sender_label} watchdog failed to reach {name} ({url}) {entry['fails']} consecutive times ({info}).",
                        level="error",
                        printer_label=sender_label,
                    )
                    if sent:
                        entry["alerted"] = True
                    else:
                        print(f"[outside_watchdog] Discord alert failed for {name}: {send_info}", file=sys.stderr)
                else:
                    entry["would_alert"] = True
        state[name] = entry
        results[name] = {"ok": ok, "info": info, **entry}

    if not dry_run:
        _save_state(state_file, state)
    return results


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Outside-HA HTTP watchdog with Discord alerts")
    parser.add_argument("--remote", help="Probe a remote host base URL (e.g. http://192.168.1.10) instead of localhost")
    parser.add_argument("--sender", default="print-pi", help="Label for where this watchdog runs (e.g. klipper-pi)")
    parser.add_argument("--threshold", type=int, default=5, help="Consecutive failures before alerting")
    parser.add_argument("--timeout", type=float, default=5.0, help="HTTP probe timeout in seconds")
    parser.add_argument("--state-file", default=str(DEFAULT_STATE_FILE), help="Path to JSON state file")
    parser.add_argument("--no-flush", action="store_true", help="Skip flushing Discord outbox")
    parser.add_argument("--dry-run", action="store_true", help="Do not send Discord messages or persist state")
    args = parser.parse_args(argv)

    if args.remote:
        base = args.remote.rstrip("/")
        targets = [
            ("print-pi Home Assistant", f"{base}:8123/manifest.json"),
            ("print-pi Project Vault", f"{base}:8124/api/health"),
        ]
    else:
        targets = DEFAULT_LOCAL_TARGETS

    results = run_checks(
        targets,
        state_file=pathlib.Path(args.state_file),
        threshold=max(1, args.threshold),
        timeout=max(1.0, args.timeout),
        sender_label=args.sender,
        dry_run=args.dry_run,
    )

    outbox_res = None
    if not args.remote and not args.no_flush and not args.dry_run:
        outbox_res = notify_discord.flush_outbox()

    out = {"targets": results}
    if outbox_res is not None:
        out["outbox"] = outbox_res
    print(json.dumps(out))
    return 0 if all(v["ok"] for v in results.values()) else 1


if __name__ == "__main__":
    sys.exit(main())
