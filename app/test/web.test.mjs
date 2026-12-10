import test from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../server/store.mjs";
import { Auth } from "../server/auth.mjs";
import { Player } from "../server/player.mjs";
import { Director } from "../server/director.mjs";
import { Outages } from "../server/outages.mjs";
import { Lights } from "../server/lights.mjs";
import { makeServer, atHome, homeName } from "../server/web.mjs";

const json = (f) => JSON.parse(readFileSync(new URL("../server/" + f, import.meta.url), "utf8"));
async function rig(t, login = true) {
  const dir = mkdtempSync(join(tmpdir(), "lights-")), c = { now: +new Date(2026, 11, 1, 18) }, clock = { now: () => c.now };
  const store = new Store(dir, { starters: json("starters.json"), groups: json("starter-groups.json"), ...clock }), auth = new Auth(dir, clock);
  for (const n of ["Front", "Garage", "Porch"]) store.saveDevice({ name: n, driver: "pretend", bulbs: 30, route: [] }); // l1, l2, l3; every starter gets all three
  const lights = new Lights({ pretend: true }), player = new Player(await lights.sync(store.devices()), { ...clock, devices: store.devices() });
  const outages = new Outages(clock), director = new Director(store, player, { ...clock, outages }), logs = [];
  const devicesChanged = async () => { player.setLights(store.devices(), await lights.sync(store.devices())); director.tick(); };
  const server = makeServer({ store, director, auth, outages, lights, devicesChanged, house: () => '{"views":[]}', ...clock, log: (...a) => logs.push(a) });
  const d = new Proxy({}, { get: (_, id) => lights.pretendOnes[id] });
  await new Promise((r) => server.listen(0, "127.0.0.1", r)); t.after(() => { server.closeAllConnections(); server.close(); });
  const x = { dir, store, auth, code: auth.setupCode, director, d, c, logs, cookie: "", port: server.address().port };
  x.call = (method, path, body, headers = {}, raw) => new Promise((ok, no) => {
    const r = request({ port: x.port, host: "127.0.0.1", method, path, headers: { ...(body !== undefined && { "Content-Type": "application/json" }), ...(x.cookie && { Cookie: x.cookie }), ...headers } }, (res) => {
      let s = ""; res.on("data", (q) => (s += q));
      res.on("end", () => { let j = null; try { j = JSON.parse(s); } catch { /* not JSON */ } ok({ code: res.statusCode, headers: res.headers, text: s, json: j, set: res.headers["set-cookie"]?.[0] }); });
    });
    r.on("error", no); r.end(raw ?? (body === undefined ? undefined : JSON.stringify(body)));
  });
  x.get = (p, h) => x.call("GET", p, undefined, h); x.post = (p, b = {}, h, raw) => x.call("POST", p, b, h, raw);
  x.id = (n) => store.themes().find((q) => q.name === n).id;
  if (login) x.cookie = (await x.post("/api/create", { password: "longenough", code: x.code })).set.split(";")[0];
  return x;
}
test("web: only home addresses and home names", () => {
  for (const ip of ["127.0.0.1", "192.168.50.5", "192.168.1.9", "172.16.0.1", "172.31.2.2", "::ffff:192.168.50.5", "::1"]) assert.ok(atHome(ip), ip);
  for (const ip of ["8.8.8.8", "172.32.0.1", "100.64.0.1", "2600::1", "fe80::1", "", undefined, "10.evil"]) assert.ok(!atHome(ip), String(ip));
  for (const h of ["localhost:8090", "192.168.50.24:8090", "pi", "pi.local:80"]) assert.ok(homeName(h), h);
  for (const h of ["evil.com", "192.168.50.24.evil.com", "8.8.8.8", "", undefined, "a.b.local"]) assert.ok(!homeName(h), String(h));
});
test("web: nothing without a login", async (t) => {
  const x = await rig(t, false);
  assert.deepEqual((await x.get("/api/session")).json, { hasPassword: false, loggedIn: false, color: "#8ec5ff", pretend: true });
  for (const p of ["/api/state", "/api/backup", "/api/nope"]) assert.equal((await x.get(p)).code, 401, p);
  for (const p of ["/api/play", "/api/power", "/api/light", "/api/try", "/api/theme", "/api/theme/delete", "/api/schedule", "/api/settings", "/api/password", "/api/logout", "/api/logout-all", "/api/resume"]) assert.equal((await x.post(p, { id: x.id("Candy Cane"), on: true })).code, 401, p);
  x.cookie = "lights=" + "a".repeat(43); assert.equal((await x.get("/api/state")).code, 401); x.cookie = "";
  assert.equal(["l1", "l2", "l3"].reduce((n, l) => n + x.d[l].light.calls.length, 0), 0);
  for (const p of ["/server/auth.mjs", "/..%2fserver%2fauth.mjs", "/../server/auth.mjs", "/login.json", "/data/login.json", "/constructor", "/__proto__", "//evil.com/app.js"]) assert.equal((await x.get(p)).code, 404, p);
});
test("web: create once, log in, log out, change and log out all", async (t) => {
  const x = await rig(t, false);
  assert.equal((await x.post("/api/login", { password: "longenough" })).json.code, "NONE");
  assert.equal((await x.post("/api/create", { password: "short", code: x.code })).code, 400);
  const made = await x.post("/api/create", { password: "longenough", code: x.code });
  assert.equal(made.code, 200); assert.match(made.set, /^lights=[\w-]{43}; HttpOnly; SameSite=Strict; Path=\/; Max-Age=\d+$/); assert.ok(!made.text.includes(made.set.slice(7, 50)));
  assert.equal((await x.post("/api/create", { password: "somethingelse", code: x.code })).code, 409);
  x.cookie = made.set.split(";")[0]; assert.equal((await x.get("/api/session")).json.loggedIn, true); assert.equal((await x.get("/api/state")).code, 200);
  const one = x.cookie; x.cookie = "";
  const two = (await x.post("/api/login", { password: "longenough" })).set.split(";")[0];
  x.cookie = one;
  assert.equal((await x.post("/api/password", { current: "nope nope", next: "another one" })).code, 400);
  assert.equal((await x.post("/api/password", { current: "longenough", next: "another one" })).code, 200);
  x.cookie = two; assert.equal((await x.get("/api/state")).code, 401);
  x.cookie = one; assert.equal((await x.get("/api/state")).code, 200);
  const out = await x.post("/api/logout"); assert.match(out.set, /Max-Age=0/); assert.equal((await x.get("/api/state")).code, 401);
  x.cookie = (await x.post("/api/login", { password: "another one" })).set.split(";")[0];
  await x.post("/api/logout-all"); assert.equal((await x.get("/api/state")).code, 401);
});
test("web: the first password needs the setup code from the Pi, at any time after starting", async (t) => {
  const x = await rig(t, false);
  assert.match(x.code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.equal((await x.post("/api/create", { password: "longenough" })).json.code, "CODE");
  assert.equal((await x.post("/api/create", { password: "longenough", code: "AAAA-AAAA" })).json.code, "CODE");
  x.c.now += 30 * 86400000; // no time limit any more: the code is what protects it
  const ok = await x.post("/api/create", { password: "longenough", code: x.code.toLowerCase().replace("-", " ") }); // typed loosely still works
  assert.equal(ok.code, 200);
  assert.equal((await x.post("/api/create", { password: "longenough", code: x.code })).code, 409);
});
test("web: too many wrong passwords have to wait", async (t) => {
  const x = await rig(t); x.cookie = "";
  for (let i = 0; i < 5; i++) await x.post("/api/login", { password: "wrong wrong" });
  const r = await x.post("/api/login", { password: "longenough" }); assert.equal(r.code, 429); assert.equal(r.json.code, "WAIT");
  x.c.now += 61000; assert.equal((await x.post("/api/login", { password: "longenough" })).code, 200);
});
test("web: other websites and odd requests are refused", async (t) => {
  const x = await rig(t), p = { on: true };
  assert.equal((await x.post("/api/power", p, { Origin: "http://evil.com" })).code, 403);
  assert.equal((await x.post("/api/power", p, { Origin: "null" })).code, 403);
  assert.equal((await x.post("/api/power", p, { "Sec-Fetch-Site": "cross-site" })).code, 403);
  assert.equal((await x.post("/api/power", p, { Host: "evil.com" })).code, 421);
  assert.equal((await x.post("/api/power", p, { "Content-Type": "text/plain" })).code, 415);
  assert.equal((await x.post("/api/power", p, {}, "{nope")).code, 400);
  assert.equal((await x.post("/api/power", p, {}, "[]")).code, 400);
  assert.equal((await x.post("/api/power", p, {}, '"' + "a".repeat(70000) + '"')).code, 413);
  assert.equal((await x.call("DELETE", "/api/power")).code, 405);
  assert.equal((await x.post("/api/toString")).code, 404); assert.equal((await x.get("/api/power")).code, 404);
  assert.ok(!x.director.status().lights.l1.on);
  assert.equal((await x.post("/api/power", p, { Origin: "http://127.0.0.1:" + x.port, "Sec-Fetch-Site": "same-origin" })).code, 200);
  assert.ok(x.director.status().lights.l1.on);
  const h = (await x.get("/shared/engine.js")).headers; assert.match(h["content-security-policy"], /default-src 'none'/); assert.equal(h["x-content-type-options"], "nosniff");
  assert.equal((await x.get("/api/state")).headers["cache-control"], "no-store");
});
test("web: state sends the data only when it changed, and never the password file", async (t) => {
  const x = await rig(t), a = (await x.get("/api/state")).json;
  assert.equal(a.data.themes.length, 56); assert.ok(a.data.categories.includes("Everyday"));
  const r = (await x.get("/api/state")).json.rev; assert.equal((await x.get("/api/state?rev=" + r)).json.data, undefined);
  const b = (await x.post("/api/settings", { buttonColor: "#FF8A3D" })).json; assert.notEqual(b.rev, r); assert.equal(b.data.settings.buttonColor, "#ff8a3d");
  const k = await x.get("/api/backup"); assert.match(k.headers["content-disposition"], /lights-backup-2026-12-01\.json/); assert.ok(!/hash|salt/.test(k.text)); assert.ok(!k.text.includes(x.cookie.split("=")[1])); // no login data
});
test("web: play, lights, themes, groups, schedules and nights", async (t) => {
  const x = await rig(t), cc = x.id("Candy Cane");
  const ok = async (p, b) => { const r = await x.post(p, b); assert.equal(r.code, 200, p + " " + r.text); return r.json; };
  const no = async (p, b, m) => { const r = await x.post(p, b); assert.ok(r.code < 500 && r.code >= 400, p + r.text); assert.match(r.json.error, m); return r.json; };
  let s = await ok("/api/play", { id: cc }); assert.equal(s.status.lights.l1.theme, cc);
  s = await ok("/api/light", { id: "l1", brightness: 33 }); assert.equal(s.status.lights.l1.brightness, 33); await ok("/api/light", { id: "l2", on: false });
  await no("/api/light", { id: "l1", brightness: "a" }, /not valid/); await no("/api/play", { id: "x" }, /no longer exists/); await no("/api/play", { id: { a: 1 } }, /no longer/); await no("/api/theme/delete", { id: cc }, /playing right now/);
  await ok("/api/power", { on: false }); await ok("/api/all-on"); await ok("/api/resume"); assert.ok(!x.director.status().changed);
  const th = { ...x.store.theme(cc), name: "Mine" }, made = (await ok("/api/theme", { theme: th })).result;
  await no("/api/theme", { theme: th }, /already used/); await ok("/api/theme/favorite", { id: made.id, favorite: true }); assert.ok(x.store.theme(made.id).favorite);
  await ok("/api/theme/delete", { id: made.id }); await ok("/api/theme/restore", { id: made.id });
  await ok("/api/category/rename", { from: "Everyday", to: "All Year" });
  const n = x.store.categories().length; await ok("/api/category/move", { from: "All Year", to: "Christmas" }); assert.equal(x.store.categories().length, n - 1);
  await no("/api/category/move", { from: "Christmas", to: "Nope" }, /no longer/); await ok("/api/category/sort", { list: x.store.categories().reverse() });
  const g = (await ok("/api/group", { name: "G", themes: [cc, made.id] })).result, sc = { name: "S", kind: "group", plays: g.id, d1: "2026-12-01", d2: "2026-12-31", t1: "17:00", t2: "23:00", lights: ["l1", "l2", "l3"] };
  const one = (await ok("/api/schedule", { schedule: sc })).result;
  assert.equal((await no("/api/schedule", { schedule: { ...sc, name: "T" } }, /made first wins/)).code, "OVERLAP");
  const two = (await ok("/api/schedule", { schedule: { ...sc, name: "T" }, allowOverlap: true })).result;
  await ok("/api/schedule/sort", { ids: [two.id, one.id] }); await ok("/api/schedule/switch", { id: two.id, on: false });
  await ok("/api/night", { date: "2026-12-24", id: one.id, theme: cc }); await ok("/api/night/skip", { date: "2026-12-25", id: one.id, skip: true });
  await no("/api/night", { date: "__proto__", id: one.id, theme: cc }, /night/); await no("/api/group/delete", { id: g.id }, /Used by/);
  s = (await x.get("/api/state")).json; assert.ok(s.data.nights["2026-12-25"][one.id].skip); assert.ok(s.status.lights.l1.on);
  await ok("/api/schedule/delete", { id: two.id }); await ok("/api/schedule/delete", { id: one.id }); await ok("/api/group/delete", { id: g.id });
  assert.deepEqual(x.logs, []);
});
test("web: Try It plays an unsaved theme, and ending it puts back what was there", async (t) => {
  const x = await rig(t), cc = x.id("Candy Cane");
  await x.post("/api/play", { id: cc }); await x.post("/api/light", { id: "l1", brightness: 33 });
  const draft = { ...x.store.theme(cc), name: "", category: "", colors: ["#0000ff"], lights: ["l1"] };
  let s = (await x.post("/api/try", { theme: draft })).json.status;
  assert.equal(s.lights.l1.theme, "trial"); assert.equal(s.trial.name, "New Theme"); assert.ok(!s.lights.l2.on);
  await x.post("/api/try", { theme: { ...draft, colors: ["#00ff00"] } });
  s = (await x.post("/api/try/end")).json.status;
  assert.equal(s.lights.l1.theme, cc); assert.equal(s.lights.l1.brightness, 33); assert.ok(s.lights.l2.on); assert.equal(s.trial, null);
  await x.post("/api/try", { theme: draft });
  const r = (await x.post("/api/theme", { theme: { ...draft, name: "Blue", category: "Christmas" } })).json;
  assert.equal(r.status.lights.l1.theme, r.result.id);
  assert.equal((await x.post("/api/try", { theme: { colors: [] } })).code, 400); assert.equal((await x.post("/api/try", {})).code, 400);
});
test("web: a light that stops responding is an alert, can be dismissed, and stays in the history", async (t) => {
  const x = await rig(t), settle = () => new Promise((r) => setTimeout(r, 10)), pass = async (s) => { for (let i = 0; i < s; i++) { x.c.now += 1000; x.director.tick(); await settle(); } };
  await x.post("/api/play", { id: x.id("Candy Cane") }); await pass(3); x.d.l1.light.fail = true; await pass(20); assert.deepEqual((await x.get("/api/state")).json.status.alerts, []);
  await pass(20); const a = (await x.get("/api/state")).json.status.alerts; assert.equal(a.length, 1); assert.equal(a[0].light, "l1"); assert.equal(a[0].active, true);
  assert.deepEqual((await x.post("/api/alerts/dismiss")).json.status.alerts, []); assert.equal((await x.get("/api/outages")).json.list[0].until, null);
  x.d.l1.light.fail = false; await pass(10); const h = (await x.get("/api/outages")).json; assert.ok(h.list[0].until > h.list[0].since); assert.deepEqual(h.pretend, ["l1", "l2", "l3"]); assert.deepEqual(h.failing, []);
  await x.post("/api/pretend", { id: "l2", fail: true }); assert.deepEqual((await x.get("/api/outages")).json.failing, ["l2"]); await x.post("/api/pretend", { id: "l2", fail: false });
  assert.equal((await x.post("/api/pretend", { id: "nope" })).code, 400);
  await x.post("/api/alerts/dismiss"); await x.post("/api/outages/clear"); assert.deepEqual((await x.get("/api/outages")).json.list, []);
  const k = x.cookie; x.cookie = ""; assert.equal((await x.get("/api/outages")).code, 401); x.cookie = k;
});
test("web: an inside failure does not leak and does not stop the server", async (t) => {
  const x = await rig(t); x.store.saveSettings = () => { null.x; };
  const r = await x.post("/api/settings", { buttonColor: "#ffffff" });
  assert.equal(r.code, 500); assert.equal(r.json.error, "Something went wrong. Try again."); assert.equal(x.logs.length, 1);
  assert.equal((await x.get("/api/state")).code, 200);
});
test("web: add, edit and remove a light; a new light joins the themes and plays; the house drawing is served", async (t) => {
  const x = await rig(t);
  assert.equal((await x.post("/api/device", { device: { name: "", driver: "pretend", bulbs: 10 } })).code, 400);
  assert.match((await x.post("/api/device", { device: { name: "Strand", driver: "govee", bulbs: 50, device: "nope" } })).json.error, /Device ID/);
  assert.match((await x.post("/api/device", { device: { name: "Strand", driver: "govee", bulbs: 200, device: "AA:BB:CC:DD:EE:FF:00:11" } })).json.error, /1 to 120/);
  const r = await x.post("/api/device", { device: { name: "Side", driver: "pretend", bulbs: 12, route: [["front", 0, 0, 100, 0]] } }); assert.equal(r.code, 200);
  const s = (await x.get("/api/state")).json; assert.equal(s.data.devices.at(-1).id, "l4"); assert.ok(s.data.themes.every((th) => th.lights.includes("l4")), "a light added later joins themes that had every light");
  await x.post("/api/play", { id: x.id("Candy Cane") }); assert.equal(x.d.l4.light.on, true); assert.equal(x.d.l4.light.colors.length, 12);
  await x.post("/api/device", { id: "l4", device: { name: "Side Yard", driver: "pretend", bulbs: 20, route: [] } }); assert.equal((await x.get("/api/state")).json.data.devices.at(-1).name, "Side Yard");
  assert.equal((await x.post("/api/device/delete", { id: "l4" })).code, 200); const after = (await x.get("/api/state")).json;
  assert.deepEqual(after.data.devices.map((dv) => dv.id), ["l1", "l2", "l3"]); assert.ok(after.data.themes.every((th) => !th.lights.includes("l4"))); assert.equal(after.status.lights.l4, undefined);
  assert.equal((await x.get("/house.json")).json.views.length, 0);
  x.cookie = ""; assert.equal((await x.post("/api/device", { device: { name: "No", driver: "pretend", bulbs: 5 } })).code, 401);
});
