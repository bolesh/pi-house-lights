// Theme engine. Pure code with no I/O, used by both the Pi player and the browser preview.
// Lights are data, not code: each one the viewer adds in Settings > Devices is
// { id, name, type, driver, bulbs, route: [[view, x1, y1, x2, y2, bulbs?], ...] }, saved in app.json "devices".
// type: "strand" (bulbs along the route) or "bulb" (one bulb at one spot: route is a single part with no length).
// driver: how the app talks to it (shared/kinds.js), or null until the light is connected.
export const MOTIONS = ["still", "chase", "fade", "twinkle", "wave", "toggle"];
export const DIRECTIONS = ["ltr", "rtl", "bounce", "center-out", "edges-in"];
export const ARRANGEMENTS = ["repeating", "blocks", "gradient"];
/** Bounce turns around after this many bulbs, so it can be seen on a long strand. */
export const BOUNCE = 15;
/** Block Width: bulbs per block, or 0 = one block per color around the whole strand. */
export const BLOCK_MAX = 40;
export const MAX_BULBS = 300;

/** The ids of the lights in the app, in the order they were added. */
export const lightIds = (data) => (data?.devices ?? []).map((d) => d.id);

/** Where It Hangs is traced as "legs": the taps on one side of the house, in order ({ view, pts: [[x, y], ...] }).
 *  routeOf turns them into a route: one part per two taps in a row; a leg with one tap is a part with no length (a single spot).
 *  Going to the next side (around a corner, or hidden through an attic) is simply the next leg, so nothing is drawn in between. */
export const routeOf = (legs) => legs.flatMap((L) => (L.pts.length === 1 ? [[L.view, ...L.pts[0], ...L.pts[0]]] : L.pts.slice(1).map((p, i) => [L.view, ...L.pts[i], ...p])));
/** A saved route back into legs, to change it: parts that join on the same side are one leg. */
export function legsOf(route) {
  const legs = [];
  for (const [v, x1, y1, x2, y2] of route) {
    const L = legs[legs.length - 1], e = L?.pts[L.pts.length - 1];
    if (L && L.view === v && e[0] === x1 && e[1] === y1) { if (x2 !== x1 || y2 !== y1) L.pts.push([x2, y2]); }
    else legs.push({ view: v, pts: x1 === x2 && y1 === y2 ? [[x1, y1]] : [[x1, y1], [x2, y2]] });
  }
  return legs;
}

/** How many bulbs each part of a route gets. A part may carry its own count (route item 6, from older saved routes): those counts are kept,
 *  and the bulbs left over are shared out by length among the parts with none. When the counts cannot fit (they add up to more than the
 *  strand has, or every part has one and they do not add up), every part is shared out by length. */
export function split(route, bulbs) {
  const given = route.map((r) => (Number.isInteger(r[5]) && r[5] >= 0 ? r[5] : null)), fixed = given.reduce((a, k) => a + (k ?? 0), 0), free = given.filter((k) => k === null).length;
  const fits = route.length && given.some((k) => k !== null) && (free ? fixed <= bulbs : fixed === bulbs);
  if (fits && !free) return given;
  const share = (idx, n) => { // n bulbs over the parts idx, by length (largest remainders get the extra ones)
    const len = idx.map((i) => { const [, x1, y1, x2, y2] = route[i]; return Math.hypot(x2 - x1, y2 - y1) || 1; }), total = len.reduce((a, b) => a + b, 0);
    const raw = len.map((l) => (l / total) * n), out = raw.map(Math.floor);
    let left = n - out.reduce((a, b) => a + b, 0);
    for (const j of raw.map((v, j) => [v - Math.floor(v), j]).sort((a, b) => b[0] - a[0]).map((x) => x[1])) { if (left-- <= 0) break; out[j]++; }
    return out;
  };
  if (!fits) return share(route.map((_, i) => i), bulbs);
  const idx = given.map((k, i) => (k === null ? i : -1)).filter((i) => i >= 0), rest = share(idx, bulbs - fixed), out = given.slice();
  idx.forEach((i, j) => { out[i] = rest[j]; });
  return out;
}
/** TRACE-001: after Where It Hangs is changed, a part that is still there (same side and ends, drawn either way) keeps its own bulb count.
 *  Counts belong to each time the light passes along a part, not to the part's place: a light that goes out and back along the same
 *  edge keeps both counts. The whole route unchanged keeps every count where it was; the whole route reversed keeps them reversed.
 *  Otherwise each new part takes the first unused old part drawn the same way, then the first unused one drawn the other way. */
export function keepCounts(route, old = []) {
  const geo = (r) => r.slice(0, 5), key = (r) => r.slice(0, 5).join(","), rev = ([v, a, b, c, d]) => [v, c, d, a, b];
  const count = (r) => (Number.isInteger(r?.[5]) ? r[5] : null), put = (r, n) => (n == null ? geo(r) : [...geo(r), n]);
  if (!old.some((r) => count(r) != null)) return route.map(geo);
  if (route.length === old.length) {
    if (route.every((r, i) => key(r) === key(old[i]))) return route.map((r, i) => put(r, count(old[i])));
    const back = old.slice().reverse();
    if (route.every((r, i) => key(r) === key(rev(back[i])))) return route.map((r, i) => put(r, count(back[i])));
  }
  const used = new Set(), take = (k) => { const i = old.findIndex((o, n) => !used.has(n) && key(o) === k); if (i < 0) return -1; used.add(i); return i; };
  return route.map((r) => { let i = take(key(r)); if (i < 0) i = take(key(rev(r))); return put(r, i < 0 ? null : count(old[i])); });
}

/** Where every bulb sits on the house drawing, and which color point it shows (one point per bulb).
 *  center = x of the middle of the front of the house (house.json frontCenter): Center Out and Edges In move from and to the bulb nearest it. */
export function layout(devices = [], center = null) {
  const out = {};
  for (const d of devices) {
    const n = d.bulbs, route = d.route ?? [], bulbs = [], counts = route.length ? split(route, n) : [];
    let b = 0, frontLo = Infinity, frontHi = -1;
    route.forEach(([view, x1, y1, x2, y2], r) => {
      for (let m = 0; m < counts[r]; m++, b++) {
        const g = (m + 0.5) / counts[r];
        if (view === "front") { frontLo = Math.min(frontLo, b); frontHi = Math.max(frontHi, b); }
        bulbs.push({ view, x: x1 + (x2 - x1) * g, y: y1 + (y2 - y1) * g, point: b });
      }
    });
    const front = bulbs.filter((x) => x.view === "front"), near = center === null ? null : front.reduce((a, x) => (!a || Math.abs(x.x - center) < Math.abs(a.x - center) ? x : a), null);
    if (d.type === "bulb") { const r = route[0]; out[d.id] = { n: 1, one: true, bulbs: r ? [{ view: r[0], x: r[1], y: r[2], point: 0 }] : [], mid: 0 }; continue; }
    out[d.id] = { n, bulbs, mid: near ? near.point : frontHi >= 0 ? (frontLo + frontHi) / 2 : (n - 1) / 2 };
  }
  return out;
}

const mod = (a, n) => ((a % n) + n) % n;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const mix = (a, b, f) => a.map((v, i) => v + (b[i] - v) * f);
export const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const rate = (th) => 0.3 + (th.speed / 100) * 8;
const toggleAt = (th, t) => clamp(0.5 - 0.8 * Math.cos(t * rate(th) * 0.4), 0, 1);

/** Color of one point at time t (seconds). i is the point number, n the points on the strand. solid = only the theme's own colors, full strength. */
export function pointColor(th, i, n, t, mid = (n - 1) / 2, solid = false) {
  const c = th.colors.map(rgb), k = c.length, s = t * rate(th);
  let p = i, bright = 1;
  if (th.motion === "chase" || th.motion === "wave") {
    const d = Math.abs(i - mid), L = Math.min(n, BOUNCE), tri = Math.abs(mod(s, L * 2) - L);
    p = { rtl: i + s, bounce: i + tri, "center-out": d - s, "edges-in": d + s }[th.direction] ?? i - s;
  }
  if (th.motion === "wave") bright = 0.25 + 0.75 * (0.5 + 0.5 * Math.sin(p * 0.7));
  if (th.motion === "fade") bright = 0.15 + 0.85 * (0.5 + 0.5 * Math.sin(s));
  if (th.motion === "twinkle") bright = 0.15 + 0.85 * (0.5 + 0.5 * Math.sin(s * 0.8 + i * i * 2.7)) ** 2;
  const reps = th.arrangement === "gradient" ? th.repeats ?? 1 : 1; // Gradient: how many times the colors run around the strand
  const at = (q) => {
    q += th.shift ?? 0; // Color Start: where along the strand the colors begin
    if (th.arrangement === "gradient" && !solid) { const g = mod((q / n) * k * reps, k), j = Math.floor(g) % k; return mix(c[j], c[(j + 1) % k], g - Math.floor(g)); }
    return c[mod(Math.floor((th.arrangement === "repeating" ? q / th.width : th.arrangement === "blocks" && th.block ? q / th.block : (q / n) * k * reps) + 1e-6), k)];
  };
  const q = th.motion === "wave" ? i : p;
  let col = at(q);
  if (th.motion === "toggle") { const f = toggleAt(th, t), dim = th.toggleStyle === "dim", next = at(q + (th.arrangement === "repeating" ? th.width : th.arrangement === "blocks" && th.block ? th.block : n / k / reps)); col = solid || dim ? (f < 0.5 ? col : next) : mix(col, next, f); if (dim) bright = Math.abs(1 - 2 * f); }
  if (solid) return col;
  return col.map((v) => clamp(Math.round(v * bright), 0, 255));
}

/** A single bulb: it cannot show a pattern, so it steps through the theme's colors, one at a time (Gradient blends from one to the
 *  next). Speed sets how long each color stays: about 6 seconds slow, 1 second fast. Fade, Twinkle and Wave dim it as they would a bulb on a strand. */
export function bulbColor(th, t) {
  const c = th.colors.map(rgb), k = c.length, hold = 6 - (th.speed / 100) * 5, g = t / hold, j = Math.floor(g) % k;
  const col = th.arrangement === "gradient" && k > 1 ? mix(c[j], c[(j + 1) % k], g - Math.floor(g)) : c[j];
  const s = t * rate(th), bright = th.motion === "fade" ? 0.15 + 0.85 * (0.5 + 0.5 * Math.sin(s)) : th.motion === "twinkle" ? 0.15 + 0.85 * (0.5 + 0.5 * Math.sin(s * 0.8)) ** 2 : th.motion === "wave" ? 0.25 + 0.75 * (0.5 + 0.5 * Math.sin(s * 0.7)) : 1;
  return col.map((v) => clamp(Math.round(v * bright), 0, 255));
}

/** Direction one strand moves in. A theme can give each strand its own (dirEach), e.g. two strands that start at the front door and run opposite ways. */
export const dirOf = (th, id) => (th.dirEach ? th.dirs?.[id] ?? th.direction : th.direction);
/** Motion and speed of one strand. A theme can give each strand its own (motionEach), e.g. Chase on one strand and Twinkle on another. */
export const motionOf = (th, id) => (th.motionEach ? th.motions?.[id] ?? th.motion : th.motion);
export const speedOf = (th, id) => (th.motionEach ? th.speeds?.[id] ?? th.speed : th.speed);
/** Colors, Color Width / Block Width, Repeats and Arrangement per light (2026-12-10: so one strand can have slightly different colors).
 *  Each has its own Same For All Strands / Individual Strands switch: colorsEach + colorSets, widthEach + widths and blocks,
 *  repeatsEach + repeatsBy, arrangeEach + arrangements, all keyed by light id. */
const per = (th, on, map, key, id) => (th[on] ? th[map]?.[id] ?? th[key] : th[key]);
export const colorsOf = (th, id) => per(th, "colorsEach", "colorSets", "colors", id);
export const arrangeOf = (th, id) => per(th, "arrangeEach", "arrangements", "arrangement", id);
/** Every color a theme uses, for the small color dots next to its name. */
export const allColors = (th) => (th.colorsEach ? [...new Set(th.lights.flatMap((l) => colorsOf(th, l)))] : th.colors);
const EACH = ["dirEach", "motionEach", "colorsEach", "widthEach", "repeatsEach", "arrangeEach"];
/** The theme as one light plays it (its own colors, widths, arrangement, direction, motion and speed filled in; no per-light switches left). */
export const strand = (th, id) => {
  if (!EACH.some((k) => th[k])) return th;
  return { ...th, direction: dirOf(th, id), motion: motionOf(th, id), speed: speedOf(th, id), colors: colorsOf(th, id), arrangement: arrangeOf(th, id),
    width: per(th, "widthEach", "widths", "width", id), block: per(th, "widthEach", "blocks", "block", id), repeats: per(th, "repeatsEach", "repeatsBy", "repeats", id),
    ...Object.fromEntries(EACH.map((k) => [k, false])) };
};
export const withDir = strand;
/** Color Start: each strand's colors can begin part of the way along it (0-95%), so a color sits on another side of the house.
 *  Points to move by on a strand of n. */
export const START_MAX = 95;
export const shiftFor = (th, id, n) => Math.round(((th.starts?.[id] ?? 0) / 100) * n);
/** Brightness (5-100) a theme gives one light. */
export const levelOf = (th, id) => (th.individual ? th.levels?.[id] ?? th.brightness : th.brightness);

/** Every color a theme needs at time t: { [light]: [[r,g,b]...] } for the lights it uses that are in the layout. */
export function frame(th, t, lay) {
  const out = {};
  for (const id of th.lights) {
    if (!lay[id]) continue;
    const { n, mid, one } = lay[id], own = { ...strand(th, id), shift: shiftFor(th, id, n) };
    if (one) { out[id] = [bulbColor(own, t)]; continue; }
    out[id] = Array.from({ length: n }, (_, i) => pointColor(own, i, n, t, mid));
  }
  return out;
}

const HEX = /^#[0-9a-f]{6}$/i;
const text = (v, what, max = 60) => {
  const s = typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
  if (!s) throw new Error(`${what} is missing.`);
  if (s.length > max) throw new Error(`${what} is too long.`);
  return s;
};
const oneOf = (v, list, what) => { if (!list.includes(v)) throw new Error(`${what} is not valid.`); return v; };
const num = (v, lo, hi, what) => { if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`${what} is not valid.`); return clamp(Math.round(v), lo, hi); };
const hex = (v) => { if (typeof v !== "string" || !HEX.test(v)) throw new Error("A color is not valid."); return v.toLowerCase(); };

/** Check a theme from the browser and return a clean copy with only known fields. ids: the lights in the app.
 *  With no lights yet a theme may use none; the first light added joins it. Throws a message meant for the person using the app. */
export function cleanTheme(x, ids = []) {
  if (!x || typeof x !== "object") throw new Error("Theme is missing.");
  if (!Array.isArray(x.colors) || x.colors.length < 1 || x.colors.length > 8) throw new Error("Pick 1 to 8 colors.");
  if (!Array.isArray(x.lights)) throw new Error("Pick at least one light.");
  const lights = ids.filter((l) => x.lights.includes(l));
  if (ids.length && !lights.length) throw new Error("Pick at least one light.");
  const colors = x.colors.map(hex), brightness = num(x.brightness, 5, 100, "Brightness"), direction = oneOf(x.direction, DIRECTIONS, "Direction");
  const motion = oneOf(x.motion, MOTIONS, "Motion"), speed = num(x.speed, 0, 100, "Speed"), motionEach = x.motionEach === true && lights.length > 1;
  const arrangement = oneOf(x.arrangement, ARRANGEMENTS, "Arrangement"), width = num(x.width, 1, 5, "Color width"), block = x.block ? num(x.block, 2, BLOCK_MAX, "Block width") : 0, repeats = num(x.repeats ?? 1, 1, 8, "Repeats");
  const levels = {}, dirs = {}, motions = {}, speeds = {}, starts = {}, colorSets = {}, widths = {}, blocks = {}, repeatsBy = {}, arrangements = {};
  for (const l of lights) {
    levels[l] = num(x.levels?.[l] ?? brightness, 5, 100, "Brightness"); dirs[l] = oneOf(x.dirs?.[l] ?? direction, DIRECTIONS, "Direction");
    motions[l] = oneOf(x.motions?.[l] ?? motion, MOTIONS, "Motion"); speeds[l] = num(x.speeds?.[l] ?? speed, 0, 100, "Speed");
    starts[l] = num(x.starts?.[l] ?? 0, 0, START_MAX, "Color start");
    const cs = x.colorSets?.[l]; if (cs !== undefined && (!Array.isArray(cs) || cs.length < 1 || cs.length > 8)) throw new Error("Pick 1 to 8 colors for each strand.");
    colorSets[l] = cs === undefined ? colors : cs.map(hex); widths[l] = num(x.widths?.[l] ?? width, 1, 5, "Color width");
    const bk = x.blocks?.[l] ?? block; blocks[l] = bk ? num(bk, 2, BLOCK_MAX, "Block width") : 0;
    repeatsBy[l] = num(x.repeatsBy?.[l] ?? repeats, 1, 8, "Repeats"); arrangements[l] = oneOf(x.arrangements?.[l] ?? arrangement, ARRANGEMENTS, "Arrangement");
  }
  const two = lights.length > 1;
  return {
    name: text(x.name, "Name"), category: text(x.category, "Category"), favorite: x.favorite === true, colors,
    motion, speed, direction, arrangement, width, block, repeats, lights,
    toggleStyle: oneOf(x.toggleStyle ?? "blend", ["blend", "dim"], "Color change"),
    individual: x.individual === true, brightness, levels,
    // Individual Strands for motion: each strand its own motion and speed; directions are then per strand too.
    motionEach, motions, speeds,
    dirEach: (x.dirEach === true || motionEach) && lights.length > 1, dirs, starts,
    // Individual Strands for colors, widths, repeats and arrangement (2026-12-10). Off = every light uses the theme's own value.
    colorsEach: x.colorsEach === true && two, colorSets, widthEach: x.widthEach === true && two, widths, blocks,
    repeatsEach: x.repeatsEach === true && two, repeatsBy, arrangeEach: x.arrangeEach === true && two, arrangements,
  };
}
