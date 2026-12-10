// Starts the app. The lights come from Settings > Devices; a fresh copy has none.
// node app/server/main.mjs [--data <folder>] [--host 127.0.0.1] [--port 8090[,80]] [--allow 10.8.0.0/24[,...]] [--pretend] [--no-holidays]
// --allow: extra home networks that may open the page (a second network the Pi is not on, a home VPN). By default only this computer and
//   devices on its wired and Wi-Fi networks can (see network.mjs). Lasting choices go in <data>/network.json (app/tools/networks.mjs).
// --pretend: every light is a pretend one, even a Govee light (for trying the app on a computer, away from the real lights).
// --no-holidays: a fresh copy starts with every holiday off.
// The house drawing: house.json in the data folder if there is one, else the example house that comes with the app.
import { existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Store } from "./store.mjs";
import { Auth } from "./auth.mjs";
import { Player } from "./player.mjs";
import { Director } from "./director.mjs";
import { Outages } from "./outages.mjs";
import { Lights } from "./lights.mjs";
import { openNetwork } from "./drivers/govee-finder.mjs";
import { makeServer } from "./web.mjs";
import { History } from "./history.mjs";
import { TestKit } from "./testkit.mjs";
import { findPlace } from "./places.mjs";
import { Home, configFile } from "./network.mjs";
import { checkHouse } from "../tools/check-house.mjs";

const log = (m) => console.log(new Date().toLocaleString(), m);
// A broken promise somewhere must not stop the lights. Anything worse restarts the app in a known state.
process.on("unhandledRejection", (e) => log("Problem: " + (e?.stack ?? e)));
process.on("uncaughtException", (e) => { log("Stopped: " + (e?.stack ?? e)); process.exit(1); });

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const { values: o } = parseArgs({ options: { data: { type: "string", default: here("../../data/app") }, host: { type: "string", default: "127.0.0.1" }, port: { type: "string", default: "8090" }, allow: { type: "string", default: "" }, pretend: { type: "boolean" }, "no-holidays": { type: "boolean" } } });
const read = (f) => JSON.parse(readFileSync(here(f), "utf8")), dir = resolve(o.data);
let home;
try { home = new Home({ extra: o.allow.split(",").map((x) => x.trim()).filter(Boolean), config: configFile(join(resolve(o.data), "network.json"), log) }); } catch (e) { console.error(e.message); process.exit(1); }
const allowed = (ip) => home.page(ip);
// Which code is running: the installer writes VERSION next to the app it installs (setup/install.sh checks it after a restart).
const version = (() => { try { return readFileSync(here("../../VERSION"), "utf8").trim() || "dev"; } catch { return "dev"; } })();
const store = new Store(dir, { starters: read("starters.json"), groups: read("starter-groups.json"), playlists: read("starter-playlists.json"), holidays: !o["no-holidays"] }), auth = new Auth(dir);

const own = join(dir, "house.json"), example = here("../web/house.json");
const exampleHouse = () => readFileSync(example, "utf8");
const centerOf = (t) => { try { const c = JSON.parse(t).frontCenter; return Number.isFinite(c) ? c : null; } catch { return null; } };
/** Settings > Devices > Your House: the uploaded file is checked first; one with problems is never saved. */
const houseSave = (text) => {
  const r = checkHouse(text);
  if (r.problems.length) return { saved: false, ...r };
  const tmp = own + ".new"; writeFileSync(tmp, text, { mode: 0o600 }); renameSync(tmp, own);
  player.setCenter(centerOf(text), store.devices()); log("House drawing: a new one was uploaded");
  return { saved: true, ...r };
};
/** Back to the example house. The uploaded one is kept in backups, in case it is wanted again. */
const houseExample = () => {
  if (existsSync(own)) renameSync(own, join(dir, "backups", "house-" + new Date().toISOString().replace(/[:.]/g, "-") + ".json"));
  player.setCenter(centerOf(readFileSync(example, "utf8")), store.devices()); log("House drawing: back to the example house");
  return { saved: true };
};
const house = () => { try { const f = existsSync(own) ? own : example, t = readFileSync(f, "utf8"); JSON.parse(t); return t; } catch (e) { log("House drawing: " + e.message); return readFileSync(example, "utf8"); } };

const lights = new Lights({ pretend: o.pretend, openNetwork, log, home });
const player = new Player(await lights.sync(store.devices()), { devices: store.devices(), log, center: JSON.parse(house()).frontCenter ?? null }), outages = new Outages({ file: resolve(dir, "outages.json") });
const history = new History(resolve(dir, "history.json"));
const director = new Director(store, player, { file: resolve(dir, "hand.json"), outages, history });
lights.watch(() => player.ours);
const kit = new TestKit({ player, driver: (id) => lights.driver(id), device: (id) => store.devices().find((d) => d.id === id), file: resolve(dir, "tests.json"), log });
const devicesChanged = async () => { player.setLights(store.devices(), await lights.sync(store.devices())); director.tick(); };
const server = makeServer({ store, director, auth, outages, history, lights, house, example: exampleHouse, houseSave, houseExample, houseOwn: () => existsSync(own), allowed, findPlace, health: { app: "pi-house-lights", version, pid: process.pid }, devicesChanged, kit, log: (...a) => log(a.map((x) => x?.stack ?? x).join(" ")) });
server.on("error", (e) => { log("Web page: " + e.message); process.exit(1); });
// --port 8090,80: the first port is required; any extra port (80 for a plain http://name.local address) is optional, so a missing permission does not stop the lights.
const [first, ...extra] = o.port.split(",").map((p) => +p);
const more = extra.map((p) => {
  const s = server.another();
  s.on("error", (e) => log(`Web page on port ${p} not available: ${e.message}`));
  s.listen(p, o.host, () => log(`Also on http://${o.host}:${p}`));
  return s;
});
server.listen(first, o.host, () => {
  log(`Lights app${o.pretend ? " (pretend lights only)" : ""} on http://${o.host}:${first} (version ${version})`);
  log(home.describe());
  if (auth.setupCode) log(`No password yet. Setup code: ${auth.setupCode} (also in ${auth.setupFile}). It is needed to create the password.`);
  director.run();
});
// Stopping leaves the lights as they are; starting again picks up what should be playing.
let closing = false;
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => {
  if (closing) return; closing = true;
  director.tick();
  director.close(); server.close(); for (const s of more) s.close();
  lights.close(); setTimeout(() => process.exit(0), 500).unref();
});
