// Tuya Wi-Fi driver (Smart Life, Tuya and brands built on them, such as Lumary). Tried on real Lumary L-PO60F1 strands (protocol 3.5).
// Talks to the light directly on the home network (TCP port 6668), with no cloud, using its Device ID and Local Key.
// Protocols 3.3, 3.4 and 3.5, following the open-source tinytuya project (https://github.com/jasonacox/tinytuya).
// The whole strand shows one color (data points 20 power, 21 mode, 24 color: the common "v2" light set). Lights with other data points are
// refused with a plain message (see PROFILE and docs/tuya-lights.md), and so are lights that do not answer the check (unless the owner chose to
// try one anyway). Every reply is checked (markers, checksum or signature, return code, command, content) before a command counts as done.
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { Socket } from "node:net";
import { lightAddress, defaultHome } from "../network.mjs";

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
    head.writeUInt32BE(12 + plain.length + 16, 14); // nonce, data and tag: in 3.5 the length leaves out the end marker (tinytuya, checked on a real light)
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

const MAX_LEN = 65536, PREFIXES = [Buffer.from([0, 0, 0x55, 0xaa]), Buffer.from([0, 0, 0x66, 0x99])];
/** How many bytes at the end of buf could be the first part of a message's start marker (0-3), so they are kept for the next read. */
function partialStart(buf) {
  for (let k = Math.min(3, buf.length); k > 0; k--) if (PREFIXES.some((p) => buf.subarray(buf.length - k).equals(p.subarray(0, k)))) return k;
  return 0;
}
/** Takes whole messages off the front of buf. Returns { msgs: [{ seq, cmd, ret, payload, bad }], rest, junk }.
 *  Every message is checked before it is trusted: start and end markers, length, and its checksum (3.3: CRC32; 3.4: HMAC-SHA256; 3.5: the AES-GCM tag).
 *  A message that fails a check has bad set to the reason and payload null; it must never count as an answer.
 *  fromLight (the default): every message a light sends starts with a 4-byte return code (0 = done), in 3.5 inside the encrypted part.
 *  This follows tinytuya, whose reader always takes those 4 bytes as the return code, for every version (core/message_helper.py
 *  unpack_message, called with no_retcode=False). A message from the light without one is malformed (bad), not a reply without a code.
 *  fromLight false: the app's own messages (no return code), as the tests' pretend lights read them.
 *  junk: bytes skipped because no message could start there. Bytes at the end that could be the start of the next message are kept in rest. */
export function unpack(v, key, buf, { fromLight = true } = {}) {
  const msgs = []; let junk = 0;
  const skip = (n) => { junk += n; buf = buf.subarray(n); };
  for (;;) {
    if (buf.length < 4) { const k = partialStart(buf); if (k < buf.length) skip(buf.length - k); break; }
    const pre = buf.readUInt32BE(0);
    if (pre !== P55 && pre !== P66) { // lost our place: skip to the next possible start, keeping a start marker cut off at the end
      const next = PREFIXES.map((p) => buf.indexOf(p, 1)).filter((x) => x > 0).sort((x, y) => x - y)[0];
      skip(next ?? buf.length - partialStart(buf)); continue;
    }
    const six = pre === P66, hl = six ? 18 : 16, tail = six ? 20 : v === "3.4" ? 36 : 8; // what follows the data: tag + end, HMAC + end, or CRC + end
    if (buf.length < hl) break;
    const len = buf.readUInt32BE(hl - 4), total = hl + len + (six ? 4 : 0); // 3.5: the length counts nonce, data and tag, not the end marker
    if (len > MAX_LEN || len < (six ? 12 + 16 : tail)) { skip(4); continue; } // not a real length: look for the next start
    if (buf.length < total) break;
    if (buf.readUInt32BE(total - 4) !== (six ? S66 : S55)) { skip(4); continue; } // no end marker where the length says: not a message
    const m = buf.subarray(0, total); buf = buf.subarray(total);
    const seq = m.readUInt32BE(six ? 6 : 4), cmd = m.readUInt32BE(six ? 10 : 8);
    const out = { seq, cmd, ret: null, payload: null, bad: null };
    msgs.push(out);
    if (six !== (v === "3.5")) { out.bad = "a " + (six ? "3.5" : "3.3 / 3.4") + " message, but the light is set to " + v; continue; }
    const takeRet = (body) => {
      if (!fromLight) return body;
      if (body.length < 4 || (body.readUInt32BE(0) & 0xffffff00) !== 0) throw new Error("it has no return code (malformed)");
      out.ret = body.readUInt32BE(0); return body.subarray(4);
    };
    try {
      let body;
      if (six) {
        const iv = m.subarray(18, 30), tag = m.subarray(total - 20, total - 4), d = createDecipheriv("aes-128-gcm", key, iv);
        d.setAAD(m.subarray(4, 18)); d.setAuthTag(tag);
        body = takeRet(Buffer.concat([d.update(m.subarray(30, total - 20)), d.final()]));
        if (body.subarray(0, 3).toString() === "3.5" && body.length >= 15) body = body.subarray(15);
        out.payload = body;
      } else {
        const sumAt = total - tail;
        if (v === "3.4") { if (!hmac(key, m.subarray(0, sumAt)).equals(m.subarray(sumAt, total - 4))) throw new Error("its signature does not match (wrong key?)"); }
        else if (crc32(m.subarray(0, sumAt)) !== m.readUInt32BE(sumAt)) throw new Error("its checksum does not match (damaged)");
        body = takeRet(m.subarray(16, sumAt));
        if (body.subarray(0, 3).toString() === v && body.length > 15) body = body.subarray(15);
        if (body.length && body.length % 16 === 0) body = unecb(key, body);
        else if (body.length && (!fromLight || out.ret === 0) && v !== "3.4") throw new Error("it is not encrypted as expected (wrong key?)"); // only an error text may come unencrypted
        if (body.subarray(0, 3).toString() === v && body.length >= 15) body = body.subarray(15); // a version header alone: an empty reply
        out.payload = body;
      }
    } catch (e) { out.payload = null; out.ret = null; out.bad = /\(/.test(e?.message) ? e.message : "it could not be decrypted (wrong key or version?)"; }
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

/** One bulb's color for data point 61, as 12 hex digits (hue, saturation, value), rounded a little so a theme's colors group into
 *  fewer messages. Black is value 0 (that bulb dark). level: 1-100. */
export function bulbData([r, g, b], level) {
  if (Math.max(r, g, b) === 0) return "000000000000";
  const [h, s, v] = [0, 4, 8].map((i) => parseInt(colorData([r, g, b], level).slice(i, i + 4), 16));
  const q = (x, step, lo, hi) => Math.min(hi, Math.max(lo, Math.round(x / step) * step));
  return [q(h, 5, 0, 355), q(s, 50, 0, 1000), q(v, 50, 10, 1000)].map((n) => n.toString(16).padStart(4, "0")).join("");
}
/** Per-bulb colors (Lumary strands; found on a real L-PO60F1, which never lists data point 61 but takes it). The value is base64 of
 *  00 01, the bulb count (2 bytes), then 00 (every bulb) or 01 (only the bulbs listed), the color (bulbData, 6 bytes),
 *  and for 01: one byte 0x80 + how many, then one byte per bulb, counted from 1 (bulb 0 is ignored). Bulbs not listed keep their color. */
export function paintData(count, color, list = null) {
  const parts = [Buffer.from([0, 1, (count >> 8) & 255, count & 255, list ? 1 : 0]), Buffer.from(color, "hex")];
  if (list) parts.push(Buffer.from([0x80 | list.length, ...list.map((i) => i + 1)]));
  return Buffer.concat(parts).toString("base64");
}
const MAX_LIST = 127, MAX_BULBS = 255, FRAME_GAP = 250, MSG_GAP = 60, MAX_MSGS = 4; // a list's length shares a byte with the 0x80 flag; a bulb's number is one byte

// ---------- The light ----------
const MAX_BUF = 256 * 1024, MAX_WAITS = 16;
const KEY_HELP = "Check the Local Key and the protocol version.";
/** The data points this driver uses, and what each must hold: 20 power (true / false), 21 mode (text, like "colour"),
 *  24 color (12 hex digits: hue, saturation, value). Tuya's common "v2" light layout. */
export const PROFILE = { 20: "boolean", 21: "string", 24: "hsv" };
/** What a light's data points say about it: { fits: true } or { fits: false, why }. dps: the light's answer to a status question. */
export function checkDps(dps) {
  const missing = Object.keys(PROFILE).filter((k) => !(k in dps));
  if (missing.length) return { fits: false, why: `it has no data point ${missing.join(", ")} (its data points are ${Object.keys(dps).slice(0, 12).join(", ") || "none"})` };
  const wrong = Object.entries(PROFILE).filter(([k, type]) => (type === "hsv" ? !(typeof dps[k] === "string" && /^[0-9a-f]{12}$/i.test(dps[k])) : typeof dps[k] !== type));
  if (wrong.length) return { fits: false, why: `its data point${wrong.length > 1 ? "s" : ""} ${wrong.map(([k]) => `${k} (${JSON.stringify(dps[k]).slice(0, 20)})`).join(", ")} ${wrong.length > 1 ? "hold" : "holds"} something else than this driver sends` };
  return { fits: true };
}
const dpsOf = (j) => { const d = j?.dps ?? j?.data?.dps; return d && typeof d === "object" && !Array.isArray(d) ? d : null; };
const text = (p) => p?.toString("utf8").replace(/[^\x20-\x7e]/g, "").slice(0, 80) ?? "";
const jsonOf = (p) => { try { const j = JSON.parse(p.toString("utf8")); return j && typeof j === "object" && !Array.isArray(j) ? j : null; } catch { return null; } };

/** How each kind of reply is judged. A reply only counts when its integrity checks pass (unpack), its return code is 0, it is of the same
 *  command, and its content fits: (m) => { value } (done), null (keep waiting: more is coming), or it throws (failed).
 *  Control: an empty reply is the light's acknowledgement (tinytuya counts the "null ack" as done); any other reply must be a JSON object, and
 *  data points it reports must match what was set. Anything else (an error text such as "data unvalid") is a failure.
 *  Query: the answer must be a JSON object with data points; an empty acknowledgement first is allowed (the real answer follows), never the answer. */
const judge = {
  control: (sent) => (m) => {
    if (!m.payload.length) return { value: null };
    const j = jsonOf(m.payload);
    if (!j) throw new Error(`The light refused the command (${text(m.payload) || "an unreadable reply"}).`);
    const d = dpsOf(j);
    for (const k of ["20", "21"]) if (d && k in d && k in sent && d[k] !== sent[k]) throw new Error(`The light reported ${k === "20" ? "power" : "mode"} ${JSON.stringify(d[k])} after being sent ${JSON.stringify(sent[k])}.`);
    return { value: d };
  },
  query: () => (m) => {
    if (!m.payload.length) return null;
    const j = jsonOf(m.payload);
    if (!j) throw new Error(/data unvalid/.test(text(m.payload)) ? "The light does not answer status questions the usual way (tinytuya calls it a \"device22\" light), so the app cannot check it. See docs/tuya-lights.md." : `The light's answer could not be read (${text(m.payload) || "not JSON"}).`);
    const d = dpsOf(j);
    if (!d) throw new Error("The light's answer had no data points.");
    return { value: d };
  },
};

export class TuyaLight {
  #o; #sock = null; #pending = null; #gen = 0; #buf = Buffer.alloc(0); #seq = 0; #key = null; #waits = []; #negotiate = null; #connecting = null; #beat = null; #used = 0; #ip = null;
  #level = 100; #color = null; #sent = null; #dark = null; #profile = null; #colors = null; #bulbs = null; #lastFrame = 0;
  #pause(ms) { return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve(); }
  /** { id, host, key (Local Key), version "3.3" | "3.4" | "3.5", log, home (network.mjs Home), unverified (see #checkProfile);
   *  for tests: connect(host, port), address(host) (checks the light is at home), waitMs } */
  constructor(o) {
    this.#o = { connect: (h, p) => new Socket().connect(p, h), address: (h) => lightAddress(h, o.home ? { home: o.home } : {}), log: () => {}, waitMs: WAIT_MS, unverified: false, pace: [FRAME_GAP, MSG_GAP], ...o };
  }
  get #v() { return this.#o.version; }
  #localKey() { return Buffer.from(this.#o.key, "latin1"); }

  /** One connection at a time. Each connection has its own number (gen): events from an older one are ignored, so it cannot close a newer one. */
  async #open() {
    if (this.#sock && this.#key) { (this.#o.home ?? defaultHome()).checkLight(this.#ip, this.#o.host); return; } // still allowed: the home networks may have changed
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
      this.#pending = null; this.#sock = s; this.#ip = ip; this.#buf = Buffer.alloc(0); this.#key = this.#v === "3.3" ? this.#localKey() : null;
      s.on("data", (d) => { if (this.#sock === s) this.#read(d); });
      s.on("error", () => {}); s.on("close", () => { if (this.#sock === s) this.#drop(new Error("not responding")); });
      s.setNoDelay?.(true);
      if (!this.#key) await this.#agree();
      if (gen !== this.#gen) throw new Error("closed");
      clearInterval(this.#beat);
      this.#beat = setInterval(() => { if (Date.now() - this.#used > IDLE_MS) return this.close(); this.#send(CMD.HEARTBEAT, Buffer.from("{}"), null).catch(() => {}); }, HEARTBEAT_MS);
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
  /** The wait a message answers. 3.3 / 3.4: the same sequence number and command. 3.5 lights number their replies with their own counter, not the
   *  command's (tinytuya: "v3.5 devices respond with a global incrementing seqno, not the sent seqno"), so there the oldest wait for that
   *  command is answered. The light's own news (status pushes, command 8) never answers anything. */
  #waitFor(m) { return this.#waits.find((w) => w.cmd === m.cmd && (this.#v === "3.5" || w.seq === m.seq)) ?? null; }
  #read(d) {
    if (this.#buf.length + d.length > MAX_BUF) return this.#drop(new Error("not responding (the light sent too much)"));
    const key = this.#key ?? this.#localKey(), { msgs, rest } = unpack(this.#v, key, Buffer.concat([this.#buf, d]));
    this.#buf = rest;
    for (const m of msgs) {
      if (m.cmd === CMD.NEG_RESP && this.#negotiate) {
        const n = this.#negotiate; this.#negotiate = null;
        if (m.bad || m.ret !== 0) n.no(new Error("The light did not accept the Local Key. " + KEY_HELP)); else n.ok(m.payload);
        continue;
      }
      const w = this.#waitFor(m);
      if (!w) { this.#echo(m); continue; } // the light's own news, or a reply to something no longer waited for
      if (m.bad) { w.no(new Error("The light's reply could not be trusted: " + m.bad + ". " + KEY_HELP)); continue; }
      if (m.ret !== 0) { const why = text(m.payload); w.no(new Error(`The light refused the command (code ${m.ret}${why ? ": " + why : ""}). ` + KEY_HELP)); continue; }
      let r; try { r = w.judge(m); } catch (e) { w.no(e); continue; }
      if (r) w.ok(r.value);
    }
  }
  /** A real Lumary strand (3.5) reports every per-bulb setting (61) it takes as its own news (command 8), and now and then sends no other answer.
   *  News holding exactly what a per-bulb command set (a long one-off value, so never a coincidence) completes it. Other news never does (TUYA-007). */
  #echo(m) {
    if (this.#v !== "3.5" || m.cmd !== CMD.STATUS || m.bad || m.ret !== 0 || !m.payload?.length) return;
    const d = dpsOf(jsonOf(m.payload)); if (!d) return;
    const w = this.#waits.find((x) => x.cmd === CMD.CONTROL_NEW && typeof x.judge.sent?.["61"] === "string" && Object.entries(x.judge.sent).every(([k, v]) => d[k] === v));
    if (w) w.ok(d);
  }
  #write(b) { if (!this.#sock) throw new Error("not responding"); this.#sock.write(b); }
  /** Ends the connection (or the one being made): every wait and timer goes with it. What the app knew about the light is forgotten too
   *  (its data points, whether it is dark, the last color), since the light may have restarted: the next command checks and sends again. */
  #drop(e) {
    this.#gen++;
    clearInterval(this.#beat); this.#beat = null;
    this.#pending?.destroy(); this.#pending = null;
    this.#sock?.destroy(); this.#sock = null; this.#key = null; this.#ip = null; this.#buf = Buffer.alloc(0);
    this.#sent = null; this.#dark = null; this.#profile = null; this.#bulbs = null;
    const n = this.#negotiate; this.#negotiate = null; n?.no(e);
    const waits = this.#waits; this.#waits = []; for (const w of waits) w.no(e);
  }
  /** Sends one command. judge: how its reply is judged (null: no reply expected). Resolves with the judged value. */
  async #send(cmd, payload, judgeFn) {
    if (!this.#sock) throw new Error("not responding");
    if (judgeFn && this.#waits.length >= MAX_WAITS) throw new Error("not responding (too many commands waiting)");
    const seq = ++this.#seq;
    const got = judgeFn ? new Promise((ok, no) => {
      const w = { seq, cmd, judge: judgeFn };
      const done = () => { clearTimeout(t); this.#waits = this.#waits.filter((x) => x !== w); };
      const t = setTimeout(() => { done(); no(new Error("not responding")); }, this.#o.waitMs);
      w.ok = (v) => { done(); ok(v); }; w.no = (e) => { done(); no(e); };
      this.#waits.push(w);
    }) : null;
    this.#write(pack(this.#v, this.#key, seq, cmd, payload));
    return got;
  }
  /** Asks the light for its data points. Returns them ({ "20": true, ... }). */
  async #query() {
    const t = Math.floor(Date.now() / 1000), id = this.#o.id;
    return this.#send(this.#v === "3.3" ? CMD.DP_QUERY : CMD.DP_QUERY_NEW, Buffer.from(JSON.stringify({ gwId: id, devId: id, uid: id, t: String(t) })), judge.query());
  }
  /** Once per connection: does the light use the data points this driver sends, with the right kinds of values? Three outcomes:
   *  compatible (driven), incompatible (refused, nothing sent) and unknown (no usable answer: refused too, nothing sent).
   *  unverified: the owner deliberately chose to try a light that cannot be checked (docs/tuya-lights.md, "Lights That Cannot Be Checked").
   *  Then an unknown light is driven anyway, with a note in the log; an incompatible one never is. */
  async #checkProfile() {
    if (this.#profile === "ok" || this.#profile === "tried") return;
    let dps = null, why = null;
    try { dps = await this.#query(); } catch (e) { if (/^closed$/.test(e.message)) throw e; why = e.message; }
    if (dps) {
      const c = checkDps(dps);
      if (!c.fits) throw new Error(`This light is not one the app can drive yet: ${c.why}. Tuya's common light set (20 power, 21 mode, 24 color) is needed. See docs/tuya-lights.md.`);
      this.#profile = "ok"; return;
    }
    if (!this.#sock) throw new Error(why ?? "not responding");
    if (this.#o.unverified) { this.#profile = "tried"; this.#o.log(`Tuya light ${this.#o.host}: its data points could not be checked (${why}); driving it anyway, as chosen (experimental).`); return; }
    throw new Error(`The light did not say which settings it uses (${why === "not responding" ? "no answer to the status question" : why}), so the app does not send it commands. See docs/tuya-lights.md, "Lights That Cannot Be Checked".`);
  }
  /** Set data points, like { 20: true }. Resolves only after the light's own acknowledgement. */
  async #set(dps) {
    this.#used = Date.now();
    await this.#open();
    try {
      await this.#checkProfile();
      const t = Math.floor(Date.now() / 1000), id = this.#o.id;
      const body = this.#v === "3.3" ? { devId: id, uid: id, t: String(t), dps } : { protocol: 5, t, data: { dps } };
      await this.#send(this.#v === "3.3" ? CMD.CONTROL : CMD.CONTROL_NEW, Buffer.from(JSON.stringify(body)), (() => { const s = Object.fromEntries(Object.entries(dps).map(([k, v]) => [String(k), v])); return Object.assign(judge.control(s), { sent: s }); })());
    } catch (e) { this.#drop(e); throw e; }
  }
  async setPower(on) { await this.#set({ 20: !!on }); this.#sent = null; this.#bulbs = null; this.#dark = !on; }
  async setBrightness(v) { this.#level = Math.min(100, Math.max(1, v)); if (this.#colors) await this.setColors(this.#colors); else if (this.#color) await this.setColor(this.#color); }
  /** One color per bulb (Lumary strands: see paintData). Only bulbs whose color changed are sent, one message per color, the biggest
   *  groups first and at most MAX_MSGS a call, so a frame stays short and Off is never stuck behind it (the rest go with the next frames).
   *  A fresh start (after a new connection, power or many changes) first fills the strand with its most common color. */
  async setColors(colors) {
    this.#colors = colors;
    const n = Math.min(MAX_BULBS, this.#o.bulbs ?? colors.length), keys = Array.from({ length: n }, (_, i) => bulbData(colors[i] ?? [0, 0, 0], this.#level));
    if (keys.every((k) => k === "000000000000")) {
      if (this.#dark !== true) { await this.#set({ 20: false }); this.#dark = true; this.#bulbs = null; }
      return;
    }
    let prev = this.#dark === false ? this.#bulbs : null;
    if (prev && keys.filter((k, i) => k !== prev[i]).length > n / 2) prev = null;
    const msgs = []; // [data, bulbs it sets, color]
    let todo = keys.map((k, i) => [k, i]);
    if (!prev) {
      const count = new Map(); for (const k of keys) count.set(k, (count.get(k) ?? 0) + 1);
      const base = [...count].sort((a, b) => b[1] - a[1])[0][0];
      msgs.push([paintData(n, base), null, base]); todo = todo.filter(([k]) => k !== base);
    } else todo = todo.filter(([k, i]) => k !== prev[i]);
    const groups = new Map(); for (const [k, i] of todo) groups.set(k, [...(groups.get(k) ?? []), i]);
    for (const [k, list] of [...groups].sort((x, y) => y[1].length - x[1].length))
      for (let j = 0; j < list.length; j += MAX_LIST) msgs.push([paintData(n, k, list.slice(j, j + MAX_LIST)), list.slice(j, j + MAX_LIST), k]);
    if (!msgs.length) return;
    // Gentle: a real strand missed answers when sent to nonstop, so frames are at least FRAME_GAP apart and messages MSG_GAP apart.
    const [frameGap, msgGap] = this.#o.pace;
    await this.#pause(this.#lastFrame + frameGap - Date.now()); this.#lastFrame = Date.now();
    const now = prev ? [...prev] : Array(n).fill(null); this.#bulbs = null; // until a message is through, the light's colors are not known
    for (const [j, [m, list, k]] of msgs.slice(0, MAX_MSGS).entries()) {
      if (j) await this.#pause(msgGap);
      if (j === 0 && this.#dark !== false) await this.#set({ 20: true, 21: "colour" }); // on its own: the strand reports these apart from 61
      await this.#set({ 61: m });
      this.#dark = false; this.#sent = null;
      if (!list) now.splice(0, n, ...Array(n).fill(k)); else for (const i of list) now[i] = k;
      this.#bulbs = [...now];
    }
  }
  /** One color for the whole strand. Sent only when it changes. Black switches the light off (Tuya's dimmest color is still lit), and the next
   *  color switches it back on. After a new connection the app does not know whether the light is on, so it says so again. */
  async setColor(c) {
    this.#color = c; this.#bulbs = null;
    if (Math.max(...c) === 0) { if (this.#dark !== true) { await this.#set({ 20: false }); this.#dark = true; this.#sent = null; } return; }
    const data = colorData(c, this.#level);
    if (data === this.#sent && this.#dark === false) return;
    await this.#set(this.#dark !== false ? { 20: true, 21: "colour", 24: data } : { 21: "colour", 24: data });
    this.#dark = false; this.#sent = data;
  }
  /** What the light reports: { on }, or null when it does not answer, or not with a true / false power setting. A question, never a command. */
  async status() {
    try { this.#used = Date.now(); await this.#open(); const dps = await this.#query(); return typeof dps["20"] === "boolean" ? { on: dps["20"] } : null; }
    catch { return null; }
  }
  close() { this.#drop(new Error("closed")); }
}
