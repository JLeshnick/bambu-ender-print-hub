#!/usr/bin/env python3
"""Configure this stack for your printers. Safe to re-run whenever something changes.

Interactive:
  python3 setup.py

Scripted:
  python3 setup.py --yes --printers bambu --bambu-prefix x2d_00m00a000000000 --ha-url http://192.168.1.10:8123
  python3 setup.py --yes --printers ender --moonraker-url http://192.168.1.20:7125 --ha-url http://192.168.1.10:8123

What it writes:
  .env                                             (private, never committed; existing tokens are kept)
  ha-config/www/bambu-hub/core/site-config.js      dashboard settings
  ha-config/automations.yaml, configuration.yaml   your Bambu entity prefix; unused printers' automations off
  ha-config/dashboard-3d-printing.json             your Bambu entity prefix; AMS tab only with a Bambu
"""
import argparse
import json
import os
import re
import sys
from pathlib import Path
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

ROOT = Path(__file__).resolve().parent
ENV_PATH = ROOT / ".env"
SITE_JS = ROOT / "ha-config/www/bambu-hub/core/site-config.js"
AUTOMATIONS = ROOT / "ha-config/automations.yaml"
DASHBOARD = ROOT / "ha-config/dashboard-3d-printing.json"
PLACEHOLDER_PREFIX = "x2d_00m00a" + "0" * 9
OFF_LINE = "  initial_state: false  # set by setup.py: printer not installed\n"
# These carry a historical x2d_ id but watch the stack itself, so they stay on for everyone.
SHARED_AUTOMATIONS = {"x2d_urgent_backup_stale", "x2d_urgent_stack_health_alert", "x2d_low_spool_alert"}
AMS_TAB = {
    "key": "spoolmansync",
    "label": "AMS Sync",
    "title": "SpoolmanSync (AMS \u2194 Spoolman)",
    "lan_port": 3000,
    "ts_port": 8445,
}


def write(path: Path, text: str) -> None:
    path.write_text(text, encoding="utf-8", newline="\n")


def read_env() -> dict:
    out = {}
    if ENV_PATH.exists():
        for line in ENV_PATH.read_text(encoding="utf-8").splitlines():
            key, sep, val = line.strip().partition("=")
            if sep and not key.startswith("#"):
                out[key.strip()] = val.strip().strip("'\"")
    return out


def write_env(values: dict) -> None:
    """Update keys in place (starting from .env.example) and leave everything else alone."""
    src = ENV_PATH if ENV_PATH.exists() else ROOT / ".env.example"
    lines, seen = [], set()
    for line in src.read_text(encoding="utf-8").splitlines():
        key = line.partition("=")[0].strip()
        if "=" in line and key in values:
            line = f"{key}={values[key]}"
            seen.add(key)
        lines.append(line)
    lines += [f"{k}={v}" for k, v in values.items() if k not in seen]
    # Create with owner-only permissions: this file will hold your Home Assistant token.
    fd = os.open(ENV_PATH, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("\n".join(lines) + "\n")
    os.chmod(ENV_PATH, 0o600)


def site_value(name: str) -> str:
    m = re.search(rf'^  {name}: "([^"]*)"', SITE_JS.read_text(encoding="utf-8"), re.M)
    return m.group(1) if m else ""


def parse_printers(raw: str) -> list:
    items = {p.strip().lower() for p in raw.split(",") if p.strip()}
    if items == {"both"}:
        items = {"bambu", "ender"}
    if not items or items - {"bambu", "ender"}:
        raise ValueError("choose bambu, ender, or bambu,ender")
    return [p for p in ("bambu", "ender") if p in items]


def parse_prefix(raw: str) -> str:
    val = raw.strip().lower()
    m = re.fullmatch(r"sensor\.([a-z0-9_]+)_print_status", val)
    val = m.group(1) if m else val
    if not re.fullmatch(r"[a-z0-9]+(_[a-z0-9]+)*", val):
        raise ValueError("use only letters, digits and underscores, e.g. x2d_00m00a000000000")
    return val


def parse_url(raw: str) -> str:
    val = raw.strip().rstrip("/")
    parts = urlsplit(val)
    if parts.scheme not in ("http", "https") or not parts.hostname or re.search(r"[\s\"'\\`]", val):
        raise ValueError("enter a full address, e.g. http://192.168.1.20:7125")
    return val


def parse_tz(raw: str) -> str:
    try:
        ZoneInfo(raw.strip())
    except (ZoneInfoNotFoundError, ValueError, OSError) as exc:
        raise ValueError("unknown time zone, e.g. America/New_York or Europe/Berlin") from exc
    return raw.strip()


def parse_unit(raw: str) -> str:
    val = raw.strip().upper().replace("°", "")
    if val not in ("F", "C"):
        raise ValueError("enter F or C")
    return val


def parse_yes(raw: str) -> bool:
    val = str(raw).strip().lower()
    if val not in ("y", "yes", "n", "no"):
        raise ValueError("enter y or n")
    return val.startswith("y")


def ask(given, question: str, default: str, parse, interactive: bool):
    """Return a validated answer from the flag, the prompt, or the default."""
    if given is not None or not interactive:
        try:
            return parse(given if given is not None else default)
        except ValueError as exc:
            sys.exit(f"ERROR: {question}: {exc}")
    while True:
        raw = input(f"{question} [{default}]: ").strip() or default
        try:
            return parse(raw)
        except ValueError as exc:
            print(f"  {exc}")


def set_automations(prefix_old: str, prefix_new: str, printers: list) -> None:
    text = AUTOMATIONS.read_text(encoding="utf-8").replace(OFF_LINE, "").replace(prefix_old, prefix_new)
    out = []
    for block in re.split(r"(?m)^(?=- id: )", text):
        m = re.match(r"- id: (\S+)\n", block)
        if m and m.group(1) not in SHARED_AUTOMATIONS:
            owner = "ender" if m.group(1).startswith("ender_") else "bambu"
            if owner not in printers:
                block = block[: m.end()] + OFF_LINE + block[m.end():]
        out.append(block)
    write(AUTOMATIONS, "".join(out))


def set_dashboard(prefix_old: str, prefix_new: str, printers: list) -> None:
    cfg = json.loads(DASHBOARD.read_text(encoding="utf-8").replace(prefix_old, prefix_new))
    for view in cfg["views"]:
        for card in view.get("cards", []):
            if card.get("type") == "custom:bambu-iframe-v4":
                tabs = [t for t in card["tabs"] if t["key"] != AMS_TAB["key"]]
                card["tabs"] = tabs + ([dict(AMS_TAB)] if "bambu" in printers else [])
    write(DASHBOARD, json.dumps(cfg, indent=2) + "\n")


def replace_prefix(old: str, new: str) -> None:
    """Keep configuration.yaml, built-in defaults and the offline tests on the same prefix."""
    if old == new:
        return
    paths = [ROOT / rel for rel in ("ha-config/configuration.yaml", "ha-config/log_print.py", "vault/server.py",
                                    "backup-3dprints.sh", "deploy.sh", "dev/fixtures.js")]
    paths += [p for p in (ROOT / "tests").rglob("*") if p.suffix in (".py", ".mjs")]
    for p in paths:
        text = p.read_text(encoding="utf-8")
        if old in text:
            write(p, text.replace(old, new))


def set_site(printers: list, prefix: str, moonraker: str, mainsail: str, unit: str) -> None:
    text = SITE_JS.read_text(encoding="utf-8")
    for key, val in {
        "printers": printers,
        "bambuPrefix": prefix,
        "moonrakerUrl": moonraker,
        "mainsailUrl": mainsail,
        "tempUnit": f"°{unit}",
    }.items():
        line = f"  {key}: {json.dumps(val, ensure_ascii=False)},"
        text, n = re.subn(rf"(?m)^  {key}: .*,$", lambda _m, ln=line: ln, text)
        if n != 1:
            sys.exit(f"ERROR: could not find '{key}' in {SITE_JS}")
    write(SITE_JS, text)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--printers", help="bambu, ender, or bambu,ender")
    ap.add_argument("--bambu-prefix", help="Bambu entity prefix from Home Assistant")
    ap.add_argument("--moonraker-url", help="Moonraker address of the Klipper printer")
    ap.add_argument("--mainsail-url", help="Mainsail/Fluidd address (default: Moonraker host, port 80)")
    ap.add_argument("--ha-url", help="address you open Home Assistant with")
    ap.add_argument("--timezone", help="e.g. America/New_York")
    ap.add_argument("--temp-unit", help="F or C; must match Home Assistant")
    ap.add_argument("--sync", help="y to run Syncthing for a shared .3mf folder")
    ap.add_argument("--yes", action="store_true", help="no questions; use flags and defaults")
    args = ap.parse_args()
    interactive = not args.yes

    env = read_env()
    old_prefix = site_value("bambuPrefix") or PLACEHOLDER_PREFIX

    printers = ask(args.printers, "Which printers? (bambu / ender / both)", env.get("PRINTERS") or "both", parse_printers, interactive)
    prefix, moonraker, mainsail = old_prefix, site_value("moonrakerUrl"), site_value("mainsailUrl")
    if "bambu" in printers:
        if interactive and not args.bambu_prefix:
            print("\nIn Home Assistant, open Settings > Tools > States and search 'print_status'.\n"
                  "Paste that whole entity ID, or press Enter to fill it in later by re-running this script.")
        prefix = ask(args.bambu_prefix, "Bambu entity prefix", old_prefix, parse_prefix, interactive)
    if "ender" in printers:
        moonraker = ask(args.moonraker_url, "Moonraker address", moonraker, parse_url, interactive)
        derived = f"{urlsplit(moonraker).scheme}://{urlsplit(moonraker).hostname}"
        mainsail = ask(args.mainsail_url, "Mainsail/Fluidd address", derived, parse_url, interactive)
    ha_url = ask(args.ha_url, "Home Assistant address (as typed in your browser)",
                 env.get("HA_PUBLIC_URL") or "http://homeassistant.local:8123", parse_url, interactive)
    tz = ask(args.timezone, "Time zone", env.get("TZ") or "Etc/UTC", parse_tz, interactive)
    unit = ask(args.temp_unit, "Temperature unit in Home Assistant (F / C)", site_value("tempUnit") or "F", parse_unit, interactive)
    had_sync = "sync" in env.get("COMPOSE_PROFILES", "").split(",")
    sync = ask(args.sync, "Run Syncthing to share a .3mf folder with your computer? (y / n)", "y" if had_sync else "n", parse_yes, interactive)

    origins = [o.strip() for o in env.get("VAULT_ALLOWED_ORIGINS", "").split(",") if o.strip()]
    if ha_url not in origins:
        origins.append(ha_url)
    write_env({
        "TZ": tz,
        "STACK_UID": str(os.getuid() if hasattr(os, "getuid") else 1000),
        "STACK_GID": str(os.getgid() if hasattr(os, "getgid") else 1000),
        "PRINTERS": ",".join(printers),
        "COMPOSE_PROFILES": ",".join((["bambu"] if "bambu" in printers else []) + (["sync"] if sync else [])),
        "PRINTER_PREFIX": prefix,
        "ENDER_MOONRAKER_URL": moonraker if "ender" in printers else "",
        "HA_PUBLIC_URL": ha_url,
        "VAULT_ALLOWED_ORIGINS": ",".join(origins),
    })
    set_site(printers, prefix, moonraker, mainsail, unit)
    set_automations(old_prefix, prefix, printers)
    set_dashboard(old_prefix, prefix, printers)
    replace_prefix(old_prefix, prefix)

    # Create bind-mount folders now; otherwise Docker creates them owned by root.
    for rel in ("files/db", "files/state", "files/snapshots", "files/timelapses", "files/.x2d-3mf-cache", "files/printed-3mf",
                "files/projects/library", "files/syncthing-config", "ha-config/.storage", "ha-config/backups", "backups", "logs"):
        (ROOT / rel).mkdir(parents=True, exist_ok=True)

    print(f"\nConfigured for: {', '.join(printers)}")
    if "bambu" in printers and prefix == PLACEHOLDER_PREFIX:
        print("NOTE: the Bambu prefix is still the placeholder. Re-run this after adding the printer to Home Assistant.")
    if not env.get("HA_TOKEN"):
        print("NOTE: HA_TOKEN in .env is still blank. See the README for creating one.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
