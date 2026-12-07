// src/ring2/feeds/seismic.js — keyless USGS FDSN seismic feed + risk gate.
// No DOM, no three. Fixture = honest 30-day catalogue; an empty catalogue is
// a valid answer (no invented quakes). Pulse fires only above the risk gate.
//
// Normalized quake: { id, mag, time, lat, lon, depthKm, place, url }

export const SEISMIC_FIXTURE_URL = '/data/usgs-sangachal-30d.json';
export const USGS_URL =
  'https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson' +
  '&starttime=2026-11-07&endtime=2026-12-07&latitude=40.201262&longitude=49.48127' +
  '&maxradiuskm=300&minmagnitude=2.5';

/** Field origin = the twin site pin (Open-Meteo/feed coordinate). */
export const ORIGIN = Object.freeze({ lat: 40.201262, lon: 49.48127 });

/** Risk gate defaults: M4.5+ within 150 km of the site. */
export const RISK = Object.freeze({
  minMag: 4.5,
  maxRadiusKm: 150,
  pulseWindowHours: 24,
});

const FETCH_TIMEOUT_MS = 8000;
const EARTH_R_KM = 6371.0088;
const rad = d => (d * Math.PI) / 180;

/** Great-circle distance in km between two {lat, lon} points. */
export function haversineKm(a, b) {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_R_KM * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Normalize one USGS GeoJSON feature; null when it has no usable position. */
export function normalizeFeature(feature) {
  const geom = feature?.geometry;
  const p = feature?.properties ?? {};
  const coords = geom?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) return null;
  const [lon, lat, depth] = coords.map(Number);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return {
    id: String(feature.id ?? p.code ?? `${lat},${lon},${p.time}`),
    mag: Number.isFinite(Number(p.mag)) ? Number(p.mag) : null,
    time: Number.isFinite(Number(p.time)) ? Number(p.time) : null,
    lat,
    lon,
    depthKm: Number.isFinite(depth) ? depth : null,
    place: p.place ?? null,
    url: p.url ?? null,
  };
}

/** Normalize a stored fixture (FeatureCollection + meta). */
export function fromFixture(json) {
  const features = Array.isArray(json?.features) ? json.features : Array.isArray(json) ? json : [];
  const quakes = features.map(normalizeFeature).filter(Boolean);
  return { meta: json?.meta ?? {}, quakes };
}

/** Load the bundled fixture (offline path). Failure = empty catalogue, labeled. */
export async function loadFixture(url = SEISMIC_FIXTURE_URL, fetchImpl = globalThis.fetch) {
  try {
    const res = await fetchImpl(url);
    if (!res?.ok) throw new Error(`fixture HTTP ${res?.status}`);
    return fromFixture(await res.json());
  } catch (err) {
    return {
      meta: { offline: true, url, reason: String(err?.message ?? err) },
      quakes: [],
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
 * Keyless live USGS fetch. Never throws and never fabricates: on failure it
 * returns null so the caller can keep using the fixture catalogue.
 */
export async function fetchLive({
  fetchImpl = globalThis.fetch,
  url = USGS_URL,
  timeoutMs = FETCH_TIMEOUT_MS,
} = {}) {
  try {
    const res = await withTimeout(fetchImpl, url, timeoutMs);
    if (!res?.ok) throw new Error(`live HTTP ${res?.status}`);
    const body = await res.json();
    if (!Array.isArray(body?.features)) throw new Error('live payload had no features');
    const feed = fromFixture(body);
    return { ...feed, meta: { ...(body.meta ?? {}), url, live: true } };
  } catch {
    return null;
  }
}

/** Risk gate: true only above magnitude AND inside radius. Below stays silent. */
export function riskPulse(quake, { origin = ORIGIN, minMag = RISK.minMag, maxRadiusKm = RISK.maxRadiusKm } = {}) {
  if (!quake || !Number.isFinite(quake.mag)) return false;
  const distanceKm = haversineKm(origin, quake);
  return quake.mag >= minMag && distanceKm <= maxRadiusKm;
}

/** Attach distance + pulse to every quake. */
export function gateQuakes(quakes, opts = {}) {
  const origin = opts.origin ?? ORIGIN;
  return (quakes ?? []).map(q => {
    const distanceKm = Number.isFinite(q.lat) ? haversineKm(origin, q) : null;
    return { ...q, distanceKm, pulse: riskPulse(q, { ...opts, origin }) };
  });
}

/** Pulse is transient: gated AND within `pulseWindowHours` of the event. */
export function pulseActive(q, tMs, opts = {}) {
  const windowH = opts.pulseWindowHours ?? RISK.pulseWindowHours;
  if (!Number.isFinite(q?.time) || !Number.isFinite(tMs)) return false;
  return riskPulse(q, opts) && tMs - q.time <= windowH * 3600_000;
}
