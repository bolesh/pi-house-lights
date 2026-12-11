// Sends each light what it should show. Every light can have its own theme. Drivers are injected: pretend lights in tests, real ones on the Pi.
// Driver: { setPower(on), setBrightness(1-100), setColors(colors) }, each async; colors is a list of [r,g,b], one per bulb.
import { frame, layout, levelOf } from "../shared/engine.js";

const FRAME_MS = 120;      // tested on a Govee Pro Outdoor strand
const RETRY_MS = 5000, TRIES = 12, SLOW_MS = 60000,  HANG_MS = 10000;
const limit = (job) => { let t; return Promise.race([job, new Promise((_, no) => { t = setTimeout(() => no(new Error("not responding")), HANG_MS); t.unref?.(); })]).finally(() => clearTimeout(t)); };
const fresh = () => ({ busy: false, lastSent: -Infinity, answered: -Infinity, retryAt: 0, sent: null, power: null, level: null, error: null, fails: 0, gen: 0, ours: false });

export class Player {
  #drivers = {}; #now; #log; #center; #lay = {}; #state = {}; #timer = null; #want = {}; #starts = new Map(); #paused = new Set(); #held = new Set();
  /** devices: the saved lights (for where their bulbs are); drivers: { [id]: driver }. */
  constructor(drivers = {}, { now = () => Date.now(), devices = [], log = () => {}, center = null } = {}) {
    this.#now = now; this.#log = log; this.#center = center; this.setLights(devices, drivers);
  }
  /** A new house drawing: frontCenter (the middle of the front, for Center Out and Edges In) may have moved. */
  setCenter(center, devices) { this.#center = center; this.#lay = layout(devices, center); }
  /** Lights were added, changed or removed. A light that is new or has a new driver starts over. */
  setLights(devices, drivers) {
    this.#lay = layout(devices, this.#center);
    for (const id of Object.keys(this.#state)) if (!drivers[id]) { delete this.#state[id]; delete this.#want[id]; this.#paused.delete(id); }
    for (const [id, d] of Object.entries(drivers)) if (!this.#state[id] || this.#drivers[id] !== d) this.#state[id] = { ...fresh(), ours: this.#state[id]?.ours ?? false };
    this.#drivers = drivers;
  }
  status() {
    const lights = {};
    for (const [id, s] of Object.entries(this.#state)) lights[id] = { on: !!this.#want[id], brightness: this.#want[id]?.level ?? null, error: s.error, answered: s.answered };
    return { lights };
  }
  /** Lights this app has turned on and not confirmed off. */
  get ours() { return Object.keys(this.#state).filter((id) => this.#state[id].ours); }
  /** Make sure these are really off unless something is playing on them: after a restart, or when Off is tapped. */
  own(ids) { for (const id of ids) { const s = this.#state[id]; if (s) { s.ours = true; s.retryAt = 0; if (!this.#want[id]) s.power = null; } } }
  /** Let go of these lights, so a test can drive them. Waits for anything already on its way. */
  async pause(ids) {
    for (const id of ids) { this.#paused.add(id); this.#state[id].ours = true; }
    for (let i = 0; i < 1200 && ids.some((id) => this.#state[id]?.busy); i++) await new Promise((r) => setTimeout(r, 10));
  }
  /** DEV-001: replace these lights' drivers safely. Nothing new is sent to them, anything already on its way finishes, and only then
   *  make() runs (it closes the old drivers and makes the new ones: { devices, drivers }). Playback then goes on with the new drivers. */
  async replace(ids, make) {
    for (const id of ids) this.#held.add(id);
    try {
      for (let i = 0; i < 1200 && ids.some((id) => this.#state[id]?.busy); i++) await new Promise((r) => setTimeout(r, 10));
      const { devices, drivers } = await make();
      this.setLights(devices, drivers);
    } finally { for (const id of ids) this.#held.delete(id); }
  }
  /** Take them back: each gets what it should be showing, or Off. */
  unpause() {
    for (const id of this.#paused) { const s = this.#state[id]; if (!s) continue; s.ours = true; s.power = null; s.level = null; s.sent = null; s.retryAt = 0; s.gen++; }
    this.#paused.clear();
  }
  /** The whole picture: { [light]: { theme, level } }. A light left out is off. Lights on the same theme run in step. */
  assign(map, { restart = false } = {}) {
    const keep = new Map();
    for (const [id, s] of Object.entries(this.#state)) {
      const w = map[id], old = this.#want[id];
      if (!w) { if (old) { s.retryAt = 0; s.gen++; } delete this.#want[id]; continue; }
      const key = w.theme.id ?? w.theme.name, body = JSON.stringify(w.theme);
      if (!keep.has(key)) keep.set(key, restart ? this.#now() : this.#starts.get(key) ?? this.#now());
      if (!old || old.key !== key || old.body !== body || old.level !== w.level || restart) { s.retryAt = 0; s.gen++; s.sent = null; }
      this.#want[id] = { theme: w.theme, level: Math.min(100, Math.max(1, Math.round(w.level))), key, body };
      s.ours = true;
    }
    this.#starts = keep;
  }
  /** One theme on its own lights. */
  play(theme) { const t = structuredClone(theme); this.assign(Object.fromEntries(t.lights.map((l) => [l, { theme: t, level: levelOf(t, l) }])), { restart: true }); this.tick(); }
  stop() { this.assign({}); this.tick(); }
  run() { this.#timer ??= setInterval(() => this.tick(), FRAME_MS); }
  close() { clearInterval(this.#timer); this.#timer = null; }
  /** Start any sends that are due. Each light works alone, so one that stops answering cannot hold up the others. */
  tick() {
    const now = this.#now(), colorsFor = {}, sets = new Map();
    for (const [id, w] of Object.entries(this.#want)) { const k = w.key + w.body; sets.set(k, [...(sets.get(k) ?? []), id]); }
    for (const ids of sets.values()) { const w = this.#want[ids[0]]; Object.assign(colorsFor, frame({ ...w.theme, lights: ids }, (now - this.#starts.get(w.key)) / 1000, this.#lay)); }
    for (const [id, s] of Object.entries(this.#state)) {
      if (s.busy || now < s.retryAt || this.#paused.has(id) || this.#held.has(id)) continue;
      const w = this.#want[id], on = !!w && !!colorsFor[id];
      if (!on && (s.power === false || !s.ours)) continue; // never touch a light we have not used
      const colors = on ? colorsFor[id] : null, key = on ? JSON.stringify(colors) : null;
      const setup = s.power !== on || (on && s.level !== w.level);
      if (!setup && now - s.lastSent < FRAME_MS - 10) continue;
      s.busy = true;
      this.#send(id, s, on, w?.level, colors, key, now, s.gen);
    }
  }
  #lost(s, why) {
    s.error = why; s.retryAt = this.#now() + (++s.fails > TRIES ? SLOW_MS : RETRY_MS);
    s.power = null; s.level = null; s.sent = null; // unknown state, so send everything again
  }
  async #send(id, s, on, level, colors, key, now, gen) {
    const d = this.#drivers[id];
    try {
      if (s.power !== on) { await limit(d.setPower(on)); s.power = on; if (!on && !this.#want[id]) s.ours = false; }
      if (on) {
        if (s.level !== level) { await limit(d.setBrightness(level)); s.level = level; }
        await limit(d.setColors(colors));
        if (gen === s.gen) s.sent = key;
      }
      s.lastSent = now; s.answered = this.#now(); s.error = null; s.fails = 0;
    } catch (e) {
      this.#lost(s, String(e?.message ?? e).slice(0, 200));
    } finally { s.busy = false; }
  }
}
