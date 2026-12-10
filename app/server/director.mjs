// Decides what every light shows: the schedule, plus changes made by hand.
// A change by hand lasts until that light's current schedule ends. With nothing scheduled it lasts until that light's next schedule starts.
import { existsSync, readFileSync } from "node:fs";
import { levelOf } from "../shared/engine.js";
import { addDays, entries, entry, findSchedule, playing, span } from "../shared/schedule.js";
import { writeJson } from "./file.mjs";

const two = (n) => String(n).padStart(2, "0");
export const local = (ms) => { const d = new Date(ms); return { date: `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`, minute: d.getHours() * 60 + d.getMinutes() }; };
export const TRIAL = "trial"; // the unsaved theme being tried from the editor
const keyOf = (p) => (p ? p.schedule + " " + p.night : "none");

export class Director {
  #store; #player; #now; #file; #hand = {}; #last = null; #timer = null; #saved = ""; #day = ""; #plan = {}; #trial = null; #before = null; #outages; #history;
  /** file: where hand changes are kept, so a restart does not lose them. */
  constructor(store, player, { now = () => Date.now(), file, outages, history } = {}) {
    this.#outages = outages; this.#history = history;
    this.#store = store; this.#player = player; this.#now = now; this.#file = file;
    if (file && existsSync(file)) {
      try { // losing a temporary change is fine; refusing to start the lights is not
        const x = JSON.parse(readFileSync(file, "utf8"));
        for (const l of this.#ids()) { const h = x.hand?.[l]; if (h && typeof h.key === "string") this.#hand[l] = { key: h.key, ...(typeof h.on === "boolean" && { on: h.on }), ...(typeof h.theme === "string" && { theme: h.theme }), ...(Number.isFinite(h.level) && { level: h.level }) }; }
        if (typeof x.last === "string") this.#last = x.last;
        player.own(Array.isArray(x.ours) ? x.ours : []);
      } catch { /* start clean */ }
    }
  }
  #ids() { return this.#store.ids(); }
  run() { this.tick(); this.#timer ??= setInterval(() => this.tick(), 1000); this.#player.run(); }
  close() { clearInterval(this.#timer); this.#timer = null; this.#player.close(); }
  #theme(id) { return id === TRIAL ? this.#trial : this.#store.data.themes.find((t) => t.id === id); }
  /** Work out every light and hand it to the player. */
  tick(opt) {
    const { date, minute } = local(this.#now());
    if (date !== this.#day) { this.#day = date; try { this.#store.daily(); } catch (e) { console.error("Daily job failed:", e.message); } }
    const plan = (this.#plan = playing(this.#store.data, date, minute)), map = {}, ids = this.#ids();
    for (const l of Object.keys(this.#hand)) if (!ids.includes(l)) delete this.#hand[l]; // a removed light
    for (const l of ids) {
      const h = this.#hand[l];
      if (h && (h.key !== keyOf(plan[l]) || (h.theme && !this.#theme(h.theme)))) delete this.#hand[l];
      const x = this.#hand[l] ?? {}, theme = this.#theme(x.theme ?? plan[l]?.theme);
      if (theme && theme.lights.includes(l) && x.on !== false) { map[l] = { theme, level: x.level ?? levelOf(theme, l) }; }
    }
    this.#record(map, plan);
    this.#player.assign(map, opt); this.#player.tick(); this.#outages?.update(this.#player.status().lights, this.#player.ours); this.#keep();
    return map;
  }
  /** Tell the play history what is on now, grouped by theme and by where it came from. Try It is not kept. */
  #record(map, plan) {
    if (!this.#history) return;
    const data = this.#store.data, groups = new Map();
    for (const l of this.#ids()) {
      const m = map[l]; if (!m || m.theme.id === TRIAL) continue;
      const p = plan[l], by = this.#hand[l]?.theme || !p ? "hand" : "schedule", s = by === "schedule" ? findSchedule(data, p.schedule, p.night) : null;
      const pl = s && p.next !== undefined ? entry(data, p.night, s).playlist : null;
      const k = [m.theme.id, by, s?.id ?? "", pl?.id ?? ""].join("|");
      if (!groups.has(k)) groups.set(k, { theme: m.theme.id, name: m.theme.name, lights: [], by, ...(s && { schedule: s.name }), ...(pl && { playlist: pl.id, plName: pl.name }), night: p?.night });
      groups.get(k).lights.push(l);
    }
    try { this.#history.note([...groups.values()]); } catch (e) { console.error("Play history:", e.message); }
  }
  #keep() {
    if (!this.#file) return;
    const x = { hand: this.#hand, last: this.#last, ours: this.#player.ours }, s = JSON.stringify(x);
    if (s === this.#saved) return;
    try { writeJson(this.#file, x); this.#saved = s; } catch (e) { console.error("Could not save the hand changes:", e.message); }
  }
  #change(l, x) { this.tick(); this.#hand[l] = { ...(this.#hand[l] ?? { key: keyOf(this.#plan[l]) }), ...x }; if (x.on === false) this.#player.own([l]); }
  /** Play a theme now, on its own lights. The others go off. */
  playTheme(id) {
    const t = this.#theme(id);
    if (!t) throw new Error("That theme no longer exists.");
    if (!this.#ids().length) throw new Error("Add a light in Settings > Devices first.");
    this.tick(); this.#trial = null; this.#before = null; this.#last = id;
    this.#show(t, id);
  }
  #show(t, id) {
    this.#hand = {};
    const ids = this.#ids();
    for (const l of ids) this.#hand[l] = { key: keyOf(this.#plan[l]), ...(t.lights.includes(l) ? { on: true, theme: id } : { on: false }) };
    this.tick({ restart: true });
    this.#player.own(ids.filter((l) => !t.lights.includes(l))); this.#player.tick();
  }
  /** Try It: play a theme that is not saved. Ending the try puts back what was there before. */
  tryTheme(t) {
    this.tick(); this.#before ??= structuredClone(this.#hand);
    this.#trial = { ...structuredClone(t), id: TRIAL }; this.#show(t, TRIAL);
  }
  /** savedAs: the theme was saved, so it keeps playing under its own name. */
  endTry(savedAs) {
    if (!this.#trial) return;
    const was = this.#hand, own = Object.values(was).some((h) => h.theme === TRIAL);
    if (own && savedAs) { for (const h of Object.values(was)) if (h.theme === TRIAL) h.theme = savedAs; this.#last = savedAs; }
    else if (own) this.#hand = this.#before ?? {};
    this.#trial = null; this.#before = null; this.tick();
    if (own && !savedAs) { this.#player.own(Object.keys(was)); this.#player.tick(); }
  }
  /** Real-time change to one light. The saved theme is never touched. */
  setLight(l, { on, brightness } = {}) {
    if (!this.#ids().includes(l)) throw new Error("Unknown light.");
    if (brightness !== undefined) { if (!Number.isFinite(brightness)) throw new Error("Brightness is not valid."); this.#change(l, { level: Math.min(100, Math.max(5, Math.round(brightness))) }); }
    if (on === true) this.#on([l]);
    if (on === false) this.#change(l, { on: false });
    this.tick();
  }
  /** Lights with nothing of their own join what the others are playing (a theme that uses them). */
  #on(list) {
    const map = this.tick(), ids = this.#ids(), all = this.#store.data.themes;
    const usable = (id, l) => this.#theme(id)?.lights.includes(l);
    for (const l of list) {
      const own = this.#hand[l]?.theme ?? this.#plan[l]?.theme;
      const shared = [...ids.map((x) => map[x]?.theme.id), ...ids.map((x) => this.#plan[x]?.theme), this.#last].find((id) => id && usable(id, l)) ?? all.find((t) => t.lights.includes(l))?.id;
      this.#change(l, { on: true, ...(!own && shared && { theme: shared }) });
    }
  }
  /** Home's power button. On brings back what was playing. */
  power(on) {
    const ids = this.#ids();
    if (!on) { for (const l of ids) this.#change(l, { on: false }); this.tick(); return; }
    if (!ids.length) throw new Error("Add a light in Settings > Devices first.");
    const list = ids.filter((l) => this.#hand[l]?.theme || this.#plan[l]);
    if (list.length) { for (const l of list) this.#change(l, { on: true }); }
    else { const t = this.#theme(this.#last) ?? this.#store.data.themes[0]; if (!t) throw new Error("Make a theme first."); this.playTheme(t.id); }
    this.tick();
  }
  /** All On leaves out a light no theme uses. Its own switch still works. */
  allOn() { this.#on(this.#ids().filter((l) => this.#store.data.themes.some((t) => t.lights.includes(l)))); this.tick(); }
  resume() { this.#hand = {}; this.#trial = null; this.#before = null; this.tick({ restart: true }); }
  /** Why a theme cannot be deleted right now, if it cannot. */
  inUse(id) {
    if (Object.values(this.tick()).some((x) => x.theme.id === id)) return "It is playing right now. Play a different theme or turn the lights off first.";
    return Object.values(this.#plan).some((p) => p.theme === id) ? "It is on tonight's schedule." : null;
  }
  status() {
    const map = this.tick(), p = this.#player.status(), { date, minute } = local(this.#now()), lights = {}, ids = this.#ids();
    const linked = new Set(this.#store.data.devices.filter((d) => d.driver).map((d) => d.id)); // a light not connected yet is never on
    for (const l of ids) lights[l] = { on: linked.has(l) && !!map[l], connected: linked.has(l), theme: linked.has(l) ? map[l]?.theme.id ?? null : null, brightness: map[l]?.level ?? this.#hand[l]?.level ?? null, error: p.lights[l]?.error ?? null, changed: !!this.#hand[l], until: this.#plan[l]?.until ?? null };
    let next = null;
    for (const k of [0, 1]) for (const e of entries(this.#store.data, addDays(date, k))) { const a = span(e.schedule)[0] + k * 1440 - minute; if (!e.skip && (e.theme || e.playlist) && a > 0 && (next === null || a < next)) next = a; }
    return { date, minute, lights, alerts: this.#outages?.alerts() ?? [], trial: this.#trial, changed: ids.some((l) => this.#hand[l]), next };
  }
}
