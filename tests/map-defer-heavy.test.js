// tests/map-defer-heavy.test.js — HEAVY-LOAD DEFERRAL contract.
//
// Owner rule: heavy things (twin iframe, asset registry JSON, ops modules,
// OSM road graph, speculative sat/vector/DEM warm) load ONLY once the camera
// is fully at the site (z >= Z_HANDOFF). A country-frame boot must not carry
// them, and a prewarmed-but-unopened twin must not keep a second WebGL
// context painting behind the map (it halves the ops-site frame rate).
//
// Pins:
//   1. the map arms ONE site gate and every heavy loader refuses below it;
//   2. the registry + ops marker modules are dynamic imports at the gate;
//   3. `?ops=1` never prewarms a twin (no hidden shell at the inspection view);
//   4. the unopened shell is parked (display:none) so its rAF loop is suspended;
//   5. the boot frame fetches no speculative tile bytes;
//   6. the road graph loads lazily on both layers, crews hold stations first;
//   7. crew routes are memoised per leg (one Dijkstra per leg, geometry
//      unchanged, bounded, dropped with the graph).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Z_HANDOFF, OPS_MIN_ZOOM } from '../src/map/scrolltrigger.js';
import {
  CREW_DEFAULT_DWELL_MS,
  crewPositionAt,
  _routeCacheStats,
  _resetRouteCacheForTest,
} from '../src/ring2/ops/crews.js';
import { buildRoadGraph } from '../src/ring2/ops/road-graph.js';

const srcOf = (rel) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), rel), 'utf8');
const main = srcOf('../src/map/main.js');
const opsMarkers = srcOf('../src/map/ops-markers.js');
const twinLayer = srcOf('../src/ring2/ops/twin-layer.js');
const html = srcOf('../ops3d-map.html');

const slice = (src, open, close) => {
  const a = src.indexOf(open);
  assert.ok(a !== -1, `${open} exists`);
  const b = src.indexOf(close, a + open.length);
  assert.ok(b > a, `${open} closes before ${close}`);
  return src.slice(a, b);
};

/* ---------------- 1. the one gate ---------------------------------------- */

test('one site gate owns every heavy load', () => {
  assert.equal(Z_HANDOFF, 11.5, 'the heavy-load gate is the handoff zoom the journey already owns');
  assert.equal(OPS_MIN_ZOOM, 12.8, 'the ops gate is the settled site floor (site fits 12.97/13.17)');
  const gate = slice(main, 'function atSiteGate()', '/** Run `run` once the camera');
  assert.ok(gate.includes('mapRef.getZoom()'), 'the gate reads the LIVE camera');
  assert.ok(gate.includes('z >= Z_HANDOFF'), 'at/above the handoff zoom is the site');
  assert.ok(gate.includes('return false'), 'unknown zoom is NOT the gate (deferring is safe)');
  const opsGate = slice(main, 'function atOpsSite()', '/** Pause the ops layer');
  assert.ok(opsGate.includes('mapRef.getZoom()'), 'the ops gate reads the LIVE camera');
  assert.ok(opsGate.includes('z >= OPS_MIN_ZOOM'), 'only the settled site view opens the ops gate');
  assert.ok(opsGate.includes('return false'), 'unknown zoom is NOT the ops site (deferring is safe)');
  const onGate = slice(main, 'function onSiteGate(run)', '/** Defer `run` to an idle slot');
  assert.ok(onGate.includes("mapRef.on('zoom', maybe)"), 'arms a zoom listener');
  assert.ok(onGate.includes("mapRef.off('zoom', maybe)"), 'one-shot: disarms at the crossing');
  assert.ok(onGate.includes('if (atSiteGate()) { fire(); return; }'), 'already at the site fires immediately');
});

test('the twin shell refuses below the gate, and ?ops=1 never prewarms', () => {
  const idle = slice(main, 'function preloadTwinShellIdle()', '/** Handoff-4 Lane A seeded reveal');
  assert.ok(idle.includes('if (opsSiteMode) return false;'), 'ops inspection view starts no twin shell');
  assert.ok(idle.includes('if (!atSiteGate())'), 'country zoom starts no twin shell');
  assert.ok(idle.includes('idleGateRefused'), 'the refusal is instrumented');
  const early = slice(main, 'function earlyBootTwin()', '/** CACHE-FAST retarget gate');
  assert.ok(early.includes('if (opsSiteMode) return false;'), 'dive-start boot also refuses ?ops=1');
  assert.ok(early.includes('if (!atSiteGate())'), 'dive-start boot refuses below the gate');
  assert.ok(early.includes('earlyGateRefused'), 'the dive-start refusal is instrumented');
  assert.ok(!main.includes('requestIdleCallback(fireIdle'), 'no boot-time idle prewarm survives');
  assert.ok(main.includes('window.__mapProbe.bootTiming.idleArmed = false'), 'the boot publishes "armed = false" (nothing scheduled)');
  assert.ok(main.includes('window.__mapProbe.bootTiming.siteGate = Z_HANDOFF'), 'the probe names the gate');
});

/* ---------------- 2. registry + ops modules are lazy -------------------- */

test('registry + ops marker modules are dynamic imports at the gate', () => {
  assert.ok(!/^import .*ops-markers\.js/m.test(main), 'no static ops-markers import');
  assert.ok(!/^import .*assets\/registry\.js/m.test(main), 'no static registry import');
  const loader = slice(main, 'function ensureMapOpsLayer()', '/** Site-only speculative warm');
  assert.ok(loader.includes("import('../ring2/assets/registry.js')"), 'registry module loads lazily');
  assert.ok(loader.includes("import('./ops-markers.js')"), 'ops marker layer loads lazily');
  assert.ok(loader.includes('registryMod.loadRegistry()'), 'the 930 KB asset JSON is fetched inside the loader');
  assert.ok(loader.includes('if (mapOpsLayer) return Promise.resolve(mapOpsLayer)'), 'one mount per page');
  const arm = slice(main, 'const armDeferred = () => {', 'if (!opsSiteMode) onSiteGate(armDeferred);');
  assert.ok(arm.includes('preloadTwinShellIdle()'), 'the gate arm prewarms the shell');
  assert.ok(arm.includes('warmSiteTiles()'), 'the gate arm warms site tiles');
  assert.ok(!arm.includes('ensureMapOpsLayer()'), 'the ops layer is NOT mounted by the generic handoff arm');
  // The ops layer has its own, higher gate, and it is event-driven on the
  // camera settle (`moveend`/`zoomend`) — never on wheel ticks.
  const gate = slice(main, 'const onOpsSettle = (reason) => {', "map.on('moveend', () => onOpsSettle");
  assert.ok(gate.includes('atOpsSite()'), 'the settle handler checks the ops top gate');
  assert.ok(gate.includes('ensureMapOpsLayer()'), 'the settle handler mounts the ops layer');
  assert.ok(gate.includes('syncOpsLayerGate('), 'and pauses/resumes it on the same crossing');
  assert.ok(main.includes("map.on('moveend', () => onOpsSettle('settle'));"), 'armed on the camera settle');
  assert.ok(main.includes("map.on('zoomend', () => onOpsSettle('settle'));"), 'and on the zoom settle');
  assert.ok(main.includes("if (atOpsSite()) onOpsSettle('boot');"), 'already at the site fires immediately');
  assert.ok(main.includes("zoom: OPS_SITE_BOOT_ZOOM"), '?ops=1 reaches the ops gate with a constant frame');
});

/* ---------------- 3. parked shell --------------------------------------- */

test('an unopened prewarmed shell is parked, every open path unparks', () => {
  assert.ok(html.includes('#twin-overlay.parked iframe { display: none; }'), 'parked removes the iframe from the render tree');
  const idle = slice(main, 'function preloadTwinShellIdle()', '/** Handoff-4 Lane A seeded reveal');
  assert.ok(idle.includes('parkTwinShell()'), 'the idle shell is parked');
  const early = slice(main, 'function earlyBootTwin()', '/** CACHE-FAST retarget gate');
  assert.ok(early.includes('unparkTwinShell()'), 'the dive-start/adopt path unparks before it can paint');
  const arrival = slice(main, 'function prewarmThenReveal(', '/* Unstaged + staged fallback reveal');
  assert.ok(arrival.includes('unparkTwinShell()'), 'the arrival prewarm unparks');
  const open = slice(main, 'function openTwin(', 'function doCloseTwin');
  assert.ok(open.includes('unparkTwinShell()'), 'a direct OPEN TWIN unparks (on-demand open path intact)');
});

/* ---------------- 4. boot frame fetches no tiles ------------------------ */

test('the country-frame boot fetches no speculative satellite/DEM/vector bytes', () => {
  const boot = slice(main, '// GATE-9-A(1): first-load world flat view', "map.on('error'");
  assert.ok(!boot.includes('prefetchSatTiles('), 'no sat patch at boot');
  assert.ok(!boot.includes('prefetchDemTiles('), 'no DEM patch at boot');
  assert.ok(boot.includes("holdVectorWarm('boot', { tiles: false })"), 'style snapshot only');
  const hold = slice(main, '/** Hold the vector style/tiles warm', '/** Scrubbed sat opacity');
  assert.ok(hold.includes('if (opts.tiles !== false)'), 'the tile warm is opt-out for the boot snapshot');
  const site = slice(main, 'function warmSiteTiles()', '/* A prewarmed but unopened twin shell');
  assert.ok(site.includes('atSiteGate()'), 'the warm is gated');
  assert.ok(site.includes('holdVectorWarm(\'site\')'), 'vector patch warms at the site');
  assert.ok(site.includes('prefetchSatTiles(SITE_LNGLAT, zb)'), 'sat ladder warms at the site');
  assert.ok(site.includes('prefetchDemTiles(SITE_LNGLAT, DEM_COARSE_ZOOM)'), 'DEM coarse stage warms at the site');
});

/* ---------------- 5. lazy road graph ------------------------------------ */

test('the map ops layer loads the road graph only at the site, on idle', () => {
  assert.ok(!/^\s*ensureRoadGraph\(\)\.then\(/m.test(opsMarkers), 'no eager graph fetch at mount');
  const block = slice(opsMarkers, '/* ROAD GRAPH DEFERRAL (perf)', '// ---- markers');
  assert.ok(block.includes('map.on(\'moveend\', onSettle)'), 'a settled camera is the trigger');
  assert.ok(block.includes('requestIdleCallback(loadRoadGraphNow'), 'the fetch is idle-scheduled (never inside a gesture)');
  assert.ok(block.includes('z >= OPS_MIN_ZOOM'), 'and gated on the settled ops-site zoom');
  assert.ok(block.includes('if (siteCamera) return true'), 'the ops site fit also opens the gate');
  assert.ok(block.includes('if (!roadGraphAllowed()) return;'), 'the idle callback re-checks the gate');
  const focus = slice(opsMarkers, 'function focusSiteView()', '// ---- selection / readout');
  assert.ok(focus.includes('scheduleRoadGraph()'), 'the ops fit schedules it');
  // Crews hold their stations until it lands: no graph is passed before.
  const refresh = slice(opsMarkers, 'function refreshCrews(', 'function update()');
  assert.ok(refresh.includes('roadGraph && supplyBounds ? { roadGraph'), 'the graph is optional at every repaint');
});

test('the twin layer defers its graph until after the first paint', () => {
  assert.ok(!/^\s*ensureRoadGraph\(\)\.then\(/m.test(twinLayer), 'no eager graph fetch at mount');
  const block = slice(twinLayer, '/* ROAD GRAPH DEFERRAL (perf)', '// ---- facility markers');
  assert.ok(block.includes('requestAnimationFrame('), 'waits for a painted frame first');
  assert.ok(block.includes('requestIdleCallback(loadRoadGraphIdle'), 'then an idle slot');
  assert.ok(block.includes('scheduleRoadGraphIdle();'), 'armed at mount');
});

/* ---------------- 7. wheel path is camera-only -------------------------- */

test('the wheel listener does only the camera transition', () => {
  const band = slice(main, 'function installBandTakeover()', '/** Owner wheel preference');
  const wheel = band.slice(band.indexOf('const onWheel'), band.indexOf('window.addEventListener(\'wheel\', onWheel'));
  assert.ok(wheel.indexOf('noteScrollGesture()') < wheel.indexOf('const rate'), 'the gesture window is marked first');
  // Per-tick reads are per-gesture caches, not fresh layout/projection: the
  // tick hands off to beginWheelGesture() (once per burst) and the per-frame
  // writer; the onWheel body itself measures nothing.
  assert.ok(wheel.includes('beginWheelGesture(e, z, dy)'), 'proximity/rect are cached once per burst');
  assert.ok(!wheel.includes('proximityInfo()'), 'no per-tick proximity projection');
  assert.ok(!wheel.includes('getBoundingClientRect()'), 'no forced layout per tick');
  // The heavy call sites still exist, but they are gated.
  assert.ok(!wheel.includes('onOpsSettle'), 'the wheel path never drives the ops gate (settle events do)');
  assert.ok(!wheel.includes('ensureMapOpsLayer'), 'the wheel path never mounts the ops layer');
  const early = slice(main, 'function earlyBootTwin()', '/** CACHE-FAST retarget gate');
  assert.ok(early.includes("deferHeavyWhileScrolling('twinboot'"), 'an iframe boot queues for the settle');
});

test('every heavy loader queues for the settle window', () => {
  const gates = [
    ['function prefetchSatTiles(', 'function warmSatLadder(', "'sat'"],
    ['function prefetchDemTiles(', 'function warmDemLadder(', "'dem'"],
    ['function warmVectorTiles(', 'function warmOutboundLevel(', "'vector'"],
    ['function warmOutboundLevel(', 'function noteZoomDirection', "'outbound'"],
    ['function preloadTwinShellIdle(', '/** Handoff-4 Lane A seeded reveal', "'twinshell'"],
    ['function ensureMapOpsLayer(', '/** Site-only speculative warm', "'opslayer'"],
  ];
  for (const [open, close, key] of gates) {
    const body = slice(main, open, close);
    assert.ok(body.includes('deferHeavyWhileScrolling('), `${open} is gesture-gated`);
    assert.ok(body.includes(key), `${open} queues under ${key}`);
  }
  const settle = Number((main.match(/const GESTURE_SETTLE_MS = (\d+);/) ?? [])[1]);
  assert.ok(settle >= 180 && settle <= 300, `settle window 180-300ms, got ${settle}`);
  assert.ok(main.includes('requestIdleCallback(run'), 'the queue flushes on idle');
});

test('marker layout is a settle job, not a wheel-tick job', () => {
  assert.ok(opsMarkers.includes('isGesturing = null'), 'the layer takes the wheel predicate');
  const move = slice(opsMarkers, 'const onMove = () => {', "map.on('move', onMove);");
  assert.ok(move.includes('isGesturing()'), 'the move repaint checks the gesture window');
  assert.ok(move.includes('settleRepaint = true'), 'and defers the paint');
  const settle = slice(opsMarkers, 'const onSettle = () => {', "map.on('moveend', onSettle);");
  assert.ok(settle.includes('settleRepaint'), 'the settle repaint flushes it');
  assert.ok(slice(main, 'function ensureMapOpsLayer()', '/** Site-only speculative warm')
    .includes('isGesturing: () =>'), 'the host passes the predicate');
});

/* ---------------- 6. crew route memo ------------------------------------ */

// A synthetic footpath with a right-angle corner: a straight-line (diagonal)
// interpolation would put the midpoint at (50,50); the road route must put it
// ON the path, at the corner (0,100).
const L_PATH = { layers: { paths: [{ pts: [[0, 0], [0, 100], [100, 100]] }] } };
const stations = [
  { id: 'wo-a', x: 0, z: 0 },
  { id: 'wo-b', x: 100, z: 100 },
];
const crew = { id: 'crew-test', label: 'Crew T', route: ['wo-a', 'wo-b'], speedMps: 3, pingEveryMs: 1000, staleAfterMs: 1000 };
const T0 = 1_000_000; // jitter-free (no CREW_JITTER entry for this id)

test('crew routes follow the road, not the diagonal', () => {
  _resetRouteCacheForTest();
  const graph = buildRoadGraph(L_PATH);
  // phase 22500 of the 2x45s rotation == exactly half of leg 0.
  const tHalf = CREW_DEFAULT_DWELL_MS * 2 + CREW_DEFAULT_DWELL_MS / 2;
  const mid = crewPositionAt(crew, stations, tHalf, { roadGraph: graph });
  assert.equal(mid.moving, true, 'a routed leg is walking');
  assert.ok(Math.abs(mid.x) < 1e-6 && Math.abs(mid.z - 100) < 1e-6, `midpoint sits on the corner, got ${mid.x},${mid.z}`);
  // The corner is the boundary of the first segment, so the arriving segment
  // owns the heading (south->north = 180), never the diagonal's 45.
  assert.ok(Math.abs(mid.headingDeg - 180) < 1e-6, `heading is the road segment, got ${mid.headingDeg}`);
  assert.ok(Math.abs(mid.headingDeg - 45) > 1, 'never the station-to-station bearing');
  // Not the straight station-to-station diagonal a naive lerp would draw.
  assert.ok(Math.abs(mid.x - mid.z) > 1, 'never on the (t,t) diagonal');
});

test('one Dijkstra per leg: the frame interpolates the memo', () => {
  _resetRouteCacheForTest();
  const graph = buildRoadGraph(L_PATH);
  const opts = { roadGraph: graph };
  // 200 frames inside ONE leg: the route is built once, never again.
  for (let i = 0; i < 200; i++) {
    crewPositionAt(crew, stations, T0 + (i * CREW_DEFAULT_DWELL_MS) / 400, opts);
  }
  const stats = _routeCacheStats();
  assert.equal(stats.computations, 1, 'exactly one route computation for the leg');
  assert.equal(stats.hits, 199, 'every other frame is a memo hit');
  // The same leg with the same graph keeps hitting (a second layer/tick).
  crewPositionAt(crew, stations, T0 + 10, opts);
  assert.equal(_routeCacheStats().computations, 1, 'no recompute across callers');
  // A reloaded graph is a new identity: it computes its own route, and the
  // old one is unreachable (WeakMap — never survives a reload).
  const reloaded = buildRoadGraph(L_PATH);
  crewPositionAt(crew, stations, T0 + 10, { roadGraph: reloaded });
  assert.equal(_routeCacheStats().computations, 2, 'a new graph computes its own leg exactly once');
});

test('route geometry is deterministic (same t, same point, before/after memo)', () => {
  _resetRouteCacheForTest();
  const graph = buildRoadGraph(L_PATH);
  const t = T0 + 1234;
  const cold = crewPositionAt(crew, stations, t, { roadGraph: graph });
  const warm = crewPositionAt(crew, stations, t, { roadGraph: graph });
  assert.deepEqual(warm, cold, 'memoised interpolation is bit-identical');
  const fresh = crewPositionAt(crew, stations, t, { roadGraph: buildRoadGraph(L_PATH) });
  assert.deepEqual(fresh, cold, 'a rebuilt graph yields the same point');
});

test('the memo is bounded and a miss without a route does not re-run Dijkstra', () => {
  _resetRouteCacheForTest();
  const graph = buildRoadGraph(L_PATH);
  // Unroutable: both ends snap to the same node -> a stable miss, cached.
  const same = [
    { id: 'wo-a', x: 0, z: 0 },
    { id: 'wo-a2', x: 0, z: 0.02 },
  ];
  for (let i = 0; i < 50; i++) crewPositionAt(crew, same, T0 + i, { roadGraph: graph });
  assert.equal(_routeCacheStats().computations, 0, 'no route was built');
  const at = _routeCacheStats();
  assert.equal(at.hits, 49, 'the stable miss is memoised after the first build attempt');
  assert.ok(at.maxLegs <= 64, 'the LRU is bounded');
});
