"""Reusable stub harness for running deploy.sh, verify-stack.sh, and backup-3dprints.sh.

Creates an isolated temp directory containing:
- a bare git origin (`origin.git`)
- a dev clone (`dev`) to author commits on branches pushed to origin
- a Pi-style checkout (`home/3dprint-stack`) with HOME pointed at `home/`
- stub `docker`, `curl`, `crontab`, and `rclone` executables on PATH
- a lightweight localhost HTTP server standing in for HA, Vault, Spoolman, SpoolmanSync, and Syncthing
- a structured JSONL call log (`calls.jsonl`) recording every tool and API invocation
"""
from __future__ import annotations

import http.server
import json
import os
import pathlib
import re
import shutil
import stat
import subprocess
import tempfile
import threading
import urllib.parse

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent


def _write_exec(path: pathlib.Path, content: str) -> None:
    path.write_text(content, encoding="utf-8")
    path.chmod(path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


def _make_handler(stack: "StubStack"):
    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, format, *args):  # noqa: A002
            pass

        def _send_json(self, code: int, obj) -> None:
            data = json.dumps(obj).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def _send_text(self, code: int, text: str) -> None:
            data = text.encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "text/plain")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def _build_states(self) -> dict[str, dict]:
            st = stack.load_state()
            prefix = st.get("printer_prefix", "x2d_00m00a000000000")
            states: dict[str, dict] = {
                f"sensor.{prefix}_print_status": {
                    "entity_id": f"sensor.{prefix}_print_status",
                    "state": st.get("printer_state", "finish"),
                    "attributes": {},
                },
                "sensor.ender_s1_plus_current_print_state": {
                    "entity_id": "sensor.ender_s1_plus_current_print_state",
                    "state": st.get("ender_state", "standby"),
                    "attributes": {},
                },
                f"binary_sensor.{prefix}_developer_lan_mode": {
                    "entity_id": f"binary_sensor.{prefix}_developer_lan_mode",
                    "state": st.get("developer_lan_mode", "off"),
                    "attributes": {},
                },
                f"binary_sensor.{prefix}_online": {
                    "entity_id": f"binary_sensor.{prefix}_online",
                    "state": "on",
                    "attributes": {},
                },
                f"sensor.{prefix}_mqtt_connection_mode": {
                    "entity_id": f"sensor.{prefix}_mqtt_connection_mode",
                    "state": "local",
                    "attributes": {},
                },
            }
            for i in range(1, 7):
                eid = f"sensor.{prefix}_zone_{i}_temperature"
                states[eid] = {"entity_id": eid, "state": "72", "attributes": {"unit_of_measurement": "°F"}}

            auto_yaml = stack.pi_dir / "ha-config/automations.yaml"
            auto_ids = []
            if auto_yaml.exists():
                auto_ids = re.findall(r"(?m)^-\s+id:\s*([A-Za-z0-9_\-]+)", auto_yaml.read_text(encoding="utf-8"))
            overrides = st.get("ha_automations", {})
            for aid in auto_ids:
                val = overrides.get(aid, "on")
                if val == "__MISSING__":
                    continue
                eid = f"automation.{aid}"
                states[eid] = {
                    "entity_id": eid,
                    "state": val,
                    "attributes": {"id": aid},
                }
            return states

        def do_GET(self):  # noqa: N802
            parsed = urllib.parse.urlparse(self.path)
            p = parsed.path
            if p == "/api/":
                return self._send_json(200, {"message": "API running."})
            if p == "/api/states":
                return self._send_json(200, list(self._build_states().values()))
            if p.startswith("/api/states/"):
                eid = p.removeprefix("/api/states/")
                states = self._build_states()
                if eid in states:
                    return self._send_json(200, states[eid])
                return self._send_json(404, {"message": "Entity not found"})
            if p == "/api/health":
                return self._send_json(200, {"ok": True, "prints_db_ok": True, "user_version": 8, "print_count": 5})
            if p == "/api/export/prints.csv":
                if not self.headers.get("Authorization"):
                    return self._send_json(401, {"error": "unauthorized"})
                return self._send_text(200, "id,print_name\n1,test\n")
            if p == "/api/v1/info":
                return self._send_json(200, {"version": "0.27.0"})
            if p == "/api/settings":
                return self._send_json(200, {})
            if p == "/rest/noauth/health":
                return self._send_json(200, {"status": "OK"})
            if p == "/printer/objects/query":
                st = stack.load_state()
                return self._send_json(200, {"result": {"status": {"print_stats": {"state": st.get("ender_state", "standby")}}}})
            return self._send_json(404, {"error": f"unhandled GET {p}"})

        def do_POST(self):  # noqa: N802
            parsed = urllib.parse.urlparse(self.path)
            p = parsed.path
            length = int(self.headers.get("Content-Length") or "0")
            body = self.rfile.read(length).decode("utf-8", errors="replace") if length else ""
            if p.startswith("/api/services/"):
                svc = p.removeprefix("/api/services/")
                stack.log_call("ha_service", [svc, body])
                return self._send_json(200, [])
            if p == "/api/config/core/check_config":
                st = stack.load_state()
                return self._send_json(200, {"result": "valid" if st.get("ha_config_valid", True) else "invalid"})
            if p == "/api/template":
                return self._send_text(200, "ok")
            return self._send_json(404, {"error": f"unhandled POST {p}"})

    return Handler


class StubStack:
    def __init__(self, *, seed_files: dict[str, str] | None = None, copy_real_repo: bool = True, stub_verify: bool = False):
        self._tmp = tempfile.TemporaryDirectory(prefix="bambu-ops-harness-")
        self.root = pathlib.Path(self._tmp.name)
        self.origin_dir = self.root / "origin.git"
        self.dev_dir = self.root / "dev"
        self.home_dir = self.root / "home"
        self.pi_dir = self.home_dir / "3dprint-stack"
        self.bin_dir = self.root / "bin"
        self.state_path = self.root / "state.json"
        self.calls_path = self.root / "calls.jsonl"
        self.gdrive_dir = self.root / "gdrive_fake"
        self.docker_vols_dir = self.root / "docker_vols"
        self.stub_verify = stub_verify

        for d in (self.home_dir, self.bin_dir, self.gdrive_dir, self.docker_vols_dir):
            d.mkdir(parents=True, exist_ok=True)
        self.calls_path.write_text("", encoding="utf-8")

        self.save_state({
            "printer_prefix": "x2d_00m00a000000000",
            "printer_state": "finish",
            "ender_state": "standby",
            "developer_lan_mode": "off",
            "ha_config_valid": True,
            "ha_automations": {},
            "verify_exit_code": 0,
            "docker_compose_up_exit_code": 0,
            "docker_restart_exit_code": 0,
            "ha_live_js_ver": 1,
            "dashboard_drift": False,
            "rclone_fail_prefixes": [],
        })

        self._server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _make_handler(self))
        self.port = self._server.server_address[1]
        self.http_url = f"http://127.0.0.1:{self.port}"
        self._server_thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._server_thread.start()

        self._install_stubs()
        self._init_git_repos(copy_real_repo=copy_real_repo, seed_files=seed_files or {})

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()
        self._tmp.cleanup()

    def __enter__(self) -> "StubStack":
        return self

    def __exit__(self, *args) -> None:
        self.close()

    def load_state(self) -> dict:
        return json.loads(self.state_path.read_text(encoding="utf-8"))

    def save_state(self, st: dict) -> None:
        self.state_path.write_text(json.dumps(st, indent=2), encoding="utf-8")

    def update_state(self, **kwargs) -> dict:
        st = self.load_state()
        st.update(kwargs)
        self.save_state(st)
        return st

    def log_call(self, tool: str, args: list[str], extra: dict | None = None) -> None:
        entry = {"tool": tool, "args": args}
        if extra:
            entry.update(extra)
        with self.calls_path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(entry) + "\n")

    def calls(self, tool: str | None = None) -> list[dict]:
        rows = []
        for line in self.calls_path.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            d = json.loads(line)
            if tool is None or d.get("tool") == tool:
                rows.append(d)
        return rows

    def clear_calls(self) -> None:
        self.calls_path.write_text("", encoding="utf-8")

    def base_env(self, extra: dict | None = None) -> dict[str, str]:
        env = dict(os.environ)
        env["HOME"] = str(self.home_dir)
        env["PATH"] = f"{self.bin_dir}:{env.get('PATH', '')}"
        env["HA_URL"] = self.http_url
        env["VAULT_URL"] = self.http_url
        env["SPOOLMAN_URL"] = self.http_url
        env["SPOOLMANSYNC_URL"] = self.http_url
        env["SYNCTHING_URL"] = self.http_url
        env["HARNESS_STATE"] = str(self.state_path)
        env["HARNESS_CALLS"] = str(self.calls_path)
        env["HARNESS_GDRIVE"] = str(self.gdrive_dir)
        env["HARNESS_DOCKER_VOLS"] = str(self.docker_vols_dir)
        env["HARNESS_PI_DIR"] = str(self.pi_dir)
        env["GIT_AUTHOR_NAME"] = "Test"
        env["GIT_AUTHOR_EMAIL"] = "test@example.invalid"
        env["GIT_COMMITTER_NAME"] = "Test"
        env["GIT_COMMITTER_EMAIL"] = "test@example.invalid"
        if extra:
            env.update(extra)
        return env

    def _install_stubs(self) -> None:
        # Stub docker
        _write_exec(self.bin_dir / "docker", """#!/usr/bin/env python3
import json, os, pathlib, subprocess, sys

state_path = pathlib.Path(os.environ["HARNESS_STATE"])
calls_path = pathlib.Path(os.environ["HARNESS_CALLS"])
vols_dir = pathlib.Path(os.environ["HARNESS_DOCKER_VOLS"])
pi_dir = pathlib.Path(os.environ["HARNESS_PI_DIR"])

st = json.loads(state_path.read_text(encoding="utf-8"))
args = sys.argv[1:]
with calls_path.open("a", encoding="utf-8") as fh:
    fh.write(json.dumps({"tool": "docker", "args": args}) + "\\n")

if args[:2] == ["compose", "ps"]:
    print("NAME  STATUS")
    raise SystemExit(0)
if args[:3] == ["compose", "up", "-d"]:
    raise SystemExit(int(st.get("docker_compose_up_exit_code", 0)))
if args[:2] == ["compose", "restart"]:
    svc = args[2] if len(args) > 2 else ""
    if svc == "project-vault" and st.get("ender_state_after_vault_restart"):
        st["ender_state"] = st["ender_state_after_vault_restart"]
        state_path.write_text(json.dumps(st, indent=2), encoding="utf-8")
    raise SystemExit(int(st.get("docker_restart_exit_code", 0)))
if args[:1] == ["exec"]:
    stdin_data = sys.stdin.read() if "-i" in args else ""
    if "log_print.py" in " ".join(args):
        print("dry-run ok")
        raise SystemExit(0)
    if "lovelace/resources" in stdin_data and "lovelace/resources/update" not in stdin_data:
        print(str(st.get("ha_live_js_ver", 1)))
        raise SystemExit(0)
    if "lovelace/resources/update" in stdin_data:
        st["ha_live_js_ver"] = int(st.get("ha_live_js_ver", 1)) + 1
        state_path.write_text(json.dumps(st, indent=2), encoding="utf-8")
        print("Bumped Lovelace resource")
        raise SystemExit(0)
    if "lovelace/config/save" in stdin_data:
        print("Pushed dashboard-3d-printing.json")
        raise SystemExit(0)
    if "notify_discord.py" in " ".join(args):
        with calls_path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps({"tool": "notify_discord", "args": args}) + "\\n")
        raise SystemExit(0)
    raise SystemExit(0)
if args[:1] == ["run"]:
    # Support backup-3dprints.sh python heredoc running against temp volume mounts
    if "python3" in args:
        idx = args.index("-")
        py_args = args[idx + 1:]
        script = sys.stdin.read()
        # Redirect hardcoded mount paths to harness temp dirs
        sp_dir = vols_dir / "spoolman"
        ss_dir = vols_dir / "spoolmansync"
        db_dir = pi_dir / "files/db"
        bk_dir = pi_dir / "backups"
        if "-v" in args:
            for i, a in enumerate(args):
                if a == "-v" and i + 1 < len(args):
                    src, _, dst = args[i + 1].partition(":")
                    if dst == "/backup":
                        bk_dir = pathlib.Path(src)
                    elif dst == "/prints_db":
                        db_dir = pathlib.Path(src)
        script = (
            script.replace('"/spoolman/spoolman.db"', repr(str(sp_dir / "spoolman.db")))
            .replace('"/spoolmansync/spoolmansync.db"', repr(str(ss_dir / "spoolmansync.db")))
            .replace('"/prints_db/prints.db"', repr(str(db_dir / "prints.db")))
            .replace('f"/backup/', f'f"{bk_dir}/')
        )
        proc = subprocess.run([sys.executable, "-", *py_args], input=script, text=True)
        raise SystemExit(proc.returncode)
    raise SystemExit(0)
if args[:1] == ["logs"]:
    extra = st.get("docker_logs_output", "")
    if extra:
        sys.stdout.write(extra)
    raise SystemExit(int(st.get("docker_logs_exit_code", 0)))
raise SystemExit(0)
""")

        # Stub crontab
        _write_exec(self.bin_dir / "crontab", """#!/usr/bin/env python3
import json, os, pathlib, sys
calls_path = pathlib.Path(os.environ["HARNESS_CALLS"])
args = sys.argv[1:]
content = ""
if args and args[0] != "-l" and pathlib.Path(args[0]).is_file():
    content = pathlib.Path(args[0]).read_text(encoding="utf-8")
with calls_path.open("a", encoding="utf-8") as fh:
    fh.write(json.dumps({"tool": "crontab", "args": args, "has_content": bool(content)}) + "\\n")
raise SystemExit(0)
""")

        # Stub rclone with fake gdrive directory
        _write_exec(self.bin_dir / "rclone", """#!/usr/bin/env python3
import datetime, json, os, pathlib, shutil, sys

state_path = pathlib.Path(os.environ["HARNESS_STATE"])
calls_path = pathlib.Path(os.environ["HARNESS_CALLS"])
gdrive = pathlib.Path(os.environ["HARNESS_GDRIVE"])

st = json.loads(state_path.read_text(encoding="utf-8"))
args = sys.argv[1:]
with calls_path.open("a", encoding="utf-8") as fh:
    fh.write(json.dumps({"tool": "rclone", "args": args}) + "\\n")

def map_remote(spec: str) -> pathlib.Path | None:
    for prefix in ("gdrive:", "gdrive-crypt:"):
        if spec.startswith(prefix):
            rel = spec[len(prefix):].lstrip("/")
            base = gdrive / prefix.rstrip(":")
            return base / rel
    return None

if not args:
    raise SystemExit(0)
cmd = args[0]
fail_prefixes = st.get("rclone_fail_prefixes", [])
for fp in fail_prefixes:
    if any(fp in a for a in args):
        print(f"stub rclone error matching {fp}", file=sys.stderr)
        raise SystemExit(1)

if cmd == "listremotes":
    for r in st.get("rclone_remotes", ["gdrive:", "x2d:"]):
        print(r)
    raise SystemExit(0)

if cmd == "copy" and len(args) >= 3:
    src = pathlib.Path(args[1])
    dst = map_remote(args[2])
    if dst is not None and src.is_dir():
        dst.mkdir(parents=True, exist_ok=True)
        for p in src.rglob("*"):
            if p.is_file():
                rel = p.relative_to(src)
                (dst / rel).parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(p, dst / rel)
    raise SystemExit(0)

if cmd == "copyto" and len(args) >= 3:
    src = pathlib.Path(args[1])
    dst = map_remote(args[2])
    if src.is_file() and dst is not None:
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dst)
    raise SystemExit(0)

if cmd == "lsf" and len(args) >= 2:
    target = map_remote(args[1])
    if target and target.is_dir():
        files = sorted(p.name for p in target.iterdir() if p.is_file())
        for name in files:
            print(name)
    raise SystemExit(0)

if cmd == "delete" and len(args) >= 2:
    target = map_remote(args[1])
    if target and target.is_dir():
        min_age_days = 0
        if "--min-age" in args:
            val = args[args.index("--min-age") + 1]
            if val.endswith("d"):
                min_age_days = int(val[:-1])
        cutoff = datetime.datetime.now().timestamp() - min_age_days * 86400
        for p in list(target.iterdir()):
            if p.is_file() and p.stat().st_mtime <= cutoff:
                p.unlink()
    raise SystemExit(0)

if cmd == "deletefile" and len(args) >= 2:
    target = map_remote(args[1])
    if target and target.is_file():
        target.unlink()
    raise SystemExit(0)

raise SystemExit(0)
""")

    def _init_git_repos(self, *, copy_real_repo: bool, seed_files: dict[str, str]) -> None:
        env = self.base_env()
        subprocess.run(["git", "init", "-b", "master", "--bare", str(self.origin_dir)], check=True, env=env, stdout=subprocess.DEVNULL)
        subprocess.run(["git", "clone", str(self.origin_dir), str(self.dev_dir)], check=True, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        subprocess.run(["git", "checkout", "-b", "master"], cwd=self.dev_dir, check=True, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

        if copy_real_repo:
            rels = [
                "deploy.sh",
                "verify-stack.sh",
                "backup-3dprints.sh",
                "VERSION",
                "docker-compose.yml",
                "ops/crontab.txt",
                "ops/restore-test.sh",
                "ops/migrate_db.py",
                "ha-config/automations.yaml",
                "ha-config/configuration.yaml",
                "ha-config/scripts.yaml",
                "ha-config/dashboard-3d-printing.json",
                "ha-config/log_print.py",
                "ha-config/prints_schema.py",
                "ha-config/spool_format.py",
                "ha-config/www/bambu-hub/index.js",
                "ha-config/www/bambu-3d-viewer.js",
                "vault/server.py",
                "scripts/collect_pi_health.py",
                "scripts/debug-slice.py",
            ]
            for rel in rels:
                src = REPO_ROOT / rel
                if src.is_file():
                    dst = self.dev_dir / rel
                    dst.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(src, dst)

        for rel, content in seed_files.items():
            dst = self.dev_dir / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_text(content, encoding="utf-8")

        if self.stub_verify:
            _write_exec(self.dev_dir / "verify-stack.sh", """#!/usr/bin/env python3
import json, os, pathlib, sys
st = json.loads(pathlib.Path(os.environ["HARNESS_STATE"]).read_text(encoding="utf-8"))
calls = pathlib.Path(os.environ["HARNESS_CALLS"])
with calls.open("a", encoding="utf-8") as fh:
    fh.write(json.dumps({"tool": "verify", "args": sys.argv[1:]}) + "\\n")
sys.exit(int(st.get("verify_exit_code", 0)))
""")

        # Stub notify_discord.py so alerts are captured in calls.jsonl
        _write_exec(self.dev_dir / "ha-config/notify_discord.py", """#!/usr/bin/env python3
import json, os, pathlib, sys
calls = pathlib.Path(os.environ["HARNESS_CALLS"])
with calls.open("a", encoding="utf-8") as fh:
    fh.write(json.dumps({"tool": "notify_discord", "args": sys.argv[1:]}) + "\\n")
""")

        # Stub ops/dashboard.py so diff returns clean unless dashboard_drift=True
        _write_exec(self.dev_dir / "ops/dashboard.py", """#!/usr/bin/env python3
import json, os, pathlib, sys
st = json.loads(pathlib.Path(os.environ["HARNESS_STATE"]).read_text(encoding="utf-8"))
sys.exit(1 if st.get("dashboard_drift") else 0)
""")

        # Stub ops/migrate_db.py controllable via migrate_db_exit_code
        _write_exec(self.dev_dir / "ops/migrate_db.py", """#!/usr/bin/env python3
import json, os, pathlib, sys
st = json.loads(pathlib.Path(os.environ["HARNESS_STATE"]).read_text(encoding="utf-8"))
rc = int(st.get("migrate_db_exit_code", 0))
if rc != 0:
    print("simulated migration error", file=sys.stderr)
sys.exit(rc)
""")

        if not (self.dev_dir / ".gitignore").exists():
            (self.dev_dir / ".gitignore").write_text(
                ".env\nha-config/home-assistant.log\nha-config/.last_deploy.json\n"
                "ha-config/.last_deploy_attempt.json\nha-config/.applied_state.json\nha-config/www/stack_version.json\nha-config/www/pi_health.json\nha-config/www/bambu-hub-dist/\n"
                "ha-config/.last_backup_status.json\nha-config/.discord_webhook\n"
                "ha-config/backups/\nbackups/\nlogs/\nfiles/\n",
                encoding="utf-8",
            )
        subprocess.run(["git", "add", "-A"], cwd=self.dev_dir, check=True, env=env)
        subprocess.run(["git", "commit", "-m", "init stub stack"], cwd=self.dev_dir, check=True, env=env, stdout=subprocess.DEVNULL)
        subprocess.run(["git", "push", "-u", "origin", "master"], cwd=self.dev_dir, check=True, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        subprocess.run(["git", "symbolic-ref", "HEAD", "refs/heads/master"], cwd=self.origin_dir, check=True, env=env)

        subprocess.run(["git", "clone", str(self.origin_dir), str(self.pi_dir)], check=True, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        # Runtime files expected on Pi
        (self.pi_dir / ".env").write_text(
            f"HA_TOKEN=stub-token\nPRINTER_PREFIX=x2d_00m00a000000000\nHA_URL={self.http_url}\nTZ=America/Chicago\nCOMPOSE_PROFILES=bambu,sync\nBACKUP_REMOTE=gdrive:3DPrinting\n",
            encoding="utf-8",
        )
        (self.pi_dir / "ha-config/home-assistant.log").write_text("", encoding="utf-8")
        (self.pi_dir / "backups").mkdir(parents=True, exist_ok=True)
        (self.pi_dir / "logs").mkdir(parents=True, exist_ok=True)
        (self.pi_dir / "files/db").mkdir(parents=True, exist_ok=True)

    def commit_on_origin(self, branch: str, files: dict[str, str], message: str, *, create_from: str | None = None) -> str:
        env = self.base_env()
        subprocess.run(["git", "fetch", "origin"], cwd=self.dev_dir, check=True, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if create_from:
            subprocess.run(["git", "checkout", "-B", branch, f"origin/{create_from}"], cwd=self.dev_dir, check=True, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        else:
            subprocess.run(["git", "checkout", branch], cwd=self.dev_dir, check=True, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for rel, content in files.items():
            dst = self.dev_dir / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_text(content, encoding="utf-8")
        subprocess.run(["git", "add", "-A"], cwd=self.dev_dir, check=True, env=env)
        subprocess.run(["git", "commit", "-m", message], cwd=self.dev_dir, check=True, env=env, stdout=subprocess.DEVNULL)
        subprocess.run(["git", "push", "-u", "origin", branch], cwd=self.dev_dir, check=True, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=self.dev_dir, text=True, env=env).strip()

    def commit_on_pi(self, files: dict[str, str], message: str) -> str:
        env = self.base_env()
        for rel, content in files.items():
            dst = self.pi_dir / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_text(content, encoding="utf-8")
        subprocess.run(["git", "add", "-A"], cwd=self.pi_dir, check=True, env=env)
        subprocess.run(["git", "commit", "-m", message], cwd=self.pi_dir, check=True, env=env, stdout=subprocess.DEVNULL)
        return subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=self.pi_dir, text=True, env=env).strip()

    def run_deploy(self, ref: str = "master", extra_args: list[str] | None = None, env_extra: dict | None = None) -> subprocess.CompletedProcess:
        cmd = [str(self.pi_dir / "deploy.sh"), ref, *(extra_args or [])]
        return subprocess.run(cmd, cwd=self.pi_dir, env=self.base_env(env_extra), text=True, capture_output=True)

    def run_verify(self, extra_args: list[str] | None = None, env_extra: dict | None = None) -> subprocess.CompletedProcess:
        cmd = [str(self.pi_dir / "verify-stack.sh"), *(extra_args or [])]
        return subprocess.run(cmd, cwd=self.pi_dir, env=self.base_env(env_extra), text=True, capture_output=True)

    def run_backup(self, env_extra: dict | None = None) -> subprocess.CompletedProcess:
        extra = {"STACK_DIR": str(self.pi_dir), "BACKUP_DIR": str(self.pi_dir / "backups")}
        if env_extra:
            extra.update(env_extra)
        return subprocess.run([str(self.pi_dir / "backup-3dprints.sh")], cwd=self.pi_dir, env=self.base_env(extra), text=True, capture_output=True)
