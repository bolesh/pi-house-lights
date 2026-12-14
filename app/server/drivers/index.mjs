// Every kind of light the app can drive. To add one, see README.md in this folder.
import { KINDS, driverOf } from "../../shared/kinds.js";
import { pretendLight } from "./pretend.mjs";
import { Strand, GoveeBulb } from "./govee.mjs";
import { Wled } from "./wled.mjs";
import { TuyaLight } from "./tuya.mjs";

/** How to make each kind's driver. d: the saved light ({ id, driver, bulbs, ...its fields }). ctx: { govee() (the Govee finder, or null), log, home (network.mjs Home: where lights may be) }. */
export const MAKERS = {
  pretend: () => pretendLight({ keep: false }),
  govee: (d, ctx) => d.type === "bulb" ? new GoveeBulb((c, x) => { const f = ctx.govee(); if (!f) throw new Error("not responding"); return f.command(d.id, c, x); }, { status: async () => ctx.govee()?.status(d.id) ?? null }) : new Strand((c, x) => { const f = ctx.govee(); if (!f) throw new Error("not responding"); return f.command(d.id, c, x); }, { bulbs: d.bulbs, points: d.bulbs, exact: true, status: async () => ctx.govee()?.status(d.id) ?? null }),
  wled: (d, ctx) => new Wled(d.host, { bulbs: d.bulbs, home: ctx.home }),
  tuya: (d, ctx) => new TuyaLight({ id: d.device, host: d.host, key: d.key, version: d.version, log: ctx.log, home: ctx.home, unverified: d.check === "experimental", bulbs: d.bulbs }),
};

/** The driver for one saved light (Lumary uses Tuya's). Lights that show one color at a time are wrapped so they can play any theme. */
export function makeDriver(d, ctx) {
  const drv = MAKERS[driverOf(d.driver)](d, ctx);
  return KINDS[d.driver].paint === "one" ? oneColor(drv) : drv;
}

const STEP_MS = 3000;
/** For a light that shows one color at a time (driver has setColor(rgb)): it steps through the colors a theme shows, one every 3 seconds.
 *  A one-color theme stays that color; red and green alternate; a rainbow walks around the wheel. Near-black (the dark part of a twinkle) is skipped. */
export function oneColor(drv, { now = () => Date.now() } = {}) {
  let cur = null, at = -Infinity;
  const key = (c) => c.map((v) => v >> 4).join();
  return {
    oneColor: true, inner: drv,
    setPower: async (on) => { if (on) at = -Infinity; return drv.setPower(on); },
    setBrightness: (v) => drv.setBrightness(v),
    async setColors(colors) {
      if (now() - at >= STEP_MS || !cur) {
        const seen = new Map();
        for (const c of colors) if (c[0] + c[1] + c[2] > 45 && !seen.has(key(c))) seen.set(key(c), c);
        const list = [...seen.values()];
        if (!list.length) cur = [0, 0, 0];
        else { const i = cur ? list.findIndex((c) => key(c) === key(cur)) : -1; cur = list[(i + 1) % list.length]; }
        at = now();
      }
      return drv.setColor(cur);
    },
    ...(drv.status && { status: () => drv.status() }),
    close: () => drv.close?.(),
  };
}
