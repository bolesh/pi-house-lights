// Pretend lights for building and testing. Nothing here touches the network.

/** One pretend strand. keep: remember every call, for tests. light.fail / light.hang make it stop answering. */
export function pretendLight({ keep = true } = {}) {
  const l = { on: null, brightness: null, colors: null, calls: [], fail: false, hang: false };
  const act = (name, set) => async (v) => {
    if (keep) l.calls.push([name, v]);
    if (l.hang) await new Promise(() => {});
    if (l.fail) throw new Error("not responding");
    set(v);
  };
  return { light: l, setPower: act("power", (v) => { l.on = v; }), setBrightness: act("brightness", (v) => { l.brightness = v; }), setColors: act("colors", (v) => { l.colors = v; }) };
}

/** Pretend strands for a list of light ids (tests). */
export const pretendLights = (ids, opt) => Object.fromEntries(ids.map((id) => [id, pretendLight(opt)]));
