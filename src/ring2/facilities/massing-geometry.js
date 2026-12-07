// src/ring2/facilities/massing-geometry.js — pure constants + maths for the
// solid OSM plant massing detail pass (Phase 01 Task 1 realism slice).
//
// DOM-free, three-free, node-testable: every helper here is a plain function
// so the shading/curb/AO laws can be pinned without a GL context. The caller
// (facilities/osm-massing.js) turns these numbers into BufferGeometry.
//
// Why these laws: the judge walked the twin and read flat tanks, facade-less
// boxes, decal roads and no contact shadows. A vertical wall gradient
// (0.6x base -> 1.0x top) gives every box a baked AO read without a light or
// a shadow map; curbs and contact quads give the flat ribbons/ground an edge.
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-01]

/** Wall shade at the base of every extruded facade (multiplier on the kind colour). */
export const WALL_SHADE_BASE = 0.6;
/** Wall shade at the roof line — matches the untinted roof colour, so the
 * wall->roof seam has no step. */
export const WALL_SHADE_TOP = 1.0;

/** Footprints at or above this area get a merged roof-edge line. */
export const ROOF_EDGE_MIN_AREA_M2 = 300;
/** Roof-edge lines sit this far above the roof plane (z-fight guard). */
export const ROOF_EDGE_LIFT_M = 0.05;

/** Painted curb strip width (m). */
export const CURB_WIDTH_M = 0.6;
/** Distance from the asphalt edge to the curb centreline (m): the curb hangs
 * fully outside the ribbon, w/2 .. w/2 + 0.6. */
export const CURB_EDGE_GAP_M = 0.3;
/** Only ribbons at least this wide carry curbs; minor roads/service stay plain. */
export const CURB_MIN_ROAD_WIDTH_M = 6;
/** Curb strips float just above the road quad. */
export const CURB_LIFT_M = 0.05;

/** Building contact-AO quad expands the footprint bbox by this much (m).
 * 3.5 m — at the 1.2 km close-up a 1.5 m ring is barely 2 px, so the card was
 * drawing its own falloff instead of a shadow; the widened skirt reads as
 * contact darkening around the walls without reaching the next structure. */
export const AO_BUILDING_EXPAND_M = 3.5;
/** Tank contact-AO quad radius = r * this. */
export const AO_TANK_EXPAND = 1.5;

/** Radial segments for the instanced tank shell/rims/roof. */
export const TANK_RADIAL_SEGMENTS = 24;

/**
 * Unit-height tank profile (fractions of h). The instanced geometry is built
 * in a 1x1x1 unit space and scaled per instance, so the bands stay
 * proportional on every tank. Shades are multipliers on TANK_COLOR.
 */
export const TANK_PARTS = Object.freeze({
  baseBand: 0.075,    // darker base ring: 0 .. baseBand
  shellTop: 0.94,     // gradient shell: baseBand .. shellTop
  rimRadius: 1.02,    // top rim lip sits proud of the shell
  shellRadius: 1.0,
  roofRadius: 1.02,   // disc closes the rim's top opening (no see-through hole)
  roofY: 0.995,       // roof disc, just under the rim top -> reads as a lip
  baseShade: 0.44,
  rimShade: 0.9,
  roofShade: 0.74,
});

const clamp01 = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t);

/**
 * Facade shade for normalised height t (0 = base, 1 = roof line):
 * 0.6 + 0.4 * t. Out-of-range/garbage clamps to the endpoints so a caller
 * can never produce a black or blown-out wall from bad maths.
 */
export function wallShade(t) {
  const u = Number.isFinite(t) ? clamp01(t) : 0;
  return WALL_SHADE_BASE + (WALL_SHADE_TOP - WALL_SHADE_BASE) * u;
}

/** True when a footprint of `area` m² deserves a roof-edge line. */
export function roofEdgeEligible(area, min = ROOF_EDGE_MIN_AREA_M2) {
  if (!Number.isFinite(area) || !Number.isFinite(min)) return false;
  return area >= min;
}

/**
 * Curb centrelines for an asphalt width: [+(w/2 + 0.3), -(w/2 + 0.3)].
 * Strip half-width is CURB_WIDTH_M / 2, so the strip spans w/2 .. w/2 + 0.6.
 */
export function curbCenters(width) {
  const w = Number.isFinite(width) && width > 0 ? width : 0;
  const c = w / 2 + CURB_EDGE_GAP_M;
  return [c, -c];
}

/**
 * Four ground-quad corners for a building footprint bbox, expanded outward.
 * Order: (min,min) -> (max,min) -> (max,max) -> (min,max), each [x, z].
 */
export function aoQuadForBuilding(minX, maxX, minZ, maxZ, expand = AO_BUILDING_EXPAND_M) {
  const e = Number.isFinite(expand) && expand >= 0 ? expand : 0;
  const x0 = Math.min(minX, maxX) - e;
  const x1 = Math.max(minX, maxX) + e;
  const z0 = Math.min(minZ, maxZ) - e;
  const z1 = Math.max(minZ, maxZ) + e;
  return [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
}

/** Four contact-quad corners for a tank of plan radius r, expanded. */
export function aoQuadForTank(r, expand = AO_TANK_EXPAND) {
  const rr = Number.isFinite(r) && r > 0 ? r : 0;
  const e = Number.isFinite(expand) && expand >= 0 ? expand : 0;
  const n = (rr * e) || 0; // normalise -0 so callers get canonical corners
  const neg = n === 0 ? 0 : -n;
  return [[neg, neg], [n, neg], [n, n], [neg, n]];
}

/**
 * Absolute band heights (m) for a tank of height h, from the unit profile.
 * Returns zeros for a degenerate height — callers skip the instance.
 */
export function tankPartHeights(h) {
  const H = Number.isFinite(h) && h > 0 ? h : 0;
  return {
    baseTop: H * TANK_PARTS.baseBand,
    shellTop: H * TANK_PARTS.shellTop,
    roofY: H * TANK_PARTS.roofY,
  };
}
