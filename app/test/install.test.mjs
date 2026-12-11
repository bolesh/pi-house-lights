// The service file the install script writes (setup/service.mjs), and the script itself. Audit 001: PI-002, PI-003, PI-004. Audit 002: PI-006, PI-007.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeUnit, checkPorts, checkPath, checkUser } from "../../setup/service.mjs";

const OK = { repo: "/home/pi/pi-house-lights", node: "/usr/local/bin/node", user: "pi", ports: "8090,80" };
const lines = (u) => u.split("\n").filter((l) => l && !l.startsWith("#"));

test("install: the service file is well formed, with the expected protections", () => {
  const u = makeUnit(OK);
  for (const l of lines(u)) assert.match(l, /^(\[(Unit|Service|Install)\]|[A-Za-z]+=.*)$/, l);
  assert.match(u, /^ExecStart="\/usr\/local\/bin\/node" "\/home\/pi\/pi-house-lights\/release\/current\/app\/server\/main.mjs" "--data" "\/home\/pi\/pi-house-lights\/data\/app" "--host" "0.0.0.0" "--port" "8090,80"$/m);
  assert.match(u, /^User=pi$/m);
  for (const l of ["NoNewPrivileges=true", "PrivateTmp=true", "ProtectSystem=strict", "ProtectHome=read-only", 'ReadWritePaths="/home/pi/pi-house-lights/data"', "ProtectKernelTunables=true", "ProtectKernelModules=true", "ProtectControlGroups=true", "RestrictSUIDSGID=true", "CapabilityBoundingSet=CAP_NET_BIND_SERVICE", "AmbientCapabilities=CAP_NET_BIND_SERVICE", "UMask=0077", "RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK"]) assert.ok(u.split("\n").includes(l), l);
  // Would break Node.js or the lights on a Pi: never added.
  for (const l of ["MemoryDenyWriteExecute", "SystemCallArchitectures", "PrivateNetwork", "IPAddressDeny"]) assert.ok(!lines(u).some((x) => x.startsWith(l)), l);
});

test("install: a folder with spaces is quoted, so the service still starts", () => {
  const u = makeUnit({ ...OK, repo: "/home/pi/My Lights/pi-house-lights" });
  assert.match(u, /^ExecStart="\/usr\/local\/bin\/node" "\/home\/pi\/My Lights\/pi-house-lights\/release\/current\/app\/server\/main.mjs" "--data" "\/home\/pi\/My Lights\/pi-house-lights\/data\/app"/m);
  assert.match(u, /^WorkingDirectory=\/home\/pi\/My Lights\/pi-house-lights$/m);
  assert.match(u, /^ReadWritePaths="\/home\/pi\/My Lights\/pi-house-lights\/data"$/m);
  assert.equal(checkPath("/home/pi/a-b_c.d+e@f,g:h/", "x"), "/home/pi/a-b_c.d+e@f,g:h");
});

test("install: nothing given to it can add a setting or run something else", () => {
  for (const repo of ["/home/pi/x\nExecStartPre=/bin/sh -c evil", "/home/pi/$(evil)", "/home/pi/x%n", '/home/pi/"x', "/home/pi/x\\y", "/home/pi/x;y", "/home/pi/../etc", "relative/path", "", null]) assert.throws(() => makeUnit({ ...OK, repo }), /cannot hold safely/, String(repo));
  assert.throws(() => makeUnit({ ...OK, node: "/usr/bin/node\nUser=root" }), /cannot hold safely/);
  for (const user of ["root", "pi\nUser=root", "Pi", "a b", "", undefined]) assert.throws(() => checkUser(user), String(user));
  for (const ports of ["8090\nExecStartPre=/bin/sh", "8090;80", "0", "70000", "8090,8090", "1,2,3,4,5", "", "80 ,90", "abc"]) assert.throws(() => checkPorts(ports), String(ports));
  assert.deepEqual(checkPorts("8091"), [8091]); assert.deepEqual(checkPorts("8090,80"), [8090, 80]);
});

test("PI-007: the service runs the installer's checked copy (release/current), never the git folder; --app only for checking", () => {
  assert.ok(makeUnit(OK).includes('"/home/pi/pi-house-lights/release/current/app/server/main.mjs"'));
  assert.ok(!makeUnit(OK).includes('"/home/pi/pi-house-lights/app/server/main.mjs"'));
  assert.ok(makeUnit({ ...OK, app: "/home/pi/pi-house-lights/release/next/app" }).includes('"/home/pi/pi-house-lights/release/next/app/server/main.mjs"'));
  assert.throws(() => makeUnit({ ...OK, app: "/home/pi/x\nUser=root" }), /cannot hold safely/);
});

const script = () => readFileSync(new URL("../../setup/install.sh", import.meta.url), "utf8");
const order = (s, ...parts) => { let at = -1; for (const p of parts) { const i = s.indexOf(p, at + 1); assert.ok(i > at, `"${p}" comes after the step before it`); at = i; } };

test("PI-006: ready means the service is active and its own process answers as this app, this version (not just \"some HTTP 200\")", () => {
  const s = script();
  assert.ok(!/\/api\/session/.test(s), "no longer trusts /api/session");
  assert.match(s, /systemctl is-active --quiet "\$SERVICE" \|\| return 1/);
  assert.match(s, /setup\/ready\.mjs" --port "\$1" --pid "\$pid" --version "\$2"/);
  assert.match(s, /pid=\$pid,/); // a port is "the app's" only when the service's own process listens on it
  assert.match(s, /lines="\$\(sudo ss -ltnpH/); // without sudo, ss cannot name the service's process (its capability hides it), so the app looked like "another program"
  assert.match(s, /\[ "\$p" = "\$FIRST" \] && stop "Another program is using port/);
  order(s, "--test app/test/*.test.mjs", "port_user", 'sudo systemctl stop "$SERVICE"', 'sudo systemctl start "$SERVICE"', 'if ! wait_ready "$FIRST" "$NEW"', 'echo "$NEW" >"$GOOD"');
  // Node 22 (the version this script installs) does not take a folder after --test: the files are listed (the shell expands the pattern).
  assert.ok(!/--test app\/test\/(\s|"|$)/m.test(s), "tests are run as a file list, not a folder");
  assert.equal(s.match(/>"\$GOOD"/g).length, 1, "last-good-version is written in one place only, after the new version is ready");
});

test("PI-007: a consistent backup (app stopped), the old service file kept, automatic going back, and systemd-analyze's exit code respected", () => {
  const s = script();
  order(s, "go_back() {", 'if ! sudo systemctl stop "$SERVICE" || ! stopped; then', 'cp -a "$DATA/app" "$BACKUP/app"', 'cp "$UNIT_PATH" "$BACKUP/$SERVICE.service"', 'mv "$NEXT" "$RELEASES/current"', 'sudo systemctl start "$SERVICE"');
  order(s, "go_back() {", 'mv "$RELEASES/previous" "$RELEASES/current"', 'sudo install -m 644 "$BACKUP/$SERVICE.service" "$UNIT_PATH"', 'cp -a "$BACKUP/app" "$DATA/app"', 'wait_ready "$OLD_FIRST" "$OLD_VERSION"');
});

test("PI-009 / PI-010 / PI-012: the app must really stop first; once it is stopped, any failure goes back (not only a failed readiness check), checked on the old version's own port", () => {
  const s = script();
  // The ERR trap is set right after the stop, and cleared only once the new version is ready.
  order(s, 'if ! sudo systemctl stop "$SERVICE" || ! stopped; then', "trap 'go_back ", 'mkdir -p "$BACKUP"', 'rm -rf "$RELEASES/previous"', 'mv "$NEXT" "$RELEASES/current"; SWITCHED=1',
    'UNIT_CHANGED=1; sudo install -m 644 "$UNIT/final" "$UNIT_PATH"', 'RAN_NEW=1; sudo systemctl start "$SERVICE"', 'if ! wait_ready "$FIRST" "$NEW"', "trap - ERR", 'echo "$NEW" >"$GOOD"');
  // Going back undoes only what was changed, and puts the data back only when the new version ran.
  assert.match(s, /if \[ -n "\$SWITCHED" \]; then rm -rf "\$RELEASES\/failed"; mv "\$RELEASES\/current" "\$RELEASES\/failed"; fi/);
  assert.match(s, /if \[ -n "\$RAN_NEW" \] && \[ -d "\$BACKUP\/app" \]/);
  // PI-009: a stop that fails (or leaves the app running) changes nothing: no backup, no switch, the new copy is removed.
  assert.ok(!/systemctl stop "\$SERVICE" 2>\/dev\/null \|\| true/.test(s), "the stop's failure is no longer ignored");
  order(s, 'if ! sudo systemctl stop "$SERVICE" || ! stopped; then', 'rm -rf "$UNIT" "$NEXT"', 'stop "The app could not be stopped, so nothing was changed', "trap 'go_back ", 'mkdir -p "$BACKUP"');
  // Stopped only when systemd answered and said inactive or failed: a failed or empty answer is no proof (Entry 6).
  assert.match(s, /^stopped\(\) \{ local s; s="\$\(systemctl show -p ActiveState --value "\$SERVICE" 2>\/dev\/null\)" \|\| return 1; \[ "\$s" = inactive \] \|\| \[ "\$s" = failed \]; \}$/m);
  // PI-013: going back moves nothing and puts no data back until the failed version is confirmed stopped.
  order(s, "go_back() {", 'sudo systemctl stop "$SERVICE" 2>/dev/null', "if ! stopped; then", 'stop "Version $NEW did not work, and it could not be stopped, so nothing was put back',
    'rm -rf "$NEXT"', 'mv "$RELEASES/current" "$RELEASES/failed"', 'mv "$RELEASES/previous" "$RELEASES/current"', 'cp -a "$BACKUP/app" "$DATA/app"', 'sudo systemctl start "$SERVICE"');
  // PI-012: a readiness failure always goes through go_back, also on a first install (it used to skip it when nothing was moved).
  order(s, 'if ! wait_ready "$FIRST" "$NEW"', 'go_back "Version $NEW did not answer as the app."', "trap - ERR", 'echo "$NEW" >"$GOOD"');
  assert.ok(!/if \[ -n "\$MOVED_OLD" \]; then go_back/.test(s), "no first-install shortcut past the cleanup");
  order(s, "go_back() {", 'sudo systemctl disable "$SERVICE"', 'sudo rm -f "$UNIT_PATH"', 'sudo systemctl daemon-reload', 'if [ -z "$HAD_UNIT" ]; then go_back_hint; stop "Version $NEW could not be installed. It was stopped and removed');
  // PI-010: the old first port comes from the old service file, read before it is replaced.
  order(s, 'OLD_FIRST="$(grep -oE', 'cp "$UNIT_PATH" "$BACKUP/$SERVICE.service"', 'sudo install -m 644 "$UNIT/final" "$UNIT_PATH"');
  assert.ok(!/wait_ready "\$OLD_VERSION"/.test(s), "the old version is never checked on the new port");
  assert.match(s, /if ! OUT="\$\(systemd-analyze verify "\$UNIT\/\$SERVICE\.service" 2>&1\)"; then/);
  assert.ok(!/systemd-analyze verify[^\n]*\| *grep/.test(s), "verify's result is not decided by grep");
  assert.match(s, /^umask 077$/m); assert.match(s, /chmod 700 "\$DATA" "\$DATA\/backups"/);
  assert.match(s, /setup\/service\.mjs" --repo/); // the service file comes from the checked generator
  assert.ok(!/User=\$USER|ExecStart=\$NODE/.test(s), "no unquoted service lines written by the script itself");
});
