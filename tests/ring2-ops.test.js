// tests/ring2-ops.test.js — Phase 05 Tasks 24-28 contracts.
//
// Pins the ops layer's honesty and round-trips without a browser:
//   - v1 markers resolve only through registry keys (no invented coordinates)
//   - twin URL carries the selected asset/WO and parses back
//   - FOCUS projects the anchor < 5 px at NEAR for every facility class
//   - all 16 WO fixtures resolve and each crew route covers its stations
//   - WO diamonds are painted only for the selected WO (0 by default)
//   - selection state survives a storage round-trip
//   - crews hold a station, keep a compass heading and age their pings
//   - no route/trail geometry exists anywhere: no canvas, no 2d context calls,
//     no TRAILS control — crew dots are the only spatial claim
//   - pure modules stay DOM/three-free
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';

// The layer + panel import their stylesheets side-effect only; map `.css` to
// an empty module so the DOM regression below can mount the real modules.
register('./css-stub-loader.mjs', import.meta.url);
import * as THREE from 'three';
import { buildRegistry } from '../src/ring2/assets/registry.js';
import {
  OPS_MARKERS, OPS_MARKER_TYPES, UNPLACED_MARKER_TYPES,
  markerAnchors, markerForKey, markerSetStats,
} from '../src/ring2/ops/markers.js';
import {
  WO_FIXTURES, WO_META, woAnchors, routeStations, woRows,
  woStatusAtDay, workOrderById,
} from '../src/ring2/ops/workorders.js';
import {
  CREWS, CREW_SEED, CREW_STALE_AFTER_MS, allCrewStates, crewPingAt,
  crewStateAt, crewPositionAt, headingFor, formatPingAge,
} from '../src/ring2/ops/crews.js';
import { focusPoseFor, focusErrorPx, FOCUS_TOLERANCE_PX, spanOf } from '../src/ring2/ops/focus.js';
import {
  emptyOpsState, isAssetKey, isWorkOrderId, mergeOpsState, normalizeOpsState,
  parseOpsState, readOpsState, serializeOpsState, writeOpsState,
} from '../src/ring2/ops/state.js';
import {
  twinUrl, parseAssetParam, parseWoParam, isTwinAssetKey, isTwinWorkOrderId,
  buildTwinRetargetMessage, parseTwinRetargetFrame,
} from '../src/map/twinlink.js';

const readJson = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const payload = readJson('../public/data/sangachal-assets.json');
const registry = buildRegistry(payload.records);
const T0 = Date.UTC(2026, 11, 7, 12, 0, 0);

/* ---------------- Task 24: markers on real geometry ---------------- */

test('v1 marker vocabulary is ported with all four signatures', () => {
  assert.deepEqual(Object.keys(OPS_MARKER_TYPES).sort(), [
    'compressor', 'terminal', 'valve', 'wellhead',
  ]);
  for (const [type, sig] of Object.entries(OPS_MARKER_TYPES)) {
    assert.ok(['rect', 'circle'].includes(sig.shape), `${type}: shape`);
    assert.ok(Number.isFinite(sig.angle) && Number.isFinite(sig.spacing), `${type}: hatch`);
    assert.ok(typeof sig.label === 'string' && sig.label.length > 0, `${type}: label`);
  }
  assert.match(UNPLACED_MARKER_TYPES.wellhead, /no surveyed wellhead\/sensor/);
});

test('every marker instance resolves to a real registry key and x/z', () => {
  assert.ok(OPS_MARKERS.length >= 3);
  assert.equal(new Set(OPS_MARKERS.map((m) => m.id)).size, OPS_MARKERS.length, 'unique ids');
  assert.equal(new Set(OPS_MARKERS.map((m) => m.key)).size, OPS_MARKERS.length, 'unique keys');

  const anchors = markerAnchors(OPS_MARKERS, registry);
  assert.equal(anchors.length, OPS_MARKERS.length);
  for (const anchor of anchors) {
    const record = registry.byKey.get(anchor.key);
    assert.ok(record, `missing ${anchor.key}`);
    assert.equal(anchor.x, record.x, `${anchor.key}: x is the registry x`);
    assert.equal(anchor.z, record.z, `${anchor.key}: z is the registry z`);
    assert.equal(anchor.lat, record.lat, `${anchor.key}: lat`);
    assert.equal(anchor.lon, record.lon, `${anchor.key}: lon`);
    assert.equal(anchor.label, record.name, `${anchor.key}: label is the record name`);
    assert.ok(['compressor', 'valve', 'terminal', 'wellhead'].includes(anchor.type));
  }

  assert.equal(markerForKey('t0:hall-scp-compressor')?.type, 'compressor');
  assert.equal(markerForKey('nope'), null);
  assert.throws(() => markerAnchors([{ ...OPS_MARKERS[0], key: 'osm:tank:1' }], registry), /unknown asset key/);
});

test('marker census: 4 placed, wellhead honestly unplaced', () => {
  const stats = markerSetStats();
  assert.equal(stats.total, 4);
  assert.deepEqual(stats.byType, { compressor: 1, valve: 2, terminal: 1 });
  assert.equal(stats.unplaced.wellhead.length > 0, true);
});

/* ---------------- Task 24: twin URL round-trip ---------------- */

test('twin URL carries the selected asset key + WO and parses back', () => {
  const frame = {
    cx: 49.48127, cy: 40.201262, z: 12.3, bearing: -12.5, pitch: 40,
    asset: 'osm:tank:551996655', wo: 'wo-03-010',
  };
  const url = twinUrl('87283472bffffff', frame);
  const query = new URLSearchParams(url.split('?')[1]);
  assert.equal(query.get('asset'), 'osm:tank:551996655');
  assert.equal(query.get('wo'), 'wo-03-010');
  assert.equal(parseAssetParam(`?${url.split('?')[1]}`), 'osm:tank:551996655');
  assert.equal(parseWoParam(`?${url.split('?')[1]}`), 'wo-03-010');

  assert.equal(isTwinAssetKey('t0:crude-tank-1'), true);
  assert.equal(isTwinAssetKey('zone:flare-clearance'), true);
  assert.equal(isTwinAssetKey('javascript:alert(1)'), false);
  assert.equal(isTwinWorkOrderId('wo-03-001'), true);
  assert.equal(isTwinWorkOrderId('WO-3'), false);
});

test('twin URL drops invalid selection values instead of encoding them', () => {
  const url = twinUrl('87283472bffffff', {
    cx: 1, cy: 2, z: 3,
    asset: 'javascript:alert(1)',
    wo: 'not-a-wo',
  });
  assert.doesNotMatch(url, /asset=/);
  assert.doesNotMatch(url, /wo=/);
  assert.equal(parseAssetParam('?asset=javascript:alert(1)'), null);
  assert.equal(parseWoParam('?wo=nope'), null);
  assert.equal(parseAssetParam(''), null);
  assert.equal(parseWoParam(''), null);
});

test('a selected key resolves in the registry after the URL trip', () => {
  const key = 'osm:tank:551996655';
  const url = twinUrl('87283472bffffff', { cx: 1, cy: 2, z: 3, asset: key });
  const back = parseAssetParam(`?${url.split('?')[1]}`);
  assert.equal(back, key);
  assert.equal(registry.byKey.get(back).key, key);
});

test('a warm-shell retarget carries the same selection (no navigation)', () => {
  const msg = buildTwinRetargetMessage({
    cx: 49.48127, cy: 40.201262, z: 12.4,
    asset: 't0:crude-tank-1', wo: 'wo-03-002',
  });
  const frame = parseTwinRetargetFrame(msg);
  assert.equal(frame.asset, 't0:crude-tank-1');
  assert.equal(frame.wo, 'wo-03-002');
  const dirty = buildTwinRetargetMessage({ cx: 1, cy: 2, z: 3, asset: 'x', wo: 'y' });
  const clean = parseTwinRetargetFrame(dirty);
  assert.equal(clean.asset, undefined);
  assert.equal(clean.wo, undefined);
});

/* ---------------- Task 25/26: focus lands < 5 px ---------------- */

function cameraForPose(pose, width = 1440, height = 900, fovDeg = 36.87) {
  const camera = new THREE.PerspectiveCamera(fovDeg, width / height, 1, 50000);
  camera.position.set(pose.position.x, pose.position.y, pose.position.z);
  camera.lookAt(pose.target.x, pose.target.y, pose.target.z);
  camera.updateMatrixWorld();
  return camera;
}

function projectedPx(record, pose, camera, width = 1440, height = 900) {
  const p = new THREE.Vector3(record.x, pose.target.y, record.z).project(camera);
  return Math.hypot((p.x * width) / 2, (p.y * height) / 2);
}

test('FOCUS projects the anchor well inside the 5 px budget at NEAR', () => {
  assert.equal(FOCUS_TOLERANCE_PX, 5);
  const samples = [
    registry.byKey.get('t0:crude-tank-1'),
    registry.byKey.get('t0:hall-scp-compressor'),
    registry.byKey.get('t0:flare-stack'),
    registry.byKey.get('osm:tank:551996655'),
    registry.list.find((r) => r.cls === 'building' && r.source === 'osm'),
    registry.byKey.get('zone:flare-clearance'),
  ];
  for (const record of samples) {
    assert.ok(record, 'sample record');
    const pose = focusPoseFor(record, { groundY: 0, minDistance: 250 });
    assert.ok(pose, `${record.key}: pose`);
    assert.equal(pose.target.x, record.x);
    assert.equal(pose.target.z, record.z);
    assert.ok(pose.range >= 450 && pose.range <= 2600, `${record.key}: range`);
    const camera = cameraForPose(pose);
    const px = projectedPx(record, pose, camera);
    assert.ok(px < FOCUS_TOLERANCE_PX, `${record.key}: ${px.toFixed(3)} px`);
    // the pure law agrees with the three camera
    const lawPx = focusErrorPx(record, pose, { fovDeg: 36.87, width: 1440, height: 900 });
    assert.ok(Math.abs(lawPx - px) < 0.05, `${record.key}: law ${lawPx} vs camera ${px}`);
  }
});

test('FOCUS range respects the orbit floor and the record size', () => {
  const record = registry.byKey.get('t0:flare-stack');
  const pose = focusPoseFor(record, { groundY: 12, minDistance: 1800 });
  assert.equal(pose.range, 1800);
  assert.equal(pose.target.y, 12);
  assert.equal(spanOf(record), 107);
  assert.equal(focusPoseFor(null), null);
  assert.equal(focusPoseFor({ x: NaN, z: 0 }), null);
});

/* ---------------- Task 27: WO spatial stations (no route lines) ---------- */

test('all 16 WO fixtures resolve to real asset anchors', () => {
  assert.equal(WO_FIXTURES.length, 16);
  assert.equal(WO_META.count, 16);
  assert.equal(WO_META.source, 'fixture');
  assert.match(WO_META.label, /FIXTURE/);

  const anchors = woAnchors(registry);
  assert.equal(anchors.length, 16);
  assert.equal(new Set(anchors.map((a) => a.id)).size, 16);
  for (const anchor of anchors) {
    const record = registry.byKey.get(anchor.assetKey);
    assert.ok(record, `${anchor.id}: ${anchor.assetKey}`);
    assert.equal(anchor.x, record.x);
    assert.equal(anchor.z, record.z);
  }
  assert.equal(workOrderById('wo-03-001').assetKey, 'osm:tank:552000931');
  assert.equal(workOrderById('nope'), null);
});

test('crew routes resolve to stations and cover every fixture exactly once', () => {
  const ids = [];
  for (const crew of CREWS) {
    const stations = routeStations(registry, crew.route);
    assert.ok(stations.length >= 2, `${crew.id}: stations`);
    for (const station of stations) {
      // A station is a POINT (its WO anchor) — no legs, bearings or segments.
      assert.ok(Number.isFinite(station.x) && Number.isFinite(station.z), `${crew.id}: x/z`);
      assert.equal(typeof station.id, 'string');
      assert.equal(station.segments, undefined, `${crew.id}: no segment list on a station`);
      assert.equal(station.legs, undefined, `${crew.id}: no leg list on a station`);
    }
    ids.push(...stations.map((a) => a.id));
  }
  assert.equal(ids.length, 16);
  assert.equal(new Set(ids).size, 16);
  assert.deepEqual(ids.slice().sort(), WO_FIXTURES.map((wo) => wo.id).sort());
  assert.throws(() => routeStations(registry, ['wo-99-999']), /unknown work-order id/);
});

test('route geometry is gone from the pure ops modules', async () => {
  const crews = await import('../src/ring2/ops/crews.js');
  const workorders = await import('../src/ring2/ops/workorders.js');
  assert.equal(crews.routeGeometry, undefined, 'crews.js exports no routeGeometry');
  assert.equal(workorders.trailForRoute, undefined, 'workorders.js exports no trailForRoute');
  const crewSrc = readFileSync(new URL('../src/ring2/ops/crews.js', import.meta.url), 'utf8');
  assert.doesNotMatch(crewSrc, /trail/i, 'crews.js has no trail vocabulary');
  assert.doesNotMatch(crewSrc, /routeGeometry/, 'crews.js has no route geometry');
});

test('WO rows change status as the 30-day window advances', () => {
  const wo = workOrderById('wo-03-001'); // open 1, done 5
  assert.equal(woStatusAtDay(wo, 0), 'open');
  assert.equal(woStatusAtDay(wo, 5), 'done');
  const mid = workOrderById('wo-03-009'); // open 10, due 17, done 22
  assert.equal(woStatusAtDay(mid, 17), 'due');
  assert.equal(woStatusAtDay(mid, 2), 'open');
  const rows = woRows(3);
  assert.equal(rows.length, 16);
  assert.ok(rows.every((row) => row.id && row.title && row.assetKey && row.status));
  const feedRows = woRows(3, [{ id: 'wo-03-001', title: 'x', assetKey: 'osm:tank:552000931', status: 'in_progress', progress: 0.5 }]);
  assert.equal(feedRows[0].status, 'due');
});

/* ---------------- Task 27/24: selection persistence ---------------- */

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    _map: map,
  };
}

test('selection state survives a storage round-trip', () => {
  const store = fakeStorage();
  const next = writeOpsState({ asset: 't0:crude-tank-1', wo: 'wo-03-001' }, store);
  assert.deepEqual(next, { asset: 't0:crude-tank-1', wo: 'wo-03-001' });
  assert.deepEqual(readOpsState(store), next);

  const json = serializeOpsState(next);
  assert.deepEqual(parseOpsState(json), next);
  assert.deepEqual(parseOpsState('not json'), emptyOpsState());
  assert.deepEqual(parseOpsState('{"v":99,"asset":"t0:x"}'), emptyOpsState());
  assert.deepEqual(readOpsState(null), emptyOpsState());
  assert.deepEqual(readOpsState(fakeStorage()), emptyOpsState());
});

test('state normalisation rejects non-registry keys', () => {
  assert.equal(isAssetKey('osm:tank:551996655'), true);
  assert.equal(isAssetKey('osm:tank:551996655#2'), true);
  assert.equal(isAssetKey('javascript:alert(1)'), false);
  assert.equal(isAssetKey('t0:crude-tank-1;rm -rf'), false);
  assert.equal(isWorkOrderId('wo-03-001'), true);
  assert.equal(isWorkOrderId('wo-3-1'), false);
  assert.deepEqual(
    normalizeOpsState({ asset: 'nope', wo: 'x', extra: 1 }),
    { asset: null, wo: null },
  );
  assert.deepEqual(
    mergeOpsState({ asset: 't0:crude-tank-1', wo: 'wo-03-001' }, { wo: null }),
    { asset: 't0:crude-tank-1', wo: null },
  );
});

/* ---------------- Task 28: crews ---------------- */

test('crews are seeded, modelled and hold a WO station deterministically', () => {
  assert.equal(CREW_SEED, 0x5a17e05);
  const stationsByCrew = Object.fromEntries(
    CREWS.map((crew) => [crew.id, routeStations(registry, crew.route)]),
  );
  const a = allCrewStates(stationsByCrew, T0);
  const b = allCrewStates(stationsByCrew, T0);
  assert.deepEqual(a, b, 'same t -> same state');
  assert.equal(a.length, 3);
  for (const state of a) {
    assert.equal(state.modeled, true);
    assert.equal(state.fixture, true);
    assert.ok(Number.isFinite(state.x) && Number.isFinite(state.z));
    assert.ok(state.headingDeg >= 0 && state.headingDeg < 360, `${state.id}: heading`);
    assert.ok(Number.isFinite(state.pingAgeMs) && state.pingAgeMs >= 0);
    assert.match(state.label, /^Crew [ABC]$/, 'no personal names');
  }

  // The dot is never between stations: at any sampled second it sits exactly
  // on one of its own WO anchors (no interpolated diagonal position).
  const crewA = CREWS[0];
  const stations = stationsByCrew[crewA.id];
  const onStation = (state) => stations.some((s) => s.x === state.x && s.z === state.z);
  for (let s = 0; s < 600; s += 7) {
    const state = crewStateAt(crewA, stations, T0 + s * 1000);
    assert.equal(onStation(state), true, `t+${s}s: off-station position ${state.x},${state.z}`);
    assert.equal(state.moving, false, 'a station ping never claims walking');
    assert.ok(stations.some((st) => st.id === state.stationId), 'station id names a WO');
  }

  // It does advance between stations over a rotation (6 x 45 s dwell).
  const first = crewPositionAt(crewA, stations, T0);
  let advanced = null;
  for (let s = 0; s < 6 * 45; s += 5) {
    const next = crewPositionAt(crewA, stations, T0 + s * 1000);
    if (next.stationId !== first.stationId) { advanced = next; break; }
  }
  assert.ok(advanced, 'crew-a advances to another WO station within one rotation');
  const from = stations.find((st) => st.id === first.stationId);
  const expected = headingFor(advanced.x - from.x, advanced.z - from.z);
  const delta = Math.abs(((advanced.headingDeg - expected + 540) % 360) - 180);
  assert.ok(delta < 1, `heading ${advanced.headingDeg} vs arrival bearing ${expected}`);
});

test('ping age visibly ages and crew-c is stale at a glance', () => {
  let live = null;
  for (let s = 0; s < 8; s++) {
    const ping = crewPingAt(CREWS[0], T0 + s * 1000);
    if (ping.ageMs < 3000) { live = { t: T0 + s * 1000, ping }; break; }
  }
  assert.ok(live, 'found a fresh ping');
  const later = crewPingAt(CREWS[0], live.t + 1000);
  assert.equal(later.ageMs, live.ping.ageMs + 1000);
  assert.equal(later.stale, false);

  let stale = null;
  for (let s = 0; s < 1000; s += 17) {
    const ping = crewPingAt(CREWS[2], T0 + s * 1000);
    if (ping.stale) { stale = ping; break; }
  }
  assert.ok(stale, 'crew-c reaches a stale ping');
  assert.ok(stale.ageMs > CREW_STALE_AFTER_MS);
  assert.equal(formatPingAge(stale.ageMs).includes('m'), true);
  assert.equal(formatPingAge(12_000), '12s');
  assert.equal(formatPingAge(125_000), '2m 5s');

  const stationsByCrew = Object.fromEntries(
    CREWS.map((crew) => [crew.id, routeStations(registry, crew.route)]),
  );
  const states = allCrewStates(stationsByCrew, T0);
  assert.equal(states.find((s) => s.id === 'crew-c').status === 'stale' || states.find((s) => s.id === 'crew-c').status !== 'moving', true);
});

/* ---------------- Task 28 regression: crew markers actually place ------- */
//
// The layer keeps crew elements as {btn, arrow, age} in `crewEls`, but
// `place(node, …)` writes `node.style.transform`. The old code passed the
// registry entry, so the first crew threw "Cannot set properties of undefined
// (setting 'transform')" inside update(), the frame aborted, and all three
// `.ops-crew` markers stayed at transform:null (see the Gate-5 probe). This
// mounts the real layer in a minimal DOM and pins the browser-visible result.

const drawCalls = { contexts: 0, canvases: 0 };

class FakeEl {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parent = null;
    this.attributes = {};
    this.dataset = {};
    this.style = { setProperty(k, v) { this[k] = v; } };
    this._className = '';
    this._text = '';
    this._listeners = {};
  }
  get className() { return this._className; }
  set className(v) { this._className = String(v); }
  get textContent() { return this._text; }
  set textContent(v) {
    this._text = String(v);
    if (v === '') this.children = [];
  }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return this.attributes[k] ?? null; }
  appendChild(c) { c.parent = this; this.children.push(c); return c; }
  addEventListener(t, fn) { (this._listeners[t] ??= []).push(fn); }
  removeEventListener() {}
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
  querySelector(sel) {
    const cls = sel.replace(/^\./, '');
    return fakeFind(this, (n) => n !== this && n.className.split(/\s+/).includes(cls));
  }
  getContext() { drawCalls.contexts++; return null; }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 1440, bottom: 900, width: 1440, height: 900 };
  }
}

function fakeFind(root, pred) {
  if (pred(root)) return root;
  for (const child of root.children) {
    const hit = fakeFind(child, pred);
    if (hit) return hit;
  }
  return null;
}

function fakeFindAll(root, pred, out = []) {
  if (pred(root)) out.push(root);
  for (const child of root.children) fakeFindAll(child, pred, out);
  return out;
}

const fakeDoc = {
  createElement: (tag) => {
    if (String(tag).toLowerCase() === 'canvas') drawCalls.canvases++;
    return new FakeEl(tag);
  },
  addEventListener: () => {},
  removeEventListener: () => {},
  fullscreenElement: null,
};
globalThis.document ??= fakeDoc;
globalThis.getComputedStyle ??= () => ({ getPropertyValue: () => '' });

function twinLayerHarness() {
  const container = new FakeEl('div');
  const camera = new THREE.PerspectiveCamera(36.87, 1440 / 900, 1, 50000);
  camera.position.set(0, 26000, 0.03);
  camera.lookAt(0, -10, 0);
  camera.updateMatrixWorld();
  return { container, camera };
}

const parseTranslate = (transform) => {
  const m = /translate3d\((-?[\d.]+)px,\s*(-?[\d.]+)px/.exec(String(transform));
  return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
};

test('every crew marker is placed on screen with a distinct position', async () => {
  const { createTwinOpsLayer } = await import('../src/ring2/ops/twin-layer.js');
  const { container, camera } = twinLayerHarness();
  const layer = createTwinOpsLayer({ container, camera, registry });
  layer.setActive(true);

  assert.equal(layer.update(), true, 'a frame completes with crews mounted');
  assert.equal(layer.stats().crews, 3);

  const markers = fakeFindAll(container, (n) => n.className === 'ops-crew');
  assert.equal(markers.length, 3, 'three modelled crew markers');

  const placed = markers.map((node) => {
    assert.match(String(node.style.transform), /^translate3d\(/,
      `${node.dataset.crew}: transform is written (was null before the fix)`);
    const p = parseTranslate(node.style.transform);
    assert.ok(p, `${node.dataset.crew}: transform parses`);
    assert.equal(node.style.opacity, '1', `${node.dataset.crew}: visible`);
    assert.equal(node.style.pointerEvents, 'auto', `${node.dataset.crew}: hittable`);
    return { id: node.dataset.crew, ...p };
  });

  assert.equal(new Set(placed.map((p) => `${p.x},${p.y}`)).size, 3,
    `crew markers must not stack: ${JSON.stringify(placed)}`);
  for (const p of placed) {
    assert.ok(p.x > 0 && p.x < 1440, `${p.id}: x ${p.x} inside the layer`);
    assert.ok(p.y > 0 && p.y < 900, `${p.id}: y ${p.y} inside the layer`);
  }
  layer.dispose();
});

test('stale crew-c paints data-stale + a STALE row, and keeps its position', async () => {
  const { createTwinOpsLayer } = await import('../src/ring2/ops/twin-layer.js');
  const { mountOpsPanel } = await import('../src/ring2/ops/ops-panel.js');
  const { container, camera } = twinLayerHarness();
  const layer = createTwinOpsLayer({ container, camera, registry });
  layer.setActive(true);
  layer.update();
  let staleT = null;
  for (let s = 0; s < 2000; s += 17) {
    const ping = crewPingAt(CREWS[2], T0 + s * 1000);
    if (ping.stale) { staleT = T0 + s * 1000; break; }
  }
  assert.ok(staleT, 'crew-c reaches a stale ping inside the window');
  layer.refreshCrews(staleT);

  const marker = fakeFindAll(container, (n) => n.className === 'ops-crew')
    .find((n) => n.dataset.crew === 'crew-c');
  assert.ok(marker, 'crew-c marker mounted');
  assert.equal(marker.dataset.stale, 'true', 'stale marker is flagged');
  assert.match(String(marker.style.transform), /^translate3d\(/,
    'refreshCrews must not clobber the placement it does not own');
  const age = fakeFind(marker, (n) => n.className === 'ops-crew__age');
  assert.match(age.textContent, /m/, `aged ping reads in minutes: ${age.textContent}`);
  assert.match(marker.title, /STALE/i, 'title names the stale status');

  // The same states drive the WO/crew list row (the text side of the layer).
  const root = new FakeEl('div');
  const panel = mountOpsPanel(root, { registry, getCrewStates: () => layer.crewStates() });
  panel.setCrewStates(layer.crewStates());
  const rows = fakeFindAll(root, (n) => n.className === 'ops-crew-row');
  assert.equal(rows.length, 3);
  const staleRow = rows.find((n) => n.dataset.crew === 'crew-c');
  assert.equal(staleRow.dataset.stale, 'true', 'crew row is flagged stale');
  assert.equal(fakeFind(staleRow, (n) => n.className === 'ops-crew-row__status').textContent, 'STALE');
  assert.equal(rows.filter((n) => n.dataset.stale === 'true').length, 1, 'only crew-c is stale');

  panel.dispose();
  layer.dispose();
});

test('twin ops layer: only the selected WO diamond paints', async () => {
  const { createTwinOpsLayer } = await import('../src/ring2/ops/twin-layer.js');
  const { container, camera } = twinLayerHarness();
  const layer = createTwinOpsLayer({ container, camera, registry });
  layer.setActive(true);
  layer.update();

  const stats = layer.stats();
  assert.equal(stats.workOrders, 16, 'all 16 WO fixtures stay mounted');
  assert.equal(stats.visibleWorkOrders, 0, 'zero WO diamonds by default');
  assert.equal(stats.visibleFacilities, 4, 'four facility nodes visible');
  assert.equal(stats.visibleCrews, 3, 'three crew dots visible');

  const woMarkers = fakeFindAll(container, (n) => n.className === 'ops-mark ops-mark--wo');
  assert.equal(woMarkers.length, 16);
  assert.equal(woMarkers.filter((n) => !n.hidden).length, 0,
    'regression: 16 default WO diamonds must not paint');
  assert.ok(woMarkers.every((n) => n.style.pointerEvents === 'none'),
    'hidden WO diamonds take no pointer hits');

  const wo = workOrderById('wo-03-010');
  const record = registry.byKey.get(wo.assetKey);
  layer.setSelected(record.key, wo.id);
  const shown = woMarkers.filter((n) => !n.hidden);
  assert.equal(shown.length, 1, 'selecting a WO shows exactly one diamond');
  assert.equal(shown[0].dataset.wo, wo.id);
  assert.equal(shown[0].style.pointerEvents, 'auto', 'selected diamond is hittable');
  assert.match(String(shown[0].style.transform), /^translate3d\(/, 'selected diamond is placed');
  assert.equal(layer.stats().visibleWorkOrders, 1);

  layer.setSelected(record.key, null);
  assert.equal(woMarkers.filter((n) => !n.hidden).length, 0, 'deselect hides the diamond');
  assert.equal(layer.stats().visibleWorkOrders, 0);

  // Facility nodes + crew dots survive the WO show/hide cycle.
  assert.equal(fakeFindAll(container, (n) =>
    n.className.includes('ops-mark--facility') && !n.hidden).length, 4);
  assert.equal(fakeFindAll(container, (n) => n.className === 'ops-crew' && !n.hidden).length, 3);

  layer.dispose();
});

/* ---------------- regression: crew routes are gone, dots remain --------- */

test('no trail canvas, no route lines, no TRAILS control — crew dots survive', async () => {
  drawCalls.contexts = 0;
  drawCalls.canvases = 0;
  const { createTwinOpsLayer } = await import('../src/ring2/ops/twin-layer.js');
  const { mountOpsPanel } = await import('../src/ring2/ops/ops-panel.js');
  const { container, camera } = twinLayerHarness();
  const layer = createTwinOpsLayer({ container, camera, registry });
  layer.setActive(true);
  for (let i = 0; i < 4; i++) assert.equal(layer.update(), true);
  layer.refreshCrews(T0);

  // Zero pixels could ever come from a removed route path: no canvas element
  // is created and no 2d context is requested, at mount or across frames.
  const canvases = fakeFindAll(container, (n) => n.tagName === 'CANVAS');
  assert.equal(canvases.length, 0, `no canvas in the twin ops layer: ${canvases.length}`);
  assert.equal(fakeFindAll(container, (n) => /\bops-trails\b/.test(n.className)).length, 0);
  assert.equal(drawCalls.canvases, 0, 'createElement("canvas") was never called');
  assert.equal(drawCalls.contexts, 0, 'getContext("2d") was never called');

  // The layer is markers only: one child wrapper above the buttons.
  assert.equal(layer.el.children.length, 1, 'layer holds only .ops-twin-markers');
  assert.equal(layer.el.children[0].className, 'ops-twin-markers');

  // Crew dots + their short heading arrow are still mounted and placed.
  const crews = fakeFindAll(container, (n) => n.className === 'ops-crew');
  assert.equal(crews.length, 3, 'three crew dots remain');
  const arrows = fakeFindAll(container, (n) => n.className === 'ops-crew__heading');
  assert.equal(arrows.length, 3, 'three heading arrows remain');
  for (const node of crews) {
    assert.match(String(node.style.transform), /^translate3d\(/, 'crew dot is placed');
    const arrow = fakeFind(node, (n) => n.className === 'ops-crew__heading');
    assert.ok(arrow, `${node.dataset.crew}: heading arrow nested in the dot`);
    assert.match(String(arrow.style.transform), /^rotate\(-?[\d.]+deg\)$/, 'heading arrow is rotated');
  }

  // Panel: no route toggle anywhere, and no copy naming one.
  const root = new FakeEl('div');
  const panel = mountOpsPanel(root, { registry, getCrewStates: () => layer.crewStates() });
  panel.setCrewStates(layer.crewStates());
  assert.equal(fakeFindAll(root, (n) => n.dataset.testid === 'ops-trails-toggle').length, 0,
    'no ops-trails-toggle control');
  const copy = fakeFindAll(root, () => true).map((n) => String(n.textContent ?? ''));
  assert.equal(copy.some((t) => /TRAILS|CREW TRACK/i.test(t)), false,
    `no route-toggle copy: ${copy.filter((t) => /TRAILS|CREW TRACK/i.test(t)).join(' | ')}`);
  assert.equal(fakeFindAll(root, (n) => n.className === 'ops-crew-row').length, 3,
    'crew rows still render');

  // Source + stylesheet carry no trail path left to resurrect.
  const sources = [
    '../src/ring2/ops/twin-layer.js',
    '../src/ring2/ops/ops-panel.js',
    '../src/ring2/ops/crews.js',
    '../src/ring2/ops/workorders.js',
    '../src/map/ops-markers.js',
    '../src/ring2/ops/ops.css',
  ];
  for (const rel of sources) {
    const src = readFileSync(new URL(rel, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /trail|drawTrails|routeGeometry|geometries/i, `${rel}: no trail/geometry code`);
  }
  const opsCss = readFileSync(new URL('../src/ring2/ops/ops.css', import.meta.url), 'utf8');
  assert.doesNotMatch(opsCss, /ops-trails|ops-map-trails|ops-panel__trails/, 'no trail canvas/toggle selectors');

  panel.dispose();
  layer.dispose();
});

/* ---------------- default-off / settle / twin-mode contract ------------ */

test('twin ops layer: default hidden — no marker paints until OPS forces it', async () => {
  const { createTwinOpsLayer } = await import('../src/ring2/ops/twin-layer.js');
  const { container, camera } = twinLayerHarness();
  const savedRic = globalThis.requestIdleCallback;
  const savedCancel = globalThis.cancelIdleCallback;
  let idleCalls = 0;
  let cancelCalls = 0;
  globalThis.requestIdleCallback = () => { idleCalls += 1; return 1; };
  globalThis.cancelIdleCallback = () => { cancelCalls += 1; };
  let layer;
  try {
    layer = createTwinOpsLayer({ container, camera, registry });
    assert.equal(layer.el.hidden, true, 'layer is hidden at creation');
    assert.equal(layer.active(), false, 'no standalone auto-active');
    assert.equal(layer.update(), false, 'default frame does no ops work');
    assert.equal(idleCalls, 0, 'hidden default schedules no road-graph fetch');
    assert.equal(layer.crewStates().length, 0, 'hidden default runs zero crew ticks');
    const stats = layer.stats();
    assert.equal(stats.visibleFacilities, 0, 'hidden -> zero visible facilities');
    assert.equal(stats.visibleCrews, 0, 'hidden -> zero visible crews');
    assert.equal(stats.visibleWorkOrders, 0, 'hidden -> zero visible WOs');
    assert.equal(stats.facilities, 4, 'nodes stay mounted');
    assert.equal(stats.crews, 3, 'crews stay mounted');

    // First real show is what arms the (idle) road-graph fetch.
    layer.setActive(true);
    assert.ok(idleCalls >= 1, 'first successful show schedules the graph');

    // Toggle off before the idle fires: the pending fetch is cancelled.
    layer.setActive(false);
    assert.ok(cancelCalls >= 1, 'hide cancels the pending idle graph fetch');
    assert.equal(layer.el.hidden, true, 'layer hidden again');
  } finally {
    layer?.dispose();
    if (savedRic === undefined) delete globalThis.requestIdleCallback;
    else globalThis.requestIdleCallback = savedRic;
    if (savedCancel === undefined) delete globalThis.cancelIdleCallback;
    else globalThis.cancelIdleCallback = savedCancel;
  }
});

test('twin ops layer source: graph schedule lives only after the first show', () => {
  const src = readFileSync(new URL('../src/ring2/ops/twin-layer.js', import.meta.url), 'utf8');
  const calls = src.match(/scheduleRoadGraphIdle\(\);/g) ?? [];
  assert.equal(calls.length, 1, 'exactly one schedule call site');
  const showAt = src.indexOf('function showOps()');
  const callAt = src.indexOf('scheduleRoadGraphIdle();', showAt);
  assert.ok(showAt > 0 && callAt > showAt, 'schedule sits inside showOps (first show)');
  assert.ok(callAt < src.indexOf('// ---- facility markers', showAt),
    'no schedule call at construction time');
  const loadAt = src.indexOf('function loadRoadGraphIdle()');
  assert.match(src.slice(loadAt, loadAt + 500), /!layerShown \|\| !opsActive\(\)/,
    'load guards actual visibility');
  const hideAt = src.indexOf('function hideOps()');
  assert.match(src.slice(hideAt, hideAt + 600), /cancelIdleCallback\(roadGraphHandle\)/,
    'hide cancels a pending idle graph fetch');
  assert.match(src.slice(hideAt, hideAt + 600), /roadGraphHandle = 0/,
    'hide clears the pending handle');
  const refreshAt = src.indexOf('function refreshCrews(');
  assert.match(src.slice(refreshAt, refreshAt + 400), /!opsActive\(\) \|\| !layerShown/,
    'crew ticks guard actual visibility');
});

test('twin ops layer: camera move hides, 220ms still re-projects and shows', async () => {
  const { createTwinOpsLayer, OPS_SETTLE_MS } = await import('../src/ring2/ops/twin-layer.js');
  assert.equal(OPS_SETTLE_MS, 180, 'settle deadline is 180ms');
  const { container, camera } = twinLayerHarness();
  const layer = createTwinOpsLayer({ container, camera, registry });
  assert.equal(layer.setActive(true), true, 'forced on + twin mode');
  assert.equal(layer.update(), true, 'fixed camera settles immediately');
  assert.equal(layer.el.hidden, false);

  const facility = fakeFindAll(container, (n) => n.className.includes('ops-mark--facility'))[0];
  const before = facility.style.transform;
  assert.match(String(before), /^translate3d\(/, 'settled facility is placed');

  // Zoom/orbit: the camera pose changes.
  camera.position.set(12, 26000, 0.03);
  camera.lookAt(0, -10, 0);
  camera.updateMatrixWorld();
  assert.equal(layer.update(), false, 'moving camera -> no ops frame');
  assert.equal(layer.el.hidden, true, 'layer hides during motion');
  assert.equal(facility.style.transform, before, 'no projection while moving');
  assert.equal(layer.stats().visibleFacilities, 0, 'actual-visible stats read 0');

  // Still inside the 180ms window: still hidden even with a still camera.
  assert.equal(layer.update(), false, 'settle deadline not reached');

  // 220ms still -> one settled layout.
  const realNow = Date.now;
  const base = realNow();
  try {
    Date.now = () => base + 220;
    assert.equal(layer.update(), true, 'settled frame resumes');
    assert.equal(layer.el.hidden, false, 'layer shows after settle');
    assert.match(String(facility.style.transform), /^translate3d\(/,
      'settled projection lands');
    assert.notEqual(facility.style.transform, before, 'new pose, new layout');
    assert.equal(layer.stats().visibleFacilities, 4, 'four facilities visible');
    assert.equal(layer.stats().visibleCrews, 3, 'three crews visible');
  } finally {
    Date.now = realNow;
  }

  layer.dispose();
});

test('twin ops layer: damping residue below a sub-pixel does not re-arm the settle', async () => {
  const {
    createTwinOpsLayer, cameraScreenDeltaPx, snapshotCamera, OPS_STILL_PX,
  } = await import('../src/ring2/ops/twin-layer.js');
  const { container, camera } = twinLayerHarness();
  const layer = createTwinOpsLayer({ container, camera, registry });
  assert.equal(layer.setActive(true), true, 'forced on + twin mode');
  assert.equal(layer.update(), true, 'fixed camera settles immediately');

  // OrbitControls damping decays asymptotically: a released drag keeps
  // nudging the camera by millimetres for many seconds. Measured in pixels,
  // that tail is invisible and must not keep the gate armed.
  const snap = snapshotCamera(camera);
  camera.position.x += 0.3; // ~0.016 px at 26 km
  camera.updateMatrixWorld();
  const tailPx = cameraScreenDeltaPx(snap, camera, 1440, 900);
  assert.ok(tailPx < OPS_STILL_PX, `damping tail ${tailPx}px stays sub-pixel`);
  assert.equal(layer.update(), true, 'residue does not hide a settled layer');
  assert.equal(layer.el.hidden, false);

  // Any visible move still re-arms the gate on the first frame.
  const snap2 = snapshotCamera(camera);
  camera.position.x += 200; // ~10 px at 26 km
  camera.updateMatrixWorld();
  assert.ok(cameraScreenDeltaPx(snap2, camera, 1440, 900) > OPS_STILL_PX, 'visible move is measured');
  assert.equal(layer.update(), false, 'visible move hides');
  assert.equal(layer.stats().visibleFacilities, 0);

  layer.dispose();
});

test('twin ops layer: twin-mode callback gates a forced-on layer (mix < 50 hides)', async () => {
  const { createTwinOpsLayer } = await import('../src/ring2/ops/twin-layer.js');
  const { container, camera } = twinLayerHarness();
  let twinMode = false;
  const layer = createTwinOpsLayer({ container, camera, registry, isActive: () => twinMode });

  assert.equal(layer.setActive(true), false, 'satellite mix rejects the force');
  assert.equal(layer.update(), false);
  assert.equal(layer.el.hidden, true, 'no markers on the satellite photo');
  assert.equal(layer.stats().visibleFacilities, 0);

  twinMode = true; // mix >= 50
  assert.equal(layer.update(), true, 'twin mode shows the forced layer');
  assert.equal(layer.el.hidden, false);
  assert.equal(layer.stats().visibleFacilities, 4);

  twinMode = false; // back to mix 0
  assert.equal(layer.update(), false, 'leaving twin mode hides again');
  assert.equal(layer.el.hidden, true);
  assert.equal(layer.stats().visibleCrews, 0);

  layer.dispose();
});

test('twin ops layer: forced-on shows at country parent zoom (no twin zoom gate)', async () => {
  const { createTwinOpsLayer } = await import('../src/ring2/ops/twin-layer.js');
  const { container, camera } = twinLayerHarness();
  const saved = globalThis.window;
  globalThis.window = {
    parent: { __mapProbe: { mapZoom: 5.1 } },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  try {
    const layer = createTwinOpsLayer({ container, camera, registry });
    assert.equal(layer.setActive(true), true, 'force wins at any parent zoom');
    assert.equal(layer.update(), true, 'fixed camera + twin mode -> evaluable');
    assert.equal(layer.el.hidden, false);
    assert.equal(layer.stats().visibleFacilities, 4);
    layer.dispose();
  } finally {
    if (saved === undefined) delete globalThis.window;
    else globalThis.window = saved;
  }
});

test('twin + map markers render the short glyph, full name in title/aria', async () => {
  const { createTwinOpsLayer } = await import('../src/ring2/ops/twin-layer.js');
  const { container, camera } = twinLayerHarness();
  const layer = createTwinOpsLayer({ container, camera, registry });
  layer.setActive(true);
  layer.update();

  const expected = { compressor: 'C', valve: 'V', terminal: 'T' };
  const marks = fakeFindAll(container,
    (n) => n.className.includes('ops-mark--facility'));
  assert.equal(marks.length, 4);
  for (const mark of marks) {
    const sig = OPS_MARKER_TYPES[mark.dataset.type];
    const glyph = fakeFind(mark, (n) => n.className === 'ops-mark__glyph');
    assert.equal(glyph.textContent, expected[mark.dataset.type], `${mark.dataset.type}: short glyph`);
    assert.ok(mark.title.startsWith(`${sig.label} · `),
      `${mark.dataset.type}: full type in title`);
    assert.match(mark.getAttribute('aria-label'), new RegExp(sig.label),
      `${mark.dataset.type}: full type in aria`);
  }
  layer.dispose();
});

test('OPS drawer MARKER KEY: swatch + short glyph + full type + placed count', async () => {
  const { mountOpsPanel } = await import('../src/ring2/ops/ops-panel.js');
  const root = new FakeEl('div');
  const panel = mountOpsPanel(root, { registry });

  const key = fakeFind(root, (n) => n.getAttribute?.('data-testid') === 'ops-marker-key');
  assert.ok(key, 'MARKER KEY block exists');
  assert.equal(fakeFind(key, (n) => n.className === 'ops-marker-key__head').textContent, 'MARKER KEY');

  const rows = fakeFindAll(key, (n) => n.className.startsWith('ops-marker-key__row'));
  const text = rows.map((row) => fakeFindAll(row, () => true).map((n) => n.textContent).join('|'));
  const byType = {};
  for (const row of rows) {
    const glyph = fakeFind(row, (n) => n.className === 'ops-marker-key__glyph');
    if (glyph) byType[row.dataset.type] = glyph.textContent;
  }
  assert.deepEqual(byType, { compressor: 'C', valve: 'V', terminal: 'T' });
  assert.ok(text.some((t) => /COMPRESSOR\|×1/.test(t)), `compressor row: ${text}`);
  assert.ok(text.some((t) => /VALVE\|×2/.test(t)), `valve row: ${text}`);
  assert.ok(text.some((t) => /TERMINAL\|×1/.test(t)), `terminal row: ${text}`);
  assert.ok(text.some((t) => /CREW · MODELLED\|×3/.test(t)), `crew row: ${text}`);
  assert.ok(text.some((t) => /RED = MODELED INCIDENT \(SIM\)/.test(t)), `incident row: ${text}`);

  panel.dispose();
});

/* ---------------- purity ---------------- */

test('ops pure modules stay DOM- and three-free', () => {
  for (const file of [
    '../src/ring2/ops/markers.js',
    '../src/ring2/ops/workorders.js',
    '../src/ring2/ops/crews.js',
    '../src/ring2/ops/state.js',
    '../src/ring2/ops/focus.js',
  ]) {
    const src = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.ok(!/document\./.test(src), `${file}: no document`);
    assert.ok(!/window\./.test(src), `${file}: no window`);
    assert.ok(!/from ['"]three['"]/.test(src), `${file}: no three`);
  }
});
