#!/usr/bin/env bash
# Sets up Pi House Lights on a Raspberry Pi (Raspberry Pi OS, 64-bit or 32-bit). Safe to run again: it is also how you update.
#   cd ~/pi-house-lights && bash setup/install.sh
# What it does:
#   1. Installs Node.js 22 (from nodejs.org, checked against its published checksum) if Node.js 20 or newer is not already there.
#   2. Runs the app's tests. If they fail it stops here, before the running app is touched.
#   3. Copies your data (data/app) to data/backups/before-update-<date>, then makes the service that starts the app at boot: pi-house-lights.
#   4. Starts it and waits until the app really answers. Then shows the addresses that work, and the setup code for the first password.
#      If the app does not answer, it says so and shows how to go back to the version that last worked.
# It never touches your lights: a fresh install has no lights until you add one in Settings > Devices.
# Other ports: PI_HOUSE_LIGHTS_PORTS=8091,80 bash setup/install.sh (the first is required; the others are optional).
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVICE=pi-house-lights
PORTS="${PI_HOUSE_LIGHTS_PORTS:-8090,80}"
DATA="$REPO/data"
GOOD="$DATA/last-good-version"
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
stop() { printf '\n\033[31m%s\033[0m\n' "$*" >&2; exit 1; }
version() { git -C "$REPO" rev-parse --short HEAD 2>/dev/null || echo unknown; }
go_back() {
  local last; last="$(cat "$GOOD" 2>/dev/null || true)"
  if [ -n "$last" ] && [ "$last" != unknown ] && [ "$last" != "$(version)" ]; then
    echo "To go back to the version that last worked ($last):"
    echo "   cd \"$REPO\" && git checkout $last && bash setup/install.sh"
    echo "(Later, git checkout main && git pull gets the newest version again.)"
  fi
}

[ "$(uname -s)" = Linux ] || stop "This script is for a Raspberry Pi (Linux). On another computer, see the README's Try It On Your Computer section."
[ "$(id -u)" -ne 0 ] || stop "Run it as your normal user, not with sudo. It asks for your password when it needs it."
command -v systemctl >/dev/null || stop "systemd is needed (Raspberry Pi OS has it)."
[ -f "$REPO/app/server/main.mjs" ] || stop "Run it from inside the pi-house-lights folder: cd ~/pi-house-lights && bash setup/install.sh"
[[ "$PORTS" =~ ^[0-9]{1,5}(,[0-9]{1,5}){0,3}$ ]] || stop "PI_HOUSE_LIGHTS_PORTS must look like 8090 or 8090,80 (got \"$PORTS\")."
FIRST="${PORTS%%,*}"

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
if ! (cd "$REPO" && "$NODE" --test app/test/ >"$REPO/setup/last-test.log" 2>&1); then
  systemctl is-active --quiet "$SERVICE" 2>/dev/null && echo "The app that was already running has not been touched and keeps running."
  go_back
  stop "Some tests failed, so nothing was changed. See setup/last-test.log, and please open an issue with it."
fi
echo "All tests passed."

# ---------- 3. The service ----------
say "3. Setting up the service (it starts the app at boot)..."
mkdir -p "$DATA/app" "$DATA/backups"
chmod 700 "$DATA"
if [ -n "$(ls -A "$DATA/app" 2>/dev/null)" ]; then
  COPY="$DATA/backups/before-update-$(date +%Y%m%d-%H%M%S)"
  cp -a "$DATA/app" "$COPY"
  echo "Your data is copied to data/backups/$(basename "$COPY")."
  ls -1d "$DATA"/backups/before-update-* 2>/dev/null | head -n -5 | while read -r old; do rm -rf "$old"; done # keep the last 5
fi
UNIT="$(mktemp --suffix=.service)"
"$NODE" "$REPO/setup/service.mjs" --repo "$REPO" --node "$NODE" --user "$(id -un)" --ports "$PORTS" >"$UNIT" || { rm -f "$UNIT"; stop "Could not make the service file (see the message above)."; }
if command -v systemd-analyze >/dev/null; then
  CHECK="$(dirname "$UNIT")/$SERVICE.service"; cp "$UNIT" "$CHECK"
  systemd-analyze verify "$CHECK" 2>&1 | grep -F "$SERVICE.service" | grep -v "Unit has no" >&2 && { rm -f "$UNIT" "$CHECK"; stop "systemd found a problem with the service file (above). Nothing was changed."; }
  rm -f "$CHECK"
fi
sudo install -m 644 "$UNIT" "/etc/systemd/system/$SERVICE.service"
rm -f "$UNIT"
sudo systemctl daemon-reload
sudo systemctl enable "$SERVICE" >/dev/null 2>&1
sudo systemctl restart "$SERVICE"

# ---------- 4. Is it really answering? ----------
say "4. Waiting for the app to answer..."
answers() { "$NODE" -e 'fetch(process.argv[1], { signal: AbortSignal.timeout(3000) }).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))' "http://127.0.0.1:$1/api/session"; }
OK=""
for _ in $(seq 1 30); do
  if answers "$FIRST"; then OK=1; break; fi
  systemctl is-failed --quiet "$SERVICE" && break
  sleep 1
done
if [ -z "$OK" ]; then
  echo "The app did not answer on port $FIRST. What it said:" >&2
  journalctl -u "$SERVICE" -n 20 --no-pager >&2 || true
  if command -v ss >/dev/null && ss -ltnH "sport = :$FIRST" 2>/dev/null | grep -q .; then
    echo "Another program is using port $FIRST. Choose another: PI_HOUSE_LIGHTS_PORTS=8091,80 bash setup/install.sh" >&2
  fi
  go_back
  stop "The app is not working yet."
fi
version >"$GOOD"
WORKS=()
for p in ${PORTS//,/ }; do answers "$p" && WORKS+=("$p") || echo "(Port $p is not answering; the app still works on the others. See: journalctl -u $SERVICE -n 20)"; done
say "Done. The app is running (version $(version))."
echo "Open one of these on your phone or computer (same home network):"
for p in "${WORKS[@]}"; do
  suffix=""; [ "$p" = 80 ] || suffix=":$p"
  echo "   http://$(hostname).local$suffix"
  for ip in $(hostname -I 2>/dev/null); do [[ "$ip" =~ ^[0-9.]+$ ]] && echo "   http://$ip$suffix"; done
done
CODE_FILE="$DATA/app/setup-code.txt"
if [ -f "$CODE_FILE" ]; then
  echo
  printf '\033[1mSetup code for your password: %s\033[0m\n' "$(cat "$CODE_FILE")"
  echo "The app asks for it when you create your password. To see it again: cat data/app/setup-code.txt"
fi
echo
echo "Then add your first light in Settings > Devices."
