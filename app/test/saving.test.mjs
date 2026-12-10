import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AHEAD, addDays, clash, entries, isDate, playing } from "../shared/schedule.js";
import { Store } from "../server/store.mjs";
import { Auth } from "../server/auth.mjs";

// Five pretend lights (l1 to l5), added after the store starts: every starter theme gets all of them.
const LIGHTS = ["l1", "l2", "l3", "l4", "l5"], GARAGE = ["l3", "l4", "l5"];
const starters = JSON.parse(readFileSync(new URL("../server/starters.json", import.meta.url), "utf8"));
const dir = () => mkdtempSync(join(tmpdir(), "lights-"));
const NAMES = ["Christmas Present", "Candy Cane", "Snowfall", "Red And Green"];
const rig = (d = dir()) => {
  const c = { now: +new Date(2026, 11, 1, 20, 42) }, s = new Store(d, { starters, groups: [{ name: "Christmas Rotation", themes: NAMES }], now: () => c.now });
  if (!s.ids().length) for (const l of LIGHTS) s.saveDevice({ name: "Light " + l, driver: "pretend", bulbs: 20, route: [] });
  const id = (n) => s.themes().find((t) => t.name === n).id, g = s.groups()[0];
  const main = { name: "Christmas Lights", kind: "group", plays: g.id, d1: "2026-12-01", d2: "2027-01-01", t1: "17:00", t2: "23:00", lights: LIGHTS };
  const late = { name: "Garage Lights", kind: "theme", plays: id("Warm White"), d1: "2026-12-01", d2: "2027-01-01", t1: "23:00", t2: "01:00", lights: GARAGE };
  return { d, c, s, id, g, main, late };
};
const pick = (s, date, id) => s.all().nights[date]?.[id]?.theme;

test("a new app has the groups, no schedules, and an older file still opens", () => {
  const { s, d } = rig(); assert.equal(s.groups()[0].themes.length, 4); assert.equal(s.schedules().length, 0);
  const old = s.all(); for (const k of ["groups", "schedules", "nights", "decks", "settings"]) delete old[k];
  writeFileSync(join(d, "app.json"), JSON.stringify(old)); const again = new Store(d);
  assert.deepEqual([again.groups(), again.schedules(), again.settings().buttonColor], [[], [], "#8ec5ff"]);
});
test("groups: checks, rename, and both delete blocks", () => {
  const { s, id, g, main } = rig(); const two = [id("Halloween"), id("Candy Corn")];
  assert.throws(() => s.saveGroup({ name: " ", themes: two }), /name/); assert.throws(() => s.saveGroup({ name: "christmas rotation", themes: two }), /already/);
  assert.throws(() => s.saveGroup({ name: "x", themes: [two[0], two[0], "nope"] }), /two/);
  const h = s.saveGroup({ name: "Spooky", themes: two }); s.saveGroup({ name: "Spooky 2", themes: two }, h.id); assert.equal(s.groups()[1].name, "Spooky 2");
  s.saveSchedule(main); assert.throws(() => s.deleteGroup(g.id), /Christmas Lights/); s.deleteGroup(h.id); assert.throws(() => s.deleteGroup(h.id), /no longer/);
});
test("schedules: every bad input is refused and nothing is saved", () => {
  const { s, main } = rig();
  for (const bad of [null, { name: "" }, { kind: "warm" }, { plays: "nope" }, { d1: "2026-02-30" }, { d1: "2026-13-01" }, { d1: "soon" }, { d2: "2026-11-30" }, { t1: "24:00" }, { t1: "5pm" }, { t2: "17:00" }, { lights: [] }, { lights: ["x"] }, { lights: "l1" }])
    assert.throws(() => s.saveSchedule(bad && { ...main, ...bad }), Error, JSON.stringify(bad));
  assert.equal(s.schedules().length, 0); assert.ok(!isDate("2026-02-30") && isDate("2028-02-29"));
  const a = s.saveSchedule({ ...main, junk: 1 }); assert.ok(!("junk" in a)); assert.throws(() => s.saveSchedule({ ...main, name: "CHRISTMAS lights", t1: "03:00", t2: "04:00" }), /already/); assert.throws(() => s.saveSchedule(main, "nope"), /no longer/);
});
test("schedules: overlap warning, including past midnight, next nights and edges", () => {
  const { s, main, late } = rig(); const a = s.saveSchedule(main); s.saveSchedule(late); // 11 PM edge is not an overlap
  const x = { ...main, name: "X", on: true }, e = { code: "OVERLAP" };
  assert.throws(() => s.saveSchedule(x), e); s.saveSchedule(x, undefined, { allowOverlap: true });
  assert.throws(() => s.saveSchedule({ ...late, name: "Y", t1: "00:30", t2: "02:00" }), e); // last night's garage runs to 1 AM
  s.saveSchedule({ ...late, name: "Z", t1: "01:00", t2: "02:00" });
  s.saveSchedule({ ...late, name: "First Morning", d1: "2026-12-01", d2: "2026-12-01", t1: "00:30", t2: "00:45" }); // no garage the night before
  assert.throws(() => s.saveSchedule({ ...late, name: "Last Morning", d1: "2027-01-02", d2: "2027-01-02", t1: "00:30", t2: "00:45" }), e);
  s.saveSchedule({ ...x, name: "Off One", on: false }); assert.equal(clash(a, [a]), undefined);
});
test("nights: 14 ahead, no repeats in a round, none twice in a row, and shown nights keep their theme", () => {
  const { s, c, main } = rig(); const a = s.saveSchedule(main).id; let seen = [];
  for (let day = 0; day < 17; day++) {
    const today = s.today(), n = s.all().nights; for (let i = 0; i < AHEAD; i++) { const d = addDays(today, i), t = n[d]?.[a]?.theme; assert.ok(d > "2027-01-01" ? !t : t); if (seen[day + i]) assert.equal(t, seen[day + i]); seen[day + i] = t; }
    assert.ok(!n[addDays(today, AHEAD)]); c.now += 86400000; s.daily();
  }
  for (let i = 1; i < seen.length; i++) assert.notEqual(seen[i], seen[i - 1]);
  for (let i = 0; i + 4 <= seen.length; i += 4) { assert.ok(new Set(seen.slice(i, i + 4)).size >= 3); }
  const count = NAMES.map((n) => seen.filter((t) => t === s.themes().find((x) => x.name === n).id).length); assert.ok(Math.max(...count) - Math.min(...count) <= 2, String(count));
});
test("nights: choose, return to random, skip, and limits", () => {
  const { s, id, main, late } = rig(); const a = s.saveSchedule(main).id, b = s.saveSchedule(late).id;
  s.setNight("2026-12-24", a, id("Christmas Present")); assert.equal(pick(s, "2026-12-24", a), id("Christmas Present")); assert.ok(entries(s.all(), "2026-12-24")[0].chosen);
  s.setNight("2026-12-24", a, null); assert.equal(pick(s, "2026-12-24", a), undefined); // far: open again
  for (let i = 0; i < 20; i++) { const was = pick(s, "2026-12-05", a); s.setNight("2026-12-05", a, null); assert.notEqual(pick(s, "2026-12-05", a), was); }
  const was = pick(s, "2026-12-03", a); s.skipNight("2026-12-03", a, true); assert.ok(entries(s.all(), "2026-12-03")[0].skip); s.skipNight("2026-12-03", a, false); assert.equal(pick(s, "2026-12-03", a), was);
  s.setNight("2026-12-02", b, id("Halloween")); s.setNight("2026-12-02", b, null); assert.equal(entries(s.all(), "2026-12-02")[1].theme.name, "Warm White");
  for (const bad of [["2026-11-30", a], ["2027-01-02", a], ["junk", a], ["2026-12-02", "nope"]]) assert.throws(() => s.setNight(...bad, null));
  assert.throws(() => s.setNight("2026-12-02", a, "nope"), /theme/);
});
test("changing things keeps the calendar right", () => {
  const { s, id, g, main, late } = rig(); const a = s.saveSchedule(main).id, b = s.saveSchedule(late).id, all = () => Object.entries(s.all().nights).map(([, n]) => n[a]?.theme).filter(Boolean);
  s.setNight("2026-12-02", a, id("Halloween"));
  s.saveGroup({ name: g.name, themes: g.themes.slice(0, 2) }, g.id); assert.equal(all().length, 14); assert.equal(pick(s, "2026-12-02", a), id("Halloween")); assert.ok(all().every((t) => [...g.themes.slice(0, 2), id("Halloween")].includes(t)));
  assert.throws(() => s.deleteTheme(id("Warm White")), /Garage Lights/);
  s.deleteTheme(g.themes[0]); assert.ok(!all().includes(g.themes[0])); assert.equal(all().length, 14); assert.throws(() => s.deleteTheme(g.themes[1]), /only theme/);
  s.saveSchedule({ ...main, kind: "theme", plays: id("Snowfall") }, a); assert.deepEqual(all(), [id("Halloween")]); assert.equal(entries(s.all(), "2026-12-04")[0].theme.name, "Snowfall");
  s.switchSchedule(a, false); assert.deepEqual(entries(s.all(), "2026-12-04").map((e) => e.schedule.id), [b]);
  s.sortSchedules([b, a]); assert.equal(s.schedules()[0].id, b); for (const bad of [[a], [a, a], null, [a, "x"]]) assert.throws(() => s.sortSchedules(bad));
  s.deleteSchedule(a); assert.equal(Object.keys(s.all().nights).length, 0); assert.equal(s.schedules().length, 1);
});
test("playing: per light, higher schedule wins, past midnight belongs to the night before", () => {
  const { s, id, main, late } = rig(); const a = s.saveSchedule(main).id, b = s.saveSchedule(late).id, at = (d, h, m = 0) => playing(s.all(), d, h * 60 + m);
  assert.deepEqual(at("2026-12-01", 16, 59), {}); assert.equal(Object.keys(at("2026-12-01", 17)).length, 5); assert.deepEqual(at("2026-12-01", 20, 42).l1, { theme: pick(s, "2026-12-01", a), schedule: a, night: "2026-12-01", until: 138 });
  assert.deepEqual(Object.keys(at("2026-12-01", 23)), GARAGE); assert.equal(at("2026-12-02", 0, 59)["l3"].night, "2026-12-01"); assert.deepEqual(at("2026-12-02", 1), {}); assert.deepEqual(at("2026-12-01", 0, 30), {}); assert.equal(Object.keys(at("2027-01-02", 0, 30)).length, 3);
  s.skipNight("2026-12-01", b, true); assert.deepEqual(at("2026-12-02", 0, 30), {});
  const eve = s.saveSchedule({ ...main, name: "Eve", kind: "theme", plays: id("Candy Cane"), d1: "2026-12-01", d2: "2026-12-01", lights: ["l1"] }, undefined, { allowOverlap: true }).id;
  assert.equal(at("2026-12-01", 18).l1.schedule, a); s.sortSchedules([eve, a, b]); assert.equal(at("2026-12-01", 18).l1.schedule, eve); assert.equal(at("2026-12-01", 18).l2.schedule, a);
  s.skipNight("2026-12-01", eve, true); assert.equal(at("2026-12-01", 18).l1.schedule, a);
});
test("everything survives a restart, and settings are checked", () => {
  const { s, d, main } = rig(); s.saveSchedule(main); s.saveSettings({ buttonColor: "#D3122F" });
  for (const bad of [{ buttonColor: "red" }, { buttonColor: "#12345" }, { buttonColor: "#123456;}" }, { place: { lat: 91, lon: 0 } }, { place: { lat: "x", lon: 2 } }, { place: {} }]) assert.throws(() => s.saveSettings(bad));
  s.saveSettings({ place: { lat: 40.7128, lon: -74.006 } }); assert.deepEqual(s.settings(), { buttonColor: "#d3122f", place: { lat: 40.71, lon: -74.01 }, setup: { example: false, hidden: false } }); // a change to one setting keeps the other
  s.saveSettings({ place: { lat: 39.8, lon: -89.64, name: "  Springfield,  Illinois " } }); assert.deepEqual(s.settings().place, { lat: 39.8, lon: -89.64, name: "Springfield, Illinois" }); // the city it was found by is kept
  s.saveSettings({ setup: { example: true } }); s.saveSettings({ setup: { hidden: true } }); assert.deepEqual(s.settings().setup, { example: true, hidden: true }); // Get Started: each choice is kept on its own
  s.saveSettings({ setup: { example: "yes" } }); assert.equal(s.settings().setup.example, true); // only true or false changes it
  const again = new Store(d); assert.deepEqual(again.all(), s.all()); assert.equal(again.settings().buttonColor, "#d3122f");
});

test("login: created once, device remembered across restarts, log out one or all", async () => {
  const d = dir(), a = new Auth(d); assert.ok(!a.hasPassword); await assert.rejects(a.login("whatever1"), { code: "NONE" });
  for (const bad of ["short", "", null, "x".repeat(201)]) await assert.rejects(a.create(bad), { code: "BAD" });
  const both = await Promise.allSettled([a.create("first password", a.setupCode), a.create("second password", a.setupCode)]); assert.deepEqual(both.map((x) => x.status), ["fulfilled", "rejected"]);
  const t1 = both[0].value; await assert.rejects(a.create("another one", a.setupCode), { code: "EXISTS" });
  const b = new Auth(d); assert.ok(b.isLoggedIn(t1)); const t2 = await b.login("first password"); for (const bad of ["", null, undefined, "x", t1 + "x"]) assert.ok(!b.isLoggedIn(bad));
  b.logout(t1); assert.deepEqual([b.isLoggedIn(t1), b.isLoggedIn(t2)], [false, true]); b.logoutAll(); assert.ok(!b.isLoggedIn(t2)); assert.ok(new Auth(d).hasPassword);
  const raw = readFileSync(join(d, "login.json"), "utf8"); for (const x of ["first password", t1, t2]) assert.ok(!raw.includes(x));
});
test("login: five wrong tries means a wait, even all at once, and the right one clears it", async () => {
  let now = 0; const a = new Auth(dir(), { now: () => now }); const t = await a.create("the password", a.setupCode);
  for (let i = 0; i < 4; i++) await assert.rejects(a.login("wrong"), { code: "WRONG" }); await a.login("the password");
  const many = await Promise.allSettled(Array.from({ length: 12 }, () => a.login("guess"))); assert.ok(many.every((x) => x.status === "rejected")); assert.equal(many.filter((x) => x.reason.code === "WAIT").length >= 7, true);
  await assert.rejects(a.login("the password"), { code: "WAIT" }); assert.ok(a.isLoggedIn(t)); now = 60001; await assert.rejects(a.login("wrong"), { code: "WAIT" }); now = 130000; await a.login("the password"); await assert.rejects(a.login("wrong"), { code: "WRONG" });
});
test("login: changing the password needs the current one and logs out other devices", async () => {
  const a = new Auth(dir()), t1 = await a.create("the password", a.setupCode), t2 = await a.login("the password");
  await assert.rejects(a.change("nope", "the password", "new password"), { code: "LOGIN" }); await assert.rejects(a.change(t1, "wrong", "new password"), { code: "WRONG" }); await assert.rejects(a.change(t1, "the password", "short"), { code: "BAD" });
  await a.change(t1, "the password", "new password"); assert.deepEqual([a.isLoggedIn(t1), a.isLoggedIn(t2)], [true, false]); await assert.rejects(a.login("the password"), { code: "WRONG" }); await a.login("new password");
});
test("login: not in backups, a damaged file never reopens the create screen, reset keeps themes", async () => {
  const { d, s } = rig(), a = new Auth(d); await a.create("the password", a.setupCode); s.daily();
  for (const f of readdirSync(join(d, "backups"))) assert.ok(!readFileSync(join(d, "backups", f), "utf8").includes("salt"));
  execFileSync(process.execPath, [fileURLToPath(new URL("../tools/reset-password.mjs", import.meta.url)), d]); assert.ok(!existsSync(join(d, "login.json")) && existsSync(join(d, "app.json"))); assert.ok(!new Auth(d).hasPassword);
  for (const bad of ["{broken", "{}", "null"]) { writeFileSync(join(d, "login.json"), bad); assert.throws(() => new Auth(d), bad); }
});
test("starter groups only name real themes", () => {
  const groups = JSON.parse(readFileSync(new URL("../server/starter-groups.json", import.meta.url), "utf8")), s = new Store(dir(), { starters, groups });
  for (const [i, g] of groups.entries()) { assert.ok(g.themes.length >= 2, g.name); assert.equal(s.groups()[i].themes.length, g.themes.length, g.name); }
});
test("nights: with a big group, a theme does not come back within 3 nights", async () => {
  const { draw, spreadFor } = await import("../shared/schedule.js");
  assert.deepEqual([2, 3, 4, 5, 7, 10, 30].map(spreadFor), [1, 1, 1, 2, 3, 3, 3]);
  for (let run = 0; run < 20; run++) {
    const g = { themes: "abcdefghij".split("") }, s = { id: "x" }, data = { nights: { "2026-12-05": { x: { theme: "c" } } }, decks: {} }, days = [];
    for (let i = 0; i < 40; i++) { const d = addDays("2026-12-01", i); if (!data.nights[d]) (data.nights[d] = {}).x = { theme: draw(data, d, s, g) }; days.push(data.nights[d].x.theme); }
    for (let i = 0; i < days.length; i++) for (let k = 1; k <= 3 && i + k < days.length; k++) assert.notEqual(days[i], days[i + k], run + " " + days.join(""));
  }
});
test("playlists: checks, plays in order with its own minutes, loops, and delete rules", () => {
  const { s, c, id, main } = rig(), A = id("Candy Cane"), B = id("Snowfall"), C = id("Red And Green");
  assert.throws(() => s.savePlaylist({ name: "Eve", items: [{ theme: A, min: 15 }] }), /two themes/);
  assert.throws(() => s.savePlaylist({ name: "Eve", items: [{ theme: A, min: 0 }, { theme: B, min: 10 }] }), /Minutes/);
  assert.throws(() => s.savePlaylist({ name: "Eve", items: [{ theme: A, min: 1.5 }, { theme: B, min: 10 }] }), /Minutes/);
  assert.throws(() => s.savePlaylist({ name: "Eve", items: [{ theme: "nope", min: 5 }, { theme: B, min: 10 }] }), /theme/);
  const p = s.savePlaylist({ name: "Christmas Eve", items: [{ theme: A, min: 15 }, { theme: B, min: 10 }, { theme: C, min: 20 }] });
  assert.throws(() => s.savePlaylist({ name: "christmas eve", items: p.items }), /already used/);
  const sch = s.saveSchedule({ ...main, name: "Eve Show", kind: "playlist", plays: p.id, d1: "2026-12-24", d2: "2026-12-24", t1: "17:00", t2: "23:00" });
  const at = (h, m) => playing(s.all(), "2026-12-24", h * 60 + m).l1;
  assert.equal(at(17, 0).theme, A); assert.equal(at(17, 0).next, 15); assert.equal(at(17, 0).until, 360);
  assert.equal(at(17, 14).theme, A); assert.equal(at(17, 15).theme, B); assert.equal(at(17, 25).theme, C); assert.equal(at(17, 44).theme, C);
  assert.equal(at(17, 45).theme, A); assert.equal(at(22, 59).next, 1); assert.equal(at(23, 0), undefined); // loops every 45 minutes, ends with the schedule
  assert.equal(entries(s.all(), "2026-12-24")[0].playlist.name, "Christmas Eve"); assert.equal(entries(s.all(), "2026-12-24")[0].theme, null);
  s.setNight("2026-12-24", sch.id, B); assert.equal(at(17, 0).theme, B); assert.equal(at(17, 30).theme, B); s.setNight("2026-12-24", sch.id, null); assert.equal(at(17, 30).theme, C); // one theme for the night, then back
  assert.throws(() => s.deletePlaylist(p.id), /Eve Show/);
  s.deleteTheme(B); assert.deepEqual(s.playlists()[0].items.map((it) => it.theme), [A, C]); assert.equal(at(17, 14).theme, A); assert.equal(at(17, 15).theme, C); // the rest close up
  s.savePlaylist({ name: "Two", items: [{ theme: C, min: 5 }, { theme: C, min: 5 }] }); assert.throws(() => s.deleteTheme(C), /only theme in: Two/);
  s.deleteSchedule(sch.id); s.deletePlaylist(p.id); assert.deepEqual(s.playlists().map((x) => x.name), ["Two"]);
  const again = new Store(rig().d); assert.deepEqual(again.playlists(), []); c.now += 0;
});

test("a night can play a playlist instead: plays in order, is not re-picked, goes back, and blocks deleting the playlist", () => {
  const { s, id, main } = rig(), A = id("Candy Cane"), B = id("Snowfall");
  const p = s.savePlaylist({ name: "Classic", items: [{ theme: A, min: 20 }, { theme: B, min: 10 }] }), sch = s.saveSchedule(main), D = "2026-12-06";
  const at = (h, m) => playing(s.all(), D, h * 60 + m).l1;
  assert.throws(() => s.playNightPlaylist(D, sch.id, "nope"), /playlist/);
  assert.throws(() => s.playNightPlaylist("2026-11-30", sch.id, p.id), /does not run|over/);
  s.skipNight(D, sch.id, true); s.playNightPlaylist(D, sch.id, p.id);
  const e = entries(s.all(), D)[0];
  assert.equal(e.skip, false); assert.equal(e.theme, null); assert.equal(e.playlist.name, "Classic"); assert.equal(e.nightPlaylist, true); assert.equal(e.group, null);
  assert.equal(at(17, 0).theme, A); assert.equal(at(17, 20).theme, B); assert.equal(at(17, 30).theme, A); // its own order and minutes, looping
  s.daily(); assert.equal(s.all().nights[D][sch.id].playlist, p.id); assert.equal(pick(s, D, sch.id), undefined); // not filled with a random pick
  assert.throws(() => s.deletePlaylist(p.id), /Dec 6/);
  s.setNight(D, sch.id, B); assert.equal(s.all().nights[D][sch.id].playlist, undefined); assert.equal(at(17, 30).theme, B); // one theme instead
  s.playNightPlaylist(D, sch.id, p.id); s.setNight(D, sch.id, null); assert.equal(entries(s.all(), D)[0].nightPlaylist, false); assert.ok(pick(s, D, sch.id)); // back to the group
  s.deletePlaylist(p.id); assert.deepEqual(s.playlists(), []);
});
