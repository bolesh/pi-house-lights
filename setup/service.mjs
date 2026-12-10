// Makes the systemd service file for Pi House Lights. Used by install.sh; tested by app/test/install.test.mjs.
//   node setup/service.mjs --repo <folder> --node <node path> --user <name> --ports 8090,80 [--app <code folder>]
// The service runs the copy of the app the installer checked (<repo>/release/current/app), never the git folder itself: a "git pull" (or a
// restart before the installer has run its tests) cannot start new, unchecked code. --app is only for checking the file before that copy is in place.
// Prints the file, or a plain message and exit code 1 when something given to it is not safe to put in the file.
//
// Every value is checked before it goes in: folder and program paths may only hold letters, numbers, spaces and . _ - + @ , : /
// (so nothing can end a line or start a new setting), and are quoted, so a folder with spaces works.
//
// Protections (systemd): the app runs as the installing user (its data lives in that user's folder), with:
//   1. no way to gain more rights (NoNewPrivileges, RestrictSUIDSGID) and only one capability: CAP_NET_BIND_SERVICE, to answer on port 80;
//   2. a read-only system and home folder (ProtectSystem=strict, ProtectHome=read-only), except its own data folder;
//   3. its own /tmp, no hardware devices, no kernel settings, modules, logs or clock;
//   4. network only through IPv4 / IPv6 / local sockets / netlink (Govee, WLED and Tuya use IPv4 UDP, multicast and TCP; netlink lists the Pi's networks);
//   5. new files readable only by that user (UMask=0077).
// Left out on purpose: MemoryDenyWriteExecute (Node.js needs it for its compiler), SystemCallArchitectures=native (32-bit Raspberry Pi OS
// runs on a 64-bit kernel, so "native" would block Node.js), PrivateNetwork / IPAddressDeny (the lights are on the network).
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

const SAFE_PATH = /^\/[A-Za-z0-9 ._+@,:\/-]*$/;
/** "8090,80" -> [8090, 80]. Up to 4 ports, 1-65535, no repeats. */
export function checkPorts(s) {
  if (!/^\d{1,5}(,\d{1,5}){0,3}$/.test(String(s ?? ""))) throw new Error(`Ports must look like 8090 or 8090,80 (got "${s}").`);
  const list = s.split(",").map(Number);
  if (list.some((p) => p < 1 || p > 65535)) throw new Error("Each port must be from 1 to 65535.");
  if (new Set(list).size !== list.length) throw new Error("A port is listed twice.");
  return list;
}
export function checkPath(p, what) {
  if (typeof p !== "string" || !SAFE_PATH.test(p) || p.includes("//") || /(^|\/)\.\.?(\/|$)/.test(p)) {
    throw new Error(`The ${what} (${JSON.stringify(p)}) has characters the service file cannot hold safely. Use a folder whose path has only letters, numbers, spaces and . _ - + @ , :`);
  }
  return p.replace(/\/+$/, "") || "/";
}
export function checkUser(u) {
  if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(String(u ?? ""))) throw new Error(`The user name "${u}" is not a plain Linux user name.`);
  if (u === "root") throw new Error("The app must not run as root. Run the install script as your normal user.");
  return u;
}
/** One argument for ExecStart: quoted, with systemd's special characters escaped (the checks above already keep them out). */
const arg = (s) => '"' + String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%").replace(/\$/g, "$$$$") + '"';

export function makeUnit({ repo, node, user, ports, app }) {
  const r = checkPath(repo, "app folder"), n = checkPath(node, "Node.js path"), u = checkUser(user), p = checkPorts(ports);
  const code = app == null ? r + "/release/current/app" : checkPath(app, "app code folder");
  const data = r + "/data";
  return `[Unit]
Description=Pi House Lights
After=network-online.target
Wants=network-online.target

[Service]
User=${u}
WorkingDirectory=${r.replace(/%/g, "%%")}
ExecStart=${[n, code + "/server/main.mjs", "--data", data + "/app", "--host", "0.0.0.0", "--port", p.join(",")].map(arg).join(" ")}
Restart=always
RestartSec=5
# Lets the app also answer on port 80, so http://<name>.local works without :8090. Its only capability.
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=true
RestrictSUIDSGID=true
# Read-only everywhere except its own data folder.
ProtectSystem=strict
ProtectHome=read-only
ReadWritePaths=${arg(data)}
PrivateTmp=true
PrivateDevices=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectKernelLogs=true
ProtectControlGroups=true
ProtectClock=true
ProtectHostname=true
RestrictRealtime=true
RestrictNamespaces=true
LockPersonality=true
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK
UMask=0077

[Install]
WantedBy=multi-user.target
`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const { values: o } = parseArgs({ options: { repo: { type: "string" }, node: { type: "string" }, user: { type: "string" }, ports: { type: "string" }, app: { type: "string" } } });
    process.stdout.write(makeUnit(o));
  } catch (e) { console.error(e.message); process.exit(1); }
}
