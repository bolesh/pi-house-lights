import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOLIDAYS, dateIn, eventFor, nextOf, allEvents, sunset, startOf, AFTER, setPlace } from "../shared/holidays.js";
import { entries, playing, span, cleanSchedule } from "../shared/schedule.js";
import { Store } from "../server/store.mjs";

const starters = JSON.parse(readFileSync(new URL("../server/starters.json", import.meta.url), "utf8"));
const groups = JSON.parse(readFileSync(new URL("../server/starter-groups.json", import.meta.url), "utf8"));
// Five pretend lights, added after the holidays are seeded (they join every holiday that had all lights).
const LIGHTS = ["l1", "l2", "l3", "l4", "l5"], GARAGE = ["l3", "l4", "l5"];
const rule = (id) => HOLIDAYS.find((h) => h.id === id).rule;
/** A store on Dec 7, 2026 with the holidays on, like the app. */
const rig = (opt = {}) => {
  const c = { now: +new Date(2026, 11, 7, 12) }, s = new Store(mkdtempSync(join(tmpdir(), "lights-")), { starters, groups, now: () => c.now, random: () => 0.3, holidays: true, ...opt });
  for (const l of LIGHTS) s.saveDevice({ name: "Light " + l, driver: "pretend", bulbs: 20, route: [] });
  const id = (n) => s.themes().find((t) => t.name === n).id, gid = (n) => s.groups().find((g) => g.name === n).id;
  return { s, c, id, gid, on: (d) => eventFor(s.data, d)?.id ?? null };
};

test("holidays: dates are worked out every year", () => {
  assert.equal(dateIn(rule("tha"), 2027), "2027-11-25"); assert.equal(dateIn(rule("tha"), 2026), "2026-11-26");
  assert.equal(dateIn(rule("eas"), 2027), "2027-03-28"); assert.equal(dateIn(rule("eas"), 2026), "2026-04-05");
  assert.equal(dateIn(rule("mem"), 2027), "2027-05-31"); assert.equal(dateIn(rule("mlk"), 2027), "2027-01-18");
  assert.equal(dateIn(rule("lab"), 2027), "2027-09-06"); assert.equal(dateIn(rule("mom"), 2027), "2027-05-09");
  assert.equal(dateIn(rule("dad"), 2027), "2027-06-20"); assert.equal(dateIn(rule("pres"), 2027), "2027-02-15");
  assert.equal(dateIn([2, 29], 2027), "2027-02-28"); assert.equal(dateIn([2, 29], 2028), "2028-02-29");
  // Sunset for a place in Settings (New York City here), in this computer's local time. NOAA: Dec 7 about 21:28 UTC, Jun 21 about 00:31 UTC the next day.
  const local = (ms) => { const d = new Date(ms); return d.getHours() * 60 + d.getMinutes(); };
  setPlace({ lat: 40.71, lon: -74.01 });
  try {
    const m = sunset("2026-12-07"), em = local(Date.UTC(2026, 11, 7, 21, 28)); assert.ok(Math.abs(m - em) <= 8, "Dec sunset " + m + " vs " + em);
    const j = sunset("2027-06-21"), ej = local(Date.UTC(2027, 5, 22, 0, 31)); assert.ok(Math.abs(j - ej) <= 8, "June sunset " + j + " vs " + ej);
  } finally { setPlace(null); }
  const g = sunset("2027-06-21") - sunset("2026-12-07"); assert.ok(g > 150 && g < 300, "with no place, a guess from the time zone still moves with the seasons: " + g);
});

test("holidays: the days before follow the rules, and the right one wins each night", () => {
  const { on } = rig();
  assert.equal(on("2027-11-26"), "hol-xmas"); assert.equal(on("2027-11-25"), "hol-tha"); assert.equal(on("2027-11-18"), "hol-tha"); assert.equal(on("2027-11-17"), null);
  assert.equal(on("2026-12-25"), "hol-xmas"); assert.equal(on("2026-12-26"), "hol-nyd"); assert.equal(on("2026-12-29"), "hol-nye"); assert.equal(on("2026-12-31"), "hol-nye"); assert.equal(on("2027-01-01"), "hol-nyd"); assert.equal(on("2027-01-02"), null);
  assert.equal(on("2027-03-15"), "hol-pat"); assert.equal(on("2027-03-14"), null); assert.equal(on("2027-07-02"), "hol-jul"); assert.equal(on("2027-07-01"), null);
  assert.equal(on("2027-10-24"), "hol-hal", "Halloween plays the week before"); assert.equal(on("2027-10-23"), null); assert.equal(on("2027-01-18"), null, "MLK Day is off");
  assert.equal(on("2027-02-14"), "hol-val", "Valentine's Day has a starter group"); assert.equal(on("2027-02-13"), null);
});

test("holidays: a special day wins its night, and holidays win over schedules", () => {
  const x = rig(), { s, id, gid, on } = x;
  s.saveSchedule({ name: "Christmas", kind: "group", plays: gid("Christmas Rotation"), d1: "2026-12-01", d2: "2026-12-31", t1: "17:10", t2: "23:00", lights: LIGHTS });
  s.saveSchedule({ name: "Garage Late Night", kind: "theme", plays: id("Warm White"), d1: "2026-12-01", d2: "2026-12-31", t1: "23:00", t2: "00:00", lights: GARAGE });
  const sp = s.saveSpecial({ name: "Test Birthday", kindOf: "Birthday", month: 12, day: 23, kind: "theme", plays: id("Candy Cane"), days: 0, t1: "sunset", t2: "23:00", lights: LIGHTS });
  assert.equal(on("2026-12-23"), sp.id); assert.equal(on("2026-12-24"), "hol-xmas"); assert.equal(on("2027-12-23"), sp.id, "every year");
  const e = entries(s.data, "2026-12-23"); assert.equal(e[0].schedule.id, sp.id); assert.equal(e[0].theme.name, "Candy Cane");
  const p = playing(s.data, "2026-12-23", 20 * 60); assert.equal(p.l1.schedule, sp.id); assert.equal(p.l1.theme, id("Candy Cane"));
  assert.equal(playing(s.data, "2026-12-23", 23 * 60 + 30)["l3"].theme, id("Warm White"), "the normal schedule still plays after it");
  assert.equal(playing(s.data, "2026-12-23", 16 * 60)["l1"], undefined, "not before sunset");
});

test("holidays: picks ahead, night changes, settings and delete rules", () => {
  const { s, id, gid, on, c } = rig();
  c.now = +new Date(2026, 11, 20, 12); s.daily();
  const n = s.data.nights["2026-12-22"]?.["hol-xmas"]; assert.ok(n?.theme && n.auto, "Christmas nights are picked ahead");
  s.setNight("2026-12-22", "hol-xmas", id("Snowfall")); assert.equal(entries(s.data, "2026-12-22")[0].theme.name, "Snowfall");
  s.skipNight("2026-12-22", "hol-xmas", true); assert.equal(entries(s.data, "2026-12-22")[0].skip, true);
  s.saveHoliday("xmas", { on: true, kind: "theme", plays: id("Candy Cane"), t1: "17:00", t2: "22:00", lights: GARAGE });
  const e = eventFor(s.data, "2026-12-24"); assert.equal(e.t1, "17:00"); assert.deepEqual(e.lights, GARAGE); assert.equal(e.d1, "2026-11-27", "always from the day after Thanksgiving");
  assert.throws(() => s.deleteGroup(gid("New Year's")), /New Year's Eve/);
  assert.throws(() => s.saveHoliday("pat", { on: true, kind: "group", plays: gid("St. Patrick's Day"), days: 40, t1: "sunset", t2: "23:00", lights: LIGHTS }), /Days before/);
  s.saveHoliday("pat", { on: false, kind: "group", plays: gid("St. Patrick's Day"), days: 2, t1: "sunset", t2: "23:00", lights: LIGHTS }); assert.equal(on("2027-03-17"), null);
  assert.equal(nextOf(allEvents(s.data).find((v) => v.id === "hol-tha"), "2026-12-20").day, "2027-11-25");
  const sp = s.saveSpecial({ name: "Test Day", kindOf: "Other", month: 2, day: 29, kind: "theme", plays: id("Snowfall"), days: 1, t1: "sunset", t2: "23:00", lights: LIGHTS });
  assert.equal(on("2027-02-27"), sp.id); s.deleteSpecial(sp.id); assert.equal(on("2027-02-28"), null);
});

test("holidays: an after-sunset start moves with the seasons, for holidays and normal schedules", () => {
  const { s, id, c } = rig();
  assert.equal(startOf("sunset", "2027-06-21"), (() => { const m = sunset("2027-06-21") + AFTER; return String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0"); })());
  assert.ok(startOf("sunset", "2027-06-21") > startOf("sunset", "2026-12-07"), "later in June than in December");
  assert.equal(eventFor(s.data, "2027-07-04").t1, startOf("sunset", "2027-07-04"));
  const x = cleanSchedule({ name: "Summer", kind: "theme", plays: id("Snowfall"), d1: "2027-06-01", d2: "2027-12-31", t1: "sunset", t2: "00:00", lights: LIGHTS }, s.data);
  assert.equal(x.t1, "sunset"); s.data.schedules.push({ id: "sum", ...x });
  const j = entries(s.data, "2027-06-10").find((e) => e.schedule.id === "sum"), w = entries(s.data, "2027-12-07").find((e) => e.schedule.id === "sum");
  assert.ok(j.schedule.t1 > w.schedule.t1); assert.equal(j.schedule.t1, startOf("sunset", "2027-06-10"));
  const [a, b] = span(j.schedule); assert.equal(b, 1440, "off at midnight");
  assert.equal(playing(s.data, "2027-06-10", a - 1).l1, undefined, "still daylight");
  assert.equal(playing(s.data, "2027-06-10", a).l1?.schedule, "sum");
  assert.equal(span({ t1: "sunset", t2: "00:00", d1: "2027-06-10" })[0], a);
});
