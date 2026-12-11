// The web server: the pages, the login and everything the pages can ask for. Home network only.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { isIPv4 } from "node:net";
import { isPrivate, isLoopback } from "./network.mjs";
import { cleanTheme } from "../shared/engine.js";
import { isDate } from "../shared/schedule.js";
import { forPage, noSecrets } from "../shared/kinds.js";
import { driverKey } from "./lights.mjs";

const MAX_BODY = 64 * 1024, COOKIE = "lights", AGE = 180 * 86400; // the cookie lasts as long as the Pi keeps an unused device logged in (auth.mjs IDLE_MS)
/** The same limits on every port the app answers on. */
export const HTTP_LIMITS = { requestTimeout: 15000, headersTimeout: 10000, keepAliveTimeout: 20000, maxHeaderSize: 8192 };
const MAX_CONNECTIONS = 200;
const at = (p) => new URL("../" + p, import.meta.url);
// Nothing else on the Pi can be requested: there are no paths, only this list (and /house.json).
const FILES = { "/": ["web/index.html", "text/html"], "/app.js": ["web/app.js", "text/javascript"], "/app.css": ["web/app.css", "text/css"], "/shared/engine.js": ["shared/engine.js", "text/javascript"], "/shared/schedule.js": ["shared/schedule.js", "text/javascript"], "/shared/holidays.js": ["shared/holidays.js", "text/javascript"], "/shared/kinds.js": ["shared/kinds.js", "text/javascript"] };
const HEADERS = {
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cross-Origin-Resource-Policy": "same-origin", "X-Robots-Tag": "noindex",
};
/** Any private address or this computer. On the Pi, main.mjs narrows this to its wired and Wi-Fi networks (network.mjs Home). */
export const atHome = (ip) => isLoopback(ip) || isPrivate(ip);
/** Only a home address or a one-word home name, so a website cannot point its own name at the Pi. */
export const homeName = (host) => { const h = String(host ?? "").toLowerCase().replace(/:\d+$/, ""); return isIPv4(h) ? atHome(h) : /^[a-z0-9-]+(\.local)?$/.test(h); };
const fail = (message, status, code) => Object.assign(new Error(message), { status, code });
// Playing something by hand ends a running test.
const STATUS = { WAIT: 429, LOGIN: 401, EXISTS: 409, NONE: 409, OVERLAP: 409 };

/** lights: the driver manager (its pretend ones can be told to stop answering). house(): the house drawing, as JSON text; example(): what /house.json gives before login (no house: the login screen draws only the night sky).
 *  devicesChanged(ids): after a light is added, changed or removed (ids: the lights whose driver may be replaced). allowed(ip): who may open the page.
 *  health: { app, version, pid }, answered on /api/health to this Pi itself only (the installer checks it is really this app that answers). */
export function makeServer({ store, director, auth, outages, history = null, lights = null, kit = null, house = () => "{}", example = () => '{"views":[]}', houseSave = () => ({ saved: false, problems: ["Not available."], warnings: [] }), houseOwn = () => false, houseAt = () => null, allowed = atHome, health = null, findPlace = async () => [], devicesChanged = async () => {}, now = () => Date.now(), log = console.error }) {
  const id = (v) => (typeof v === "string" ? v : undefined);
  const state = (rev) => ({ rev: store.rev, status: director.status(), test: kit?.status() ?? null, tests: kit?.results() ?? {}, houseOwn: houseOwn(), houseAt: houseAt(), ...(rev !== store.rev && { data: view() }) });
  function view() { const d = store.all(); return { devices: d.devices.map(forPage), themes: d.themes, trash: d.trash, groups: d.groups, playlists: d.playlists, schedules: d.schedules, nights: d.nights, settings: d.settings, holidays: d.holidays, special: d.special, categories: store.categories() }; }
  const pretend = () => lights?.pretendOnes ?? {};
  // Open before login.
  const open = {
    "/api/create": (b) => auth.create(b.password, b.code),
    "/api/login": (b) => auth.login(b.password),
  };
  // Need a login. Each answers with the new state, so the page is right at once.
  const acts = {
    "/api/play": async (b) => { await kit?.stop(); return director.playTheme(id(b.id)); },
    "/api/power": async (b) => { await kit?.stop(); return director.power(b.on === true); },
    "/api/light": async (b) => { await kit?.stop(); return director.setLight(b.id, { on: typeof b.on === "boolean" ? b.on : undefined, brightness: b.brightness }); },
    "/api/all-on": async () => { await kit?.stop(); return director.allOn(); },
    // Add A Light test kit: one light at a time, while the person watches it.
    "/api/test/show": (b) => kit.show(id(b.id), id(b.pattern), { n: b.n, code: b.code, section: b.section, color: id(b.color), with: id(b.with) }),
    "/api/test/stop": () => kit.stop(),
    // Your House: upload a house drawing (checked first).
    "/api/house": (b) => houseSave(typeof b.text === "string" ? b.text : ""),
    "/api/test/answer": (b) => kit.answer(id(b.id), id(b.test), id(b.key), b.value),
    "/api/test/clear": (b) => kit.clear(id(b.id)),
    // DEV-001: an edit may replace the light's driver: its test stops first, then the player lets go of it while the driver is swapped.
    "/api/device": async (b) => {
      const i = id(b.id), was = i && store.devices().find((x) => x.id === i), d = store.saveDevice(b.device, i), swap = !!was && driverKey(was) !== driverKey(d);
      if (swap) await kit?.release([i]); // a change to where it hangs (Flip Direction) keeps the driver, so a test goes on
      await devicesChanged(swap ? [i] : []); return forPage(d);
    },
    "/api/devices/find": () => lights?.find() ?? { pretend: true, list: [] },
    "/api/device/delete": async (b) => { await kit?.release([id(b.id)]); kit?.clear(id(b.id)); director.setLight(b.id, { on: false }); await new Promise((r) => setTimeout(r, 600)); const d = store.deleteDevice(b.id); await devicesChanged([id(b.id)]); return d; },
    "/api/resume": () => director.resume(),
    "/api/try": (b) => director.tryTheme(cleanTheme({ ...b.theme, name: b.theme?.name?.trim?.() || "New Theme", category: b.theme?.category?.trim?.() || "None" }, store.ids())),
    "/api/try/end": () => director.endTry(),
    "/api/theme": (b) => { const t = store.saveTheme(b.theme, id(b.id)); director.endTry(t.id); return t; },
    "/api/theme/favorite": (b) => store.setFavorite(b.id, b.favorite),
    "/api/theme/delete": (b) => { const no = director.inUse(b.id); if (no) throw new Error(no); store.deleteTheme(b.id); },
    "/api/theme/restore": (b) => store.restoreTheme(b.id),
    "/api/category/rename": (b) => store.renameCategory(b.from, b.to),
    "/api/category/move": (b) => store.moveCategory(b.from, b.to),
    "/api/category/sort": (b) => store.sortCategories(b.list),
    "/api/group": (b) => store.saveGroup(b, id(b.id)),
    "/api/group/delete": (b) => store.deleteGroup(b.id),
    "/api/holiday": (b) => store.saveHoliday(b.id, b.settings),
    "/api/special": (b) => store.saveSpecial(b.settings, id(b.id)),
    "/api/special/delete": (b) => store.deleteSpecial(b.id),
    "/api/playlist": (b) => store.savePlaylist(b, id(b.id)),
    "/api/playlist/delete": (b) => store.deletePlaylist(b.id),
    "/api/schedule": (b) => store.saveSchedule(b.schedule, id(b.id), { allowOverlap: b.allowOverlap === true }),
    "/api/schedule/switch": (b) => store.switchSchedule(b.id, b.on),
    "/api/schedule/delete": (b) => store.deleteSchedule(b.id),
    "/api/schedule/sort": (b) => store.sortSchedules(b.ids),
    "/api/night": (b) => store.setNight(b.date, b.id, b.theme ?? null),
    "/api/night/skip": (b) => store.skipNight(b.date, b.id, b.skip),
    "/api/night/playlist": (b) => store.playNightPlaylist(b.date, b.id, b.playlist),
    "/api/settings": (b) => store.saveSettings(b),
    "/api/place/find": async (b) => ({ list: await findPlace(b.text) }),
    "/api/alerts/dismiss": () => outages?.dismiss(),
    "/api/outages/clear": () => outages?.clear(),
    "/api/pretend": (b) => { const l = pretend()[id(b.id)]?.light; if (!l) throw new Error("That is not a pretend light."); l.fail = b.fail === true; }, // pretend lights only
    "/api/password": (b, token) => auth.change(token, b.current, b.next),
  };
  const cookie = (token) => `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${token ? AGE : 0}`;
  const tokenOf = (req) => /(?:^|;\s*)lights=([\w-]{20,100})(?:;|$)/.exec(req.headers.cookie ?? "")?.[1];

  async function body(req) {
    if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) throw fail("Not allowed.", 415);
    const parts = []; let n = 0;
    for await (const c of req) { if ((n += c.length) > MAX_BODY) throw fail("That is too big.", 413); parts.push(c); }
    let b; try { b = JSON.parse(Buffer.concat(parts).toString("utf8")); } catch { throw fail("That request is not valid.", 400); }
    if (!b || typeof b !== "object" || Array.isArray(b)) throw fail("That request is not valid.", 400);
    return b;
  }
  async function handle(req, res) {
    const send = (code, data, more = {}) => { res.writeHead(code, { ...HEADERS, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...more }); res.end(JSON.stringify(data)); };
    try {
      if (!allowed(req.socket.remoteAddress)) throw fail("Only at home.", 403);
      if (!homeName(req.headers.host)) throw fail("Not allowed.", 421);
      let url; try { url = new URL("http://home" + req.url); } catch { throw fail("Not found.", 404); }
      const path = url.pathname;
      if (req.method === "GET" || req.method === "HEAD") {
        if (Object.hasOwn(FILES, path)) {
          const [file, type] = FILES[path], data = readFileSync(at(file));
          res.writeHead(200, { ...HEADERS, "Content-Type": type + "; charset=utf-8", "Cache-Control": "no-cache" });
          return res.end(req.method === "HEAD" ? undefined : data);
        }
        if (path === "/api/health") { if (!health || !isLoopback(req.socket.remoteAddress)) throw fail("Not found.", 404); return send(200, { ...health, ready: true }); }
        const token = tokenOf(req), loggedIn = auth.isLoggedIn(token);
        // Each visit renews the cookie, so a device in use stays logged in.
        // Your own house only after login; before that, an empty drawing.
        if (path === "/house.json") { res.writeHead(200, { ...HEADERS, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store, private", Vary: "Cookie" }); return res.end(req.method === "HEAD" ? undefined : loggedIn ? house() : example()); }
        if (path === "/api/session") { if (loggedIn) auth.touch?.(token); return send(200, { hasPassword: auth.hasPassword, loggedIn, color: store.settings().buttonColor, pretend: Object.keys(pretend()).length > 0 }, loggedIn ? { "Set-Cookie": cookie(token) } : {}); }
        if (path.startsWith("/api/") && !loggedIn) throw fail("Log in first.", 401, "LOGIN");
        if (path === "/api/state") return send(200, state(url.searchParams.get("rev")));
        if (path === "/api/history") { const f = url.searchParams.get("from") ?? "", t = url.searchParams.get("to") ?? ""; if (!isDate(f) || !isDate(t)) throw fail("Choose the dates.", 400); return send(200, { days: history?.days(f, t) ?? {} }); }
        if (path === "/api/outages") { const p = pretend(); return send(200, { list: outages?.history() ?? [], pretend: Object.keys(p), failing: Object.keys(p).filter((l) => p[l].light.fail) }); }
        // Secrets (a Wi-Fi light's Local Key) are left out of the download; the Pi's own daily backups keep them.
        if (path === "/api/backup") { const all = store.all(); return send(200, { ...all, devices: all.devices.map(noSecrets) }, { "Content-Disposition": `attachment; filename="lights-backup-${store.today()}.json"` }); }
        throw fail("Not found.", 404);
      }
      if (req.method !== "POST") throw fail("Not allowed.", 405);
      // Another website must not be able to act as the person logged in.
      const site = req.headers["sec-fetch-site"], origin = req.headers.origin;
      if ((site && site !== "same-origin") || (origin && origin !== "http://" + req.headers.host)) throw fail("Not allowed.", 403);
      const token = tokenOf(req);
      if (Object.hasOwn(open, path)) { const made = await open[path](await body(req)); return send(200, { ok: true }, { "Set-Cookie": cookie(made) }); }
      if (!auth.isLoggedIn(token)) throw fail("Log in first.", 401, "LOGIN");
      const b = await body(req);
      if (path === "/api/logout") { auth.logout(token); return send(200, { ok: true }, { "Set-Cookie": cookie("") }); }
      if (path === "/api/logout-all") { auth.logoutAll(); return send(200, { ok: true }, { "Set-Cookie": cookie("") }); }
      if (!Object.hasOwn(acts, path)) throw fail("Not found.", 404);
      const result = await acts[path](b, token);
      return send(200, { result: result ?? null, ...state() });
    } catch (e) {
      const known = e?.constructor === Error && !e.syscall; // our own messages are safe to show; anything else is not
      if (!known) log("Request failed:", e);
      if (res.headersSent) return res.destroy();
      if (!req.complete) res.setHeader("Connection", "close");
      send(known ? e.status ?? STATUS[e.code] ?? 400 : 500, { error: known ? e.message : "Something went wrong. Try again.", ...(known && e.code && { code: e.code }) });
    }
  }
  const make = () => { const s = createServer(HTTP_LIMITS, handle); s.maxConnections = MAX_CONNECTIONS; return s; };
  const server = make();
  /** Another port for the same app (like port 80): same limits, same logins, same everything. */
  server.another = make;
  return server;
}
