// Who counts as home: the page (Home.page) and the lights (Home.checkLight, lightAddress). Audit 001: SEC-001, SEC-005. Audit 002: SEC-007, SEC-008.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseNet, inNet, readInterfaces, Home, checkNet, cleanConfig, configFile, isHomeName, lightAddress, isPrivate } from "../server/network.mjs";

// A Pi with everything at once: wired, Wi-Fi, a WireGuard VPN, Tailscale, OpenVPN, Docker, a bridge, a container link, a libvirt network.
const IFACES = {
  lo: [{ address: "127.0.0.1", family: "IPv4", internal: true, cidr: "127.0.0.1/8" }],
  eth0: [{ address: "192.168.50.20", family: "IPv4", internal: false, cidr: "192.168.50.20/24" }, { address: "fe80::1", family: "IPv6", internal: false, cidr: "fe80::1/64" }],
  wlan0: [{ address: "10.0.7.24", family: "IPv4", internal: false, cidr: "10.0.7.24/24" }],
  wg0: [{ address: "10.66.0.2", family: "IPv4", internal: false, cidr: "10.66.0.2/24" }],
  tailscale0: [{ address: "100.101.102.103", family: "IPv4", internal: false, cidr: "100.101.102.103/32" }],
  tun0: [{ address: "10.8.0.6", family: "IPv4", internal: false, cidr: "10.8.0.6/24" }],
  docker0: [{ address: "172.17.0.1", family: "IPv4", internal: false, cidr: "172.17.0.1/16" }],
  "br-3f2a": [{ address: "172.18.0.1", family: "IPv4", internal: false, cidr: "172.18.0.1/16" }],
  veth12ab: [{ address: "169.254.3.3", family: "IPv4", internal: false, cidr: "169.254.3.3/16" }],
  virbr0: [{ address: "192.168.122.1", family: "IPv4", internal: false, cidr: "192.168.122.1/24" }],
};
const home = (cfg = {}, more = {}) => new Home({ interfaces: () => readInterfaces(IFACES), config: () => ({ interfaces: null, allow: [], lights: [], ...cfg }), ...more });

test("network: networks parse and match", () => {
  const n = parseNet("192.168.50.0/24");
  assert.ok(inNet("192.168.50.1", n) && inNet("192.168.50.255", n) && !inNet("192.168.51.1", n) && !inNet("fe80::1", n));
  assert.ok(inNet("8.8.8.8", parseNet("0.0.0.0/0")));
  for (const bad of ["192.168.50.0", "192.168.50.0/33", "300.1.1.1/24", "x/8", "", "fe80::/64"]) assert.throws(() => parseNet(bad), String(bad));
  assert.equal(readInterfaces(IFACES).length, 10); // IPv4 only
});

test("SEC-007: only wired and Wi-Fi connections are trusted automatically; VPNs, tunnels and virtual adapters never are", () => {
  for (const n of ["eth0", "eth1", "end0", "enp1s0", "eno1", "ens33", "enx00e04c680001", "en0", "wlan0", "wlp2s0", "wlx7cdd90123456", "Ethernet", "Ethernet 2", "Wi-Fi", "WiFi 2"]) assert.ok(isHomeName(n), n);
  for (const n of ["wg0", "tun0", "tap0", "tailscale0", "zt5u4y6bx", "docker0", "br-3f2a", "br0", "veth12ab", "virbr0", "lxcbr0", "lxdbr0", "ppp0", "ipsec0", "vmnet8", "utun3", "vEthernet (WSL)", "usb0", "lo", ""]) assert.ok(!isHomeName(n), n);
  const h = home(), s = h.state;
  assert.deepEqual(s.trusted.map((i) => i.name), ["eth0", "wlan0"]);
  assert.deepEqual(s.skipped.map((i) => i.name).sort(), ["br-3f2a", "docker0", "tailscale0", "tun0", "veth12ab", "virbr0", "wg0"]);
  for (const ip of ["127.0.0.1", "::1", "::ffff:127.0.0.1", "192.168.50.7", "::ffff:192.168.50.7", "10.0.7.200"]) assert.ok(h.page(ip), ip);
  // On the VPN, a container network, a VM network, a routed private network, public, carrier-grade NAT, IPv6 and junk: all refused.
  for (const ip of ["10.66.0.9", "10.8.0.2", "172.17.0.5", "172.18.0.5", "192.168.122.50", "192.168.1.9", "8.8.8.8", "100.101.102.200", "2600::1", "fe80::2", "", undefined, "10.evil"]) assert.ok(!h.page(ip), String(ip));
  assert.match(h.describe(), /Home connections: eth0 192\.168\.50\.20\/24, wlan0 10\.0\.7\.24\/24\. Not trusted: .*wg0/);
});

test("SEC-007: the owner can choose exactly which connections to trust, and allow more networks deliberately", () => {
  const vpn = home({ interfaces: ["eth0", "wg0"] });
  assert.ok(vpn.page("10.66.0.9")); assert.ok(vpn.page("192.168.50.7")); assert.ok(!vpn.page("10.0.7.200"), "wlan0 no longer chosen");
  const allow = home({ allow: ["10.8.0.0/24"] });
  assert.ok(allow.page("10.8.0.5")); assert.ok(!allow.page("10.8.1.5"));
  assert.ok(new Home({ interfaces: () => [], extra: ["10.9.0.0/24"] }).page("10.9.0.1"), "--allow still works");
});

test("SEC-007: networks typed by the owner are checked: private, a real network address, no wider than /16", () => {
  assert.equal(checkNet("10.8.0.0/24"), "10.8.0.0/24"); assert.equal(checkNet(" 192.168.0.0/16 "), "192.168.0.0/16"); assert.equal(checkNet("10.8.0.9/32"), "10.8.0.9/32");
  for (const [s, why] of [["0.0.0.0/0", /not a private|too wide/], ["10.0.0.0/8", /too wide/], ["172.16.0.0/12", /too wide/], ["192.168.0.0/15", /too wide/], ["8.8.8.0/24", /not a private/],
    ["100.64.0.0/16", /not a private/], ["127.0.0.0/16", /not a private/], ["192.168.1.5/24", /Did you mean 192\.168\.1\.0\/24/], ["nonsense", /not a network/], ["10.8.0.0", /not a network/]]) assert.throws(() => checkNet(s), why, s);
  assert.throws(() => new Home({ extra: ["10.0.0.0/8"] }), /--allow 10\.0\.0\.0\/8: .*too wide/);
  const { config, problems } = cleanConfig({ interfaces: ["eth0", "bad\nname"], allow: ["10.8.0.0/24", "0.0.0.0/0"], lights: "10.20.0.0/24" });
  assert.deepEqual(config, { interfaces: ["eth0"], allow: ["10.8.0.0/24"], lights: [] }); assert.equal(problems.length, 3);
});

test("SEC-007: the owner's choices are kept in network.json; a broken file only ever trusts less", () => {
  const dir = mkdtempSync(join(tmpdir(), "net-")), f = join(dir, "network.json"), said = [];
  try {
    const cfg = configFile(f, (m) => said.push(m));
    assert.deepEqual(cfg(), { interfaces: null, allow: [], lights: [] }, "no file: automatic");
    writeFileSync(f, JSON.stringify({ allow: ["10.66.0.0/24"] }));
    let t = 0; const h = new Home({ interfaces: () => readInterfaces(IFACES), config: cfg, now: () => t });
    assert.ok(h.page("10.66.0.9"));
    writeFileSync(f, "{ not json"); t = 31000;
    assert.ok(h.page("10.66.0.9"), "SEC-009: a damaged file keeps the last good settings"); assert.ok(h.page("192.168.50.7")); assert.match(said.join(), /not valid JSON.*last good settings/);
    writeFileSync(f, JSON.stringify({ allow: ["0.0.0.0/0"] })); t = 62000;
    assert.ok(!h.page("8.8.8.8")); assert.ok(!h.page("10.66.0.9")); assert.match(said.join(), /allow:/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("SEC-009: a network.json that is damaged when the app starts trusts no connection, never the automatic choice", () => {
  const dir = mkdtempSync(join(tmpdir(), "net-")), f = join(dir, "network.json"), said = [];
  try {
    writeFileSync(f, JSON.stringify({ interfaces: ["eth0"] }).slice(0, 12)); // cut short, as a full SD card or a power cut would leave it
    const h = new Home({ interfaces: () => readInterfaces(IFACES), config: configFile(f, (m) => said.push(m)) });
    assert.ok(!h.page("192.168.50.7"), "the home network is not trusted"); assert.ok(h.page("127.0.0.1"), "this Pi itself still is");
    assert.deepEqual(h.state.trusted, []); assert.match(h.lightProblem("192.168.50.30"), /home network/);
    assert.match(said.join(), /not valid JSON.*No connection is trusted.*networks\.mjs/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("SEC-009: a network.json that cannot be read (not missing) trusts no connection; a missing one is automatic", () => {
  const dir = mkdtempSync(join(tmpdir(), "net-")), f = join(dir, "network.json"), said = [];
  try {
    mkdirSync(f); // reading it fails with EISDIR, like a permission or disk error would
    let t = 0; const h = new Home({ interfaces: () => readInterfaces(IFACES), config: configFile(f, (m) => said.push(m)), now: () => t });
    assert.ok(!h.page("192.168.50.7")); assert.match(said.join(), /could not be read \(EISDIR\)/);
    rmSync(f, { recursive: true }); t = 31000;
    assert.ok(h.page("192.168.50.7"), "deleting the file is the owner's way back to automatic");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("SEC-009: valid JSON that is not one { ... } object (null, a list, a string, a number) is damaged: at startup it trusts nothing, later it keeps the last good settings", () => {
  for (const bad of ["null", "[]", '["eth0"]', '"eth0"', "5", "true"]) {
    const dir = mkdtempSync(join(tmpdir(), "net-")), f = join(dir, "network.json"), said = [];
    try {
      writeFileSync(f, bad);
      let t = 0; const cfg = configFile(f, (m) => said.push(m)), h = new Home({ interfaces: () => readInterfaces(IFACES), config: cfg, now: () => t });
      assert.ok(!h.page("192.168.50.7"), bad + " at startup: the home network is not trusted"); assert.ok(h.page("127.0.0.1"), bad);
      assert.deepEqual(h.state.trusted, [], bad); assert.match(said.join(), /must hold one .* object.*No connection is trusted/, bad);
      writeFileSync(f, JSON.stringify({ allow: ["10.66.0.0/24"] })); t = 31000;
      assert.ok(h.page("10.66.0.9"), bad + ": fixed file is used"); assert.ok(h.page("192.168.50.7"));
      writeFileSync(f, bad); t = 62000; said.length = 0;
      assert.ok(h.page("10.66.0.9"), bad + " on reload: the last good settings stay"); assert.match(said.join(), /must hold one .* object.*last good settings/, bad);
      assert.deepEqual(cfg(), { interfaces: null, allow: ["10.66.0.0/24"], lights: [] }, bad + " is never cached as good");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test("SEC-009: settings that throw, or interfaces that are not a list, trust no connection", () => {
  const h = new Home({ interfaces: () => readInterfaces(IFACES), config: () => { throw new Error("disk"); } });
  assert.ok(!h.page("192.168.50.7"));
  const { config, problems } = cleanConfig({ interfaces: "eth0" });
  assert.deepEqual(config.interfaces, []); assert.match(problems.join(), /No connection is trusted/);
});

test("SEC-007: a new address from the router (DHCP) is picked up within 30 seconds, without a restart", () => {
  let t = 0, addr = "192.168.50.20";
  const h = new Home({ interfaces: () => readInterfaces({ eth0: [{ address: addr, family: "IPv4", internal: false, cidr: addr + "/24" }] }), now: () => t });
  assert.ok(h.page("192.168.50.7"));
  addr = "192.168.60.20"; // DHCP moved the Pi
  t = 10000; assert.ok(h.page("192.168.50.7")); // still the saved list
  t = 31000; assert.ok(!h.page("192.168.50.7")); assert.ok(h.page("192.168.60.7"));
  const broken = new Home({ interfaces: () => { throw new Error("no network"); } });
  assert.ok(broken.page("127.0.0.1")); assert.ok(!broken.page("192.168.50.7"));
});

test("SEC-008: a light must be on a trusted home network or an allowed lights network, never the Pi itself, a broadcast or a group address", () => {
  const h = home({ lights: ["10.20.0.0/24"] });
  for (const ip of ["192.168.50.31", "10.0.7.60", "10.20.0.9", "::ffff:192.168.50.31"]) assert.equal(h.lightProblem(ip), null, ip);
  for (const [ip, why] of [["192.168.50.20", /this Pi itself/], ["10.0.7.24", /this Pi itself/], ["10.66.0.2", /this Pi itself/], ["172.17.0.1", /this Pi itself/], ["127.0.0.1", /this Pi itself/],
    ["192.168.50.0", /network's own or broadcast/], ["192.168.50.255", /network's own or broadcast/], ["10.20.0.255", /network's own or broadcast/],
    ["255.255.255.255", /broadcast or group/], ["0.0.0.0", /broadcast or group/], ["239.255.255.250", /broadcast or group/], ["224.0.0.251", /broadcast or group/],
    ["10.66.0.9", /not an address on your home network/], ["172.17.0.5", /not an address on your home network/], ["192.168.122.50", /not an address on your home network/],
    ["192.168.1.9", /not an address on your home network/], ["8.8.8.8", /not an address on your home network/], ["100.64.0.1", /not an address/], ["169.254.1.1", /not an address/], ["fe80::1", /not an IPv4/]]) assert.match(h.lightProblem(ip) ?? "", why, ip);
  assert.throws(() => h.checkLight("192.168.50.20", "pi.local"), /^Error: pi\.local \(192\.168\.50\.20\) is this Pi itself\.$/);
});

test("SEC-008: a light's name is checked on the address it points to, again on every lookup, and against the current networks", async () => {
  let t = 0, cfg = { interfaces: null, allow: [], lights: [] };
  const h = new Home({ interfaces: () => readInterfaces(IFACES), config: () => cfg, now: () => t });
  const names = { "wled-roof.local": "192.168.50.31", "evil.example": "93.184.216.34", "me.local": "127.0.0.1", "pi.local": "192.168.50.20", "iot.local": "10.20.0.9" };
  const lookup = async (n) => { if (!(n in names)) throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" }); return { address: names[n], family: 4 }; };
  assert.equal(await lightAddress("192.168.50.31", { lookup, home: h }), "192.168.50.31");
  assert.equal(await lightAddress("wled-roof.local", { lookup, home: h }), "192.168.50.31");
  for (const n of ["evil.example", "me.local", "pi.local", "iot.local"]) await assert.rejects(lightAddress(n, { lookup, home: h }), /not an address|this Pi itself/, n);
  await assert.rejects(lightAddress("missing.local", { lookup, home: h }), /not found/);
  cfg = { ...cfg, lights: ["10.20.0.0/24"] }; t = 31000; // the owner adds the IoT network
  assert.equal(await lightAddress("iot.local", { lookup, home: h }), "10.20.0.9");
  names["wled-roof.local"] = "93.184.216.34"; // the name now points outside
  await assert.rejects(lightAddress("wled-roof.local", { lookup, home: h }), /not an address on your home network/);
  assert.ok(isPrivate("172.31.0.1") && !isPrivate("172.32.0.1"));
});

test("SEC-009: the networks tool will not edit a damaged network.json (an edit would start from the automatic choice)", async () => {
  const { spawnSync } = await import("node:child_process"), { readFileSync } = await import("node:fs");
  const dir = mkdtempSync(join(tmpdir(), "net-")), f = join(dir, "network.json"), tool = new URL("../tools/networks.mjs", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
  try {
    for (const bad of ["null", '["10.0.0.0/8"]', '"x"']) {
      writeFileSync(f, bad); const r = spawnSync(process.execPath, [tool, "--data", dir, "allow", "10.8.0.0/24"], { encoding: "utf8" });
      assert.equal(r.status, 1, bad); assert.match(r.stderr, /damaged/, bad); assert.equal(readFileSync(f, "utf8"), bad, bad + " left as it was");
    }
    writeFileSync(f, '{ "interfaces": ["eth0"], "allow": [');
    const r = spawnSync(process.execPath, [tool, "--data", dir, "allow", "10.8.0.0/24"], { encoding: "utf8" });
    assert.equal(r.status, 1); assert.match(r.stderr, /damaged/); assert.equal(readFileSync(f, "utf8"), '{ "interfaces": ["eth0"], "allow": [', "file left as it was");
    rmSync(f); const ok = spawnSync(process.execPath, [tool, "--data", dir, "allow", "10.8.0.0/24"], { encoding: "utf8" });
    assert.equal(ok.status, 0, ok.stderr); assert.deepEqual(JSON.parse(readFileSync(f, "utf8")).allow, ["10.8.0.0/24"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
