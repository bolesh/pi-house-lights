import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as E from "../shared/engine.js";
import { Store } from "../server/store.mjs";
import { Player } from "../server/player.mjs";
import { pretendLights } from "../server/drivers/pretend.mjs";

// Three made-up lights: two strands on the house drawing and one not placed yet.
const DEVICES = [
  { id: "l1", name: "Front", driver: "pretend", bulbs: 40, route: [["front", 285, 195, 775, 195]] },
  { id: "l2", name: "Garage", driver: "pretend", bulbs: 30, route: [["front", 55, 305, 300, 305]] },
  { id: "l3", name: "Porch", driver: "pretend", bulbs: 20, route: [] },
];
const IDS = DEVICES.map((d) => d.id);
const starters = JSON.parse(readFileSync(new URL("../server/starters.json", import.meta.url), "utf8")).map((t) => ({ ...t, lights: IDS }));
const base = { name: "T", category: "C", colors: ["#ff0000", "#00ff00"], motion: "still", speed: 40, direction: "ltr", arrangement: "repeating", width: 1, lights: IDS, brightness: 70 };
const th = (o) => E.cleanTheme({ ...base, ...o }, IDS);
const lay = () => E.layout(DEVICES, 545);
const settle = () => new Promise((r) => setTimeout(r, 5));
const dir = () => mkdtempSync(join(tmpdir(), "lights-"));
const rig = () => { let now = 1e6; const d = pretendLights(IDS), p = new Player(d, { now: () => now, devices: DEVICES, center: 545 }); return { d, p, step: async (ms) => { now += ms; p.tick(); await settle(); } }; };

test("every starter, motion, direction and arrangement gives valid colors", () => {
  const L = lay();
  const all = starters.map((t) => E.cleanTheme(t, IDS));
  for (const motion of E.MOTIONS) for (const direction of E.DIRECTIONS) for (const arrangement of E.ARRANGEMENTS) all.push(th({ motion, direction, arrangement, colors: ["#ff0000", "#00ff00", "#0000ff"] }));
  for (const t of all) for (const s of [0, 0.12, 7.7, 3600, 21600]) for (const [id, c] of Object.entries(E.frame(t, s, L))) {
    assert.equal(c.length, DEVICES.find((d) => d.id === id).bulbs);
    for (const x of c) assert.ok(x.length === 3 && x.every((v) => Number.isInteger(v) && v >= 0 && v <= 255), `${t.name} ${t.motion} ${id} ${x}`);
  }
});
test("56 starters with unique names", () => {
  assert.equal(starters.length, 56); assert.equal(new Set(starters.map((s) => s.name)).size, 56);
});
test("lights are data: layout splits a route by length, one point per bulb", () => {
  const L = lay();
  assert.deepEqual(Object.keys(L), IDS); assert.equal(L.l1.n, 40); assert.equal(L.l1.bulbs.length, 40); assert.equal(L.l3.bulbs.length, 0);
  assert.ok(L.l1.bulbs.every((b, i) => b.point === i && b.view === "front"));
  const two = E.split([["front", 0, 0, 100, 0], ["front", 100, 0, 100, 300]], 40); assert.deepEqual(two, [10, 30]);
  assert.deepEqual(E.split([["front", 0, 0, 100, 0, 5], ["front", 100, 0, 200, 0, 15]], 20), [5, 15]); // counts that add up are kept
  assert.equal(E.lightIds({ devices: DEVICES }).join(), "l1,l2,l3"); assert.deepEqual(E.lightIds({}), []);
});
test("left to right moves right, right to left moves left", () => {
  const red = (t, s) => Array.from({ length: 20 }, (_, i) => E.pointColor(t, i, 20, s)[0] > 0);
  const o = { motion: "chase", colors: ["#ff0000", "#000000", "#000000", "#000000"], speed: 40 }, one = 1 / (0.3 + 0.4 * 8);
  assert.equal(red(th(o), 0).indexOf(true), 0); assert.equal(red(th(o), one - 0.001).indexOf(true), 1);
  assert.equal(red(th({ ...o, direction: "rtl" }), one + 0.001).indexOf(true), 3);
});
test("toggle goes to the next color and back", () => {
  const t = th({ motion: "toggle" }), P = Math.PI / ((0.3 + 0.4 * 8) * 0.4);
  assert.deepEqual([0, P, 2 * P].map((s) => E.pointColor(t, 0, 20, s)), [[255, 0, 0], [0, 255, 0], [255, 0, 0]]);
});
test("toggle can dim between colors, so red and gray never turns pink", () => {
  const t = th({ motion: "toggle", toggleStyle: "dim", colors: ["#d3122f", "#3a3d41"] }), [a, b] = t.colors.map(E.rgb); assert.equal(t.toggleStyle, "dim");
  for (let s = 0; s < 20; s += 0.03) for (const i of [0, 1, 2, 3]) { const c = E.pointColor(t, i, 77, s); assert.ok([a, b].some((k) => { const r = Math.max(...c) / Math.max(...k); return k.every((v, j) => Math.abs(v * r - c[j]) <= 2); }), c.join()); }
  assert.equal(th({}).toggleStyle, "blend");
});
test("bad themes are refused, unknown fields dropped", () => {
  for (const o of [{ name: " " }, { colors: [] }, { colors: Array(9).fill("#ffffff") }, { colors: ["red"] }, { lights: [] }, { lights: ["x"] }, { motion: "zap" }, { brightness: "70" }, { speed: NaN }, { category: "" }]) assert.throws(() => th(o));
  assert.equal(th({ evil: 1 }).evil, undefined); assert.equal(th({ brightness: 500 }).brightness, 100);
});
test("individual brightness", () => { const t = th({ individual: true, levels: { l1: 50, l2: 100 } }); assert.deepEqual([E.levelOf(t, "l1"), E.levelOf(t, "l2"), E.levelOf(t, "l3")], [50, 100, 70]); });
test("each strand can move its own way, keyed by whatever lights there are", () => {
  const L = lay(), o = { motion: "chase", colors: ["#ff0000", "#000000", "#000000", "#000000"], speed: 40, lights: ["l1", "l2"] };
  const t = th({ ...o, dirEach: true, dirs: { l1: "ltr", l2: "rtl", nope: "rtl" } });
  assert.equal(t.dirEach, true); assert.deepEqual(t.dirs, { l1: "ltr", l2: "rtl" });
  for (const s of [0, 0.4, 2.3]) { const f = E.frame(t, s, L); assert.deepEqual(f.l1, E.frame(th({ ...o, direction: "ltr" }), s, L).l1); assert.deepEqual(f.l2, E.frame(th({ ...o, direction: "rtl" }), s, L).l2); }
  assert.equal(th({ ...o, lights: ["l1"], dirEach: true }).dirEach, false);
  assert.throws(() => th({ ...o, dirEach: true, dirs: { l1: "up", l2: "ltr" } }), /Direction/);
});
test("each strand can have its own motion and speed, keyed by whatever lights there are", () => {
  const L = lay(), o = { colors: ["#ff0000", "#00ff00", "#0000ff"], motion: "still", speed: 40, direction: "ltr", lights: ["l1", "l2"] };
  const t = th({ ...o, motionEach: true, motions: { l1: "chase", l2: "twinkle", nope: "fade" }, speeds: { l1: 80, l2: 10 }, dirs: { l1: "rtl" } });
  assert.equal(t.motionEach, true); assert.equal(t.dirEach, true); assert.deepEqual(t.motions, { l1: "chase", l2: "twinkle" }); assert.deepEqual(t.speeds, { l1: 80, l2: 10 });
  const one = (m, sp, d) => th({ ...o, motion: m, speed: sp, direction: d });
  for (const s of [0, 0.6, 2.9]) { const f = E.frame(t, s, L); assert.deepEqual(f.l1, E.frame(one("chase", 80, "rtl"), s, L).l1); assert.deepEqual(f.l2, E.frame(one("twinkle", 10, "ltr"), s, L).l2); }
  const old = th({ ...o, motion: "fade" }); assert.equal(old.motionEach, false); assert.deepEqual(old.motions, { l1: "fade", l2: "fade" });
  assert.equal(th({ ...o, lights: ["l1"], motionEach: true }).motionEach, false);
  assert.throws(() => th({ ...o, motionEach: true, motions: { l1: "spin" } }), /Motion/);
});
test("Center Out uses the bulb nearest the front door; a half strand that starts at the door flows away from it", () => {
  const half = [{ id: "h", bulbs: 20, route: [["front", 545, 195, 285, 195]] }], L = E.layout(half, 545); assert.equal(L.h.mid, 0);
  assert.equal(lay().l1.mid, lay().l1.bulbs.reduce((a, b) => (Math.abs(b.x - 545) < Math.abs(a.x - 545) ? b : a)).point);
});
test("Block Width sets bulbs per block, 0 = one block per color", () => {
  const b = th({ arrangement: "blocks", block: 10, colors: ["#ff0000", "#0000ff"] }), c = (i) => E.pointColor(b, i, 40, 0)[0];
  assert.deepEqual([c(0), c(9), c(10), c(19), c(20)], [255, 255, 0, 0, 255]); assert.equal(th({}).block, 0); assert.equal(th({ block: 99 }).block, E.BLOCK_MAX);
});
test("a theme needs a light once there are lights, and drops lights that are gone", () => {
  assert.throws(() => th({ lights: [] }), /light/i); assert.deepEqual(th({ lights: ["l2", "gone"] }).lights, ["l2"]);
  assert.deepEqual(E.cleanTheme({ ...base, lights: [] }, []).lights, []); // no lights yet: themes still save
});

test("store: save, rename, duplicate names, trash, restore, reload", () => {
  const d = dir(); let now = 0; const s = new Store(d, { starters, now: () => now });
  const a = s.saveTheme(th({ name: "Elf", category: "christmas" })); assert.equal(a.category, "Christmas");
  assert.throws(() => s.saveTheme(th({ name: "ELF" })), /already used/);
  s.saveTheme(th({ name: "Elf 2" }), a.id); s.deleteTheme(a.id); s.saveTheme(th({ name: "Elf 2" }));
  assert.equal(s.restoreTheme(a.id).name, "Elf 2 (2)");
  assert.throws(() => s.renameCategory("Halloween", "christmas"), /exists/); s.renameCategory("Halloween", "Spooky");
  const again = new Store(d); assert.deepEqual(again.themes(), s.themes()); assert.equal(again.themes().length, 58);
  s.deleteTheme(a.id); now = 31 * 86400000; s.daily(); assert.equal(s.trash().length, 0); assert.equal(readdirSync(join(d, "backups")).length, 1);
  assert.ok(!existsSync(join(d, "app.json.tmp")));
});
test("store: a failed change leaves the data alone, and a damaged file is never overwritten", () => {
  const d = dir(), s = new Store(d, { starters }), before = JSON.stringify(s.themes());
  assert.throws(() => s.saveTheme(th({}), "nope")); assert.equal(JSON.stringify(s.themes()), before);
  const t = s.themes()[0]; t.name = "changed outside"; assert.equal(JSON.stringify(s.themes()), before);
  writeFileSync(join(d, "app.json"), "{broken"); assert.throws(() => new Store(d, { starters })); assert.equal(readFileSync(join(d, "app.json"), "utf8"), "{broken");
});

test("store: category order is saved, survives rename and reload, and new ones go last", () => {
  const d = dir(), s = new Store(d, { starters }), first = s.categories(), moved = [...first.filter((c) => c !== "Christmas"), "Christmas"];
  assert.equal(first[0], "Christmas"); assert.equal(first.at(-1), "Birthday"); s.sortCategories(moved); assert.deepEqual(new Store(d).categories(), moved);
  s.renameCategory("Christmas", "Xmas"); assert.equal(s.categories().at(-1), "Xmas");
  s.saveTheme(th({ name: "Kite", category: "Spring Break" })); assert.equal(s.categories().at(-1), "Spring Break");
  for (const bad of [[], ["Xmas"], [...s.categories(), "Nope"], null, Array(s.categories().length).fill("Xmas")]) assert.throws(() => s.sortCategories(bad));
});
test("store: duplicate leaves the original alone and picks a free name", () => {
  const s = new Store(dir(), { starters }), o = s.themes()[0], a = s.duplicateTheme(o.id), b = s.duplicateTheme(o.id);
  assert.deepEqual([a.name, b.name, a.favorite], [o.name + " copy", o.name + " copy 2", false]); assert.notEqual(a.id, o.id);
  s.saveTheme({ ...a, motion: "toggle" }, a.id); assert.deepEqual(s.theme(o.id), o); assert.throws(() => s.duplicateTheme("nope"));
});
test("player: sets brightness, colors, and only the theme's lights", async () => {
  const { d, p, step } = rig(); p.play(th({ lights: ["l1", "l2"], individual: true, levels: { l1: 50, l2: 100 } })); await step(0);
  assert.deepEqual([d.l1.light.on, d.l1.light.brightness, d.l1.light.colors.length], [true, 50, 40]); assert.equal(d.l2.light.brightness, 100); assert.equal(d.l2.light.colors.length, 30);
  assert.equal(d.l3.light.calls.length, 0); p.own(["l3"]); await step(120); assert.equal(d.l3.light.on, false);
});
test("player: an idle player sends nothing", async () => { const { d, p, step } = rig(); await step(500); p.stop(); await step(500); assert.equal(Object.values(d).flatMap((x) => x.light.calls).length, 0); });
test("player: strands stream steady frames", async () => {
  const { d, p, step } = rig(); p.play(th({})); await settle(); for (let i = 0; i < 20; i++) await step(120);
  assert.ok(d.l1.light.calls.length > 18);
});
test("player: one dead or hung light does not stop the others, and a dead one recovers", async () => {
  const { d, p, step } = rig(); d.l1.light.fail = true; d.l2.light.hang = true; p.play(th({ motion: "chase" })); await settle();
  for (let i = 0; i < 10; i++) await step(120);
  assert.match(p.status().lights.l1.error, /not responding/); assert.equal(d.l1.light.calls.length, 1); assert.equal(d.l3.light.on, true);
  d.l1.light.fail = false; await step(5000); assert.equal(p.status().lights.l1.error, null); assert.deepEqual([d.l1.light.on, d.l1.light.brightness], [true, 70]);
});
test("player: levels, power and replay per light", async () => {
  const { d, p, step } = rig(), t = th({}); p.play(t); await settle(); const all = (o) => Object.fromEntries(IDS.map((l) => [l, { theme: t, level: 70, ...o }]));
  p.assign({ ...all(), l1: { theme: t, level: 90 } }); await step(120); assert.equal(d.l1.light.brightness, 90); assert.equal(t.brightness, 70);
  const m = all(); delete m.l2; p.assign(m); await step(120); assert.equal(d.l2.light.on, false);
  p.play(t); await step(120); assert.deepEqual([d.l1.light.brightness, d.l2.light.on], [70, true]);
  p.stop(); await step(120); assert.ok(Object.values(d).every((x) => x.light.on === false)); assert.deepEqual(p.ours, []);
});
test("player: a light turned off while it was not answering is turned off when it returns", async () => {
  const { d, p, step } = rig(), a = th({ name: "A", colors: ["#ff0000"] }), b = th({ name: "B", colors: ["#0000ff"] });
  p.assign({ l1: { theme: a, level: 50 }, l2: { theme: b, level: 60 } }); await step(0);
  assert.deepEqual([d.l1.light.colors[0], d.l2.light.colors[0], d.l1.light.brightness, d.l3.light.calls.length], [[255, 0, 0], [0, 0, 255], 50, 0]);
  d.l1.light.fail = true; p.stop(); await step(120); assert.equal(d.l1.light.on, true); assert.deepEqual(p.ours, ["l1"]); d.l1.light.fail = false; await step(5000); assert.equal(d.l1.light.on, false); assert.deepEqual(p.ours, []);
});
test("player: lights added and removed while running", async () => {
  const { d, p, step } = rig(); p.play(th({})); await step(120);
  const more = [...DEVICES, { id: "l4", name: "New", driver: "pretend", bulbs: 10, route: [] }], d4 = { ...d, ...pretendLights(["l4"]) };
  p.setLights(more, d4); p.play(th({ lights: IDS })); await step(120); assert.equal(d4.l4.light.calls.length, 0); // new light: only plays once a theme has it
  const less = { l1: d.l1, l2: d.l2 }; p.setLights(DEVICES.slice(0, 2), less); await step(120); assert.deepEqual(Object.keys(p.status().lights), ["l1", "l2"]);
});

test("gradient repeats run the colors around the strand that many times and stay seamless", () => {
  const t = E.cleanTheme({ name: "G", category: "Test", colors: ["#ff0000", "#0000ff"], motion: "still", speed: 0, direction: "ltr", arrangement: "gradient", width: 1, repeats: 4, lights: [], brightness: 100 });
  assert.equal(t.repeats, 4);
  const at = (i) => E.pointColor(t, i, 80, 0);
  for (const i of [0, 20, 40, 60]) assert.deepEqual(at(i), [255, 0, 0]); // red starts each of the 4 runs
  for (const i of [10, 30, 50, 70]) assert.deepEqual(at(i), [0, 0, 255]); // blue halfway through each run
  assert.deepEqual(at(5), [128, 0, 128]); // blended between
  assert.equal(E.cleanTheme({ ...t, repeats: undefined }).repeats, 1); // old themes keep one run
  assert.equal(E.cleanTheme({ ...t, repeats: 30 }).repeats, 8);
});

test("Color Start: a strand's colors can begin part of the way along it; other lights and old themes are unchanged", () => {
  const lay = E.layout(DEVICES), [a1, a2] = IDS, o = { colors: ["#00e070", "#00c8c0", "#1838ff", "#7a14f0"], motion: "still", arrangement: "gradient" };
  const a = th(o), b = th({ ...o, starts: { [a1]: 50 } }), n = lay[a1].n, sh = E.shiftFor(b, a1, n);
  assert.equal(a.starts[a1], 0); assert.equal(th({ starts: { [a1]: 400 } }).starts[a1], E.START_MAX); assert.throws(() => th({ starts: { [a1]: "x" } }));
  assert.equal(sh, Math.round(n / 2));
  const fa = E.frame(a, 3, lay), fb = E.frame(b, 3, lay);
  assert.deepEqual(fb[a1][0], fa[a1][sh]); assert.deepEqual(fb[a2], fa[a2]);
});
test("each light can have its own colors, color width, block width, repeats and arrangement", () => {
  const L = lay(), o = { colors: ["#00ff00", "#8000ff"], motion: "wave", speed: 30, direction: "ltr", arrangement: "gradient", width: 2, repeats: 1, lights: ["l1", "l2"] };
  const t = th({ ...o, colorsEach: true, colorSets: { l1: ["#00ffff", "#ff00ff", "#0000ff"], l2: ["#00ff00", "#8000ff"], nope: ["#ffffff"] },
    widthEach: true, widths: { l1: 3, l2: 1 }, blocks: { l1: 0, l2: 6 }, repeatsEach: true, repeatsBy: { l1: 3, l2: 1 },
    arrangeEach: true, arrangements: { l1: "gradient", l2: "blocks" } });
  assert.deepEqual([t.colorsEach, t.widthEach, t.repeatsEach, t.arrangeEach], [true, true, true, true]);
  assert.deepEqual(Object.keys(t.colorSets), ["l1", "l2"], "only the theme's own lights are kept");
  const one = th({ ...o, colors: ["#00ffff", "#ff00ff", "#0000ff"], width: 3, block: 0, repeats: 3, arrangement: "gradient" });
  const two = th({ ...o, colors: ["#00ff00", "#8000ff"], width: 1, block: 6, repeats: 1, arrangement: "blocks" });
  for (const s of [0, 0.8, 3.3]) { const f = E.frame(t, s, L); assert.deepEqual(f.l1, E.frame(one, s, L).l1); assert.deepEqual(f.l2, E.frame(two, s, L).l2); }
  assert.deepEqual(E.allColors(t), ["#00ffff", "#ff00ff", "#0000ff", "#00ff00", "#8000ff"]);
  const old = th(o);
  assert.deepEqual([old.colorsEach, old.widthEach, old.repeatsEach, old.arrangeEach], [false, false, false, false]);
  assert.deepEqual(old.colorSets, { l1: o.colors, l2: o.colors }); assert.deepEqual(old.arrangements, { l1: "gradient", l2: "gradient" });
  assert.deepEqual(E.frame(old, 1, L), E.frame(th({ ...o, colorSets: { l1: ["#ffffff"] } }), 1, L), "a stored set is ignored while the switch is off");
  assert.equal(th({ ...o, lights: ["l1"], colorsEach: true, arrangeEach: true }).colorsEach, false);
  assert.throws(() => th({ ...o, colorsEach: true, colorSets: { l1: [] } }), /colors/);
  assert.throws(() => th({ ...o, arrangeEach: true, arrangements: { l2: "zigzag" } }), /Arrangement/);
});
