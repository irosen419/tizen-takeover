#!/bin/sh
# Sets up the wall heat watchdog (pi/heatwatch.js) as a systemd user timer: once
# a minute it reads the wall's temperature sensor from Home Assistant and warns
# or turns the wall off. Nothing stays running between checks. Safe to run again.
#
#   pi/heatwatch/install.sh           install (or update) and turn the timer on
#   pi/heatwatch/install.sh --remove  turn it off and remove the unit files
#
# Runs as the normal user (no sudo). Needs HA_TOKEN and HUB_TOKEN in pi/.env.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
PI=$(dirname "$HERE")
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"

if [ "${1:-}" = "--remove" ]; then
  systemctl --user disable --now hub-heatwatch.timer 2>/dev/null || true
  rm -f "$UNIT_DIR/hub-heatwatch.timer" "$UNIT_DIR/hub-heatwatch.service"
  systemctl --user daemon-reload
  echo "Wall heat watchdog removed."
  exit 0
fi

mkdir -p "$UNIT_DIR"
cat > "$UNIT_DIR/hub-heatwatch.service" <<UNIT
[Unit]
Description=Home Hub wall heat watchdog (tizen-takeover pi/heatwatch.js)
After=network-online.target

[Service]
Type=oneshot
WorkingDirectory=$PI
ExecStart=/usr/bin/env node $PI/heatwatch.js
Nice=10
TimeoutStartSec=60
UNIT

cat > "$UNIT_DIR/hub-heatwatch.timer" <<UNIT
[Unit]
Description=Home Hub wall heat watchdog, every minute

[Timer]
OnBootSec=1min
OnUnitActiveSec=1min
AccuracySec=5s

[Install]
WantedBy=timers.target
UNIT

systemctl --user daemon-reload
systemctl --user enable --now hub-heatwatch.timer
echo "Wall heat watchdog on: checks every minute. Log: journalctl --user -u hub-heatwatch.service -n 20"
