// tests/ring2-massing-geometry.test.js — pure laws for the massing detail
// pass (Phase 01 Task 1): wall AO gradient, roof-edge eligibility, curb
// centrelines, contact-AO quads, tank band profile.
//
// DOM-free / three-free on purpose: these are the numbers the geometry
// builder consumes, so they can be pinned headless without a GL context.
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-01]
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  wallShade, roofEdgeEligible, curbCenters,
  aoQuadForBuilding, aoQuadForTank, tankPartHeights,
  WALL_SHADE_BASE, WALL_SHADE_TOP, ROOF_EDGE_MIN_AREA_M2,
  CURB_WIDTH_M, CURB_EDGE_GAP_M, CURB_MIN_ROAD_WIDTH_M,
  AO_BUILDING_EXPAND_M, AO_TANK_EXPAND,
  TANK_RADIAL_SEGMENTS, TANK_PARTS,
} from '../src/ring2/facilities/massing-geometry.js';

const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

test('wallShade: 0.6 at the base, 1.0 at the roof line, linear between', () => {
  assert.equal(wallShade(0), 0.6);
  assert.equal(wallShade(1), 1);
  assert.ok(near(wallShade(0.5), 0.8));
  assert.ok(near(wallShade(0.25), 0.7));
  // Monotone across the facade — a gradient that dips would band the wall.
  let prev = -1;
  for (let i = 0; i <= 100; i++) {
    const s = wallShade(i / 100);
    assert.ok(s >= prev, `shade must be monotone at ${i}%`);
    prev = s;
  }
});

test('wallShade: out-of-range and garbage clamp to the endpoints', () => {
  assert.equal(wallShade(-2), WALL_SHADE_BASE);
  assert.equal(wallShade(3), WALL_SHADE_TOP);
  assert.equal(wallShade(NaN), WALL_SHADE_BASE);
  assert.equal(wallShade(undefined), WALL_SHADE_BASE);
  assert.equal(wallShade('0.5'), WALL_SHADE_BASE); // strings are not shade inputs
});

test('roofEdgeEligible: >= 300 m² by default, threshold configurable', () => {
  // Lowered 800 -> 300: the 3 km NEAR left the 300-800 m² halls as flat roof
  // planes; the snapshot gains 305 outlined footprints (1440 -> 3075 segments).
  assert.equal(ROOF_EDGE_MIN_AREA_M2, 300);
  assert.equal(roofEdgeEligible(300), true);
  assert.equal(roofEdgeEligible(299.99), false);
  assert.equal(roofEdgeEligible(5000), true);
  assert.equal(roofEdgeEligible(100, 50), true);
  assert.equal(roofEdgeEligible(100, 500), false);
  assert.equal(roofEdgeEligible(NaN), false);
  assert.equal(roofEdgeEligible(undefined), false);
});

test('curbCenters: +/- (w/2 + 0.3), symmetric, 0.6 m strip', () => {
  assert.equal(CURB_WIDTH_M, 0.6);
  assert.equal(CURB_EDGE_GAP_M, 0.3);
  assert.deepEqual(curbCenters(12), [6.3, -6.3]);
  assert.deepEqual(curbCenters(6), [3.3, -3.3]);
  const [a, b] = curbCenters(7.5);
  assert.ok(near(a, 4.05) && near(b, -4.05));
  assert.ok(near(a + b, 0), 'curbs mirror about the centreline');
  // Strip spans the asphalt edge outwards: inner edge at w/2, outer at w/2+0.6.
  assert.ok(near(a - CURB_WIDTH_M / 2, 7.5 / 2));
  assert.ok(near(a + CURB_WIDTH_M / 2, 7.5 / 2 + CURB_WIDTH_M));
});

test('curbCenters: degenerate widths still return finite pairs', () => {
  for (const w of [0, -4, NaN, undefined, '6']) {
    const cs = curbCenters(w);
    assert.equal(cs.length, 2);
    assert.ok(cs.every((c) => Number.isFinite(c)), `width ${String(w)} -> ${cs}`);
  }
  assert.deepEqual(curbCenters(0), [0.3, -0.3]);
});

test('curb gate: only ribbons >= 6 m carry curbs', () => {
  assert.equal(CURB_MIN_ROAD_WIDTH_M, 6);
  // Shipped width classes: minor roads/service stay plain asphalt.
  for (const w of [1.5, 2, 4.5, 5]) assert.ok(w < CURB_MIN_ROAD_WIDTH_M, `${w} m plain`);
  for (const w of [6, 7.5, 9, 12]) assert.ok(w >= CURB_MIN_ROAD_WIDTH_M, `${w} m curbed`);
});

test('aoQuadForBuilding: bbox expanded by 3.5 m, four corners, order-free', () => {
  // 3.5 m, not 1.5 m: at the 1.2 km close-up a 1.5 m skirt is ~2 px, so the
  // card rendered its own falloff instead of a contact shadow.
  assert.equal(AO_BUILDING_EXPAND_M, 3.5);
  const q = aoQuadForBuilding(0, 10, 0, 20);
  assert.deepEqual(q, [[-3.5, -3.5], [13.5, -3.5], [13.5, 23.5], [-3.5, 23.5]]);
  assert.equal(q.length, 4);
  // Reversed corners describe the same card.
  assert.deepEqual(aoQuadForBuilding(10, 0, 20, 0), q);
  // expand 0 hugs the footprint exactly.
  assert.deepEqual(aoQuadForBuilding(0, 10, 0, 20, 0), [[0, 0], [10, 0], [10, 20], [0, 20]]);
});

test('aoQuadForTank: square card at r * 1.5 around the tank', () => {
  assert.equal(AO_TANK_EXPAND, 1.5);
  const q = aoQuadForTank(10);
  const e = 15;
  assert.deepEqual(q, [[-e, -e], [e, -e], [e, e], [-e, e]]);
  assert.equal(q.length, 4);
  // Half-extent scales linearly with r and the card clears the shell.
  const half = aoQuadForTank(4)[1][0];
  assert.ok(near(half, 6) && half > 4);
  assert.deepEqual(aoQuadForTank(0), [[0, 0], [0, 0], [0, 0], [0, 0]]);
  assert.deepEqual(aoQuadForTank(-3), [[0, 0], [0, 0], [0, 0], [0, 0]]);
});

test('tankPartHeights: bands scale with h and stay ordered', () => {
  const parts = tankPartHeights(8);
  assert.ok(near(parts.baseTop, 0.6), `baseTop ${parts.baseTop}`);
  assert.ok(near(parts.shellTop, 7.52), `shellTop ${parts.shellTop}`);
  assert.ok(near(parts.roofY, 7.96), `roofY ${parts.roofY}`);
  assert.ok(parts.baseTop < parts.shellTop && parts.shellTop < parts.roofY && parts.roofY < 8);
  const tall = tankPartHeights(24);
  assert.ok(near(tall.baseTop, 1.8) && near(tall.roofY, 23.88));
  // Degenerate heights never produce NaN geometry.
  for (const h of [0, -5, NaN, undefined, '8']) {
    const z = tankPartHeights(h);
    assert.deepEqual(z, { baseTop: 0, shellTop: 0, roofY: 0 });
  }
});

test('tank profile constants: 24 segments, rim proud, roof under the lip', () => {
  assert.equal(TANK_RADIAL_SEGMENTS, 24);
  assert.ok(Object.isFrozen(TANK_PARTS));
  assert.ok(TANK_PARTS.rimRadius > TANK_PARTS.shellRadius, 'rim reads as an edge');
  assert.ok(TANK_PARTS.roofRadius >= TANK_PARTS.rimRadius, 'roof closes the rim opening');
  assert.ok(TANK_PARTS.roofY < 1, 'roof sits under the rim top (a visible lip)');
  assert.ok(TANK_PARTS.baseShade < wallShade(0), 'base ring is darker than the shell foot');
  assert.ok(TANK_PARTS.roofShade < wallShade(1), 'roof is darker than the shell top');
  assert.ok(TANK_PARTS.shellTop > TANK_PARTS.baseBand);
  // Grounding band: 0.075 h tall at 0.44x shell colour (was 0.05 h / 0.55x).
  // A taller, darker foot is what reads as a seated tank at the 1.2 km close-up;
  // it stays a band on the shell, never a separate ring mesh.
  assert.equal(TANK_PARTS.baseBand, 0.075);
  assert.equal(TANK_PARTS.baseShade, 0.44);
});
