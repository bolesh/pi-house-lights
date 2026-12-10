// Who counts as home: the page (homeCheck) and the lights (lightAddress). Audit 001: SEC-001, SEC-005.
import test from "node:test";
import assert from "node:assert/strict";
import { parseNet, inNet, ownNets, homeCheck, lightAddress, isPrivate } from "../server/network.mjs";

const IFACES = {
  lo: [{ address: "127.0.0.1", family: "IPv4", internal: true, cidr: "127.0.0.1/8" }],
  eth0: [{ address: "192.168.50.20", family: "IPv4", internal: false, cidr: "192.168.50.20/24" }, { address: "fe80::1", family: "IPv6", internal: false, cidr: "fe80::1/64" }],
  wlan0: [{ address: "10.0.7.24", family: "IPv4", internal: false, cidr: "10.0.7.24/24" }],
  tailscale0: [{ address: "100.101.102.103", family: "IPv4", internal: false, cidr: "100.101.102.103/32" }], // not private: never trusted as home
};

test("network: networks parse and match", () => {
  const n = parseNet("192.168.50.0/24");
  assert.ok(inNet("192.168.50.1", n) && inNet("192.168.50.255", n) && !inNet("192.168.51.1", n) && !inNet("fe80::1", n));
  assert.ok(inNet("8.8.8.8", parseNet("0.0.0.0/0")));
  for (const bad of ["192.168.50.0", "192.168.50.0/33", "300.1.1.1/24", "x/8", "", "fe80::/64"]) assert.throws(() => parseNet(bad), String(bad));
  assert.deepEqual(ownNets(IFACES).length, 2); // eth0 and wlan0 only: loopback, IPv6 and non-private ones are left out
});

test("network: the page answers only this computer and the Pi's own networks", () => {
  const ok = homeCheck({ nets: () => ownNets(IFACES) });
  for (const ip of ["127.0.0.1", "::1", "::ffff:127.0.0.1", "192.168.50.7", "::ffff:192.168.50.7", "10.0.7.200"]) assert.ok(ok(ip), ip);
  // Private but not a network the Pi is on (a routed network, a VPN), public, carrier-grade NAT, IPv6 and junk: all refused.
  for (const ip of ["192.168.1.9", "10.8.0.2", "172.16.0.5", "8.8.8.8", "100.101.102.200", "2600::1", "fe80::2", "", undefined, "10.evil"]) assert.ok(!ok(ip), String(ip));
});

test("network: --allow adds private networks only", () => {
  const ok = homeCheck({ nets: () => [], extra: ["10.8.0.0/24"] });
  assert.ok(ok("10.8.0.5")); assert.ok(!ok("10.8.1.5")); assert.ok(!ok("192.168.50.7"));
  assert.throws(() => homeCheck({ extra: ["0.0.0.0/0"] }), /only private/);
  assert.throws(() => homeCheck({ extra: ["8.8.8.0/24"] }), /only private/);
  assert.throws(() => homeCheck({ extra: ["nonsense"] }), /not a network/);
});

test("network: a new address from the router is picked up within 30 seconds, without a restart", () => {
  let t = 0, nets = [parseNet("192.168.50.0/24")];
  const ok = homeCheck({ nets: () => nets, now: () => t });
  assert.ok(ok("192.168.50.7"));
  nets = [parseNet("192.168.60.0/24")]; // DHCP moved the Pi
  t = 10000; assert.ok(ok("192.168.50.7")); // still the saved list
  t = 31000; assert.ok(!ok("192.168.50.7")); assert.ok(ok("192.168.60.7"));
  const broken = homeCheck({ nets: () => { throw new Error("no network"); } });
  assert.ok(broken("127.0.0.1")); assert.ok(!broken("192.168.50.7"));
});

test("network: a light must be at a private home address, checked on the address its name points to", async () => {
  const names = { "wled-roof.local": "192.168.50.31", "evil.example": "93.184.216.34", "me.local": "127.0.0.1" };
  const lookup = async (h) => { if (!(h in names)) throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" }); return { address: names[h], family: 4 }; };
  assert.equal(await lightAddress("192.168.50.31", { lookup }), "192.168.50.31");
  assert.equal(await lightAddress("wled-roof.local", { lookup }), "192.168.50.31");
  for (const h of ["8.8.8.8", "93.184.216.34", "127.0.0.1", "169.254.1.1", "100.64.0.1", "evil.example", "me.local"]) await assert.rejects(lightAddress(h, { lookup }), /not an address on your home network/, h);
  await assert.rejects(lightAddress("missing.local", { lookup }), /not found/);
  // A name that changes to an outside address later is refused when it is looked up again.
  names["wled-roof.local"] = "93.184.216.34";
  await assert.rejects(lightAddress("wled-roof.local", { lookup }), /not an address on your home network/);
  assert.ok(isPrivate("172.31.0.1") && !isPrivate("172.32.0.1"));
});
