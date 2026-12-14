// The kinds of light the app can drive. Shared by the server (checking what is saved) and the page (Settings > Devices).
// A new kind of light = one entry here plus one driver file in server/drivers/ (see server/drivers/README.md).
//
// paint: "bulbs" = the light takes one color per bulb (themes show as designed);
//        "one"   = the whole strand shows one color at a time (the app steps through a theme's colors on it).
// most: the most bulbs the app will send to it.
// fields: extra settings the person types in, in the order the page shows them. "secret" fields are never sent back to the page.
// default: the value when none is given (lights saved before the setting existed).
// group: where Connect lists it: "brand" (a maker's own lights), "generic" (controllers that run many brands) or "testing".
// A light has a type too (what it physically is): TYPES below. A light can be added (name, type, where it hangs) before it is connected;
// until then its driver is null and nothing is ever sent to it.

/** What a light physically is. "strand": many bulbs along a line, traced on the house. "bulb": one bulb, one spot on the house. */
export const TYPES = {
  strand: { name: "Strand", help: "A string of bulbs along the roof, the gutter or a wall. You trace where it runs." },
  bulb: { name: "Single Bulb", help: "One bulb on its own, like a porch light or a garage light. You tap where it is." },
};
export const GROUPS = { brand: "Brand", generic: "Generic", testing: "Testing" };

const MAC = /^([0-9A-F]{2}:){7}[0-9A-F]{2}$/i;
const HOST = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,62})(\.[a-z0-9]([a-z0-9-]{0,62}))*$/i;

export const KINDS = {
  govee: null, lumary: null, tuya: null, wled: null, // the order Connect lists them in (each is filled in below)
  pretend: {
    name: "Pretend Light", group: "testing", most: 300, paint: "bulbs", fields: [],
    help: "Only shows in the app. Use it to try everything before your real lights are set up.",
  },
  govee: {
    name: "Govee", group: "brand", most: 120, paint: "bulbs", find: true,
    help: "A Govee light with LAN Control (strands and bulbs). In the Govee Home app, open the light, tap the gear, and turn on LAN Control.",
    fields: [
      { key: "device", label: "Device ID", placeholder: "AA:BB:CC:DD:EE:FF:00:11", max: 23, upper: true, test: (v) => MAC.test(v),
        bad: "Type the light's Device ID: 8 pairs of letters and numbers with colons, as the Govee app shows it.",
        hint: "In the Govee Home app: open the light, tap the gear, then Device Info. The app finds the light on your network by this ID." },
    ],
  },
  wled: {
    name: "WLED", group: "generic", most: 300, paint: "bulbs",
    help: "A strand or bulb run by a WLED controller (ESP32 or ESP8266). The app sends it colors over your network. In WLED, Config > Sync Interfaces > Receive UDP Realtime must be on.",
    fields: [
      { key: "host", label: "Address", placeholder: "192.168.1.50 or wled-roof.local", max: 253, test: (v) => HOST.test(v),
        bad: "Type the WLED controller's address: its IP address (like 192.168.1.50) or its name (like wled-roof.local).",
        hint: "In the WLED app or its web page: Config > WiFi Setup shows the IP address. Giving it a fixed address in your router keeps it from changing." },
    ],
  },
  tuya: {
    name: "Tuya / Smart Life", group: "brand", most: 300, paint: "one",
    help: "Some Wi-Fi lights built on Tuya (Smart Life and brands like Lumary) can be run on your network with three things from the Tuya developer site. Only lights with Tuya's common light settings work (the app checks when you test it), and the whole strand shows one color at a time.",
    fields: [
      { key: "device", label: "Device ID", placeholder: "bf1234567890abcdefgh", max: 32, test: (v) => /^[a-z0-9]{10,32}$/i.test(v),
        bad: "Type the light's Device ID: 10 to 32 letters and numbers.",
        hint: "From the Tuya developer site (see docs/tuya-lights.md), or the Smart Life app: open the light, tap the pencil, then Device Information (Virtual ID)." },
      { key: "host", label: "Address", placeholder: "192.168.1.60", max: 253, test: (v) => HOST.test(v),
        bad: "Type the light's IP address on your network, like 192.168.1.60.",
        hint: "Your router's list of devices shows it. Giving it a fixed address in your router keeps it from changing." },
      { key: "key", label: "Local Key", placeholder: "16 letters, numbers or symbols", max: 16, secret: true, test: (v) => /^[\x21-\x7e]{16}$/.test(v),
        bad: "Type the Local Key: exactly 16 letters, numbers or symbols, with no spaces.",
        hint: "From the Tuya developer site (see docs/tuya-lights.md). It changes if the light is removed from the app and added again." },
      { key: "version", label: "Protocol Version", choices: { "3.3": "3.3", "3.4": "3.4", "3.5": "3.5" }, test: (v) => ["3.3", "3.4", "3.5"].includes(v),
        bad: "Choose the protocol version.", hint: "Shown next to the light by the Tuya developer site or by tinytuya's scan. Most lights from the last few years are 3.3 or 3.4." },
      { key: "check", label: "Light Check", default: "required", choices: { required: "Required (Recommended)", experimental: "Skip (Experimental)" }, test: (v) => ["required", "experimental"].includes(v),
        bad: "Choose how the light is checked.", hint: "Before sending commands, the app asks the light which settings it uses. Keep Required. Skip is only for a light that never answers that question: see docs/tuya-lights.md first." },
    ],
  },
};
// Lumary lights are built on Tuya: the same driver and settings, listed under its own name so people find it.
// Lumary strands take a color for every bulb (hidden data point 61, found on a real L-PO60F1), so themes show as designed.
KINDS.lumary = { ...KINDS.tuya, name: "Lumary", driver: "tuya", paint: "bulbs", most: 250,
  help: "Lumary lights run on Tuya. The app runs them on your network with three things from the Tuya developer site (see docs/tuya-lights.md), and gives every bulb its own color." };
for (const k of Object.keys(KINDS)) if (!KINDS[k]) delete KINDS[k];
/** The driver file a kind uses (Lumary uses Tuya's). */
export const driverOf = (kind) => KINDS[kind]?.driver ?? kind;

/** Check the kind and its fields for a light being saved. old: the light as saved before (a secret left blank keeps its old value). */
export function cleanKind(x, old = null) {
  const k = KINDS[x?.driver];
  if (!k) throw new Error("Choose what kind of light it is.");
  const out = {};
  for (const f of k.fields) {
    let v = typeof x[f.key] === "string" ? x[f.key].trim() : "";
    if (f.upper) v = v.toUpperCase();
    if (!v && f.secret && old?.driver === x.driver && old[f.key]) v = old[f.key];
    if (!v && f.default) v = f.default; // a setting added later: lights saved before it get the default
    if (!f.test(v)) throw new Error(f.bad);
    out[f.key] = v;
  }
  return out;
}

/** A light as the page may see it: secrets replaced by "has<Key>": true. */
export function forPage(d) {
  const k = KINDS[d.driver], out = { ...d };
  for (const f of k?.fields ?? []) if (f.secret) { delete out[f.key]; out["has" + f.key[0].toUpperCase() + f.key.slice(1)] = !!d[f.key]; }
  return out;
}

/** A light with its secrets left out (the backup download). */
export function noSecrets(d) {
  const k = KINDS[d.driver], out = { ...d };
  for (const f of k?.fields ?? []) if (f.secret) delete out[f.key];
  return out;
}
