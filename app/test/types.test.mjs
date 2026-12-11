// Light types (Strand, Single Bulb) and lights that are added before they are connected.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store, cleanDevice } from "../server/store.mjs";
import { Lights } from "../server/lights.mjs";
import { TestKit } from "../server/testkit.mjs";
import { GoveeBulb } from "../server/drivers/govee.mjs";
import { pretendLight } from "../server/drivers/pretend.mjs";
import { makeDriver } from "../server/drivers/index.mjs";
import { layout, frame, bulbColor, cleanTheme } from "../shared/engine.js";
import { KINDS, TYPES, driverOf } from "../shared/kinds.js";

test("a light can be added with no connection, and connected later", () => {
  const d = cleanDevice({ name: "Front Roofline", type: "strand", route: [["front", 0, 0, 100, 0]] });
  assert.equal(d.driver, null); assert.equal(d.type, "strand"); assert.equal(d.bulbs, 50); assert.equal(d.device, undefined);
  const c = cleanDevice({ ...d, driver: "govee", device: "aa:bb:cc:dd:ee:ff:00:11" });
  assert.equal(c.driver, "govee"); assert.equal(c.device, "AA:BB:CC:DD:EE:FF:00:11");
  assert.throws(() => cleanDevice({ name: "X", driver: "zap" }), /connects/);
  assert.throws(() => cleanDevice({ name: "X", type: "lamp" }), /type/);
  assert.equal(cleanDevice({ name: "Old", driver: "pretend", bulbs: 20 }).type, "strand", "lights saved before types are strands");
});

test("a single bulb is one bulb at one spot", () => {
  const d = cleanDevice({ name: "Porch", type: "bulb", bulbs: 80, route: [["front", 10, 20, 50, 60], ["back", 1, 2, 3, 4]] });
  assert.equal(d.bulbs, 1); assert.deepEqual(d.route, [["front", 10, 20, 10, 20]]);
  const lay = layout([{ id: "b", ...d }]);
  assert.deepEqual(lay.b.bulbs, [{ view: "front", x: 10, y: 20, point: 0 }]); assert.equal(lay.b.one, true);
});

test("a single bulb steps through the theme's colors", () => {
  const th = cleanTheme({ name: "T", category: "C", colors: ["#ff0000", "#00ff00"], motion: "chase", speed: 0, direction: "ltr", arrangement: "repeating", width: 1, lights: ["b"], brightness: 100 }, ["b"]);
  const lay = layout([{ id: "b", type: "bulb", bulbs: 1, route: [["front", 1, 1, 1, 1]] }]);
  assert.deepEqual(frame(th, 0, lay).b, [[255, 0, 0]]); assert.deepEqual(frame(th, 6.5, lay).b, [[0, 255, 0]], "6 seconds per color at speed 0");
  assert.deepEqual(bulbColor({ ...th, speed: 100 }, 1.5), [0, 255, 0], "1 second per color at full speed");
});

test("Lumary uses the Tuya driver; every kind is listed under a group", () => {
  assert.equal(driverOf("lumary"), "tuya"); assert.equal(KINDS.lumary.fields, KINDS.tuya.fields);
  assert.deepEqual(Object.keys(KINDS), ["govee", "lumary", "tuya", "wled", "pretend"]);
  assert.deepEqual(Object.keys(TYPES), ["strand", "bulb"]);
});

test("the store saves a light that is not connected, and connects it later", () => {
  const s = new Store(mkdtempSync(join(tmpdir(), "types-")));
  const a = s.saveDevice({ name: "Porch", type: "bulb", route: [["front", 5, 5, 5, 5]] });
  assert.equal(a.driver, null);
  const b = s.saveDevice({ ...a, driver: "pretend" }, a.id);
  assert.equal(b.driver, "pretend"); assert.equal(b.type, "bulb");
});

test("lights that are not connected get no driver; connecting one makes it", async () => {
  const L = new Lights({ pretend: true });
  let made = await L.sync([{ id: "l1", name: "A", type: "strand", driver: null, bulbs: 50, route: [] }]);
  assert.deepEqual(Object.keys(made), []);
  made = await L.sync([{ id: "l1", name: "A", type: "strand", driver: "govee", device: "AA:BB:CC:DD:EE:FF:00:11", bulbs: 50, route: [] }]);
  assert.deepEqual(Object.keys(made), ["l1"]);
  L.close();
});

test("a Govee single bulb gets colorwc when the color changes (and, BULB-001, again every 5 s)", async () => {
  const sent = []; let t = 0;
  const b = new GoveeBulb(async (c, x) => sent.push([c, x]), { sleep: async () => {}, now: () => t, status: async () => ({ on: true }) });
  await b.setPower(true); await b.setColors([[255, 0, 0]]); t += 1000; await b.setColors([[255, 0, 0]]); t += 1000; await b.setColors([[0, 0, 255]]);
  assert.deepEqual(sent.map((s) => s[0]), ["turn", "colorwc", "colorwc"]); assert.deepEqual(sent[2][1].color, { r: 0, g: 0, b: 255 });
  const d = makeDriver({ id: "x", type: "bulb", driver: "govee", bulbs: 1 }, { govee: () => ({ command: async () => {}, status: async () => null }) });
  assert.ok(d instanceof GoveeBulb);
});

test("the test kit: connect first; strand-only tests are refused on a single bulb", async () => {
  const p = pretendLight(), player = { pause: async () => {}, unpause: () => {} };
  const devs = { l1: { id: "l1", type: "bulb", bulbs: 1 }, l2: { id: "l2", type: "strand", bulbs: 20 } };
  const kit = new TestKit({ player, driver: (id) => (id === "l1" ? p : null), device: (id) => devs[id] ?? null });
  await assert.rejects(kit.show("l2", "on"), /Connect this light first/);
  await assert.rejects(kit.show("l1", "groups"), /strands/); await assert.rejects(kit.show("l1", "motion"), /strands/);
  await kit.show("l1", "color", { color: "#00ff00" }); assert.deepEqual(p.light.colors, [[0, 255, 0]]);
  await kit.stop();
});

test("TRACE-002: a type change is saved only with a new place on the house, both ways; the light keeps its themes and settings", () => {
  const s = new Store(mkdtempSync(join(tmpdir(), "types-")));
  const strand = s.saveDevice({ name: "Roof", type: "strand", driver: "pretend", bulbs: 30, route: [["front", 100, 300, 700, 300]] });
  const bulb = s.saveDevice({ name: "Porch", type: "bulb", driver: "pretend", route: [["front", 300, 330, 300, 330]] });
  const t = s.saveTheme({ name: "Both", category: "Mine", colors: ["#ff0000", "#00ff00"], arrangement: "repeating", motion: "chase", speed: 50, direction: "ltr", brightness: 80, width: 2,
    lights: [strand.id, bulb.id], individual: true, levels: { [strand.id]: 40, [bulb.id]: 60 }, dirEach: true, dirs: { [strand.id]: "rtl", [bulb.id]: "ltr" } });
  assert.equal(t.levels[strand.id], 40); assert.equal(t.dirs[strand.id], "rtl");
  // Both save paths send the whole light, so the store is where the rule holds: a new type with no place is refused, and nothing changes.
  for (const [d, to] of [[strand, "bulb"], [bulb, "strand"]]) {
    assert.throws(() => s.saveDevice({ ...d, type: to, route: [] }, d.id), /before changing its type/);
    assert.equal(s.data.devices.find((x) => x.id === d.id).type, d.type, "unchanged after the refusal");
  }
  // With a new place, both changes are saved, under the same ID: theme membership and per-light settings stay.
  const b2 = s.saveDevice({ ...strand, type: "bulb", route: [["front", 450, 320, 450, 320]] }, strand.id);
  assert.deepEqual([b2.type, b2.bulbs, b2.route], ["bulb", 1, [["front", 450, 320, 450, 320]]]);
  const s2 = s.saveDevice({ ...bulb, type: "strand", bulbs: 20, route: [["back", 100, 300, 500, 300]] }, bulb.id);
  assert.deepEqual([s2.type, s2.bulbs], ["strand", 20]);
  const t2 = s.theme(t.id);
  assert.ok(t2.lights.includes(strand.id) && t2.lights.includes(bulb.id)); assert.equal(t2.levels[strand.id], 40); assert.equal(t2.dirs[strand.id], "rtl"); assert.equal(t2.levels[bulb.id], 60);
  // Saving with the same type and no place is still allowed (a light can be added before it is marked).
  assert.equal(s.saveDevice({ ...s2, route: [] }, bulb.id).route.length, 0);
});

test("BULB-001: a lost color is sent again within 5 s under a theme that holds one color, never more often than every 400 ms", async () => {
  const sent = []; let t = 0, lose = 0;
  // The first colorwc after power-on is "sent" (the UDP send succeeds) but never reaches the bulb.
  let on = false; const send = async (c, x) => { sent.push([t, c, x]); if (c === "turn") on = x.value === 1; if (c === "colorwc" && lose-- > 0) return; };
  const b = new GoveeBulb(send, { sleep: async () => {}, now: () => t, status: async () => ({ on }) });
  const colorAt = () => sent.filter((s) => s[1] === "colorwc").map((s) => s[0]);
  await b.setPower(true); lose = 1;
  for (t = 0; t <= 12000; t += 120) await b.setColors([[255, 0, 0]]); // the player's 120 ms frames, one stable color
  assert.deepEqual(colorAt(), [0, 5040, 10080], "sent at once, then again about every 5 s");
  // App-driven power cycling: power on always sends the color again at the next frame.
  await b.setPower(false); await b.setPower(true); const before = colorAt().length;
  t += 120; await b.setColors([[255, 0, 0]]); assert.equal(colorAt().length, before + 1, "resent after power on");
  // A burst of changes: never two sends closer than 400 ms.
  sent.length = 0; for (let i = 0; i < 40; i++) { t += 50; await b.setColors([[i * 6, 0, 0]]); }
  const at = colorAt(); for (let i = 1; i < at.length; i++) assert.ok(at[i] - at[i - 1] >= 400, `${at[i - 1]} then ${at[i]}`);
});
