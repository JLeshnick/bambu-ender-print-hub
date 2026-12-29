#!/usr/bin/env bash
set -euo pipefail

# Install the outside-HA watchdog onto klipper-pi so it monitors print-pi:8123 & :8124.
# Usage: ./ops/install-ender-watchdog.sh user@klipper-pi-ip
# Copies only outside_watchdog.py, notify_discord.py, and the webhook URL (never .env).

TARGET="${1:?Usage: $0 user@klipper-host}"
BAMBU_URL="${BAMBU_URL:?Set BAMBU_URL to the address of this stack, e.g. http://192.168.1.10}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STACK_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REMOTE_DIR="bambu-watchdog"

if [[ ! -f "$STACK_DIR/ha-config/.discord_webhook" ]]; then
  echo "Missing $STACK_DIR/ha-config/.discord_webhook; configure it first." >&2
  exit 1
fi

echo "Copying watchdog files to $TARGET:~/$REMOTE_DIR ..."
ssh -o BatchMode=yes -o ConnectTimeout=8 "$TARGET" "mkdir -p ~/$REMOTE_DIR && chmod 700 ~/$REMOTE_DIR"
scp -o BatchMode=yes "$STACK_DIR/scripts/outside_watchdog.py" "$STACK_DIR/ha-config/notify_discord.py" "$STACK_DIR/ha-config/.discord_webhook" "$TARGET:~/$REMOTE_DIR/"
ssh -o BatchMode=yes -o ConnectTimeout=8 "$TARGET" "chmod 600 ~/$REMOTE_DIR/.discord_webhook && chmod 755 ~/$REMOTE_DIR/outside_watchdog.py"

CRON_LINE="*/2 * * * * /usr/bin/flock -n /tmp/bambu-watchdog.lock /usr/bin/python3 \$HOME/$REMOTE_DIR/outside_watchdog.py --remote $BAMBU_URL --sender klipper-pi --threshold 3 --no-flush >> \$HOME/$REMOTE_DIR/watchdog.log 2>&1"
ssh -o BatchMode=yes -o ConnectTimeout=8 "$TARGET" "(crontab -l 2>/dev/null | grep -v 'outside_watchdog.py'; echo '$CRON_LINE') | crontab -"

echo "Installed klipper-pi watchdog targeting $BAMBU_URL (alerts after 3 failures / ~6 min)."
echo "Test run on $TARGET:"
ssh -o BatchMode=yes -o ConnectTimeout=8 "$TARGET" "python3 ~/$REMOTE_DIR/outside_watchdog.py --remote $BAMBU_URL --sender klipper-pi --dry-run --no-flush"
