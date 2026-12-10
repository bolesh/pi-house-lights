// Audit 001 regression tests for the WLED and Tuya drivers: WLED-001..004, SEC-005, TUYA-001..006.
// Tuya replies here are built by hand from the protocol layout (header, return code, AES, CRC32 / HMAC / GCM, end marker) with Node's crypto,
// not with the driver's own pack(), so a mistake in pack() cannot hide the same mistake in unpack().
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import zlib from "node:zlib";
import { createCipheriv, createHmac, randomBytes } from "node:crypto";
import * as E from "../shared/engine.js";
import { Wled, readCapped } from "../server/drivers/wled.mjs";
import { TuyaLight, unpack, crc32, CMD } from "../server/drivers/tuya.mjs";
import { Player } from "../server/player.mjs";
import { testHome } from "./fixtures/home.mjs";
import { fakeWled, reply } from "./fixtures/wled.mjs";

const LK = "a1b2c3d4e5f6g7h8", KEY = Buffer.from(LK, "latin1"), ID = "bf1234567890abcdefgh", IP = "192.168.50.60";
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const aesEcb = (key, data) => { const c = createCipheriv("aes-128-ecb", key, null); return Buffer.concat([c.update(data), c.final()]); };
const CRC = zlib.crc32 ?? crc32; // Node's own CRC32 when it has one (Node 22+); ours is checked against the standard check value below

/** A message from the light, built by hand. v: "3.3" | "3.4" | "3.5". body: what follows the return code (plain text, or encrypted here). */
function fromLight(v, key, seq, cmd, ret, payload, { encrypt = true, version = false } = {}) {
  if (v === "3.5") {
    const head = Buffer.concat([u32(0x00006699), Buffer.from([0, 0]), u32(seq), u32(cmd)]), iv = randomBytes(12);
    const plain = Buffer.concat([u32(ret), payload]);
    const len = 12 + plain.length + 16 + 4, h = Buffer.concat([head, u32(len)]);
    const c = createCipheriv("aes-128-gcm", key, iv); c.setAAD(h.subarray(4));
    const enc = Buffer.concat([c.update(plain), c.final()]);
    return Buffer.concat([h, iv, enc, c.getAuthTag(), u32(0x00009966)]);
  }
  let body = encrypt ? aesEcb(key, payload) : payload;
  if (version) body = Buffer.concat([Buffer.from(v), Buffer.alloc(12), body]);
  const data = Buffer.concat([u32(ret), body]), sumLen = v === "3.4" ? 32 : 4;
  const head = Buffer.concat([u32(0x000055aa), u32(seq), u32(cmd), u32(data.length + sumLen + 4)]);
  const sum = v === "3.4" ? createHmac("sha256", key).update(Buffer.concat([head, data])).digest() : u32(CRC(Buffer.concat([head, data])));
  return Buffer.concat([head, data, sum, u32(0x0000aa55)]);
}

// ---------- Tuya: reading messages ----------
test("TUYA-002: hand-built 3.3 / 3.4 / 3.5 messages are read; any damage makes them untrusted", () => {
  assert.equal(crc32(Buffer.from("123456789")), 0xcbf43926);
  const p = Buffer.from('{"dps":{"20":true}}');
  for (const v of ["3.3", "3.4", "3.5"]) {
    const m = fromLight(v, KEY, 5, CMD.STATUS, 0, p, { version: v === "3.3" });
    const ok = unpack(v, KEY, m).msgs[0];
    assert.deepEqual([ok.seq, ok.cmd, ok.ret, ok.bad, ok.payload.toString()], [5, CMD.STATUS, 0, null, p.toString()], v);
    // Flip one byte anywhere in the data or checksum: never trusted.
    for (const at of [20, m.length - 9]) {
      const bad = Buffer.from(m); bad[at] ^= 1;
      const r = unpack(v, KEY, bad).msgs[0];
      assert.ok(r.bad && r.payload === null, `${v} byte ${at}`);
    }
    // The wrong key: never trusted.
    const wrong = unpack(v, Buffer.from("fedcba9876543210"), m).msgs[0];
    assert.ok(wrong.bad && wrong.payload === null, v + " wrong key");
  }
});

test("TUYA-002: bad frames are skipped, garbage is stepped over, and messages split across reads are put back together", () => {
  const p = Buffer.from('{"dps":{"20":false}}'), m = fromLight("3.3", KEY, 9, CMD.CONTROL, 0, p);
  // Garbage first, then a real message.
  const r1 = unpack("3.3", KEY, Buffer.concat([randomBytes(37).fill(7), m]));
  assert.equal(r1.msgs.length, 1); assert.equal(r1.msgs[0].payload.toString(), p.toString()); assert.equal(r1.junk, 37);
  // No end marker where the length says: not a message.
  const noEnd = Buffer.from(m); noEnd.writeUInt32BE(0x12345678, noEnd.length - 4);
  assert.equal(unpack("3.3", KEY, noEnd).msgs.length, 0);
  // A length too big or too small to be real.
  const huge = Buffer.from(m); huge.writeUInt32BE(10_000_000, 12); assert.equal(unpack("3.3", KEY, huge).msgs.length, 0);
  const tiny = Buffer.from(m); tiny.writeUInt32BE(3, 12); assert.equal(unpack("3.3", KEY, tiny).msgs.length, 0);
  // One byte at a time.
  let rest = Buffer.alloc(0), got = [];
  for (const b of m) { const r = unpack("3.3", KEY, Buffer.concat([rest, Buffer.from([b])])); rest = r.rest; got.push(...r.msgs); }
  assert.equal(got.length, 1); assert.equal(got[0].payload.toString(), p.toString());
  // Two at once.
  assert.equal(unpack("3.3", KEY, Buffer.concat([m, m])).msgs.length, 2);
  // A 3.5 message to a light set to 3.3 (or the other way): not trusted.
  assert.match(unpack("3.3", KEY, fromLight("3.5", KEY, 1, CMD.STATUS, 0, p)).msgs[0].bad, /3\.5 message/);
  assert.match(unpack("3.5", KEY, m).msgs[0].bad, /3\.3 \/ 3\.4 message/);
  // An error text from the light comes unencrypted, with its return code.
  const e = unpack("3.3", KEY, fromLight("3.3", KEY, 2, CMD.CONTROL, 1, Buffer.from("data format error"), { encrypt: false })).msgs[0];
  assert.deepEqual([e.ret, e.bad, e.payload.toString()], [1, null, "data format error"]);
  // Return code 0 but not encrypted with this key: not trusted.
  assert.ok(unpack("3.3", KEY, fromLight("3.3", KEY, 2, CMD.CONTROL, 0, Buffer.from("not encrypted, odd len"), { encrypt: false })).msgs[0].bad);
});

// ---------- Tuya: a light to talk to ----------
/** A pretend 3.3 light. answer(m, send): how it answers each message from the app (m: { seq, cmd, json }); send(buf) writes raw bytes. */
function light33(answer) {
  const socks = [], log = [];
  const connect = () => {
    const s = new EventEmitter(); socks.push(s); s.destroyed = false;
    let buf = Buffer.alloc(0);
    s.write = (b) => {
      const r = unpack("3.3", KEY, Buffer.concat([buf, b]), { fromLight: false }); buf = r.rest;
      for (const m of r.msgs) {
        let json = null; try { json = JSON.parse(m.payload.toString()); } catch { /* heartbeat */ }
        log.push({ cmd: m.cmd, json });
        const send = (bytes) => setImmediate(() => { if (!s.destroyed) s.emit("data", bytes); });
        answer({ ...m, json }, send, s);
      }
    };
    s.destroy = () => { if (s.destroyed) return; s.destroyed = true; setImmediate(() => s.emit("close")); };
    setImmediate(() => s.emit("connect"));
    return s;
  };
  return { connect, socks, log, sets: () => log.filter((l) => l.cmd === CMD.CONTROL).map((l) => l.json.dps) };
}
const DPS = { 20: true, 21: "colour", 24: "000003e803e8" };
const normal = (m, send) => {
  if (m.cmd === CMD.DP_QUERY) send(fromLight("3.3", KEY, m.seq, CMD.DP_QUERY, 0, Buffer.from(JSON.stringify({ devId: ID, dps: DPS }))));
  else if (m.cmd === CMD.CONTROL) send(fromLight("3.3", KEY, m.seq, CMD.CONTROL, 0, Buffer.alloc(0), { encrypt: false }));
};
const tuya = (f, o = {}) => new TuyaLight({ id: ID, host: IP, key: LK, version: "3.3", connect: f.connect, waitMs: 300, home: testHome(), ...o });

test("TUYA-001: an error reply (wrong key, bad command) is a failure, and nothing is remembered as sent", async () => {
  let refuse = true;
  const f = light33((m, send) => {
    if (m.cmd === CMD.CONTROL && refuse) return send(fromLight("3.3", KEY, m.seq, CMD.CONTROL, 1, Buffer.from("json obj data unvalid"), { encrypt: false }));
    normal(m, send);
  }), l = tuya(f);
  await assert.rejects(l.setColor([255, 0, 0]), /refused the command \(code 1: json obj data unvalid\)/);
  refuse = false;
  await l.setColor([255, 0, 0]); // sent again: the failed one was not remembered
  assert.equal(f.sets().length, 2);
  await l.setColor([255, 0, 0]); assert.equal(f.sets().length, 2); // now it was, so not sent twice
  l.close();
});

test("TUYA-001: a reply that cannot be read with the Local Key is a failure, not a success", async () => {
  const other = Buffer.from("0000000000000000");
  for (const make of [
    (m) => fromLight("3.3", other, m.seq, CMD.CONTROL, 0, Buffer.from('{"ok":1}')), // another key
    (m) => { const b = fromLight("3.3", KEY, m.seq, CMD.CONTROL, 0, Buffer.from('{"ok":1}')); b[22] ^= 0xff; return b; }, // damaged: CRC fails
  ]) {
    const f = light33((m, send) => (m.cmd === CMD.CONTROL ? send(make(m)) : normal(m, send))), l = tuya(f);
    await assert.rejects(l.setPower(true), /could not be trusted/);
    l.close();
  }
});

test("TUYA-001: a reply of the wrong kind does not count; the command times out as not responding", async () => {
  const f = light33((m, send) => (m.cmd === CMD.CONTROL ? send(fromLight("3.3", KEY, m.seq, CMD.HEARTBEAT, 0, Buffer.alloc(0), { encrypt: false })) : normal(m, send))), l = tuya(f);
  await assert.rejects(l.setPower(true), /^Error: not responding$/);
  l.close();
});

test("TUYA-002: a reply arriving one byte at a time works; a flood of junk ends the connection and its waits", async () => {
  const f = light33((m, send) => normal(m, (b) => { for (const x of b) send(Buffer.from([x])); })), l = tuya(f);
  await l.setPower(true); assert.deepEqual(f.sets(), [{ 20: true }]);
  const g = light33((m, send, s) => { if (m.cmd === CMD.CONTROL) { for (let i = 0; i < 5; i++) send(Buffer.alloc(64 * 1024, 0x00)); } else normal(m, send); }), k = tuya(g, { waitMs: 2000 });
  // 0x00 bytes look like the start of a frame header to a careless reader; they must not pile up.
  await assert.rejects(k.setPower(true), /not responding/);
  k.close();
});

test("TUYA-003: a late close from an old connection does not end the new one; connecting is shared and can be cancelled", async () => {
  const f = light33(normal), l = tuya(f);
  await Promise.all([l.setPower(true), l.setColor([0, 255, 0])]);
  assert.equal(f.socks.length, 1, "two commands at once share one connection");
  f.socks[0].destroy(); await new Promise((r) => setTimeout(r, 5)); // the light drops the connection
  await l.setColor([0, 0, 255]); assert.equal(f.socks.length, 2);
  f.socks[0].emit("close"); f.socks[0].emit("data", fromLight("3.3", KEY, 999, CMD.CONTROL, 0, Buffer.alloc(0), { encrypt: false })); // late events from the old one
  assert.equal(f.socks[1].destroyed, false, "the new connection is still open");
  await l.setColor([255, 255, 0]); assert.equal(f.socks.length, 2);
  l.close(); assert.equal(f.socks[1].destroyed, true);
  // Closing while still connecting: the attempt ends, its socket is closed, nothing is left running.
  const silent = { socks: [], connect() { const s = new EventEmitter(); s.write = () => {}; s.destroyed = false; s.destroy = () => { s.destroyed = true; }; this.socks.push(s); return s; } };
  const c = new TuyaLight({ id: ID, host: IP, key: LK, version: "3.3", connect: (...a) => silent.connect(...a), waitMs: 1000, home: testHome() });
  const p = c.setPower(true); await new Promise((r) => setTimeout(r, 5)); c.close();
  await assert.rejects(p, /closed|not responding/); assert.equal(silent.socks[0].destroyed, true);
});

test("TUYA-004: black switches the light off (not dim white) and the next color switches it back on", async () => {
  const f = light33(normal), l = tuya(f);
  await l.setPower(true); await l.setColor([255, 0, 0]);
  await l.setColor([0, 0, 0]); await l.setColor([0, 0, 0]);
  await l.setColor([255, 0, 0]); await l.setColor([255, 0, 0]);
  assert.deepEqual(f.sets(), [{ 20: true }, { 21: "colour", 24: "000003e803e8" }, { 20: false }, { 20: true, 21: "colour", 24: "000003e803e8" }]);
  l.close();
});

test("TUYA-005: a light with other data points is refused plainly, and nothing is sent to it", async () => {
  const f = light33((m, send) => {
    if (m.cmd === CMD.DP_QUERY) return send(fromLight("3.3", KEY, m.seq, CMD.DP_QUERY, 0, Buffer.from(JSON.stringify({ dps: { 1: true, 2: "white", 3: 255 } }))));
    normal(m, send);
  }), l = tuya(f);
  await assert.rejects(l.setPower(true), /not one the app can drive yet: it has no data point 20, 21, 24 \(its data points are 1, 2, 3\)/);
  assert.deepEqual(f.sets(), []);
  l.close();
  // Audit 002 (TUYA-008): a light that does not answer the question is no longer driven, unless the owner chose to try it (see drivers-protocol.test.mjs).
});

test("TUYA-006: status asks the light (it never changes it) and says null when the light cannot be reached", async () => {
  const f = light33(normal), l = tuya(f);
  assert.deepEqual(await l.status(), { on: true }); assert.deepEqual(f.sets(), []);
  l.close();
  const gone = new TuyaLight({ id: ID, host: IP, key: LK, version: "3.3", connect: () => { const s = new EventEmitter(); s.write = () => {}; s.destroy = () => {}; setImmediate(() => s.emit("error", Object.assign(new Error("x"), { code: "EHOSTUNREACH" }))); return s; }, waitMs: 200, home: testHome() });
  assert.equal(await gone.status(), null);
  const outside = new TuyaLight({ id: ID, host: "8.8.8.8", key: LK, version: "3.3", connect: () => assert.fail("must not connect"), waitMs: 200, home: testHome() });
  await assert.rejects(outside.setPower(true), /not an address on your home network/);
});

// ---------- WLED ----------
function wled({ http, host = IP, lookup, now } = {}) {
  const calls = [], packets = [], fake = fakeWled();
  const w = new Wled(host, { bulbs: 3, lookup, now, home: testHome(), udp: async (b, ip) => packets.push([ip, b]), http: async (url, o) => { calls.push([url, o.method, o.body, o.redirect]); return http ? http(url, o) : fake.http(url, o); } });
  return { w, calls, packets, states: () => calls.filter((c) => c[0].endsWith("/json/state")) };
}

test("WLED-004 / SEC-005: redirects are not followed, replies are size-limited and checked", async () => {
  const r = wled({ http: async () => reply("", { status: 302, headers: { location: "http://93.184.216.34/" } }) });
  await assert.rejects(r.w.setPower(true), /redirect/); assert.equal(r.calls[0][3], "manual");
  await assert.rejects(wled({ http: async () => reply("x".repeat(70 * 1024)) }).w.setPower(true), /too big/);
  await assert.rejects(wled({ http: async () => reply("{}", { headers: { "content-length": "999999999" } }) }).w.setPower(true), /too big/);
  for (const bad of ["not json", "[1,2]", "null", '"text"']) await assert.rejects(wled({ http: async () => reply(bad) }).w.setPower(true), /could not be read/, bad);
  await assert.rejects(wled({ http: async () => { throw new TypeError("fetch failed"); } }).w.setPower(true), /^Error: not responding$/);
  assert.equal(await wled({ http: async () => reply("nope") }).w.status(), null);
  assert.equal(await readCapped(reply("small")), "small");
});

test("SEC-005: WLED only talks to a home address; a name is checked each time it is looked up", async () => {
  const pub = wled({ host: "93.184.216.34" });
  await assert.rejects(pub.w.setPower(true), /not an address on your home network/); assert.equal(pub.calls.length, 0);
  await assert.rejects(pub.w.setColors([[1, 2, 3], [1, 2, 3], [1, 2, 3]]), /not an address/); assert.equal(pub.packets.length, 0);
  let t = 0, addr = "192.168.50.31";
  const named = wled({ host: "wled-roof.local", now: () => t, lookup: async () => ({ address: addr, family: 4 }) });
  await named.w.setPower(true); assert.ok(named.calls.every((c) => c[0].startsWith("http://192.168.50.31/")), "connects to the checked address, not the name");
  addr = "93.184.216.34"; t = 61000; // the name now points outside
  await assert.rejects(named.w.setColors([[1, 2, 3], [1, 2, 3], [1, 2, 3]]), /not an address/);
  assert.ok(named.packets.every(([ip]) => ip === "192.168.50.31"));
});

test("WLED-001 / WLED-002: off also ends realtime mode; while playing, a controller that stops answering is reported", async () => {
  let t = 0, up = true;
  const fake = fakeWled(), r = wled({ now: () => t, http: async (u, o) => { if (!up) throw new TypeError("fetch failed"); return fake.http(u, o); } });
  await r.w.setPower(true); assert.equal(r.states()[0][2], '{"on":true,"bri":255,"v":true}');
  const C = [[255, 0, 0], [0, 255, 0], [0, 0, 255]];
  await r.w.setColors(C); assert.equal(r.states().length, 1, "no extra question right after one");
  t = 16000; await r.w.setColors(C); assert.equal(r.states().length, 2, "asks again after 15 seconds of playing");
  up = false; t = 32000; await assert.rejects(r.w.setColors(C), /not responding/);
  up = true; await r.w.setPower(false); assert.equal(r.states().at(-1)[2], '{"on":false,"live":false,"v":true}');
});

test("WLED-002: Off during an animation: the packet on its way finishes, then Off, and no colors after it", async () => {
  const events = []; let now = 1e6;
  const fake = fakeWled();
  const w = new Wled(IP, { bulbs: 3, now: () => now, home: testHome(), http: async (u, o) => { if (o.body) events.push("http " + o.body); return fake.http(u, o); }, udp: async () => { events.push("udp"); await new Promise((r) => setTimeout(r, 15)); } });
  const dev = [{ id: "w", name: "W", driver: "wled", bulbs: 3, route: [] }];
  const p = new Player({ w }, { now: () => now, devices: dev });
  const theme = E.cleanTheme({ name: "T", category: "C", colors: ["#ff0000", "#00ff00"], motion: "chase", speed: 80, direction: "ltr", arrangement: "repeating", width: 1, lights: ["w"], brightness: 100 }, ["w"]);
  p.play(theme);
  for (let i = 0; i < 6; i++) { now += 130; p.tick(); await new Promise((r) => setTimeout(r, 20)); }
  assert.ok(events.filter((e) => e === "udp").length >= 3, "it was animating");
  now += 130; p.tick(); // a packet is on its way
  p.stop(); // Off pressed now
  for (let i = 0; i < 10; i++) { now += 130; p.tick(); await new Promise((r) => setTimeout(r, 20)); }
  const off = events.lastIndexOf('http {"on":false,"live":false,"v":true}');
  assert.ok(off > 0, "Off was sent"); assert.ok(!events.slice(off + 1).includes("udp"), "no colors after Off");
  assert.equal(events.filter((e) => e.startsWith("http {\"on\":false")).length, 1);
});
