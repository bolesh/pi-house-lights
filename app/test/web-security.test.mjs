// Audit 001 regression tests for the web server: SEC-001 (network), SEC-002 (setup code), SEC-003 (sessions), SEC-004 (house),
// SEC-006 (backup), PI-001 (every port has the same limits).
import test from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { mkdtempSync, readFileSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Store } from "../server/store.mjs";
import { Auth, IDLE_MS } from "../server/auth.mjs";
import { Player } from "../server/player.mjs";
import { Director } from "../server/director.mjs";
import { Outages } from "../server/outages.mjs";
import { Lights } from "../server/lights.mjs";
import { makeServer, HTTP_LIMITS } from "../server/web.mjs";

const json = (f) => JSON.parse(readFileSync(new URL("../server/" + f, import.meta.url), "utf8"));
const OWN_HOUSE = '{"views":[{"id":"front","name":"My Own Front"}]}', EXAMPLE = '{"views":[{"id":"front","name":"Example Front"}]}';
const DAY = 86400000;

async function rig(t, { login = true, allowed } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "lights-")), c = { now: +new Date(2026, 11, 1, 18) }, clock = { now: () => c.now };
  const store = new Store(dir, { starters: json("starters.json"), groups: json("starter-groups.json"), ...clock }), auth = new Auth(dir, clock);
  store.saveDevice({ name: "Front", driver: "pretend", bulbs: 30, route: [] });
  const lights = new Lights({ pretend: true }), player = new Player(await lights.sync(store.devices()), { ...clock, devices: store.devices() });
  const director = new Director(store, player, { ...clock, outages: new Outages(clock) });
  const server = makeServer({ store, director, auth, lights, house: () => OWN_HOUSE, example: () => EXAMPLE, ...(allowed && { allowed }), ...clock, log: () => {} });
  const second = server.another();
  await new Promise((r) => server.listen(0, "127.0.0.1", r)); await new Promise((r) => second.listen(0, "127.0.0.1", r));
  t.after(() => { for (const s of [server, second]) { s.closeAllConnections(); s.close(); } });
  const x = { dir, store, auth, lights, c, server, second, cookie: "", code: auth.setupCode, port: server.address().port };
  x.call = (method, path, body, headers = {}, port = x.port) => new Promise((ok, no) => {
    const r = request({ port, host: "127.0.0.1", method, path, headers: { ...(body !== undefined && { "Content-Type": "application/json" }), ...(x.cookie && { Cookie: x.cookie }), ...headers } }, (res) => {
      let s = ""; res.on("data", (q) => (s += q));
      res.on("end", () => { let j = null; try { j = JSON.parse(s); } catch { /* not JSON */ } ok({ code: res.statusCode, headers: res.headers, text: s, json: j, set: res.headers["set-cookie"]?.[0] }); });
    });
    r.on("error", no); r.end(body === undefined ? undefined : JSON.stringify(body));
  });
  x.get = (p, h, port) => x.call("GET", p, undefined, h, port); x.post = (p, b = {}, h, port) => x.call("POST", p, b, h, port);
  if (login) x.cookie = (await x.post("/api/create", { password: "longenough", code: x.code })).set.split(";")[0];
  return x;
}

test("SEC-001: a device outside the home networks gets nothing, not even the page, and no light is touched", async (t) => {
  const seen = [];
  const x = await rig(t, { login: false, allowed: (ip) => { seen.push(ip); return false; } });
  for (const p of ["/", "/app.js", "/house.json", "/api/session", "/api/state"]) assert.equal((await x.get(p)).code, 403, p);
  for (const p of ["/api/create", "/api/login", "/api/power"]) assert.equal((await x.post(p, { password: "longenough", code: x.code, on: true })).code, 403, p);
  assert.ok(seen.length >= 8 && seen.every((ip) => /127\.0\.0\.1/.test(ip)), "the check is given the caller's own address");
  assert.ok(!x.auth.hasPassword, "a refused device cannot create the password");
  assert.equal(x.lights.pretendOnes.l1.light.calls.length, 0);
});

test("SEC-001: names a website could control (DNS rebinding) and other sites' requests are refused", async (t) => {
  const x = await rig(t);
  for (const host of ["evil.example", "evil.example:8090", "192.168.50.24.evil.example", "8.8.8.8", "lights.evil.local", "[::1]:8090"]) {
    assert.equal((await x.get("/api/state", { Host: host })).code, 421, host);
    assert.equal((await x.post("/api/power", { on: true }, { Host: host })).code, 421, host);
  }
  for (const host of ["localhost:8090", "lights", "lights.local", "192.168.50.24:8090"]) assert.equal((await x.get("/api/state", { Host: host })).code, 200, host);
  assert.equal((await x.post("/api/power", { on: true }, { Origin: "http://evil.example" })).code, 403);
  assert.equal((await x.post("/api/power", { on: true }, { "Sec-Fetch-Site": "cross-site" })).code, 403);
  assert.equal((await x.post("/api/power", { on: true }, { "Sec-Fetch-Site": "same-site" })).code, 403);
  assert.equal(x.lights.pretendOnes.l1.light.calls.length, 0);
});

test("SEC-002: the setup code is made once, kept across restarts, needed to create the password, then deleted", async (t) => {
  const x = await rig(t, { login: false }), file = join(x.dir, "setup-code.txt");
  assert.ok(existsSync(file)); assert.equal(readFileSync(file, "utf8").trim(), x.code);
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(new Auth(x.dir).setupCode, x.code, "a restart keeps the same code: restarting does not open a new chance");
  assert.equal((await x.post("/api/create", { password: "longenough" })).json.code, "CODE");
  for (let i = 0; i < 4; i++) await x.post("/api/create", { password: "longenough", code: "ZZZZ-ZZZZ" });
  const r = await x.post("/api/create", { password: "longenough", code: x.code });
  assert.equal(r.json.code, "WAIT", "guessing the code is slowed down like guessing the password");
  x.c.now += 61000;
  assert.equal((await x.post("/api/create", { password: "longenough", code: x.code })).code, 200);
  assert.ok(!existsSync(file)); assert.equal(x.auth.setupCode, null);
  assert.equal((await x.post("/api/create", { password: "longenough", code: x.code })).code, 409, "used once only");
  assert.equal(new Auth(x.dir).setupCode, null);
});

test("SEC-002: forgetting the password makes a new setup code; the old one no longer works", async (t) => {
  const x = await rig(t), old = x.code;
  execFileSync(process.execPath, [fileURLToPath(new URL("../tools/reset-password.mjs", import.meta.url)), x.dir]);
  const after = new Auth(x.dir);
  assert.ok(after.setupCode && after.setupCode !== old);
  await assert.rejects(after.create("longenough", old), { code: "CODE" });
  assert.ok(await after.create("longenough", after.setupCode));
});

test("SEC-003: a device that is not used for 180 days is logged out by the Pi; one in use stays logged in", async (t) => {
  const x = await rig(t), first = x.cookie;
  x.cookie = ""; const other = (await x.post("/api/login", { password: "longenough" })).set.split(";")[0];
  assert.match((await x.post("/api/login", { password: "longenough" })).set, /Max-Age=15552000/); // the cookie matches: 180 days
  x.cookie = first;
  for (let i = 0; i < 4; i++) { x.c.now += 100 * DAY; assert.equal((await x.get("/api/session")).json.loggedIn, true, "visit " + i); } // used every 100 days: still in
  assert.equal((await x.get("/api/state")).code, 200);
  x.cookie = other; assert.equal((await x.get("/api/state")).code, 401, "400 days unused: logged out on the Pi, whatever the phone's cookie says");
  assert.equal(JSON.parse(readFileSync(join(x.dir, "login.json"), "utf8")).devices.length, 1, "expired devices are dropped from the file (3 logins, the 2 unused ones expired)");
  x.c.now += IDLE_MS + DAY; x.cookie = first; assert.equal((await x.get("/api/state")).code, 401);
});

test("SEC-004: your own house drawing only after login; before that the example, never cached", async (t) => {
  const x = await rig(t, { login: false });
  const before = await x.get("/house.json");
  assert.equal(before.code, 200); assert.equal(before.text, EXAMPLE); assert.match(before.headers["cache-control"], /no-store/); assert.match(before.headers.vary, /Cookie/);
  x.cookie = (await x.post("/api/create", { password: "longenough", code: x.code })).set.split(";")[0];
  assert.equal((await x.get("/house.json")).text, OWN_HOUSE);
  x.cookie = "lights=" + "a".repeat(43); assert.equal((await x.get("/house.json")).text, EXAMPLE);
});

test("SEC-006: secrets stay on the Pi: not in the backup download, the page's data or errors", async (t) => {
  const x = await rig(t), KEY = "Zq9!secretKey#77";
  x.store.saveDevice({ name: "Porch", driver: "tuya", bulbs: 10, route: [], device: "bf1234567890abcdefgh", host: "192.168.50.60", key: KEY, version: "3.4" });
  const b = await x.get("/api/backup");
  assert.equal(b.code, 200); assert.ok(!b.text.includes(KEY)); assert.ok(b.json.devices.some((d) => d.name === "Porch" && d.device === "bf1234567890abcdefgh" && !("key" in d)));
  assert.ok(x.store.all().devices.find((d) => d.name === "Porch").key === KEY, "the Pi itself keeps the key");
  assert.ok(!(await x.get("/api/state")).text.includes(KEY));
  assert.ok(!(await x.post("/api/device", { device: { name: "Porch", driver: "tuya", bulbs: 10, route: [], device: "bad", host: "192.168.50.60", key: KEY, version: "3.4" } })).text.includes(KEY));
  x.cookie = ""; assert.equal((await x.get("/api/backup")).code, 401);
});

test("PI-001: every port has the same limits and shares the same logins", async (t) => {
  const x = await rig(t);
  for (const s of [x.server, x.second]) {
    for (const [k, v] of Object.entries(HTTP_LIMITS)) assert.equal(s[k === "maxHeaderSize" ? "maxHeaderSize" : k] ?? s[k], v, k);
    assert.equal(s.maxConnections, 200);
  }
  const p2 = x.second.address().port;
  assert.equal((await x.get("/api/state", {}, p2)).code, 200, "logged in on one port is logged in on the other");
  assert.equal((await x.get("/api/state", { Host: "evil.example" }, p2)).code, 421, "the same checks on the other port");
  assert.equal((await x.get("/api/state", { "X-Big": "x".repeat(9000) }, p2)).code, 431, "header size limit on the other port");
});
