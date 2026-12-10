// Audit 002, PI-006: the installer's readiness check (setup/ready.mjs) against real HTTP listeners, and the app's /api/health.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir, networkInterfaces } from "node:os";
import { join } from "node:path";
import { checkReady } from "../../setup/ready.mjs";
import { Store } from "../server/store.mjs";
import { Auth } from "../server/auth.mjs";
import { Player } from "../server/player.mjs";
import { Director } from "../server/director.mjs";
import { Outages } from "../server/outages.mjs";
import { Lights } from "../server/lights.mjs";
import { makeServer } from "../server/web.mjs";

const listen = async (t, s, host = "127.0.0.1") => { await new Promise((r) => s.listen(0, host, r)); t.after(() => { s.closeAllConnections?.(); s.close(); }); return s.address().port; };
const other = (answer) => createServer((q, r) => answer(q, r));
const json = (f) => JSON.parse(readFileSync(new URL("../server/" + f, import.meta.url), "utf8"));
async function app(t, host = "127.0.0.1") {
  const dir = mkdtempSync(join(tmpdir(), "lights-")), store = new Store(dir, { starters: json("starters.json"), groups: json("starter-groups.json") });
  const lights = new Lights({ pretend: true }), player = new Player(await lights.sync([]), { devices: [] });
  const s = makeServer({ store, director: new Director(store, player, { outages: new Outages() }), auth: new Auth(dir), lights, allowed: () => true, health: { app: "pi-house-lights", version: "abc123def456", pid: process.pid }, log: () => {} });
  return listen(t, s, host);
}

test("PI-006: the app itself, this process and this version: ready", async (t) => {
  const port = await app(t);
  assert.equal(await checkReady({ port, pid: process.pid, version: "abc123def456" }), null);
  assert.match(await checkReady({ port, pid: process.pid + 1, version: "abc123def456" }), /another copy of the app/);
  assert.match(await checkReady({ port, pid: process.pid, version: "0123456789ab" }), /runs version abc123def456, not 0123456789ab/);
});

test("PI-006: another program on the port is never taken for the app, however it answers", async (t) => {
  const answers = [
    (q, r) => { r.writeHead(200, { "Content-Type": "text/html" }); r.end("<html>router login</html>"); }, // any page
    (q, r) => { r.writeHead(200, { "Content-Type": "application/json" }); r.end(JSON.stringify({ hasPassword: false, loggedIn: false })); }, // looks like /api/session
    (q, r) => { r.writeHead(200); r.end(JSON.stringify({ app: "other-app", ready: true, pid: process.pid, version: "abc123def456" })); },
    (q, r) => { r.writeHead(200); r.end(JSON.stringify({ app: "pi-house-lights", ready: true, pid: 1, version: "abc123def456" })); }, // an impostor (or an old copy) with another process
    (q, r) => { r.writeHead(302, { Location: "/login" }); r.end(); },
    (q, r) => { r.writeHead(404); r.end("{}"); },
    (q, r) => { r.writeHead(200); r.end("x".repeat(10000)); },
  ];
  for (const a of answers) {
    const port = await listen(t, other(a));
    assert.ok(await checkReady({ port, pid: process.pid, version: "abc123def456" }), a.toString().slice(0, 60));
  }
  const silent = await listen(t, other(() => {})); // takes the request and never answers: gives up after 3 seconds
  assert.match(await checkReady({ port: silent, pid: 1, version: "x" }), /nothing answers/);
  assert.match(await checkReady({ port: 1, pid: 1, version: "x" }), /nothing answers on port 1/);
});

test("PI-006: /api/health answers only this computer, and only when the app was given its details", async (t) => {
  const port = await app(t, "0.0.0.0");
  const get = (host, path) => new Promise((ok, no) => request({ host, port, path, headers: { Host: "127.0.0.1" } }, (r) => { r.resume(); ok(r.statusCode); }).on("error", no).end());
  assert.equal(await get("127.0.0.1", "/api/health"), 200);
  const lan = Object.values(networkInterfaces()).flat().find((a) => a && (a.family === "IPv4" || a.family === 4) && !a.internal)?.address;
  if (!lan) return t.skip("no network address on this computer to ask from");
  assert.equal(await get(lan, "/api/health"), 404, "asked from " + lan);
  assert.equal(await get(lan, "/"), 200, "the page itself still opens from the network");
});
