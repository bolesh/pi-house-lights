// TEMPLATE: copy this file to <kind>.mjs for a new kind of light. See README.md in this folder.
// Fill in the four marked places, add the kind to app/shared/kinds.js, and add one line to MAKERS in index.mjs.
// This file itself is not used by the app.

/** Settings come from the fields in kinds.js, for example { host, bulbs }. send(bytes) is passed in by tests. */
export class MyLight {
  #host; #bulbs; #level = 100; #send;
  constructor({ host, bulbs, send = null }) {
    this.#host = host; this.#bulbs = bulbs;
    this.#send = send ?? (async (bytes) => {
      // 1. How a message reaches the light: an HTTP request, a UDP packet, a TCP socket...
      throw new Error("not responding");
    });
  }
  async setPower(on) {
    // 2. Turn it on or off. Throw new Error("not responding") if the light does not answer.
    await this.#send({ power: on });
  }
  async setBrightness(level) {
    // 3. 1 to 100. Some lights take a brightness command; others need the colors scaled (keep #level and use it below).
    this.#level = level;
  }
  async setColors(colors) {
    // 4. One [r, g, b] per bulb, about 8 times a second. (For a light that shows one color, write setColor([r, g, b]) instead
    //    and set paint: "one" in kinds.js.)
    if (colors.length !== this.#bulbs) throw new Error(`Expected ${this.#bulbs} colors, got ${colors.length}.`);
    await this.#send({ colors: colors.map((c) => c.map((v) => Math.round((v * this.#level) / 100))) });
  }
  close() { /* let go of sockets and timers, if any */ }
}
