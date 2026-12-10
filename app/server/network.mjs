// Who counts as "home", for the web page and for the lights.
// The page: only this Pi itself, devices on the same networks as the Pi (its own network connections), and any extra networks the owner lists with --allow.
// The lights: only private home addresses (never the internet, never the Pi itself), checked on the address a name really points to.
import { isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";
import { lookup as dnsLookup } from "node:dns/promises";

const num = (ip) => ip.split(".").reduce((n, p) => n * 256 + +p, 0);
const plain = (ip) => String(ip ?? "").replace(/^::ffff:/i, "");
/** "192.168.1.0/24" -> { base, mask }. Throws on anything else. */
export function parseNet(s) {
  const m = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(String(s).trim());
  if (!m || !isIPv4(m[1]) || +m[2] > 32) throw new Error(`"${s}" is not a network like 192.168.1.0/24.`);
  const bits = +m[2], mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return { base: (num(m[1]) & mask) >>> 0, mask };
}
export const inNet = (ip, n) => isIPv4(ip) && ((num(ip) & n.mask) >>> 0) === n.base;

const PRIVATE = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"].map(parseNet), LOOP = parseNet("127.0.0.0/8");
/** A private home address (10.x, 172.16-31.x, 192.168.x). */
export const isPrivate = (ip) => { const v = plain(ip); return PRIVATE.some((n) => inNet(v, n)); };
export const isLoopback = (ip) => { const v = plain(ip); return v === "::1" || inNet(v, LOOP); };

/** The networks the Pi itself is on, from its network connections (IPv4, private only). */
export function ownNets(list = networkInterfaces()) {
  const out = [];
  for (const addrs of Object.values(list)) for (const a of addrs ?? []) {
    if (a.family !== "IPv4" && a.family !== 4) continue;
    if (a.internal || !isPrivate(a.address) || !a.cidr) continue;
    out.push(parseNet(a.cidr));
  }
  return out;
}

/** Who may open the page: (ip) => true / false.
 *  extra: networks to allow as well (a second home network the Pi is not on, a home VPN), like ["10.8.0.0/24"]. They must be private.
 *  nets(): the Pi's own networks; read again at most every 30 seconds, so a new address from the router is picked up without a restart. */
export function homeCheck({ extra = [], nets = ownNets, now = () => Date.now() } = {}) {
  const more = extra.map(parseNet);
  for (const s of extra) if (!isPrivate(s.split("/")[0])) throw new Error(`--allow ${s}: only private home networks (10.x, 172.16-31.x, 192.168.x).`);
  let seen = [], at = -Infinity;
  const mine = () => { if (now() - at > 30000) { try { seen = nets(); } catch { seen = []; } at = now(); } return seen; };
  return (ip) => {
    const v = plain(ip);
    if (isLoopback(v)) return true;
    if (!isPrivate(v)) return false;
    return more.some((n) => inNet(v, n)) || mine().some((n) => inNet(v, n));
  };
}

/** The address a light's name points to, checked: it must be a private home address. Returns the IPv4 address to use.
 *  Connect to the returned address (not the name), so the name cannot point somewhere else between the check and the connection. */
export async function lightAddress(host, { lookup = dnsLookup } = {}) {
  let ip = String(host ?? "");
  if (!isIPv4(ip)) {
    try { ({ address: ip } = await lookup(ip, { family: 4 })); }
    catch { throw new Error("not responding (the name " + host + " was not found)"); }
  }
  if (!isPrivate(ip)) throw new Error(`${host} is not an address on your home network (${ip}). The app only talks to lights at home.`);
  return ip;
}
