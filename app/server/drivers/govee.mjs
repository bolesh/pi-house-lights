// Drivers for the real lights. Network access is passed in, so tests can use stand-ins.
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Govee strand over the local network (tested on Pro Outdoor H706C; turn on LAN Control in the Govee app). send(cmd, data) sends one LAN message, which is never acknowledged.
 *  status() asks what the strand reports: { on }, or null when it does not answer. */
export class Strand {
  #send; #sleep; #bulbs; #status; #exact; #streaming = false;
  // One color point per bulb, up to 120. 120 made a strand shut off when sent with the fixed length, so it is refused unless exact.
  // exact: send the frame's real length. The fixed 0xFA (250 bytes) only reaches about 82 colors.
  constructor(send, { bulbs, points = 119, sleep = wait, status = async () => null, exact = false }) {
    if (points > (exact ? 120 : 119) || bulbs > points) throw new Error("Strand size is not supported.");
    this.#send = send; this.#sleep = sleep; this.#bulbs = bulbs; this.#status = status; this.#exact = exact; this.points = points;
  }
  #razer(bytes) {
    const b = Buffer.from(bytes), sum = b.reduce((a, c) => a ^ c, 0);
    return this.#send("razer", { pt: Buffer.concat([b, Buffer.from([sum])]).toString("base64") });
  }
  async setPower(on) {
    let heard = false;
    for (let i = 0; i < 3; i++) {
      if (this.#streaming || !on) await this.#razer([0xbb, 0, 1, 0xb1, 0]);
      this.#streaming = false;
      await this.#send("turn", { value: on ? 1 : 0 });
      await this.#sleep(on ? 200 : 400);
      if (!on && i === 0) continue; // Off always goes out at least twice: its report was once in doubt
      const s = await this.#status();
      if (s) heard = true;
      if (s?.on === on) return;
    }
    if (!heard) throw new Error("not responding");
    if (!on) throw new Error("still on");
  }
  async setBrightness(v) { await this.#send("brightness", { value: v }); await this.#sleep(200); }
  async setColors(colors) {
    if (colors.length !== this.#bulbs) throw new Error(`Expected ${this.#bulbs} colors, got ${colors.length}.`);
    if (!this.#streaming) {
      await this.#razer([0xbb, 0, 1, 0xb1, 1]); this.#streaming = true; await this.#sleep(150); // once per start: repeating it made a strand flicker
    }
    const px = colors.flat();
    while (px.length < this.points * 3) px.push(0);
    const len = this.#exact ? 3 + px.length : 0xfa;
    await this.#razer([0xbb, len >> 8, len & 0xff, 0xb0, 0, this.points, ...px]);
  }
  // For the Add A Light test kit. Packet layouts follow govee-local-api (scene, section) and LedFx (stream).
  /** Any number of color points (2-120), exactly as given: shows how the strand spreads points over its bulbs. */
  async setPoints(colors) {
    if (colors.length < 2 || colors.length > 120) throw new Error("Send 2 to 120 points.");
    await this.#stream();
    const px = colors.flat();
    await this.#razer([0xbb, (3 + px.length) >> 8, (3 + px.length) & 0xff, 0xb0, 0, colors.length, ...px]);
  }
  /** A built-in scene by its code (22 = Rainbow on the Pro Outdoor strands). */
  async scene(code) { await this.#stop(); await this.#pt([0x33, 0x05, 0x04, code & 0xff, code >> 8]); }
  /** Light one of the strand's 15 sections in one color, the rest dark. */
  async section(k, [r, g, b]) {
    await this.#stop();
    const mask = (pick) => { const m = Array(7).fill(0); for (let i = 0; i < 15; i++) if (pick(i)) m[i >> 3] |= 1 << (i & 7); return m; };
    await this.#pt([0x33, 0x05, 0x15, 0x01, 0, 0, 0, 0, 0, 0, 0, 0, ...mask((i) => i !== k - 1)]);
    await this.#sleep(120);
    await this.#pt([0x33, 0x05, 0x15, 0x01, r, g, b, 0, 0, 0, 0, 0, ...mask((i) => i === k - 1)]);
  }
  async #stream() { if (!this.#streaming) { await this.#razer([0xbb, 0, 1, 0xb1, 1]); this.#streaming = true; await this.#sleep(150); } }
  async #stop() { if (this.#streaming) { await this.#razer([0xbb, 0, 1, 0xb1, 0]); this.#streaming = false; await this.#sleep(150); } }
  #pt(bytes) { const b = Buffer.alloc(20); Buffer.from(bytes).copy(b); b[19] = b.subarray(0, 19).reduce((a, c) => a ^ c, 0); return this.#send("ptReal", { command: [b.toString("base64")] }); }
}

/** A single Govee bulb over the local network (LAN Control on). One color at a time ("colorwc"), sent only when it changes,
 *  and at most every GAP_MS so a fading theme does not flood the bulb. status() asks what it reports, like Strand. */
export class GoveeBulb {
  static GAP_MS = 400;
  /** BULB-001: UDP has no delivery receipt, so a color can be lost on the way. The same color is sent again after this long, so a lost one
   *  is put right within seconds under a theme that holds one color. Sends never come closer together than GAP_MS. */
  static REFRESH_MS = 5000;
  #send; #sleep; #status; #now; #last = null; #at = -Infinity;
  constructor(send, { sleep = wait, status = async () => null, now = () => Date.now() } = {}) { this.#send = send; this.#sleep = sleep; this.#status = status; this.#now = now; }
  async setPower(on) {
    let heard = false;
    for (let i = 0; i < 3; i++) {
      await this.#send("turn", { value: on ? 1 : 0 }); this.#last = null;
      await this.#sleep(on ? 200 : 400);
      if (!on && i === 0) continue;
      const s = await this.#status();
      if (s) heard = true;
      if (s?.on === on) return;
    }
    if (!heard) throw new Error("not responding");
    if (!on) throw new Error("still on");
  }
  async setBrightness(v) { await this.#send("brightness", { value: v }); await this.#sleep(200); }
  /** colors: one color (a list of one, as the player sends every light). */
  async setColors(colors) {
    const [r, g, b] = colors[0] ?? [0, 0, 0], key = r + "," + g + "," + b;
    const since = this.#now() - this.#at;
    if (since < GoveeBulb.GAP_MS || (key === this.#last && since < GoveeBulb.REFRESH_MS)) return;
    await this.#send("colorwc", { color: { r, g, b }, colorTemInKelvin: 0 });
    this.#last = key; this.#at = this.#now();
  }
}
