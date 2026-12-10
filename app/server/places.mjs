// Location For Sunset: people type "City, State" (or "City, Country"), not latitude and longitude.
// The Pi looks the name up with Open-Meteo's free geocoding service (no account or key) and the person picks the right match.
const STATES = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware",
  DC: "District of Columbia", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa",
  KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota",
  MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey",
  NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon",
  PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah",
  VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming", PR: "Puerto Rico",
};
const URL_ = "https://geocoding-api.open-meteo.com/v1/search";
const low = (s) => String(s ?? "").trim().toLowerCase();

/** Places that match "City, State" (or "City, Country", or just "City"), best first: [{ name, lat, lon }]. */
export async function findPlace(text, { fetch: get = fetch, max = 6 } = {}) {
  const [city, ...rest] = String(text ?? "").split(",").map((s) => s.trim()).filter(Boolean), where = rest.join(", ");
  if (!city || city.length > 80 || where.length > 80) throw new Error("Type your city and state, like Springfield, Illinois.");
  const want = low(STATES[where.toUpperCase()] ?? where);
  let r;
  try {
    r = await get(URL_ + "?" + new URLSearchParams({ name: city, count: "30", language: "en", format: "json" }), { signal: AbortSignal.timeout(8000) });
  } catch { throw new Error("Could not look that up. Check that the Pi is on the internet, or type latitude and longitude instead."); }
  if (!r.ok) throw new Error("The place lookup is not answering right now. Try again later, or type latitude and longitude instead.");
  const list = ((await r.json()).results ?? []).filter((p) => Number.isFinite(p.latitude) && Number.isFinite(p.longitude));
  const fits = (p) => !want || [p.admin1, p.country, p.country_code, p.admin2].some((v) => low(v) === want || (want.length > 3 && low(v).startsWith(want)));
  const seen = new Set();
  return list.filter(fits).map((p) => ({
    name: [p.name, p.admin1, p.country_code === "US" ? "" : p.country].filter(Boolean).join(", "),
    lat: Math.round(p.latitude * 100) / 100, lon: Math.round(p.longitude * 100) / 100,
  })).filter((p) => !seen.has(p.name) && seen.add(p.name)).slice(0, max);
}
