// Finds the strands by their permanent ID, never by a saved address: a router restart can give a light's old address to some other device.
// A command is sent only to an address whose ID was confirmed within TRUST_MS, so an old address can be used for at most that long.
import { createSocket } from "node:dgram";
import { networkInterfaces } from "node:os";

// Nothing is asked while a strand is idle: only while something is playing on it or it still has to be turned off.
const ASK_MS = 900000;   // confirm a strand in use this often (every 15 minutes)
const AGAIN_MS = 5000;   // no answer: ask again this soon
const TRUST_MS = ASK_MS + 30000; // one check and 30 s without an answer: not responding, stop sending
const SWEEP_MS = 60000, SLOW_MS = 600000; // look through the home network for a strand in use: every minute for 10 minutes, then every 10
const WAIT_MS = 1500;    // how long a command waits for its strand to be confirmed
const SCAN = { cmd: "scan", data: { account_topic: "reserve" } };
const net = (ip) => ip.split(".").slice(0, 3).join(".");

export class Finder {
  #ids = null; #wire; #now; #home; #at = {}; #sweeping = false; #swept = -Infinity; #since = null; #use = new Set(); #waiting = []; #asking = []; #timer = null; #log; #found = new Map();
  /** ids: { [light]: Device ID, ... }. wire: { send(message, port, ip) }. home(): this computer's address on the lights' network, or null. */
  constructor(ids, wire, { now = () => Date.now(), home, log = () => {} }) {
    this.#wire = wire; this.#now = now; this.#home = home; this.#log = log;
    this.setIds(ids);
  }
  /** The strands to look for. Lights can be added and removed while the app runs. */
  setIds(ids) {
    const was = this.#ids ?? {};
    this.#ids = Object.fromEntries(Object.entries(ids).map(([l, id]) => [id.toUpperCase(), l]));
    for (const l of Object.keys(this.#at)) if (ids[l]?.toUpperCase() !== Object.keys(was).find((k) => was[k] === l)) delete this.#at[l];
    for (const l of Object.keys(ids)) this.#at[l] ??= { ip: null, seen: -Infinity, asked: -Infinity, tries: 0, idle: true };
    this.#use = new Set([...this.#use].filter((l) => this.#at[l]));
  }
  #fresh(l) { const x = this.#at[l]; return !!x?.ip && !x.idle && this.#now() - x.seen < TRUST_MS; }
  /** The confirmed address of a strand, or null. */
  address(l) { return this.#fresh(l) ? this.#at[l].ip : null; }
  /** When each strand last answered. */
  seen(l) { if (!this.#at[l]) return null; return this.#at[l].seen === -Infinity ? null : this.#at[l].seen; }
  /** Every message that arrives on port 4002. Anything that is not one of our strands is ignored. */
  receive(text, from) {
    const here = this.#home();
    if (!here || net(from) !== net(here)) return;
    let m; try { m = JSON.parse(text)?.msg; } catch { return; }
    if (m?.cmd === "devStatus") { const l = Object.keys(this.#at).find((q) => this.address(q) === from), on = m.data?.onOff; if (l && (on === 0 || on === 1)) this.#asking = this.#asking.filter((x) => { if (x.l === l) x.ok({ on: on === 1 }); return x.l !== l; }); return; }
    if (m?.cmd !== "scan" || typeof m.data?.device !== "string") return;
    const id = m.data.device.toUpperCase();
    if (/^[0-9A-F]{2}(:[0-9A-F]{2}){5,7}$/.test(id)) this.#found.set(id, { device: id, model: typeof m.data.sku === "string" ? m.data.sku.slice(0, 20) : "", ip: from, at: this.#now() });
    if (!Object.hasOwn(this.#ids, id)) { // some other Govee device now sits where a strand was
      for (const [l, x] of Object.entries(this.#at)) if (x.ip === from) { this.#log(`${l} is no longer at ${from}`); x.ip = null; }
      return;
    }
    const l = this.#ids[id];
    for (const [o, x] of Object.entries(this.#at)) if (o !== l && x.ip === from) x.ip = null;
    if (this.#at[l].ip !== from) this.#log(`${l} found at ${from}`);
    Object.assign(this.#at[l], { ip: from, seen: this.#now(), asked: this.#now(), idle: false });
    this.#waiting = this.#waiting.filter((x) => { if (x.l === l) x.ok(); return x.l !== l; });
  }
  async #ask(ip) { try { await this.#wire.send(SCAN, 4001, ip); } catch { /* asked again later */ } }
  /** The strands in use right now. All others are left alone. */
  use(list) {
    const was = this.#use; this.#use = new Set(list.filter((l) => this.#at[l]));
    for (const l of this.#use) if (!was.has(l)) Object.assign(this.#at[l], { idle: true, asked: -Infinity, tries: 0 }); // confirm again before it plays
  }
  async tick() {
    const now = this.#now();
    for (const l of this.#use) {
      const x = this.#at[l], answered = !x.idle && x.seen >= x.asked;
      if (x.ip && now - x.asked >= (answered ? ASK_MS : AGAIN_MS)) { x.asked = now; await this.#ask(x.ip); }
    }
    // A strand with a known address gets a few tries there first.
    const lost = [...this.#use].some((l) => !this.#fresh(l) && !(this.#at[l].ip && this.#at[l].tries++ < 6));
    for (const l of Object.keys(this.#at)) if (this.#fresh(l) || !this.#use.has(l)) this.#at[l].tries = 0;
    if (!lost) { this.#since = null; return; }
    this.#since ??= now;
    if (!this.#sweeping && now - this.#swept >= (now - this.#since < SLOW_MS ? SWEEP_MS : SLOW_MS)) await this.#sweep();
  }
  /** Wait a moment for a strand to confirm itself at its last address. */
  async #confirm(l) {
    const x = this.#at[l];
    if (!x?.ip) return;
    let t; const heard = new Promise((ok) => { this.#waiting.push({ l, ok }); t = setTimeout(ok, WAIT_MS); t.unref?.(); });
    x.asked = this.#now(); await this.#ask(x.ip); await heard; clearTimeout(t);
  }
  async #sweep() {
    const here = this.#home();
    if (!here) return;
    this.#sweeping = true; this.#swept = this.#now();
    try { for (let i = 1; i < 255; i++) { const ip = `${net(here)}.${i}`; if (ip !== here) { await this.#ask(ip); await this.#wire.pause?.(10); } } }
    finally { this.#sweeping = false; }
  }
  /** Add A Light: every Govee light with LAN Control that answers a look through the home network, newest first. Takes about ms. */
  async discover(ms = 5000) {
    const start = this.#now();
    if (!this.#sweeping) this.#sweep().catch(() => {});
    await new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });
    return [...this.#found.values()].filter((x) => x.at >= start).sort((a, b) => a.ip.localeCompare(b.ip, undefined, { numeric: true }));
  }
  /** Send one command to a strand, only where it was just confirmed. */
  async command(l, cmd, data) {
    if (!this.#fresh(l)) await this.#confirm(l);
    const ip = this.address(l);
    if (!ip) throw new Error("not responding");
    await this.#wire.send({ cmd, data }, 4003, ip);
  }
  /** What a strand reports, or null when it does not answer in time. */
  async status(l) {
    let t; const said = new Promise((ok) => { this.#asking.push({ l, ok }); t = setTimeout(() => ok(null), WAIT_MS); t.unref?.(); });
    try { await this.command(l, "devStatus", {}); return await said; }
    finally { clearTimeout(t); this.#asking = this.#asking.filter((x) => x.l !== l); }
  }
  run() { const go = () => this.tick().catch((e) => this.#log(e.message)).finally(() => { if (this.#timer !== null) this.#timer = setTimeout(go, 1000); }); this.#timer = 0; go(); }
  close() { clearTimeout(this.#timer); this.#timer = null; }
}

/** This computer's address on the home network: Wi-Fi first (card), else the first other one. */
const homeAddress = (card) => {
  const all = networkInterfaces(), v4 = (list) => list?.find((a) => a.family === "IPv4" && !a.internal)?.address ?? null;
  return v4(all[card]) ?? Object.values(all).map(v4).find(Boolean) ?? null;
};
/** The real network: port 4002 for the strands' replies. */
export function openNetwork(ids, { card = "wlan0", log } = {}) {
  const home = () => homeAddress(card);
  const udp = createSocket({ type: "udp4" });
  const wire = {
    send: (msg, port, ip) => new Promise((ok, no) => udp.send(JSON.stringify({ msg }), port, ip, (e) => (e ? no(e) : ok()))),
    pause: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
  const finder = new Finder(ids, wire, { home, log });
  udp.on("message", (b, from) => { if (b.length < 4096) finder.receive(b.toString("utf8"), from.address); });
  udp.on("error", (e) => log?.("Network: " + e.message));
  return new Promise((ok, no) => { udp.once("error", no); udp.bind(4002, () => { udp.off("error", no); finder.run(); ok({ finder, close() { finder.close(); udp.close(); } }); }); });
}
