#!/usr/bin/env bash
# Sets up Pi House Lights on a Raspberry Pi (Raspberry Pi OS, 64-bit or 32-bit). Safe to run again: it is also how you update.
#   cd ~/pi-house-lights && bash setup/install.sh
# What it does:
#   1. Installs Node.js 22 (from nodejs.org, checked against its published checksum) if Node.js 20 or newer is not already there.
#   2. Runs the app's tests. If they fail it stops here, before the running app is touched.
#   3. Checks the ports are free (or already the app's own), makes a copy of the checked app in release/, and checks the service file.
#   4. Stops the app, copies your data (data/app) and the old service file to data/backups/before-update-<date> while nothing is writing,
#      switches to the new copy and starts it. If the app cannot be stopped, it stops here and nothing is changed.
#   5. Waits until the service is running AND its own process answers as Pi House Lights, with the version just installed.
#      If it does not, or if anything fails once the app is stopped in step 4, it goes back by itself: the copy that worked before,
#      its service file (and so its ports) and, if the new version ran, your data from step 4. Then it checks the old version answers.
#      A first install that does not answer is stopped, taken out of startup and its service file removed; your data is kept.
# The service runs release/current, never this git folder, so "git pull" changes nothing until this script has checked the new version.
# It never touches your lights: a fresh install has no lights until you add one in Settings > Devices.
# Other ports: PI_HOUSE_LIGHTS_PORTS=8091,80 bash setup/install.sh (the first is required; the others are optional).
set -euo pipefail
umask 077

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVICE=pi-house-lights
UNIT_PATH="/etc/systemd/system/$SERVICE.service"
PORTS="${PI_HOUSE_LIGHTS_PORTS:-8090,80}"
DATA="$REPO/data"
RELEASES="$REPO/release"
GOOD="$DATA/last-good-version"
WAIT_S="${PI_HOUSE_LIGHTS_WAIT:-30}"
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
stop() { printf '\n\033[31m%s\033[0m\n' "$*" >&2; exit 1; }
# The version being installed: the git commit, marked when the app's files differ from it.
version() {
  local v; v="$(git -C "$REPO" rev-parse --short=12 HEAD 2>/dev/null || echo local)"
  git -C "$REPO" diff --quiet HEAD -- app 2>/dev/null || v="$v+changes"
  echo "$v"
}
go_back_hint() {
  local last; last="$(cat "$GOOD" 2>/dev/null || true)"
  if [ -n "$last" ] && [ "${last%+changes}" != "$last" ]; then return; fi
  if [ -n "$last" ] && [ "$last" != local ] && [ "$last" != "$NEW" ]; then
    echo "To install the version that last worked ($last) again:"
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
NEW="$(version)"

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
  sudo install -d -m 755 /usr/local/lib/nodejs # the script's umask 077 would make it readable only by root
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
if ! (cd "$REPO" && "$NODE" --test app/test/*.test.mjs >"$REPO/setup/last-test.log" 2>&1); then
  systemctl is-active --quiet "$SERVICE" 2>/dev/null && echo "The app that was already running has not been touched and keeps running."
  go_back_hint
  stop "Some tests failed, so nothing was changed. See setup/last-test.log, and please open an issue with it."
fi
echo "All tests passed."

# ---------- 3. Ports, the new copy and its service file ----------
say "3. Getting version $NEW ready..."
main_pid() { systemctl show -p MainPID --value "$SERVICE" 2>/dev/null || echo 0; }
# Who listens on a port: "free", "app" (this app's service) or "other".
port_user() {
  command -v ss >/dev/null || { echo free; return; }
  # sudo: the service has a capability (port 80), so Linux hides which process it is from ordinary users, even the same one.
  local lines pid; lines="$(sudo ss -ltnpH "sport = :$1" 2>/dev/null || true)"
  [ -n "$lines" ] || { echo free; return; }
  pid="$(main_pid)"
  if [ "$pid" != 0 ] && grep -q "pid=$pid," <<<"$lines"; then echo app; else echo other; fi
}
for p in ${PORTS//,/ }; do
  case "$(port_user "$p")" in
    other)
      [ "$p" = "$FIRST" ] && stop "Another program is using port $p, so nothing was changed. Choose another port: PI_HOUSE_LIGHTS_PORTS=8091,80 bash setup/install.sh"
      echo "Note: another program is using port $p. The app will answer on the other ports." ;;
  esac
done
mkdir -p "$DATA/app" "$DATA/backups" "$RELEASES"
chmod 700 "$DATA" "$DATA/backups"
NEXT="$RELEASES/next"
rm -rf "$NEXT"; mkdir -p "$NEXT"
cp -a "$REPO/app" "$NEXT/app"
echo "$NEW" >"$NEXT/VERSION"
chmod -R go-w,a+rX "$NEXT"
UNIT="$(mktemp -d)"
"$NODE" "$REPO/setup/service.mjs" --repo "$REPO" --node "$NODE" --user "$(id -un)" --ports "$PORTS" >"$UNIT/final" || { rm -rf "$UNIT" "$NEXT"; stop "Could not make the service file (see the message above). Nothing was changed."; }
if command -v systemd-analyze >/dev/null; then
  # Checked with the new copy's path (release/current is still the old one); its exit code decides, and everything it says is shown.
  "$NODE" "$REPO/setup/service.mjs" --repo "$REPO" --node "$NODE" --user "$(id -un)" --ports "$PORTS" --app "$NEXT/app" >"$UNIT/$SERVICE.service"
  if ! OUT="$(systemd-analyze verify "$UNIT/$SERVICE.service" 2>&1)"; then
    printf '%s\n' "$OUT" >&2; rm -rf "$UNIT" "$NEXT"
    stop "systemd found a problem with the service file (above). Nothing was changed."
  fi
  grep -F "$SERVICE.service" <<<"$OUT" >&2 || true # warnings about this file, if any
fi
echo "Ready."

# ---------- 4. Switch, with a backup taken while the app is stopped ----------
say "4. Switching to version $NEW..."
STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP="$DATA/backups/before-update-$STAMP"
OLD_VERSION="$(cat "$RELEASES/current/VERSION" 2>/dev/null || true)"
HAD_UNIT=""; [ -f "$UNIT_PATH" ] && HAD_UNIT=1
# The old version's first port, from its own service file: after going back, that is where it answers (PI-010).
OLD_FIRST=""; [ -n "$HAD_UNIT" ] && OLD_FIRST="$(grep -oE -- '--port"? +"?[0-9]+' "$UNIT_PATH" | grep -oE '[0-9]+$' | head -1 || true)"
OLD_FIRST="${OLD_FIRST:-$FIRST}"
WAS_ACTIVE=""; systemctl is-active --quiet "$SERVICE" 2>/dev/null && WAS_ACTIVE=1
# What has been changed so far, so going back undoes exactly that.
MOVED_OLD="" SWITCHED="" UNIT_CHANGED="" RAN_NEW=""

# Ready: systemd says the service is running, and the service's own process answers on the port as Pi House Lights, with that version.
ready() { # port version
  local pid; systemctl is-active --quiet "$SERVICE" || return 1
  pid="$(main_pid)"; [ "$pid" != 0 ] || return 1
  "$NODE" "$REPO/setup/ready.mjs" --port "$1" --pid "$pid" --version "$2" --quiet
}
wait_ready() { # port version
  for _ in $(seq 1 "$WAIT_S"); do
    if ready "$1" "$2"; then sleep 2; ready "$1" "$2" && return 0; fi # and it stays up
    sleep 1
  done
  return 1
}
# Stopped: systemd answered, and said in so many words that the service is not running. A failed or empty answer is not proof (PI-009).
stopped() { local s; s="$(systemctl show -p ActiveState --value "$SERVICE" 2>/dev/null)" || return 1; [ "$s" = inactive ] || [ "$s" = failed ]; }
# Puts back what step 4 changed and starts the old version again (PI-009: whatever failed, once the app was stopped).
go_back() { # what went wrong
  trap - ERR; set +e
  echo "$1" >&2
  sudo systemctl stop "$SERVICE" 2>/dev/null
  # PI-013: nothing is moved or put back while the new version might still be running (it could be writing to your data).
  if ! stopped; then
    local where=""
    [ -n "$SWITCHED" ] && where=" release/current is the new version ($NEW)."
    [ -n "$MOVED_OLD" ] && where="$where The version that worked before${OLD_VERSION:+ ($OLD_VERSION)} is in release/previous."
    [ -d "$BACKUP" ] && where="$where Your data as it was before is copied in data/backups/$(basename "$BACKUP")."
    echo "First stop it with: sudo systemctl stop $SERVICE" >&2; go_back_hint
    stop "Version $NEW did not work, and it could not be stopped, so nothing was put back (doing that while it runs could damage your data).$where See: journalctl -u $SERVICE -n 50"
  fi
  [ -d "$NEXT" ] && rm -rf "$NEXT"
  if [ -n "$SWITCHED" ]; then rm -rf "$RELEASES/failed"; mv "$RELEASES/current" "$RELEASES/failed"; fi
  if [ -n "$MOVED_OLD" ] && [ ! -d "$RELEASES/current" ]; then mv "$RELEASES/previous" "$RELEASES/current"; fi
  if [ -n "$UNIT_CHANGED" ]; then
    if [ -n "$HAD_UNIT" ]; then sudo install -m 644 "$BACKUP/$SERVICE.service" "$UNIT_PATH"; else sudo systemctl disable "$SERVICE" >/dev/null 2>&1; sudo rm -f "$UNIT_PATH"; fi
  fi
  if [ -n "$RAN_NEW" ] && [ -d "$BACKUP/app" ]; then rm -rf "$DATA/app"; cp -a "$BACKUP/app" "$DATA/app"; fi
  sudo systemctl daemon-reload
  sudo systemctl reset-failed "$SERVICE" 2>/dev/null
  # PI-012: a first install that failed is stopped, taken out of startup and its service file removed (above); data is as it was.
  if [ -z "$HAD_UNIT" ]; then go_back_hint; stop "Version $NEW could not be installed. It was stopped and removed, so nothing runs at startup, and your data is kept.$([ -n "$SWITCHED" ] && echo " The new copy is kept in release/failed.") Fix the problem above, then run this script again."; fi
  if [ -z "$OLD_VERSION" ]; then go_back_hint; stop "Version $NEW could not be installed, and there was no earlier version here to go back to. See the message above."; fi
  local data="your data as it was"; [ -n "$RAN_NEW" ] || data="your data untouched"
  if [ -z "$WAS_ACTIVE" ]; then stop "Version $NEW could not be installed. Version $OLD_VERSION is back in place, with $data. It was not running before, so it was not started."; fi
  say "Going back to the version that worked before ($OLD_VERSION)..."
  sudo systemctl start "$SERVICE"
  if wait_ready "$OLD_FIRST" "$OLD_VERSION"; then
    stop "Version $NEW did not work, so the app is back on version $OLD_VERSION (port $OLD_FIRST), with $data.$([ -n "$SWITCHED" ] && echo " The new copy is kept in release/failed.")"
  fi
  stop "Version $NEW did not work, and going back to $OLD_VERSION did not either. See: journalctl -u $SERVICE -n 50"
}

# PI-009: nothing is backed up or switched unless the old version has really stopped. If it cannot be stopped, nothing was changed.
if [ -n "$HAD_UNIT" ] || [ -n "$WAS_ACTIVE" ]; then
  if ! sudo systemctl stop "$SERVICE" || ! stopped; then
    rm -rf "$UNIT" "$NEXT"
    running="It is no longer running"; systemctl is-active --quiet "$SERVICE" 2>/dev/null && running="It is still running"
    stop "The app could not be stopped, so nothing was changed: version ${OLD_VERSION:-installed before} is still in place. $running. See: journalctl -u $SERVICE -n 50"
  fi
fi
trap 'go_back "Something failed while switching (line $LINENO), after the app was stopped."' ERR
mkdir -p "$BACKUP"
[ -n "$(ls -A "$DATA/app" 2>/dev/null)" ] && cp -a "$DATA/app" "$BACKUP/app"
[ -n "$HAD_UNIT" ] && cp "$UNIT_PATH" "$BACKUP/$SERVICE.service"
echo "Your data is copied to data/backups/$(basename "$BACKUP") (the app was stopped, so the copy is complete)."
find "$DATA/backups" -mindepth 1 -maxdepth 1 -type d -name 'before-update-*' | sort | head -n -5 | while read -r old; do rm -rf "$old"; done # keep the last 5
rm -rf "$RELEASES/previous"
if [ -d "$RELEASES/current" ]; then mv "$RELEASES/current" "$RELEASES/previous"; MOVED_OLD=1; fi
mv "$NEXT" "$RELEASES/current"; SWITCHED=1
UNIT_CHANGED=1; sudo install -m 644 "$UNIT/final" "$UNIT_PATH"
rm -rf "$UNIT"
sudo systemctl daemon-reload
sudo systemctl enable "$SERVICE" >/dev/null 2>&1
RAN_NEW=1; sudo systemctl start "$SERVICE"

# ---------- 5. Is it really this app, this version? ----------
say "5. Waiting for the app to answer..."
if ! wait_ready "$FIRST" "$NEW"; then
  trap - ERR
  echo "The new version did not start properly. What it said:" >&2
  journalctl -u "$SERVICE" -n 20 --no-pager >&2 2>/dev/null || true
  "$NODE" "$REPO/setup/ready.mjs" --port "$FIRST" --version "$NEW" >&2 || true
  go_back "Version $NEW did not answer as the app." # an update goes back to the old version; a first install is taken out again (PI-012)
fi
trap - ERR
echo "$NEW" >"$GOOD"
WORKS=()
for p in ${PORTS//,/ }; do
  if ready "$p" "$NEW"; then WORKS+=("$p"); else echo "(Port $p is not answering as the app; it still works on the others. See: journalctl -u $SERVICE -n 20)"; fi
done
say "Done. The app is running (version $NEW)."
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
echo "Phones on a VPN or another network cannot open it until you allow that network: node app/tools/networks.mjs"
