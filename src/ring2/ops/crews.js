// src/ring2/ops/crews.js — modelled field crews (fixture, not real people).
//
// Task 28. Three clearly-labelled crews check in at the 16 deterministic WO
// fixtures. There is NO personal data here: ids are crew-a/b/c, names are
// "Crew A/B/C", and every row says FIXTURE / MODELED. A crew dot sits at the
// work order of its last reported ping — never on a drawn route: the ops layer
// draws no station-to-station line, because people do not walk perfect
// diagonals. The same seed and the same millisecond produce the same station,
// heading and ping age on the map and in the twin.
//
// Ping model: a crew posts a position ping every `pingEveryMs`. The age of
// that ping is `now - lastPing`, so it visibly ages between pings; a crew is
// STALE once the age passes `staleAfterMs`. Crew C deliberately pings on a
// long cadence, so its staleness is obvious at a glance.
//
// Pure: no DOM, no three.js.

import {
  cachedRoadRoute,
  routeCacheStats,
  routeCacheHitStats,
  resetRouteCacheStats,
  ROUTE_CACHE_LIMIT,
} from './road-graph.js';

export const CREW_SEED = 0x5a17e05;
export const CREW_DEFAULT_DWELL_MS = 45_000;
export const CREW_STALE_AFTER_MS = 120_000;

/** Settled-site zoom band where OSM crew routing is allowed to run. */
export const CREW_ROUTE_ZOOM_MIN = 12.9;
export const CREW_ROUTE_ZOOM_MAX = 13.2;

/**
 * Owner gate: crew road routing (and therefore any Dijkstra / route-cache
 * work) is a site-scale-only animation. Call sites that can observe map zoom
 * MUST pass `{ active, zoom }`; out-of-band or explicit-inactive frames hold
 * the station and never touch the route cache. The site-only twin ops layer
 * constructs no route work during the country→handoff scroll, so an omitted
 * signal preserves the existing deterministic site output.
 */
export function crewRouteAllowed(opts = {}) {
  const active = opts.active ?? opts.opsActive ?? opts.siteActive;
  if (active === false) return false;
  if (active === true) return true;
  const zoom = Number(opts.zoom ?? opts.cameraZoom);
  if (Number.isFinite(zoom)) return zoom >= CREW_ROUTE_ZOOM_MIN && zoom <= CREW_ROUTE_ZOOM_MAX;
  return true;
}

/** Fixture crews. Route = WO ids in scheduled order. */
export const CREWS = Object.freeze([
  {
    id: 'crew-a',
    label: 'Crew A',
    modeled: true,
    route: ['wo-03-001', 'wo-03-002', 'wo-03-005', 'wo-03-007', 'wo-03-009', 'wo-03-012'],
    speedMps: 3.4,
    pingEveryMs: 8_000,
    staleAfterMs: CREW_STALE_AFTER_MS,
  },
  {
    id: 'crew-b',
    label: 'Crew B',
    modeled: true,
    route: ['wo-03-003', 'wo-03-004', 'wo-03-006', 'wo-03-008', 'wo-03-011', 'wo-03-014'],
    speedMps: 2.7,
    pingEveryMs: 25_000,
    staleAfterMs: CREW_STALE_AFTER_MS,
  },
  {
    id: 'crew-c',
    label: 'Crew C',
    modeled: true,
    route: ['wo-03-010', 'wo-03-013', 'wo-03-015', 'wo-03-016'],
    speedMps: 1.6,
    pingEveryMs: 900_000,
    staleAfterMs: CREW_STALE_AFTER_MS,
  },
]);

/** Deterministic mulberry32 PRNG (same algorithm as the time feed). */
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

/** Seeded per-crew phase/speed jitter, built once from CREW_SEED. */
export const CREW_JITTER = Object.freeze((() => {
  const next = mulberry32(CREW_SEED);
  const out = {};
  for (const crew of CREWS) {
    out[crew.id] = {
      phaseMs: Math.round(next() * 120_000),
      speedScale: 0.9 + next() * 0.2,
      pingPhaseMs: Math.round(next() * crew.pingEveryMs),
    };
  }
  return out;
})());

const D2R = Math.PI / 180;

/* ---------------- route memo (perf) --------------------------------------
 * The road polyline for one leg (crew, leg index, graph, bounds) is a pure
 * function of its inputs, but the layer asks for it on EVERY refresh/frame:
 * the inline Dijkstra used to re-run ~60x/s per crew, re-scanning every node
 * for the nearest snap and walking the whole adjacency. Nothing about it
 * changes between frames — only the interpolated point along the polyline
 * does. So the polyline + per-segment lengths are computed once per leg and
 * memoised in road-graph.js (`cachedRoadRoute`), SHARED with the twin layer
 * so both surfaces pay one Dijkstra per leg per graph.
 *
 * Memory is bounded there: the key carries the graph identity (a rebuilt
 * graph misses every leg, so a route can never survive a reload) and the
 * memo is LRU-capped at ROUTE_CACHE_LIMIT legs. Unroutable legs memoise
 * their failure too, so a snapped miss cannot re-run Dijkstra every frame.
 * ---------------------------------------------------------------------- */

/** Route-memo counters (tests + the perf harness). `computations` is the
 * Dijkstra runs the shared memo actually paid; `hits` is frames served from
 * it — both delegating views of road-graph's counters, never a second memo. */
export function _routeCacheStats() {
  const { dijkstraRuns } = routeCacheStats();
  const { hits, misses } = routeCacheHitStats();
  return {
    computations: dijkstraRuns,
    hits,
    misses,
    maxLegs: ROUTE_CACHE_LIMIT,
  };
}

/** Test hook: drop every memo + counter (graph reloads drop theirs on their own). */
export function _resetRouteCacheForTest() {
  resetRouteCacheStats();
}

/**
 * Station at time t (epoch ms). When a roadGraph + assetBounds are supplied
 * the crew interpolates along the footpath/service-road network between
 * consecutive WO stations (the same OSM graph already used for crew→asset
 * shuttles), clamped to the asset supply area; otherwise it holds the station
 * with a dwell so no diagonal is ever implied.
 * Returns { x, z, moving, headingDeg, legIndex, progress, stationId }.
 */
export function crewPositionAt(crew, stations, tMs, opts = {}) {
  if (!crew || !Array.isArray(stations) || stations.length === 0) {
    throw new Error('crewPositionAt: crew + stations required');
  }
  const jitter = CREW_JITTER[crew.id] ?? { phaseMs: 0 };
  const time = Number.isFinite(Number(tMs)) ? Number(tMs) : Date.now();
  const count = stations.length;
  const cycle = CREW_DEFAULT_DWELL_MS * count;
  const phase = ((time + jitter.phaseMs) % cycle + cycle) % cycle;
  const index = Math.min(count - 1, Math.floor(phase / CREW_DEFAULT_DWELL_MS));
  const station = stations[index];
  const prev = stations[(index - 1 + count) % count];
  const base = {
    x: station.x,
    z: station.z,
    moving: false,
    headingDeg: headingFor(station.x - prev.x, station.z - prev.z),
    legIndex: index,
    progress: count > 1 ? index / (count - 1) : 0,
    stationId: station.id ?? null,
  };
  // OSM road extension: when a routable graph is passed (e.g. from
  // road-graph.js ensureRoadGraph), interpolate along footpath/service roads
  // for both crew→asset shuttles and idle crew↔crew wander, bounded.
  const graph = opts?.roadGraph ?? opts?.graph ?? null;
  const bounds = opts?.assetBounds ?? opts?.bounds ?? null;
  // Owner gate: outside the settled site band (or when explicitly inactive) do
  // zero routing work — no nearest-node scan, no cache lookup, no Dijkstra.
  if (graph && count > 1 && crewRouteAllowed(opts)) {
    try {
      const next = stations[(index + 1) % count];
      // Cached per-leg road routing (footpath/service layers); bounds-clamped.
      // The polyline + segment lengths are computed once per crew leg and
      // reused across frames — only the cheap length walk below repeats.
      const from = { x: station.x, z: station.z };
      const to = { x: next.x, z: next.z };
      // Clamp endpoints to supply area before routing.
      const clamp = (p, b) => b ? { x: Math.max(b.minX, Math.min(b.maxX, p.x)), z: Math.max(b.minZ, Math.min(b.maxZ, p.z)) } : p;
      const cf = clamp(from, bounds);
      const ct = clamp(to, bounds);
      const route = cachedRoadRoute(graph, cf, ct, `${crew.id}:${index}`);
      if (route.routed && route.total > 1e-6) {
        const poly = route.polyline;
        const segs = route.segments;
        // Bounded check: poly stays inside asset supply if both ends were clamped and nodes were pre-filtered.
        const legT = (phase % CREW_DEFAULT_DWELL_MS) / CREW_DEFAULT_DWELL_MS;
        // Walk poly by length.
        let need = legT * route.total;
        for (let i = 0; i < segs.length; i++) {
          if (need <= segs[i]) {
            const a = poly[i], b = poly[i + 1];
            const u = segs[i] > 0 ? need / segs[i] : 0;
            const x = a.x + (b.x - a.x) * u;
            const z = a.z + (b.z - a.z) * u;
            const inside = bounds ? (x >= bounds.minX && x <= bounds.maxX && z >= bounds.minZ && z <= bounds.maxZ) : true;
            const fx = inside ? x : Math.max(bounds.minX, Math.min(bounds.maxX, x));
            const fz = inside ? z : Math.max(bounds.minZ, Math.min(bounds.maxZ, z));
            const heading = headingFor(b.x - a.x, b.z - a.z);
            return { x: fx, z: fz, moving: true, headingDeg: heading, legIndex: index, progress: (index + legT) / count, stationId: station.id ?? null };
          }
          need -= segs[i];
        }
      }
    } catch { /* fallback to station hold on any routing error */ }
  }
  return base;
}

/** Compass bearing (0 = north/-z, clockwise). */
export function headingFor(dx, dz) {
  if (!Number.isFinite(dx) || !Number.isFinite(dz) || (dx === 0 && dz === 0)) return 0;
  return ((Math.atan2(dx, -dz) / D2R) + 360) % 360;
}

/** Ping clock: last ping at/before t on the crew's cadence. */
export function crewPingAt(crew, tMs) {
  const jitter = CREW_JITTER[crew.id] ?? { pingPhaseMs: 0 };
  const every = Math.max(1_000, crew.pingEveryMs);
  const time = Number.isFinite(Number(tMs)) ? Number(tMs) : Date.now();
  const lastPingAt = Math.floor((time - jitter.pingPhaseMs) / every) * every + jitter.pingPhaseMs;
  const ageMs = Math.max(0, time - lastPingAt);
  return {
    lastPingAt,
    ageMs,
    stale: ageMs > crew.staleAfterMs,
    cadenceMs: every,
  };
}

/** Full render state for one crew. */
export function crewStateAt(crew, stations, tMs, opts = {}) {
  const pos = crewPositionAt(crew, stations, tMs, opts);
  const ping = crewPingAt(crew, tMs);
  return {
    id: crew.id,
    label: crew.label,
    modeled: true,
    fixture: true,
    x: pos.x,
    z: pos.z,
    stationId: pos.stationId,
    moving: pos.moving,
    headingDeg: pos.headingDeg,
    legIndex: pos.legIndex,
    progress: pos.progress,
    pingAgeMs: ping.ageMs,
    lastPingAt: ping.lastPingAt,
    pingCadenceMs: ping.cadenceMs,
    stale: ping.stale,
    status: ping.stale ? 'stale' : 'on-site',
  };
}

/** States for every crew; `stationsByCrew` maps crew id -> WO stations. */
export function allCrewStates(stationsByCrew, tMs, opts = {}) {
  return CREWS.map((crew) => {
    const stations = stationsByCrew?.[crew.id];
    if (!Array.isArray(stations) || stations.length === 0) {
      throw new Error(`allCrewStates: missing stations for ${crew.id}`);
    }
    return crewStateAt(crew, stations, tMs, opts);
  });
}

/** Age label: 12s / 4m 10s / 15m. */
export function formatPingAge(ageMs) {
  const s = Math.max(0, Math.round(Number(ageMs) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem ? `${m}m ${rem}s` : `${m}m`;
}
