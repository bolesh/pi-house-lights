import test, { after } from "node:test";
import assert from "node:assert/strict";
import { Finder } from "../server/drivers/govee-finder.mjs";

// The finder's waits use timers that do not keep the app running (unref), on purpose. Here nothing else would, so hold the process open
// until these tests end (without this, Node on Linux ends a test while its command is still waiting).
const keepAlive = setInterval(() => {}, 1000);
after(() => clearInterval(keepAlive));

const IDS = { l1: "AA:BB:CC:00:00:00:00:01", l2: "AA:BB:CC:00:00:00:00:02" };
const BOTH = { "192.168.50.17": IDS.l1, "192.168.50.19": IDS.l2 };
/** A pretend home network: where[ip] = the device ID answering there. */
function rig(where, use = ["l1", "l2"]) {
  const x = { now: 1e6, where: { ...where }, here: "192.168.50.24", asked: [], commands: [] };
  x.f = new Finder(IDS, { send: async (m, port, ip) => {
    if (port === 4003) return void x.commands.push([ip, m.cmd]);
    x.asked.push(ip);
    if (x.where[ip]) x.f.receive(JSON.stringify({ msg: { cmd: "scan", data: { ip, device: x.where[ip] } } }), ip);
  } }, { now: () => x.now, home: () => x.here });
  x.f.use(use);
  x.pass = async (sec) => { for (let i = 0; i < sec; i++) { x.now += 1000; await x.f.tick(); } };
  return x;
}
test("finder: finds both strands, then asks only them, every 15 minutes", async () => {
  const x = rig(BOTH); assert.equal(x.f.address("l1"), null);
  await x.f.tick(); assert.equal(x.f.address("l1"), "192.168.50.17"); assert.equal(x.f.address("l2"), "192.168.50.19"); assert.equal(x.asked.length, 253);
  x.asked.length = 0; await x.pass(890); assert.equal(x.asked.length, 0); await x.pass(3600); assert.ok(x.asked.length >= 8 && x.asked.length <= 10, String(x.asked.length)); assert.deepEqual([...new Set(x.asked)].sort(), ["192.168.50.17", "192.168.50.19"]);
});
test("finder: nothing at all is asked while nothing is playing", async () => {
  const x = rig(BOTH, []); await x.pass(3600); assert.equal(x.asked.length, 0);
  x.f.use(["l1"]); await x.pass(1); assert.equal(x.f.address("l1"), "192.168.50.17");
  x.f.use([]); x.asked.length = 0; await x.pass(36000); assert.equal(x.asked.length, 0);
  await x.pass(1); x.f.use(["l1"]); await x.f.command("l1", "turn", {}); assert.deepEqual(x.asked, ["192.168.50.17"]); assert.deepEqual(x.commands, [["192.168.50.17", "turn"]]); // confirmed first
});
test("finder: after an idle day with a router restart, the old address gets no command", async () => {
  const x = rig(BOTH); await x.f.tick(); x.f.use([]); await x.pass(36000); x.where = { "192.168.50.14": IDS.l1, "192.168.50.13": IDS.l2 };
  x.f.use(["l1", "l2"]); await assert.rejects(x.f.command("l1", "turn", {}), /not responding/); assert.equal(x.commands.length, 0);
  await x.pass(10); await x.f.command("l1", "turn", {}); assert.deepEqual(x.commands, [["192.168.50.14", "turn"]]);
});
test("finder: follows a strand that moves while playing", async () => {
  const x = rig(BOTH); await x.f.tick(); x.where = { "192.168.50.14": IDS.l1, "192.168.50.13": IDS.l2 };
  await x.pass(1000); assert.equal(x.f.address("l1"), "192.168.50.14"); assert.equal(x.f.address("l2"), "192.168.50.13");
});
test("finder: the two strands swap addresses", async () => {
  const x = rig(BOTH); await x.f.tick(); x.where = { "192.168.50.17": IDS.l2, "192.168.50.19": IDS.l1 };
  await x.pass(1000); assert.equal(x.f.address("l1"), "192.168.50.19"); assert.equal(x.f.address("l2"), "192.168.50.17");
});
test("finder: another Govee device at the old address is dropped at once", async () => {
  const x = rig(BOTH); await x.f.tick(); x.where["192.168.50.17"] = "AA:AA:AA:AA:AA:AA:AA:AA";
  await x.pass(901); assert.equal(x.f.address("l1"), null); await assert.rejects(x.f.command("l1", "turn", {}), /not responding/); assert.equal(x.commands.length, 0); assert.equal(x.f.address("l2"), "192.168.50.19");
});
test("finder: a silent strand is not commanded, searching slows down, and it comes back", async () => {
  const x = rig(BOTH, ["l1"]); await x.f.tick(); const at = x.now; delete x.where["192.168.50.17"];
  await x.pass(929); assert.ok(x.f.address("l1")); await x.pass(2); assert.equal(x.f.address("l1"), null); assert.ok(x.f.seen("l1") <= at + 1000); await assert.rejects(x.f.command("l1", "turn", {}));
  const sweeps = () => x.asked.filter((ip) => ip === "192.168.50.200").length, n = sweeps(); await x.pass(600); const fast = sweeps() - n; assert.ok(fast >= 9 && fast <= 11, String(fast)); const m = sweeps(); await x.pass(3600); assert.ok(sweeps() - m <= 7, String(sweeps() - m));
  x.where["192.168.50.50"] = IDS.l1; await x.pass(601); assert.equal(x.f.address("l1"), "192.168.50.50");
});
test("finder: the whole home network can change, and junk is ignored", async () => {
  const x = rig(BOTH); await x.f.tick();
  for (const t of ["", "null", "{}", "[]", '{"msg":1}', '{"msg":{"cmd":"scan","data":{"device":5}}}']) x.f.receive(t, "192.168.50.17");
  x.f.receive(JSON.stringify({ msg: { cmd: "scan", data: { device: IDS.l1 } } }), "8.8.8.8"); assert.equal(x.f.address("l1"), "192.168.50.17");
  x.here = null; x.where = {}; await x.pass(960); assert.equal(x.f.address("l1"), null);
  x.here = "192.168.5.9"; x.where = { "192.168.5.3": IDS.l1, "192.168.5.4": IDS.l2 }; await x.pass(61); assert.equal(x.f.address("l2"), "192.168.5.4");
});
test("finder: a strand's report is only taken from its confirmed address", async () => {
  const x = rig(BOTH), say = (on, ip) => x.f.receive(JSON.stringify({ msg: { cmd: "devStatus", data: { onOff: on } } }), ip); await x.f.tick();
  let p = x.f.status("l1"); await Promise.resolve(); say(0, "192.168.50.99"); say(0, "192.168.50.19"); say("x", "192.168.50.17"); say(1, "192.168.50.17"); assert.deepEqual(await p, { on: true });
  p = x.f.status("l1"); say(0, "192.168.50.17"); assert.deepEqual(await p, { on: false }); assert.deepEqual(x.commands.at(-1), ["192.168.50.17", "devStatus"]);
  assert.equal(await Promise.race([x.f.status("l2"), new Promise((r) => setTimeout(() => r("late"), 3000))]), null);
});
test("finder: Add A Light looks through the network and lists every Govee light that answers, even ones not added yet", async () => {
  const NEW = "AA:BB:CC:00:00:00:00:09", x = rig({ ...BOTH, "192.168.50.40": NEW }, []);
  const list = await x.f.discover(20);
  assert.deepEqual(list.map((l) => [l.ip, l.device]), [["192.168.50.17", IDS.l1], ["192.168.50.19", IDS.l2], ["192.168.50.40", NEW]]);
  assert.equal(x.commands.length, 0, "only scans, never a command");
});
