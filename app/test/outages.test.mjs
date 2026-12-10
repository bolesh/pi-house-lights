import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Outages } from "../server/outages.mjs";
const rig = (file) => { const x = { now: 1e9 }; x.o = new Outages({ file, now: () => x.now }); x.go = (s, error, using = ["l1"], answered = -Infinity) => { for (let i = 0; i < s; i++) { x.now += 1000; x.o.update({ l1: { error, answered } }, using); } }; return x; };
test("outages: a short hiccup and an idle light are not outages", () => {
  const x = rig(); x.go(25, "no"); x.go(1, null, ["l1"], x.now); x.go(25, "no"); assert.equal(x.o.alerts().length, 0); x.go(1, null); x.go(5000, "no", []); assert.equal(x.o.alerts().length, 0);
});
test("outages: the alert stays after the schedule ends, until the light answers", () => {
  const x = rig(); x.go(40, "no"); assert.equal(x.o.alerts()[0].active, true); x.go(40, null, []); assert.deepEqual(x.o.alerts().map((a) => a.active), [false]);
  x.go(3, null, ["l1"]); assert.equal(x.o.alerts().length, 1); x.now += 1000; x.o.update({ l1: { error: null, answered: x.now } }, ["l1"]); assert.equal(x.o.alerts().length, 0); assert.equal(x.o.history().length, 1);
});
test("outages: kept over a restart, dropped after 30 days, and a damaged file is survived", () => {
  const f = join(mkdtempSync(join(tmpdir(), "lights-")), "o.json"), x = rig(f); x.go(40, "no"); const y = rig(f); y.now = x.now; assert.equal(y.o.alerts().length, 1); y.o.dismiss(); assert.equal(y.o.alerts().length, 0);
  y.now += 1000; y.o.update({ l1: { error: null, answered: y.now + 5e6 } }, ["l1"]); y.now += 31 * 86400000; y.o.update({}, []); assert.equal(y.o.history().length, 0);
  writeFileSync(f, "{nope"); assert.deepEqual(rig(f).o.history(), []); writeFileSync(f, '[null,{"light":"x"},5]'); assert.deepEqual(rig(f).o.history(), []);
});
