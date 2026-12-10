import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../server/store.mjs";
import { Player } from "../server/player.mjs";
import { Director } from "../server/director.mjs";
import { pretendLights } from "../server/drivers/pretend.mjs";

// Five pretend lights, added in Settings > Devices order: l1 to l5. l3 to l5 stand for a group of small lights.
const LIGHTS = ["l1", "l2", "l3", "l4", "l5"], GARAGE = ["l3", "l4", "l5"];
const starters = JSON.parse(readFileSync(new URL("../server/starters.json", import.meta.url), "utf8"));
const settle = () => new Promise((r) => setTimeout(r, 5));
const when = (d, h, m = 0) => +new Date(2026, 11, d, h, m);
function rig(schedules = true) {
  const dir = mkdtempSync(join(tmpdir(), "lights-")), file = join(dir, "hand.json"), c = { now: when(1, 16) }, clock = { now: () => c.now };
  const s = new Store(dir, { starters, ...clock }), id = (n) => s.themes().find((t) => t.name === n).id, d = pretendLights(LIGHTS);
  for (const l of LIGHTS) s.saveDevice({ name: "Light " + l, driver: "pretend", bulbs: 20, route: [] }); // every starter gets every light
  const main = schedules && s.saveSchedule({ name: "Main", kind: "theme", plays: id("Candy Cane"), d1: "2026-12-01", d2: "2026-12-31", t1: "17:00", t2: "23:00", lights: LIGHTS }).id;
  const late = schedules && s.saveSchedule({ name: "Late", kind: "theme", plays: id("Warm White"), d1: "2026-12-01", d2: "2026-12-31", t1: "23:00", t2: "01:00", lights: GARAGE }).id;
  const x = { d, c, s, id, main, late, file };
  x.boot = () => { x.p = new Player(d, { ...clock, devices: s.devices() }); x.q = new Director(s, x.p, { ...clock, file }); };
  x.go = async (t) => { c.now = t; x.q.tick(); await settle(); x.c.now += 1000; x.q.tick(); await settle(); };
  x.on = () => LIGHTS.filter((l) => d[l].light.on); x.theme = (l) => { const t = x.q.status().lights[l].theme; return t && s.theme(t).name; };
  x.calls = () => LIGHTS.reduce((n, l) => n + d[l].light.calls.length, 0);
  x.boot(); return x;
}
test("All On leaves out a light that no theme uses, and its switch cannot play a theme it is not in", async () => {
  const x = rig(false); for (const t of x.s.themes()) x.s.saveTheme({ ...t, lights: LIGHTS.filter((l) => l !== "l2") }, t.id);
  x.q.allOn(); await x.go(when(1, 12)); assert.equal(x.on().length, 4); assert.ok(!x.on().includes("l2"));
  x.q.playTheme(x.id("Candy Cane")); await x.go(when(1, 13)); assert.ok(!x.on().includes("l2")); x.q.setLight("l2", { on: true }); await x.go(when(1, 13, 1)); assert.ok(!x.on().includes("l2"));
});
test("a whole evening follows the schedules, past midnight, and then stays quiet", async () => {
  const x = rig(); await x.go(when(1, 16)); assert.equal(x.calls(), 0);
  await x.go(when(1, 17)); assert.equal(x.on().length, 5); assert.equal(x.theme("l1"), "Candy Cane");
  await x.go(when(1, 23)); assert.deepEqual(x.on(), GARAGE); assert.equal(x.theme("l3"), "Warm White"); assert.equal(x.theme("l1"), null);
  await x.go(when(2, 0, 59)); assert.deepEqual(x.on(), GARAGE); await x.go(when(2, 1)); assert.deepEqual(x.on(), []);
  const n = x.calls(); await x.go(when(2, 9)); assert.equal(x.calls(), n); await x.go(when(2, 17)); assert.equal(x.on().length, 5);
});
test("a hand change lasts until that light's schedule ends, and Resume ends it sooner", async () => {
  const x = rig(); await x.go(when(1, 18)); x.q.setLight("l1", { brightness: 30 }); x.q.setLight("l3", { on: false }); await x.go(when(1, 22, 58));
  assert.equal(x.d.l1.light.brightness, 30); assert.ok(!x.on().includes("l3")); assert.ok(x.q.status().changed); assert.equal(x.s.theme(x.id("Candy Cane")).brightness, 100);
  await x.go(when(1, 23)); assert.deepEqual(x.on(), GARAGE); assert.ok(!x.q.status().changed); await x.go(when(2, 18)); assert.equal(x.d.l1.light.brightness, 100);
  x.q.playTheme(x.id("Halloween")); await x.go(when(2, 19)); assert.equal(x.theme("l2"), "Halloween"); x.q.resume(); await x.go(when(2, 19, 5)); assert.equal(x.theme("l2"), "Candy Cane"); assert.ok(!x.q.status().changed);
  x.q.power(false); await x.go(when(2, 20)); assert.deepEqual(x.on(), []); x.q.power(true); await x.go(when(2, 20, 5)); assert.equal(x.on().length, 5); assert.equal(x.theme("l1"), "Candy Cane");
});
test("with nothing scheduled, a hand change lasts until the next schedule starts", async () => {
  const x = rig(); await x.go(when(2, 12)); x.q.playTheme(x.id("Snowfall")); await x.go(when(2, 16, 58)); assert.equal(x.theme("l1"), "Snowfall"); assert.equal(x.q.status().next, 2);
  await x.go(when(2, 17)); assert.equal(x.theme("l1"), "Candy Cane"); await x.go(when(2, 23, 30)); x.q.setLight("l1", { on: true }); await x.go(when(3, 0, 30)); assert.equal(x.theme("l1"), "Warm White");
  await x.go(when(3, 1)); assert.deepEqual(x.on(), ["l1"]); await x.go(when(3, 17)); assert.equal(x.theme("l1"), "Candy Cane");
  x.q.allOn(); x.q.setLight("l2", { on: false }); x.q.setLight("l2", { on: true }); await x.go(when(3, 18)); assert.equal(x.on().length, 5);
});
test("with no schedules at all the power button still works", async () => {
  const x = rig(false); await x.go(when(1, 18)); assert.equal(x.calls(), 0); x.q.power(true); await x.go(when(1, 18, 1)); assert.equal(x.theme("l1"), "Christmas Present"); // the first starter theme
  x.q.playTheme(x.id("Snowfall")); x.q.power(false); await x.go(when(1, 19)); assert.deepEqual(x.on(), []); x.q.power(true); await x.go(when(1, 20)); assert.equal(x.theme("l1"), "Snowfall"); assert.equal(x.q.status().next, null);
});
test("calendar and theme changes reach the lights", async () => {
  const x = rig(); await x.go(when(1, 18)); x.s.setNight("2026-12-01", x.main, x.id("Snowfall")); await x.go(when(1, 18, 1)); assert.equal(x.theme("l1"), "Snowfall");
  x.s.saveTheme({ ...x.s.theme(x.id("Snowfall")), brightness: 40 }, x.id("Snowfall")); await x.go(when(1, 18, 2)); assert.equal(x.d.l1.light.brightness, 40);
  x.s.skipNight("2026-12-01", x.main, true); await x.go(when(1, 18, 3)); assert.deepEqual(x.on(), []); x.s.skipNight("2026-12-01", x.main, false); await x.go(when(1, 18, 4)); assert.equal(x.on().length, 5);
  x.q.playTheme(x.id("Halloween")); assert.ok(x.q.inUse(x.id("Halloween"))); x.s.deleteTheme(x.id("Halloween")); await x.go(when(1, 18, 5)); assert.equal(x.theme("l1"), "Snowfall");
  x.s.switchSchedule(x.main, false); await x.go(when(1, 18, 6)); assert.deepEqual(x.on(), []);
});
test("after a restart: hand changes are kept, and lights left on past their end are turned off", async () => {
  const x = rig(); await x.go(when(1, 18)); x.q.setLight("l1", { brightness: 30 }); await x.go(when(1, 18, 1)); x.boot(); await x.go(when(1, 18, 5)); assert.equal(x.d.l1.light.brightness, 30);
  await x.go(when(1, 22)); x.boot(); await x.go(when(2, 3)); assert.deepEqual(x.on(), []); const n = x.calls(); x.boot(); await x.go(when(2, 4)); assert.equal(x.calls(), n);
  writeFileSync(x.file, "{broken"); x.boot(); await x.go(when(2, 18)); assert.equal(x.on().length, 5);
});
test("Off is always sent, even to a light something else turned on; schedules leave other lights alone", async () => {
  const x = rig(); await x.go(when(1, 12)); x.d.l2.light.on = true; await x.go(when(1, 12, 1)); assert.equal(x.d.l2.light.on, true);
  for (let i = 0; i < 2; i++) { x.d.l2.light.on = true; x.q.setLight("l2", { on: false }); await x.go(when(1, 13 + i)); assert.equal(x.d.l2.light.on, false); }
  x.d.l1.light.on = true; x.q.power(false); await x.go(when(1, 16)); assert.deepEqual(x.on(), []);
  const t = x.s.saveTheme({ ...x.s.theme(x.id("Snowfall")), name: "Garage Only", lights: GARAGE }); x.d.l1.light.on = true; x.q.playTheme(t.id); await x.go(when(1, 16, 5)); assert.deepEqual(x.on(), GARAGE);
});
test("bad requests are refused", () => { const x = rig(); assert.throws(() => x.q.setLight("nope", { on: true })); assert.throws(() => x.q.setLight("l1", { brightness: NaN })); assert.throws(() => x.q.playTheme("nope")); });
test("a playlist schedule moves the lights from theme to theme, and a hand change still lasts until the schedule ends", async () => {
  const x = rig(false), p = x.s.savePlaylist({ name: "Eve", items: [{ theme: x.id("Candy Cane"), min: 15 }, { theme: x.id("Snowfall"), min: 10 }] });
  x.s.saveSchedule({ name: "Eve Show", kind: "playlist", plays: p.id, d1: "2026-12-01", d2: "2026-12-01", t1: "17:00", t2: "18:00", lights: LIGHTS });
  await x.go(when(1, 17)); assert.equal(x.on().length, 5); assert.equal(x.theme("l1"), "Candy Cane");
  await x.go(when(1, 17, 15)); assert.equal(x.theme("l1"), "Snowfall"); await x.go(when(1, 17, 25)); assert.equal(x.theme("l1"), "Candy Cane");
  assert.equal(x.q.status().lights.l1.until, 35);
  x.q.setLight("l1", { on: false }); await x.go(when(1, 17, 40)); assert.ok(!x.on().includes("l1")); assert.equal(x.theme("l3"), "Snowfall");
  await x.go(when(1, 18)); assert.deepEqual(x.on(), []);
});
