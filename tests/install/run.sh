#!/usr/bin/env bash
# Follow docs/SETUP.md from start to finish on a throwaway Linux machine.
# The Ender is a real Klipper + Moonraker in Docker (mainsail-crew/virtual-klipper-printer).
# The Bambu is simulated by posting its entities to Home Assistant.
# Never run this on a machine where you use the stack: it takes over ~/3dprint-stack.
set -euo pipefail
[[ "${CI:-}" == "true" ]] || { echo "This is only meant for CI."; exit 1; }

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
HERE="$SRC/tests/install"
export SHOTS="${SHOTS:-/tmp/install-shots}"
mkdir -p "$SHOTS"
STACK="$HOME/3dprint-stack"
export MODE="${MODE:-both}" # both, bambu or ender
has() { [[ "$MODE" == both || "$MODE" == "$1" ]]; }
PREFIX=x2d_00m00a123456789
IP="$(hostname -I | awk '{print $1}')"
export HA_BASE="http://$IP:8123"
step() { echo; echo "::group::$*"; }
done_step() { echo "::endgroup::"; }

if has ender; then
step "Virtual Klipper printer"
git clone -q --depth 1 https://github.com/mainsail-crew/virtual-klipper-printer.git /tmp/vkp
(cd /tmp/vkp && docker compose up -d --quiet-pull)
done_step
fi

step "Private copy, cloned to ~/3dprint-stack"
git config --global user.name "Setup Test"
git config --global user.email "test@example.invalid"
git config --global init.defaultBranch master
git clone -q --bare "$SRC" /tmp/origin.git
git -C /tmp/origin.git branch -f master HEAD
git -C /tmp/origin.git symbolic-ref HEAD refs/heads/master
git clone -q -b master /tmp/origin.git "$STACK"
cd "$STACK"
done_step

step "setup.py (first run, Bambu prefix skipped)"
answers=("$MODE")
has bambu && answers+=("")
has ender && answers+=("http://$IP:7125" "")
printf '%s\n' "${answers[@]}" "$HA_BASE" America/New_York F n | python3 setup.py | tee "$SHOTS/setup-1.txt"
done_step

step "Start containers"
python3 ops/migrate_db.py
docker compose up -d --quiet-pull
for _ in $(seq 1 90); do curl -fsS -o /dev/null "$HA_BASE/manifest.json" 2>/dev/null && break; sleep 2; done
docker compose ps
done_step

step "Home Assistant in the browser"
node "$HERE/walkthrough.mjs" first
done_step

step "Token"
sed -i "s|^HA_TOKEN=.*|HA_TOKEN=$(cat /tmp/ha_token)|" .env
if has bambu; then
python3 "$HERE/fake_bambu.py" "$HA_BASE" /tmp/ha_token "$PREFIX" > /tmp/fake_bambu.log 2>&1 &
FAKE=$!
trap 'kill "$FAKE" 2>/dev/null || true' EXIT
sleep 6
node "$HERE/walkthrough.mjs" states
printf '%s\n' "" "sensor.${PREFIX}_print_status" "" "" "" "" "" "" | python3 setup.py | tee "$SHOTS/setup-2.txt"
fi
done_step

step "Deploy"
probe="api/"
has bambu && probe="api/states/sensor.${PREFIX}_print_status"
docker compose up -d
for _ in $(seq 1 90); do curl -fsS -o /dev/null -H "Authorization: Bearer $(cat /tmp/ha_token)" "$HA_BASE/$probe" 2>/dev/null && break; sleep 2; done
python3 ops/bootstrap_ha.py
git add -A && git commit -q -m "Configure my printers" && git push -q
./deploy.sh master | tee "$SHOTS/deploy.txt"
crontab ops/crontab.txt
done_step

step "Spools, and a real print on the virtual Ender"
python3 "$HERE/seed_spools.py"
if has ender; then python3 "$HERE/virtual_print.py" "http://$IP:7125" files/db/prints.db; fi
done_step

step "First backup"
./backup-3dprints.sh | tee "$SHOTS/backup.txt"
done_step

step "Dashboard in the browser"
node "$HERE/walkthrough.mjs" dashboard
done_step

step "Health check"
./verify-stack.sh | tee "$SHOTS/verify.txt"
done_step
