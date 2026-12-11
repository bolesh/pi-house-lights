import { test } from "node:test";
import assert from "node:assert/strict";
import { routeOf, legsOf, layout } from "../shared/engine.js";
import * as E from "../shared/engine.js";
import { cleanDevice } from "../server/store.mjs";

// Where It Hangs: a light traced on the house drawing, one side at a time.
const twoSides = [{ view: "front", pts: [[450, 210], [585, 210], [720, 210]] }, { view: "back", pts: [[180, 210], [400, 210]] }];

test("taps become a route: one part per two taps in a row, side by side, from bulb 1", () => {
  assert.deepEqual(routeOf(twoSides), [["front", 450, 210, 585, 210], ["front", 585, 210, 720, 210], ["back", 180, 210, 400, 210]]);
});

test("a side with one tap is a single spot, and a side with no taps adds nothing", () => {
  assert.deepEqual(routeOf([{ view: "front", pts: [[300, 200]] }, { view: "left", pts: [] }]), [["front", 300, 200, 300, 200]]);
});

test("a saved route comes back as the same taps, so it can be changed", () => {
  assert.deepEqual(legsOf(routeOf(twoSides)), twoSides);
  const spot = [{ view: "front", pts: [[300, 200]] }];
  assert.deepEqual(legsOf(routeOf(spot)), spot);
});

test("going Front, Back, then Front again keeps three separate legs", () => {
  const legs = [{ view: "front", pts: [[100, 200], [200, 200]] }, { view: "back", pts: [[300, 200], [400, 200]] }, { view: "front", pts: [[700, 200], [800, 200]] }];
  assert.deepEqual(legsOf(routeOf(legs)), legs);
});

test("a jump on the same side (a gap) starts a new leg instead of joining the lines", () => {
  const route = [["front", 100, 200, 200, 200], ["front", 300, 200, 400, 200]];
  assert.equal(legsOf(route).length, 2);
});

test("bulbs go only where it was traced: nothing between the sides (a hidden run through the attic)", () => {
  const lay = layout([{ id: "a", bulbs: 50, route: routeOf(twoSides) }])["a"];
  assert.equal(lay.bulbs.length, 50);
  assert.ok(lay.bulbs.every((b) => (b.view === "front" && b.x >= 450 && b.x <= 720) || (b.view === "back" && b.x >= 180 && b.x <= 400)));
  assert.equal(lay.bulbs[0].view, "front", "bulb 1 is where the tracing started");
});

test("a single spot puts every bulb on it", () => {
  const lay = layout([{ id: "a", bulbs: 3, route: routeOf([{ view: "front", pts: [[300, 200]] }]) }])["a"];
  assert.deepEqual(lay.bulbs.map((b) => [b.x, b.y]), [[300, 200], [300, 200], [300, 200]]);
});

test("a detailed tracing fits: up to 400 parts are saved, more is refused", () => {
  const legs = (n) => [{ view: "front", pts: Array.from({ length: n + 1 }, (_, i) => [i, 200]) }];
  assert.equal(cleanDevice({ name: "Roof", driver: "pretend", bulbs: 50, route: routeOf(legs(400)) }).route.length, 400);
  assert.throws(() => cleanDevice({ name: "Roof", driver: "pretend", bulbs: 50, route: routeOf(legs(401)) }), /too many parts/);
});

test("TRACE-001: an older route's own bulb counts survive an unchanged edit (legsOf, routeOf, keepCounts)", () => {
  const old = [["front", 100, 300, 400, 300, 2], ["front", 400, 300, 700, 300, 8]]; // equal lengths, but 2 and 8 bulbs
  assert.deepEqual(E.split(old, 10), [2, 8]);
  const again = E.keepCounts(E.routeOf(E.legsOf(old)), old);
  assert.deepEqual(again, old, "same parts, same counts");
  assert.deepEqual(E.split(again, 10), [2, 8], "was 5 and 5 before the fix");
  const lay = E.layout([{ id: "a", bulbs: 10, route: again }]).a;
  assert.equal(lay.bulbs.filter((b) => b.x <= 400).length, 2, "2 bulbs on the first part");
});

test("TRACE-001: a light that goes out and back along the same edge keeps a count for each pass (unchanged, reversed and edited)", () => {
  const old = [["front", 100, 300, 400, 300, 2], ["front", 400, 300, 100, 300, 8]]; // out along the gutter and back: 2 bulbs out, 8 back
  assert.deepEqual(E.split(old, 10), [2, 8]);
  const legs = E.legsOf(old); assert.equal(legs.length, 1, "one leg out and back");
  const again = E.keepCounts(E.routeOf(legs), old);
  assert.deepEqual(again, old, "unchanged out-and-back keeps 2 and 8 (was 5 and 5)");
  assert.deepEqual(E.split(again, 10), [2, 8]);
  // A three-pass route over one edge, reversed as a whole: the counts reverse with it.
  const three = [["front", 0, 0, 100, 0, 1], ["front", 100, 0, 0, 0, 3], ["front", 0, 0, 100, 0, 6]];
  const flipped = three.slice().reverse().map(([v, a, b, c, d]) => [v, c, d, a, b]);
  assert.deepEqual(E.keepCounts(flipped, three).map((r) => r[5]), [6, 3, 1]);
  assert.deepEqual(E.keepCounts(E.routeOf(E.legsOf(three)), three).map((r) => r[5]), [1, 3, 6], "unchanged three passes");
  // A part added after the out-and-back: both passes keep their own count, the new part shares what is left.
  const added = E.keepCounts([...E.routeOf(legs), ["back", 0, 0, 300, 0]], old);
  assert.deepEqual(added.map((r) => r[5]), [2, 8, undefined]); assert.deepEqual(E.split(added, 16), [2, 8, 6]);
  // The return pass moved: the out pass keeps 2, the moved one gets the rest.
  assert.deepEqual(E.keepCounts([["front", 100, 300, 400, 300], ["front", 400, 300, 120, 330]], old).map((r) => r[5]), [2, undefined]);
});

test("TRACE-001: after a real edit, unchanged parts keep their counts and new or moved parts share what is left by length", () => {
  const old = [["front", 100, 300, 400, 300, 2], ["front", 400, 300, 700, 300, 8]];
  // A part added on the back: the two front parts keep 2 and 8; the back gets the rest of a 16-bulb strand.
  const added = E.keepCounts([...E.routeOf(E.legsOf(old)), ["back", 100, 300, 400, 300]], old);
  assert.deepEqual(added.map((r) => r[5]), [2, 8, undefined]); assert.deepEqual(E.split(added, 16), [2, 8, 6]);
  // The second part moved: it loses its count; the first keeps 2; the moved part gets the other 8.
  const moved = E.keepCounts([["front", 100, 300, 400, 300], ["front", 400, 300, 650, 280]], old);
  assert.deepEqual(E.split(moved, 10), [2, 8]);
  // Drawn the other way round (Flip Direction, or traced from the other end): the same part keeps its count.
  assert.deepEqual(E.keepCounts([["front", 700, 300, 400, 300], ["front", 400, 300, 100, 300]], old).map((r) => r[5]), [8, 2]);
  // Counts that no longer fit (more than the strand has, or all given but not adding up): every part by length.
  assert.deepEqual(E.split(added, 9), [3, 3, 3]);
  assert.deepEqual(E.split(old, 12), [6, 6]);
  // A new trace has no counts: by length, as before.
  assert.deepEqual(E.split([["front", 0, 0, 300, 0], ["front", 300, 0, 400, 0]], 8), [6, 2]);
});
