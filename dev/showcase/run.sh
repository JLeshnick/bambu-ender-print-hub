#!/usr/bin/env bash
# Build a throwaway demo install and photograph it. CI only: it takes over ~/3dprint-stack.
set -euo pipefail
[[ "${CI:-}" == "true" ]] || { echo "This is only meant for CI."; exit 1; }
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
HERE="$SRC/dev/showcase"
export SHOTS="${SHOTS:-/tmp/showcase}"
mkdir -p "$SHOTS"
PREFIX=x2d_00m00a123456789
IP="$(hostname -I | awk '{print $1}')"
export HA_BASE="http://$IP:8123"

git config --global user.name "Demo"
git config --global user.email "test@example.invalid"
git clone -q --bare "$SRC" /tmp/origin.git
git -C /tmp/origin.git branch -f master HEAD
git clone -q -b master /tmp/origin.git "$HOME/3dprint-stack"
cd "$HOME/3dprint-stack"
python3 setup.py --yes --printers both --bambu-prefix "$PREFIX" --moonraker-url "http://$IP:7125" --ha-url "$HA_BASE" --timezone America/New_York --temp-unit F
python3 ops/migrate_db.py
docker compose up -d --quiet-pull
for _ in $(seq 1 90); do curl -fsS -o /dev/null "$HA_BASE/manifest.json" 2>/dev/null && break; sleep 2; done
python3 "$HERE/onboard.py" "$HA_BASE"
sleep 8 # let Home Assistant write the new token to disk before it is restarted
sed -i "s|^HA_TOKEN=.*|HA_TOKEN=$(cat /tmp/ha_token)|" .env

echo idle > /tmp/demo_mode
python3 "$HERE/demo_data.py" states "$HA_BASE" /tmp/ha_token "$PREFIX" > /tmp/states.log 2>&1 &
trap 'kill %1 2>/dev/null || true' EXIT
docker compose up -d
for _ in $(seq 1 90); do curl -fsS -o /dev/null -H "Authorization: Bearer $(cat /tmp/ha_token)" "$HA_BASE/api/states/sensor.${PREFIX}_print_status" 2>/dev/null && break; sleep 2; done
python3 ops/bootstrap_ha.py
git add -A && git commit -q -m "Configure" && git push -q
./deploy.sh master | tail -5

echo live > /tmp/demo_mode
sleep 10
python3 "$HERE/demo_data.py" seed "$PREFIX"
for e in x2d_print_log_stats spoolman_inventory_stats stack_backup_status bambu_print_queue; do
  curl -fsS -o /dev/null -X POST -H "Authorization: Bearer $(cat /tmp/ha_token)" -H "Content-Type: application/json" \
    -d "{\"entity_id\":\"sensor.$e\"}" "$HA_BASE/api/services/homeassistant/update_entity"
done
sleep 30
node "$HERE/capture.mjs"
