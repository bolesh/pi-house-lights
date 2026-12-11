// Audit 002 regression tests: TUYA-007 (what counts as an answer), TUYA-008 (the light check), TUYA-009 (reading a broken-up stream),
// WLED-005 (WLED's replies). Tuya messages are built by hand (fixtures/tuya.mjs); WLED replies follow the JSON API docs (fixtures/wled.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { TuyaLight, unpack, checkDps, CMD } from "../server/drivers/tuya.mjs";
import { Wled, isState, isInfo } from "../server/drivers/wled.mjs";
import { makeDriver } from "../server/drivers/index.mjs";
import { testHome } from "./fixtures/home.mjs";
import { fromLight, tuyaLight, normal, DPS, LK, ID, IP } from "./fixtures/tuya.mjs";
import { fakeWled, reply, INFO } from "./fixtures/wled.mjs";

const KEY = Buffer.from(LK, "latin1");
const light = (f, v = "3.3", o = {}) => new TuyaLight({ id: ID, host: IP, key: LK, version: v, connect: f.connect, waitMs: 250, home: testHome(), ...o });
const isQ = (m) => m.cmd === CMD.DP_QUERY || m.cmd === CMD.DP_QUERY_NEW, isC = (m) => m.cmd === CMD.CONTROL || m.cmd === CMD.CONTROL_NEW;

// ---------- TUYA-007: what counts as an answer ----------
test("TUYA-007: every message from a light carries a return code (tinytuya always reads one); one without is malformed, never an answer", async () => {
  const p = JSON.stringify({ dps: { 20: true } });
  for (const v of ["3.3", "3.4", "3.5"]) {
    const ok = unpack(v, KEY, fromLight(v, KEY, 3, CMD.STATUS, 0, p)).msgs[0];
    assert.deepEqual([ok.ret, ok.bad, ok.payload.toString()], [0, null, p], v);
    const none = unpack(v, KEY, fromLight(v, KEY, 3, CMD.STATUS, null, p)).msgs[0];
    assert.ok(none.bad && none.payload === null && none.ret === null, v + ": no return code");
  }
  for (const v of ["3.3", "3.4", "3.5"]) {
    const f = tuyaLight(v, (m, r) => (isC(m) ? r(m.cmd, null, JSON.stringify({ dps: { 20: true } })) : normal(m, r))), l = light(f, v);
    await assert.rejects(l.setPower(true), /could not be trusted: it has no return code/, v);
    l.close();
  }
});

test("TUYA-007: the light's empty acknowledgement completes a command (3.3: the 28-byte null ack), for 3.3, 3.4 and 3.5", async () => {
  assert.equal(fromLight("3.3", KEY, 1, CMD.CONTROL, 0, "").length, 28);
  for (const v of ["3.3", "3.4", "3.5"]) {
    const f = tuyaLight(v), l = light(f, v);
    await l.setPower(true); await l.setColor([0, 0, 255]);
    assert.deepEqual(f.sets(), [{ 20: true }, { 21: "colour", 24: "00f003e803e8" }], v);
    l.close();
  }
});

test("TUYA-007: 3.5 lights number their replies themselves; replies still match, even with a question and a command at once", async () => {
  const f = tuyaLight("3.5"), l = light(f, "3.5");
  await l.setPower(true);
  const [st] = await Promise.all([l.status(), l.setColor([255, 0, 0])]);
  assert.deepEqual(st, { on: true }); assert.deepEqual(f.sets().at(-1), { 21: "colour", 24: "000003e803e8" });
  l.close();
  // 3.3 / 3.4: a reply with another sequence number is not this command's answer.
  const g = tuyaLight("3.3", (m, r, raw) => (isC(m) ? raw(fromLight("3.3", KEY, m.seq + 7, m.cmd, 0, "")) : normal(m, r))), k = light(g);
  await assert.rejects(k.setPower(true), /^Error: not responding$/);
  k.close();
});

test("TUYA-007: an error text, or anything but JSON, is a failure even with return code 0, and nothing is remembered as sent", async () => {
  let bad = "data unvalid";
  const f = tuyaLight("3.3", (m, r) => (isC(m) && bad ? r(m.cmd, 0, bad) : normal(m, r))), l = light(f);
  await assert.rejects(l.setColor([255, 0, 0]), /refused the command \(data unvalid\)/);
  bad = "\u0001\u0002 not json"; await assert.rejects(l.setColor([255, 0, 0]), /refused the command/);
  bad = null; await l.setColor([255, 0, 0]); await l.setColor([255, 0, 0]);
  assert.equal(f.sets().length, 3, "sent again after each failure, then once more only when it worked");
  l.close();
});

test("TUYA-007: a reply that reports a different power or mode than was sent is a failure", async () => {
  const f = tuyaLight("3.4", (m, r) => (isC(m) ? r(m.cmd, 0, JSON.stringify({ protocol: 4, t: 1, data: { dps: { 20: false } } })) : normal(m, r))), l = light(f, "3.4");
  await assert.rejects(l.setPower(true), /reported power false after being sent true/);
  l.close();
  const g = tuyaLight("3.3", (m, r) => (isC(m) ? r(m.cmd, 0, JSON.stringify({ devId: ID, dps: { 20: true, 21: "colour" } })) : normal(m, r))), k = light(g);
  await k.setPower(true); await k.setColor([0, 255, 0]); assert.equal(g.sets().length, 2, "a reply with matching data points is fine");
  k.close();
});

test("TUYA-007: the light's own news (a status push, command 8) or a reply to another command never completes a command", async () => {
  for (const send of [(m, raw) => raw(fromLight("3.3", KEY, m.seq, CMD.STATUS, 0, JSON.stringify({ dps: { 20: true } }))), (m, raw) => raw(fromLight("3.3", KEY, m.seq, CMD.DP_QUERY, 0, JSON.stringify({ dps: DPS })))]) {
    const f = tuyaLight("3.3", (m, r, raw) => (isC(m) ? send(m, raw) : normal(m, r))), l = light(f);
    await assert.rejects(l.setPower(true), /^Error: not responding$/);
    l.close();
  }
});

test("TUYA-007: a status question accepts an empty acknowledgement first, but only the data points answer it", async () => {
  const f = tuyaLight("3.3", (m, r) => { if (isQ(m)) { r(m.cmd, 0, ""); r(m.cmd, 0, JSON.stringify({ dps: { ...DPS, 20: false } })); } else normal(m, r); }), l = light(f);
  assert.deepEqual(await l.status(), { on: false }); l.close();
  const g = tuyaLight("3.3", (m, r) => (isQ(m) ? r(m.cmd, 0, "") : normal(m, r))), k = light(g);
  assert.equal(await k.status(), null, "an acknowledgement alone is no answer"); k.close();
  const h = tuyaLight("3.3", (m, r) => (isQ(m) ? r(m.cmd, 0, JSON.stringify({ dps: { ...DPS, 20: "on" } })) : normal(m, r))), j = light(h);
  assert.equal(await j.status(), null, "power must be true or false, never guessed"); j.close();
});

// ---------- TUYA-008: the light check ----------
test("TUYA-008: the check needs data points 20, 21 and 24, each holding the right kind of value", () => {
  assert.deepEqual(checkDps(DPS), { fits: true });
  assert.match(checkDps({ 20: true, 24: "000003e803e8" }).why, /no data point 21/);
  assert.match(checkDps({}).why, /no data point 20, 21, 24 \(its data points are none\)/);
  for (const [k, v] of [["20", "true"], ["20", 1], ["21", 1], ["24", "red"], ["24", "000003e803e"], ["24", 12]]) assert.match(checkDps({ ...DPS, [k]: v }).why, new RegExp(`data point ${k} `), `${k}=${v}`);
});

test("TUYA-008: missing 21, wrong kinds of values, no data points and no answer: refused, and nothing is sent", async () => {
  const cases = [
    [{ dps: { 20: true, 24: "000003e803e8" } }, /no data point 21/],
    [{ dps: { ...DPS, 24: "red" } }, /data point 24 \("red"\) holds something else/],
    [{ dps: { ...DPS, 20: "true" } }, /data point 20/],
    [{ dps: {} }, /no data point 20, 21, 24/],
    [{ devId: ID }, /had no data points/],
    ["data unvalid", /device22/],
    [null, /did not say which settings it uses \(no answer to the status question\)/],
  ];
  for (const [answer, why] of cases) {
    const f = tuyaLight("3.3", (m, r) => { if (!isQ(m)) return normal(m, r); if (answer !== null) r(m.cmd, 0, typeof answer === "string" ? answer : JSON.stringify(answer)); }), l = light(f);
    await assert.rejects(l.setPower(true), why, JSON.stringify(answer));
    await assert.rejects(l.setColor([255, 0, 0]), why);
    assert.deepEqual(f.sets(), [], "nothing sent: " + JSON.stringify(answer));
    l.close();
  }
});

test("TUYA-008: Light Check set to Experimental drives a light that cannot be checked (noted in the log), never one that does not fit", async () => {
  const said = [];
  const quiet = tuyaLight("3.3", (m, r) => { if (!isQ(m)) normal(m, r); }), q = light(quiet, "3.3", { unverified: true, log: (m) => said.push(m) });
  await q.setPower(true); assert.deepEqual(quiet.sets(), [{ 20: true }]); assert.match(said.join(), /could not be checked .*experimental/);
  q.close();
  const other = tuyaLight("3.3", (m, r) => (isQ(m) ? r(m.cmd, 0, JSON.stringify({ dps: { 1: true, 2: "white" } })) : normal(m, r))), o = light(other, "3.3", { unverified: true });
  await assert.rejects(o.setPower(true), /not one the app can drive/); assert.deepEqual(other.sets(), []);
  o.close();
  // The saved setting reaches the driver.
  const d = { driver: "tuya", device: ID, host: IP, key: LK, version: "3.3", check: "experimental" };
  assert.equal(makeDriver(d, { log: () => {}, home: testHome() }).oneColor, true);
});

test("TUYA-008 / TUYA-009: after the connection drops (the light may have restarted), the check and the power state are not trusted from before", async () => {
  const f = tuyaLight("3.3"), l = light(f);
  await l.setPower(true); await l.setColor([255, 0, 0]);
  assert.equal(f.queries(), 1);
  f.socks[0].destroy(); await new Promise((r) => setTimeout(r, 5)); // the light restarts
  await l.setColor([255, 0, 0]); // same color: sent again, with power, after checking the light again
  assert.equal(f.queries(), 2);
  assert.deepEqual(f.sets().at(-1), { 20: true, 21: "colour", 24: "000003e803e8" });
  await l.setColor([0, 0, 0]); f.socks[1].destroy(); await new Promise((r) => setTimeout(r, 5));
  await l.setColor([0, 0, 0]); assert.deepEqual(f.sets().at(-1), { 20: false }, "dark again after the restart: off is sent again");
  l.close();
});

// ---------- TUYA-009: reading a broken-up stream ----------
const feed = (v, chunks) => { let rest = Buffer.alloc(0); const msgs = []; let max = 0; for (const c of chunks) { const r = unpack(v, KEY, Buffer.concat([rest, c])); rest = r.rest; msgs.push(...r.msgs); max = Math.max(max, rest.length); } return { msgs, rest, max }; };

test("TUYA-009: garbage, then a message split at every possible point, in both kinds of message (55AA and 6699)", () => {
  const p = JSON.stringify({ dps: { 20: true } });
  for (const v of ["3.3", "3.5"]) {
    const m = fromLight(v, KEY, 42, CMD.STATUS, 0, p);
    for (const junk of [Buffer.from([7, 7, 7]), Buffer.from([1, 0]), Buffer.from([9, 0, 0]), Buffer.from([0, 0, 0x55]), Buffer.from([0, 0, 0x66]), Buffer.from([0x55, 0xaa, 0, 0])]) {
      const all = Buffer.concat([junk, m]);
      for (let i = 1; i < all.length; i++) {
        const { msgs } = feed(v, [all.subarray(0, i), all.subarray(i)]);
        assert.equal(msgs.length, 1, `${v} junk ${junk.toString("hex")} split at ${i}`);
        assert.deepEqual([msgs[0].bad, msgs[0].seq, msgs[0].payload.toString()], [null, 42, p], `${v} split at ${i}`);
      }
    }
    // The start marker itself cut in two, after junk: every split inside it.
    for (let i = 1; i < 4; i++) {
      const { msgs } = feed(v, [Buffer.concat([randomBytes(20).fill(3), m.subarray(0, i)]), m.subarray(i)]);
      assert.equal(msgs.length, 1, `${v} marker cut after ${i} bytes`);
    }
  }
});

test("TUYA-009: several messages at once, one byte at a time, malformed ones in between, and the buffer stays small", () => {
  const a = fromLight("3.3", KEY, 1, CMD.STATUS, 0, '{"dps":{"20":true}}'), b = fromLight("3.3", KEY, 2, CMD.CONTROL, 0, "");
  const badLen = Buffer.from(a); badLen.writeUInt32BE(5, 12); // a length too small to be real
  const noEnd = Buffer.from(b); noEnd.writeUInt32BE(0x12345678, noEnd.length - 4);
  const stream = Buffer.concat([a, randomBytes(9).fill(1), badLen, b, noEnd, Buffer.from([0, 0]), a]);
  for (const size of [1, 2, 3, 5, 7, 64, stream.length]) {
    const chunks = []; for (let i = 0; i < stream.length; i += size) chunks.push(stream.subarray(i, i + size));
    const { msgs } = feed("3.3", chunks), good = msgs.filter((x) => !x.bad);
    assert.deepEqual(good.map((x) => x.seq), [1, 2, 1], `chunks of ${size}`);
  }
  const { rest, max } = feed("3.3", Array.from({ length: 64 }, () => Buffer.alloc(16 * 1024, 0)));
  assert.ok(rest.length <= 3 && max <= 3, `a megabyte of zeros keeps at most 3 bytes (kept ${max})`);
});

// ---------- WLED-005: WLED's replies ----------
test("WLED-005: states and info are checked against the WLED JSON API, not just \"some JSON\"", () => {
  const f = fakeWled();
  assert.ok(isInfo(INFO)); assert.ok(isState(f.state));
  for (const s of [{ success: true }, { on: true }, { on: "true", bri: 128, seg: [] }, { on: true, bri: 300, seg: [] }, { on: true, bri: 1.5, seg: [] }, { on: true, bri: 128, seg: "x" }, { error: 9 }, { status: "ok", power: "on" }, [], null]) assert.ok(!isState(s), JSON.stringify(s));
  for (const i of [{ ...INFO, brand: "Tasmota" }, { ...INFO, brand: undefined }, { ...INFO, ver: 15 }, { ...INFO, leds: { count: 0 } }, { ...INFO, leds: null }, { name: "router" }]) assert.ok(!isInfo(i), JSON.stringify(i));
});

const wled = (http, o = {}) => { const packets = []; return { w: new Wled(IP, { bulbs: 3, http, udp: async (b) => packets.push(b), home: testHome(), ...o }), packets }; };
const C3 = [[1, 2, 3], [1, 2, 3], [1, 2, 3]];

test("WLED-005: another device that answers with JSON is not taken for WLED: not responsive, no colors sent, status unknown", async () => {
  const others = [
    async (u) => reply(u.endsWith("/json/info") ? { name: "printer", status: "ok" } : { on: true }), // not WLED's info
    async (u) => reply(u.endsWith("/json/info") ? INFO : { success: true }), // WLED-like info, but no state
    async (u) => reply(u.endsWith("/json/info") ? INFO : { on: true, power: 1 }), // a state without bri and seg
  ];
  for (const http of others) {
    const { w, packets } = wled(http);
    await assert.rejects(w.setPower(true), /not like a WLED controller/);
    await assert.rejects(w.setColors(C3), /not like a WLED controller/); assert.equal(packets.length, 0);
    assert.equal(await w.status(), null);
  }
});

test("WLED-005: status never reads a missing or odd \"on\" as off; a POST must show what was asked", async () => {
  const f = fakeWled();
  for (const on of [undefined, "false", 0, null]) {
    const { w } = wled(async (u, o) => (u.endsWith("/json/state") && !o.body ? reply({ ...f.state, on }) : f.http(u, o)));
    assert.equal(await w.status(), null, String(on));
  }
  const ok = wled(f.http).w; await ok.setPower(false); assert.deepEqual(await ok.status(), { on: false });
  await ok.setPower(true); assert.deepEqual(await ok.status(), { on: true });
  const stuck = wled(async (u, o) => (o.body ? reply({ ...f.state, on: false }) : f.http(u, o))).w;
  await assert.rejects(stuck.setPower(true), /did not turn on/);
});

test("WLED-005: refused replies are let go at once (body cancelled), and the identity is checked again when the address changes", async () => {
  for (const [r, why] of [[reply("", { status: 302, headers: { location: "http://192.168.50.99/" } }), /redirect/], [reply("err", { status: 500 }), /answered 500/], [reply("{}", { headers: { "content-length": "999999999" } }), /too big/]]) {
    const { w } = wled(async () => r);
    await assert.rejects(w.setPower(true), why); assert.ok(r.cancelled, String(why));
  }
  const big = reply("x".repeat(70 * 1024)); await assert.rejects(wled(async () => big).w.setPower(true), /too big/);
  let t = 0, addr = "192.168.50.31";
  const f = fakeWled(), named = new Wled("wled-roof.local", { bulbs: 3, http: f.http, udp: async () => {}, home: testHome(), now: () => t, lookup: async () => ({ address: addr, family: 4 }) });
  await named.setPower(true); await named.setPower(true);
  assert.equal(f.calls.filter((c) => c[0].endsWith("/json/info")).length, 1, "asked once per address");
  addr = "192.168.50.32"; t = 61000;
  await named.setPower(true);
  assert.deepEqual(f.calls.filter((c) => c[0].endsWith("/json/info")).map((c) => c[0]), ["http://192.168.50.31/json/info", "http://192.168.50.32/json/info"]);
});

test("WLED-006: when the name points to a new address, no color goes there until that exact address answers as WLED", async () => {
  let t = 0, addr = "192.168.50.31", other = false;
  const f = fakeWled(), log = [];
  const http = async (u, o) => { log.push("http " + u.replace(/^http:\/\//, "")); return other && u.includes("192.168.50.32") ? reply(u.endsWith("/json/info") ? { name: "printer" } : { ok: 1 }) : f.http(u, o); };
  const w = new Wled("wled-roof.local", { bulbs: 3, http, udp: async (b, ip) => { log.push("udp " + ip); }, home: testHome(), now: () => t, lookup: async () => ({ address: addr, family: 4 }) });
  await w.setColors(C3);
  assert.deepEqual(log, ["http 192.168.50.31/json/info", "http 192.168.50.31/json/state", "udp 192.168.50.31"]);
  // Within CHECK_MS on the same address: colors only, no new check.
  t = 5000; log.length = 0; await w.setColors(C3); assert.deepEqual(log, ["udp 192.168.50.31"]);
  // A routine state check at 55 s (the old address), then the name now points to another device at 61 s: inside the 15 s window
  // of that check, which was made at the OLD address, so it must not count for the new one.
  t = 55000; log.length = 0; await w.setColors(C3); assert.deepEqual(log, ["http 192.168.50.31/json/state", "udp 192.168.50.31"]);
  addr = "192.168.50.32"; other = true; t = 61000; log.length = 0;
  await assert.rejects(w.setColors(C3), /not like a WLED controller/);
  assert.ok(!log.some((x) => x.startsWith("udp")), "nothing sent to the unchecked address: " + log.join(", "));
  assert.equal(log[0], "http 192.168.50.32/json/info");
  // The new address is a real WLED: it is checked first, then colors go to it (and only to it).
  other = false; log.length = 0; t = 62000;
  await w.setColors(C3);
  assert.deepEqual(log, ["http 192.168.50.32/json/info", "http 192.168.50.32/json/state", "udp 192.168.50.32"]);
});
