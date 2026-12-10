import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Strand } from "../server/drivers/govee.mjs";
import { Player } from "../server/player.mjs";
import { pretendLights } from "../server/drivers/pretend.mjs";

const starters = JSON.parse(readFileSync(new URL("../server/starters.json", import.meta.url), "utf8")).map((t) => ({ ...t, lights: ["l1", "l2"] }));
const DEVICES = [{ id: "l1", bulbs: 77, route: [] }, { id: "l2", bulbs: 30, route: [] }];
const sleep = async () => {}, settle = () => new Promise((r) => setTimeout(r, 5));
const decode = ([, d]) => [...Buffer.from(d.pt, "base64")];
// A pretend strand. st.lost = how many turn messages get lost, st.mute = never reports.
const strand = () => {
  const sent = [], st = { on: false, lost: 0, mute: false };
  const s = new Strand(async (c, d) => { sent.push([c, d]); if (c === "turn") { if (st.lost > 0) st.lost--; else st.on = d.value === 1; } }, { bulbs: 77, sleep, status: async () => (st.mute ? null : { on: st.on }) });
  return { s, sent, st };
};
const colors = Array.from({ length: 77 }, (_, i) => [i, 1, 2]);

test("strand: the frame is 119 points, 77 real then black, with a valid check byte", async () => {
  const { s, sent } = strand(); await s.setPower(true); await s.setColors(colors);
  const f = decode(sent.at(-1)); assert.equal(f.length, 6 + 119 * 3 + 1); assert.deepEqual(f.slice(0, 6), [0xbb, 0, 0xfa, 0xb0, 0, 119]);
  assert.deepEqual(f.slice(6 + 76 * 3, 6 + 77 * 3), [76, 1, 2]); assert.ok(f.slice(6 + 77 * 3, -1).every((v) => v === 0));
  assert.equal(f.reduce((a, c) => a ^ c, 0), 0);
});
test("strand: streaming is switched on once, not on a timer", async () => {
  const { s, sent } = strand(); await s.setPower(true); for (let i = 0; i < 1000; i++) await s.setColors(colors);
  const ons = () => sent.filter((m) => m[0] === "razer" && decode(m)[3] === 0xb1 && decode(m)[4] === 1).length;
  assert.equal(ons(), 1); await s.setPower(false); assert.deepEqual(sent.at(-1), ["turn", { value: 0 }]);
  await s.setPower(true); await s.setColors(colors); assert.equal(ons(), 2);
});
test("strand: a lost Off is sent again, and Off is checked", async () => {
  const { s, sent, st } = strand(); await s.setPower(true); await s.setColors(colors); sent.length = 0; st.lost = 2; await s.setPower(false);
  assert.equal(st.on, false); assert.equal(sent.filter((m) => m[0] === "turn").length, 3);
  await s.setPower(true); sent.length = 0; await s.setPower(false); assert.equal(sent.filter((m) => m[0] === "turn").length, 2);
  await s.setPower(true); st.lost = 99; await assert.rejects(s.setPower(false), /still on/);
});
test("strand: no answer is reported, a lost On is sent again", async () => {
  const { s, sent, st } = strand(); st.lost = 1; await s.setPower(true); assert.equal(st.on, true); assert.equal(sent.filter((m) => m[0] === "turn").length, 2);
  st.mute = true; await assert.rejects(s.setPower(true), /not responding/); await assert.rejects(s.setPower(false), /not responding/);
});
test("strand: refuses 120 points and wrong counts", async () => {
  assert.throws(() => new Strand(async () => {}, { bulbs: 77, points: 120 })); await assert.rejects(strand().s.setColors([[0, 0, 0]]));
});
test("player and drivers together: every starter plays on a Govee strand next to a pretend light", async () => {
  for (const t of starters) {
    let now = 1e6; const { s, sent } = strand(), d = { ...pretendLights(["l2"]), l1: s };
    const p = new Player(d, { now: () => now, devices: DEVICES }); p.play(t);
    for (let i = 0; i < 3; i++) { await settle(); now += 1600; p.tick(); } await settle();
    assert.equal(p.status().lights.l1.error, null, t.name); assert.ok(sent.some((m) => m[0] === "razer")); assert.equal(d.l2.light.colors.length, 30);
    p.stop(); await settle(); now += 200; p.tick(); await settle(); assert.deepEqual(sent.at(-1), ["turn", { value: 0 }]); assert.equal(d.l2.light.on, false);
  }
});
