// tests/ring2-time-scene.test.js — Phase 03 scene consumer + live wiring.
//
// Proves the part the earlier suites could not: the time feed actually reaches
// the 3D scene. Every assertion runs offline against the committed fixtures —
// no DOM, no GL, no network. `three` is imported for the real InstancedMesh
// path (geometry/material creation needs no renderer).
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-03]

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';

import { buildRegistry } from '../src/ring2/assets/registry.js';
import { fromFixture as weatherFromFixture, timeToMs } from '../src/ring2/feeds/weather.js';
import { fromFixture as seismicFromFixture } from '../src/ring2/feeds/seismic.js';
import { createTimeFeed } from '../src/ring2/time/feed.js';
import { WORK_ORDERS } from '../src/ring2/time/work-orders.js';
import {
  deriveTimeScene,
  createSceneTimeLayer,
  temperatureProfile,
  windVector,
  statusColor,
  woColor,
  SCENE_TIME_COLORS,
  SCENE_TIME_CAPACITY,
  TEMP_LIGHT_MIN,
  TEMP_LIGHT_MAX,
} from '../src/ring2/time/scene-time.js';
import { createLiveSource, LIVE_REFRESH_MS } from '../src/ring2/time/live.js';
import { geoToWorld } from '../src/ring2/site.js';

const readJson = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));

const weatherJson = readJson('../public/data/weather-sangachal-30d.json');
const usgsJson = readJson('../public/data/usgs-sangachal-30d.json');
const assetsJson = readJson('../public/data/sangachal-assets.json');

const WEATHER = weatherFromFixture(weatherJson);
const SEISMIC = seismicFromFixture(usgsJson);
const REGISTRY = buildRegistry(assetsJson.records);

const makeFeed = (overrides = {}) =>
  createTimeFeed({
    assets: REGISTRY.list,
    weather: WEATHER,
    quakes: SEISMIC.quakes,
    workOrders: WORK_ORDERS,
    ...overrides,
  });

const END_MS = timeToMs(weatherJson.meta.window.end);

/* ------------------------------------------------------------ derivation */

test('deriveTimeScene: the scrub changes the degraded marker set', () => {
  const feed = makeFeed();
  const at0 = deriveTimeScene(feed.at(0), { registry: REGISTRY });
  const at15 = deriveTimeScene(feed.at(15), { registry: REGISTRY });

  assert.equal(at0.infra.degraded.length, at0.infra.counts.degraded);
  assert.equal(at15.infra.degraded.length, at15.infra.counts.degraded);
  assert.notEqual(at0.infra.degraded.length, at15.infra.degraded.length,
    'day 0 and day 15 must not render the same marker set');
  assert.equal(at0.infra.total, REGISTRY.list.length, 'every registry asset is sampled');
  assert.ok(at0.infra.degraded.length > 0 && at15.infra.degraded.length > 0);

  for (const row of at0.infra.degraded) {
    assert.equal(row.status, 'degraded');
    assert.equal(row.color, SCENE_TIME_COLORS.degraded);
    const record = REGISTRY.byKey.get(row.key);
    assert.ok(record, `${row.key} resolves through the registry`);
    assert.equal(row.x, record.x);
    assert.equal(row.z, record.z);
    assert.ok(row.radius >= 9 && row.radius <= 80);
    assert.ok(row.severity >= 0 && row.severity <= 1);
  }
});

test('deriveTimeScene: WO markers sit on their registry anchors, statuses move', () => {
  const feed = makeFeed();
  const at0 = deriveTimeScene(feed.at(0), { registry: REGISTRY });
  const at30 = deriveTimeScene(feed.at(30), { registry: REGISTRY });

  assert.equal(at0.workOrders.length, WORK_ORDERS.length);
  assert.equal(at0.workOrders.length, 16);
  for (const wo of at0.workOrders) {
    const record = REGISTRY.byKey.get(wo.assetKey);
    assert.ok(record, `${wo.id} asset key resolves`);
    assert.equal(wo.x, record.x);
    assert.equal(wo.z, record.z);
    assert.equal(wo.color, woColor(wo.status));
  }
  const statuses0 = at0.workOrders.map((w) => w.status).sort().join(',');
  const statuses30 = at30.workOrders.map((w) => w.status).sort().join(',');
  assert.notEqual(statuses0, statuses30, 'scrubbing to day 30 completes work orders');
  assert.ok(at30.workOrders.some((w) => w.status === 'done'));
  assert.equal(at30.workOrders.filter((w) => w.pulse).length,
    at30.workOrders.filter((w) => w.status === 'in_progress').length,
    'only in-progress WOs animate');
});

test('deriveTimeScene: no registry anchor, no marker (never an invented position)', () => {
  const feed = makeFeed();
  const state = feed.at(0);
  const derived = deriveTimeScene(state, { registry: null });
  assert.equal(derived.infra.degraded.length, 0);
  assert.equal(derived.workOrders.length, 0);
  assert.ok(derived.infra.counts.degraded > 0, 'the state itself still knows the count');

  const empty = deriveTimeScene(null, { registry: REGISTRY });
  assert.equal(empty.infra.marked, 0);
  assert.equal(empty.workOrders.length, 0);
  assert.equal(empty.quakes.length, 0);
  assert.equal(empty.weather.tempC, null);
});

/* ------------------------------------------------------------ weather */

test('temperatureProfile: cold is cool/dim, warm is amber/strong', () => {
  const cold = temperatureProfile(-5);
  const warm = temperatureProfile(35);
  assert.equal(cold.known, true);
  assert.ok(warm.intensity > cold.intensity);
  assert.ok(warm.color.r > warm.color.b, 'warm end reads amber');
  assert.ok(cold.color.b > cold.color.r, 'cold end reads blue');
  assert.notEqual(warm.hex, cold.hex);
  assert.ok(cold.t >= 0 && warm.t <= 1);
  assert.deepEqual(temperatureProfile(null), { known: false, t: null, color: null, hex: null, intensity: 0 });
  // Clamps outside the authored range, never extrapolates.
  assert.equal(temperatureProfile(-40).t, 0);
  assert.equal(temperatureProfile(80).t, 1);
  // Phase 03 revision: the fill must actually move the ISO land tone
  // (the old ±0.11 band was invisible next to the 0.55 ambient base) and
  // still stay a fill, not a relight.
  assert.ok(cold.intensity >= TEMP_LIGHT_MIN && cold.intensity <= TEMP_LIGHT_MIN + 0.04,
    `cold fill ${cold.intensity}`);
  assert.ok(warm.intensity >= TEMP_LIGHT_MAX - 0.05 && warm.intensity <= TEMP_LIGHT_MAX,
    `warm fill ${warm.intensity}`);
  for (const c of [-10, -5, 0, 5, 16.6, 25, 35, 40]) {
    const p = temperatureProfile(c);
    assert.ok(p.intensity >= TEMP_LIGHT_MIN && p.intensity <= TEMP_LIGHT_MAX,
      `${c} C inside the fill band`);
  }
  assert.ok(temperatureProfile(16.6).intensity > 0.2, 'a mild day is legible, not a whisper');

  // Hue curve: a mild-warm afternoon must not land on the neutral grey the
  // linear lerp produced (a 4 C night and a 17 C day were 0.4 RGB apart).
  const mildWarm = temperatureProfile(16.6);
  const mildCold = temperatureProfile(4);
  assert.ok(mildWarm.color.r - mildWarm.color.b >= 45,
    `16.6 C reads warm (r-b ${mildWarm.color.r - mildWarm.color.b})`);
  assert.ok(mildCold.color.r - mildCold.color.b <= 0,
    `4 C reads cool (r-b ${mildCold.color.r - mildCold.color.b})`);
  assert.ok(mildWarm.color.r - mildWarm.color.b - (mildCold.color.r - mildCold.color.b) >= 60,
    'the plausible ambient band spans a visible warm/cool split');
  // Monotonic and clamped: hue never runs backwards, never extrapolates.
  let last = -Infinity;
  for (let c = -10; c <= 40; c += 2) {
    const skew = temperatureProfile(c).color.r - temperatureProfile(c).color.b;
    assert.ok(skew >= last - 1e-9, `hue is monotonic at ${c} C`);
    last = skew;
  }
  assert.equal(temperatureProfile(40).hex, temperatureProfile(32).hex, 'hue clamps at the warm end');
});

test('windVector: bearing is where the wind comes FROM', () => {
  const north = windVector(10, 0);
  assert.equal(north.x, 0);
  assert.equal(north.z, 10, 'a north wind travels south (+z)');
  const east = windVector(10, 90);
  assert.ok(Math.abs(east.x + 10) < 1e-9, 'an east wind travels west (-x)');
  assert.ok(Math.abs(east.z) < 1e-9);
  assert.equal(north.streakM, 60);
  assert.equal(windVector(0, 0).streakM, 4);
  assert.equal(windVector(100, 0).streakM, 90, 'streak length clamps');
  assert.equal(windVector(NaN, NaN).speed, 0);
});

/* ------------------------------------------------------------ quakes */

test('quakes: real lat/lon projected into ring2 world, pulse only from the gate', () => {
  const origin = { lat: 40.201262, lon: 49.48127 };
  const at = END_MS - 3600_000;
  const feed = makeFeed({
    quakes: [
      { id: 'gated', mag: 5.0, time: at, lat: origin.lat, lon: origin.lon, depthKm: 10 },
      { id: 'below', mag: 3.1, time: at, lat: origin.lat, lon: origin.lon, depthKm: 10 },
      { id: 'far', mag: 5.4, time: at, lat: 41.6, lon: 49.48127, depthKm: 10 },
      { id: 'stale', mag: 5.2, time: at - 30 * 3600_000, lat: origin.lat, lon: origin.lon, depthKm: 10 },
    ],
  });
  const derived = deriveTimeScene(feed.at(30), { registry: REGISTRY });
  const byId = Object.fromEntries(derived.quakes.map((q) => [q.id, q]));

  assert.equal(byId.gated.pulse, true, 'M5.0 at the site pulses');
  assert.equal(byId.gated.silent, false);
  assert.equal(byId.gated.x, 0);
  assert.equal(byId.gated.z, 0);

  assert.equal(byId.below.pulse, false, 'M3.1 stays below the M4.5 gate');
  assert.equal(byId.below.silent, true);
  assert.equal(byId.below.x, 0, 'the below-gate marker still exists at its epicentre');

  assert.equal(byId.far.pulse, false, 'M5.4 at ~155 km is outside the 150 km radius');
  assert.equal(byId.far.silent, true);
  assert.equal(byId.far.distanceKm > 150, true);

  assert.equal(byId.stale.pulse, false, 'a 30 h old M5.2 is outside the 24 h pulse window');

  // The projection is the site module's, not a new one.
  const projected = geoToWorld(byId.far.lat, byId.far.lon);
  assert.equal(byId.far.x, Math.round(projected.x * 10) / 10);
  assert.equal(byId.far.z, Math.round(projected.z * 10) / 10);
});

test('quakes: the shipped catalogue is one below-gate event, silent', () => {
  const feed = makeFeed();
  const derived = deriveTimeScene(feed.at(30), { registry: REGISTRY });
  assert.equal(derived.quakes.length, SEISMIC.quakes.length);
  for (const q of derived.quakes) {
    assert.equal(q.pulse, false);
    assert.equal(q.silent, true);
  }
});

/* ------------------------------------------------------------ layer */

function makeLayer() {
  const scene = new THREE.Scene();
  const layer = createSceneTimeLayer({ scene, registry: REGISTRY, seed: 'test-seed' });
  return { scene, layer };
}

test('layer: feed tick writes markers into the scene', () => {
  const { scene, layer } = makeLayer();
  const feed = makeFeed();

  const at0 = layer.apply(feed.at(0));
  const stats0 = layer.stats();
  assert.equal(stats0.degraded, at0.infra.degraded.length);
  assert.equal(stats0.workOrders, 16);
  assert.equal(stats0.degraded, layer.objects.degradedMesh.count);
  assert.ok(scene.getObjectByName('scene-time-layer'), 'the layer is mounted');

  const matrix0 = Array.from(layer.objects.degradedMesh.instanceMatrix.array.slice(0, 16));
  const at15 = layer.apply(feed.at(15));
  const stats15 = layer.stats();
  assert.notEqual(stats0.degraded, stats15.degraded, 'scrubbing changes the ring count');
  assert.equal(stats15.degraded, at15.infra.degraded.length);
  const matrix15 = Array.from(layer.objects.degradedMesh.instanceMatrix.array.slice(0, 16));
  assert.notDeepEqual(matrix0, matrix15, 'instance transforms follow the feed');

  // Same instant twice -> same scene (no hidden randomness).
  const again = layer.apply(feed.at(0));
  assert.deepEqual(again.infra.degraded, at0.infra.degraded);
});

/** One-hour fixture, so wind/temp assertions pin exact readings. */
const oneHourWeather = ({ tempC = 16.6, windMs = 3, windDeg = 271, rainMm = 0 } = {}) => ({
  meta: WEATHER.meta,
  hours: [{ time: weatherJson.meta.window.end, tempC, rainMm, windMs, windDeg }],
});

test('layer: wind streaks are sparse, tapered and soft — never painted bars', () => {
  const { layer } = makeLayer();
  layer.apply(makeFeed().at(0));
  const wind = layer.objects.windMesh;
  const mat = wind.material;
  const geo = wind.geometry;

  // Density: 90 quads carpeted the plant at NEAR; 50 sparse streaks read as air.
  assert.equal(SCENE_TIME_CAPACITY.windStreaks, wind.count);
  assert.ok(SCENE_TIME_CAPACITY.windStreaks <= 56, 'streak budget stays sparse');
  assert.ok(SCENE_TIME_CAPACITY.windStreaks < 60, 'well under the 90-quad first pass');
  assert.equal(wind.count, SCENE_TIME_CAPACITY.windStreaks);

  // Geometry: a tapered ribbon, not a 2-triangle box.
  assert.ok(geo.isBufferGeometry);
  assert.notEqual(geo.type, 'PlaneGeometry');
  assert.equal(geo.userData.kind, 'tapered-streak');
  assert.ok(geo.attributes.position.count >= 20, 'ribbon has a taper, not 4 corners');
  assert.ok(geo.index.count / 3 >= 18, 'ribbon is segmented along its length');
  assert.ok(geo.attributes.uv, 'uvs exist for the alpha ramp');

  // Soft edge: alphaMap DataTexture (node-safe, no canvas), still depth-tested.
  assert.ok(mat.alphaMap && mat.alphaMap.isDataTexture, 'soft alpha edge');
  assert.equal(mat.depthWrite, false);
  assert.equal(mat.depthTest, true);
  assert.equal(mat.transparent, true);
  assert.equal(mat.side, THREE.DoubleSide);

  // Colour is desaturated: no channel spread like the old #cfe0ea bar.
  const hex = mat.color.getHex(); // sRGB bytes, the authored value
  const bytes = [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];
  const lum = 0.299 * bytes[0] + 0.587 * bytes[1] + 0.114 * bytes[2];
  const spread = Math.max(...bytes) - Math.min(...bytes);
  assert.ok(spread <= 26, `streak colour spread ${spread} bytes stays near neutral`);
  assert.ok(lum > 100, 'streaks stay cool-bright, not muddy');

  // World width: metres of instance scale stay thin at NEAR.
  const m = new THREE.Matrix4().fromArray(Array.from(wind.instanceMatrix.array.slice(0, 16)));
  const scale = new THREE.Vector3();
  m.decompose(new THREE.Vector3(), new THREE.Quaternion(), scale);
  assert.ok(scale.y >= 8 && scale.y <= 20, `streak width ${scale.y.toFixed(1)} m is thin`);
  assert.ok(scale.y <= 20 && scale.x / scale.y >= 4, 'ribbon is a dash, not a bar');
  assert.ok(scale.x >= 20 && scale.x <= 220, `streak length ${scale.x.toFixed(0)} m stays a dash`);
});

test('layer: streak alpha is bounded (0.15 … 0.28) and dies with the wind', () => {
  const { layer } = makeLayer();
  const at = (windMs) => {
    layer.apply(makeFeed({ weather: oneHourWeather({ windMs, tempC: 16.6 }) }).at(30));
    return layer.objects.windMesh.material.opacity;
  };

  const breeze = at(2);
  const fresh = at(7);
  const gale = at(30);
  for (const [name, v] of [['breeze', breeze], ['fresh', fresh], ['gale', gale]]) {
    assert.ok(v >= 0.15 && v <= 0.28, `${name} opacity ${v} inside the restrained band`);
  }
  assert.ok(fresh > breeze, 'stronger wind is slightly more present');
  assert.equal(gale, 0.28, 'the band caps — a gale never becomes a curtain');
  assert.equal(at(0), 0, 'calm air draws no streaks');
  assert.equal(layer.objects.windMesh.count, 0, 'calm air hides the instanced mesh');
});

test('layer: streak heads travel the wind vector (271° -> +x, coherent)', () => {
  const { layer } = makeLayer();
  layer.apply(makeFeed({ weather: oneHourWeather({ windMs: 7, windDeg: 271 }) }).at(30));
  const mesh = layer.objects.windMesh;

  // First tick arms the clock; the next advances every head along the bearing.
  layer.tick(1000);
  const before = Array.from(mesh.instanceMatrix.array.slice(12, 15));
  layer.tick(2000);
  const after = Array.from(mesh.instanceMatrix.array.slice(12, 15));
  assert.notDeepEqual(before, after, 'streak heads move with the wind vector');
  assert.ok(after[0] > before[0], 'a 271° wind pushes +x (west -> east)');

  // Coherent: every instance shares the same yaw, none points upstream.
  const w = layer.last.weather.wind;
  const expected = Math.atan2(-w.z / w.speed, w.x / w.speed);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  for (let i = 0; i < mesh.count; i += 1) {
    m.fromArray(mesh.instanceMatrix.array, i * 16);
    m.decompose(new THREE.Vector3(), q, new THREE.Vector3());
    const yaw = 2 * Math.atan2(q.y, q.w);
    assert.ok(Math.abs(yaw - expected) < 1e-6, `instance ${i} yaw is coherent at ${yaw}`);
  }
  assert.ok(expected < 0 && Math.abs(expected) < 0.05, 'a 271° wind points almost due east');
});

test('layer: temperature drives the fill light within the tuned band', () => {
  const { layer } = makeLayer();
  const applyTemp = (tempC) => {
    layer.apply(makeFeed({ weather: oneHourWeather({ tempC, windMs: 3 }) }).at(30));
    return { i: layer.objects.tempLight.intensity, hex: layer.objects.tempLight.color.getHex() };
  };

  const cold = applyTemp(-5);
  const warm = applyTemp(35);
  assert.ok(warm.i > cold.i, 'a warm day is a stronger fill');
  assert.ok(cold.i >= TEMP_LIGHT_MIN && warm.i <= TEMP_LIGHT_MAX,
    `fill ${cold.i}…${warm.i} stays inside ${TEMP_LIGHT_MIN}…${TEMP_LIGHT_MAX}`);
  assert.notEqual(warm.hex, cold.hex, 'the fill hue carries the temperature');
  const warmC = new THREE.Color(warm.hex);
  assert.ok(warmC.r > warmC.b, 'warm fill reads amber in linear space too');

  // Stats surface the same numbers a probe reads.
  const stats = layer.stats();
  assert.equal(stats.tempIntensity, warm.i);
  assert.equal(stats.windWidthM, 14);
  assert.equal(stats.windGeometry, 'tapered-streak');
});

test('layer: pulse ring exists only while the feed flags a pulse', () => {
  const { layer } = makeLayer();
  const origin = { lat: 40.201262, lon: 49.48127 };
  const at = END_MS - 3600_000;

  const gated = makeFeed({ quakes: [{ id: 'g', mag: 5.1, time: at, lat: origin.lat, lon: origin.lon }] });
  layer.apply(gated.at(30));
  assert.equal(layer.objects.pulseRing.visible, true);
  assert.equal(layer.stats().pulsing, 1);
  layer.tick(1000);
  layer.tick(1600);
  const s1 = layer.objects.pulseRing.scale.x;
  layer.tick(2200);
  const s2 = layer.objects.pulseRing.scale.x;
  assert.notEqual(s1, s2, 'the pulse expands over time');

  const silent = makeFeed({ quakes: [{ id: 's', mag: 3.0, time: at, lat: origin.lat, lon: origin.lon }] });
  layer.apply(silent.at(30));
  assert.equal(layer.objects.pulseRing.visible, false);
  assert.equal(layer.stats().pulsing, 0);
  assert.equal(layer.stats().quakes, 1, 'the silent marker remains on the map');
});

test('layer: markers fade with the mix and dispose clean', () => {
  const scene = new THREE.Scene();
  let mix = 100;
  const layer = createSceneTimeLayer({ scene, registry: REGISTRY, getMix: () => mix });
  layer.apply(makeFeed().at(0));
  assert.ok(layer.objects.degradedMesh.material.opacity > 0);

  mix = 0; // pure satellite: the photo keeps its own frame
  layer.tick(1000);
  assert.equal(layer.objects.degradedMesh.material.opacity, 0);
  assert.equal(layer.objects.windMesh.material.opacity, 0);
  assert.equal(layer.stats().opacityScale, 0);

  layer.dispose();
  assert.equal(scene.getObjectByName('scene-time-layer'), undefined);
  assert.equal(scene.getObjectByName('scene-time-temp-light'), undefined);
});

/* ------------------------------------------------------------ live wiring */

const livePayloadWeather = {
  current: {
    time: '2026-12-07T10:00',
    temperature_2m: 22.5,
    precipitation: 1.2,
    wind_speed_10m: 4.5,
    wind_direction_10m: 200,
  },
  current_units: { wind_speed_10m: 'm/s' },
};
const livePayloadQuakes = {
  features: [{
    id: 'live-1',
    geometry: { coordinates: [49.5, 40.3, 12] },
    properties: { mag: 3.4, time: Date.parse('2026-12-07T06:00:00Z'), place: 'test', url: null },
  }],
};

function routedFetch(calls) {
  return async (url) => {
    calls.push(String(url));
    if (String(url).includes('open-meteo')) return { ok: true, json: async () => livePayloadWeather };
    if (String(url).includes('earthquake')) return { ok: true, json: async () => livePayloadQuakes };
    return { ok: false, status: 404, json: async () => ({}) };
  };
}

test('live source: keyless fetch feeds weather + quakes; failures fall back', async () => {
  const calls = [];
  const src = createLiveSource({
    fetchImpl: routedFetch(calls),
    fallbackWeather: WEATHER,
    fallbackQuakes: SEISMIC.quakes,
    now: () => END_MS,
    minIntervalMs: 5000,
  });
  const out = await src.refresh();
  assert.equal(out.sources.weather, 'live');
  assert.equal(out.sources.seismic, 'live');
  assert.equal(out.weather.tempC, 22.5);
  assert.equal(out.weather.windMs, 4.5);
  assert.equal(out.quakes.length, 1);
  assert.equal(out.quakes[0].id, 'live-1');
  assert.equal(out.live, true);

  // Dedupe: a second call inside the window makes no new requests.
  const callsBefore = calls.length;
  const again = await src.refresh();
  assert.equal(again, out);
  assert.equal(calls.length, callsBefore);

  // Offline: every endpoint rejects -> fixture values, labelled fixture.
  const offline = createLiveSource({
    fetchImpl: async () => { throw new Error('offline'); },
    fallbackWeather: WEATHER,
    fallbackQuakes: SEISMIC.quakes,
    now: () => END_MS,
    minIntervalMs: 0,
  });
  const fb = await offline.refresh();
  assert.equal(fb.sources.weather, 'fixture');
  assert.equal(fb.sources.seismic, 'fixture');
  assert.equal(fb.live, false);
  assert.equal(fb.weather.tempC, WEATHER.hours.at(-1).tempC);
  assert.equal(fb.quakes.length, SEISMIC.quakes.length);

  // No fixture at all: an honest null reading, never a fabricated temperature.
  const bare = createLiveSource({
    fetchImpl: async () => { throw new Error('offline'); },
    fallbackWeather: null,
    fallbackQuakes: [],
    now: () => END_MS,
    minIntervalMs: 0,
  });
  const none = await bare.refresh();
  assert.equal(none.weather, null);
  assert.equal(none.sources.weather, 'fixture');
  assert.equal(none.live, false);
});

test('feed: live wiring installs a reading that decays back to the fixture', () => {
  const weatherNoLive = { meta: WEATHER.meta, hours: WEATHER.hours };
  const feed = createTimeFeed({
    assets: REGISTRY.list,
    weather: weatherNoLive,
    quakes: SEISMIC.quakes,
    workOrders: WORK_ORDERS,
  });
  const nowMs = END_MS;
  assert.equal(feed.liveAt(nowMs).weatherSource, 'fixture');

  assert.equal(feed.supplyLiveWeather({
    time: new Date(nowMs).toISOString(),
    tempC: 31.0,
    rainMm: 0.4,
    windMs: 9.2,
    windDeg: 180,
    source: 'live',
  }, { ttlMs: 60_000 }), true);

  const live = feed.liveAt(nowMs);
  assert.equal(live.weatherSource, 'live');
  assert.equal(live.weather.tempC, 31.0);
  assert.equal(live.weather.windMs, 9.2);
  assert.ok(live.tick > 0 && live.live === true);

  const stale = feed.liveAt(nowMs + 120_000);
  assert.equal(stale.weatherSource, 'fixture', 'an expired live reading is not passed off as live');
  assert.notEqual(stale.weather.tempC, 31.0);

  assert.equal(feed.supplyLiveWeather({ tempC: NaN }), false);
});

test('feed: a live quake catalogue replaces the fixture without moving the window', () => {
  const feed = makeFeed({ quakes: [] });
  const endIso = feed.stats.window.end;
  assert.equal(feed.at(30).quakes.length, 0);

  const at = timeToMs(endIso) - 3600_000;
  const added = feed.setQuakes([{ id: 'live-q', mag: 5.0, time: at, lat: 40.201262, lon: 49.48127 }]);
  assert.equal(added, 1);
  assert.equal(feed.stats.quakes, 1);
  assert.equal(feed.stats.window.end, endIso, 'the 30-day window is pinned');
  const state = feed.at(30);
  assert.equal(state.quakes.length, 1);
  assert.equal(state.quakes[0].pulse, true);
  assert.equal(feed.at(0).quakes.length, 0, 'an event cannot exist before it happened');
});

test('live refresh cadence is a slow network product, not the 1 s HUD tick', () => {
  assert.equal(LIVE_REFRESH_MS, 300000);
  assert.ok(LIVE_REFRESH_MS >= 60_000);
});

test('status colours are stable and status-keyed', () => {
  assert.equal(statusColor('degraded'), SCENE_TIME_COLORS.degraded);
  assert.equal(statusColor('nominal'), SCENE_TIME_COLORS.nominal);
  assert.equal(statusColor('nonsense'), SCENE_TIME_COLORS.watch);
  assert.equal(woColor('done'), SCENE_TIME_COLORS.woDone);
  assert.equal(woColor('in_progress'), SCENE_TIME_COLORS.woWip);
  assert.equal(woColor('open'), SCENE_TIME_COLORS.woOpen);
});
