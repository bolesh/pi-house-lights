// Schedules and nights. Pure rules, no clock and no files: callers pass the date and the minute.
// Dates are local "YYYY-MM-DD", times are "HH:MM". A schedule belongs to the night it starts on, even past midnight.
import { lightIds } from "./engine.js";
import { allEvents, eventFor, startOf } from "./holidays.js";

export const AHEAD = 14; // nights picked in advance
const DATE = /^\d{4}-\d\d-\d\d$/, TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const at = (d) => new Date(d + "T12:00:00Z");
export const addDays = (d, n) => { const x = at(d); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
export const isDate = (d) => typeof d === "string" && DATE.test(d) && !Number.isNaN(+at(d)) && addDays(d, 0) === d;
export const minutes = (t) => +t.slice(0, 2) * 60 + +t.slice(3);
/** Start and end in minutes from the start of night d (its first night if not given). An end past midnight is over 1440. A "sunset" start moves with the sun. */
export const span = (s, d) => { const a = minutes(startOf(s.t1, d ?? s.d1)), b = minutes(s.t2); return [a, b <= a ? b + 1440 : b]; };

export function cleanName(v, missing) {
  const s = typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
  if (!s) throw new Error(missing);
  if (s.length > 60) throw new Error("That name is too long.");
  return s;
}
/** Check a schedule from the browser. data supplies the themes and groups it may play. */
export function cleanSchedule(x, data) {
  if (!x || typeof x !== "object") throw new Error("Schedule is missing.");
  const name = cleanName(x.name, "Give the schedule a name.");
  const picked = Array.isArray(x.lights) ? x.lights : [], ids = lightIds(data), lights = ids.filter((l) => picked.includes(l));
  if (!lights.length) throw new Error(ids.length ? "Pick at least one light." : "Add a light in Settings > Devices first.");
  const pool = { group: data.groups, theme: data.themes, playlist: data.playlists ?? [] }[x.kind];
  if (!pool || !pool.some((y) => y.id === x.plays)) throw new Error("Choose what plays.");
  if (!isDate(x.d1) || !isDate(x.d2)) throw new Error("Choose the first and last night.");
  if (x.d2 < x.d1) throw new Error("The last night must be the same as the first night or later.");
  if ((x.t1 !== "sunset" && !TIME.test(x.t1)) || !TIME.test(x.t2) || x.t1 === x.t2) throw new Error("Choose two different times.");
  return { name, kind: x.kind, plays: x.plays, d1: x.d1, d2: x.d2, t1: x.t1, t2: x.t2, lights, on: x.on !== false };
}
export const PL_MAX = 20, PL_MIN = 1, PL_MAX_MIN = 240;
/** Check a playlist: themes in order, each with its own minutes. It loops until the schedule ends. */
export function cleanPlaylist(x, data) {
  const name = cleanName(x?.name, "Give the playlist a name.");
  const items = Array.isArray(x?.items) ? x.items : [];
  if (items.length < 2) throw new Error("Add at least two themes.");
  if (items.length > PL_MAX) throw new Error(`A playlist can have up to ${PL_MAX} themes.`);
  return { name, items: items.map((it) => {
    if (!data.themes.some((t) => t.id === it?.theme)) throw new Error("Choose a theme for every row.");
    const min = Number(it.min);
    if (!Number.isInteger(min) || min < PL_MIN || min > PL_MAX_MIN) throw new Error(`Minutes must be a whole number from ${PL_MIN} to ${PL_MAX_MIN}.`);
    return { theme: it.theme, min };
  }) };
}
/** Which playlist item is on, given minutes since the schedule started. Items whose theme was deleted are left out. left = minutes until the next item. */
export function playlistAt(data, pl, elapsed) {
  const items = pl.items.filter((it) => data.themes.some((t) => t.id === it.theme));
  const loop = items.reduce((n, it) => n + it.min, 0);
  if (!loop) return null;
  let m = ((elapsed % loop) + loop) % loop;
  for (const it of items) { if (m < it.min) return { theme: it.theme, left: it.min - m }; m -= it.min; }
  return null;
}
/** The first other schedule that is on and wants one of the same lights at the same time, if any. */
export function clash(s, schedules) {
  if (!s.on) return undefined;
  const [a, b] = span(s);
  return schedules.find((x) => {
    if (x.id === s.id || !x.on || !x.lights.some((l) => s.lights.includes(l))) return false;
    const [c, e] = span(x);
    return [-1, 0, 1].some((k) => a < e + k * 1440 && c + k * 1440 < b && s.d1 <= addDays(x.d2, -k) && addDays(x.d1, -k) <= s.d2);
  });
}
/** What one schedule does on one night. theme is null on an open night. */
export function entry(data, d, s) {
  if (s.t1 === "sunset") s = { ...s, t1: startOf(s.t1, d), sunset: true }; // this night's start
  const n = data.nights[d]?.[s.id], pls = data.playlists ?? [], night = n?.playlist ? pls.find((p) => p.id === n.playlist) ?? null : null;
  const group = !night && s.kind === "group" ? data.groups.find((g) => g.id === s.plays) : null, playlist = night ?? (s.kind === "playlist" ? pls.find((p) => p.id === s.plays) : null);
  const id = night ? null : n?.theme ?? (s.kind === "theme" ? s.plays : null);
  return { schedule: s, skip: !!n?.skip, theme: data.themes.find((t) => t.id === id) ?? null, chosen: (!!n?.theme && !n.auto) || !!night, nightPlaylist: !!night, group: group ?? null, playlist: playlist ?? null };
}
/** Every schedule that is on for a night, highest first. A holiday or special day comes before all of them. */
export const entries = (data, d) => { const ev = eventFor(data, d); return [...(ev ? [entry(data, d, ev)] : []), ...data.schedules.filter((s) => s.on && s.d1 <= d && d <= s.d2).map((s) => entry(data, d, s))]; };
/** A schedule by id, or the holiday or special day that wins night d. */
export const findSchedule = (data, id, d) => data.schedules.find((s) => s.id === id) ?? (d && eventFor(data, d)?.id === id ? eventFor(data, d) : null);

/** Per light at this minute: { theme, schedule, night, until } or nothing. until = minutes from now until the schedule ends; next = minutes until a playlist moves on. The higher schedule wins. */
export function playing(data, d, minute) {
  const out = {};
  for (const l of lightIds(data)) {
    let best = null;
    for (const back of [0, 1]) for (const e of entries(data, addDays(d, -back))) {
      const [a, b] = span(e.schedule), m = minute + back * 1440, rank = e.schedule.event ? -1 : data.schedules.findIndex((x) => x.id === e.schedule.id);
      if (e.skip || m < a || m >= b || !e.schedule.lights.includes(l)) continue;
      const it = !e.theme && e.playlist ? playlistAt(data, e.playlist, m - a) : null, th = e.theme ?? (it && data.themes.find((t) => t.id === it.theme));
      if (!th || !th.lights.includes(l)) continue;
      if (!best || rank < best.rank) best = { rank, theme: th.id, schedule: e.schedule.id, night: addDays(d, -back), until: b - m, ...(it && { next: Math.min(it.left, b - m) }) };
    }
    if (best) { delete best.rank; out[l] = best; }
  }
  return out;
}

const shuffle = (a, rnd) => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
/** Nights on each side of a pick that should not have the same theme (no repeats within a few nights). Smaller for small groups so a pick is always possible. */
export const SPREAD = 3;
export const spreadFor = (n) => Math.max(1, Math.min(SPREAD, Math.floor((n - 1) / 2)));
/** Draw the next theme for a night. Every theme in the group is used before any repeats, and a theme is not used again within a few nights (spreadFor) when that can be avoided. */
export function draw(data, d, s, group, rnd = Math.random, not) {
  const avoid = [not];
  for (let k = 1; k <= spreadFor(group.themes.length); k++) avoid.push(data.nights[addDays(d, -k)]?.[s.id]?.theme, data.nights[addDays(d, k)]?.[s.id]?.theme);
  let deck = (data.decks[s.id] ?? []).filter((t) => group.themes.includes(t));
  if (!deck.some((t) => !avoid.includes(t))) deck = [...deck, ...shuffle(group.themes, rnd)];
  let j = deck.findIndex((t) => !avoid.includes(t));
  if (j < 0) j = Math.max(0, deck.findIndex((t) => t !== not));
  const [t] = deck.splice(j, 1);
  data.decks[s.id] = deck;
  return t;
}
/** Drop picks that no longer fit, then fill the nights ahead. Changes data. Nights already shown keep their theme. */
export function fillNights(data, today, rnd = Math.random) {
  for (const [d, list] of Object.entries(data.nights)) {
    for (const [id, n] of Object.entries(list)) {
      const s = findSchedule(data, id, d), g = s?.kind === "group" ? data.groups.find((x) => x.id === s.plays) : null;
      const bad = n.theme && (!data.themes.some((t) => t.id === n.theme) || (n.auto && d >= today && !g?.themes.includes(n.theme)));
      if (bad) { delete n.theme; delete n.auto; }
      if (n.playlist && !(data.playlists ?? []).some((p) => p.id === n.playlist)) delete n.playlist;
      if (!s || (!n.theme && !n.skip && !n.playlist)) delete list[id];
    }
    if (!Object.keys(list).length) delete data.nights[d];
  }
  const evIds = allEvents(data).map((e) => e.id);
  for (const id of Object.keys(data.decks)) if (!data.schedules.some((s) => s.id === id) && !evIds.includes(id)) delete data.decks[id];
  for (let i = 0; i < AHEAD; i++) {
    const d = addDays(today, i), ev = eventFor(data, d), g = ev?.kind === "group" ? data.groups.find((x) => x.id === ev.plays) : null, n = ev && data.nights[d]?.[ev.id];
    if (!g?.themes.length || n?.theme || n?.skip || n?.playlist) continue;
    (data.nights[d] ??= {})[ev.id] = { theme: draw(data, d, ev, g, rnd), auto: true };
  }
  for (const s of data.schedules) {
    const g = s.kind === "group" ? data.groups.find((x) => x.id === s.plays) : null;
    if (!s.on || !g?.themes.length) continue;
    for (let i = 0; i < AHEAD; i++) {
      const d = addDays(today, i);
      const n = data.nights[d]?.[s.id];
      if (d < s.d1 || d > s.d2 || n?.theme || n?.skip || n?.playlist) continue;
      const t = draw(data, d, s, g, rnd);
      (data.nights[d] ??= {})[s.id] = { theme: t, auto: true };
    }
  }
}
