// src/ring2/ops/road-graph.js — OSM footpath/service road graph for crew motion.
// Fetcher already wired: sangachal-vectors.json (process-osm.mjs). This module
// builds a walkable graph from footpath/service-road layers and reuses it for
// both crew→asset shuttles and idle crew↔crew wander, clamped to asset bounds.
// Phase 05 extension: idle wander was re-pointed to the same footpath/service
// graph and is now supply-area bounded instead of free-field.

import { loadVectors, VECTORS_URL } from '../vectors.js';

export const ROUTABLE_LAYERS = Object.freeze(['roads', 'tracks', 'paths']);
export const FOOTPATH_LAYERS = Object.freeze(['paths']);
export const SERVICE_LAYERS = Object.freeze(['tracks', 'roads']);

let _graph = null;
let _fetched = null;

// Bounded per-leg route cache. A crew leg is stationary geometry between two
// fixed WO stations on a fixed graph, so the Dijkstra polyline + segment
// lengths are computed once and only the cheap length interpolation repeats
// per frame. Keys carry the graph version + snapped endpoint coordinates, so a
// rebuilt graph can never serve a stale path. Oldest entries are evicted once
// the cache reaches ROUTE_CACHE_LIMIT.
export const ROUTE_CACHE_LIMIT = 64;
let _graphSeq = 0;
let _dijkstraRuns = 0;
// Frame counters for callers that report memo health (crews' _routeCacheStats):
// every cachedRoadRoute call is one hit or one miss, independent of whether a
// route was routable (an unroutable leg is a memoised miss, not a Dijkstra).
let _cacheHits = 0;
let _cacheMisses = 0;
const _graphIds = new WeakMap();
const _routeCache = new Map();

function graphVersion(graph) {
  if (!graph) return 0;
  if (Number.isFinite(graph.version)) return graph.version;
  let id = _graphIds.get(graph);
  if (id === undefined) {
    id = ++_graphSeq;
    _graphIds.set(graph, id);
  }
  return id;
}

export function clearRouteCache() {
  _routeCache.clear();
}

export function routeCacheStats() {
  return { dijkstraRuns: _dijkstraRuns, cacheSize: _routeCache.size, limit: ROUTE_CACHE_LIMIT };
}

/** Hit/miss counters for one call of cachedRoadRoute (kept separate from
 * routeCacheStats so that shape stays exactly {dijkstraRuns, cacheSize, limit}). */
export function routeCacheHitStats() {
  return { hits: _cacheHits, misses: _cacheMisses, calls: _cacheHits + _cacheMisses };
}

export function resetRouteCacheStats() {
  _routeCache.clear();
  _dijkstraRuns = 0;
  _cacheHits = 0;
  _cacheMisses = 0;
}

// Build adjacency from routable OSM polylines (world x,z pairs).
export function buildRoadGraph(vectors) {
  clearRouteCache(); // a rebuilt graph invalidates every cached leg
  const nodes = []; // {x,z}
  const index = new Map(); // "x.z" -> idx
  const adj = []; // idx -> [{to,w}]
  const key = (x, z) => `${Math.round(x * 10) / 10},${Math.round(z * 10) / 10}`;
  function idxOf(x, z) {
    const k = key(x, z);
    if (index.has(k)) return index.get(k);
    const i = nodes.length;
    index.set(k, i);
    nodes.push({ x, z });
    adj.push([]);
    return i;
  }
  for (const layer of ROUTABLE_LAYERS) {
    for (const f of vectors?.layers?.[layer] ?? []) {
      for (let i = 0; i + 1 < f.pts.length; i++) {
        const a = idxOf(f.pts[i][0], f.pts[i][1]);
        const b = idxOf(f.pts[i + 1][0], f.pts[i + 1][1]);
        if (a === b) continue;
        const w = Math.hypot(nodes[a].x - nodes[b].x, nodes[a].z - nodes[b].z);
        adj[a].push({ to: b, w });
        adj[b].push({ to: a, w });
      }
    }
  }
  return { nodes, adj, index, key, version: ++_graphSeq };
}

export async function ensureRoadGraph(url = VECTORS_URL) {
  if (_graph) return _graph;
  if (!_fetched) _fetched = loadVectors(url).catch(() => ({ layers: {} }));
  const data = await _fetched;
  _graph = buildRoadGraph(data);
  return _graph;
}

export function nearestNode(graph, x, z) {
  if (!graph?.nodes?.length) return -1;
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < graph.nodes.length; i++) {
    const d = (graph.nodes[i].x - x) ** 2 + (graph.nodes[i].z - z) ** 2;
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}

// Dijkstra between two snapped graph indices. Returns graph nodes or null.
function dijkstraPath(graph, s, t) {
  _dijkstraRuns++;
  const n = graph.nodes.length;
  const dist = new Float64Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const vis = new Uint8Array(n);
  dist[s] = 0;
  for (let iter = 0; iter < n; iter++) {
    let u = -1; let md = Infinity;
    for (let i = 0; i < n; i++) if (!vis[i] && dist[i] < md) { md = dist[i]; u = i; }
    if (u < 0 || u === t) break;
    vis[u] = 1;
    for (const e of graph.adj[u]) if (!vis[e.to] && dist[u] + e.w < dist[e.to]) {
      dist[e.to] = dist[u] + e.w;
      prev[e.to] = u;
    }
  }
  if (!Number.isFinite(dist[t])) return null;
  const path = [];
  for (let cur = t; cur !== -1; cur = prev[cur]) path.push(graph.nodes[cur]);
  path.reverse();
  return path;
}

// Dijkstra between two world points snapped to nearest road nodes.
export function routeOnRoads(graph, from, to) {
  if (!graph?.nodes?.length) return [from, to];
  const s = nearestNode(graph, from.x, from.z);
  const t = nearestNode(graph, to.x, to.z);
  if (s < 0 || t < 0) return [from, to];
  if (s === t) return [from, to];
  const path = dijkstraPath(graph, s, t);
  if (!path) return [from, to];
  // Keep real endpoints, not snapped nodes.
  if (path.length) { path[0] = { x: from.x, z: from.z }; path[path.length - 1] = { x: to.x, z: to.z }; }
  return path;
}

// Exact coordinate text keeps the leg key deterministic while ensuring two
// distinct station pairs can never share a cached polyline.
const coordKey = (v) => String(v);

/**
 * Cached road route for a fixed leg. `legKey` names the leg (crew id + leg
 * index); graph version and snapped endpoint coordinates are folded into the
 * final key, so a rebuilt graph or moved station misses instead of serving a
 * stale polyline. The polyline + segment lengths are computed once per key;
 * repeated frames only do the O(segments) length walk.
 *
 * Returns { routed: true, polyline, segments, total } or { routed: false }
 * when there is no graph / no distinct snap / no path — the caller then holds
 * the station, exactly like the uncached path.
 */
export function cachedRoadRoute(graph, from, to, legKey = '') {
  if (!graph?.nodes?.length || !graph?.adj?.length) return { routed: false };
  const key = `${graphVersion(graph)}|${legKey}|${coordKey(from.x)},${coordKey(from.z)}|${coordKey(to.x)},${coordKey(to.z)}`;
  const hit = _routeCache.get(key);
  if (hit) { _cacheHits += 1; return hit; }
  _cacheMisses += 1;
  const store = (entry) => {
    if (_routeCache.size >= ROUTE_CACHE_LIMIT) {
      // Map keeps insertion order: drop the oldest leg first.
      const oldest = _routeCache.keys().next().value;
      _routeCache.delete(oldest);
    }
    _routeCache.set(key, entry);
    return entry;
  };
  const s = nearestNode(graph, from.x, from.z);
  const t = nearestNode(graph, to.x, to.z);
  if (s < 0 || t < 0 || s === t) return store({ routed: false });
  const path = dijkstraPath(graph, s, t);
  if (!path || path.length < 2) return store({ routed: false });
  // Match the legacy inline route exactly: real endpoints + interior nodes.
  const polyline = [{ x: from.x, z: from.z }, ...path.slice(1, -1), { x: to.x, z: to.z }];
  const segments = new Float64Array(polyline.length - 1);
  let total = 0;
  for (let i = 0; i + 1 < polyline.length; i++) {
    const dx = polyline[i + 1].x - polyline[i].x;
    const dz = polyline[i + 1].z - polyline[i].z;
    const l = Math.hypot(dx, dz);
    segments[i] = l;
    total += l;
  }
  return store({ routed: true, polyline, segments, total });
}

// Asset supply bounds (axis-aligned) from resolved anchors.
export function assetSupplyBounds(anchors) {
  if (!anchors?.length) return null;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const a of anchors) { minX = Math.min(minX, a.x); maxX = Math.max(maxX, a.x); minZ = Math.min(minZ, a.z); maxZ = Math.max(maxZ, a.z); }
  const pad = 120; // metres beyond hull so crews can reach aprons.
  return { minX: minX - pad, maxX: maxX + pad, minZ: minZ - pad, maxZ: maxZ + pad };
}

export function isInsideAssetBounds(p, bounds) {
  if (!bounds) return true;
  return p.x >= bounds.minX && p.x <= bounds.maxX && p.z >= bounds.minZ && p.z <= bounds.maxZ;
}

// Clamp a point to the bounds (rect clamp, never invents a road).
export function clampToAssetBounds(p, bounds) {
  if (!bounds) return { ...p };
  return { x: Math.max(bounds.minX, Math.min(bounds.maxX, p.x)), z: Math.max(bounds.minZ, Math.min(bounds.maxZ, p.z)) };
}

// Idle wander: pick the next crew position via road graph, bounded.
export function wanderTargetOnRoads(graph, from, bounds, rng = Math.random) {
  if (!graph?.nodes?.length) return clampToAssetBounds(from, bounds);
  // Sample a random road node inside the bounds.
  const candidates = [];
  for (let i = 0; i < graph.nodes.length; i++) {
    const n = graph.nodes[i];
    if (isInsideAssetBounds(n, bounds)) candidates.push(i);
  }
  if (!candidates.length) return clampToAssetBounds(from, bounds);
  const idx = candidates[Math.floor(rng() * candidates.length)];
  return { x: graph.nodes[idx].x, z: graph.nodes[idx].z };
}

export function _resetForTest() {
  _graph = null;
  _fetched = null;
  resetRouteCacheStats();
}
