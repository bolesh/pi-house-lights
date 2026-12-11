// Add A Light test kit: shows test patterns on ONE light while the person using the app watches it and answers.
// The app lets go of that light during a test (player.pause) and takes it back afterwards. Answers are saved per light,
// so they can be copied for an AI that helps teach the app a new kind of light.
import { existsSync, readFileSync } from "node:fs";
import { writeJson } from "./file.mjs";

const R = [255, 0, 0], B = [0, 60, 255], G = [0, 255, 0], W = [255, 255, 255], K = [0, 0, 0];
const MAX_POINTS = 120, LIMIT_MS = 10 * 60000, LONG_MS = 60 * 60000, FRAME_MS = 120;
/** The tests, in order. Each answer the page sends must name one of these. */
export const TESTS = ["basics", "scenes", "sections", "detail", "count", "ends", "motion", "long", "place", "pair"];
/** Tests that light single bulbs or sections: not for lights that show one color at a time. */
const PER_BULB = new Set(["section", "points", "groups", "first", "last", "pair-first", "pair-last"]);
export const PATTERNS = ["on", "off", "dim", "bright", "color", "scene", "section", "points", "groups", "first", "last", "motion", "long", "pair-first", "pair-last"];

const clean = (v, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : typeof v === "number" && Number.isFinite(v) ? v : typeof v === "boolean" ? v : null);

export class TestKit {
  #player; #driver; #device; #file; #log; #now; #results = {}; #run = null; #timer = null; #stopAt = null; #inflight = null;
  /** driver(id) and device(id) give the light's driver and its saved settings (bulbs). file: where answers are kept. */
  constructor({ player, driver, device, file, log = () => {}, now = () => Date.now() }) {
    this.#player = player; this.#driver = driver; this.#device = device; this.#file = file; this.#log = log; this.#now = now;
    if (file && existsSync(file)) try { const x = JSON.parse(readFileSync(file, "utf8")); if (x && typeof x === "object") this.#results = x; } catch { /* damaged answers must not stop the app */ }
  }
  /** What is showing now, for the page: { light, pattern, until, preview: ["#rrggbb", ...] } or null. */
  status() { return this.#run && { light: this.#run.light, with: this.#run.with ?? null, pattern: this.#run.pattern, n: this.#run.n ?? null, until: this.#run.until, preview: this.#run.preview }; }
  results(id) { return structuredClone(id ? this.#results[id] ?? {} : this.#results); }

  /** Show one pattern on a light. opt: { n (points), code (scene), section (1-15), color "#rrggbb" }. */
  async show(id, pattern, opt = {}) {
    const d = this.#driver(id), dev = this.#device(id);
    if (!dev) throw new Error("That light is not in Settings > Devices.");
    if (!d) throw new Error("Connect this light first: Settings > Devices > Connect.");
    if (!PATTERNS.includes(pattern)) throw new Error("Unknown test.");
    // Two strands (pair-first / pair-last): both show at once, to check where they start and where they meet.
    const two = pattern.startsWith("pair-"), w = two ? opt.with : null, d2 = w && this.#driver(w), dev2 = w && this.#device(w);
    if (two && (!d2 || !dev2 || w === id)) throw new Error("Pick the other strand.");
    if ((dev.type === "bulb" || dev2?.type === "bulb") && (PER_BULB.has(pattern) || pattern === "motion")) throw new Error("This test is for strands, not single bulbs.");
    if ((d.oneColor || d2?.oneColor) && PER_BULB.has(pattern)) throw new Error("This kind of light shows one color for the whole strand, so this test does not apply. Answer No and go on.");
    if (this.#run && (this.#run.light !== id || (this.#run.with ?? null) !== w)) await this.stop();
    this.#halt();
    if (!this.#run) await this.#player.pause(two ? [id, w] : [id]);
    const until = this.#now() + (pattern === "long" ? LONG_MS : LIMIT_MS);
    this.#run = { light: id, pattern, until, preview: [], ...(w && { with: w }) };
    clearTimeout(this.#stopAt); this.#stopAt = setTimeout(() => this.stop().catch(() => {}), until - this.#now()); this.#stopAt.unref?.();
    const bulbs = dev.bulbs, every = (f, n = bulbs) => Array.from({ length: n }, (_, i) => f(i));
    // paint: one color per point. A driver that takes any number of points gets them as they are (that is the test);
    // any other driver gets one color per bulb, spread the way such a light would spread them.
    const paint = async (pts) => {
      this.#run.preview = (d.setPoints ? pts : every((i) => pts[Math.floor((i * pts.length) / bulbs)])).slice(0, MAX_POINTS).map(hex);
      if (d.setPoints) await d.setPoints(pts); else await d.setColors(every((i) => pts[Math.floor((i * pts.length) / bulbs)]));
    };
    const on = () => d.setPower(true);
    switch (pattern) {
      case "on": await d.setPower(true); this.#run.preview = every(() => "#fff1d6"); break;
      case "off": await d.setPower(false); this.#run.preview = every(() => "#000000"); break;
      case "dim": await on(); await paint(every(() => W)); await d.setBrightness(15); break;
      case "bright": await on(); await paint(every(() => W)); await d.setBrightness(100); break;
      case "color": { const c = rgbOf(opt.color) ?? R; await on(); await d.setBrightness(100); await paint(every(() => c)); break; }
      case "scene": {
        if (!d.scene) throw new Error("This kind of light has no built-in scenes the app knows about. Answer No and go on.");
        await on(); await d.scene(Number.isInteger(opt.code) ? opt.code : 22); this.#run.preview = []; break;
      }
      case "section": {
        const k = Math.min(15, Math.max(1, Math.round(opt.section ?? 1)));
        await on(); await d.setBrightness(100);
        if (d.section) { await d.section(k, G); this.#run.preview = []; } else await paint(every((i) => (Math.floor((i * 15) / bulbs) === k - 1 ? G : K)));
        this.#run.section = k; break;
      }
      case "points": {
        const n = Math.min(MAX_POINTS, Math.max(2, Math.round(opt.n ?? 20)));
        await on(); await d.setBrightness(100); await paint(every((i) => (i % 2 ? B : R), n)); this.#run.n = n; break;
      }
      case "groups": await on(); await d.setBrightness(100); await paint(every((i) => (Math.floor(i / 5) % 2 ? B : R), d.setPoints ? MAX_POINTS : bulbs)); break;
      case "first": await on(); await d.setBrightness(100); await paint(every((i) => (i < 5 ? G : K), d.setPoints ? MAX_POINTS : bulbs)); break;
      case "last": await on(); await d.setBrightness(100); await paint(every((i) => (i === bulbs - 1 ? W : K), d.setPoints ? Math.max(bulbs, 1) : bulbs)); break;
      case "pair-first": case "pair-last": {
        const first = pattern === "pair-first", own = (dd, n) => Array.from({ length: n }, (_, i) => ((first ? i < 5 : i >= n - 5) ? G : K));
        await on(); await d2.setPower(true); await d.setBrightness(100); await d2.setBrightness(100);
        await d.setColors(own(d, bulbs)); await d2.setColors(own(d2, dev2.bulbs)); this.#run.preview = own(d, bulbs).map(hex); break;
      }
      case "motion": case "long": {
        await on(); await d.setBrightness(100);
        const slow = pattern === "long", n = bulbs;
        let k = 0, busy = false;
        const run = this.#run;
        const frame = async () => {
          if (busy || this.#run !== run) return; busy = true;
          const job = paint(every((i) => [R, W, G][Math.floor((i + k) / 3) % 3], n)); this.#inflight = job.catch(() => {});
          try { await job; k++; } catch (e) { if (this.#run === run) run.error = e.message; } busy = false;
        };
        await frame(); this.#timer = setInterval(frame, slow ? 1000 : FRAME_MS); this.#timer.unref?.(); break;
      }
    }
    this.#log(`Test: ${pattern} on ${id}`);
    return this.status();
  }
  #halt() { clearInterval(this.#timer); this.#timer = null; }
  /** Stop the test; the light goes back to what it should be showing, or off. */
  async stop() {
    this.#halt(); clearTimeout(this.#stopAt);
    await this.#inflight; this.#inflight = null; // DEV-001: a frame already on its way finishes before the light is let go
    if (!this.#run) return null;
    this.#run = null; this.#player.unpause();
    return null;
  }
  /** DEV-001: these lights' connection or type is about to change: a test on any of them (either light of a two-strand test) stops first,
   *  so it never writes to a driver that is being replaced. */
  async release(ids) { if (this.#run && ids.some((id) => id === this.#run.light || id === this.#run.with)) await this.stop(); }
  /** Save one answer: test is one of TESTS, key a short name ("on", "cover-40", "where"), value text, a number or yes/no. */
  answer(id, test, key, value) {
    if (!this.#device(id)) throw new Error("That light is not in Settings > Devices.");
    if (!TESTS.includes(test)) throw new Error("Unknown test.");
    if (typeof key !== "string" || !/^[a-z0-9-]{1,30}$/.test(key)) throw new Error("Unknown answer.");
    const v = clean(value);
    const r = (this.#results[id] ??= {}), t = (r[test] ??= {});
    if (v === null || v === "") delete t[key]; else t[key] = v;
    t.at = this.#now();
    this.#save(); return this.results(id);
  }
  /** Start over for one light, or forget a light that was removed. */
  clear(id) { delete this.#results[id]; this.#save(); }
  #save() { if (this.#file) try { writeJson(this.#file, this.#results); } catch (e) { this.#log("Could not save test answers: " + e.message); } }
}
const hex = (c) => "#" + c.map((v) => v.toString(16).padStart(2, "0")).join("");
const rgbOf = (s) => (typeof s === "string" && /^#[0-9a-f]{6}$/i.test(s) ? [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16)) : null);
