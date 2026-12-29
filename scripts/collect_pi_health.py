#!/usr/bin/env python3
"""Lightweight Raspberry Pi host telemetry, VS Code monitor & 24h error feed.

Runs via user crontab every minute (~80ms runtime, 0 MB resident RAM).
- Writes atomic JSON to ha-config/www/pi_health.json for <bambu-system-health-v4>.
- Appends 5-minute telemetry samples to logs/telemetry-YYYY-MM-DD.jsonl (30-day retention).
"""
import datetime
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import time
import urllib.request
from zoneinfo import ZoneInfo

STACK_DIR = pathlib.Path(__file__).resolve().parent.parent
OUT_PATH = STACK_DIR / "ha-config/www/pi_health.json"
LOGS_DIR = STACK_DIR / "logs"
STATE_PATH = pathlib.Path("/tmp/pi_health_cpu.json")
MAX_HISTORY = 288  # 24h at 5-minute intervals
HISTORY_STEP_SEC = 300



def _env_value(key: str) -> str:
    """Read a setting from the process environment, then the stack's .env."""
    if os.environ.get(key):
        return os.environ[key].strip()
    try:
        for line in (STACK_DIR / ".env").read_text(encoding="utf-8").splitlines():
            k, sep, v = line.strip().partition("=")
            if sep and k.strip() == key:
                return v.strip().strip("'\"")
    except OSError:
        pass
    return ""


CONTAINERS = ["homeassistant", "syncthing", "spoolman", "spoolmansync-app", "project-vault"]
ERR_RE = re.compile(r"\b(ERROR|CRITICAL|Traceback|Exception|HMS|mismatch|RATE_LIMIT_EXCEEDED)\b", re.I)
WARN_RE = re.compile(r"\b(WARNING|WARN|Timeout|Failed)\b", re.I)
NOISE_RE = re.compile(r"(We found a custom integration|has not been tested by Home Assistant|Setting up .* took|Updating .* took|Setup of .* is taking|s6-rc-compile|habluetooth\.manager|CONCENTRATION_MICROGRAMS_PER_CUBIC_METER|via_device_id|uvicorn\.error\s+INFO|mjpeg\.go:126|NAT-PMP|UPnP)", re.I)


def read_cpu_pct() -> float:
    line = pathlib.Path("/proc/stat").read_text().splitlines()[0]
    parts = [int(x) for x in line.split()[1:]]
    idle = parts[3] + (parts[4] if len(parts) > 4 else 0)
    total = sum(parts)
    pct = 0.0
    if STATE_PATH.exists():
        try:
            prev = json.loads(STATE_PATH.read_text())
            dt = total - prev["total"]
            di = idle - prev["idle"]
            if dt > 0:
                pct = round(max(0.0, min(100.0, (1.0 - di / dt) * 100.0)), 1)
        except (OSError, ValueError, KeyError, TypeError):
            pass
    STATE_PATH.write_text(json.dumps({"total": total, "idle": idle}))
    return pct


def read_mem() -> dict:
    info = {}
    for line in pathlib.Path("/proc/meminfo").read_text().splitlines():
        if ":" not in line:
            continue
        k, v = line.split(":", 1)
        info[k.strip()] = int(v.strip().split()[0])
    total_mb = round(info.get("MemTotal", 0) / 1024.0, 1)
    avail_mb = round(info.get("MemAvailable", 0) / 1024.0, 1)
    used_mb = round(max(0.0, total_mb - avail_mb), 1)
    swap_total_mb = round(info.get("SwapTotal", 0) / 1024.0, 1)
    swap_free_mb = round(info.get("SwapFree", 0) / 1024.0, 1)
    swap_used_mb = round(max(0.0, swap_total_mb - swap_free_mb), 1)
    kernel_mb = round((info.get("SUnreclaim", 0) + info.get("KernelStack", 0) + info.get("PageTables", 0) + info.get("Shmem", 0)) / 1024.0, 1)
    return {
        "total_mb": total_mb,
        "used_mb": used_mb,
        "avail_mb": avail_mb,
        "kernel_mb": kernel_mb,
        "used_pct": round((used_mb / total_mb) * 100.0, 1) if total_mb else 0.0,
        "swap_total_mb": swap_total_mb,
        "swap_used_mb": swap_used_mb,
        "swap_pct": round((swap_used_mb / swap_total_mb) * 100.0, 1) if swap_total_mb else 0.0,
    }


def read_temp() -> dict:
    try:
        raw = int(pathlib.Path("/sys/class/thermal/thermal_zone0/temp").read_text().strip())
        c = round(raw / 1000.0, 1)
        f = round(c * 9.0 / 5.0 + 32.0, 1)
        return {"c": c, "f": f}
    except Exception:
        return {"c": None, "f": None}


def read_throttled() -> str:
    try:
        out = subprocess.check_output(["vcgencmd", "get_throttled"], text=True, timeout=2).strip()
        val = out.split("=")[-1].strip()
        return "OK" if val == "0x0" else val
    except Exception:
        return "Unknown"


def read_uptime() -> dict:
    sec = int(float(pathlib.Path("/proc/uptime").read_text().split()[0]))
    days, rem = divmod(sec, 86400)
    hours, rem = divmod(rem, 3600)
    mins, _ = divmod(rem, 60)
    parts = []
    if days:
        parts.append(f"{days}d")
    if hours or days:
        parts.append(f"{hours}h")
    parts.append(f"{mins}m")
    return {"seconds": sec, "human": " ".join(parts)}


def read_model() -> str:
    try:
        return pathlib.Path("/proc/device-tree/model").read_text().replace("\x00", "").strip()
    except Exception:
        return "Raspberry Pi"


def read_processes() -> tuple[dict, dict]:
    out = subprocess.check_output(["ps", "-eo", "pid=,ppid=,rss=,args="], text=True, timeout=3)
    stack = {"homeassistant": 0.0, "syncthing": 0.0, "spoolman": 0.0, "spoolmansync": 0.0, "project_vault": 0.0}
    vscode_total_mb = 0.0
    vscode_roots = []
    for line in out.splitlines():
        parts = line.strip().split(None, 3)
        if len(parts) < 4:
            continue
        pid, ppid, rss_kb, args = int(parts[0]), int(parts[1]), int(parts[2]), parts[3]
        rss_mb = rss_kb / 1024.0
        if "-m homeassistant" in args:
            stack["homeassistant"] += rss_mb
        elif "docker/index.js" in args or "syncthing" in args:
            stack["syncthing"] += rss_mb
        elif "spoolman.main:app" in args:
            stack["spoolman"] += rss_mb
        elif "next-server" in args:
            stack["spoolmansync"] += rss_mb
        elif "/app/server.py" in args:
            stack["project_vault"] += rss_mb
        if ".vscode-server" in args:
            vscode_total_mb += rss_mb
            if "bin/code-server" in args and "--start-server" in args:
                vscode_roots.append({"pid": pid, "ppid": ppid, "orphaned": ppid == 1})

    stack_rounded = {k: round(v, 1) for k, v in stack.items()}
    stack_rounded["total_mb"] = round(sum(stack.values()), 1)
    vscode = {
        "sessions": len(vscode_roots),
        "orphaned": sum(1 for r in vscode_roots if r["orphaned"]),
        "active": sum(1 for r in vscode_roots if not r["orphaned"]),
        "ram_mb": round(vscode_total_mb, 1),
    }
    return stack_rounded, vscode


def scan_recent_issues() -> dict:
    tz_local = ZoneInfo(_env_value("TZ") or "UTC")
    cleared_ts = 0
    clr_file = STACK_DIR / "ha-config/www/.logs_cleared_ts"
    if clr_file.exists():
        try:
            cleared_ts = int(clr_file.read_text(encoding="utf-8").strip())
        except Exception:
            cleared_ts = 0
    since_arg = f"{cleared_ts}" if cleared_ts > (time.time() - 86400) else "24h"
    err_count = 0
    warn_count = 0
    issues = []
    seen = set()
    per_container_cap = 5
    for cname in CONTAINERS:
        try:
            proc = subprocess.run(
                ["docker", "logs", "--since", since_arg, "--tail", "5000", "--timestamps", cname],
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                timeout=8,
            )
            if getattr(proc, "returncode", 0) != 0:
                continue  # optional container not installed
            lines = proc.stdout.splitlines()
        except (OSError, subprocess.SubprocessError) as exc:
            print(f"[collect_pi_health] log scan failed for {cname}: {exc}", file=sys.stderr)
            continue
        svc_items = 0
        for raw in reversed(lines):
            if NOISE_RE.search(raw):
                continue
            lvl = None
            if ERR_RE.search(raw):
                lvl = "ERR"
                err_count += 1
            elif WARN_RE.search(raw):
                lvl = "WARN"
                warn_count += 1
            else:
                continue
            if svc_items >= per_container_cap:
                continue
            ts_str = ""
            sort_ts = ""
            msg = raw
            if len(raw) > 20 and raw[4] == "-" and "T" in raw[:20]:
                iso_raw, _, msg = raw.partition(" ")
                sort_ts = iso_raw[:19]
                try:
                    dt_utc = datetime.datetime.fromisoformat(iso_raw.replace("Z", "+00:00"))
                    ts_str = dt_utc.astimezone(tz_local).strftime("%b %d %I:%M:%S %p %Z").replace(" 0", " ")
                except ValueError:
                    ts_str = iso_raw[:19].replace("T", " ")
            msg = re.sub(r"\x1b\[[0-9;]*m", "", msg).strip()
            dedupe_key = (cname, lvl, msg[:70])
            if dedupe_key in seen:
                continue
            seen.add(dedupe_key)
            issues.append({
                "_sort": sort_ts or ts_str,
                "ts": ts_str,
                "svc": cname.replace("-app", ""),
                "lvl": lvl,
                "msg": msg[:2000],
            })
            svc_items += 1
    issues.sort(key=lambda x: x.get("_sort", ""), reverse=True)
    clean_items = [{k: v for k, v in it.items() if k != "_sort"} for it in issues[:12]]
    return {
        "errors_24h": err_count,
        "warnings_24h": warn_count,
        "items": clean_items,
    }


def append_telemetry_log(sample: dict):
    try:
        LOGS_DIR.mkdir(parents=True, exist_ok=True)
        day = datetime.datetime.now().strftime("%Y-%m-%d")
        f = LOGS_DIR / f"telemetry-{day}.jsonl"
        with f.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(sample, separators=(",", ":")) + "\n")
    except OSError as exc:
        print(f"[collect_pi_health] failed appending telemetry: {exc}", file=sys.stderr)


def check_backup_trigger():
    trig = STACK_DIR / "ha-config/.trigger_backup"
    if not trig.exists():
        return
    try:
        trig.unlink()
        with (STACK_DIR / "backups/backup.log").open("a", encoding="utf-8") as logf:
            subprocess.Popen(
                [str(STACK_DIR / "backup-3dprints.sh")],
                cwd=str(STACK_DIR),
                stdout=logf,
                stderr=subprocess.STDOUT,
                start_new_session=True,
            )
    except OSError as exc:
        print(f"[collect_pi_health] failed starting backup script: {exc}", file=sys.stderr)



DEPLOY_REF_RE = re.compile(r"^[A-Za-z0-9._/-]+$")


def validate_deploy_ref(raw: str) -> str:
    ref = (raw or "").strip()
    if not ref or ref.startswith("-") or ".." in ref or not DEPLOY_REF_RE.match(ref):
        return ""
    return ref


DEPLOY_LOCK_PATH = pathlib.Path("/tmp/print-pi-deploying.json")


def check_deploy_trigger():
    trig = STACK_DIR / "ha-config/.trigger_deploy"
    if not trig.exists():
        return None
    try:
        raw = trig.read_text(encoding="utf-8").strip()
        trig.unlink()
        ref = validate_deploy_ref(raw)
        if not ref:
            return None
        LOGS_DIR.mkdir(parents=True, exist_ok=True)
        logf = (LOGS_DIR / "deploy.log").open("a", encoding="utf-8")
        proc = subprocess.Popen(
            [str(STACK_DIR / "deploy.sh"), ref, "--deployed-by", "ha-ui"],
            cwd=str(STACK_DIR),
            stdout=logf,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
        DEPLOY_LOCK_PATH.write_text(json.dumps({"ref": ref, "pid": proc.pid, "started_at": time.time()}), encoding="utf-8")
        return ref
    except Exception:
        return None


def get_active_deploy_ref():
    if not DEPLOY_LOCK_PATH.exists():
        return None
    try:
        info = json.loads(DEPLOY_LOCK_PATH.read_text(encoding="utf-8"))
        pid = int(info.get("pid", 0))
        started = float(info.get("started_at", 0))
        if pid > 0 and (time.time() - started) < 900:
            try:
                os.kill(pid, 0)
                cmdline_path = pathlib.Path(f"/proc/{pid}/cmdline")
                if cmdline_path.exists():
                    cmdline = cmdline_path.read_bytes().decode("utf-8", errors="ignore")
                    if "deploy.sh" not in cmdline:
                        DEPLOY_LOCK_PATH.unlink(missing_ok=True)
                        return None
                return info.get("ref")
            except (ProcessLookupError, FileNotFoundError):
                pass
        DEPLOY_LOCK_PATH.unlink(missing_ok=True)
    except (OSError, ValueError, TypeError):
        pass
    return None


def refresh_stack_version():
    ver_out = STACK_DIR / "ha-config/www/stack_version.json"
    last_path = STACK_DIR / "ha-config/.last_deploy.json"
    attempt_path = STACK_DIR / "ha-config/.last_deploy_attempt.json"
    prev = {}
    attempt = {}
    if last_path.exists():
        try:
            prev = json.loads(last_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            prev = {}
    if attempt_path.exists():
        try:
            attempt = json.loads(attempt_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            attempt = {}

    git_env = {**os.environ, "GIT_OPTIONAL_LOCKS": "0"}

    def git(*args):
        return subprocess.check_output(
            ["git", *args], cwd=str(STACK_DIR), env=git_env, text=True, stderr=subprocess.DEVNULL
        ).strip()

    try:
        version = (STACK_DIR / "VERSION").read_text(encoding="utf-8").strip() if (STACK_DIR / "VERSION").exists() else "2.0.0"
        commit = git("rev-parse", "--short", "HEAD")
        full_commit = git("rev-parse", "HEAD")
        subject = git("log", "-1", "--pretty=%s")
        try:
            branch = git("symbolic-ref", "--short", "HEAD")
        except Exception:
            branch = "detached"
        dirty = bool(git("status", "--porcelain"))
        force_fetch = "--force-fetch" in sys.argv
        fetch_stamp = pathlib.Path("/tmp/print-pi-last-git-fetch")
        should_fetch = force_fetch
        if not should_fetch:
            try:
                should_fetch = (not fetch_stamp.exists()) or ((time.time() - fetch_stamp.stat().st_mtime) >= 600)
            except Exception:
                should_fetch = True
        active_deploy = get_active_deploy_ref()
        if should_fetch and not active_deploy:
            import fcntl
            lock_fd = None
            try:
                lock_fd = open("/tmp/print-pi-deploy.lock", "a+", encoding="utf-8")
                try:
                    fcntl.flock(lock_fd.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                    subprocess.run(
                        ["git", "fetch", "--prune", "--tags", "origin"],
                        cwd=str(STACK_DIR),
                        env=git_env,
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                        timeout=10,
                    )
                    fetch_stamp.touch()
                except BlockingIOError:
                    # Deploy holds the lock; skip background fetch cleanly.
                    pass
            except (OSError, subprocess.SubprocessError) as exc:
                print(f"[collect_pi_health] git fetch failed: {exc}", file=sys.stderr)
            finally:
                if lock_fd is not None:
                    try:
                        fcntl.flock(lock_fd.fileno(), fcntl.LOCK_UN)
                    except OSError:
                        pass
                    lock_fd.close()
        branch_info = []
        branches = []
        try:
            raw_refs = git(
                "for-each-ref",
                "--sort=-committerdate",
                "--format=%(refname:short)|%(objectname:short)|%(committerdate:format:%b %d %H:%M)|%(subject)",
                "refs/remotes/origin",
            )
            for line in raw_refs.splitlines():
                parts = line.split("|", 3)
                if len(parts) != 4:
                    continue
                ref_short, sha, dt, subj = parts
                if not ref_short.startswith("origin/") or ref_short.endswith("/HEAD"):
                    continue
                name = ref_short.removeprefix("origin/")
                try:
                    bver = git("show", f"{ref_short}:VERSION")
                except Exception:
                    bver = ""
                branch_info.append({"name": name, "version": bver, "commit": sha, "date": dt, "subject": subj[:90]})
                branches.append(name)
        except Exception:
            branches = ["master"]
            branch_info = [{"name": "master", "commit": commit, "date": "", "subject": subject[:72]}]
        branch_info.sort(key=lambda b: (0 if b["name"] == "master" else 1))
        branches = [b["name"] for b in branch_info] or ["master"]
        if "master" not in branches:
            branches.insert(0, "master")
        tag_info = []
        last_master_tag = None
        try:
            raw_tags = git(
                "for-each-ref",
                "--sort=-creatordate",
                "--format=%(refname:short)|%(*objectname:short)|%(creatordate:format:%b %d %H:%M)",
                "refs/tags/deploy-*",
            )
            for line in raw_tags.splitlines()[:5]:
                parts = line.split("|", 2)
                if len(parts) == 3:
                    try:
                        tver = git("show", f"{parts[0]}:VERSION")
                    except Exception:
                        tver = ""
                    tag_info.append({"name": parts[0], "version": tver, "commit": parts[1], "date": parts[2]})
            last_master_tag = tag_info[0]["name"] if tag_info else None
        except Exception:
            last_master_tag = None

        js_version = prev.get("js_version")
        res_path = STACK_DIR / "ha-config/.storage/lovelace_resources"
        if res_path.exists():
            try:
                items = json.loads(res_path.read_text(encoding="utf-8")).get("data", {}).get("items", [])
                for it in items:
                    url = it.get("url", "")
                    if "bambu-hub-cards.js" in url:
                        m = re.search(r"[?&]v=(\d+)", url)
                        if m:
                            js_version = int(m.group(1))
            except (OSError, ValueError, KeyError, TypeError) as exc:
                print(f"[collect_pi_health] failed reading lovelace_resources: {exc}", file=sys.stderr)

        payload = {
            "version": version,
            "branch": branch,
            "commit": commit,
            "full_commit": full_commit,
            "subject": subject,
            "dirty": dirty,
            "deployed_at": prev.get("deployed_at"),
            "deployed_by": prev.get("deployed_by"),
            "previous_ref": prev.get("previous_ref"),
            "previous_commit": prev.get("previous_commit"),
            "deploy_tag": prev.get("deploy_tag") or last_master_tag,
            "last_master_tag": last_master_tag,
            "js_version": js_version,
            "verify_status": (attempt.get("result") or attempt.get("verify_status") or prev.get("verify_status")),
            "last_pass_commit": prev.get("commit"),
            "last_pass_at": prev.get("deployed_at"),
            "last_attempt": (
                {
                    "result": attempt.get("result") or attempt.get("verify_status"),
                    "verify_status": attempt.get("verify_status") or attempt.get("result"),
                    "step": attempt.get("step"),
                    "error": attempt.get("error"),
                    "ref": attempt.get("ref"),
                    "commit": attempt.get("commit"),
                    "deployed_at": attempt.get("deployed_at"),
                    "deployed_by": attempt.get("deployed_by"),
                    "actions": attempt.get("actions") or [],
                }
                if attempt else None
            ),
            "branches": branches,
            "branch_info": branch_info,
            "tag_info": tag_info,
            "deploying_ref": get_active_deploy_ref(),
            "refreshed_at": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        }
        tmp = ver_out.with_suffix(".tmp")
        tmp.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
        tmp.replace(ver_out)
    except (OSError, subprocess.SubprocessError, ValueError):
        # Expected on non-repo dirs, missing git, fetch timeout, or bad JSON.
        pass
    except Exception:
        # Programming errors (NameError etc.) must be visible. A bare
        # `except: pass` here hid a missing `import sys` for weeks (10.1.1).
        import traceback
        print("refresh_stack_version failed:", file=sys.stderr)
        traceback.print_exc()



def read_firmware_state(prev_fw_history):
    """Read current Bambu Lab firmware versions from HA device registry and track history."""
    reg_path = STACK_DIR / "ha-config/.storage/core.device_registry"
    devices = []
    try:
        reg = json.loads(reg_path.read_text(encoding="utf-8"))
        for d in reg.get("data", {}).get("devices", []):
            if d.get("manufacturer") == "Bambu Lab" and d.get("sw_version"):
                devices.append({
                    "name": d.get("name") or d.get("model") or "Bambu Device",
                    "model": d.get("model") or "",
                    "sw_ver": str(d.get("sw_version") or "").strip(),
                    "hw_ver": str(d.get("hw_version") or "").strip(),
                    "serial": str(d.get("serial_number") or "").strip(),
                })
    except (OSError, ValueError):
        return [], list(prev_fw_history or [])

    devices.sort(key=lambda x: (0 if "X2D" in x["model"].upper() else 1, x["name"]))
    hist = list(prev_fw_history or [])
    last_by_dev = {}
    for entry in hist:
        if entry.get("device"):
            last_by_dev[entry["device"]] = entry.get("to_ver", "")

    now_ts = int(time.time())
    now_str = datetime.datetime.now().strftime("%Y-%m-%d %H:%M")
    for dev in devices:
        key = dev["name"]
        cur = dev["sw_ver"]
        if not cur:
            continue
        prev = last_by_dev.get(key)
        if prev != cur:
            hist.append({
                "ts": now_ts,
                "date": now_str,
                "device": key,
                "model": dev["model"],
                "hw_ver": dev["hw_ver"],
                "from_ver": prev or "",
                "to_ver": cur,
            })
            last_by_dev[key] = cur
    return devices, hist[-50:]

def main():
    check_backup_trigger()
    check_deploy_trigger()
    refresh_stack_version()
    now = int(time.time())
    load1, load5, load15 = [round(x, 2) for x in os.getloadavg()]
    cpu_pct = read_cpu_pct()
    mem = read_mem()
    temp = read_temp()
    throttled = read_throttled()
    uptime = read_uptime()
    du = shutil.disk_usage("/")
    disk = {
        "total_gb": round(du.total / (1024 ** 3), 1),
        "used_gb": round(du.used / (1024 ** 3), 1),
        "avail_gb": round(du.free / (1024 ** 3), 1),
        "used_pct": round((du.used / du.total) * 100.0, 1),
    }
    stack_ram, vscode = read_processes()
    recent_issues = scan_recent_issues()

    history = []
    prev_fw_history = []
    if OUT_PATH.exists():
        try:
            prev = json.loads(OUT_PATH.read_text(encoding="utf-8"))
            history = prev.get("history", [])
            prev_fw_history = prev.get("firmware_history", [])
        except Exception:
            history = []
            prev_fw_history = []
    firmware, firmware_history = read_firmware_state(prev_fw_history)

    if not history or (now - int(history[-1].get("ts", 0))) >= HISTORY_STEP_SEC:
        sample = {
            "ts": now,
            "local": datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "cpu": cpu_pct,
            "load1": load1,
            "ram_pct": mem["used_pct"],
            "ram_mb": mem["used_mb"],
            "swap_mb": mem["swap_used_mb"],
            "temp_f": temp["f"],
            "stack_mb": stack_ram["total_mb"],
            "vsc_mb": vscode["ram_mb"],
            "vsc_sess": vscode["sessions"],
        }
        history.append(sample)
        history = history[-MAX_HISTORY:]
        append_telemetry_log(sample)

    ender_pi = fetch_ender_pi_health(now)
    payload = {
        "ts": now,
        "ender_pi": ender_pi,
        "model": read_model(),
        "uptime": uptime,
        "cpu_pct": cpu_pct,
        "load": [load1, load5, load15],
        "temp": temp,
        "throttled": throttled,
        "mem": mem,
        "disk": disk,
        "stack_ram": stack_ram,
        "vscode": vscode,
        "recent_issues": recent_issues,
        "firmware": firmware,
        "firmware_history": firmware_history,
        "history": history,
    }
    tmp = OUT_PATH.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    tmp.replace(OUT_PATH)


def _read_ender_moonraker_url() -> str:
    url = os.environ.get("ENDER_MOONRAKER_URL", "").strip()
    if url:
        return url
    env_p = STACK_DIR / ".env"
    if env_p.exists():
        for line in env_p.read_text(encoding="utf-8").splitlines():
            s = line.strip()
            if s.startswith("ENDER_MOONRAKER_URL="):
                return s.split("=", 1)[1].strip().strip("'\"")
    return ""


def fetch_ender_pi_health(now_ts: float) -> dict:
    """Lightweight 2s Moonraker health snapshot; never raises or slows down print-pi."""
    url = _read_ender_moonraker_url().rstrip("/")
    if not url:
        return {"configured": False, "online": False}
    try:
        info = json.loads(urllib.request.urlopen(f"{url}/printer/info", timeout=2).read()).get("result", {})
        proc = json.loads(urllib.request.urlopen(f"{url}/machine/proc_stats", timeout=2).read()).get("result", {})
        sysi = json.loads(urllib.request.urlopen(f"{url}/machine/system_info", timeout=2).read()).get("result", {}).get("system_info", {})
        cpu_temp = proc.get("cpu_temp")
        sys_mem = proc.get("system_memory") or {}
        mem_tot = round((sys_mem.get("total") or 0) / 1024, 1)
        mem_avail = round((sys_mem.get("available") or 0) / 1024, 1)
        mem_used = round(max(0.0, mem_tot - mem_avail), 1) if mem_tot else None
        last_cfg = STACK_DIR / "backups/ender-config/printer.cfg"
        return {
            "configured": True,
            "online": True,
            "url": url,
            "hostname": info.get("hostname") or "klipper-pi",
            "klipper_state": info.get("state") or "unknown",
            "klipper_version": info.get("software_version") or "",
            "cpu_temp_c": round(float(cpu_temp), 1) if cpu_temp is not None else None,
            "mem_used_mb": mem_used,
            "mem_total_mb": mem_tot or None,
            "model": (sysi.get("cpu_info") or {}).get("model") or "Pi Zero 2 W",
            "last_backup_ts": int(last_cfg.stat().st_mtime) if last_cfg.exists() else None,
            "checked_ts": int(now_ts),
        }
    except Exception:
        last_cfg = STACK_DIR / "backups/ender-config/printer.cfg"
        return {
            "configured": True,
            "online": False,
            "url": url,
            "last_backup_ts": int(last_cfg.stat().st_mtime) if last_cfg.exists() else None,
            "checked_ts": int(now_ts),
        }


if __name__ == "__main__":
    main()
