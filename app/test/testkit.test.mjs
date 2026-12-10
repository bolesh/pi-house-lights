import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TestKit, TESTS } from "../server/testkit.mjs";
import { Strand } from "../server/drivers/govee.mjs";
import { pretendLight } from "../server/drivers/pretend.mjs";

const rig = (driver, bulbs = 20) => {
  const paused = [], player = { pause: async (ids) => paused.push(...ids), unpause: () => paused.push("back") };
  const file = join(mkdtempSync(join(tmpdir(), "kit-")), "tests.json");
  const kit = new TestKit({ player, driver: (id) => (id === "l1" ? driver : null), device: (id) => (id === "l1" ? { id, bulbs } : null), file });
  return { kit, paused, file };
};

test("a test takes the light from the app, shows the pattern, and gives it back on Stop", async () => {
  const d = pretendLight(), { kit, paused } = rig(d);
  await kit.show("l1", "color", { color: "#00ff00" });
  assert.deepEqual(paused, ["l1"]); assert.equal(d.light.on, true); assert.deepEqual(d.light.colors[0], [0, 255, 0]); assert.equal(d.light.colors.length, 20);
  assert.equal(kit.status().pattern, "color"); assert.equal(kit.status().preview[0], "#00ff00");
  await kit.show("l1", "groups"); assert.deepEqual(paused, ["l1"], "a second pattern does not pause again");
  assert.deepEqual(d.light.colors.slice(4, 6), [[255, 0, 0], [0, 60, 255]]);
  await kit.stop(); assert.equal(kit.status(), null); assert.deepEqual(paused, ["l1", "back"]);
  await assert.rejects(kit.show("nope", "on"), /Settings > Devices/); await assert.rejects(kit.show("l1", "zap"), /Unknown test/);
});

test("single bulbs: a light that paints points gets exactly N; others get N spread over their bulbs", async () => {
  const d = pretendLight(), { kit } = rig(d, 20);
  await kit.show("l1", "points", { n: 10 });
  assert.deepEqual(d.light.colors.slice(0, 4), [[255, 0, 0], [255, 0, 0], [0, 60, 255], [0, 60, 255]], "10 points on 20 bulbs = 2 bulbs each");
  const sent = [], s = new Strand(async (c, x) => sent.push([c, x]), { bulbs: 20, points: 20, exact: true, sleep: async () => {}, status: async () => ({ on: true }) });
  const k2 = rig(s, 20).kit; await k2.show("l1", "points", { n: 7 });
  const last = Buffer.from(sent.at(-1)[1].pt, "base64");
  assert.equal(sent.at(-1)[0], "razer"); assert.equal(last[5], 7, "7 points in the frame"); assert.equal(last.length, 6 + 21 + 1);
  assert.equal(k2.status().preview.length, 7); await k2.stop();
});

test("Govee scenes and sections go out as ptReal packets; a pretend light has no scenes", async () => {
  const sent = [], s = new Strand(async (c, x) => sent.push([c, x]), { bulbs: 20, points: 20, exact: true, sleep: async () => {}, status: async () => ({ on: true }) });
  const { kit } = rig(s);
  await kit.show("l1", "scene", { code: 22 });
  const p = Buffer.from(sent.at(-1)[1].command[0], "base64");
  assert.equal(sent.at(-1)[0], "ptReal"); assert.deepEqual([...p.subarray(0, 4)], [0x33, 5, 4, 22]); assert.equal(p.length, 20); assert.equal(p[19], p.subarray(0, 19).reduce((a, c) => a ^ c, 0));
  await kit.show("l1", "section", { section: 3 });
  const q = Buffer.from(sent.at(-1)[1].command[0], "base64"); assert.deepEqual([...q.subarray(0, 7)], [0x33, 5, 0x15, 1, 0, 255, 0]); assert.equal(q[12], 0b100, "section 3 = bit 2");
  await kit.stop();
  await assert.rejects(rig(pretendLight()).kit.show("l1", "scene"), /no built-in scenes/);
});

test("motion keeps sending frames until stopped", async () => {
  const d = pretendLight(), { kit } = rig(d); let n = 0; const set = d.setColors; d.setColors = async (c) => { n++; return set(c); };
  await kit.show("l1", "motion"); await new Promise((r) => setTimeout(r, 400)); await kit.stop(); const at = n;
  assert.ok(at >= 3, "frames: " + at); await new Promise((r) => setTimeout(r, 300)); assert.equal(n, at, "no frames after Stop");
});

test("answers are saved per light and test, and can be cleared", () => {
  const { kit, file } = rig(pretendLight());
  kit.answer("l1", "basics", "on", "yes"); kit.answer("l1", "detail", "cover-40", 3); kit.answer("l1", "sections", "where", "  by the front door ");
  const r = kit.results("l1"); assert.equal(r.basics.on, "yes"); assert.equal(r.detail["cover-40"], 3); assert.equal(r.sections.where, "by the front door");
  assert.equal(JSON.parse(readFileSync(file, "utf8")).l1.basics.on, "yes");
  kit.answer("l1", "basics", "on", ""); assert.equal(kit.results("l1").basics.on, undefined, "an empty answer removes it");
  assert.throws(() => kit.answer("l1", "nope", "on", "yes"), /Unknown test/); assert.throws(() => kit.answer("l1", "basics", "On Off!", "yes"), /Unknown answer/);
  assert.throws(() => kit.answer("l9", "basics", "on", "yes"), /Settings > Devices/);
  kit.clear("l1"); assert.deepEqual(kit.results("l1"), {}); assert.equal(TESTS.length, 10);
});

test("two strands: both starts, then both ends, light together; the other strand is given back too", async () => {
  const a = pretendLight(), b = pretendLight(), paused = [];
  const kit = new TestKit({ player: { pause: async (ids) => paused.push(...ids), unpause: () => paused.push("back") }, driver: (id) => ({ l1: a, l2: b })[id] ?? null, device: (id) => ({ l1: { id, bulbs: 20 }, l2: { id, bulbs: 12 } })[id] ?? null });
  await kit.show("l1", "pair-first", { with: "l2" });
  assert.deepEqual(paused, ["l1", "l2"]); assert.equal(kit.status().with, "l2");
  assert.deepEqual([a.light.colors[4], a.light.colors[5]], [[0, 255, 0], [0, 0, 0]]); assert.deepEqual(b.light.colors[0], [0, 255, 0]); assert.equal(b.light.colors.length, 12);
  await kit.show("l1", "pair-last", { with: "l2" }); assert.deepEqual(paused, ["l1", "l2"]);
  assert.deepEqual([b.light.colors[6], b.light.colors[7], b.light.colors[11]], [[0, 0, 0], [0, 255, 0], [0, 255, 0]]);
  await assert.rejects(kit.show("l1", "pair-first", { with: "l1" }), /other strand/);
  await kit.stop(); assert.equal(paused.at(-1), "back");
});
