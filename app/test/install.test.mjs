// The service file the install script writes (setup/service.mjs). Audit 001: PI-002, PI-003, PI-004.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeUnit, checkPorts, checkPath, checkUser } from "../../setup/service.mjs";

const OK = { repo: "/home/pi/pi-house-lights", node: "/usr/local/bin/node", user: "pi", ports: "8090,80" };
const lines = (u) => u.split("\n").filter((l) => l && !l.startsWith("#"));

test("install: the service file is well formed, with the expected protections", () => {
  const u = makeUnit(OK);
  for (const l of lines(u)) assert.match(l, /^(\[(Unit|Service|Install)\]|[A-Za-z]+=.*)$/, l);
  assert.match(u, /^ExecStart="\/usr\/local\/bin\/node" "\/home\/pi\/pi-house-lights\/app\/server\/main.mjs" "--data" "\/home\/pi\/pi-house-lights\/data\/app" "--host" "0.0.0.0" "--port" "8090,80"$/m);
  assert.match(u, /^User=pi$/m);
  for (const l of ["NoNewPrivileges=true", "PrivateTmp=true", "ProtectSystem=strict", "ProtectHome=read-only", 'ReadWritePaths="/home/pi/pi-house-lights/data"', "ProtectKernelTunables=true", "ProtectKernelModules=true", "ProtectControlGroups=true", "RestrictSUIDSGID=true", "CapabilityBoundingSet=CAP_NET_BIND_SERVICE", "AmbientCapabilities=CAP_NET_BIND_SERVICE", "UMask=0077", "RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK"]) assert.ok(u.split("\n").includes(l), l);
  // Would break Node.js or the lights on a Pi: never added.
  for (const l of ["MemoryDenyWriteExecute", "SystemCallArchitectures", "PrivateNetwork", "IPAddressDeny"]) assert.ok(!lines(u).some((x) => x.startsWith(l)), l);
});

test("install: a folder with spaces is quoted, so the service still starts", () => {
  const u = makeUnit({ ...OK, repo: "/home/pi/My Lights/pi-house-lights" });
  assert.match(u, /^ExecStart="\/usr\/local\/bin\/node" "\/home\/pi\/My Lights\/pi-house-lights\/app\/server\/main.mjs" "--data" "\/home\/pi\/My Lights\/pi-house-lights\/data\/app"/m);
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

test("install: the script checks ports, waits for a real answer, backs up data and says how to go back", () => {
  const s = readFileSync(new URL("../../setup/install.sh", import.meta.url), "utf8");
  assert.match(s, /\[\[ "\$PORTS" =~ \^\[0-9\]\{1,5\}/); // ports checked before anything else
  assert.match(s, /setup\/service\.mjs" --repo/); // the service file comes from the checked generator
  assert.match(s, /systemd-analyze verify/);
  assert.match(s, /\/api\/session/); // ready means the app answers, not just that systemd started it
  assert.match(s, /before-update-/); assert.match(s, /last-good-version/); assert.match(s, /git checkout \$last/);
  assert.ok(s.indexOf("--test app/test/") < s.indexOf("systemctl restart"), "tests run before the running app is touched");
  assert.ok(!/User=\$USER|ExecStart=\$NODE/.test(s), "no unquoted service lines written by the script itself");
});
