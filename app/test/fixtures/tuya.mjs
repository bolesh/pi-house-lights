// A pretend Tuya light for the tests, with its messages built by hand from the protocol layout (after tinytuya's message_helper.py):
//   55AA (3.3 / 3.4): prefix, seq, cmd, length | return code, data | CRC32 (3.3) or HMAC-SHA256 (3.4) | suffix AA55
//   6699 (3.5):       prefix, 0000, seq, cmd, length | 12-byte nonce, AES-GCM(return code, data), 16-byte tag | suffix 9966
// Data: 3.3 = optional "3.3" + 12 zero bytes, then AES-ECB(JSON); 3.4 = AES-ECB(optional "3.4" + 12 zero bytes + JSON); 3.5 = optional "3.5" + 12 zero bytes + JSON.
// Built with Node's crypto here, not the driver's pack(), so a mistake in pack() cannot hide the same mistake in unpack().
// (Files in app/test/ all run as tests; this one has none.)
import { EventEmitter } from "node:events";
import { createCipheriv, createHmac, randomBytes } from "node:crypto";
import zlib from "node:zlib";
import { unpack, crc32, CMD } from "../../server/drivers/tuya.mjs";

export const LK = "a1b2c3d4e5f6g7h8", ID = "bf1234567890abcdefgh", IP = "192.168.50.60";
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const ecb = (key, data, pad = true) => { const c = createCipheriv("aes-128-ecb", key, null); c.setAutoPadding(pad); return Buffer.concat([c.update(data), c.final()]); };
const CRC = zlib.crc32 ?? crc32;
const NO_HEADER = new Set([CMD.DP_QUERY, CMD.DP_QUERY_NEW, CMD.HEARTBEAT, CMD.NEG_START, CMD.NEG_RESP, CMD.NEG_FINISH]);

/** One message from the light. ret: the return code (null = leave it out: a malformed message). payload: Buffer or string. */
export function fromLight(v, key, seq, cmd, ret, payload, { header = !NO_HEADER.has(cmd), encrypt = true } = {}) {
  payload = Buffer.from(payload);
  const rc = ret === null ? Buffer.alloc(0) : u32(ret), vh = header && payload.length ? Buffer.concat([Buffer.from(v), Buffer.alloc(12)]) : Buffer.alloc(0);
  if (v === "3.5") {
    const iv = randomBytes(12), plain = Buffer.concat([rc, vh, payload]), h = Buffer.concat([u32(0x00006699), Buffer.from([0, 0]), u32(seq), u32(cmd), u32(12 + plain.length + 16)]); // 3.5: the length leaves out the end marker
    const c = createCipheriv("aes-128-gcm", key, iv); c.setAAD(h.subarray(4));
    const enc = Buffer.concat([c.update(plain), c.final()]);
    return Buffer.concat([h, iv, enc, c.getAuthTag(), u32(0x00009966)]);
  }
  let data;
  if (!payload.length) data = Buffer.alloc(0); // the 28-byte "null ack": header, return code, checksum, suffix
  else if (v === "3.4") data = encrypt ? ecb(key, Buffer.concat([vh, payload])) : payload;
  else data = Buffer.concat([vh, encrypt ? ecb(key, payload) : payload]);
  const body = Buffer.concat([rc, data]), sumLen = v === "3.4" ? 32 : 4;
  const head = Buffer.concat([u32(0x000055aa), u32(seq), u32(cmd), u32(body.length + sumLen + 4)]);
  const sum = v === "3.4" ? createHmac("sha256", key).update(Buffer.concat([head, body])).digest() : u32(CRC(Buffer.concat([head, body])));
  return Buffer.concat([head, body, sum, u32(0x0000aa55)]);
}

export const DPS = { 20: true, 21: "colour", 22: 1000, 23: 1000, 24: "000003e803e8", 25: "", 26: 0 };
/** How a normal light answers: a status question with its data points, a command with the empty acknowledgement. */
export const normal = (m, reply) => {
  if (m.cmd === CMD.DP_QUERY || m.cmd === CMD.DP_QUERY_NEW) reply(m.cmd, 0, JSON.stringify(m.cmd === CMD.DP_QUERY ? { devId: ID, dps: DPS } : { protocol: 4, t: 1765400000, data: { dps: DPS } }));
  else if (m.cmd === CMD.CONTROL || m.cmd === CMD.CONTROL_NEW) reply(m.cmd, 0, "");
};

/** A pretend light speaking version v. answer(m, reply, raw, socket): m = { seq (as the light numbers its reply), cmd, json };
 *  reply(cmd, ret, payload, options) sends a hand-built message; raw(bytes) sends bytes as they are.
 *  3.5 lights number their replies with their own counter (tinytuya: "v3.5 devices respond with a global incrementing seqno"). */
export function tuyaLight(v, answer = normal) {
  const socks = [], log = [], lk = Buffer.from(LK, "latin1");
  let counter = 5000;
  const connect = () => {
    const s = new EventEmitter(); socks.push(s); s.destroyed = false;
    let buf = Buffer.alloc(0), key = lk, mine = null, theirs = null;
    const raw = (b) => setImmediate(() => { if (!s.destroyed) s.emit("data", b); });
    s.write = (b) => {
      const r = unpack(v, key, Buffer.concat([buf, b]), { fromLight: false }); buf = r.rest;
      for (const m of r.msgs) {
        if (m.bad) throw new Error("the app sent a bad message: " + m.bad);
        const seq = v === "3.5" ? ++counter : m.seq, k = key;
        const reply = (cmd, ret, payload, o) => raw(fromLight(v, k, seq, cmd, ret, payload, o));
        if (m.cmd === CMD.NEG_START) { theirs = m.payload; mine = randomBytes(16); reply(CMD.NEG_RESP, 0, Buffer.concat([mine, createHmac("sha256", lk).update(theirs).digest()])); continue; }
        if (m.cmd === CMD.NEG_FINISH) {
          const mix = Buffer.from(mine.map((x, i) => x ^ theirs[i]));
          if (v === "3.4") key = ecb(lk, mix, false);
          else { const c = createCipheriv("aes-128-gcm", lk, theirs.subarray(0, 12)); key = Buffer.concat([c.update(mix), c.final()]).subarray(0, 16); }
          continue;
        }
        let json = null; try { json = JSON.parse(m.payload.toString()); } catch { /* heartbeat */ }
        log.push({ cmd: m.cmd, json });
        answer({ ...m, seq, json }, reply, raw, s);
      }
    };
    s.destroy = () => { if (s.destroyed) return; s.destroyed = true; setImmediate(() => s.emit("close")); };
    setImmediate(() => s.emit("connect"));
    return s;
  };
  const isSet = (l) => l.cmd === CMD.CONTROL || l.cmd === CMD.CONTROL_NEW, isQuery = (l) => l.cmd === CMD.DP_QUERY || l.cmd === CMD.DP_QUERY_NEW;
  return { connect, socks, log, sets: () => log.filter(isSet).map((l) => l.json.dps ?? l.json.data.dps), queries: () => log.filter(isQuery).length };
}
