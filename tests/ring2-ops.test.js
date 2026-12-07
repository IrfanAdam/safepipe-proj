// tests/ring2-ops.test.js — Phase 05 Tasks 24-28 contracts.
//
// Pins the ops layer's honesty and round-trips without a browser:
//   - v1 markers resolve only through registry keys (no invented coordinates)
//   - twin URL carries the selected asset/WO and parses back
//   - FOCUS projects the anchor < 5 px at NEAR for every facility class
//   - all 16 WO fixtures resolve and each crew trail covers its route
//   - selection state survives a storage round-trip
//   - crews move, keep a compass heading and age their pings (one is stale)
//   - pure modules stay DOM/three-free
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { buildRegistry } from '../src/ring2/assets/registry.js';
import {
  OPS_MARKERS, OPS_MARKER_TYPES, UNPLACED_MARKER_TYPES,
  markerAnchors, markerForKey, markerSetStats,
} from '../src/ring2/ops/markers.js';
import {
  WO_FIXTURES, WO_META, woAnchors, trailForRoute, woRows,
  woStatusAtDay, workOrderById,
} from '../src/ring2/ops/workorders.js';
import {
  CREWS, CREW_SEED, CREW_STALE_AFTER_MS, allCrewStates, crewPingAt,
  crewStateAt, headingFor, formatPingAge, routeGeometry,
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

/* ---------------- Task 27: WO spatial + trails ---------------- */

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

test('crew trails cover every fixture exactly once', () => {
  const ids = [];
  for (const crew of CREWS) {
    const anchors = trailForRoute(registry, crew.route);
    assert.ok(anchors.length >= 2, `${crew.id}: trail`);
    for (let i = 1; i < anchors.length; i++) {
      assert.ok(Math.hypot(anchors[i].x - anchors[i - 1].x, anchors[i].z - anchors[i - 1].z) > 0,
        `${crew.id}: non-zero leg`);
    }
    ids.push(...anchors.map((a) => a.id));
  }
  assert.equal(ids.length, 16);
  assert.equal(new Set(ids).size, 16);
  assert.deepEqual(ids.slice().sort(), WO_FIXTURES.map((wo) => wo.id).sort());
  assert.throws(() => trailForRoute(registry, ['wo-99-999']), /unknown work-order id/);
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

test('crews are seeded, modelled and move deterministically', () => {
  assert.equal(CREW_SEED, 0x5a17e05);
  const geometries = Object.fromEntries(
    CREWS.map((crew) => [crew.id, routeGeometry(trailForRoute(registry, crew.route))]),
  );
  const a = allCrewStates(geometries, T0);
  const b = allCrewStates(geometries, T0);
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

  // crew-a is moving somewhere in the next minute; its position changes.
  let moved = null;
  for (let s = 0; s < 90; s++) {
    const p1 = crewStateAt(CREWS[0], geometries[CREWS[0].id], T0 + s * 1000);
    const p2 = crewStateAt(CREWS[0], geometries[CREWS[0].id], T0 + s * 1000 + 2000);
    if (p1.moving && p2.moving && (p1.x !== p2.x || p1.z !== p2.z)) { moved = { p1, p2 }; break; }
  }
  assert.ok(moved, 'crew-a moves within 90 s');
  assert.ok(Math.hypot(moved.p2.x - moved.p1.x, moved.p2.z - moved.p1.z) > 0.5, 'real displacement');
  const expected = headingFor(moved.p2.x - moved.p1.x, moved.p2.z - moved.p1.z);
  const delta = Math.abs(((moved.p2.headingDeg - expected + 540) % 360) - 180);
  assert.ok(delta < 8, `heading ${moved.p2.headingDeg} vs travel ${expected}`);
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

  const geometries = Object.fromEntries(
    CREWS.map((crew) => [crew.id, routeGeometry(trailForRoute(registry, crew.route))]),
  );
  const states = allCrewStates(geometries, T0);
  assert.equal(states.find((s) => s.id === 'crew-c').status === 'stale' || states.find((s) => s.id === 'crew-c').status !== 'moving', true);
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
