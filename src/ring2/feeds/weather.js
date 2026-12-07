// src/ring2/feeds/weather.js — keyless Open-Meteo weather feed.
// No DOM, no three. Fixture = offline source of truth; live is best-effort.
//
// Fixture shape (public/data/weather-sangachal-30d.json):
//   { meta, hourly: { time[], tempC[], rainMm[], windMs[], windDeg[] }, live }
// Normalized reading: { time, tempC, rainMm, windMs, windDeg, source }

export const WEATHER_FIXTURE_URL = '/data/weather-sangachal-30d.json';
export const LIVE_URL =
  'https://api.open-meteo.com/v1/forecast?latitude=40.201262&longitude=49.48127' +
  '&current=temperature_2m,precipitation,wind_speed_10m,wind_direction_10m&timezone=UTC';

const KMH_TO_MS = 1 / 3.6;
const FETCH_TIMEOUT_MS = 8000;

const round = (v, n) => Math.round(v * 10 ** n) / 10 ** n;

/** m/s for a wind speed given the source unit string. */
export function windToMs(value, unit = 'km/h') {
  if (!Number.isFinite(value)) return null;
  return unit === 'km/h' ? round(value * KMH_TO_MS, 1) : round(value, 1);
}

/** Epoch ms for an ISO minute string ("2026-12-07T06:00") in UTC. */
export function timeToMs(iso) {
  if (typeof iso !== 'string' || !iso) return NaN;
  const hasZone = /(?:Z|[+-]\d\d:?\d\d)$/.test(iso);
  return Date.parse(hasZone ? iso : `${iso}Z`);
}

/**
 * Normalize an Open-Meteo payload (archive or forecast) into hourly readings.
 * Works with both the raw `{ hourly, hourly_units }` response and an already
 * normalized fixture (`{ hourly: { time, tempC, ... } }`).
 */
export function normalizeHourly(payload) {
  const h = payload?.hourly;
  if (!h || !Array.isArray(h.time)) return [];
  const unit = payload?.hourly_units?.wind_speed_10m ?? 'm/s';
  const alreadyMs = Array.isArray(h.windMs);

  const rows = [];
  for (let i = 0; i < h.time.length; i += 1) {
    const tempC = h.tempC?.[i] ?? h.temperature_2m?.[i];
    const rainMm = h.rainMm?.[i] ?? h.precipitation?.[i];
    const windDeg = h.windDeg?.[i] ?? h.wind_direction_10m?.[i];
    const windMs = alreadyMs
      ? h.windMs[i]
      : windToMs(h.wind_speed_10m?.[i], unit);
    if (tempC == null || !Number.isFinite(windMs)) continue;
    rows.push({
      time: h.time[i],
      tempC: round(tempC, 1),
      rainMm: round(rainMm ?? 0, 2),
      windMs,
      windDeg: Number.isFinite(windDeg) ? Math.round(windDeg) % 360 : 0,
    });
  }
  return rows;
}

/** Normalize a `current` block from the live endpoint. */
export function normalizeLive(payload, { url = LIVE_URL } = {}) {
  const cur = payload?.current;
  if (!cur) return null;
  const unit = payload?.current_units?.wind_speed_10m ?? 'm/s';
  const tempC = cur.tempC ?? cur.temperature_2m;
  if (!Number.isFinite(tempC)) return null;
  return {
    time: cur.time,
    tempC: round(tempC, 1),
    rainMm: round(cur.rainMm ?? cur.precipitation ?? 0, 2),
    windMs: windToMs(cur.windMs ?? cur.wind_speed_10m, unit),
    windDeg: Math.round(cur.windDeg ?? cur.wind_direction_10m ?? 0) % 360,
    source: 'live',
    url,
  };
}

/** Normalize a stored fixture (meta + hourly arrays + optional live block). */
export function fromFixture(json) {
  if (!json || typeof json !== 'object') {
    return { meta: { offline: true, reason: 'no fixture payload' }, hours: [], live: null };
  }
  const hours = normalizeHourly({ hourly: json.hourly, hourly_units: json.meta?.source_units });
  const live = json.live
    ? { ...normalizeLive({ current: json.live, current_units: json.meta?.source_units }), source: 'live' }
    : null;
  return { meta: json.meta ?? {}, hours, live };
}

/** Nearest hourly reading to an epoch-ms instant (clamped at both ends). */
export function nearestHour(hours, tMs) {
  if (!Array.isArray(hours) || hours.length === 0) return null;
  const target = Number.isFinite(tMs) ? tMs : timeToMs(hours.at(-1).time);
  // Binary search on the ISO time strings (lexicographic == chronological here).
  const targetIso = new Date(target).toISOString().slice(0, 16);
  let lo = 0;
  let hi = hours.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (hours[mid].time < targetIso) lo = mid + 1;
    else hi = mid;
  }
  const after = hours[lo];
  const before = hours[Math.max(0, lo - 1)];
  const pick =
    Math.abs(timeToMs(after.time) - target) < Math.abs(target - timeToMs(before.time)) ? after : before;
  return { ...pick, source: 'fixture' };
}

/** Load the bundled fixture (offline path). Returns an empty, labeled feed on failure. */
export async function loadFixture(url = WEATHER_FIXTURE_URL, fetchImpl = globalThis.fetch) {
  try {
    const res = await fetchImpl(url);
    if (!res?.ok) throw new Error(`fixture HTTP ${res?.status}`);
    return fromFixture(await res.json());
  } catch (err) {
    return {
      meta: { offline: true, url, reason: String(err?.message ?? err) },
      hours: [],
      live: null,
    };
  }
}

function withTimeout(fetchImpl, url, ms) {
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), ms) : null;
  const p = fetchImpl(url, ctrl ? { signal: ctrl.signal } : undefined);
  return p.finally(() => timer && clearTimeout(timer));
}

/**
 * Keyless live fetch. Never throws: on failure returns the fixture reading for
 * `now` (source 'fixture', fallback true) or null when no fixture is loaded.
 */
export async function fetchLive({
  fetchImpl = globalThis.fetch,
  fallback = null,
  now = Date.now(),
  url = LIVE_URL,
  timeoutMs = FETCH_TIMEOUT_MS,
} = {}) {
  try {
    const res = await withTimeout(fetchImpl, url, timeoutMs);
    if (!res?.ok) throw new Error(`live HTTP ${res?.status}`);
    const live = normalizeLive(await res.json(), { url });
    if (!live) throw new Error('live payload had no current block');
    return live;
  } catch (err) {
    const hours = Array.isArray(fallback) ? fallback : fallback?.hours;
    const fixture = nearestHour(hours, now);
    if (!fixture) return null;
    return {
      ...fixture,
      source: 'fixture',
      fallback: true,
      error: String(err?.message ?? err),
    };
  }
}
