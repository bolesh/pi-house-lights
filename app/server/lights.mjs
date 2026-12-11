// Makes a driver for every light in Settings > Devices, and keeps them in step when lights are added, changed or removed.
// The drivers themselves are in drivers/ (one file per kind of light; see drivers/README.md).
import { KINDS } from "../shared/kinds.js";
import { makeDriver, oneColor } from "./drivers/index.mjs";
import { pretendLight } from "./drivers/pretend.mjs";

/** What a light's driver is made from: when this changes, the driver is replaced (a new connection, type or bulb count). Where it hangs is not part of it. */
export const driverKey = (d, pretend = false) => JSON.stringify([pretend ? "pretend" : d.driver, d.driver, d.type, d.bulbs, (KINDS[d.driver]?.fields ?? []).map((f) => d[f.key] ?? null)]);

export class Lights {
  #pretend; #open; #log; #made = new Map(); #net = null; #opening = null; #using = () => []; #timer = null; #home;
  /** pretend: every light is a pretend one, whatever its kind (for trying the app on a computer away from the lights).
   *  openNetwork: opens the Govee finder (only when a Govee light is added). home: network.mjs Home (where lights may be). */
  constructor({ pretend = false, openNetwork = null, log = () => {}, home = undefined } = {}) { this.#pretend = pretend; this.#open = openNetwork; this.#log = log; this.#home = home; }
  /** Pretend lights by id, so the page can make one stop answering (a test of the alert). */
  get pretendOnes() { return Object.fromEntries([...this.#made].filter(([, m]) => m.driver.light).map(([id, m]) => [id, m.driver])); }
  #kind(d) { return this.#pretend ? "pretend" : d.driver; }
  async #network() {
    if (this.#net) return this.#net;
    if (!this.#open) throw new Error("The home network is not available.");
    this.#opening ??= this.#open({}, { log: (m) => this.#log("Govee: " + m) }).then((n) => { this.#net = n; this.#timer ??= setInterval(() => n.finder.use(this.#using()), 500); return n; });
    try { return await this.#opening; } catch (e) { this.#opening = null; throw e; }
  }
  /** Bring the drivers in line with the saved lights. Returns { [id]: driver }. */
  async sync(devices) {
    const keep = new Set();
    for (const d of devices) {
      if (!d.driver) continue; // added but not connected yet: nothing is ever sent to it
      const kind = this.#kind(d), key = driverKey(d, this.#pretend);
      keep.add(d.id);
      if (this.#made.get(d.id)?.key === key) continue;
      this.#made.get(d.id)?.driver.close?.();
      if (kind === "govee") try { await this.#network(); } catch (e) { this.#log("Network: " + e.message); }
      let driver;
      try { driver = kind === "pretend" ? pretendFor(d) : makeDriver(d, { govee: () => this.#net?.finder ?? null, log: this.#log, home: this.#home }); }
      catch (e) { this.#log(`${d.name}: ${e.message}`); driver = broken(e.message); }
      this.#made.set(d.id, { key, driver, device: kind === "govee" ? d.device : null });
    }
    for (const [id, m] of [...this.#made]) if (!keep.has(id)) { m.driver.close?.(); this.#made.delete(id); }
    this.#net?.finder.setIds(Object.fromEntries([...this.#made].filter(([, m]) => m.device).map(([id, m]) => [id, m.device])));
    return Object.fromEntries([...this.#made].map(([id, m]) => [id, m.driver]));
  }
  /** Look for Govee lights on the home network (Add A Light). With pretend lights nothing is searched. */
  async find() { if (this.#pretend) return { pretend: true, list: [] }; const n = await this.#network(); return { pretend: false, list: await n.finder.discover() }; }
  /** The driver for one light (the test kit drives it directly). */
  driver(id) { return this.#made.get(id)?.driver ?? null; }
  /** using(): the lights in use. Strands not in use are never asked anything. */
  watch(using) { this.#using = using; }
  close() { clearInterval(this.#timer); this.#timer = null; this.#net?.close(); for (const m of this.#made.values()) m.driver.close?.(); }
}

/** A pretend light that behaves like the real kind would: a one-color kind shows one color at a time. */
function pretendFor(d) {
  const p = pretendLight({ keep: false });
  if (KINDS[d.driver]?.paint !== "one" || d.type === "bulb") return p;
  const w = oneColor({ ...p, setColor: (c) => p.setColors(Array.from({ length: d.bulbs }, () => c)) });
  w.light = p.light;
  return w;
}
/** A light whose driver could not be made: every call says why, so Settings > Devices shows it as not responding. */
const broken = (why) => { const no = async () => { throw new Error(why); }; return { setPower: no, setBrightness: no, setColors: no }; };
