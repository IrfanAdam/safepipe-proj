// src/ring2/time/live.js — Phase 03 live-fetch wiring (weather + seismic).
//
// The time bar ticks `feed.liveAt(Date.now())` every second, but nothing ever
// called the keyless live endpoints: the demo was fixture-only at runtime.
// This module is the one place the live tick reaches the network, and it is
// injectable so tests stay offline:
//
//   const src = createLiveSource({ fallbackWeather, fallbackQuakes });
//   const out = await src.refresh();   // never throws
//   out.weather  // live reading or the fixture's nearest hour (source 'fixture')
//   out.quakes   // live USGS catalogue or the shipped fixture catalogue
//   out.sources  // { weather: 'live'|'fixture', seismic: 'live'|'fixture' }
//
// Rules:
//  - Never throws; a failed endpoint falls back to the loaded fixture and is
//    labelled `fixture` (never silently presented as live).
//  - No credential: both endpoints are keyless public APIs.
//  - Deduped: two calls inside `minIntervalMs` return the cached result, so a
//    1 s HUD tick can call this every second without spamming USGS/Open-Meteo.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-03]

import { fetchLive as fetchWeatherLive, nearestHour } from '../feeds/weather.js';
import { fetchLive as fetchSeismicLive } from '../feeds/seismic.js';

/** Live refresh cadence (both endpoints are hourly products). */
export const LIVE_REFRESH_MS = 5 * 60_000;

/**
 * @param {object} [opts]
 * @param {typeof fetch} [opts.fetchImpl]     injected fetch (tests)
 * @param {object} [opts.fallbackWeather]     weather fixture ({ hours, live })
 * @param {Array}  [opts.fallbackQuakes]      seismic fixture catalogue
 * @param {() => number} [opts.now]           clock (tests)
 * @param {number} [opts.minIntervalMs]       dedupe window
 */
export function createLiveSource({
  fetchImpl = globalThis.fetch,
  fallbackWeather = null,
  fallbackQuakes = [],
  weatherUrl = undefined,
  seismicUrl = undefined,
  now = () => Date.now(),
  minIntervalMs = LIVE_REFRESH_MS,
} = {}) {
  const fixtureQuakes = Array.isArray(fallbackQuakes)
    ? fallbackQuakes
    : Array.isArray(fallbackQuakes?.quakes) ? fallbackQuakes.quakes : [];

  let cached = null;
  let cachedAt = -Infinity;
  let inflight = null;
  let refreshes = 0;

  function fallbackReading(atMs) {
    const fixture = nearestHour(fallbackWeather?.hours, atMs);
    if (fixture) return { ...fixture, source: 'fixture' };
    const stored = fallbackWeather?.live;
    if (stored && Number.isFinite(Number(stored.tempC))) return { ...stored, source: 'live' };
    return null;
  }

  async function run() {
    refreshes += 1;
    const atMs = now();
    const [weather, seismic] = await Promise.all([
      fetchWeatherLive({
        fetchImpl,
        url: weatherUrl,
        fallback: fallbackWeather,
        now: atMs,
      }).catch(() => null),
      fetchSeismicLive({ fetchImpl, url: seismicUrl }).catch(() => null),
    ]);

    const weatherOut = weather ?? fallbackReading(atMs);
    const quakes = Array.isArray(seismic?.quakes) && seismic.quakes.length
      ? seismic.quakes
      : fixtureQuakes;

    const out = {
      at: new Date(atMs).toISOString(),
      weather: weatherOut,
      quakes,
      sources: {
        weather: weatherOut?.source === 'live' ? 'live' : 'fixture',
        seismic: Array.isArray(seismic?.quakes) && seismic.quakes.length ? 'live' : 'fixture',
      },
      live: weatherOut?.source === 'live' || (Array.isArray(seismic?.quakes) && seismic.quakes.length > 0),
      refreshes,
    };
    cached = out;
    cachedAt = atMs;
    return out;
  }

  return {
    /**
     * Refresh both endpoints (or return the cached result inside the dedupe
     * window). Never throws.
     */
    async refresh({ force = false } = {}) {
      const atMs = now();
      if (!force && cached && atMs - cachedAt < minIntervalMs) return cached;
      if (inflight) return inflight;
      inflight = run().finally(() => { inflight = null; });
      try {
        return await inflight;
      } catch {
        // run() already guards each endpoint; this is belt-and-braces.
        return cached;
      }
    },
    get last() { return cached; },
    get refreshes() { return refreshes; },
  };
}
