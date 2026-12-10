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

test("a Govee single bulb gets colorwc, only when the color changes", async () => {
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
