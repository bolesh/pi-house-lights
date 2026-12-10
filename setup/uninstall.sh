#!/usr/bin/env bash
# Stops Pi House Lights and removes its service. Your themes, schedules and password stay in data/app,
# so running setup/install.sh again brings everything back. To remove it all, delete the pi-house-lights folder afterwards.
# Node.js is left installed (other programs may use it).
set -euo pipefail
SERVICE=pi-house-lights
sudo systemctl disable --now "$SERVICE" 2>/dev/null || true
sudo rm -f "/etc/systemd/system/$SERVICE.service"
sudo systemctl daemon-reload
rm -rf "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/release" # the copies of the app the service ran (your data is not in it)
echo "Stopped and removed the $SERVICE service. The lights stay as they were at that moment."
