// DEV-001: changing a light's connection or type replaces its driver. A running test stops first (either light of a two-strand test),
// anything already on its way finishes, nothing more goes to the old driver, and playback goes on with the new one.
import test from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Player } from "../server/player.mjs";
import { TestKit } from "../server/testkit.mjs";
import { Store } from "../server/store.mjs";
import { Auth } from "../server/auth.mjs";
import { Director } from "../server/director.mjs";
import { Outages } from "../server/outages.mjs";
import { Lights } from "../server/lights.mjs";
import { makeServer } from "../server/web.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ROUTE = [["front", 0, 300, 900, 300]];
/** A driver that writes down every call; setColors can be held open (a send on its way). */
function fake(name, log) {
  let hold = null;
  return {
    name, calls: 0,
    holdNext() { let open; hold = new Promise((r) => { open = r; }); return () => open(); },
    async setPower(on) { this.calls++; log.push([name, "power", on]); },
    async setBrightness(v) { this.calls++; log.push([name, "level", v]); },
    async setColors(c) { this.calls++; log.push([name, "colors+"]); const h = hold; hold = null; if (h) await h; log.push([name, "colors-"]); },
    close() { log.push([name, "closed"]); },
  };
}
const THEME = { id: "t1", name: "Red", colors: ["#ff0000", "#00ff00"], arrangement: "repeating", motion: "chase", speed: 50, direction: "ltr", brightness: 80, width: 2, lights: ["l1", "l2"] };

test("DEV-001: the player lets go of a light while its driver is replaced: the send on its way finishes first, then only the new driver", async () => {
  const log = [], a = fake("A", log), b = fake("B", log), other = fake("O", log);
  const devices = [{ id: "l1", bulbs: 10, route: ROUTE }, { id: "l2", bulbs: 10, route: ROUTE }];
  let t = 0; const p = new Player({ l1: a, l2: other }, { devices, now: () => t });
  p.play(THEME); await sleep(5); // a theme playing on both
  const open = a.holdNext(); t += 200; p.tick(); await sleep(5);
  assert.deepEqual(log.filter(([n]) => n === "A").at(-1), ["A", "colors+"], "a send to A is on its way");
  let made = false;
  const swap = p.replace(["l1"], async () => { made = true; a.close(); return { devices, drivers: { l1: b, l2: other } }; });
  t += 200; p.tick(); await sleep(30);
  assert.ok(!made, "the old driver is not closed while a send to it is on its way");
  const onA = log.filter(([n]) => n === "A").length; t += 200; p.tick(); await sleep(5);
  assert.equal(log.filter(([n]) => n === "A").length, onA, "and nothing new is started on it");
  open(); await swap;
  const i = log.findIndex((x) => x[0] === "A" && x[1] === "colors-"), j = log.findIndex((x) => x[0] === "A" && x[1] === "closed");
  assert.ok(i >= 0 && j > i, "closed only after its last send finished");
  const before = a.calls;
  for (let k = 0; k < 5; k++) { t += 200; p.tick(); await sleep(2); }
  assert.equal(a.calls, before, "nothing more to the old driver");
  assert.ok(log.some(([n, w, v]) => n === "B" && w === "power" && v === true) && log.some(([n, w]) => n === "B" && w === "colors-"), "playback goes on with the new driver (power, level, colors again)");
  assert.ok(log.filter(([n]) => n === "O").length > 2, "the other light kept playing");
});

test("DEV-001: a running test stops before a driver change: its frame on the way finishes, then nothing more goes to the old driver", async () => {
  const log = [], a = fake("A", log), b2 = fake("B2", log), paused = [];
  const devs = { l1: { id: "l1", bulbs: 10 }, l2: { id: "l2", bulbs: 10 } }, drivers = { l1: a, l2: b2 };
  const kit = new TestKit({ player: { pause: async (ids) => { paused.push(...ids); }, unpause: () => { paused.length = 0; } }, driver: (id) => drivers[id], device: (id) => devs[id] });
  await kit.show("l1", "motion"); await sleep(130);
  const open = a.holdNext(); await sleep(130); // the next frame is on its way, held open
  let done = false; const r = kit.release(["l1"]).then(() => { done = true; });
  await sleep(20); assert.ok(!done, "waits for the frame on its way"); open(); await r;
  assert.equal(kit.status(), null); assert.deepEqual(paused, [], "the player has the light back");
  const n = a.calls; await sleep(400); assert.equal(n, a.calls, "no more frames to the old driver");
  // Another light's change leaves a test alone.
  await kit.show("l1", "on"); await kit.release(["l3"]); assert.equal(kit.status()?.light, "l1"); await kit.stop();
  // Two strands together: a change to either light stops it.
  for (const changed of ["l1", "l2"]) {
    await kit.show("l1", "pair-first", { with: "l2" }); assert.equal(kit.status()?.with, "l2");
    await kit.release([changed]); assert.equal(kit.status(), null, changed);
  }
});

/** A driver whose next call to one method is held open until released: a test's setup step on its way. */
function slow(name, log) {
  const held = {};
  const d = { name, calls: 0, holdNext(m) { let open; held[m] = new Promise((r) => { open = r; }); return () => open(); } };
  for (const m of ["setPower", "setBrightness", "setColors"]) d[m] = async (v) => { d.calls++; log.push([name, m + "+"]); const h = held[m]; delete held[m]; if (h) await h; log.push([name, m + "-"]); };
  return d;
}
const kitFor = (drivers, devs, paused) => new TestKit({ player: { pause: async (ids) => { paused.push(...ids); }, unpause: () => { paused.length = 0; } }, driver: (id) => drivers[id], device: (id) => devs[id] });

test("DEV-001: a driver change while a test is still setting up (power, then brightness) waits for that step, then the test sends nothing more", async () => {
  for (const [pattern, step] of [["color", "setPower"], ["color", "setBrightness"], ["motion", "setPower"], ["motion", "setBrightness"], ["points", "setBrightness"]]) {
    const log = [], a = slow("A", log), paused = [], devs = { l1: { id: "l1", bulbs: 10 } };
    const kit = kitFor({ l1: a }, devs, paused);
    const open = a.holdNext(step);
    let shown = "pending"; const sh = kit.show("l1", pattern).then((v) => { shown = v; }, (e) => { shown = e; });
    await sleep(10); assert.deepEqual(log.at(-1), ["A", step + "+"], pattern + ": " + step + " is on its way");
    let done = false; const r = kit.release(["l1"]).then(() => { done = true; });
    await sleep(20); assert.ok(!done, pattern + ": release waits for " + step); assert.equal(kit.status(), null, "the test is already over");
    open(); await r; await sh;
    assert.equal(shown, null, pattern + ": the interrupted test returns quietly (it used to fail against a cleared run)");
    assert.deepEqual(log.at(-1), ["A", step + "-"], pattern + ": nothing after the step that was on its way");
    assert.deepEqual(paused, [], pattern + ": the player has the light back");
    const n = a.calls; await sleep(300); assert.equal(a.calls, n, pattern + ": no frames or steps later either");
  }
});

test("DEV-001: during a two-strand test, a change to the second light waits for its step, then neither light gets anything more", async () => {
  const log = [], a = slow("A", log), b = slow("B", log), paused = [], devs = { l1: { id: "l1", bulbs: 10 }, l2: { id: "l2", bulbs: 10 } };
  const kit = kitFor({ l1: a, l2: b }, devs, paused);
  const open = b.holdNext("setPower");
  const sh = kit.show("l1", "pair-first", { with: "l2" }); await sleep(10);
  assert.deepEqual(log.at(-1), ["B", "setPower+"]);
  const r = kit.release(["l2"]); await sleep(10); open(); await r;
  assert.equal(await sh, null); assert.deepEqual(log.at(-1), ["B", "setPower-"], "no brightness or colors to either light after the change");
  assert.deepEqual(paused, []);
});

test("DEV-001: a new test on the same light waits for the one it replaces; the old one sends nothing more", async () => {
  const log = [], a = slow("A", log), paused = [], devs = { l1: { id: "l1", bulbs: 10 } };
  const kit = kitFor({ l1: a }, devs, paused);
  const open = a.holdNext("setBrightness");
  const first = kit.show("l1", "color", { color: "#ff0000" }); await sleep(10);
  const second = kit.show("l1", "off"); await sleep(10);
  assert.deepEqual(log, [["A", "setPower+"], ["A", "setPower-"], ["A", "setBrightness+"]], "the new test has not touched the driver yet");
  open(); await first; const st = await second;
  assert.deepEqual(log, [["A", "setPower+"], ["A", "setPower-"], ["A", "setBrightness+"], ["A", "setBrightness-"], ["A", "setPower+"], ["A", "setPower-"]],
    "the old step finished, the old color test never painted, then the new test turned it off");
  assert.equal(st.pattern, "off"); assert.deepEqual(paused, ["l1"], "paused once, still paused for the new test");
  await kit.stop(); assert.deepEqual(paused, []);
});

test("DEV-001: a save that comes in while an earlier Stop is still letting go waits for it; the old driver is closed only after its step settles", async () => {
  for (const [pattern, held, changed] of [["color", "l1", "l1"], ["pair-first", "l2", "l2"], ["pair-first", "l2", "l1"]]) {
    const log = [], drv = { l1: slow("A", log), l2: slow("B", log) }, devices = [{ id: "l1", bulbs: 10, route: ROUTE }, { id: "l2", bulbs: 10, route: ROUTE }];
    const player = new Player({ ...drv }, { devices, now: () => 0 });
    const kit = new TestKit({ player, driver: (id) => drv[id], device: (id) => devices.find((d) => d.id === id) });
    const open = drv[held].holdNext("setPower");
    const sh = kit.show("l1", pattern, { with: "l2" }); await sleep(10);
    assert.deepEqual(log.at(-1), [drv[held].name, "setPower+"], pattern + ": a step is on its way");
    const stopping = kit.stop(); // the page's Stop, still letting go
    // Settings > Devices > Save for that light, as /api/device does it: release, then the player replaces the driver (closing the old one).
    let closed = false;
    const save = (async () => { await kit.release([changed]); await player.replace([changed], async () => { log.push([drv[changed].name, "closed"]); closed = true; return { devices, drivers: { ...drv, [changed]: slow("New", log) } }; }); })();
    await sleep(30); assert.ok(!closed, pattern + " / " + changed + ": the old driver is not closed while the earlier Stop is still letting go");
    open(); await Promise.all([stopping, save, sh]);
    const settled = log.findIndex((x) => x[0] === drv[held].name && x[1] === "setPower-"), shut = log.findIndex((x) => x[1] === "closed");
    assert.ok(settled >= 0 && shut > settled, pattern + " / " + changed + ": closed only after the pending step settled");
    assert.ok(!log.slice(settled + 1).some(([n, m]) => (n === "A" || n === "B") && m !== "closed" && m.endsWith("+")), "nothing more to the old drivers from the test");
    assert.equal(kit.status(), null);
  }
  // A change to a light that is not being let go does not wait for someone else's Stop.
  const log = [], a = slow("A", log), devs = { l1: { id: "l1", bulbs: 10 } }, kit = kitFor({ l1: a }, devs, []);
  const open = a.holdNext("setPower"); const sh = kit.show("l1", "color"); await sleep(10);
  const stopping = kit.stop(); let other = false; await kit.release(["l9"]).then(() => { other = true; });
  assert.ok(other, "an unrelated light is not held up"); open(); await Promise.all([stopping, sh]);
});

// Through the real save path: Settings > Devices > Edit, while a Moving Lights test runs and a theme plays.
/** Counts the calls a pretend driver gets (pretend lights in the app do not keep a list). */
const counted = (d) => { let n = 0; for (const k of ["setPower", "setBrightness", "setColors"]) { const f = d[k]; d[k] = async (v) => { n++; return f(v); }; } return () => n; };
const json = (f) => JSON.parse(readFileSync(new URL("../server/" + f, import.meta.url), "utf8"));
test("DEV-001: saving a light's new connection during a test and playback: the test stops, the old driver gets nothing more, the new one plays", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "lights-")), clock = { now: () => Date.now() };
  const store = new Store(dir, { starters: json("starters.json"), groups: json("starter-groups.json"), ...clock }), auth = new Auth(dir, clock);
  for (const n of ["Front", "Back"]) store.saveDevice({ name: n, driver: "pretend", bulbs: 30, route: ROUTE });
  const lights = new Lights({ pretend: true }), player = new Player(await lights.sync(store.devices()), { ...clock, devices: store.devices() });
  const director = new Director(store, player, { ...clock, outages: new Outages(clock) });
  const kit = new TestKit({ player, driver: (id) => lights.driver(id), device: (id) => store.devices().find((d) => d.id === id) });
  // The same as main.mjs.
  const devicesChanged = async (ids = []) => { await player.replace(ids, async () => { const devices = store.devices(); return { devices, drivers: await lights.sync(devices) }; }); director.tick(); };
  const server = makeServer({ store, director, auth, lights, kit, devicesChanged, house: () => '{"views":[]}', ...clock, log: () => {} });
  await new Promise((r) => server.listen(0, "127.0.0.1", r)); t.after(() => { player.close(); kit.stop(); server.closeAllConnections(); server.close(); });
  let cookie = "";
  const post = (path, body) => new Promise((ok, no) => {
    const r = request({ port: server.address().port, host: "127.0.0.1", method: "POST", path, headers: { "Content-Type": "application/json", ...(cookie && { Cookie: cookie }) } }, (res) => {
      let s = ""; res.on("data", (q) => (s += q)); res.on("end", () => ok({ code: res.statusCode, json: JSON.parse(s), set: res.headers["set-cookie"]?.[0] }));
    });
    r.on("error", no); r.end(JSON.stringify(body));
  });
  cookie = (await post("/api/create", { password: "longenough", code: auth.setupCode })).set.split(";")[0];
  player.run(); await post("/api/all-on", {}); await sleep(300);
  assert.equal((await post("/api/test/show", { id: "l1", pattern: "motion" })).code, 200);
  const old = lights.pretendOnes.l1, back = lights.pretendOnes.l2, oldCalls = counted(old);
  await sleep(300);
  assert.ok(oldCalls() > 1, "the test is painting the old driver");
  const saved = store.devices().find((d) => d.id === "l1");
  // Where it hangs changes (Flip Direction in the test kit): same driver, so the test goes on.
  assert.equal((await post("/api/device", { id: "l1", device: { ...saved, route: [["front", 900, 300, 0, 300]] } })).code, 200);
  assert.equal(kit.status()?.light, "l1", "a route change does not stop the test"); assert.equal(lights.pretendOnes.l1, old, "nor replace the driver");
  const r = await post("/api/device", { id: "l1", device: { ...saved, bulbs: 40 } }); // a change that makes a new driver
  assert.equal(r.code, 200); assert.equal(kit.status(), null, "the test stopped");
  const n = oldCalls(), now = lights.pretendOnes.l1, nowCalls = counted(now); await sleep(600);
  assert.equal(oldCalls(), n, "nothing more to the old driver");
  assert.notEqual(now, old, "a new driver");
  assert.ok(nowCalls() > 2 && now.light.on && now.light.colors?.length === 40, "playback goes on with the new driver (40 bulbs)");
  assert.ok(back.light.on && lights.pretendOnes.l2 === back, "the other light kept its driver and kept playing");
});
