// Remembers when a light stopped responding. Only lights in use are judged: an idle light is never asked anything.
import { existsSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { writeJson } from "./file.mjs";

const DELAY_MS = 30000, KEEP_MS = 30 * 86400000, MAX = 200; // a shorter hiccup is not an outage

export class Outages {
  #file; #now; #list = []; #first = {}; #bad = {}; #using = [];
  constructor({ file, now = () => Date.now() } = {}) {
    this.#file = file; this.#now = now;
    if (file && existsSync(file)) {
      try { const x = JSON.parse(readFileSync(file, "utf8")); if (Array.isArray(x)) this.#list = x.filter((o) => typeof o?.light === "string" && Number.isFinite(o.since)); } catch { /* a damaged history must not stop the lights */ }
      for (const o of this.#list) if (!o.until) this.#bad[o.light] = now();
    }
  }
  #save() { if (this.#file) try { writeJson(this.#file, this.#list); } catch (e) { console.error("Could not save the outages:", e.message); } }
  #open(l) { return this.#list.find((o) => o.light === l && !o.until); }
  /** lights: { [light]: { error, answered } }, answered = when it last did what it was told. using = lights in use now. */
  update(lights, using) {
    const now = this.#now(); this.#using = using;
    let save = false;
    for (const l of Object.keys(lights)) {
      const x = lights[l], o = this.#open(l);
      if (!x) continue;
      if (x.error && using.includes(l)) {
        this.#first[l] ??= now; this.#bad[l] = now;
        if (!o && now - this.#first[l] >= DELAY_MS) { this.#list.push({ id: randomUUID(), light: l, since: this.#first[l], until: null, dismissed: false }); save = true; }
      } else {
        delete this.#first[l];
        if (o && x.answered >= this.#bad[l]) { o.until = now; save = true; }
      }
    }
    const keep = this.#list.filter((o) => !o.until || now - o.until < KEEP_MS).slice(-MAX);
    if (keep.length !== this.#list.length) { this.#list = keep; save = true; }
    if (save) this.#save();
  }
  /** What the banner shows: stays until the light answers or it is dismissed. active: the app is still trying. */
  alerts() { return this.#list.filter((o) => !o.until && !o.dismissed).map((o) => ({ light: o.light, since: o.since, active: this.#using.includes(o.light) })); }
  history() { return structuredClone(this.#list).reverse(); }
  /** Settings > Clear List: drops the lights that answered again. One still not responding stays listed. */
  clear() { this.#list = this.#list.filter((o) => !o.until); this.#save(); }
  dismiss() { for (const o of this.#list) if (!o.until) o.dismissed = true; this.#save(); }
}
