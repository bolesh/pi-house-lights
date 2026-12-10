// What really played, kept per night so past days on the Calendar can show it.
// history.json: { days: { "2026-12-06": [ { a, b, theme, name, lights, by, schedule, playlist, plName } ] }, upto }
// a / b = start and end (ms). b is null while it is still playing. by = "schedule" or "hand". A night runs from 6 AM to 6 AM, so a schedule past midnight stays on its night.
import { existsSync, readFileSync } from "node:fs";
import { writeJson } from "./file.mjs";
import { addDays } from "../shared/schedule.js";

const SAVE_MS = 60 * 1000, KEEP_DAYS = 400, MORNING = 6 * 60;
const two = (n) => String(n).padStart(2, "0");
/** The night a time belongs to when no schedule says: before 6 AM is still the night before. */
export function nightOf(ms) {
  const d = new Date(ms), date = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  return d.getHours() * 60 + d.getMinutes() < MORNING ? addDays(date, -1) : date;
}
const keyOf = (x) => [x.theme, x.by, x.schedule ?? "", x.playlist ?? "", x.lights.join(",")].join("|");

export class History {
  #file; #now; #data = { days: {}, upto: null }; #open = new Map(); #saved = 0; #dirty = false;
  constructor(file, { now = () => Date.now() } = {}) {
    this.#file = file; this.#now = now;
    if (file && existsSync(file)) {
      try {
        const x = JSON.parse(readFileSync(file, "utf8"));
        if (x && typeof x.days === "object") this.#data = { days: x.days, upto: x.upto ?? null };
      } catch { /* start a new history rather than stop the lights */ }
    }
    // Anything still open was cut off by a stop or restart: it ended when last seen.
    for (const list of Object.values(this.#data.days)) for (const s of list) if (s.b === null) { s.b = Math.max(s.a, this.#data.upto ?? s.a); this.#dirty = true; }
  }
  /** Called every second with what is playing now: [{ theme, name, lights, by, schedule, playlist, plName, night }]. */
  note(now) {
    const t = this.#now(), seen = new Set();
    for (const x of now) {
      const k = keyOf(x); seen.add(k);
      if (this.#open.has(k)) continue;
      const night = x.night ?? nightOf(t), seg = { a: t, b: null, theme: x.theme, name: x.name, lights: x.lights, by: x.by, ...(x.schedule && { schedule: x.schedule }), ...(x.playlist && { playlist: x.playlist, plName: x.plName }) };
      (this.#data.days[night] ??= []).push(seg); this.#open.set(k, seg); this.#dirty = true;
    }
    for (const [k, seg] of this.#open) if (!seen.has(k)) { seg.b = t; this.#open.delete(k); this.#dirty = true; }
    if (this.#dirty || (this.#open.size && t - this.#saved >= SAVE_MS)) this.#save(t);
  }
  #save(t) {
    this.#data.upto = t;
    const cut = addDays(nightOf(t), -KEEP_DAYS);
    for (const d of Object.keys(this.#data.days)) if (d < cut) delete this.#data.days[d];
    if (this.#file) { try { writeJson(this.#file, this.#data); } catch (e) { console.error("Could not save the play history:", e.message); return; } }
    this.#saved = t; this.#dirty = false;
  }
  /** Nights from..to (inclusive). Open entries end at "now" for the page. */
  days(from, to) {
    const out = {}, t = this.#now();
    for (const [d, list] of Object.entries(this.#data.days)) if (d >= from && d <= to) out[d] = list.map((s) => (s.b === null ? { ...s, b: t, now: true } : s));
    return out;
  }
  /** Add rebuilt nights (from the schedule) for days before the history started. Never overwrites a night already recorded. */
  fill(days) { for (const [d, list] of Object.entries(days)) if (!this.#data.days[d]) { this.#data.days[d] = list; this.#dirty = true; } this.#save(this.#now()); }
}
