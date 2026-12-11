// Which networks the app trusts. Run it on the Pi, in the pi-house-lights folder:
//   node app/tools/networks.mjs                      shows the Pi's connections and which ones are trusted
//   node app/tools/networks.mjs allow 10.8.0.0/24    lets that network open the page too (a home VPN, a second home network)
//   node app/tools/networks.mjs lights 10.20.0.0/24  lets lights be on that network too (a separate network for smart devices)
//   node app/tools/networks.mjs interfaces eth0,wlan0   trusts exactly these connections (instead of the automatic choice)
//   node app/tools/networks.mjs interfaces auto      back to the automatic choice (wired and Wi-Fi connections only)
//   node app/tools/networks.mjs remove 10.8.0.0/24   takes a network out again
// Add --data <folder> when the app's data is not in data/app. The choices are saved in <data>/network.json, which updates and restarts keep.
// The app reads the file again within 30 seconds; no restart needed. A damaged file is never edited here (fix it, or delete it for the
// automatic choice); the app meanwhile keeps the last good settings, or trusts no connection after a restart (SEC-009).
import { readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Home, checkNet, cleanConfig, configFile, readConfig } from "../server/network.mjs";

const { values: o, positionals: [cmd, arg] } = parseArgs({ allowPositionals: true, options: { data: { type: "string", default: fileURLToPath(new URL("../../data/app", import.meta.url)) } } });
const dir = resolve(o.data), file = join(dir, "network.json");
// A missing file is the automatic choice. A damaged one is never quietly replaced by an edit that starts from automatic (SEC-009).
const load = () => {
  let text; try { text = readFileSync(file, "utf8"); } catch (e) { if (e?.code === "ENOENT") return cleanConfig(null).config; fail(`${file} could not be read (${e?.code ?? e}). Fix its permissions, or delete it to go back to the automatic choice.`); }
  let raw; try { raw = readConfig(text); } catch (e) { fail(`${file} is damaged (it ${e.message}), so it was not changed. Fix it by hand, or delete it to go back to the automatic choice, then run this again.`); }
  return cleanConfig(raw).config;
};
const save = (c) => {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const out = { ...(c.interfaces && { interfaces: c.interfaces }), allow: c.allow, lights: c.lights };
  writeFileSync(file + ".new", JSON.stringify(out, null, 2) + "\n", { mode: 0o600 }); renameSync(file + ".new", file);
};
const fail = (m) => { console.error(m); process.exit(1); };

try {
  const c = cmd ? load() : null;
  if (cmd === "allow" || cmd === "lights") {
    if (!arg) fail(`Which network? Like: node app/tools/networks.mjs ${cmd} 10.8.0.0/24`);
    const n = checkNet(arg);
    if (!c[cmd].includes(n)) c[cmd].push(n);
    save(c); console.log(cmd === "allow" ? `Devices on ${n} may now open the page (they still need the password).` : `Lights may now be on ${n}.`);
  } else if (cmd === "remove") {
    if (!arg) fail("Which network? Like: node app/tools/networks.mjs remove 10.8.0.0/24");
    const before = c.allow.length + c.lights.length;
    c.allow = c.allow.filter((x) => x !== arg); c.lights = c.lights.filter((x) => x !== arg);
    if (before === c.allow.length + c.lights.length) fail(`${arg} is not in the list.`);
    save(c); console.log(`Removed ${arg}.`);
  } else if (cmd === "interfaces") {
    if (!arg) fail("Which connections? Like: node app/tools/networks.mjs interfaces eth0,wlan0 (or: interfaces auto)");
    if (arg === "auto") c.interfaces = null;
    else {
      const names = arg.split(",").map((x) => x.trim()).filter(Boolean), { config, problems } = cleanConfig({ interfaces: names });
      if (problems.length) fail(problems.join(" "));
      c.interfaces = config.interfaces;
    }
    save(c); console.log(c.interfaces ? `Trusting exactly: ${c.interfaces.join(", ")}.` : "Back to the automatic choice: wired and Wi-Fi connections only.");
  } else if (cmd) fail(`Unknown command "${cmd}". See the top of app/tools/networks.mjs.`);
  console.log(new Home({ config: configFile(file, (m) => console.log(m)) }).describe());
} catch (e) { fail(e.message); }
