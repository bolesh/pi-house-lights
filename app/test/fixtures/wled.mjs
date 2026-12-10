// A pretend WLED controller for the tests, with replies shaped like the WLED JSON API documentation (https://kno.wled.ge/interfaces/json-api/):
// GET /json/info: the info object (brand "WLED", ver, leds.count, ...); GET /json/state: the state object (on, bri, transition, ps, pl, nl,
// udpn, lor, mainseg, seg); POST /json/state: {"success":true}, or the new state when the request has "v": true.
// (Files in app/test/ all run as tests; this one has none.)
export const reply = (data, { status = 200, headers = {} } = {}) => {
  const text = typeof data === "string" ? data : JSON.stringify(data), body = new Response(text).body;
  let cancelled = false; const cancel = body.cancel.bind(body);
  body.cancel = (...a) => { cancelled = true; return cancel(...a); };
  return { ok: status >= 200 && status < 300, status, headers: new Headers(headers), body, get cancelled() { return cancelled; } };
};
export const INFO = { ver: "0.15.0", vid: 2412100, leds: { count: 30, pwr: 0, fps: 0, maxpwr: 850, maxseg: 32, lc: 1, seglc: [1] }, str: false, name: "WLED", udpport: 21324, live: false, lm: "", lip: "", ws: 0, fxcount: 187, palcount: 71, wifi: { bssid: "", signal: 80, channel: 6 }, fs: { u: 12, t: 983, pmt: 0 }, ndc: 0, arch: "esp32", core: "v3.3.6", freeheap: 172000, uptime: 3600, opt: 79, brand: "WLED", product: "FOSS", mac: "a0b1c2d3e4f5", ip: "192.168.50.31" };
export function fakeWled() {
  const state = { on: false, bri: 128, transition: 7, ps: -1, pl: -1, nl: { on: false, dur: 60, mode: 1, tbri: 0, rem: -1 }, udpn: { send: false, recv: true, sgrp: 1, rgrp: 1 }, lor: 0, mainseg: 0,
    seg: [{ id: 0, start: 0, stop: 30, len: 30, grp: 1, spc: 0, of: 0, on: true, frz: false, bri: 255, cct: 127, col: [[255, 160, 0], [0, 0, 0], [0, 0, 0]], fx: 0, sx: 128, ix: 128, pal: 0, sel: true, rev: false, mi: false }] };
  const calls = [];
  const http = async (url, o = {}) => {
    calls.push([url, o.method, o.body ?? null]);
    if (url.endsWith("/json/info")) return reply(INFO);
    if (!url.endsWith("/json/state")) return reply("Not found", { status: 404 });
    if (o.method === "POST") { const b = JSON.parse(o.body); if (typeof b.on === "boolean") state.on = b.on; if (Number.isInteger(b.bri)) state.bri = b.bri; return reply(b.v ? state : { success: true }); }
    return reply(state);
  };
  return { http, state, calls };
}
