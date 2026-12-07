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

export const CREW_SEED = 0x5a17e05;
export const CREW_DEFAULT_DWELL_MS = 45_000;
export const CREW_STALE_AFTER_MS = 120_000;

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
 * memoised; the frame only interpolates.
 *
 * Memory is bounded twice: WeakMap keyed by the graph OBJECT (a reloaded
 * graph is a new object, so its routes can never survive a reload and the old
 * map is collectable) and an LRU cap of ROUTE_CACHE_MAX legs per graph.
 * Unroutable legs memoise their failure too, so a snapped miss cannot re-run
 * Dijkstra every frame either. */
const ROUTE_CACHE_MAX = 64;
const _routeCache = new WeakMap(); // graph -> Map<key, {poly, segs, total}>
let _routeComputations = 0;
let _routeHits = 0;
let _routeMisses = 0;

const clampPoint = (p, b) => (b
  ? { x: Math.max(b.minX, Math.min(b.maxX, p.x)), z: Math.max(b.minZ, Math.min(b.maxZ, p.z)) }
  : { x: p.x, z: p.z });

const round1 = (n) => Math.round(n * 10) / 10;
const boundsKey = (b) => (b ? `${round1(b.minX)},${round1(b.maxX)},${round1(b.minZ)},${round1(b.maxZ)}` : '-');

/** Memoise `build()` under (graph, key). `build` returns {poly,segs,total} or
 * {poly:null} — null-poly results are cached as well (a stable miss). */
function cachedLegRoute(graph, key, build) {
  let legs = _routeCache.get(graph);
  if (!legs) {
    legs = new Map();
    _routeCache.set(graph, legs);
  }
  const hit = legs.get(key);
  if (hit) {
    _routeHits += 1;
    // LRU refresh: delete+set moves it to the tail.
    legs.delete(key);
    legs.set(key, hit);
    return hit;
  }
  const route = build();
  _routeMisses += 1;
  if (route && route.poly) _routeComputations += 1;
  legs.set(key, route);
  while (legs.size > ROUTE_CACHE_MAX) {
    const oldest = legs.keys().next();
    if (oldest.done) break;
    legs.delete(oldest.value);
  }
  return route;
}

/** Build the road polyline for one leg exactly as the inline path did:
 * clamp the endpoints, snap both to the nearest road node, run Dijkstra, then
 * keep the REAL clamped endpoints as the polyline ends. Returns
 * { poly, segs, total } or { poly: null } when no bounded route exists. */
function buildLegRoute(graph, cf, ct) {
  const nearest = (p) => {
    let best = -1;
    let md = Infinity;
    for (let i = 0; i < graph.nodes.length; i++) {
      const d = (graph.nodes[i].x - p.x) ** 2 + (graph.nodes[i].z - p.z) ** 2;
      if (d < md) { md = d; best = i; }
    }
    return best;
  };
  const s = nearest(cf);
  const tIdx = nearest(ct);
  if (s < 0 || tIdx < 0 || s === tIdx) return { poly: null };
  const n = graph.nodes.length;
  const dist = new Float64Array(n).fill(Infinity);
  const prevIdx = new Int32Array(n).fill(-1);
  const vis = new Uint8Array(n);
  dist[s] = 0;
  for (let iter = 0; iter < n; iter++) {
    let u = -1; let bestD = Infinity;
    for (let i = 0; i < n; i++) if (!vis[i] && dist[i] < bestD) { bestD = dist[i]; u = i; }
    if (u < 0 || u === tIdx) break;
    vis[u] = 1;
    for (const e of graph.adj[u]) if (!vis[e.to] && dist[u] + e.w < dist[e.to]) { dist[e.to] = dist[u] + e.w; prevIdx[e.to] = u; }
  }
  if (!Number.isFinite(dist[tIdx])) return { poly: null };
  const nodes = [];
  for (let cur = tIdx; cur !== -1; cur = prevIdx[cur]) nodes.push(graph.nodes[cur]);
  nodes.reverse();
  const poly = [{ x: cf.x, z: cf.z }, ...nodes.slice(1, -1), { x: ct.x, z: ct.z }];
  let total = 0;
  const segs = [];
  for (let i = 0; i + 1 < poly.length; i++) {
    const l = Math.hypot(poly[i + 1].x - poly[i].x, poly[i + 1].z - poly[i].z);
    segs.push(l);
    total += l;
  }
  if (!(total > 1e-6)) return { poly: null };
  return { poly, segs, total };
}

/** Point at `legT` (0..1) along the cached polyline. Pure read. */
function pointOnLeg(poly, segs, total, legT) {
  let need = legT * total;
  for (let i = 0; i < segs.length; i++) {
    if (need <= segs[i]) {
      const a = poly[i];
      const b = poly[i + 1];
      const u = segs[i] > 0 ? need / segs[i] : 0;
      return {
        x: a.x + (b.x - a.x) * u,
        z: a.z + (b.z - a.z) * u,
        headingDeg: headingFor(b.x - a.x, b.z - a.z),
      };
    }
    need -= segs[i];
  }
  const last = poly[poly.length - 1];
  return { x: last.x, z: last.z, headingDeg: 0 };
}

/** Route-memo counters (tests + the perf harness). */
export function _routeCacheStats() {
  return {
    computations: _routeComputations,
    hits: _routeHits,
    misses: _routeMisses,
    maxLegs: ROUTE_CACHE_MAX,
  };
}

/** Test hook: drop every memo (graph reloads drop theirs on their own). */
export function _resetRouteCacheForTest() {
  _routeComputations = 0;
  _routeHits = 0;
  _routeMisses = 0;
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
  if (graph && graph.nodes && graph.adj && count > 1) {
    try {
      const next = stations[(index + 1) % count];
      // Clamp endpoints to supply area before routing.
      const cf = clampPoint({ x: station.x, z: station.z }, bounds);
      const ct = clampPoint({ x: next.x, z: next.z }, bounds);
      const key = `${crew.id}|${index}|${station.id ?? ''}>${next.id ?? ''}` +
        `|${round1(cf.x)},${round1(cf.z)}|${round1(ct.x)},${round1(ct.z)}|${boundsKey(bounds)}`;
      // ONE Dijkstra per leg per graph: the frame reads the memo below.
      const route = cachedLegRoute(graph, key, () => buildLegRoute(graph, cf, ct));
      if (route && route.poly) {
        const legT = (phase % CREW_DEFAULT_DWELL_MS) / CREW_DEFAULT_DWELL_MS;
        const at = pointOnLeg(route.poly, route.segs, route.total, legT);
        const inside = bounds
          ? (at.x >= bounds.minX && at.x <= bounds.maxX && at.z >= bounds.minZ && at.z <= bounds.maxZ)
          : true;
        const fx = inside ? at.x : Math.max(bounds.minX, Math.min(bounds.maxX, at.x));
        const fz = inside ? at.z : Math.max(bounds.minZ, Math.min(bounds.maxZ, at.z));
        return {
          x: fx, z: fz, moving: true, headingDeg: at.headingDeg,
          legIndex: index, progress: (index + legT) / count, stationId: station.id ?? null,
        };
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
