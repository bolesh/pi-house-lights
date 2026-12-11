// WLED driver: a strand run by a WLED controller (https://kno.wled.ge). Not yet tried on a real controller.
// Power goes through WLED's JSON API (HTTP); colors go out as UDP realtime packets (DNRGB, port 21324), one color per bulb.
// WLED shows realtime colors until HOLD_S seconds after the last packet, then goes back to its own effect; the app sends every 120 ms while playing.
// Brightness is applied to the colors here, and WLED's own brightness is set to full when the app turns it on (runtime state only: nothing is
// saved to a preset), so the app's level is the only one. In WLED, Config > Sync Interfaces > Receive UDP Realtime must be on.
// UDP has no reply, so a sent packet does not prove the bulbs show it: while playing, the driver also asks WLED for its state every CHECK_MS,
// and a controller that does not answer is reported as not responding.
// Every HTTP reply is checked against WLED's JSON API (https://kno.wled.ge/interfaces/json-api/), not just "some JSON":
//   1. Once per address, /json/info must say brand "WLED" (the docs: "Always WLED for standard installations"), with a version and an LED count.
//   2. A state (GET /json/state, or a POST with "v": true, which makes WLED answer with the new state) must have on (true / false),
//      bri (0-255) and seg (the segments). A POST's state must show what was asked (on / off).
//   3. A reply that is refused (redirect, error, too big, not WLED's) has its body cancelled, so its connection is let go at once.
import { createSocket } from "node:dgram";
import { lightAddress, defaultHome } from "../network.mjs";

const PORT = 21324, DNRGB = 4, HOLD_S = 5, PER_PACKET = 489; // 489 LEDs fit one packet (WLED's documented limit)
const MAX_REPLY = 64 * 1024, CHECK_MS = 15000, ADDRESS_MS = 60000;
const release = (r) => { try { r?.body?.cancel?.().catch?.(() => {}); } catch { /* already read */ } };

/** Reads at most max bytes of a fetch reply; more is an error (a broken or hostile device cannot fill the Pi's memory). The rest is let go. */
export async function readCapped(r, max = MAX_REPLY) {
  if (+r.headers?.get?.("content-length") > max) { release(r); throw new Error("WLED's reply is too big."); }
  if (!r.body?.getReader) { const t = await r.text(); if (t.length > max) throw new Error("WLED's reply is too big."); return t; }
  const rd = r.body.getReader(), parts = []; let n = 0;
  for (;;) {
    const { done, value } = await rd.read(); if (done) break;
    if ((n += value.length) > max) { rd.cancel().catch(() => {}); throw new Error("WLED's reply is too big."); }
    parts.push(value);
  }
  return Buffer.concat(parts).toString("utf8");
}

const isObj = (j) => !!j && typeof j === "object" && !Array.isArray(j);
/** A WLED state object: on (true / false), bri (0-255), seg (a segment object or a list of them). */
export const isState = (j) => isObj(j) && typeof j.on === "boolean" && Number.isInteger(j.bri) && j.bri >= 0 && j.bri <= 255 && (Array.isArray(j.seg) || isObj(j.seg));
/** WLED's info object: brand "WLED", a version, and an LED count. */
export const isInfo = (j) => isObj(j) && j.brand === "WLED" && typeof j.ver === "string" && isObj(j.leds) && Number.isInteger(j.leds.count) && j.leds.count > 0;
const NOT_WLED = "This address answers, but not like a WLED controller. Check the address.";

/** host: IP address or name. bulbs: how many LEDs the app sends. http(url, options), udp(bytes, ip), lookup and home are passed in by tests. */
export class Wled {
  #host; #bulbs; #level = 100; #http; #udp; #sock = null; #lookup; #home; #now; #ip = null; #ipAt = -Infinity; #checked = -Infinity; #checkedAt = null; #wled = null;
  constructor(host, { bulbs, http = fetch, udp = null, lookup, home, now = () => Date.now() }) {
    this.#host = host; this.#bulbs = bulbs; this.#http = http; this.#lookup = lookup; this.#home = home; this.#now = now;
    this.#udp = udp ?? ((b, ip) => new Promise((ok, no) => { this.#sock ??= createSocket("udp4").on("error", () => {}); this.#sock.send(b, PORT, ip, (e) => (e ? no(e) : ok())); }));
  }
  /** The checked home address. A name is looked up again every minute (the router may move it); the address is checked again on every use,
   *  so a change to the home networks takes effect at once. */
  async #address() {
    if (!this.#ip || this.#now() - this.#ipAt > ADDRESS_MS) {
      const ip = await lightAddress(this.#host, { lookup: this.#lookup, ...(this.#home && { home: this.#home }) });
      if (ip !== this.#ip) this.#checked = -Infinity; // WLED-006: a state check counts only for the address it was made at
      this.#ip = ip; this.#ipAt = this.#now();
    }
    try { (this.#home ?? defaultHome()).checkLight(this.#ip, this.#host); } catch (e) { this.#ip = null; throw e; }
    return this.#ip;
  }
  /** One HTTP request to the controller. Returns the reply's JSON object. */
  async #request(ip, path, body) {
    let r;
    try {
      r = await this.#http(`http://${ip}${path}`, { method: body ? "POST" : "GET", redirect: "manual", headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(4000) });
    } catch (e) { this.#ip = null; throw new Error(e?.name === "TimeoutError" || /fetch failed|network|abort/i.test(e?.message) ? "not responding" : "not responding (" + e?.message + ")"); }
    if (r.status >= 300 && r.status < 400) { release(r); throw new Error("WLED answered with a redirect, which the app does not follow."); }
    if (!r.ok) { release(r); throw new Error("WLED answered " + r.status); }
    let j; try { j = JSON.parse(await readCapped(r)); } catch (e) { release(r); throw new Error(/too big/.test(e.message) ? e.message : "WLED's reply could not be read."); }
    if (!isObj(j)) throw new Error("WLED's reply could not be read.");
    return j;
  }
  /** GET (no body) returns the state; POST returns the new state ("v": true) and it must show what was asked. */
  async #json(body, ip) {
    ip ??= await this.#address();
    if (this.#wled !== ip) { if (!isInfo(await this.#request(ip, "/json/info"))) throw new Error(NOT_WLED); this.#wled = ip; }
    const j = await this.#request(ip, "/json/state", body && { ...body, v: true });
    if (!isState(j)) { this.#wled = null; throw new Error(NOT_WLED); }
    if (body && typeof body.on === "boolean" && j.on !== body.on) throw new Error(`WLED did not turn ${body.on ? "on" : "off"}.`);
    this.#checked = this.#now(); this.#checkedAt = ip;
    return j;
  }
  /** Off also ends realtime mode ("live": false), so the strand goes dark at once instead of holding the last colors. */
  async setPower(on) { await this.#json(on ? { on: true, bri: 255 } : { on: false, live: false }); }
  async setBrightness(v) { this.#level = Math.min(100, Math.max(1, v)); }
  async setColors(colors) {
    if (colors.length !== this.#bulbs) throw new Error(`Expected ${this.#bulbs} colors, got ${colors.length}.`);
    // WLED-006: the address is settled first, and colors go only to the address that was just checked: it answered as WLED (info, once per
    // address) with a valid state within CHECK_MS. A new address (the name now points elsewhere) is checked before any packet goes to it.
    const ip = await this.#address(), k = this.#level / 100;
    if (this.#wled !== ip || this.#checkedAt !== ip || this.#now() - this.#checked > CHECK_MS) await this.#json(undefined, ip);
    for (let start = 0; start < colors.length; start += PER_PACKET) {
      const part = colors.slice(start, start + PER_PACKET), b = Buffer.alloc(4 + part.length * 3);
      b[0] = DNRGB; b[1] = HOLD_S; b.writeUInt16BE(start, 2);
      part.forEach((c, i) => { for (let j = 0; j < 3; j++) b[4 + i * 3 + j] = Math.round(c[j] * k); });
      await this.#udp(b, ip);
    }
  }
  /** What WLED reports: { on }, or null when it does not answer, or not with a valid WLED state (never a guess of "off"). */
  async status() { try { const s = await this.#json(); return { on: s.on }; } catch { return null; } }
  close() { this.#sock?.close(); this.#sock = null; }
}
