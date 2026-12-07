// tests/ring2-route-cache.test.js — per-leg crew route cache + site gate.
//
// Pins four contracts:
//   1. Cached positions are byte-for-byte the legacy inline Dijkstra output.
//   2. Repeated frames reuse one polyline: >10x fewer Dijkstra computations.
//   3. No routing/cache work outside the settled site zoom band (owner gate).
//   4. The cache is bounded and a rebuilt graph invalidates every leg.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildRoadGraph, cachedRoadRoute, nearestNode, routeOnRoads,
  ROUTE_CACHE_LIMIT, routeCacheStats, resetRouteCacheStats,
} from '../src/ring2/ops/road-graph.js';
import {
  CREWS, CREW_DEFAULT_DWELL_MS, CREW_JITTER, crewPositionAt, headingFor,
  CREW_ROUTE_ZOOM_MIN, CREW_ROUTE_ZOOM_MAX, crewRouteAllowed,
} from '../src/ring2/ops/crews.js';

const T0 = 1_780_000_000_000;

// A small but genuinely branched footpath/service grid: two corridors joined
// at four cross-links, so a leg can leave the straight line.
function testVectors() {
  const row = (z) => Array.from({ length: 25 }, (_, i) => [i * 10, z]);
  return {
    layers: {
      paths: [
        { pts: row(0) },
        { pts: row(30) },
        { pts: [[0, 0], [0, 30]] },
        { pts: [[60, 0], [60, 30]] },
        { pts: [[120, 0], [120, 30]] },
        { pts: [[180, 0], [180, 30]] },
        { pts: [[240, 0], [240, 30]] },
      ],
    },
  };
}

const BOUNDS = { minX: -10, maxX: 250, minZ: -10, maxZ: 40 };

const STATIONS = [
  { id: 'wo-a', x: 15, z: 0 },
  { id: 'wo-b', x: 55, z: 0 },
  { id: 'wo-c', x: 95, z: 0 },
  { id: 'wo-d', x: 135, z: 0 },
  { id: 'wo-e', x: 175, z: 0 },
  { id: 'wo-f', x: 215, z: 0 },
];

function makeGraph() {
  return buildRoadGraph(testVectors());
}

function optsFor(graph) {
  return { roadGraph: graph, assetBounds: BOUNDS, active: true, zoom: 13.0 };
}

// Reference implementation: the pre-cache inline routing, expressed through
// routeOnRoads (same Dijkstra, same snapping, same endpoint substitution).
function uncachedPositionAt(crew, stations, tMs, opts) {
  const jitter = CREW_JITTER[crew.id] ?? { phaseMs: 0 };
  const time = Number(tMs);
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
  const graph = opts.roadGraph;
  const bounds = opts.assetBounds;
  if (!graph || count <= 1) return base;
  const next = stations[(index + 1) % count];
  const clamp = (p, b) => b
    ? { x: Math.max(b.minX, Math.min(b.maxX, p.x)), z: Math.max(b.minZ, Math.min(b.maxZ, p.z)) }
    : p;
  const cf = clamp({ x: station.x, z: station.z }, bounds);
  const ct = clamp({ x: next.x, z: next.z }, bounds);
  const s = nearestNode(graph, cf.x, cf.z);
  const t = nearestNode(graph, ct.x, ct.z);
  if (s < 0 || t < 0 || s === t) return base;
  const poly = routeOnRoads(graph, cf, ct);
  let total = 0;
  const segs = [];
  for (let i = 0; i + 1 < poly.length; i++) {
    const dx = poly[i + 1].x - poly[i].x;
    const dz = poly[i + 1].z - poly[i].z;
    const l = Math.hypot(dx, dz);
    segs.push(l);
    total += l;
  }
  if (total <= 1e-6) return base;
  const legT = (phase % CREW_DEFAULT_DWELL_MS) / CREW_DEFAULT_DWELL_MS;
  let need = legT * total;
  for (let i = 0; i < segs.length; i++) {
    if (need <= segs[i]) {
      const a = poly[i];
      const b = poly[i + 1];
      const u = segs[i] > 0 ? need / segs[i] : 0;
      const x = a.x + (b.x - a.x) * u;
      const z = a.z + (b.z - a.z) * u;
      const inside = bounds ? (x >= bounds.minX && x <= bounds.maxX && z >= bounds.minZ && z <= bounds.maxZ) : true;
      const fx = inside ? x : Math.max(bounds.minX, Math.min(bounds.maxX, x));
      const fz = inside ? z : Math.max(bounds.minZ, Math.min(bounds.maxZ, z));
      return {
        x: fx, z: fz, moving: true,
        headingDeg: headingFor(b.x - a.x, b.z - a.z),
        legIndex: index,
        progress: (index + legT) / count,
        stationId: station.id ?? null,
      };
    }
    need -= segs[i];
  }
  return base;
}

test('cached crew routes are identical to the uncached inline Dijkstra route', () => {
  const graph = makeGraph();
  const crew = CREWS[0];
  const opts = optsFor(graph);
  const refOpts = { roadGraph: graph, assetBounds: BOUNDS };

  // A full rotation (6 x 45 s) sampled every 1.7 s, plus off-cycle offsets.
  const samples = [];
  for (let ms = 0; ms <= CREW_DEFAULT_DWELL_MS * STATIONS.length; ms += 1700) samples.push(T0 + ms);
  for (const ms of [123, 44_999, 45_000, 45_001, 134_999, 269_999]) samples.push(T0 + ms);
  for (const t of samples) {
    assert.deepEqual(
      crewPositionAt(crew, STATIONS, t, opts),
      uncachedPositionAt(crew, STATIONS, t, refOpts),
      `position mismatch at ${t - T0}ms`,
    );
  }

  // The test graph must actually route through interior nodes (not a chord).
  const poly = routeOnRoads(graph, STATIONS[1], STATIONS[2]);
  assert.ok(poly.length > 2, 'leg has interior road nodes');
  assert.ok(poly.some((p) => p.z === 0), 'route stays on the footpath');
});

test('repeated frames reuse one Dijkstra result per leg (>10x fewer runs)', () => {
  const graph = makeGraph();
  resetRouteCacheStats();
  const crew = CREWS[0];
  const opts = optsFor(graph);

  // 400 frames inside roughly one dwell: one leg, one Dijkstra.
  const frames = 400;
  let moving = 0;
  for (let i = 0; i < frames; i++) {
    const pos = crewPositionAt(crew, STATIONS, T0 + i * 50, opts);
    if (pos.moving) moving++;
  }
  const { dijkstraRuns } = routeCacheStats();
  assert.ok(dijkstraRuns >= 1 && dijkstraRuns <= 3, `single-leg runs ${dijkstraRuns}`);
  assert.ok(frames / dijkstraRuns >= 10, `${frames} frames / ${dijkstraRuns} Dijkstra < 10x`);
  assert.ok(moving > frames * 0.8, 'crew still interpolates along the road');

  // A full rotation touches every leg but still runs Dijkstra once per leg.
  resetRouteCacheStats();
  const cycleFrames = 300;
  for (let i = 0; i < cycleFrames; i++) {
    crewPositionAt(crew, STATIONS, T0 + i * 1000, opts);
  }
  const cycleRuns = routeCacheStats().dijkstraRuns;
  assert.ok(cycleRuns <= STATIONS.length, `full-cycle runs ${cycleRuns} <= ${STATIONS.length} legs`);
  assert.ok(cycleFrames / cycleRuns >= 10, `${cycleFrames} frames / ${cycleRuns} Dijkstra < 10x`);

  // Timing: the cached walk must be materially cheaper than 2000 Dijkstras.
  resetRouteCacheStats();
  const startedCached = performance.now();
  for (let i = 0; i < 2000; i++) crewPositionAt(crew, STATIONS, T0 + (i % 800) * 50, opts);
  const cachedMs = performance.now() - startedCached;
  const cachedRuns = routeCacheStats().dijkstraRuns;

  const startedRef = performance.now();
  for (let i = 0; i < 2000; i++) {
    uncachedPositionAt(crew, STATIONS, T0 + (i % 800) * 50, { roadGraph: graph, assetBounds: BOUNDS });
  }
  const refMs = performance.now() - startedRef;
  assert.ok(cachedRuns <= 2, `cached timing loop ran ${cachedRuns} Dijkstra`);
  assert.ok(cachedMs < refMs, `cached ${cachedMs.toFixed(2)}ms vs uncached ${refMs.toFixed(2)}ms`);
});

test('owner gate: no routing or cache work outside the settled site band', () => {
  assert.equal(CREW_ROUTE_ZOOM_MIN, 12.9);
  assert.equal(CREW_ROUTE_ZOOM_MAX, 13.2);
  assert.equal(crewRouteAllowed({ zoom: 12.9 }), true);
  assert.equal(crewRouteAllowed({ zoom: 13.2 }), true);
  assert.equal(crewRouteAllowed({ zoom: 13.0 }), true);
  assert.equal(crewRouteAllowed({ zoom: 11.4 }), false);
  assert.equal(crewRouteAllowed({ zoom: 15.5 }), false);
  assert.equal(crewRouteAllowed({ active: false, zoom: 13.0 }), false);
  assert.equal(crewRouteAllowed({ active: true, zoom: 2 }), true, 'explicit site-active wins');

  const graph = makeGraph();
  const crew = CREWS[0];

  for (const gate of [{ zoom: 7.4 }, { zoom: 11.99 }, { active: false, zoom: 13.0 }]) {
    resetRouteCacheStats();
    const opts = { roadGraph: graph, assetBounds: BOUNDS, ...gate };
    for (let i = 0; i < 200; i++) {
      const pos = crewPositionAt(crew, STATIONS, T0 + i * 100, opts);
      assert.equal(pos.moving, false, `moved while gated (${JSON.stringify(gate)})`);
      assert.ok(STATIONS.some((s) => s.id === pos.stationId && s.x === pos.x && s.z === pos.z));
    }
    assert.deepEqual(routeCacheStats(), { dijkstraRuns: 0, cacheSize: 0, limit: ROUTE_CACHE_LIMIT });
  }

  // Same frame at site zoom does route and does warm exactly one leg.
  resetRouteCacheStats();
  crewPositionAt(crew, STATIONS, T0, optsFor(graph));
  const warm = routeCacheStats();
  assert.equal(warm.dijkstraRuns, 1);
  assert.equal(warm.cacheSize, 1);
});

test('route cache is bounded and a rebuilt graph invalidates every leg', () => {
  let graph = makeGraph();
  const crew = CREWS[0];
  resetRouteCacheStats();
  crewPositionAt(crew, STATIONS, T0, optsFor(graph));
  assert.equal(routeCacheStats().dijkstraRuns, 1);
  assert.equal(routeCacheStats().cacheSize, 1);

  // Rebuild the same vectors: graph version changes, cache is dropped.
  graph = makeGraph();
  assert.equal(routeCacheStats().cacheSize, 0, 'rebuild clears cached legs');
  crewPositionAt(crew, STATIONS, T0, optsFor(graph));
  assert.equal(routeCacheStats().dijkstraRuns, 2);
  assert.equal(routeCacheStats().cacheSize, 1);

  // Push far more distinct legs than the bound; oldest are evicted.
  resetRouteCacheStats();
  for (let i = 0; i < ROUTE_CACHE_LIMIT + 40; i++) {
    const route = cachedRoadRoute(
      graph,
      { x: 10, z: 0 },
      { x: 120, z: i * 0.001 },
      `mem:${i}`,
    );
    assert.equal(route.routed, true);
  }
  const stats = routeCacheStats();
  assert.ok(stats.cacheSize <= ROUTE_CACHE_LIMIT, `cache ${stats.cacheSize} > limit ${ROUTE_CACHE_LIMIT}`);
  assert.ok(stats.cacheSize >= ROUTE_CACHE_LIMIT - 1, 'cache actually filled toward the bound');
});

test('no graph (or no adjacency) holds the station exactly', () => {
  const crew = CREWS[0];
  const hold = crewPositionAt(crew, STATIONS, T0, { active: true, zoom: 13.0 });
  assert.equal(hold.moving, false);

  const nodesOnly = { nodes: [{ x: 0, z: 0 }, { x: 10, z: 0 }], adj: [] };
  assert.deepEqual(
    crewPositionAt(crew, STATIONS, T0, { roadGraph: nodesOnly, active: true, zoom: 13.0 }),
    hold,
  );
  assert.equal(cachedRoadRoute(null, STATIONS[0], STATIONS[1], 'x').routed, false);
  assert.equal(cachedRoadRoute(nodesOnly, STATIONS[0], STATIONS[1], 'x').routed, false);
});
