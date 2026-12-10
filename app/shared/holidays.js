// Holidays and Special Days. Pure rules, shared by the Pi and the page.
// Each one acts as a one-night schedule that wins over the normal schedules on its nights.
// Data in app.json: holidays { [id]: settings }, special [ ... ].

// A week before New Year's Day, Easter, Halloween and Thanksgiving; Christmas from the day after
// Thanksgiving; 2 days before St. Patrick's, Memorial Day, July 4, Labor Day and New Year's Eve; every other one the day only.
// rule: [month, day] | { nth: [month, n, weekday] } (n -1 = last) | "easter".
export const HOLIDAYS = [
  { id: "nye", name: "New Year's Eve", rule: [12, 31], days: 2, group: "New Year's", t2: "00:30" },
  { id: "nyd", name: "New Year's Day", rule: [1, 1], days: 7, group: "New Year's" },
  { id: "mlk", name: "Martin Luther King Jr. Day", rule: { nth: [1, 3, 1] }, days: 0, group: "Patriotic", off: true },
  { id: "val", name: "Valentine's Day", rule: [2, 14], days: 0, group: "Valentine's Day" },
  { id: "pres", name: "Presidents' Day", rule: { nth: [2, 3, 1] }, days: 0, group: "Patriotic" },
  { id: "pat", name: "St. Patrick's Day", rule: [3, 17], days: 2, group: "St. Patrick's Day" },
  { id: "eas", name: "Easter", rule: "easter", days: 7, group: "Easter" },
  { id: "mom", name: "Mother's Day", rule: { nth: [5, 2, 0] }, days: 0, group: "Mother's Day" },
  { id: "mem", name: "Memorial Day", rule: { nth: [5, -1, 1] }, days: 2, group: "Memorial Day" },
  { id: "jun", name: "Juneteenth", rule: [6, 19], days: 0, group: "Juneteenth" },
  { id: "dad", name: "Father's Day", rule: { nth: [6, 3, 0] }, days: 0, group: "Father's Day" },
  { id: "jul", name: "Fourth Of July", rule: [7, 4], days: 2, group: "Fourth Of July", t2: "00:00" },
  { id: "lab", name: "Labor Day", rule: { nth: [9, 1, 1] }, days: 2, group: "Patriotic" },
  { id: "col", name: "Columbus Day", rule: { nth: [10, 2, 1] }, days: 0, group: "Patriotic", off: true },
  { id: "hal", name: "Halloween", rule: [10, 31], days: 7, group: "Halloween" },
  { id: "vet", name: "Veterans Day", rule: [11, 11], days: 0, group: "Patriotic" },
  { id: "tha", name: "Thanksgiving", rule: { nth: [11, 4, 4] }, days: 7, group: "Thanksgiving" },
  { id: "xmas", name: "Christmas", rule: [12, 25], afterTha: true, days: 0, group: "Christmas Rotation" },
];
export const KINDS = ["Birthday", "Anniversary", "Other"];
export const MAX_DAYS = 31;
// Lights turn on 15 minutes after sunset (t1 "sunset"), off at midnight. A set time is still a choice.
export const AFTER = 15, START = "sunset", SET_TIME = "17:30", END = "00:00";
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/, DATE = /^\d{4}-\d\d-\d\d$/;
const pad = (n) => String(n).padStart(2, "0");
const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const at = (s) => new Date(s + "T12:00:00Z");
const add = (s, n) => { const x = at(s); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const dow = (y, m, d) => new Date(Date.UTC(y, m - 1, d)).getUTCDay();
const inMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
/** The nth weekday (0 = Sunday) of a month; n = -1 is the last. */
function nth(y, m, n, wd) {
  if (n > 0) return ymd(y, m, 1 + ((wd - dow(y, m, 1) + 7) % 7) + 7 * (n - 1));
  const last = inMonth(y, m); return ymd(y, m, last - ((dow(y, m, last) - wd + 7) % 7));
}
function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  return ymd(y, Math.floor((h + l - 7 * m + 114) / 31), ((h + l - 7 * m + 114) % 31) + 1);
}
/** A holiday's or special day's date in a year. Feb 29 falls on Feb 28 in other years. */
export function dateIn(rule, y) {
  if (rule === "easter") return easter(y);
  if (rule?.nth) return nth(y, ...rule.nth);
  return ymd(y, rule[0], Math.min(rule[1], inMonth(y, rule[0])));
}
/** Where the house is, for sunset: { lat, lon } (lon is negative west of Greenwich), set in Settings. Without one, sunset is
 *  worked out for latitude 40 in the middle of the time zone, which is usually within half an hour. */
let PLACE = null;
export function setPlace(p) { PLACE = p && Number.isFinite(p.lat) && Number.isFinite(p.lon) ? { lat: p.lat, lon: p.lon } : null; }
const guess = (d) => { const y = +d.slice(0, 4), std = Math.max(new Date(y, 0, 1).getTimezoneOffset(), new Date(y, 6, 1).getTimezoneOffset()); return { lat: 40, lon: (-std / 60) * 15 }; };
/** Sunset for a night, in minutes after midnight local time (NOAA formula; within a few minutes). 6 PM where the sun does not set. */
export function sunset(d, place = PLACE ?? guess(d)) {
  const y = +d.slice(0, 4), N = Math.round((at(d) - at(ymd(y, 1, 1))) / 864e5) + 1, g = (2 * Math.PI / 365) * (N - 1), r = Math.PI / 180, lat = place.lat * r;
  const eq = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const de = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const ha = Math.acos(Math.cos(90.833 * r) / (Math.cos(lat) * Math.cos(de)) - Math.tan(lat) * Math.tan(de)) / r;
  if (!Number.isFinite(ha)) return 18 * 60;
  const utc = Math.round(720 - 4 * (place.lon - ha) - eq), [yy, mm, dd] = d.split("-").map(Number), local = new Date(Date.UTC(yy, mm - 1, dd, 0, utc));
  return local.getHours() * 60 + local.getMinutes();
}
const hhmm = (m) => pad(Math.floor(m / 60) % 24) + ":" + pad(m % 60);
/** When a start time means on night d: "sunset" is AFTER minutes after sunset, as "HH:MM". */
export const startOf = (t1, d) => t1 === "sunset" ? hhmm(sunset(d) + AFTER) : t1;

/** Default settings for a built-in holiday: its group if the app has one with that name. */
export function holidayDefaults(h, data) {
  const g = data.groups.find((x) => x.name === h.group);
  return { on: !h.off && !!g, kind: "group", plays: g?.id ?? null, days: h.days, t1: START, t2: h.t2 ?? END, lights: (data.devices ?? []).map((x) => x.id) };
}
/** Every holiday and special day, with its settings. */
export function allEvents(data) {
  const hol = HOLIDAYS.map((h) => ({ ...holidayDefaults(h, data), ...(data.holidays?.[h.id] ?? { on: false }), id: "hol-" + h.id, type: "holiday", name: h.name, rule: h.rule, afterTha: !!h.afterTha }));
  const sp = (data.special ?? []).map((s) => ({ ...s, type: "special", rule: [s.month, s.day] }));
  return [...sp, ...hol];
}
/** The date it falls on for the occurrence that starts in or after year y, and the first night it plays. */
function occurrence(ev, y) {
  const day = dateIn(ev.rule, y);
  const from = ev.afterTha ? add(dateIn(HOLIDAYS.find((h) => h.id === "tha").rule, y), 1) : add(day, -(ev.days ?? 0));
  return { day, from };
}
/** The next time it happens, today included: { day, from }. */
export function nextOf(ev, today) {
  const y = +today.slice(0, 4), a = occurrence(ev, y);
  return a.day >= today ? a : occurrence(ev, y + 1);
}
/** What wins a night, if anything: a one-night schedule for that date. A Special Day's own day wins over everything,
 * then a holiday's own day, then a Special Day's days before, then a holiday's days before (the nearest wins). */
export function eventFor(data, d) {
  if (!DATE.test(d ?? "")) return null;
  let best = null;
  const y = +d.slice(0, 4);
  for (const ev of allEvents(data)) {
    if (!ev.on || !ev.plays) continue;
    for (const yy of [y, y + 1]) {
      const o = occurrence(ev, yy); if (d < o.from || d > o.day) continue;
      const own = d === o.day, rank = own ? (ev.type === "special" ? 0 : 1) : (ev.type === "special" ? 2 : 3), dist = at(o.day) - at(d);
      if (!best || rank < best.rank || (rank === best.rank && dist < best.dist)) best = { rank, dist, ev, o, own };
    }
  }
  if (!best) return null;
  const { ev, o, own } = best;
  return { id: ev.id, name: ev.name, kind: ev.kind, plays: ev.plays, d1: o.from, d2: o.day, t1: startOf(ev.t1, d), t2: ev.t2, lights: ev.lights, on: true, event: { type: ev.type, own, day: o.day, sunset: ev.t1 === "sunset" } };
}

/** Check settings from the browser. type: "holiday" | "special". */
export function cleanEvent(x, data, type) {
  if (!x || typeof x !== "object") throw new Error("Settings are missing.");
  const kind = x.kind, pool = { group: data.groups, theme: data.themes, playlist: data.playlists ?? [] }[kind];
  if (!pool || !pool.some((y) => y.id === x.plays)) throw new Error("Choose what plays.");
  if (x.t1 !== "sunset" && !TIME.test(x.t1 ?? "")) throw new Error("Choose when it turns on.");
  if (!TIME.test(x.t2 ?? "") || x.t1 === x.t2) throw new Error("Choose when it turns off.");
  const ids = (data.devices ?? []).map((l) => l.id), lights = ids.filter((l) => Array.isArray(x.lights) && x.lights.includes(l));
  if (ids.length && !lights.length) throw new Error("Pick at least one light.");
  const days = x.afterTha ? 0 : Number(x.days);
  if (!Number.isInteger(days) || days < 0 || days > MAX_DAYS) throw new Error(`Days before must be 0 to ${MAX_DAYS}.`);
  const out = { on: x.on !== false, kind, plays: x.plays, days, t1: x.t1, t2: x.t2, lights };
  if (type === "special") {
    const name = typeof x.name === "string" ? x.name.trim().replace(/\s+/g, " ") : "";
    if (!name) throw new Error("Give it a name."); if (name.length > 40) throw new Error("That name is too long.");
    const month = Number(x.month), day = Number(x.day);
    if (!Number.isInteger(month) || month < 1 || month > 12 || !Number.isInteger(day) || day < 1 || day > inMonth(2028, month)) throw new Error("Choose the date.");
    Object.assign(out, { name, kindOf: KINDS.includes(x.kindOf) ? x.kindOf : "Other", month, day });
  }
  return out;
}
