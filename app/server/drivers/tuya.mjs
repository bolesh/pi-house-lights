// Tuya Wi-Fi driver (Smart Life, Tuya and brands built on them, such as Lumary). Not yet tried on a real light.
// Talks to the light directly on the home network (TCP port 6668), with no cloud, using its Device ID and Local Key.
// Protocols 3.3, 3.4 and 3.5, following the open-source tinytuya project (https://github.com/jasonacox/tinytuya).
// The whole strand shows one color (data points 20 power, 21 mode, 24 color: the common "v2" light set). Lights with other data points are
// refused with a plain message (see PROFILE and docs/tuya-lights.md). Every reply is checked (markers, checksum or signature, return code) before
// a command counts as done.
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { Socket } from "node:net";
import { lightAddress } from "../network.mjs";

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

const MAX_LEN = 65536;
/** Takes whole messages off the front of buf. Returns { msgs: [{ seq, cmd, ret, payload, bad }], rest, junk }.
 *  Every message is checked before it is trusted: start and end markers, length, and its checksum (3.3: CRC32; 3.4: HMAC-SHA256; 3.5: the AES-GCM tag).
 *  A message that fails a check has bad set to the reason and payload null; it must never count as an answer.
 *  Messages from the light start with a 4-byte return code (0 = done); ret is that code (null when there is none, as in the app's own messages),
 *  found the way tinytuya does: 4 bytes whose first three are zero. payload is what follows, decrypted.
 *  junk: bytes skipped because no message could start there. */
export function unpack(v, key, buf) {
  const msgs = []; let junk = 0;
  const skip = (n) => { junk += n; buf = buf.subarray(n); };
  for (;;) {
    if (buf.length < 4) break;
    const pre = buf.readUInt32BE(0);
    if (pre !== P55 && pre !== P66) { const a = buf.indexOf(Buffer.from([0, 0, 0x55, 0xaa]), 1), b = buf.indexOf(Buffer.from([0, 0, 0x66, 0x99]), 1), i = [a, b].filter((x) => x > 0).sort((x, y) => x - y)[0]; skip(i ?? buf.length); continue; } // lost our place: skip to the next possible start
    const six = pre === P66, hl = six ? 18 : 16, tail = six ? 20 : v === "3.4" ? 36 : 8; // what follows the data: tag + end, HMAC + end, or CRC + end
    if (buf.length < hl) break;
    const len = buf.readUInt32BE(hl - 4), total = hl + len;
    if (len > MAX_LEN || len < (six ? 12 + tail : tail)) { skip(4); continue; } // not a real length: look for the next start
    if (buf.length < total) break;
    if (buf.readUInt32BE(total - 4) !== (six ? S66 : S55)) { skip(4); continue; } // no end marker where the length says: not a message
    const m = buf.subarray(0, total); buf = buf.subarray(total);
    const seq = m.readUInt32BE(six ? 6 : 4), cmd = m.readUInt32BE(six ? 10 : 8);
    const out = { seq, cmd, ret: null, payload: null, bad: null };
    msgs.push(out);
    if (six !== (v === "3.5")) { out.bad = "a " + (six ? "3.5" : "3.3 / 3.4") + " message, but the light is set to " + v; continue; }
    try {
      let body;
      if (six) {
        const iv = m.subarray(18, 30), tag = m.subarray(total - 20, total - 4), d = createDecipheriv("aes-128-gcm", key, iv);
        d.setAAD(m.subarray(4, 18)); d.setAuthTag(tag);
        body = Buffer.concat([d.update(m.subarray(30, total - 20)), d.final()]);
        if (body.length >= 4 && (body.readUInt32BE(0) & 0xffffff00) === 0) { out.ret = body.readUInt32BE(0); body = body.subarray(4); }
        if (body.subarray(0, 3).toString() === "3.5" && body.length >= 15) body = body.subarray(15);
        out.payload = body;
      } else {
        const sumAt = total - tail;
        if (v === "3.4") { if (!hmac(key, m.subarray(0, sumAt)).equals(m.subarray(sumAt, total - 4))) throw new Error("its signature does not match (wrong key?)"); }
        else if (crc32(m.subarray(0, sumAt)) !== m.readUInt32BE(sumAt)) throw new Error("its checksum does not match (damaged)");
        body = m.subarray(16, sumAt);
        if (body.length >= 4 && (body.readUInt32BE(0) & 0xffffff00) === 0) { out.ret = body.readUInt32BE(0); body = body.subarray(4); } // the light's return code
        if (body.subarray(0, 3).toString() === v && body.length > 15) body = body.subarray(15);
        if (body.length && body.length % 16 === 0) body = unecb(key, body);
        else if (body.length && out.ret === 0 && v !== "3.4") throw new Error("it is not encrypted as expected (wrong key?)"); // only an error text may come unencrypted
        if (body.subarray(0, 3).toString() === v && body.length > 15) body = body.subarray(15);
        out.payload = body;
      }
    } catch (e) { out.payload = null; out.bad = /\(/.test(e?.message) ? e.message : "it could not be decrypted (wrong key or version?)"; }
  }
  return { msgs, rest: buf, junk };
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
const MAX_BUF = 256 * 1024, MAX_WAITS = 16;
const ANSWERS = { [CMD.CONTROL]: [CMD.CONTROL, CMD.CONTROL_NEW, CMD.STATUS], [CMD.CONTROL_NEW]: [CMD.CONTROL, CMD.CONTROL_NEW, CMD.STATUS], [CMD.DP_QUERY]: [CMD.DP_QUERY, CMD.DP_QUERY_NEW, CMD.STATUS], [CMD.DP_QUERY_NEW]: [CMD.DP_QUERY, CMD.DP_QUERY_NEW, CMD.STATUS] };
const KEY_HELP = "Check the Local Key and the protocol version.";
/** The data points this driver uses: 20 power, 21 mode, 24 color (Tuya's common "v2" light layout). */
export const PROFILE = ["20", "21", "24"];

export class TuyaLight {
  #o; #sock = null; #pending = null; #gen = 0; #buf = Buffer.alloc(0); #seq = 0; #key = null; #waits = new Map(); #negotiate = null; #connecting = null; #beat = null; #used = 0;
  #level = 100; #color = null; #sent = null; #dark = false; #profile = null;
  /** { id, host, key (Local Key), version "3.3" | "3.4" | "3.5", log; for tests: connect(host, port), address(host) (checks the light is at home), waitMs } */
  constructor(o) { this.#o = { connect: (h, p) => new Socket().connect(p, h), address: (h) => lightAddress(h), log: () => {}, waitMs: WAIT_MS, ...o }; }
  get #v() { return this.#o.version; }
  #localKey() { return Buffer.from(this.#o.key, "latin1"); }

  /** One connection at a time. Each connection has its own number (gen): events from an older one are ignored, so it cannot close a newer one. */
  async #open() {
    if (this.#sock && this.#key) return;
    this.#connecting ??= this.#connect().finally(() => { this.#connecting = null; });
    return this.#connecting;
  }
  async #connect() {
    const gen = this.#gen, ip = await this.#o.address(this.#o.host);
    if (gen !== this.#gen) throw new Error("closed");
    const s = this.#o.connect(ip, PORT); this.#pending = s;
    try {
      await new Promise((ok, no) => {
        const t = setTimeout(() => no(new Error("not responding")), this.#o.waitMs);
        s.once("connect", () => { clearTimeout(t); ok(); }); s.once("error", (e) => { clearTimeout(t); no(new Error("not responding (" + (e.code ?? e.message) + ")")); });
        s.once("close", () => { clearTimeout(t); no(new Error("not responding")); });
      });
      if (gen !== this.#gen) throw new Error("closed");
      this.#pending = null; this.#sock = s; this.#buf = Buffer.alloc(0); this.#key = this.#v === "3.3" ? this.#localKey() : null;
      s.on("data", (d) => { if (this.#sock === s) this.#read(d); });
      s.on("error", () => {}); s.on("close", () => { if (this.#sock === s) this.#drop(new Error("not responding")); });
      s.setNoDelay?.(true);
      if (!this.#key) await this.#agree();
      if (gen !== this.#gen) throw new Error("closed");
      clearInterval(this.#beat);
      this.#beat = setInterval(() => { if (Date.now() - this.#used > IDLE_MS) return this.close(); this.#send(CMD.HEARTBEAT, Buffer.from("{}"), false).catch(() => {}); }, HEARTBEAT_MS);
      this.#beat.unref?.();
    } catch (e) {
      if (gen === this.#gen) this.#drop(e); else s.destroy();
      throw e;
    } finally { if (this.#pending === s) this.#pending = null; }
  }
  /** 3.4 and 3.5: both sides send a random number; the session key is made from the two (encrypted with the Local Key). */
  async #agree() {
    const lk = this.#localKey(), mine = randomBytes(16);
    const reply = new Promise((ok, no) => {
      const t = setTimeout(() => { this.#negotiate = null; no(new Error("not responding (no key reply: " + KEY_HELP + ")")); }, this.#o.waitMs);
      this.#negotiate = { ok: (p) => { clearTimeout(t); ok(p); }, no: (e) => { clearTimeout(t); no(e); } };
    });
    this.#write(pack(this.#v, lk, ++this.#seq, CMD.NEG_START, mine));
    const p = await reply;
    if (!p || p.length < 48) throw new Error("The light did not accept the Local Key. " + KEY_HELP);
    const theirs = p.subarray(0, 16);
    if (!p.subarray(16, 48).equals(hmac(lk, mine))) throw new Error("The light did not accept the Local Key. " + KEY_HELP);
    this.#write(pack(this.#v, lk, ++this.#seq, CMD.NEG_FINISH, hmac(lk, theirs)));
    const mix = Buffer.from(mine.map((b, i) => b ^ theirs[i]));
    if (this.#v === "3.4") this.#key = ecb(lk, mix, false);
    else { const c = createCipheriv("aes-128-gcm", lk, mine.subarray(0, 12)); this.#key = Buffer.concat([c.update(mix), c.final()]).subarray(0, 16); }
  }
  #read(d) {
    if (this.#buf.length + d.length > MAX_BUF) return this.#drop(new Error("not responding (the light sent too much)"));
    const key = this.#key ?? this.#localKey(), { msgs, rest } = unpack(this.#v, key, Buffer.concat([this.#buf, d]));
    this.#buf = rest;
    for (const m of msgs) {
      if (m.cmd === CMD.NEG_RESP && this.#negotiate) {
        const n = this.#negotiate; this.#negotiate = null;
        if (m.bad || (m.ret !== null && m.ret !== 0)) n.no(new Error("The light did not accept the Local Key. " + KEY_HELP)); else n.ok(m.payload);
        continue;
      }
      const w = this.#waits.get(m.seq); if (!w) continue; // the light's own news, or a reply to something no longer waited for
      if (m.bad) { this.#waits.delete(m.seq); w.no(new Error("The light's reply could not be trusted: " + m.bad + ". " + KEY_HELP)); continue; }
      if (m.ret !== null && m.ret !== 0) { const why = m.payload?.toString("utf8").replace(/[^\x20-\x7e]/g, "").slice(0, 80); this.#waits.delete(m.seq); w.no(new Error(`The light refused the command (code ${m.ret}${why ? ": " + why : ""}). ` + KEY_HELP)); continue; }
      if (!w.cmds.includes(m.cmd)) continue; // not an answer to what was asked: keep waiting (it times out if no real answer comes)
      this.#waits.delete(m.seq); w.ok(m);
    }
  }
  #write(b) { if (!this.#sock) throw new Error("not responding"); this.#sock.write(b); }
  /** Ends the connection (or the one being made): every wait and timer goes with it. */
  #drop(e) {
    this.#gen++;
    clearInterval(this.#beat); this.#beat = null;
    this.#pending?.destroy(); this.#pending = null;
    this.#sock?.destroy(); this.#sock = null; this.#key = null; this.#sent = null; this.#buf = Buffer.alloc(0);
    const n = this.#negotiate; this.#negotiate = null; n?.no(e);
    for (const w of this.#waits.values()) w.no(e); this.#waits.clear();
  }
  async #send(cmd, payload, wait = true) {
    if (!this.#sock) throw new Error("not responding");
    if (wait && this.#waits.size >= MAX_WAITS) throw new Error("not responding (too many commands waiting)");
    const seq = ++this.#seq, got = wait ? new Promise((ok, no) => { const t = setTimeout(() => { this.#waits.delete(seq); no(new Error("not responding")); }, this.#o.waitMs); this.#waits.set(seq, { cmds: ANSWERS[cmd] ?? [cmd], ok: (m) => { clearTimeout(t); ok(m); }, no: (e) => { clearTimeout(t); no(e); } }); }) : null;
    this.#write(pack(this.#v, this.#key, seq, cmd, payload));
    return got;
  }
  /** Asks the light for its data points. Returns them ({ "20": true, ... }), or null when the answer has none. */
  async #query() {
    const t = Math.floor(Date.now() / 1000), id = this.#o.id;
    const m = await this.#send(this.#v === "3.3" ? CMD.DP_QUERY : CMD.DP_QUERY_NEW, Buffer.from(JSON.stringify({ gwId: id, devId: id, uid: id, t: String(t) })));
    try { const j = JSON.parse(m.payload.toString("utf8")), dps = j.dps ?? j.data?.dps; return dps && typeof dps === "object" ? dps : null; } catch { return null; }
  }
  /** Once per light: does it use the data points this driver sends? A light that answers with others is not driven (nothing is sent to it). */
  async #checkProfile() {
    if (this.#profile) return;
    let dps = null; try { dps = await this.#query(); } catch (e) { if (!/^not responding$/.test(e.message)) throw e; }
    if (dps && Object.keys(dps).length && !("20" in dps && "24" in dps)) {
      throw new Error(`This light uses other data points (${Object.keys(dps).slice(0, 12).join(", ")}), not Tuya's common light set (20, 21, 24), so the app cannot drive it yet. See docs/tuya-lights.md.`);
    }
    this.#profile = dps ? "ok" : "unknown"; // no answer to the question: some lights do not answer it, so carry on
  }
  /** Set data points, like { 20: true }. */
  async #set(dps) {
    this.#used = Date.now();
    await this.#open();
    try {
      await this.#checkProfile();
      const t = Math.floor(Date.now() / 1000), id = this.#o.id;
      const body = this.#v === "3.3" ? { devId: id, uid: id, t: String(t), dps } : { protocol: 5, t, data: { dps } };
      await this.#send(this.#v === "3.3" ? CMD.CONTROL : CMD.CONTROL_NEW, Buffer.from(JSON.stringify(body)));
    } catch (e) { this.#drop(e); throw e; }
  }
  async setPower(on) { await this.#set({ 20: !!on }); this.#sent = null; this.#dark = false; }
  async setBrightness(v) { this.#level = Math.min(100, Math.max(1, v)); if (this.#color) await this.setColor(this.#color); }
  /** One color for the whole strand. Sent only when it changes. Black switches the light off (Tuya's dimmest color is still lit), and the next color switches it back on. */
  async setColor(c) {
    this.#color = c;
    if (Math.max(...c) === 0) { if (!this.#dark) { await this.#set({ 20: false }); this.#dark = true; this.#sent = null; } return; }
    const data = colorData(c, this.#level);
    if (data === this.#sent && !this.#dark) return;
    await this.#set(this.#dark ? { 20: true, 21: "colour", 24: data } : { 21: "colour", 24: data });
    this.#dark = false; this.#sent = data;
  }
  /** What the light reports: { on }, or null when it does not answer. A question, not a command: it never changes the light. */
  async status() {
    try { this.#used = Date.now(); await this.#open(); const dps = await this.#query(); return dps && "20" in dps ? { on: dps["20"] === true } : null; }
    catch { return null; }
  }
  close() { this.#drop(new Error("closed")); }
}
