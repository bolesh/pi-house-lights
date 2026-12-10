import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkHouse } from "../tools/check-house.mjs";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const good = () => ({ frontCenter: 450, views: [{ id: "front", name: "Front", shapes: [["w", "120,290 800,290 800,440 120,440"]] }], runs: [{ id: "roof", name: "Front Roofline", path: [["front", 100, 298, 820, 298]] }] });
const run = (h) => checkHouse(JSON.stringify(h));

test("both example houses pass with no problems", () => {
  for (const f of ["../web/house.json", "../../examples/two-story-house.json"]) assert.deepEqual(checkHouse(read(f)).problems, [], f);
});

test("a small good house passes with no warnings", () => assert.deepEqual(run(good()), { problems: [], warnings: [] }));

test("text that is not JSON says so", () => assert.match(checkHouse("Here is your file: {").problems[0], /not valid JSON/));

test("bad shapes are problems", () => {
  const h = good(); h.views[0].shapes.push(["z", "1,1 2,2 3,3"], ["w", "1,1 2,2"], ["w", "1 2 3"]);
  const p = run(h).problems.join("\n");
  assert.match(p, /"z" is not a shape letter/); assert.match(p, /at least 3 points/); assert.match(p, /two numbers with a comma/);
});

test("views need good, unique ids and names", () => {
  const h = good(); h.views.push({ id: "front", name: "Again", shapes: [["w", "1,1 2,2 3,3"]] }, { id: "Left Side", name: "", shapes: [["w", "1,1 2,2 3,3"]] });
  const p = run(h).problems.join("\n");
  assert.match(p, /used twice/); assert.match(p, /small letters/); assert.match(p, /give it a name/);
});

test("runs must point at real views and have numbers", () => {
  const h = good(); h.runs.push({ id: "x", name: "Side", path: [["side", 1, 2, 3, 4], ["front", 1, "a", 3, 4], ["front", 1, 2, 3, 4, 2.5]] });
  const p = run(h).problems.join("\n");
  assert.match(p, /no view with the id "side"/); assert.match(p, /must be numbers/); assert.match(p, /whole number/);
});

test("too many parts and a bad frontCenter are problems", () => {
  const h = good(); h.frontCenter = 2000; h.runs[0].path = Array.from({ length: 61 }, (_, i) => ["front", i, 298, i + 1, 298]);
  const p = run(h).problems.join("\n");
  assert.match(p, /most is 60/); assert.match(p, /frontCenter/);
});

test("warnings: no front, no runs, a gap, off the picture", () => {
  const h = good(); h.views[0].id = "street"; h.runs = [];
  const w = run(h).warnings.join("\n");
  assert.match(w, /No view has the id "front"/); assert.match(w, /no runs/);
  const g = good(); g.runs[0].path.push(["front", 500, 100, 950, 470]);
  const w2 = run(g).warnings.join("\n");
  assert.match(w2, /does not start where part 1 ended/); assert.match(w2, /outside the picture/);
  assert.deepEqual(run(g).problems, []);
});
