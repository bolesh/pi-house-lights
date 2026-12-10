import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { History, nightOf } from "../server/history.mjs";

const at = (d, h, m = 0) => { const [y, mo, da] = d.split("-").map(Number); return new Date(y, mo - 1, da, h, m).getTime(); };

test("a night runs 6 AM to 6 AM", () => {
  assert.equal(nightOf(at("2026-12-07", 5, 59)), "2026-12-06");
  assert.equal(nightOf(at("2026-12-07", 6, 0)), "2026-12-07");
  assert.equal(nightOf(at("2026-12-07", 23, 0)), "2026-12-07");
});

test("records each theme with its times, and closes what was open at a restart", () => {
  const file = join(mkdtempSync(join(tmpdir(), "hist-")), "history.json");
  let t = at("2026-12-06", 17, 10);
  const h = new History(file, { now: () => t });
  const a = { theme: "a", name: "Holly Berry", lights: ["l1", "l2"], by: "schedule", schedule: "Christmas", playlist: "p", plName: "Classic Christmas", night: "2026-12-06" };
  h.note([a]); t += 15 * 60000;
  h.note([{ ...a, theme: "b", name: "Candy Cane" }]); t += 60000;
  h.note([{ ...a, theme: "b", name: "Candy Cane" }]);
  let d = h.days("2026-12-06", "2026-12-06")["2026-12-06"];
  assert.equal(d.length, 2);
  assert.equal(d[0].b - d[0].a, 15 * 60000);
  assert.equal(d[1].now, true);
  t += 60000; // a restart: the open entry ends when last saved
  const h2 = new History(file, { now: () => t });
  d = h2.days("2026-12-06", "2026-12-06")["2026-12-06"];
  assert.equal(d[1].now, undefined);
  assert.equal(d[1].b, at("2026-12-06", 17, 26));
});

test("a light turned off by hand ends its entry and starts one for the rest", () => {
  let t = at("2026-12-06", 18, 0);
  const h = new History(null, { now: () => t });
  h.note([{ theme: "a", name: "A", lights: ["l1", "l2"], by: "schedule", schedule: "Christmas" }]); t += 60000;
  h.note([{ theme: "a", name: "A", lights: ["l1"], by: "schedule", schedule: "Christmas" }]); t += 60000;
  h.note([]);
  const d = h.days("2026-12-06", "2026-12-06")["2026-12-06"];
  assert.deepEqual(d.map((x) => x.lights.join("+")), ["l1+l2", "l1"]);
  assert.ok(d.every((x) => x.b !== null && !x.now));
});

test("rebuilt nights never replace recorded ones", () => {
  const h = new History(null, { now: () => at("2026-12-07", 12) });
  h.note([{ theme: "a", name: "A", lights: ["l1"], by: "hand", night: "2026-12-07" }]);
  h.fill({ "2026-12-07": [{ a: 1, b: 2, theme: "x", name: "X", lights: [], by: "schedule", rebuilt: true }], "2026-12-05": [{ a: 1, b: 2, theme: "x", name: "X", lights: [], by: "schedule", rebuilt: true }] });
  const d = h.days("2026-12-01", "2026-12-07");
  assert.equal(d["2026-12-07"][0].theme, "a");
  assert.equal(d["2026-12-05"][0].theme, "x");
});
