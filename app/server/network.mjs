// Who counts as "home", for the web page and for the lights.
//
// The page: this Pi itself, plus devices on the Pi's home connections. Home connections are, by default, the Pi's wired and Wi-Fi network
// connections only (eth0, wlan0, end0, enp1s0, wlp2s0 and the like). VPNs, tunnels and virtual adapters (tun0, wg0, tailscale0, docker0,
// br-..., veth..., virbr0, zt..., ppp0 and so on) are never trusted on their own. The owner can change that, deliberately, on the Pi itself
// (app/tools/networks.mjs writes data/app/network.json; it is read again every 30 seconds and survives restarts and updates):
//   interfaces: the exact connections to trust, instead of the automatic choice;
//   allow:      more networks that may open the page (a home VPN, a second home network the Pi is not on);
//   lights:     more networks the lights may be on (a separate IoT network the Pi reaches through the router).
// The lights: only addresses on a trusted home connection's network or on a "lights" network; never the Pi itself, never a network or
// broadcast address, never multicast. A light's name is checked on the address it really points to, and the app connects to that address.
import { isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";
import { readFileSync } from "node:fs";
import { lookup as dnsLookup } from "node:dns/promises";

const num = (ip) => ip.split(".").reduce((n, p) => n * 256 + +p, 0);
const dotted = (n) => [24, 16, 8, 0].map((s) => (n >>> s) & 255).join(".");
const plain = (ip) => String(ip ?? "").replace(/^::ffff:/i, "");
const maskOf = (bits) => (bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0);
/** "192.168.1.0/24" -> { base, mask, bits }. Throws on anything else. Host bits are dropped (an interface's own address/prefix is fine). */
export function parseNet(s) {
  const m = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(String(s).trim());
  if (!m || !isIPv4(m[1]) || +m[2] > 32) throw new Error(`"${s}" is not a network like 192.168.1.0/24.`);
  const bits = +m[2], mask = maskOf(bits);
  return { base: (num(m[1]) & mask) >>> 0, mask, bits };
}
export const inNet = (ip, n) => isIPv4(ip) && ((num(ip) & n.mask) >>> 0) === n.base;
const show = (n) => `${dotted(n.base)}/${n.bits}`;

const PRIVATE = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"].map(parseNet), LOOP = parseNet("127.0.0.0/8");
/** A private home address (10.x, 172.16-31.x, 192.168.x). */
export const isPrivate = (ip) => { const v = plain(ip); return PRIVATE.some((n) => inNet(v, n)); };
export const isLoopback = (ip) => { const v = plain(ip); return v === "::1" || inNet(v, LOOP); };

/** The narrowest network the owner may add: /16 (65,536 addresses). Wider ones (/8, /12) are almost always a typing mistake. */
export const WIDEST = 16;
/** A network the owner typed in (allow or lights): exactly a network address and prefix, private, and no wider than /16. Returns "a.b.c.d/n". */
export function checkNet(s) {
  const t = String(s ?? "").trim(), n = parseNet(t);
  const [addr] = t.split("/");
  if (num(addr) !== n.base) throw new Error(`"${t}" is an address, not a network. Did you mean ${show(n)}?`);
  if (!isPrivate(addr)) throw new Error(`"${t}" is not a private home network (10.x, 172.16-31.x or 192.168.x).`);
  if (n.bits < WIDEST) throw new Error(`"${t}" is too wide (${(2 ** (32 - n.bits)).toLocaleString("en-US")} addresses). Use your network's own range, like 10.8.0.0/24 (no wider than /${WIDEST}).`);
  return show(n);
}

/** Wired and Wi-Fi connections, by name. Linux: eth0, end0, enp1s0, enx..., wlan0, wlp2s0, wlx...; macOS: en0; Windows: Ethernet, Wi-Fi. */
const HOME_NAME = /^(?:eth\d+|end\d+|en[opsx][0-9a-z]*|en\d+|wlan\d+|wl[opsx][0-9a-z]*|ethernet(?: \d+)?|wi-?fi(?: \d+)?|wlan(?: \d+)?)$/i;
/** Is this connection, by its name, a wired or Wi-Fi one (trusted automatically)? VPNs, tunnels, bridges and virtual adapters are not. */
export const isHomeName = (name) => HOME_NAME.test(String(name ?? ""));
const IFACE_NAME = /^[A-Za-z0-9 ._@:()-]{1,40}$/;

/** The Pi's IPv4 connections: [{ name, address, net }] (net: { base, mask, bits }, or null for one with no prefix). Internal ones included. */
export function readInterfaces(list = networkInterfaces()) {
  const out = [];
  for (const [name, addrs] of Object.entries(list ?? {})) for (const a of addrs ?? []) {
    if ((a.family !== "IPv4" && a.family !== 4) || !isIPv4(a.address)) continue;
    let net = null; try { if (a.cidr) net = parseNet(a.cidr); } catch { /* skip a strange prefix */ }
    out.push({ name, address: a.address, internal: !!a.internal, net });
  }
  return out;
}

/** The owner's choices, from data/app/network.json: { interfaces: [names] or null (automatic), allow: [nets], lights: [nets] }.
 *  Every value is checked; anything wrong is reported in problems and left out (so a broken file only ever trusts less). */
export function cleanConfig(raw) {
  const problems = [], out = { interfaces: null, allow: [], lights: [] };
  if (raw == null) return { config: out, problems };
  if (typeof raw !== "object" || Array.isArray(raw)) return { config: out, problems: ["network.json must hold { \"interfaces\", \"allow\", \"lights\" }."] };
  if (raw.interfaces != null) {
    if (!Array.isArray(raw.interfaces)) { problems.push("interfaces must be a list of connection names, like [\"eth0\", \"wlan0\"]. No connection is trusted until it is fixed."); out.interfaces = []; }
    else out.interfaces = raw.interfaces.filter((x) => (typeof x === "string" && IFACE_NAME.test(x)) || (problems.push(`interfaces: "${x}" is not a connection name.`), false));
  }
  for (const k of ["allow", "lights"]) {
    if (raw[k] == null) continue;
    if (!Array.isArray(raw[k])) { problems.push(`${k} must be a list of networks, like ["10.8.0.0/24"].`); continue; }
    for (const s of raw[k]) { try { const n = checkNet(s); if (!out[k].includes(n)) out[k].push(n); } catch (e) { problems.push(`${k}: ${e.message}`); } }
  }
  return { config: out, problems };
}
/** network.json text to settings. Throws (message like "is not valid JSON") unless it is valid JSON holding one { ... } object:
 *  a list, a string, a number or null at the top is damaged too, and never read as the automatic choice (SEC-009). */
export function readConfig(text) {
  let raw; try { raw = JSON.parse(text); } catch { throw new Error("is not valid JSON"); }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error("must hold one { \"interfaces\", \"allow\", \"lights\" } object, not " + (Array.isArray(raw) ? "a list" : raw === null ? "null" : "a " + typeof raw));
  return raw;
}
/** Trusts no connection: only this Pi itself can open the page, and no light can be reached. Used when network.json is damaged. */
export const RESTRICTED = Object.freeze({ interfaces: Object.freeze([]), allow: Object.freeze([]), lights: Object.freeze([]) });
/** Reads network.json. Missing = all automatic. Damaged (cannot be read, not valid JSON, or not one { ... } object) never widens trust (SEC-009): the last
 *  good settings stay in use, or, if there were none since the app started, RESTRICTED. log(message) hears about problems, once per change. */
export function configFile(file, log = () => {}) {
  let said = null, good = null;
  const fix = " Fix it on the Pi with: node app/tools/networks.mjs (or delete the file for the automatic choice).";
  return () => {
    let text;
    try { text = readFileSync(file, "utf8"); }
    catch (e) {
      if (e?.code === "ENOENT") { said = null; return (good = cleanConfig(null).config); }
      const key = "read:" + (e?.code ?? "error");
      if (said !== key) log("Network settings: network.json could not be read (" + (e?.code ?? "error") + ")." + (good ? " The last good settings stay in use." : " No connection is trusted until it is fixed: only this Pi itself can open the page.") + fix);
      said = key; return good ?? RESTRICTED;
    }
    let raw; try { raw = readConfig(text); } catch (e) {
      if (said !== text) log("Network settings: network.json " + e.message + "." + (good ? " The last good settings stay in use." : " No connection is trusted until it is fixed: only this Pi itself can open the page.") + fix);
      said = text; return good ?? RESTRICTED;
    }
    const { config, problems } = cleanConfig(raw);
    if (problems.length && said !== text) log("Network settings: " + problems.join(" "));
    said = text;
    return (good = config);
  };
}

/** The home: who may open the page, and where the lights may be. Everything is read again at most every 30 seconds, so a new address
 *  from the router (DHCP), a new connection or a change to network.json is picked up without a restart.
 *  extra: --allow networks from the command line (checked like network.json's allow). interfaces(): the Pi's connections. config(): the owner's choices. */
export class Home {
  #extra; #interfaces; #config; #now; #at = -Infinity; #seen = null;
  constructor({ extra = [], interfaces = () => readInterfaces(), config = () => cleanConfig(null).config, now = () => Date.now() } = {}) {
    this.#extra = extra.map((s) => { try { return checkNet(s); } catch (e) { throw new Error(`--allow ${s}: ${e.message}`); } });
    this.#interfaces = interfaces; this.#config = config; this.#now = now;
  }
  /** { trusted: [{ name, address, net }], skipped: [{ name, address, why }], own: Set of the Pi's addresses, page: [nets], lights: [nets] } */
  get state() {
    if (this.#seen && this.#now() - this.#at <= 30000) return this.#seen;
    let list = [], cfg = cleanConfig(null).config;
    try { list = this.#interfaces(); } catch { /* no connections readable: only this Pi itself */ }
    try { cfg = this.#config() ?? cfg; } catch { cfg = RESTRICTED; /* SEC-009: settings that cannot be read never widen trust */ }
    const trusted = [], skipped = [];
    for (const i of list) {
      if (i.internal) continue;
      const chosen = cfg.interfaces ? cfg.interfaces.includes(i.name) : isHomeName(i.name);
      const why = !chosen ? (cfg.interfaces ? "not in network.json's interfaces" : "not a wired or Wi-Fi connection (VPN, tunnel or virtual)") : !i.net ? "no network prefix" : !isPrivate(i.address) ? "not a private address" : null;
      (why ? skipped : trusted).push(why ? { name: i.name, address: i.address, why } : i);
    }
    const extraAllow = [...this.#extra, ...cfg.allow].map(parseNet), extraLights = cfg.lights.map(parseNet);
    this.#seen = { trusted, skipped, own: new Set(list.map((i) => i.address)), page: [...trusted.map((i) => i.net), ...extraAllow], lights: [...trusted.map((i) => i.net), ...extraLights] };
    this.#at = this.#now();
    return this.#seen;
  }
  /** May this address open the page? */
  page(ip) {
    const v = plain(ip);
    if (isLoopback(v)) return true;
    if (!isPrivate(v)) return false;
    return this.state.page.some((n) => inNet(v, n));
  }
  /** Why a light must not be at this address, or null when it may be. */
  lightProblem(ip) {
    const v = plain(ip);
    if (!isIPv4(v)) return "is not an IPv4 address";
    if (v === "0.0.0.0" || v === "255.255.255.255" || inNet(v, parseNet("224.0.0.0/4"))) return `(${v}) is a broadcast or group address, not one light`;
    if (isLoopback(v)) return `(${v}) is this Pi itself`;
    const s = this.state;
    if (s.own.has(v)) return `(${v}) is this Pi itself`;
    if (!isPrivate(v)) return `is not an address on your home network (${v}). The app only talks to lights at home`;
    const nets = s.lights.filter((n) => inNet(v, n));
    if (!nets.length) return `is not an address on your home network (${v}). The app only talks to lights on the Pi's own networks; for a separate network for your lights, see app/tools/networks.mjs`;
    for (const n of nets) if (n.bits <= 30 && (num(v) === n.base || num(v) === ((n.base | ~n.mask) >>> 0))) return `(${v}) is the network's own or broadcast address, not one light`;
    return null;
  }
  /** Throws a plain message when a light must not be at this address. */
  checkLight(ip, host = ip) { const why = this.lightProblem(ip); if (why) throw new Error(`${host} ${why}.`); return plain(ip); }
  /** For the log at startup and for app/tools/networks.mjs. */
  describe() {
    const s = this.state, list = (a) => a.map((i) => `${i.name} ${i.address}${i.net ? "/" + i.net.bits : ""}`).join(", ") || "none";
    const cfg = (() => { try { return this.#config() ?? {}; } catch { return {}; } })();
    return [`Home connections: ${list(s.trusted)}.`, s.skipped.length ? `Not trusted: ${s.skipped.map((i) => `${i.name} ${i.address} (${i.why})`).join(", ")}.` : "",
      [...this.#extra, ...(cfg.allow ?? [])].length ? `Also allowed to open the page: ${[...this.#extra, ...(cfg.allow ?? [])].join(", ")}.` : "",
      (cfg.lights ?? []).length ? `Also allowed for lights: ${cfg.lights.join(", ")}.` : ""].filter(Boolean).join(" ");
  }
}

/** The home of the computer this runs on, with the default choices (used when a driver is made without one). */
let systemHome = null;
export const defaultHome = () => (systemHome ??= new Home());

/** The address a light's name points to, checked against the home. Returns the IPv4 address to use.
 *  Connect to the returned address (not the name), so the name cannot point somewhere else between the check and the connection. */
export async function lightAddress(host, { lookup = dnsLookup, home = defaultHome() } = {}) {
  let ip = String(host ?? "");
  if (!isIPv4(ip)) {
    try { ({ address: ip } = await lookup(ip, { family: 4 })); }
    catch { throw new Error("not responding (the name " + host + " was not found)"); }
  }
  return home.checkLight(ip, host);
}
