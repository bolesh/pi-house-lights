#!/usr/bin/env bash
# The installer, for real, on a Linux machine with systemd (GitHub Actions; see workflows/test.yml).
# It installs, updates, breaks and removes the pi-house-lights service: never run it on a Pi you use.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
SERVICE=pi-house-lights
pass() { printf '\033[32mPASS\033[0m %s\n' "$*"; }
fail() { printf '\033[31mFAIL\033[0m %s\n' "$*"; journalctl -u "$SERVICE" -n 30 --no-pager || true; exit 1; }
health() { curl -fsS "http://127.0.0.1:$1/api/health"; }
field() { node -e 'let s="";process.stdin.on("data",(d)=>{s+=d;}).on("end",()=>console.log(JSON.parse(s)[process.argv[1]]))' "$1"; }
short() { git rev-parse --short=12 HEAD; }
git config user.email ci@example.invalid
git config user.name CI
IMPOSTOR="$(mktemp -d)/impostor.mjs"
# Not the app: answers everything with 200, even /api/session, and even pretends to be the app on /api/health.
cat >"$IMPOSTOR" <<'JS'
import { createServer } from "node:http";
createServer((q, r) => { r.writeHead(200, { "Content-Type": "application/json" }); r.end(JSON.stringify({ app: "pi-house-lights", ready: true, pid: 1, version: process.argv[3], hasPassword: false, loggedIn: false })); }).listen(+process.argv[2], "0.0.0.0");
JS

echo "== 1. The required port is taken by another program"
node "$IMPOSTOR" 8090 "$(short)" & IMP=$!
sleep 1
if PI_HOUSE_LIGHTS_PORTS=8090 bash setup/install.sh >/tmp/out1.txt 2>&1; then cat /tmp/out1.txt; fail "installed although port 8090 was taken"; fi
cat /tmp/out1.txt
grep -q "Another program is using port 8090" /tmp/out1.txt || fail "no message about the port"
[ ! -f "/etc/systemd/system/$SERVICE.service" ] || fail "the service file was written anyway"
kill "$IMP"; wait "$IMP" 2>/dev/null || true
pass "a taken port stops the install before anything changes"

echo "== 2. A fresh install (ports 8090, 80 and 8092); another program on 8092 is not taken for the app"
node "$IMPOSTOR" 8092 "$(short)" & IMP=$!
sleep 1
PI_HOUSE_LIGHTS_PORTS=8090,80,8092 bash setup/install.sh | tee /tmp/out2.txt
V1="$(short)"
[ "$(cat data/last-good-version)" = "$V1" ] || fail "last-good-version is not $V1"
grep -q "Port 8092 is not answering as the app" /tmp/out2.txt || fail "the program on 8092 was taken for the app"
[ "$(health 8090 | field version)" = "$V1" ] || fail "port 8090 does not run $V1"
[ "$(health 80 | field version)" = "$V1" ] || fail "port 80 does not run $V1"
[ "$(health 8090 | field pid)" = "$(systemctl show -p MainPID --value "$SERVICE")" ] || fail "port 8090 is not the service's own process"
kill "$IMP"; wait "$IMP" 2>/dev/null || true
IP="$(hostname -I | awk '{print $1}')"
CODE="$(curl -s -o /dev/null -w '%{http_code}' "http://$IP:8090/api/health")"
[ "$CODE" = 404 ] || fail "/api/health answered $CODE to another computer (only this one may ask)"
[ "$(curl -s -o /dev/null -w '%{http_code}' "http://$IP:8090/")" = 200 ] || fail "the page does not open from this machine's own network"
pass "installed; ready means the service's own process, this version"

echo "== 3. Permissions"
[ "$(stat -c %a data)" = 700 ] || fail "data is $(stat -c %a data), not 700"
[ "$(stat -c %a data/backups)" = 700 ] || fail "data/backups is not 700"
[ "$(stat -c %a data/app/setup-code.txt)" = 600 ] || fail "setup-code.txt is not 600"
for f in data/app/*; do [ "$(( 0$(stat -c %a "$f") & 077 ))" = 0 ] || fail "$f can be read by others ($(stat -c %a "$f"))"; done
[ "$(stat -c '%a %U' "/etc/systemd/system/$SERVICE.service")" = "644 root" ] || fail "service file permissions"
pass "data only for its owner; service file root-owned"

echo "== 4. New code in the folder (git pull) is not run until it is installed"
printf '\nthrow new Error("unchecked code (CI)");\n' >>app/server/main.mjs
sudo systemctl restart "$SERVICE"; sleep 3
node setup/ready.mjs --port 8090 --version "$V1" || fail "a restart ran code the installer had not checked"
git checkout -- app/server/main.mjs
pass "the service runs the checked copy"

echo "== 5. A good update keeps a backup and the copy that worked before"
printf '\n// CI: a harmless change\n' >>app/server/places.mjs
git commit -qam "CI: harmless update"
V2="$(short)"
bash setup/install.sh | tee /tmp/out5.txt
[ "$(cat data/last-good-version)" = "$V2" ] || fail "last-good-version is not $V2"
[ "$(cat release/previous/VERSION)" = "$V1" ] || fail "release/previous is not $V1"
B="$(find data/backups -mindepth 1 -maxdepth 1 -type d -name 'before-update-*' | sort | tail -1)"
[ -d "$B/app" ] && [ -f "$B/$SERVICE.service" ] || fail "the backup lacks the data or the old service file"
grep -q "8092" "$B/$SERVICE.service" || fail "the backed-up service file is not the old one"
pass "updated to $V2"

echo "== 6. An update that does not start goes back by itself"
echo "kept" >data/app/ci-marker.txt
printf '\nthrow new Error("broken on purpose (CI)");\n' >>app/server/main.mjs
git commit -qam "CI: broken update"
V3="$(short)"
if PI_HOUSE_LIGHTS_WAIT=15 bash setup/install.sh >/tmp/out6.txt 2>&1; then cat /tmp/out6.txt; fail "a broken update was reported as working"; fi
cat /tmp/out6.txt
grep -q "back on version $V2" /tmp/out6.txt || fail "no message about going back"
[ "$(cat data/last-good-version)" = "$V2" ] || fail "last-good-version changed to $(cat data/last-good-version)"
[ "$(health 8090 | field version)" = "$V2" ] || fail "the app is not back on $V2"
[ "$(cat release/failed/VERSION)" = "$V3" ] || fail "the failed copy is not kept"
[ -f data/app/ci-marker.txt ] || fail "data was not restored from the backup"
! grep -qiE "local ?key|hash" /tmp/out6.txt || fail "the output mentions secrets"
pass "back on $V2 by itself"

echo "== 6b. A broken update on other ports goes back to the old version on its own port (PI-010)"
if PI_HOUSE_LIGHTS_PORTS=8094 PI_HOUSE_LIGHTS_WAIT=15 bash setup/install.sh >/tmp/out6b.txt 2>&1; then cat /tmp/out6b.txt; fail "a broken update was reported as working"; fi
cat /tmp/out6b.txt
grep -q "back on version $V2 (port 8090)" /tmp/out6b.txt || fail "going back was not checked on the old port"
[ "$(health 8090 | field version)" = "$V2" ] || fail "the app is not back on $V2 at port 8090"
grep -q '"8090,80"' "/etc/systemd/system/$SERVICE.service" || fail "the old service file (ports 8090,80) was not put back"
! curl -fsS -o /dev/null "http://127.0.0.1:8094/api/health" || fail "something still answers on the new port 8094"
pass "back on $V2 at port 8090"

echo "== 6c. A failure after the app is stopped, before the new version starts, goes back too (PI-009)"
git revert --no-edit HEAD >/dev/null
V4="$(short)"
sudo mkdir -p release/previous && sudo chattr +i release/previous # the switch cannot clear it: a real failure after the stop
if PI_HOUSE_LIGHTS_WAIT=15 bash setup/install.sh >/tmp/out6c.txt 2>&1; then cat /tmp/out6c.txt; sudo chattr -i release/previous; fail "the install was reported as working"; fi
sudo chattr -i release/previous; sudo rmdir release/previous
cat /tmp/out6c.txt
grep -q "Something failed while switching" /tmp/out6c.txt || fail "no message about the failure"
grep -q "back on version $V2 (port 8090), with your data untouched" /tmp/out6c.txt || fail "no message about going back"
[ "$(health 8090 | field version)" = "$V2" ] || fail "the app is not back on $V2"
[ "$(cat release/current/VERSION)" = "$V2" ] || fail "release/current is not $V2"
[ ! -d release/next ] || fail "release/next was left behind"
[ "$(cat data/last-good-version)" = "$V2" ] || fail "last-good-version changed"
[ -f data/app/ci-marker.txt ] || fail "data was lost"
pass "back on $V2 after a failure during the switch ($V4 not installed)"

echo "== 6d. The running app cannot be stopped: nothing is changed (PI-009)"
SHIM="$(mktemp -d)"
# A sudo that refuses to stop the service (as a stuck service or a policy would), or says it did and leaves it running.
cat >"$SHIM/sudo" <<'SH'
#!/usr/bin/env bash
if [ "$1 $2 $3" = "systemctl stop pi-house-lights" ]; then
  if [ "$SHIM_MODE" = refuse-later ]; then # the old version stops; stopping the new one is refused
    [ -f "$(dirname "$0")/stopped-once" ] || { touch "$(dirname "$0")/stopped-once"; exec /usr/bin/sudo "$@"; }
    echo "Job for pi-house-lights.service canceled (CI)." >&2; exit 1
  fi
  [ "$SHIM_MODE" = refuse ] && { echo "Job for pi-house-lights.service canceled (CI)." >&2; exit 1; }
  exit 0 # any other mode: says it stopped, but the app keeps running
fi
exec /usr/bin/sudo "$@"
SH
# A systemctl whose status answer fails or is empty (systemd busy, a D-Bus error): that is no proof the app stopped.
cat >"$SHIM/systemctl" <<'SH'
#!/usr/bin/env bash
if [ "$*" = "show -p ActiveState --value pi-house-lights" ]; then
  [ "$SHIM_MODE" = query-fails ] && { echo "Failed to get properties: Connection timed out (CI)" >&2; exit 1; }
  [ "$SHIM_MODE" = query-empty ] && { echo; exit 0; }
fi
exec /usr/bin/systemctl "$@"
SH
chmod +x "$SHIM/sudo" "$SHIM/systemctl"
for mode in refuse pretend query-fails query-empty; do
  BEFORE_PID="$(systemctl show -p MainPID --value "$SERVICE")"; BACKUPS="$(find data/backups -mindepth 1 -maxdepth 1 | wc -l)"; UNIT_SUM="$(sha256sum "/etc/systemd/system/$SERVICE.service")"
  if SHIM_MODE=$mode PATH="$SHIM:$PATH" bash setup/install.sh >/tmp/out6d.txt 2>&1; then cat /tmp/out6d.txt; fail "$mode: the install went on although the app was not stopped"; fi
  cat /tmp/out6d.txt
  grep -q "The app could not be stopped, so nothing was changed: version $V2 is still in place. It is still running." /tmp/out6d.txt || fail "$mode: no message about the stop"
  ! grep -q "Your data is copied" /tmp/out6d.txt || fail "$mode: a backup was taken while the app was running"
  [ "$(find data/backups -mindepth 1 -maxdepth 1 | wc -l)" = "$BACKUPS" ] || fail "$mode: a new backup folder was made"
  [ "$(systemctl show -p MainPID --value "$SERVICE")" = "$BEFORE_PID" ] || fail "$mode: the running app was restarted"
  [ "$(health 8090 | field version)" = "$V2" ] || fail "$mode: the app is not still on $V2"
  [ "$(cat release/current/VERSION)" = "$V2" ] || fail "$mode: release/current changed"
  [ ! -d release/next ] || fail "$mode: release/next was left behind"
  [ "$(sha256sum "/etc/systemd/system/$SERVICE.service")" = "$UNIT_SUM" ] || fail "$mode: the service file changed"
  [ "$(cat data/last-good-version)" = "$V2" ] || fail "$mode: last-good-version changed"
  [ -f data/app/ci-marker.txt ] || fail "$mode: data changed"
done
pass "a stop that fails, leaves the app running, or cannot be confirmed (status fails or is empty) changes nothing ($V2 still running)"

echo "== 6e. An update that hangs and then cannot be stopped: nothing is put back while it runs (PI-013)"
# Starts and stays running, but never answers: the readiness check fails, and then the stop is refused.
{ printf 'setInterval(() => {}, 1e6);\nawait new Promise(() => {});\n'; cat app/server/main.mjs; } >/tmp/main.mjs && cp /tmp/main.mjs app/server/main.mjs
git commit -qam "CI: an update that hangs"
V7="$(short)"
DATA_SUM="$(find data/app -type f -exec sha256sum {} + | sort)"
if SHIM_MODE=refuse-later PATH="$SHIM:$PATH" PI_HOUSE_LIGHTS_WAIT=15 bash setup/install.sh >/tmp/out6e.txt 2>&1; then cat /tmp/out6e.txt; fail "a hung update was reported as working"; fi
cat /tmp/out6e.txt
[ -f "$SHIM/stopped-once" ] || fail "the old version was never stopped (the test did not run as meant)"
grep -q "Version $V7 did not work, and it could not be stopped, so nothing was put back" /tmp/out6e.txt || fail "no message about the stop"
grep -q "release/current is the new version ($V7). The version that worked before ($V2) is in release/previous." /tmp/out6e.txt || fail "the message does not say where each copy is"
grep -q "First stop it with: sudo systemctl stop $SERVICE" /tmp/out6e.txt || fail "no way out given"
! grep -q "Going back to the version" /tmp/out6e.txt || fail "it went back while the new version was running"
systemctl is-active --quiet "$SERVICE" || fail "the test needs the hung version still running"
[ "$(cat release/current/VERSION)" = "$V7" ] || fail "release/current was moved while the app ran"
[ "$(cat release/previous/VERSION)" = "$V2" ] || fail "release/previous was moved while the app ran"
[ ! -d release/failed ] || [ "$(cat release/failed/VERSION)" != "$V7" ] || fail "the running copy was moved to release/failed"
[ "$(find data/app -type f -exec sha256sum {} + | sort)" = "$DATA_SUM" ] || fail "data was replaced while the app ran"
[ "$(cat data/last-good-version)" = "$V2" ] || fail "last-good-version changed"
# The way out it gave: stop it, then install a working version.
sudo systemctl stop "$SERVICE"
git revert --no-edit HEAD >/dev/null
V8="$(short)"
bash setup/install.sh | tee /tmp/out6e2.txt
[ "$(health 8090 | field version)" = "$V8" ] || fail "the recovery install is not running $V8"
[ -f data/app/ci-marker.txt ] || fail "data was lost"
rm -rf "$SHIM"
pass "a hung update that cannot be stopped is left as it is and explained; after stopping it, $V8 installed"

echo "== 7. Uninstall"
bash setup/uninstall.sh
! systemctl is-active --quiet "$SERVICE" || fail "still running"
[ ! -d release ] || fail "release/ left behind"
[ -f data/app/ci-marker.txt ] || fail "uninstall removed data"
pass "removed; data kept"

echo "== 8. A first install that does not answer is taken out again; data kept; a fixed retry works (PI-012)"
printf '\nthrow new Error("broken first install (CI)");\n' >>app/server/main.mjs
git commit -qam "CI: broken first install"
V5="$(short)"
if PI_HOUSE_LIGHTS_WAIT=15 bash setup/install.sh >/tmp/out8.txt 2>&1; then cat /tmp/out8.txt; fail "a broken first install was reported as working"; fi
cat /tmp/out8.txt
grep -q "Version $V5 could not be installed. It was stopped and removed, so nothing runs at startup, and your data is kept. The new copy is kept in release/failed." /tmp/out8.txt || fail "no message about the cleanup"
! systemctl is-active --quiet "$SERVICE" || fail "the failed first install is still running"
! systemctl is-enabled --quiet "$SERVICE" 2>/dev/null || fail "the failed first install still starts at boot"
[ ! -f "/etc/systemd/system/$SERVICE.service" ] || fail "the service file was left behind"
[ ! -d release/current ] || fail "the failed copy was left as release/current"
[ "$(cat release/failed/VERSION)" = "$V5" ] || fail "the failed copy is not kept in release/failed"
[ ! -d release/next ] || fail "release/next was left behind"
[ -f data/app/ci-marker.txt ] || fail "data was lost"
[ "$(cat data/last-good-version)" = "$V8" ] || fail "last-good-version changed"
git revert --no-edit HEAD >/dev/null
V6="$(short)"
bash setup/install.sh | tee /tmp/out8b.txt
[ "$(health 8090 | field version)" = "$V6" ] || fail "the retry is not running $V6"
[ "$(cat data/last-good-version)" = "$V6" ] || fail "the retry did not record $V6"
[ -f data/app/ci-marker.txt ] || fail "the retry lost data"
bash setup/uninstall.sh
pass "failed first install removed, data kept; the retry installed $V6"
echo "All installer checks passed."
