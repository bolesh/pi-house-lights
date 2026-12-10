// Tuya Wi-Fi driver (Smart Life, Tuya and brands built on them, such as Lumary). Not yet tried on a real light.
// Talks to the light directly on the home network (TCP port 6668), with no cloud, using its Device ID and Local Key.
// Protocols 3.3, 3.4 and 3.5, following the open-source tinytuya project (https://github.com/jasonacox/tinytuya).
// The whole strand shows one color (data points 20 power, 21 mode, 24 color: the common "v2" light set).
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { Socket } from "node:net";

const PORT = 6668, WAIT_MS = 4000, HEARTBEAT_MS = 10000, IDLE_MS = 120000;
export const CMD = { NEG_START: 3, NEG_RESP: 4, NEG_FINISH: 5, CONTROL: 7, STATUS: 8, HEARTBEAT: 9, DP_QUERY: 10, CONTROL_NEW: 13, DP_QUERY_NEW: 16 };
const NO_HEADER = new Set([CMD.DP_QUERY, CMD.DP_QUERY_NEW, CMD.HEARTBEAT, CMD.NEG_START, CMD.NEG_RESP, CMD.NEG_FINISH]);
const P55 = 0x000055aa, S55 = 0x0000aa55, P66 = 0x00006699, S66 = 0x00009966;

// ---------- Message packing (exported for the tests) ----------
const ecb = (key, data, pad = true) => { const c = createCipheriv("aes-128-ecb", key, null); c.setAutoPadding(pad); return Buffer.concat([c.update(data), c.final()]); };
const unecb = (key, data) => { const c = createDecipheriv("aes-128-ecb", key, null); return Buffer.concat([c.update(data), c.final()]); };
const hmac = (key, data) => createHmac("sha256", key).update(data).digest();
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
export const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = CRC_TABLE[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

/** One message to the light. v: "3.3" | "3.4" | "3.5"; key: the Local Key, or the session key once agreed (3.4 and 3.5).
 *  ret: a return code, as the light adds to its replies (only the tests act as a light). */
export function pack(v, key, seq, cmd, payload, iv = randomBytes(12), ret = null) {
  const rc = ret === null ? Buffer.alloc(0) : Buffer.from([0, 0, 0, ret]);
  if (v === "3.5") {
    const head = Buffer.alloc(18); head.writeUInt32BE(P66, 0); head.writeUInt16BE(0, 4); head.writeUInt32BE(seq, 6); head.writeUInt32BE(cmd, 10);
    const plain = Buffer.concat([rc, NO_HEADER.has(cmd) ? payload : Buffer.concat([Buffer.from("3.5"), Buffer.alloc(12), payload])]);
    head.writeUInt32BE(12 + plain.length + 16 + 4, 14); // nonce, data, tag and the end marker
    const c = createCipheriv("aes-128-gcm", key, iv); c.setAAD(head.subarray(4));
    const body = Buffer.concat([c.update(plain), c.final()]), tag = c.getAuthTag(), end = Buffer.alloc(4); end.writeUInt32BE(S66);
    return Buffer.concat([head, iv, body, tag, end]);
  }
  let body;
  if (v === "3.4") body = ecb(key, NO_HEADER.has(cmd) ? payload : Buffer.concat([Buffer.from("3.4"), Buffer.alloc(12), payload]));
  else { body = ecb(key, payload); if (!NO_HEADER.has(cmd)) body = Buffer.concat([Buffer.from("3.3"), Buffer.alloc(12), body]); }
  body = Buffer.concat([rc, body]);
  const tail = v === "3.4" ? 32 : 4, head = Buffer.alloc(16);
  head.writeUInt32BE(P55, 0); head.writeUInt32BE(seq, 4); head.writeUInt32BE(cmd, 8); head.writeUInt32BE(body.length + tail + 4, 12);
  const sum = v === "3.4" ? hmac(key, Buffer.concat([head, body])) : (() => { const b = Buffer.alloc(4); b.writeUInt32BE(crc32(Buffer.concat([head, body]))); return b; })();
  const end = Buffer.alloc(4); end.writeUInt32BE(S55);
  return Buffer.concat([head, body, sum, end]);
}

/** Takes whole messages off the front of buf. Returns { msgs: [{ seq, cmd, payload }], rest }. Payloads are decrypted, without return codes. */
export function unpack(v, key, buf) {
  const msgs = [];
  for (;;) {
    if (buf.length < 4) break;
    const pre = buf.readUInt32BE(0);
    if (pre !== P55 && pre !== P66) { const i = buf.indexOf(Buffer.from([0, 0]), 1); buf = i < 0 ? Buffer.alloc(0) : buf.subarray(i); continue; } // lost our place: skip to the next possible start
    const hl = pre === P66 ? 18 : 16;
    if (buf.length < hl) break;
    const len = buf.readUInt32BE(hl - 4), total = hl + len;
    if (len > 65536) { buf = buf.subarray(4); continue; }
    if (buf.length < total) break;
    const m = buf.subarray(0, total); buf = buf.subarray(total);
    const seq = m.readUInt32BE(pre === P66 ? 6 : 4), cmd = m.readUInt32BE(pre === P66 ? 10 : 8);
    let payload;
    try {
      if (pre === P66) {
        const iv = m.subarray(18, 30), tag = m.subarray(total - 20, total - 4), d = createDecipheriv("aes-128-gcm", key, iv);
        d.setAAD(m.subarray(4, 18)); d.setAuthTag(tag);
        payload = Buffer.concat([d.update(m.subarray(30, total - 20)), d.final()]);
        if (payload.length >= 4 && (payload.readUInt32BE(0) & 0xffffff00) === 0) payload = payload.subarray(4);
        if (payload.subarray(0, 3).toString() === "3.5" && payload.length >= 15) payload = payload.subarray(15);
      } else {
        const tail = v === "3.4" ? 36 : 8;
        let body = m.subarray(16, total - tail);
        if (v === "3.4" && !hmac(key, m.subarray(0, total - tail)).equals(m.subarray(total - tail, total - 4))) throw new Error("bad check");
        if (body.length >= 4 && (body.readUInt32BE(0) & 0xffffff00) === 0) body = body.subarray(4); // the light's return code
        if (body.subarray(0, 3).toString() === v && body.length > 15) body = body.subarray(15);
        payload = body.length && body.length % 16 === 0 ? unecb(key, body) : body;
        if (payload.subarray(0, 3).toString() === v && payload.length > 15) payload = payload.subarray(15);
      }
    } catch { payload = null; } // a message we cannot read (another app's key, or noise): ignore it
    msgs.push({ seq, cmd, payload });
  }
  return { msgs, rest: buf };
}

/** Tuya's color: hue 0-360, saturation 0-1000, value 0-1000, each as 4 hex digits. level: 1-100. */
export function colorData([r, g, b], level) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = Math.round(((h * 60) + 360) % 360);
  const s = mx ? Math.round((d / mx) * 1000) : 0, v = Math.max(10, Math.round((mx / 255) * (level / 100) * 1000));
  return [h, s, v].map((n) => n.toString(16).padStart(4, "0")).join("");
}

// ---------- The light ----------
export class TuyaLight {
  #o; #sock = null; #buf = Buffer.alloc(0); #seq = 0; #key = null; #waits = new Map(); #negotiate = null; #connecting = null; #beat = null; #used = 0;
  #level = 100; #color = null; #sent = null;
  /** { id, host, key (Local Key), version "3.3" | "3.4" | "3.5", connect(host, port) for tests, log } */
  constructor(o) { this.#o = { connect: (h, p) => new Socket().connect(p, h), log: () => {}, ...o }; }
  get #v() { return this.#o.version; }
  #localKey() { return Buffer.from(this.#o.key, "latin1"); }

  async #open() {
    if (this.#sock && this.#key) return;
    this.#connecting ??= (async () => {
      const s = this.#o.connect(this.#o.host, PORT);
      await new Promise((ok, no) => {
        const t = setTimeout(() => { s.destroy(); no(new Error("not responding")); }, WAIT_MS);
        s.once("connect", () => { clearTimeout(t); ok(); }); s.once("error", (e) => { clearTimeout(t); no(new Error("not responding (" + e.code + ")")); });
      });
      this.#sock = s; this.#buf = Buffer.alloc(0); this.#key = this.#v === "3.3" ? this.#localKey() : null;
      s.on("data", (d) => this.#read(d));
      s.on("error", () => {}); s.on("close", () => this.#drop(new Error("not responding")));
      s.setNoDelay?.(true);
      if (!this.#key) await this.#agree();
      clearInterval(this.#beat);
      this.#beat = setInterval(() => { if (Date.now() - this.#used > IDLE_MS) return this.close(); this.#send(CMD.HEARTBEAT, Buffer.from("{}"), false).catch(() => {}); }, HEARTBEAT_MS);
      this.#beat.unref?.();
    })();
    try { await this.#connecting; } catch (e) { this.#drop(e); throw e; } finally { this.#connecting = null; }
  }
  /** 3.4 and 3.5: both sides send a random number; the session key is made from the two (encrypted with the Local Key). */
  async #agree() {
    const lk = this.#localKey(), mine = randomBytes(16);
    const reply = new Promise((ok, no) => { const t = setTimeout(() => no(new Error("not responding (no key reply: check the Local Key and version)")), WAIT_MS); this.#negotiate = (p) => { clearTimeout(t); ok(p); }; });
    this.#write(pack(this.#v, lk, ++this.#seq, CMD.NEG_START, mine));
    const p = await reply;
    if (!p || p.length < 48) throw new Error("The light did not accept the Local Key. Check the key and the protocol version.");
    const theirs = p.subarray(0, 16);
    if (!p.subarray(16, 48).equals(hmac(lk, mine))) throw new Error("The light did not accept the Local Key. Check the key and the protocol version.");
    this.#write(pack(this.#v, lk, ++this.#seq, CMD.NEG_FINISH, hmac(lk, theirs)));
    const mix = Buffer.from(mine.map((b, i) => b ^ theirs[i]));
    if (this.#v === "3.4") this.#key = ecb(lk, mix, false);
    else { const c = createCipheriv("aes-128-gcm", lk, mine.subarray(0, 12)); this.#key = Buffer.concat([c.update(mix), c.final()]).subarray(0, 16); }
  }
  #read(d) {
    const key = this.#key ?? this.#localKey(), { msgs, rest } = unpack(this.#v, key, Buffer.concat([this.#buf, d]));
    this.#buf = rest;
    for (const m of msgs) {
      if (m.cmd === CMD.NEG_RESP && this.#negotiate) { const f = this.#negotiate; this.#negotiate = null; f(m.payload); continue; }
      const w = this.#waits.get(m.seq); if (w) { this.#waits.delete(m.seq); w.ok(m); }
    }
  }
  #write(b) { this.#sock.write(b); }
  #drop(e) {
    clearInterval(this.#beat); this.#beat = null;
    this.#sock?.destroy(); this.#sock = null; this.#key = null; this.#sent = null;
    for (const w of this.#waits.values()) w.no(e); this.#waits.clear();
  }
  async #send(cmd, payload, wait = true) {
    const seq = ++this.#seq, got = wait ? new Promise((ok, no) => { const t = setTimeout(() => { this.#waits.delete(seq); no(new Error("not responding")); }, WAIT_MS); this.#waits.set(seq, { ok: (m) => { clearTimeout(t); ok(m); }, no: (e) => { clearTimeout(t); no(e); } }); }) : null;
    this.#write(pack(this.#v, this.#key, seq, cmd, payload));
    return got;
  }
  /** Set data points, like { 20: true }. */
  async #set(dps) {
    this.#used = Date.now();
    await this.#open();
    const t = Math.floor(Date.now() / 1000), id = this.#o.id;
    const body = this.#v === "3.3" ? { devId: id, uid: id, t: String(t), dps } : { protocol: 5, t, data: { dps } };
    try { await this.#send(this.#v === "3.3" ? CMD.CONTROL : CMD.CONTROL_NEW, Buffer.from(JSON.stringify(body))); }
    catch (e) { this.#drop(e); throw e; }
  }
  async setPower(on) { await this.#set({ 20: !!on }); this.#sent = null; }
  async setBrightness(v) { this.#level = Math.min(100, Math.max(1, v)); if (this.#color) await this.setColor(this.#color); }
  /** One color for the whole strand. Sent only when it changes. */
  async setColor(c) {
    this.#color = c;
    const data = colorData(c, this.#level);
    if (data === this.#sent) return;
    await this.#set({ 21: "colour", 24: data });
    this.#sent = data;
  }
  close() { this.#drop(new Error("closed")); }
}
