#!/usr/bin/env bash
# Sets up Pi House Lights on a Raspberry Pi (Raspberry Pi OS, 64-bit or 32-bit). Safe to run again: it is also how you update.
#   cd ~/pi-house-lights && bash setup/install.sh
# What it does:
#   1. Installs Node.js 22 (from nodejs.org, checked against its published checksum) if Node.js 20 or newer is not already there.
#   2. Runs the app's tests.
#   3. Makes a service that starts the app at boot and restarts it if it stops: pi-house-lights.
#   4. Starts it, and shows the address to open on your phone.
# It never touches your lights: a fresh install has no lights until you add one in Settings > Devices.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVICE=pi-house-lights
PORTS="${PI_HOUSE_LIGHTS_PORTS:-8090,80}"
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
stop() { printf '\n\033[31m%s\033[0m\n' "$*" >&2; exit 1; }

[ "$(uname -s)" = Linux ] || stop "This script is for a Raspberry Pi (Linux). On another computer, see the README's Try It On Your Computer section."
[ "$(id -u)" -ne 0 ] || stop "Run it as your normal user, not with sudo. It asks for your password when it needs it."
command -v systemctl >/dev/null || stop "systemd is needed (Raspberry Pi OS has it)."
[ -f "$REPO/app/server/main.mjs" ] || stop "Run it from inside the pi-house-lights folder: cd ~/pi-house-lights && bash setup/install.sh"

# ---------- 1. Node.js ----------
node_ok() { command -v node >/dev/null && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 20 ]; }
if node_ok; then
  say "1. Node.js $(node -v) is already installed."
else
  case "$(uname -m)" in
    aarch64|arm64) ARCH=arm64 ;;
    armv7l) ARCH=armv7l ;;
    x86_64) ARCH=x64 ;;
    *) stop "This kind of processor ($(uname -m)) is not supported. A Raspberry Pi 3, 4 or 5 is." ;;
  esac
  say "1. Installing Node.js 22 for $ARCH from nodejs.org..."
  command -v curl >/dev/null || { sudo apt-get update -q && sudo apt-get install -y -q curl; }
  command -v xz >/dev/null || sudo apt-get install -y -q xz-utils
  TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
  BASE=https://nodejs.org/dist/latest-v22.x
  curl -fsSL "$BASE/SHASUMS256.txt" -o "$TMP/SHASUMS256.txt"
  FILE="$(grep -oE "node-v22\.[0-9]+\.[0-9]+-linux-$ARCH\.tar\.xz" "$TMP/SHASUMS256.txt" | head -1)"
  [ -n "$FILE" ] || stop "Could not find Node.js 22 for $ARCH on nodejs.org."
  curl -fSL --progress-bar "$BASE/$FILE" -o "$TMP/$FILE"
  (cd "$TMP" && grep " $FILE\$" SHASUMS256.txt | sha256sum -c --quiet -) || stop "The Node.js download did not match its checksum. Try again."
  sudo mkdir -p /usr/local/lib/nodejs
  sudo tar -xJf "$TMP/$FILE" -C /usr/local/lib/nodejs
  DIR="/usr/local/lib/nodejs/${FILE%.tar.xz}"
  for b in node npm npx; do sudo ln -sf "$DIR/bin/$b" "/usr/local/bin/$b"; done
  hash -r
  node_ok || stop "Node.js did not install."
  echo "Installed Node.js $(node -v)."
fi
NODE="$(command -v node)"

# ---------- 2. Tests ----------
say "2. Checking the app (about 10 seconds)..."
(cd "$REPO" && "$NODE" --test app/test/ >"$REPO/setup/last-test.log" 2>&1) || stop "Some tests failed. See setup/last-test.log, and please open an issue with it."
echo "All tests passed."

# ---------- 3. The service ----------
say "3. Setting up the service (it starts the app at boot)..."
mkdir -p "$REPO/data/app"
sudo tee "/etc/systemd/system/$SERVICE.service" >/dev/null <<EOF
[Unit]
Description=Pi House Lights
After=network-online.target
Wants=network-online.target

[Service]
User=$USER
WorkingDirectory=$REPO
ExecStart=$NODE $REPO/app/server/main.mjs --data $REPO/data/app --host 0.0.0.0 --port $PORTS
Restart=always
RestartSec=5
# Lets the app also answer on port 80, so http://<name>.local works without :8090.
AmbientCapabilities=CAP_NET_BIND_SERVICE

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable "$SERVICE" >/dev/null 2>&1
sudo systemctl restart "$SERVICE"

# ---------- 4. Done ----------
sleep 3
systemctl is-active --quiet "$SERVICE" || stop "The app did not start. See: journalctl -u $SERVICE -n 50"
IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
say "4. Done. The app is running."
echo "Open one of these on your phone or computer (same home network):"
echo "   http://$(hostname).local"
[ -n "$IP" ] && echo "   http://$IP:8090"
echo
echo "Create your password within the first hour (after that, restart the app to get another hour:"
echo "   sudo systemctl restart $SERVICE)."
echo "Then add your first light in Settings > Devices."
