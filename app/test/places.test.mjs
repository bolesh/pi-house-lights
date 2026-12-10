import { test } from "node:test";
import assert from "node:assert/strict";
import { findPlace } from "../server/places.mjs";

// Made-up answers in Open-Meteo's shape; no network.
const R = [
  { name: "Springfield", admin1: "Illinois", country: "United States", country_code: "US", latitude: 39.80172, longitude: -89.64371 },
  { name: "Springfield", admin1: "Missouri", country: "United States", country_code: "US", latitude: 37.21533, longitude: -93.29824 },
  { name: "Springfield", admin1: "Massachusetts", country: "United States", country_code: "US", latitude: 42.10148, longitude: -72.58981 },
  { name: "Springfield", admin1: "Illinois", country: "United States", country_code: "US", latitude: 39.8, longitude: -89.6 },
  { name: "Springfield", admin1: "Tasmania", country: "Australia", country_code: "AU", latitude: -41.2, longitude: 147.4 },
];
const fake = (results = R, ok = true) => { const calls = []; const f = async (u) => { calls.push(u); return { ok, json: async () => ({ results }) }; }; f.calls = calls; return f; };

test("City, State finds the right place; a two-letter state works too", async () => {
  for (const q of ["Springfield, Illinois", "springfield, IL", " Springfield ,il "]) {
    const f = fake(), l = await findPlace(q, { fetch: f });
    assert.deepEqual(l, [{ name: "Springfield, Illinois", lat: 39.8, lon: -89.64 }], q); // the duplicate is dropped
    assert.match(f.calls[0], /name=springfield&/i);
  }
});
test("a city alone lists every match; outside the US the country is named", async () => {
  const l = await findPlace("Springfield", { fetch: fake() });
  assert.deepEqual(l.map((p) => p.name), ["Springfield, Illinois", "Springfield, Missouri", "Springfield, Massachusetts", "Springfield, Tasmania, Australia"]);
  assert.deepEqual((await findPlace("Springfield, Australia", { fetch: fake() })).map((p) => p.name), ["Springfield, Tasmania, Australia"]);
});
test("no match, no internet, and bad input give plain answers", async () => {
  assert.deepEqual(await findPlace("Springfield, Ohio", { fetch: fake() }), []);
  assert.deepEqual(await findPlace("Nowhere", { fetch: fake([]) }), []);
  await assert.rejects(findPlace("Springfield", { fetch: async () => { throw new Error("offline"); } }), /on the internet/);
  await assert.rejects(findPlace("Springfield", { fetch: fake(R, false) }), /not answering/);
  for (const bad of ["", " , ", null]) await assert.rejects(findPlace(bad, { fetch: fake() }), /city and state/);
});
