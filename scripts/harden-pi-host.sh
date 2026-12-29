#!/usr/bin/env bash
# One-shot Raspberry Pi host hardening & Tailscale install script.
# Run interactively on print-pi:  sudo ~/3dprint-stack/scripts/harden-pi-host.sh
# Safe & idempotent: creates .bak backups before modifying system files.
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Please run with sudo:  sudo $0"
  exit 1
fi

echo "=== [1/3] Configuring Docker JSON log rotation (/etc/docker/daemon.json) ==="
DAEMON_JSON="/etc/docker/daemon.json"
if [ -f "$DAEMON_JSON" ]; then
  cp -a "$DAEMON_JSON" "${DAEMON_JSON}.bak.$(date +%Y%m%d%H%M%S)"
fi
python3 - "$DAEMON_JSON" << "PYEOF"
import json, pathlib, sys
p = pathlib.Path(sys.argv[1])
data = json.loads(p.read_text()) if p.exists() else {}
data["log-driver"] = "json-file"
opts = data.setdefault("log-opts", {})
opts["max-size"] = "10m"
opts["max-file"] = "3"
p.parent.mkdir(parents=True, exist_ok=True)
p.write_text(json.dumps(data, indent=2) + "\n")
print("Wrote", p)
PYEOF
systemctl reload docker 2>/dev/null || systemctl restart docker

echo "=== [2/3] Enabling memory cgroups in /boot/firmware/cmdline.txt ==="
CMDLINE="/boot/firmware/cmdline.txt"
NEEDS_REBOOT=0
if [ -f "$CMDLINE" ]; then
  cp -a "$CMDLINE" "${CMDLINE}.bak.$(date +%Y%m%d%H%M%S)"
  CUR="$(cat "$CMDLINE")"
  NEW="$CUR"
  [[ "$NEW" != *"cgroup_memory=1"* ]] && NEW="$NEW cgroup_memory=1"
  [[ "$NEW" != *"cgroup_enable=memory"* ]] && NEW="$NEW cgroup_enable=memory"
  if [ "$NEW" != "$CUR" ]; then
    printf "%s\n" "$NEW" > "$CMDLINE"
    echo "Updated $CMDLINE (reboot required to activate memory cgroups)."
    NEEDS_REBOOT=1
  else
    echo "Memory cgroups already enabled in $CMDLINE."
  fi
fi

echo "=== [3/3] Installing Tailscale ==="
if ! command -v tailscale >/dev/null 2>&1; then
  curl -fsSL https://tailscale.com/install.sh | sh
else
  echo "Tailscale already installed: $(tailscale version | head -n 1)"
fi
systemctl enable --now tailscaled

echo ""
echo "================================================================"
echo "Host hardening complete! Next steps for you:"
echo "  1. Authenticate Tailscale:"
echo "       sudo tailscale up"
echo "  2. Enable clean HTTPS for Home Assistant & embedded UIs (after enabling"
echo "     HTTPS in Tailscale Admin Console -> DNS -> Enable HTTPS):"
echo "       sudo tailscale serve --bg 8123"
echo "       sudo tailscale serve --bg --https=8443 http://127.0.0.1:8124"
echo "       sudo tailscale serve --bg --https=8444 http://127.0.0.1:7912"
echo "       sudo tailscale serve --bg --https=8445 http://127.0.0.1:3000"
echo "       sudo tailscale serve --bg --https=8446 http://127.0.0.1:8384"
echo "     (Services stay open on LAN without Tailscale: :8123, :8124, :7912, :3000, :8384)"
if [ "$NEEDS_REBOOT" -eq 1 ]; then
echo "  3. Reboot once when the printer is idle to activate memory cgroups:"
echo "       sudo reboot"
fi
echo "================================================================"
