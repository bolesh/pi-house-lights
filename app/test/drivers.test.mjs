import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createCipheriv, createHmac, randomBytes } from "node:crypto";
import { KINDS, GROUPS, cleanKind, driverOf, forPage } from "../shared/kinds.js";
import { cleanDevice } from "../server/store.mjs";
import { Wled } from "../server/drivers/wled.mjs";
import { TuyaLight, pack, unpack, colorData, bulbData, paintData, crc32, CMD } from "../server/drivers/tuya.mjs";
import { testHome } from "./fixtures/home.mjs";
import { fakeWled } from "./fixtures/wled.mjs";
import { oneColor, makeDriver, MAKERS } from "../server/drivers/index.mjs";

// ---------- Kinds ----------
test("every kind has a maker, a name and sensible limits", () => {
  for (const [k, v] of Object.entries(KINDS)) { assert.ok(MAKERS[driverOf(k)], k); assert.ok(GROUPS[v.group], k); assert.ok(v.name && v.help, k); assert.ok(v.most >= 1 && ["bulbs", "one"].includes(v.paint), k); }
});

test("each kind checks its own fields", () => {
  assert.deepEqual(cleanKind({ driver: "pretend" }), {});
  assert.deepEqual(cleanKind({ driver: "govee", device: "aa:bb:cc:dd:ee:ff:00:11" }), { device: "AA:BB:CC:DD:EE:FF:00:11" });
  assert.throws(() => cleanKind({ driver: "govee", device: "nope" }), /Device ID/);
  assert.deepEqual(cleanKind({ driver: "wled", host: " wled-roof.local " }), { host: "wled-roof.local" });
  assert.throws(() => cleanKind({ driver: "wled", host: "http://x" }), /address/);
  const t = { driver: "tuya", device: "bf1234567890abcdefgh", host: "192.168.1.60", key: "a1b2c3d4e5f6g7h8", version: "3.4" };
  assert.deepEqual(cleanKind(t), { device: t.device, host: t.host, key: t.key, version: "3.4", check: "required" }); // audit 002 TUYA-008: the check is on unless chosen otherwise
  assert.equal(cleanKind({ ...t, check: "experimental" }).check, "experimental");
  assert.throws(() => cleanKind({ ...t, check: "off" }), /how the light is checked/);
  assert.throws(() => cleanKind({ ...t, key: "short" }), /Local Key/);
  assert.throws(() => cleanKind({ ...t, version: "3.1" }), /version/);
  assert.throws(() => cleanKind({ driver: "zigbee" }), /kind of light/);
});

test("a saved secret is kept when left blank, and never sent to the page", () => {
  const old = { id: "l1", name: "Roof", driver: "tuya", bulbs: 60, route: [], device: "bf1234567890abcdefgh", host: "192.168.1.60", key: "a1b2c3d4e5f6g7h8", version: "3.3" };
  const again = cleanDevice({ ...old, key: "" }, old);
  assert.equal(again.key, old.key);
  assert.throws(() => cleanDevice({ ...old, key: "" }, null), /Local Key/);
  const p = forPage(old); assert.equal(p.key, undefined); assert.equal(p.hasKey, true);
  assert.equal(cleanDevice({ name: "W", driver: "wled", bulbs: 300, host: "10.0.0.9" }).bulbs, 300);
  assert.throws(() => cleanDevice({ name: "G", driver: "govee", bulbs: 121, device: "AA:BB:CC:DD:EE:FF:00:11" }), /1 to 120/);
});

// ---------- WLED ----------
test("WLED: power over HTTP, colors as DNRGB packets with the brightness applied", async () => {
  const packets = [], fake = fakeWled(), calls = fake.calls;
  const w = new Wled("10.0.0.9", { bulbs: 500, http: fake.http, udp: async (b) => packets.push(b), home: testHome() });
  await w.setPower(true);
  assert.deepEqual(calls.slice(0, 2), [["http://10.0.0.9/json/info", "GET", null], ["http://10.0.0.9/json/state", "POST", '{"on":true,"bri":255,"v":true}']]);
  await w.setBrightness(50);
  await w.setColors(Array.from({ length: 500 }, (_, i) => (i < 489 ? [200, 100, 0] : [0, 0, 255])));
  assert.equal(packets.length, 2);
  assert.deepEqual([...packets[0].subarray(0, 7)], [4, 5, 0, 0, 100, 50, 0]);
  assert.equal(packets[0].length, 4 + 489 * 3);
  assert.deepEqual([...packets[1].subarray(0, 7)], [4, 5, 489 >> 8, 489 & 0xff, 0, 0, 128]);
  await assert.rejects(w.setColors([[1, 2, 3]]), /Expected 500/);
  assert.deepEqual(await w.status(), { on: true });
  const dead = new Wled("10.0.0.9", { bulbs: 1, http: async () => { throw new TypeError("fetch failed"); }, home: testHome() });
  await assert.rejects(dead.setPower(true), /not responding/);
  assert.equal(await dead.status(), null);
});

// ---------- Tuya ----------
test("Tuya color data: hue, saturation and value as hex", () => {
  assert.equal(colorData([255, 0, 0], 100), "000003e803e8");
  assert.equal(colorData([0, 255, 0], 50), "007803e801f4");
  assert.equal(colorData([255, 255, 255], 100), "0000000003e8");
  assert.equal(colorData([0, 0, 0], 100), "00000000000a"); // never fully dark: off is the power switch
  assert.equal(crc32(Buffer.from("123456789")), 0xcbf43926);
});

// The app's own messages have no return code; a light's always have one (audit 002, TUYA-007: unpack reads the light's messages by default).
test("Tuya messages pack and unpack for 3.3, 3.4 and 3.5: the app's without a return code, the light's with one", () => {
  const key = Buffer.from("0123456789abcdef");
  for (const v of ["3.3", "3.4", "3.5"]) for (const ret of [null, 0]) {
    const body = Buffer.from('{"dps":{"20":true}}');
    const a = pack(v, key, 7, CMD.CONTROL_NEW, body, randomBytes(12), ret), b = pack(v, key, 8, CMD.HEARTBEAT, Buffer.from("{}"), randomBytes(12), ret);
    const { msgs, rest } = unpack(v, key, Buffer.concat([a, b, a.subarray(0, 10)]), { fromLight: ret !== null });
    assert.deepEqual(msgs.map((m) => m.ret), [ret, ret], v);
    assert.equal(msgs.length, 2, v); assert.equal(rest.length, 10, v);
    assert.deepEqual([msgs[0].seq, msgs[0].cmd, msgs[0].payload.toString()], [7, CMD.CONTROL_NEW, body.toString()], v + " " + ret);
    assert.equal(msgs[1].payload.toString(), "{}", v);
    const wrong = unpack(v, Buffer.from("fedcba9876543210"), a, { fromLight: ret !== null }).msgs[0]; // a wrong key never throws
    if (v !== "3.3") assert.equal(wrong.payload, null, v); // 3.4 and 3.5 messages are signed, so a wrong key is always caught
  }
});

// Found on a real Lumary light (3.5): its length field counts nonce, data and tag but not the 4-byte end marker, as tinytuya sends it.
// The light's key reply header below is copied from a real one (80 bytes after the 18-byte header, then the end marker: 102 in all).
test("Tuya 3.5: the length leaves out the end marker, like tinytuya and real lights", () => {
  const key = Buffer.from("0123456789abcdef"), m = pack("3.5", key, 1, CMD.NEG_START, randomBytes(16));
  assert.equal(m.length, 66); // what tinytuya sends for the same message
  assert.equal(m.readUInt32BE(14), 44);
  assert.equal(m.readUInt32BE(14), m.length - 18 - 4);
  const real = Buffer.from("000066990000000039f90000000400000050", "hex");
  assert.equal(18 + real.readUInt32BE(14) + 4, 102);
});

/** A pretend Tuya light: agrees a session key like a real one and answers every command. */
function fakeTuya(v, localKey, { accept = true, echo = false } = {}) {
  const lk = Buffer.from(localKey, "latin1"), got = [];
  let key = lk, mine = null, buf = Buffer.alloc(0), sock;
  const connect = () => {
    sock = new EventEmitter();
    sock.write = (b) => {
      const { msgs, rest } = unpack(v, key, Buffer.concat([buf, b]), { fromLight: false }); buf = rest;
      for (const m of msgs) {
        const reply = (cmd, payload, k = key) => setImmediate(() => sock.emit("data", pack(v, k, m.seq, cmd, payload, randomBytes(12), 0)));
        if (m.cmd === CMD.NEG_START) {
          mine = randomBytes(16);
          const mac = createHmac("sha256", accept ? lk : Buffer.from("wrongwrongwrong!")).update(m.payload).digest();
          reply(CMD.NEG_RESP, Buffer.concat([mine, mac])); got.push(["start"]); sockState.theirs = m.payload;
        } else if (m.cmd === CMD.NEG_FINISH) {
          assert.ok(m.payload.equals(createHmac("sha256", lk).update(mine).digest()), "finish proves the key");
          const mix = Buffer.from(mine.map((x, i) => x ^ sockState.theirs[i]));
          if (v === "3.4") { const c = createCipheriv("aes-128-ecb", lk, null); c.setAutoPadding(false); key = Buffer.concat([c.update(mix), c.final()]); }
          else { const c = createCipheriv("aes-128-gcm", lk, sockState.theirs.subarray(0, 12)); key = Buffer.concat([c.update(mix), c.final()]).subarray(0, 16); }
          got.push(["finish"]);
        } else if (m.cmd === CMD.CONTROL || m.cmd === CMD.CONTROL_NEW) {
          const j = JSON.parse(m.payload.toString()), dps = j.dps ?? j.data.dps; got.push(["set", dps]);
          if (echo && "61" in dps) reply(CMD.STATUS, Buffer.from(JSON.stringify({ protocol: 4, data: { dps } }))); else reply(m.cmd, Buffer.alloc(0)); // echo: like the real strand, only its news
        } else if (m.cmd === CMD.HEARTBEAT) reply(CMD.HEARTBEAT, Buffer.alloc(0));
        else if (m.cmd === CMD.DP_QUERY || m.cmd === CMD.DP_QUERY_NEW) { got.push(["query"]); reply(m.cmd, Buffer.from(JSON.stringify({ dps: { 20: true, 21: "colour", 24: "000003e803e8" } }))); }
      }
    };
    sock.destroy = () => setImmediate(() => sock.emit("close"));
    setImmediate(() => sock.emit("connect"));
    return sock;
  };
  const sockState = {};
  return { connect, got };
}

for (const v of ["3.3", "3.4", "3.5"]) test(`Tuya ${v}: agrees a key, turns on and sets one color, sending only changes`, async () => {
  const f = fakeTuya(v, "a1b2c3d4e5f6g7h8"), l = new TuyaLight({ id: "bf1234567890abcdefgh", host: "192.168.1.60", key: "a1b2c3d4e5f6g7h8", version: v, connect: f.connect, home: testHome() });
  await l.setPower(true);
  await l.setColor([255, 0, 0]); await l.setColor([255, 0, 0]);
  await l.setBrightness(50);
  const sets = f.got.filter((g) => g[0] === "set").map((g) => g[1]);
  assert.deepEqual(sets, [{ 20: true }, { 21: "colour", 24: "000003e803e8" }, { 21: "colour", 24: "000003e801f4" }]);
  assert.equal(f.got.filter((g) => g[0] === "start").length, v === "3.3" ? 0 : 1);
  l.close();
});

test("Lumary per-bulb data (data point 61): the messages that worked on a real L-PO60F1", () => {
  assert.equal(Buffer.from(paintData(60, "000003e803e8"), "base64").toString("hex"), "0001003c00000003e803e8"); // all red
  const first20 = Buffer.from(paintData(60, "007803e803e8", Array.from({ length: 20 }, (_, i) => i)), "base64").toString("hex");
  assert.equal(first20, "0001003c01007803e803e894" + Array.from({ length: 20 }, (_, i) => (i + 1).toString(16).padStart(2, "0")).join("")); // first 20 green (bulbs are counted from 1)
  assert.equal(bulbData([0, 0, 0], 100), "000000000000");
  assert.equal(bulbData([255, 0, 0], 100), "000003e803e8");
  assert.equal(bulbData([255, 0, 0], 50), "000003e801f4");
});

test("Lumary: one color per bulb, sending only the bulbs that change, one message per color", async () => {
  const f = fakeTuya("3.5", "a1b2c3d4e5f6g7h8"), l = new TuyaLight({ id: "bf1234567890abcdefgh", host: "192.168.1.60", key: "a1b2c3d4e5f6g7h8", version: "3.5", connect: f.connect, home: testHome(), bulbs: 4, pace: [0, 0] });
  const R = [255, 0, 0], G = [0, 255, 0], B = [0, 0, 255], K = [0, 0, 0];
  const sets = () => f.got.filter((g) => g[0] === "set").map((g) => g[1]);
  await l.setColors([R, R, G, R]);
  assert.deepEqual(sets(), [{ 20: true, 21: "colour" }, { 61: paintData(4, bulbData(R, 100)) }, { 61: paintData(4, bulbData(G, 100), [2]) }]);
  await l.setColors([R, R, G, R]); assert.equal(sets().length, 3, "nothing changed, nothing sent");
  await l.setColors([B, R, G, K]);
  assert.deepEqual(sets().slice(3), [{ 61: paintData(4, bulbData(B, 100), [0]) }, { 61: paintData(4, "000000000000", [3]) }]);
  await l.setBrightness(50); assert.equal(sets().length, 9, "a new brightness repaints: fill with the most common color, then the rest");
  await l.setColors([K, K, K, K]); assert.deepEqual(sets().at(-1), { 20: false });
  l.close();
});

test("Lumary: at most 4 messages a frame, biggest groups first; the rest follow with the next frames", async () => {
  const f = fakeTuya("3.5", "a1b2c3d4e5f6g7h8"), l = new TuyaLight({ id: "bf1234567890abcdefgh", host: "192.168.1.60", key: "a1b2c3d4e5f6g7h8", version: "3.5", connect: f.connect, home: testHome(), bulbs: 9, pace: [0, 0] });
  const R = [255, 0, 0], G = [0, 255, 0], B = [0, 0, 255], W = [255, 255, 255], Y = [255, 255, 0], P = [255, 0, 255];
  const sets = () => f.got.filter((g) => g[0] === "set").map((g) => g[1]), want = [R, R, R, G, G, B, W, Y, P];
  await l.setColors(want);
  assert.deepEqual(sets(), [{ 20: true, 21: "colour" }, { 61: paintData(9, bulbData(R, 100)) }, { 61: paintData(9, bulbData(G, 100), [3, 4]) }, { 61: paintData(9, bulbData(B, 100), [5]) }, { 61: paintData(9, bulbData(W, 100), [6]) }]);
  await l.setColors(want);
  assert.deepEqual(sets().slice(5), [{ 61: paintData(9, bulbData(Y, 100), [7]) }, { 61: paintData(9, bulbData(P, 100), [8]) }], "the next frame sends what was left");
  await l.setColors(want); assert.equal(sets().length, 7, "then nothing is left to send");
  l.close();
});

test("Tuya: a wrong Local Key is reported plainly", async () => {
  const f = fakeTuya("3.4", "a1b2c3d4e5f6g7h8", { accept: false }), l = new TuyaLight({ id: "bf1234567890abcdefgh", host: "192.168.1.60", key: "a1b2c3d4e5f6g7h8", version: "3.4", connect: f.connect, home: testHome() });
  await assert.rejects(l.setPower(true), /did not accept the Local Key/);
  l.close();
});

test("Tuya: a light that is not there is not responding", async () => {
  const connect = () => { const s = new EventEmitter(); s.write = () => {}; s.destroy = () => {}; setImmediate(() => s.emit("error", Object.assign(new Error("x"), { code: "ECONNREFUSED" }))); return s; };
  const l = new TuyaLight({ id: "bf1234567890abcdefgh", host: "192.168.1.60", key: "a1b2c3d4e5f6g7h8", version: "3.3", connect, home: testHome() });
  await assert.rejects(l.setPower(true), /not responding/);
});

// ---------- One color at a time ----------
test("one-color lights step through a theme's colors every 3 seconds, skipping near-black", async () => {
  let t = 0; const shown = [];
  const w = oneColor({ setPower: async () => {}, setBrightness: async () => {}, setColor: async (c) => shown.push(c.join()) }, { now: () => t });
  const rg = [[255, 0, 0], [0, 0, 0], [0, 255, 0], [255, 0, 0]];
  await w.setPower(true); await w.setColors(rg); t = 1000; await w.setColors(rg); t = 3000; await w.setColors(rg); t = 6000; await w.setColors(rg);
  assert.deepEqual(shown, ["255,0,0", "255,0,0", "0,255,0", "255,0,0"]);
  t = 6100; await w.setColors([[0, 0, 0]]); assert.equal(shown.at(-1), "255,0,0");
  t = 9100; await w.setColors([[0, 0, 0]]); assert.equal(shown.at(-1), "0,0,0");
  assert.equal(w.oneColor, true);
});

test("makeDriver wraps one-color kinds only", () => {
  assert.equal(makeDriver({ driver: "tuya", device: "bf1234567890abcdefgh", host: "x", key: "a1b2c3d4e5f6g7h8", version: "3.3" }, { govee: () => null, log: () => {} }).oneColor, true);
  assert.equal(makeDriver({ driver: "wled", host: "x", bulbs: 3 }, { govee: () => null }).oneColor, undefined);
  assert.equal(makeDriver({ driver: "lumary", device: "bf1234567890abcdefgh", host: "x", key: "a1b2c3d4e5f6g7h8", version: "3.5", bulbs: 60 }, { govee: () => null, log: () => {} }).oneColor, undefined);
});

test("Lumary: a per-bulb command is done when the strand's news echoes it exactly (a real strand often sends nothing else)", async () => {
  const f = fakeTuya("3.5", "a1b2c3d4e5f6g7h8", { echo: true }), l = new TuyaLight({ id: "bf1234567890abcdefgh", host: "192.168.1.60", key: "a1b2c3d4e5f6g7h8", version: "3.5", connect: f.connect, home: testHome(), bulbs: 3, pace: [0, 0] });
  await l.setPower(true);
  await l.setColors([[255, 0, 0], [0, 255, 0], [255, 0, 0]]);
  assert.equal(f.got.filter((g) => g[0] === "set").length, 3);
  l.close();
});
