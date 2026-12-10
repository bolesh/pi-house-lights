// WLED driver: a strand run by a WLED controller (https://kno.wled.ge). Not yet tried on a real controller.
// Power goes through WLED's JSON API (HTTP); colors go out as UDP realtime packets (DNRGB, port 21324), one color per bulb.
// WLED shows realtime colors for a few seconds after the last packet, then goes back to its own effect; the app sends every 120 ms while playing.
// Brightness is applied to the colors here, and WLED's own brightness is set to full when the app turns it on, so the app's level is the only one.
import { createSocket } from "node:dgram";

const PORT = 21324, DNRGB = 4, HOLD_S = 5, PER_PACKET = 489; // 489 LEDs fit one packet (WLED's limit)

/** host: IP address or name. bulbs: how many LEDs the app sends. http(url, options) and udp(bytes) are passed in by tests. */
export class Wled {
  #host; #bulbs; #level = 100; #http; #udp; #sock = null;
  constructor(host, { bulbs, http = fetch, udp = null }) {
    this.#host = host; this.#bulbs = bulbs; this.#http = http;
    this.#udp = udp ?? ((b) => new Promise((ok, no) => { this.#sock ??= createSocket("udp4"); this.#sock.send(b, PORT, this.#host, (e) => (e ? no(e) : ok())); }));
  }
  async #json(body) {
    const r = await this.#http(`http://${this.#host}/json/state`, { method: body ? "POST" : "GET", headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(4000) });
    if (!r.ok) throw new Error("WLED answered " + r.status);
    return r.json();
  }
  async setPower(on) {
    try { await this.#json(on ? { on: true, bri: 255 } : { on: false }); } catch (e) { throw new Error(e?.name === "TimeoutError" || /fetch failed/i.test(e?.message) ? "not responding" : e.message); }
  }
  async setBrightness(v) { this.#level = Math.min(100, Math.max(1, v)); }
  async setColors(colors) {
    if (colors.length !== this.#bulbs) throw new Error(`Expected ${this.#bulbs} colors, got ${colors.length}.`);
    const k = this.#level / 100;
    for (let start = 0; start < colors.length; start += PER_PACKET) {
      const part = colors.slice(start, start + PER_PACKET), b = Buffer.alloc(4 + part.length * 3);
      b[0] = DNRGB; b[1] = HOLD_S; b.writeUInt16BE(start, 2);
      part.forEach((c, i) => { for (let j = 0; j < 3; j++) b[4 + i * 3 + j] = Math.round(c[j] * k); });
      await this.#udp(b);
    }
  }
  /** What WLED reports: { on }, or null when it does not answer. */
  async status() { try { const s = await this.#json(); return { on: !!s.on }; } catch { return null; } }
  close() { this.#sock?.close(); this.#sock = null; }
}
