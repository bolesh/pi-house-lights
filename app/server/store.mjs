// Saves app data as one JSON file. Writes go to a temp file first, so a power cut cannot leave half a file.
import { mkdirSync, readFileSync, existsSync, readdirSync, rmSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { cleanTheme, lightIds, MAX_BULBS } from "../shared/engine.js";
import { KINDS, TYPES, cleanKind } from "../shared/kinds.js";
import { AHEAD, addDays, cleanName, cleanPlaylist, cleanSchedule, clash, draw, fillNights, findSchedule, isDate } from "../shared/schedule.js";
import { HOLIDAYS, allEvents, cleanEvent, holidayDefaults, setPlace } from "../shared/holidays.js";
import { writeJson } from "./file.mjs";

const DAY = 86400000;
const COLOR = "#8ec5ff";
const localDate = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const gone = (what) => new Error(`That ${what} no longer exists.`);
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
export const DRIVERS = Object.keys(KINDS);
const ROUTE_MAX = 400; // a traced light: one part between each two taps, so a detailed house needs room
/** Check a light from Settings > Devices. type: "strand" or "bulb" (shared/kinds.js TYPES). route: where it hangs on the house drawing,
 *  in the order the strand runs (a bulb: one spot). driver: how the app talks to it, or none yet: a light can be added first and connected later. */
export function cleanDevice(x, old = null) {
  if (!x || typeof x !== "object") throw new Error("The light is missing.");
  const name = cleanName(x.name, "Give the light a name.");
  const type = x.type ?? "strand"; // lights saved before types existed are strands
  if (!TYPES[type]) throw new Error("Choose what type of light it is.");
  const driver = x.driver ? x.driver : null;
  if (driver !== null && !DRIVERS.includes(driver)) throw new Error("Choose how the app connects to it.");
  let bulbs = 1;
  if (type === "strand") {
    const most = Math.min(KINDS[driver]?.most ?? MAX_BULBS, MAX_BULBS);
    bulbs = Number(x.bulbs ?? 50);
    if (!Number.isInteger(bulbs) || bulbs < 1 || bulbs > most) throw new Error(`Bulbs must be a whole number from 1 to ${most}.`);
  }
  const route = Array.isArray(x.route) ? x.route : [];
  if (route.length > ROUTE_MAX) throw new Error("That route has too many parts.");
  const out = { name, type, driver, bulbs, route: route.map((r) => {
    const ok = Array.isArray(r) && (r.length === 5 || r.length === 6) && typeof r[0] === "string" && /^[a-z0-9-]{1,20}$/.test(r[0]) && r.slice(1, 5).every((v) => Number.isFinite(v) && Math.abs(v) < 5000) && (r.length === 5 || (Number.isInteger(r[5]) && r[5] >= 0 && r[5] <= MAX_BULBS));
    if (!ok) throw new Error("Where it hangs is not valid.");
    return r.slice(0, 5).map((v, i) => (i ? Math.round(v * 10) / 10 : v)).concat(r.length === 6 ? [r[5]] : []);
  }) };
  if (type === "bulb" && out.route.length) { const [v, a, b] = out.route[0]; out.route = [[v, a, b, a, b]]; } // a bulb is one spot
  return driver ? Object.assign(out, cleanKind(x, old)) : out;
}
/** Lists of lights after one was added or removed. "Every light" stays every light: a list that had them all gets the new one. */
const grow = (list, before, id) => (before.every((l) => list.includes(l)) ? [...list, id] : list);
const shrink = (list, id, left) => { const l = list.filter((x) => x !== id); return l.length || !left.length ? l : [...left]; };

export class Store {
  #boot = randomUUID(); #saves = 0; #file; #dir; #now; #rnd;
  constructor(dir, { starters = [], groups = [], playlists = [], now = () => Date.now(), random = Math.random, holidays = false } = {}) {
    this.#dir = dir; this.#now = now; this.#rnd = random; this.#file = join(dir, "app.json");
    mkdirSync(join(dir, "backups"), { recursive: true });
    const extra = { devices: [], nextLight: 1, groups: [], playlists: [], schedules: [], nights: {}, decks: {}, settings: { buttonColor: COLOR, place: null }, holidays: {}, special: [] };
    if (existsSync(this.#file)) this.data = { ...extra, ...JSON.parse(readFileSync(this.#file, "utf8")) }; // a damaged file must stop startup, not be overwritten
    else {
      this.data = { version: 1, themes: starters.map((t) => ({ id: randomUUID(), ...cleanTheme(t) })), trash: [], ...extra }; // no starter schedules: nothing turns on by itself
      this.data.groups = groups.map((g) => ({ id: randomUUID(), name: g.name, themes: g.themes.map((n) => this.data.themes.find((t) => t.name === n)?.id).filter(Boolean) }));
      const id = (n) => this.data.themes.find((t) => t.name === n)?.id; // an example playlist, by theme names
      this.data.playlists = playlists.map((p) => ({ id: randomUUID(), name: p.name, items: p.items.filter((it) => id(it.theme)).map((it) => ({ theme: id(it.theme), min: it.min })) })).filter((p) => p.items.length);
      this.#save();
    }
    if (holidays) this.#holidays(this.data); // the app turns the holidays on; tests start with none
    setPlace(this.data.settings.place);
  }
  /** Holidays not set yet start from their defaults (their group, if the app has one with that name). */
  #holidays(d) { for (const h of HOLIDAYS) d.holidays[h.id] ??= holidayDefaults(h, d); }
  #save(data = this.data) {
    writeJson(this.#file, data);
    this.data = data; this.#saves++;
  }
  /** Change a copy, save it, and only then use it. If anything fails the old data stays. */
  #change(fn) { const copy = structuredClone(this.data), r = fn(copy); this.#save(copy); return structuredClone(r); }
  /** A change that can affect what plays: refill the nights ahead before saving. */
  #plan(fn) { return this.#change((d) => { const x = fn(d); fillNights(d, this.today(), this.#rnd); return x; }); }
  /** Changes with every save, so a page knows when to load the data again. */
  get rev() { return `${this.#boot}-${this.#saves}`; }
  today() { return localDate(this.#now()); }
  /** Everything the calendar and player rules need. */
  all() { return structuredClone(this.data); }
  themes() { return structuredClone(this.data.themes); }
  theme(id) { const t = this.data.themes.find((x) => x.id === id); return t && structuredClone(t); }
  trash() { return structuredClone(this.data.trash); }
  /** The lights, in the order they were added. */
  devices() { return structuredClone(this.data.devices); }
  ids() { return lightIds(this.data); }
  /** Add a light (no id) or change one. A new light joins every theme, schedule and holiday that used all the lights so far. */
  saveDevice(x, id) {
    return this.#plan((d) => {
      const v = cleanDevice(x, id === undefined ? null : d.devices.find((y) => y.id === id));
      if (d.devices.some((y) => y.id !== id && same(y.name, v.name))) throw new Error("That name is already used. Type a different name.");
      if (v.device && d.devices.some((y) => y.id !== id && y.driver === v.driver && y.device === v.device)) throw new Error("That Device ID is already added.");
      if (id !== undefined) {
        const i = d.devices.findIndex((y) => y.id === id); if (i < 0) throw gone("light");
        // TRACE-002: a light that changes type needs its new place on the house in the same save; its old one does not fit the new type.
        if ((d.devices[i].type ?? "strand") !== v.type && !v.route.length) throw new Error("Mark where it is on your house before changing its type.");
        return (d.devices[i] = { id, ...v });
      }
      const before = lightIds(d), made = { id: "l" + d.nextLight++, ...v };
      d.devices.push(made);
      for (const t of d.themes) { t.lights = grow(t.lights, before, made.id); t.levels = { ...t.levels, [made.id]: t.brightness }; t.dirs = { ...t.dirs, [made.id]: t.direction }; }
      for (const s of [...d.schedules, ...Object.values(d.holidays), ...d.special]) s.lights = grow(s.lights, before, made.id);
      return made;
    });
  }
  /** Remove a light. Anything that used only that light gets all the others. */
  deleteDevice(id) {
    return this.#plan((d) => {
      const i = d.devices.findIndex((y) => y.id === id);
      if (i < 0) throw gone("light");
      const [x] = d.devices.splice(i, 1), left = lightIds(d);
      for (const t of d.themes) { t.lights = shrink(t.lights, id, left); delete t.levels?.[id]; delete t.dirs?.[id]; if (t.lights.length < 2) t.dirEach = false; }
      for (const s of [...d.schedules, ...Object.values(d.holidays), ...d.special]) s.lights = shrink(s.lights, id, left);
      return x;
    });
  }
  saveTheme(input, id) {
    const t = cleanTheme(input, this.ids());
    return this.#change((d) => {
      if (d.themes.some((x) => x.id !== id && same(x.name, t.name))) throw new Error("That name is already used. Type a different name.");
      t.category = d.themes.find((x) => same(x.category, t.category))?.category ?? t.category;
      if (id === undefined) { const made = { id: randomUUID(), ...t }; d.themes.push(made); return made; }
      const i = d.themes.findIndex((x) => x.id === id);
      if (i < 0) throw new Error("That theme no longer exists.");
      return (d.themes[i] = { id, ...t });
    });
  }
  setFavorite(id, on) { return this.#change((d) => { const t = d.themes.find((x) => x.id === id); if (!t) throw gone("theme"); t.favorite = on === true; return t; }); }
  /** Save a copy under a free name. The original is not changed. */
  duplicateTheme(id) {
    return this.#change((d) => {
      const i = d.themes.findIndex((x) => x.id === id);
      if (i < 0) throw new Error("That theme no longer exists.");
      const copy = { ...structuredClone(d.themes[i]), id: randomUUID(), favorite: false }, base = copy.name.slice(0, 50) + " copy";
      copy.name = base;
      for (let n = 2; d.themes.some((x) => same(x.name, copy.name)); n++) copy.name = `${base} ${n}`;
      d.themes.splice(i + 1, 0, copy);
      return copy;
    });
  }
  deleteTheme(id) {
    return this.#plan((d) => {
      const i = d.themes.findIndex((x) => x.id === id);
      if (i < 0) throw new Error("That theme no longer exists.");
      if (d.themes.length === 1) throw new Error("This is your only theme.");
      const used = [...d.schedules, ...allEvents(d)].filter((s) => s.kind === "theme" && s.plays === id).map((s) => s.name), only = [...d.groups.filter((g) => g.themes.length === 1 && g.themes[0] === id), ...d.playlists.filter((p) => p.items.every((it) => it.theme === id))].map((g) => g.name);
      if (used.length) throw new Error(`A schedule plays it: ${used.join(", ")}. Change that schedule first.`);
      if (only.length) throw new Error(`It is the only theme in: ${only.join(", ")}.`);
      for (const g of d.groups) g.themes = g.themes.filter((t) => t !== id);
      for (const p of d.playlists) p.items = p.items.filter((it) => it.theme !== id);
      const [t] = d.themes.splice(i, 1);
      d.trash.push({ deleted: this.#now(), theme: t });
      return t;
    });
  }
  restoreTheme(id) {
    return this.#change((d) => {
      const i = d.trash.findIndex((x) => x.theme.id === id);
      if (i < 0) throw new Error("That theme is no longer in the Trash.");
      const t = d.trash[i].theme, base = t.name;
      const ids = lightIds(d); t.lights = t.lights.filter((l) => ids.includes(l)); if (!t.lights.length) t.lights = ids; // its lights may have been removed
      for (let n = 2; d.themes.some((x) => same(x.name, t.name)); n++) t.name = `${base} (${n})`;
      d.trash.splice(i, 1); d.themes.push(t);
      return t;
    });
  }
  /** Categories in the order the person chose. Any new ones go at the end. */
  categories() {
    const all = [...new Set(this.data.themes.map((t) => t.category))], order = (this.data.categoryOrder ?? []).filter((c) => all.includes(c));
    return [...order, ...all.filter((c) => !order.includes(c))];
  }
  sortCategories(list) {
    const now = this.categories();
    if (!Array.isArray(list) || list.length !== now.length || new Set(list).size !== list.length || !list.every((c) => now.includes(c))) throw new Error("The categories changed. Reload the page and try again.");
    return this.#change((d) => (d.categoryOrder = [...list]));
  }
  renameCategory(from, to) {
    const name = typeof to === "string" ? to.trim().replace(/\s+/g, " ") : "";
    if (!name || name.length > 60) throw new Error("Give the category a name.");
    return this.#change((d) => {
      if (d.themes.some((x) => x.category !== from && same(x.category, name))) throw new Error("That category already exists.");
      const hit = d.themes.filter((x) => x.category === from);
      if (!hit.length) throw new Error("That category no longer exists.");
      for (const x of hit) x.category = name;
      if (d.categoryOrder) d.categoryOrder = d.categoryOrder.map((c) => (c === from ? name : c));
      return hit.length;
    });
  }
  /** Deleting a category moves its themes to another one. */
  moveCategory(from, to) {
    return this.#change((d) => {
      const hit = d.themes.filter((x) => x.category === from);
      if (!hit.length || from === to || !d.themes.some((x) => x.category === to)) throw gone("category");
      for (const x of hit) x.category = to;
      return hit.length;
    });
  }
  // ---------- Groups ----------
  groups() { return structuredClone(this.data.groups); }
  saveGroup(x, id) {
    const name = cleanName(x?.name, "Give the group a name.");
    return this.#plan((d) => {
      if (d.groups.some((g) => g.id !== id && same(g.name, name))) throw new Error("That name is already used. Type a different name.");
      const themes = Array.isArray(x.themes) ? [...new Set(x.themes)].filter((t) => d.themes.some((y) => y.id === t)) : [];
      if (themes.length < 2) throw new Error("Pick at least two themes.");
      if (id === undefined) { const made = { id: randomUUID(), name, themes }; d.groups.push(made); return made; }
      const g = d.groups.find((y) => y.id === id);
      if (!g) throw gone("group");
      return Object.assign(g, { name, themes });
    });
  }
  deleteGroup(id) {
    return this.#plan((d) => {
      const i = d.groups.findIndex((g) => g.id === id);
      if (i < 0) throw gone("group");
      const used = [...d.schedules, ...allEvents(d)].filter((s) => s.kind === "group" && s.plays === id).map((s) => s.name);
      if (used.length) throw new Error(`Used by: ${used.join(", ")}. Change that first.`);
      return d.groups.splice(i, 1)[0];
    });
  }
  // ---------- Playlists ----------
  playlists() { return structuredClone(this.data.playlists); }
  savePlaylist(x, id) {
    return this.#plan((d) => {
      const p = cleanPlaylist(x, d);
      if (d.playlists.some((y) => y.id !== id && same(y.name, p.name))) throw new Error("That name is already used. Type a different name.");
      if (id === undefined) { const made = { id: randomUUID(), ...p }; d.playlists.push(made); return made; }
      const old = d.playlists.find((y) => y.id === id);
      if (!old) throw gone("playlist");
      return Object.assign(old, p);
    });
  }
  deletePlaylist(id) {
    return this.#plan((d) => {
      const i = d.playlists.findIndex((p) => p.id === id);
      if (i < 0) throw gone("playlist");
      const used = [...d.schedules, ...allEvents(d)].filter((s) => s.kind === "playlist" && s.plays === id).map((s) => s.name);
      if (used.length) throw new Error(`Used by: ${used.join(", ")}. Change that first.`);
      const nights = Object.entries(d.nights).filter(([day, l]) => day >= this.today() && Object.values(l).some((n) => n.playlist === id)).map(([day]) => new Date(day + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" }));
      if (nights.length) throw new Error(`These nights play this playlist: ${nights.join(", ")}. Change those nights first.`);
      return d.playlists.splice(i, 1)[0];
    });
  }
  // ---------- Schedules ----------
  schedules() { return structuredClone(this.data.schedules); }
  /** Throws code OVERLAP when another schedule wants the same light, unless allowOverlap. The higher one in the list wins. */
  saveSchedule(x, id, { allowOverlap = false } = {}) {
    return this.#plan((d) => {
      const s = { id: id ?? randomUUID(), ...cleanSchedule(x, d) }, i = d.schedules.findIndex((y) => y.id === id);
      if (id !== undefined && i < 0) throw gone("schedule");
      if (d.schedules.some((y) => y.id !== id && same(y.name, s.name))) throw new Error("That name is already used. Type a different name.");
      const hit = clash(s, d.schedules);
      if (hit && !allowOverlap) throw Object.assign(new Error(`${hit.name} uses some of the same lights at the same time. The one made first wins. Tap Save again to keep it.`), { code: "OVERLAP" });
      if (i < 0) { d.schedules.push(s); return s; }
      const old = d.schedules[i];
      if (old.kind !== s.kind || old.plays !== s.plays) { delete d.decks[id]; for (const n of Object.values(d.nights)) if (n[id]?.auto) { delete n[id].theme; delete n[id].auto; } }
      return (d.schedules[i] = s);
    });
  }
  switchSchedule(id, on) { return this.#plan((d) => { const s = d.schedules.find((y) => y.id === id); if (!s) throw gone("schedule"); s.on = on === true; return s; }); }
  deleteSchedule(id) { return this.#plan((d) => { const i = d.schedules.findIndex((y) => y.id === id); if (i < 0) throw gone("schedule"); return d.schedules.splice(i, 1)[0]; }); }
  sortSchedules(ids) {
    return this.#change((d) => {
      if (!Array.isArray(ids) || ids.length !== d.schedules.length || new Set(ids).size !== ids.length || !ids.every((y) => d.schedules.some((s) => s.id === y))) throw new Error("The schedules changed. Reload the page and try again.");
      d.schedules = ids.map((y) => d.schedules.find((s) => s.id === y));
      return d.schedules;
    });
  }
  // ---------- Nights ----------
  #night(d, date, id) {
    const s = findSchedule(d, id, date);
    if (!s) throw gone("schedule");
    if (!isDate(date) || date < s.d1 || date > s.d2) throw new Error("That schedule does not run on that night.");
    if (date < this.today()) throw new Error("That night is over.");
    return s;
  }
  /** Choose a theme for one night. null goes back to the schedule: a new random pick if the night is close, otherwise open. */
  setNight(date, id, theme) {
    return this.#plan((d) => {
      const s = this.#night(d, date, id), n = ((d.nights[date] ??= {})[id] ??= {}), old = n.theme;
      if (theme !== null && !d.themes.some((t) => t.id === theme)) throw gone("theme");
      delete n.skip; delete n.auto; delete n.theme; delete n.playlist;
      if (theme !== null) n.theme = theme;
      else {
        const g = s.kind === "group" && d.groups.find((y) => y.id === s.plays);
        if (g && g.themes.length && date < addDays(this.today(), AHEAD)) Object.assign(n, { theme: draw(d, date, s, g, this.#rnd, old), auto: true });
      }
      return true;
    });
  }
  /** Play a playlist on one night instead of what the schedule plays. */
  playNightPlaylist(date, id, playlist) {
    return this.#plan((d) => {
      this.#night(d, date, id);
      if (!d.playlists.some((p) => p.id === playlist)) throw gone("playlist");
      const n = ((d.nights[date] ??= {})[id] ??= {});
      delete n.skip; delete n.auto; delete n.theme; n.playlist = playlist;
      return true;
    });
  }
  skipNight(date, id, skip) { return this.#plan((d) => { this.#night(d, date, id); const n = ((d.nights[date] ??= {})[id] ??= {}); if (skip === true) n.skip = true; else delete n.skip; return true; }); }
  // ---------- Holidays and Special Days ----------
  /** Changing what plays drops the picks already made for it, so new ones come from the new choice. */
  #fresh(d, id, old, now) { if (old && (old.kind !== now.kind || old.plays !== now.plays)) { delete d.decks[id]; for (const n of Object.values(d.nights)) if (n[id]?.auto) delete n[id]; } }
  saveHoliday(id, x) {
    return this.#plan((d) => {
      const h = HOLIDAYS.find((y) => y.id === id); if (!h) throw gone("holiday");
      const v = cleanEvent({ ...x, afterTha: h.afterTha }, d, "holiday");
      this.#fresh(d, "hol-" + id, d.holidays[id], v);
      return (d.holidays[id] = v);
    });
  }
  saveSpecial(x, id) {
    return this.#plan((d) => {
      const v = cleanEvent(x, d, "special"), i = d.special.findIndex((y) => y.id === id);
      if (id !== undefined && i < 0) throw gone("special day");
      if (i < 0) { const made = { id: randomUUID(), ...v }; d.special.push(made); return made; }
      this.#fresh(d, id, d.special[i], v);
      return (d.special[i] = { id, ...v });
    });
  }
  deleteSpecial(id) { return this.#plan((d) => { const i = d.special.findIndex((y) => y.id === id); if (i < 0) throw gone("special day"); return d.special.splice(i, 1)[0]; }); }
  // ---------- Settings ----------
  settings() { return structuredClone(this.data.settings); }
  /** buttonColor, and place: where the house is, for sunset ({ lat, lon, name? } or null; name is the city it was found by). */
  saveSettings(x) {
    const now = this.data.settings, color = x?.buttonColor ?? now.buttonColor;
    if (typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color)) throw new Error("A color is not valid.");
    let place = x && "place" in x ? x.place : now.place ?? null;
    if (place !== null) {
      const lat = Number(place?.lat), lon = Number(place?.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new Error("Type a latitude from -90 to 90 and a longitude from -180 to 180.");
      const name = typeof place.name === "string" ? place.name.trim().replace(/\s+/g, " ").slice(0, 80) : "";
      place = { lat: Math.round(lat * 100) / 100, lon: Math.round(lon * 100) / 100, ...(name ? { name } : {}) };
    }
    const was = now.setup ?? {}, s = x?.setup ?? {}; // Get Started on Home: hidden = "Hide This" was tapped
    const setup = { hidden: typeof s.hidden === "boolean" ? s.hidden : was.hidden === true };
    const r = this.#plan((d) => (d.settings = { buttonColor: color.toLowerCase(), place, setup }));
    setPlace(place);
    return r;
  }
  /** Daily: pick the new night, drop Trash and nights older than 30 days, and keep the last 30 backups. */
  daily() {
    const keep = this.data.trash.filter((x) => this.#now() - x.deleted < 30 * DAY), past = addDays(this.today(), -30);
    this.#plan((d) => { d.trash = keep; for (const n of Object.keys(d.nights)) if (n < past) delete d.nights[n]; return true; });
    const dir = join(this.#dir, "backups"), day = new Date(this.#now()).toISOString().slice(0, 10);
    copyFileSync(this.#file, join(dir, `app-${day}.json`));
    for (const old of readdirSync(dir).filter((f) => /^app-\d{4}-\d\d-\d\d\.json$/.test(f)).sort().slice(0, -30)) rmSync(join(dir, old));
  }
}
