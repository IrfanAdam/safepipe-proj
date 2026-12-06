// tests/ring2-massing.test.js — pure rules + sidecar pin for the solid OSM
// plant massing slice (Phase 01 Task 1, provisional realism).
//
// Pins the derivation law (heights, tank radii/heights, road widths, dedupe),
// the plateau ground-plate alpha, the single-pass contact AO, plus the
// shipped sidecar counts. Counts
// are floors, not exact brittleness — a re-run of the same snapshot must land
// at least this plant.
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-01]
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  footprintArea, polygonCentroid, tankRadiusM, kindOf, heightFor,
  approxHeightM, tankHeightFor, roadWidthM, isPavingLanduse, nearAny,
  contextKind, ringSignature, TERMINAL_CONTEXT_M,
  TIER_DERIVED, TIER_APPROXIMATED,
} from '../src/ring2/facilities/massing-rules.js';
import { groundPlateAlpha } from '../src/ring2/overlays.js';

const SQUARE_40 = [[0, 0], [40, 0], [40, 40], [0, 40]];
const SQUARE_100 = [[0, 0], [100, 0], [100, 100], [0, 100]];

test('footprintArea: shoelace, open or closed ring, orientation-free', () => {
  assert.equal(footprintArea(SQUARE_40), 1600);
  assert.equal(footprintArea([...SQUARE_40, [0, 0]]), 1600);
  assert.equal(footprintArea([...SQUARE_40].reverse()), 1600);
  assert.equal(footprintArea([[0, 0], [1, 0]]), 0);
  assert.equal(footprintArea(null), 0);
});

test('polygonCentroid: area-weighted centre; vertex mean on degenerate rings', () => {
  const c = polygonCentroid(SQUARE_40);
  assert.ok(Math.abs(c[0] - 20) < 1e-9 && Math.abs(c[1] - 20) < 1e-9, `got ${c}`);
  // Degenerate (collinear) ring falls back to the mean.
  const d = polygonCentroid([[0, 0], [10, 0], [20, 0]]);
  assert.ok(Math.abs(d[0] - 10) < 1e-9 && Math.abs(d[1]) < 1e-9, `got ${d}`);
});

test('tankRadiusM: equal-area disc r = sqrt(A/pi)', () => {
  const r = tankRadiusM(SQUARE_100); // 10,000 m² -> r ≈ 56.4 m
  assert.ok(Math.abs(r - Math.sqrt(10000 / Math.PI)) < 1e-9);
  assert.ok(Math.abs(tankRadiusM(SQUARE_40) - Math.sqrt(1600 / Math.PI)) < 1e-9);
  assert.equal(tankRadiusM([[0, 0]]), 0);
});

test('kindOf: industrial / hangar / civic / residential / other', () => {
  assert.equal(kindOf({ building: 'industrial' }), 'industrial');
  assert.equal(kindOf({ building: 'manufacture' }), 'industrial');
  assert.equal(kindOf({ building: 'hangar' }), 'hangar');
  assert.equal(kindOf({ building: 'yes', aeroway: 'hangar' }), 'hangar');
  assert.equal(kindOf({ building: 'school' }), 'civic');
  assert.equal(kindOf({ building: 'house' }), 'residential');
  assert.equal(kindOf({ building: 'yes' }), 'other');
  assert.equal(kindOf({}), 'other');
});

test('heightFor: building:levels wins with the industrial 4.5 m floor', () => {
  const ind = heightFor({ levels: '2', area: 400, kind: 'industrial' });
  assert.deepEqual(ind, { h: 9, source: 'levels', tier: TIER_DERIVED });
  const gen = heightFor({ levels: 2, area: 400, kind: 'other' });
  assert.deepEqual(gen, { h: 6.4, source: 'levels', tier: TIER_DERIVED });
  // The single measured raw height tag is honoured (no re-derivation).
  assert.equal(heightFor({ levels: 1, height: 6, area: 900, kind: 'hangar' }).h, 6);
  assert.equal(heightFor({ levels: 1, height: 6, kind: 'hangar' }).source, 'levels');
});

test('heightFor: no levels -> area/type approximation, tier approximated', () => {
  const small = heightFor({ area: 120, kind: 'other' });
  assert.deepEqual(small, { h: 4, source: 'area', tier: TIER_APPROXIMATED });
  const mid = heightFor({ area: 2000, kind: 'industrial' });
  assert.deepEqual(mid, { h: 9, source: 'type', tier: TIER_APPROXIMATED });
  const big = heightFor({ area: 6000, kind: 'industrial' });
  assert.equal(big.h, 12);
  assert.equal(heightFor({ area: 6000, kind: 'civic' }).h, 9);
  // No approximation may exceed the 14 m cap.
  for (const a of [100, 500, 2000, 6000, 50000]) {
    for (const k of ['industrial', 'hangar', 'civic', 'other']) {
      assert.ok(approxHeightM(a, k) <= 14, `${k} ${a} m² must stay <= 14 m`);
    }
  }
});

test('tankHeightFor: radius table + building:levels override', () => {
  assert.deepEqual(tankHeightFor({ radiusM: 10 }), { h: 8, source: 'radius', tier: TIER_APPROXIMATED });
  assert.equal(tankHeightFor({ radiusM: 20 }).h, 12);
  assert.equal(tankHeightFor({ radiusM: 45 }).h, 20);
  assert.equal(tankHeightFor({ radiusM: 80 }).h, 24);
  assert.deepEqual(tankHeightFor({ radiusM: 45, levels: 2 }), { h: 9, source: 'levels', tier: TIER_DERIVED });
});

test('roadWidthM: class defaults, links inherit the parent', () => {
  assert.equal(roadWidthM('motorway'), 12);
  assert.equal(roadWidthM('trunk_link'), 12);
  assert.equal(roadWidthM('primary'), 12);
  assert.equal(roadWidthM('secondary'), 9);
  assert.equal(roadWidthM('tertiary'), 7.5);
  assert.equal(roadWidthM('service'), 4.5);
  assert.equal(roadWidthM('track'), 3.5);
  assert.equal(roadWidthM('footway'), 2);
  assert.equal(roadWidthM('living_street'), 5);
  assert.equal(roadWidthM('nonsense'), 4);
});

test('isPavingLanduse: hardstanding classes only, never grass/forest', () => {
  for (const k of ['industrial', 'commercial', 'garages', 'farmyard', 'construction', 'greenfield', 'quarry']) {
    assert.ok(isPavingLanduse(k), k);
  }
  for (const k of ['grass', 'forest', 'residential', 'water', undefined]) {
    assert.ok(!isPavingLanduse(k), String(k));
  }
});

test('nearAny: dedupe radius is inclusive and order-free', () => {
  const anchors = [{ x: 0, z: 0 }, [100, 0]];
  assert.ok(nearAny([24, 0], anchors, 25));
  assert.ok(!nearAny([26, 0], anchors, 25));
  assert.ok(nearAny([124, 0], anchors, 25));
  assert.ok(!nearAny([10, 10], anchors, 0));
});

test('contextKind: terminal sheds read industrial inside 2,200 m, others untouched', () => {
  assert.equal(TERMINAL_CONTEXT_M, 2200);
  // Inside: at the pin and at 2 km north-east.
  assert.equal(contextKind('other', 0, 0), 'industrial');
  assert.equal(contextKind('other', 1200, -800), 'industrial');
  // Outside: 2.5 km away keeps the original kind.
  assert.equal(contextKind('other', 2500, 0), 'other');
  assert.equal(contextKind('other', -1800, 1800), 'other');
  // Boundary is inclusive (distance == radius).
  assert.equal(contextKind('other', 2200, 0), 'industrial');
  assert.equal(contextKind('other', 0, -2200), 'industrial');
  assert.equal(contextKind('other', 2200.5, 0), 'other');
  // Explicit radius, and non-'other' kinds are never rewritten.
  assert.equal(contextKind('other', 300, 0, 100), 'other');
  assert.equal(contextKind('other', 90, 0, 100), 'industrial');
  for (const k of ['industrial', 'hangar', 'civic', 'residential']) {
    assert.equal(contextKind(k, 0, 0), k);
  }
  // Garbage never invents a reclassification.
  assert.equal(contextKind('other', NaN, 0), 'other');
  assert.equal(contextKind('other', 0, 0, 0), 'other');
});

test('contextKind: changes kind only — height stays approximated, never surveyed', () => {
  const area = 2000;
  const plain = heightFor({ area, kind: 'other' });
  const ctx = heightFor({ area, kind: contextKind('other', 500, 500) });
  assert.equal(ctx.tier, TIER_APPROXIMATED); // no invented surveyed height
  assert.equal(ctx.source, 'type');
  assert.equal(plain.h, 6);
  assert.equal(ctx.h, 9); // industrial 6/9/12 table
});

test('ringSignature: exact duplicates match, distinct rings do not', () => {
  const ring = [[0, 0], [40, 0], [40, 40], [0, 40]];
  // Same ring copied into two layers hashes the same.
  assert.equal(ringSignature(ring), ringSignature(ring.map((p) => [p[0], p[1]])));
  // Closed and open forms agree.
  assert.equal(ringSignature([...ring, [0, 0]]), ringSignature(ring));
  // 0.1 m rounding is the signature precision (sidecar precision_m).
  assert.equal(ringSignature([[0.04, 0.04], [40.01, 0], [40, 40]]), ringSignature([[0, 0], [40, 0], [40, 40]]));
  assert.notEqual(ringSignature([[1.24, 0], [40, 0], [40, 40]], 0), ringSignature([[1.24, 0], [40, 0], [40, 40]], 1));
  // A different run / reversed winding is NOT an exact duplicate.
  assert.notEqual(ringSignature(ring), ringSignature([[0, 0], [40, 0], [40, 41]]));
  assert.notEqual(ringSignature(ring), ringSignature([...ring].reverse()));
  // Degenerate input hashes empty rather than throwing.
  assert.equal(ringSignature([]), '');
  assert.equal(ringSignature(null), '');
  assert.equal(ringSignature([[1, 2]]), '1,2');
});

test('groundPlateAlpha: plateau — 0 through the resting band, opaque at 100', () => {
  assert.equal(groundPlateAlpha(0), 0);
  // Measured defect: the old u^3 cut painted 0.125 at mix 50 and tinted the
  // satellite (far-steppe luma -8.6%, r<500 px mean -7.5). Zero, not small.
  assert.equal(groundPlateAlpha(0.5), 0);
  assert.ok(groundPlateAlpha(0.6) < 0.01, 'just past the band the plate is negligible');
  assert.ok(groundPlateAlpha(0.9) > 0.7, 'plate closes over the photo near the top');
  assert.equal(groundPlateAlpha(1), 1); // endpoint still opaque twin ground
  assert.ok(groundPlateAlpha(0.25) < 0.25, 'plate must sit under the old linear law too');
  // Clamping: garbage/out-of-range stays bounded to the endpoints.
  assert.equal(groundPlateAlpha(-5), 0);
  assert.equal(groundPlateAlpha(9), 1);
  assert.equal(groundPlateAlpha('nope'), 0);
  let prev = -1;
  for (let i = 0; i <= 100; i++) {
    const a = groundPlateAlpha(i / 100);
    assert.ok(a >= prev, `plate alpha must be monotone at ${i}%`);
    prev = a;
  }
});

test('contact AO: forceSinglePass keeps the double-sided decal at one draw', () => {
  const src = readFileSync(
    new URL('../src/ring2/facilities/osm-massing.js', import.meta.url), 'utf8',
  );
  // three splits a transparent DoubleSide draw into back+front passes unless
  // forceSinglePass is set; that second pass made the massing 19 calls.
  assert.match(src, /export const AO_FORCE_SINGLE_PASS = true;/);
  assert.match(src, /forceSinglePass: AO_FORCE_SINGLE_PASS/);
  // The look is untouched: soft (transparent, no depth write), double-sided,
  // still the last paint under the solids.
  const ao = src.slice(src.indexOf('function makeContactAoTexture'), src.indexOf('const drawCalls = group.children.length'));
  assert.match(ao, /transparent: true/);
  assert.match(ao, /depthWrite: false/);
  assert.match(ao, /side: THREE\.DoubleSide/);
  assert.match(src, /mesh\.renderOrder = -1\.5;/);
  assert.match(src, /opacity: AO_OPACITY/);
});

test('sidecar: shipped plant counts + every entry stamped', () => {
  const data = JSON.parse(readFileSync(
    new URL('../public/data/sangachal-massing.json', import.meta.url), 'utf8',
  ));
  const meta = data.meta;
  assert.ok(meta.counts.buildings >= 900, `buildings ${meta.counts.buildings}`);
  assert.ok(meta.counts.tanks >= 90, `tanks ${meta.counts.tanks}`);
  assert.ok(meta.counts.roads >= 1000, `roads ${meta.counts.roads}`);
  // Paving is emitted once per exact ring — the 93 unique hardstanding rings
  // in the snapshot, not the 179 layer-duplicated entries of slice 1.
  assert.ok(meta.counts.paving >= 90, `paving ${meta.counts.paving}`);
  assert.equal(
    meta.counts.total,
    meta.counts.buildings + meta.counts.tanks + meta.counts.roads + meta.counts.paving,
  );
  assert.equal(meta.license, 'ODbL-1.0');
  // Halls/admin/camp already built solid by dims.js must not be duplicated.
  assert.ok(meta.excluded.already_built_footprints >= 5, 'hall/admin/camp exclusion ran');
  assert.ok(meta.excluded.tanks_deduped_near_dims_anchors >= 1, 'tank dedupe ran');
  // Ring dedupe + terminal context are recorded as evidence, not silence.
  assert.ok(meta.excluded.paving_deduped >= 1, 'paving ring dedupe ran');
  assert.equal(meta.excluded.paving_deduped, meta.counts.paving_deduped);
  assert.equal(meta.excluded.building_deduped, meta.counts.building_deduped);
  assert.equal(meta.counts.terminal_context_reclassified, meta.excluded.terminal_context_reclassified);
  assert.ok(meta.counts.terminal_context_reclassified >= 1, 'terminal context rule ran');
  assert.match(meta.rules.terminal_context, /2,200 m/);
  assert.match(meta.rules.ring_dedupe, /exact/);

  for (const b of data.buildings) {
    assert.ok(['derived', 'approximated'].includes(b.tier), `building ${b.id} tier`);
    assert.ok(b.h > 0 && b.h <= 60, `building ${b.id} height`);
    assert.ok(b.pts.length >= 3, `building ${b.id} ring`);
  }
  for (const t of data.tanks) {
    assert.ok(['derived', 'approximated'].includes(t.tier), `tank ${t.id} tier`);
    assert.ok(t.r >= 0.5 && t.r <= 80, `tank ${t.id} radius ${t.r}`);
    assert.ok(t.h > 0 && t.h <= 60, `tank ${t.id} height`);
  }
  for (const r of data.roads) {
    assert.ok(r.w >= 1 && r.w <= 12, `road ${r.id} width`);
    assert.equal(r.tier, 'approximated');
    assert.ok(r.pts.length >= 2, `road ${r.id} pts`);
  }
  for (const p of data.paving) {
    assert.equal(p.tier, 'derived');
    assert.ok(p.pts.length >= 3, `paving ${p.id} ring`);
  }
});

test('sidecar: zero exact-duplicate rings; repeated ids are distinct runs', () => {
  const data = JSON.parse(readFileSync(
    new URL('../public/data/sangachal-massing.json', import.meta.url), 'utf8',
  ));
  for (const key of ['paving', 'buildings']) {
    const sigs = new Map();
    for (const e of data[key]) {
      const sig = ringSignature(e.pts);
      sigs.set(sig, (sigs.get(sig) ?? 0) + 1);
    }
    const dup = [...sigs.values()].filter((n) => n > 1).length;
    assert.equal(dup, 0, `${key}: ${dup} exact-duplicate rings survived`);
    // ids may repeat ONLY because a way splits into several distinct rings,
    // so id uniqueness is deliberately not asserted — ring uniqueness is.
    assert.ok(new Set(data[key].map((e) => e.id)).size <= data[key].length);
  }
  const pavingSig = new Set(data.paving.map((p) => ringSignature(p.pts)));
  assert.equal(pavingSig.size, data.paving.length, 'every paving ring is unique');
  const buildingSig = new Set(data.buildings.map((b) => ringSignature(b.pts)));
  assert.equal(buildingSig.size, data.buildings.length, 'every building ring is unique');
});
