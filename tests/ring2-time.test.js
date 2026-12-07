// tests/ring2-time.test.js — Phase 03 time feed + weather/seismic feeds.
// Pure logic only (no DOM, no three, no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  normalizeHourly,
  normalizeLive,
  fromFixture as weatherFromFixture,
  nearestHour,
  fetchLive as fetchWeatherLive,
  timeToMs,
} from '../src/ring2/feeds/weather.js';
import {
  fromFixture as seismicFromFixture,
  normalizeFeature,
  riskPulse,
  gateQuakes,
  haversineKm,
  pulseActive,
  ORIGIN,
  fetchLive as fetchSeismicLive,
} from '../src/ring2/feeds/seismic.js';
import {
  createTimeFeed,
  mulberry32,
  hashSeed,
  resolveTime,
  DAY_MS,
} from '../src/ring2/time/feed.js';
import { WORK_ORDERS, WORK_ORDER_META } from '../src/ring2/time/work-orders.js';

const readJson = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const weatherJson = readJson('../public/data/weather-sangachal-30d.json');
const usgsJson = readJson('../public/data/usgs-sangachal-30d.json');
const massing = readJson('../public/data/sangachal-massing.json');

const WEATHER = weatherFromFixture(weatherJson);
const SEISMIC = seismicFromFixture(usgsJson);

// Real Phase 02 asset keys, taken from the massing sweep (first tanks/buildings).
const ASSETS = [
  ...massing.tanks.slice(0, 3).map(t => ({
    key: `osm:tank:${t.id}`,
    id: String(t.id),
    cls: 'tank',
    name: `OSM tank ${t.id}`,
    source: 'osm',
    osmId: t.id,
  })),
  ...massing.buildings.slice(0, 2).map(b => ({
    key: `osm:building:${b.id}`,
    id: String(b.id),
    cls: 'building',
    name: `OSM building ${b.id}`,
    source: 'osm',
    osmId: b.id,
  })),
];

const buildFeed = (seed = 'gate-seed') =>
  createTimeFeed({ assets: ASSETS, weather: WEATHER, quakes: SEISMIC.quakes, workOrders: WORK_ORDERS, seed });

test('mulberry32: same seed repeats, different seeds diverge', () => {
  const draw = seed => {
    const r = mulberry32(hashSeed(String(seed)));
    return [r(), r(), r(), r()];
  };
  assert.deepEqual(draw('alpha'), draw('alpha'));
  assert.notDeepEqual(draw('alpha'), draw('beta'));
  assert.ok(hashSeed('alpha') !== hashSeed('beta'));
});

test('same seed + same t is deep-equal; different seed differs', () => {
  const a = buildFeed('deterministic-1');
  const b = buildFeed('deterministic-1');
  assert.deepEqual(a.at(0), b.at(0));
  assert.deepEqual(a.at(12.5), b.at(12.5));
  assert.deepEqual(a.at(new Date(a.stats.window.start)), b.at(0));

  const c = buildFeed('deterministic-2');
  assert.notDeepEqual(a.at(12.5).infra, c.at(12.5).infra);
  assert.notDeepEqual(a.at(12.5).workOrders, c.at(12.5).workOrders);
});

test('history clamps to 30 days across all accepted t forms', () => {
  const feed = buildFeed();
  assert.equal(feed.historyDays, 30);
  assert.equal(feed.stats.historyDays, 30);

  const start = timeToMs(feed.stats.window.start);
  const end = timeToMs(feed.stats.window.end);
  assert.equal(end - start, 30 * DAY_MS);

  assert.equal(feed.at(-5).t, feed.at(0).t, 'negative day offset clamps to start');
  assert.equal(feed.at(99).t, feed.at(30).t, 'beyond-window offset clamps to end');
  assert.equal(feed.at(start - 5 * DAY_MS).t, feed.at(0).t, 'early epoch clamps');
  assert.equal(feed.at(end + 5 * DAY_MS).t, feed.at(30).t, 'late epoch clamps');
  assert.equal(feed.at('2020-01-01').t, feed.at(0).t, 'old ISO clamps');

  const mid = feed.at(15);
  assert.equal(timeToMs(mid.t), start + 15 * DAY_MS);
  assert.equal(resolveTime(30, start).day, 30);
});

test('weather maps to the nearest fixture hour with m/s wind', () => {
  const feed = buildFeed();
  const hour = WEATHER.hours[10];
  const state = feed.at(timeToMs(hour.time));
  assert.equal(state.weather.time, hour.time);
  assert.equal(state.weather.tempC, weatherJson.hourly.tempC[10]);
  assert.equal(state.weather.rainMm, weatherJson.hourly.rainMm[10]);
  assert.equal(state.weather.windMs, weatherJson.hourly.windMs[10]);
  assert.equal(state.weather.windDeg, weatherJson.hourly.windDeg[10]);

  // 36 km/h in the source payload must normalize to 10 m/s.
  const raw = normalizeHourly({
    hourly_units: { wind_speed_10m: 'km/h' },
    hourly: {
      time: ['2026-12-01T00:00'],
      temperature_2m: [12.3],
      precipitation: [1.4],
      wind_speed_10m: [36],
      wind_direction_10m: [95],
    },
  });
  assert.equal(raw.length, 1);
  assert.equal(raw[0].windMs, 10);
  assert.equal(raw[0].windDeg, 95);

  const live = normalizeLive({
    current_units: { wind_speed_10m: 'km/h' },
    current: { time: '2026-12-07T06:30', temperature_2m: 6.8, precipitation: 0, wind_speed_10m: 12.8, wind_direction_10m: 10 },
  });
  assert.equal(live.source, 'live');
  assert.equal(live.windMs, 3.6);

  // Nearest-hour lookup is bounded at both ends.
  assert.equal(nearestHour(WEATHER.hours, -Infinity).time, WEATHER.hours.at(-1).time);
  assert.ok(nearestHour([], 0) === null);
});

test('quake pulse fires only above threshold (SYNTHETIC fixture)', () => {
  // SYNTHETIC events — constructed for the gate test, not observed data.
  const startish = Date.parse('2026-11-17T00:00:00Z');
  const synthetic = [
    { id: 'syn-near-strong', mag: 4.6, time: startish, lat: 40.5, lon: 49.48127, depthKm: 10, place: 'SYNTHETIC near strong' },
    { id: 'syn-near-weak', mag: 4.4, time: startish, lat: 40.5, lon: 49.48127, depthKm: 10, place: 'SYNTHETIC near weak' },
    { id: 'syn-far-strong', mag: 5.2, time: startish, lat: 43.0, lon: 49.48127, depthKm: 10, place: 'SYNTHETIC far strong' },
  ];
  const nearKm = haversineKm(ORIGIN, synthetic[0]);
  assert.ok(nearKm > 30 && nearKm < 40, `near synthetic should be ~33 km, got ${nearKm}`);
  assert.ok(haversineKm(ORIGIN, synthetic[2]) > 300);

  assert.equal(riskPulse(synthetic[0]), true);
  assert.equal(riskPulse(synthetic[1]), false, 'below magnitude -> silent');
  assert.equal(riskPulse(synthetic[2]), false, 'outside radius -> silent');

  const feed = createTimeFeed({ assets: ASSETS, weather: WEATHER, quakes: synthetic, workOrders: [], seed: 'quake-seed' });
  const day = (startish - timeToMs(feed.stats.window.start)) / DAY_MS;
  const pulses = Object.fromEntries(feed.at(day).quakes.map(q => [q.id, q.pulse]));
  assert.equal(pulses['syn-near-strong'], true);
  assert.equal(pulses['syn-near-weak'], false);
  assert.equal(pulses['syn-far-strong'], false);

  // Pulse is transient, not a permanent alarm.
  assert.equal(pulseActive(synthetic[0], startish + 23 * 3_600_000), true);
  assert.equal(pulseActive(synthetic[0], startish + 25 * 3_600_000), false);

  const gated = gateQuakes(synthetic);
  assert.deepEqual(gated.map(q => q.pulse), [true, false, false]);
});

test('work orders: 16 fixture WOs, every assetKey real and non-empty', () => {
  assert.equal(WORK_ORDER_META.count, WORK_ORDERS.length);
  assert.ok(WORK_ORDERS.length >= 12 && WORK_ORDERS.length <= 20);
  const known = new Set([
    ...massing.tanks.map(t => `osm:tank:${t.id}`),
    ...massing.buildings.map(b => `osm:building:${b.id}`),
  ]);
  for (const wo of WORK_ORDERS) {
    assert.match(wo.assetKey, /^osm:(tank|building):\d+$/, `${wo.id} asset key shape`);
    assert.ok(known.has(wo.assetKey), `${wo.id} asset ${wo.assetKey} exists in Phase 02 massing`);
  }
  assert.equal(new Set(WORK_ORDERS.map(w => w.assetKey)).size, WORK_ORDERS.length, 'asset keys unique');

  const feed = buildFeed();
  const atStart = feed.at(0).workOrders;
  const atEnd = feed.at(30).workOrders;
  assert.equal(atStart.length, WORK_ORDERS.length);
  for (const wo of atEnd) {
    assert.ok(wo.assetKey, `${wo.id} carries assetKey at t=30`);
    assert.ok(['open', 'in_progress', 'done'].includes(wo.status));
    assert.ok(wo.due && !Number.isNaN(Date.parse(wo.due)));
  }
  const doneCount = list => list.filter(w => w.status === 'done').length;
  assert.ok(doneCount(atEnd) > doneCount(atStart), 'work progresses across the window');
  assert.ok(atEnd.some(w => w.status === 'in_progress'));
  assert.ok(atEnd.some(w => w.status === 'open'));
});

test('liveAt advances a monotonic tick and uses live weather when supplied', () => {
  const feed = buildFeed('live-seed');
  const t0 = timeToMs(feed.stats.window.end);
  const first = feed.liveAt(t0);
  const second = feed.liveAt(t0 - 60_000); // clock skew backwards
  assert.equal(first.tick, 1);
  assert.equal(second.tick, 2);
  assert.ok(Date.parse(second.t) >= Date.parse(first.t), 't never goes backwards');

  const liveWeather = { time: '2026-12-07T06:30', tempC: 9.9, rainMm: 0.4, windMs: 4.2, windDeg: 180, source: 'live' };
  const third = feed.liveAt(t0, liveWeather);
  assert.equal(third.tick, 3);
  assert.equal(third.weatherSource, 'live');
  assert.equal(third.weather.tempC, 9.9);
  assert.equal(third.weather.url, undefined);

  // The stored live block is fresh at the window end, so it wins over the
  // fixture hour; ten days later it is stale and the fixture hour is used.
  assert.equal(feed.liveAt(t0).weatherSource, 'live');
  assert.equal(feed.liveAt(t0 + 10 * DAY_MS).weatherSource, 'fixture');
});

test('offline: weather fetchLive falls back to the fixture, never invents', async () => {
  const now = timeToMs(WEATHER.hours[100].time);
  const fallback = await fetchWeatherLive({
    fetchImpl: async () => {
      throw new Error('offline');
    },
    fallback: WEATHER.hours,
    now,
  });
  assert.equal(fallback.source, 'fixture');
  assert.equal(fallback.fallback, true);
  assert.equal(fallback.tempC, WEATHER.hours[100].tempC);
  assert.match(fallback.error, /offline/);

  const none = await fetchWeatherLive({
    fetchImpl: async () => {
      throw new Error('offline');
    },
    fallback: null,
    now,
  });
  assert.equal(none, null);

  let requested = null;
  const live = await fetchWeatherLive({
    fetchImpl: async url => {
      requested = url;
      return {
        ok: true,
        json: async () => ({
          current_units: { wind_speed_10m: 'km/h' },
          current: { time: '2026-12-07T06:30', temperature_2m: 7.1, precipitation: 0, wind_speed_10m: 18, wind_direction_10m: 45 },
        }),
      };
    },
    now,
  });
  assert.equal(live.source, 'live');
  assert.equal(live.windMs, 5);
  assert.match(requested, /^https:\/\/api\.open-meteo\.com\/v1\/forecast/);
  assert.ok(!/key=/i.test(requested), 'live weather is keyless');

  // Seismic offline is null, not a fabricated event.
  const quakeOffline = await fetchSeismicLive({
    fetchImpl: async () => {
      throw new Error('offline');
    },
  });
  assert.equal(quakeOffline, null);
});

test('fixtures carry honest provenance and real fetched values', () => {
  assert.match(weatherJson.meta.license, /CC BY 4\.0/);
  assert.match(weatherJson.meta.attribution, /Open-Meteo/);
  assert.match(weatherJson.meta.model_grid_note, /not a terminal sensor/);
  assert.match(weatherJson.meta.url, /^https:\/\/archive-api\.open-meteo\.com\/v1\/archive/);
  assert.ok(weatherJson.meta.fetched);

  assert.equal(weatherJson.hourly.time.length, 720);
  for (const k of ['tempC', 'rainMm', 'windMs', 'windDeg']) {
    assert.equal(weatherJson.hourly[k].length, 720, `${k} array aligned`);
    assert.ok(weatherJson.hourly[k].every(Number.isFinite), `${k} all finite`);
  }
  assert.equal(WEATHER.hours.length, 720);
  assert.equal(WEATHER.live.source, 'live');

  assert.match(usgsJson.meta.license, /Public domain/i);
  assert.match(usgsJson.meta.attribution, /Geological Survey/);
  assert.equal(usgsJson.meta.count, usgsJson.features.length);
  assert.deepEqual(SEISMIC.quakes, usgsJson.features.map(normalizeFeature));
  for (const q of SEISMIC.quakes) {
    assert.match(q.id, /^\w+$/);
    assert.ok(Number.isFinite(q.mag) && Number.isFinite(q.time));
    assert.ok(Number.isFinite(q.lat) && Number.isFinite(q.lon));
  }
});

test('infra state is bounded and every entry carries its asset key', () => {
  const feed = buildFeed();
  for (const day of [0, 7, 15, 22, 30]) {
    const state = feed.at(day);
    assert.equal(state.infra.length, ASSETS.length);
    for (const entry of state.infra) {
      assert.ok(entry.assetKey, 'assetKey non-empty');
      assert.ok(entry.state >= 0 && entry.state <= 1, 'state is a 0..1 level');
      assert.ok(['nominal', 'watch', 'degraded'].includes(entry.status));
    }
    assert.ok(state.weather && Number.isFinite(state.weather.tempC));
  }
});
