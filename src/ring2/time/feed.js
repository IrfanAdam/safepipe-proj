// src/ring2/time/feed.js — deterministic 30-day time feed (Phase 03).
// No DOM, no three. One call moves infrastructure + weather + work orders +
// quakes together; the same seed and t always produce a deep-equal state.
//
// createTimeFeed({ assets, weather, quakes, workOrders, seed })
//   -> { at(t), liveAt(now), historyDays: 30, stats }
//
// t accepts a Date, an epoch (ms or seconds), an ISO string, or a day offset
// 0..30 where 0 = window start (30 days ago) and 30 = window end (now).
// Out-of-range values clamp to the 30-day window.

import { nearestHour, timeToMs } from '../feeds/weather.js';
import { gateQuakes, pulseActive, RISK } from '../feeds/seismic.js';

export const DAY_MS = 86_400_000;
export const HISTORY_DAYS = 30;

// ---------- seeded PRNG (mulberry32) ----------

/** FNV-1a 32-bit hash of a seed/salt pair. */
export function hashSeed(value) {
  const s = String(value);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32 PRNG: same 32-bit seed -> same 0..1 stream. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v, n) => Math.round(v * 10 ** n) / 10 ** n;

/** Epoch ms from Date | ISO string | epoch ms/s. NaN when unusable. */
function toMs(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'string') return timeToMs(value);
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value > 1e12) return value; // epoch ms
    if (value > 1e9) return value * 1000; // epoch seconds
  }
  return NaN;
}

/** Resolve any accepted t into { day, ms } clamped to the 30-day window. */
export function resolveTime(value, startMs, endMs = startMs + HISTORY_DAYS * DAY_MS) {
  let day = null;
  if (typeof value === 'number' && Number.isFinite(value) && Math.abs(value) < 1e9) {
    day = value; // explicit day offset (clamped below)
  } else {
    const ms = toMs(value);
    if (Number.isFinite(ms)) day = (ms - startMs) / DAY_MS;
  }
  if (day == null || !Number.isFinite(day)) day = HISTORY_DAYS;
  day = clamp(day, 0, HISTORY_DAYS);
  return { day, ms: startMs + day * DAY_MS };
}

function assetList(input) {
  if (Array.isArray(input)) return input;
  if (Array.isArray(input?.list)) return input.list;
  return [];
}

function assetKeyOf(record) {
  if (record?.key) return record.key;
  if (record?.osmId != null && record?.cls) return `osm:${record.cls}:${record.osmId}`;
  return null;
}

/** Deterministic infra state for one asset at a day offset. */
function infraAt(asset, day, seed) {
  const rnd = mulberry32(hashSeed(`${seed}|infra|${asset.key}`));
  const phase = rnd() * Math.PI * 2;
  const base = 0.52 + 0.3 * rnd();
  const slow = 0.11 * Math.sin(day * 0.21 + phase * 1.7);
  const fast = 0.07 * Math.sin(day * 0.63 + phase);
  const state = round(clamp(base + slow + fast, 0, 1), 3);
  const status = state >= 0.78 ? 'nominal' : state >= 0.5 ? 'watch' : 'degraded';
  return {
    assetKey: asset.key,
    name: asset.name ?? asset.key,
    cls: asset.cls ?? 'structure',
    state,
    status,
  };
}

/** Deterministic WO status/progress from its fixture schedule + seed jitter. */
function workOrderAt(wo, day, startMs, seed) {
  const rnd = mulberry32(hashSeed(`${seed}|wo|${wo.id}`));
  const jitter = (rnd() * 2 - 1) * 0.7;
  const openDay = wo.openDay + jitter;
  const doneDay = Math.max(openDay + 0.5, wo.doneDay + jitter * 0.8);
  const status = day < openDay ? 'open' : day < doneDay ? 'in_progress' : 'done';
  const progress =
    status === 'open' ? 0 : status === 'done' ? 1 : round((day - openDay) / (doneDay - openDay), 3);
  return {
    id: wo.id,
    assetKey: wo.assetKey,
    title: wo.title,
    kind: wo.kind,
    priority: wo.priority,
    status,
    progress,
    openDay: round(openDay, 2),
    due: new Date(startMs + wo.dueDay * DAY_MS).toISOString(),
    dueDay: wo.dueDay,
    fixture: true,
  };
}

/**
 * @param {object} opts
 * @param {Array|{list:Array}} opts.assets  asset records (contract shape)
 * @param {object} opts.weather             weather feed from feeds/weather
 * @param {Array|{quakes:Array}} opts.quakes normalized quakes
 * @param {Array} opts.workOrders           fixture entries from time/work-orders
 * @param {string|number} opts.seed
 */
export function createTimeFeed({
  assets = [],
  weather = null,
  quakes = [],
  workOrders = [],
  seed = 'sangachal-03',
  liveMaxAgeHours = 3,
} = {}) {
  const hours = Array.isArray(weather?.hours) ? weather.hours : [];
  const quakeList = Array.isArray(quakes) ? quakes : Array.isArray(quakes?.quakes) ? quakes.quakes : [];
  /** Replaceable catalogue: the live USGS fetch swaps it without rebuilding
   * the feed (the bar's slider and window bounds stay pinned). A replacement
   * is the live catalogue ONLY when the caller got one; empty means empty. */
  let quakePool = quakeList;
  /** Live weather supplied by the network path (time/live.js), with a TTL so
   * a stale reading decays back to the fixture instead of posing as live. */
  let suppliedWeather = null;
  let suppliedUntil = -Infinity;
  const woList = Array.isArray(workOrders) ? workOrders : [];

  let endMs = NaN;
  if (weather?.meta?.window?.end) endMs = timeToMs(weather.meta.window.end);
  if (!Number.isFinite(endMs) && hours.length) endMs = timeToMs(hours.at(-1).time);
  if (!Number.isFinite(endMs)) endMs = Date.now();
  const startMs = endMs - HISTORY_DAYS * DAY_MS;

  let assetsIn = assetList(assets);
  let infraDerivedFromWOs = false;
  if (assetsIn.length === 0 && woList.length) {
    // No registry supplied: build honest stubs from the WO asset keys so the
    // timeline still moves something. Names stay keys — nothing is invented.
    const seen = new Set();
    assetsIn = [];
    for (const wo of woList) {
      if (!wo?.assetKey || seen.has(wo.assetKey)) continue;
      seen.add(wo.assetKey);
      const [, cls] = wo.assetKey.split(':');
      assetsIn.push({ key: wo.assetKey, name: wo.assetKey, cls: cls ?? 'structure' });
    }
    infraDerivedFromWOs = true;
  }

  const infraAssets = assetsIn
    .map(record => {
      const key = assetKeyOf(record);
      return key ? { key, name: record.name, cls: record.cls, source: record.source } : null;
    })
    .filter(Boolean);

  function quakesAt(ms) {
    return gateQuakes(quakePool)
      .filter(q => Number.isFinite(q.time) && q.time <= ms)
      .map(q => ({ ...q, pulse: pulseActive(q, ms, { pulseWindowHours: RISK.pulseWindowHours }) }));
  }

  /**
   * Swap the seismic catalogue (live fetch). Returns the new size; the
   * 30-day window and every other layer stay untouched.
   */
  function setQuakes(list) {
    quakePool = Array.isArray(list) ? list : Array.isArray(list?.quakes) ? list.quakes : [];
    stats.quakes = quakePool.length;
    return quakePool.length;
  }

  /**
   * Install a live weather reading fetched by time/live.js. It is used by
   * liveAt() while younger than `ttlMs`, then decays to the fixture reading.
   * Returns true when the reading was accepted.
   */
  function supplyLiveWeather(reading, { ttlMs = liveMaxAgeHours * 3_600_000 } = {}) {
    if (!reading || !Number.isFinite(Number(reading.tempC))) {
      suppliedWeather = null;
      suppliedUntil = -Infinity;
      return false;
    }
    const atMs = toMs(reading.time);
    suppliedWeather = { ...reading, source: 'live' };
    suppliedUntil = (Number.isFinite(atMs) ? atMs : Date.now()) + (Number.isFinite(ttlMs) ? ttlMs : 0);
    return true;
  }

  function weatherAt(ms) {
    return nearestHour(hours, ms);
  }

  /** Deterministic state at t. */
  function at(t) {
    const { day, ms } = resolveTime(t, startMs, endMs);
    return {
      t: new Date(ms).toISOString(),
      infra: infraAssets.map(a => infraAt(a, day, seed)),
      weather: weatherAt(ms),
      workOrders: woList.map(wo => workOrderAt(wo, day, startMs, seed)),
      quakes: quakesAt(ms),
    };
  }

  let tick = 0;
  let lastMs = -Infinity;

  /**
   * Live state: monotonic tick + monotonic timestamp. Uses `liveWeather` when
   * supplied, else the fixture's stored live block while it is fresh, else the
   * nearest fixture hour. Never invents a reading.
   */
  function liveAt(now = Date.now(), liveWeather = null) {
    const requested = toMs(now);
    const nowMs = Number.isFinite(requested) ? requested : Date.now();
    tick += 1;
    lastMs = Math.max(lastMs, nowMs);

    const base = at(lastMs);
    let chosen = base.weather;
    let weatherSource = chosen?.source ?? 'none';

    const supplied = liveWeather && Number.isFinite(liveWeather.tempC) ? liveWeather : null;
    const stored = weather?.live && Number.isFinite(weather.live.tempC) ? weather.live : null;
    const storedAgeH = stored ? Math.abs(lastMs - (timeToMs(stored.time) || lastMs)) / 3_600_000 : Infinity;
    const fresh = suppliedWeather && lastMs <= suppliedUntil ? suppliedWeather : null;

    if (supplied || fresh || (stored && storedAgeH <= liveMaxAgeHours)) {
      const live = supplied ?? fresh ?? stored;
      chosen = {
        time: live.time,
        tempC: live.tempC,
        rainMm: live.rainMm,
        windMs: live.windMs,
        windDeg: live.windDeg,
        source: 'live',
        url: live.url,
      };
      weatherSource = 'live';
    }

    return {
      t: new Date(lastMs).toISOString(),
      infra: base.infra,
      weather: chosen,
      workOrders: base.workOrders,
      quakes: quakesAt(lastMs),
      live: true,
      tick,
      weatherSource,
    };
  }

  const stats = {
    seed: String(seed),
    historyDays: HISTORY_DAYS,
    assets: infraAssets.length,
    infraDerivedFromWOs,
    workOrders: woList.length,
    weatherHours: hours.length,
    quakes: quakeList.length,
    window: { start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString() },
    thresholds: { minMag: RISK.minMag, maxRadiusKm: RISK.maxRadiusKm, pulseWindowHours: RISK.pulseWindowHours },
  };

  return { at, liveAt, setQuakes, supplyLiveWeather, historyDays: HISTORY_DAYS, stats };
}
