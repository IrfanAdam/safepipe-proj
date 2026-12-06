// src/ring2/facilities/massing-rules.js — pure derivation rules for the OSM
// plant massing sidecar (Phase 01 Task 1, provisional realism slice).
//
// NO three.js / DOM imports: node-testable truth shared by
// scripts/build-massing.mjs (derivation) and facilities/osm-massing.js
// (runtime build). Heights and widths are DERIVED where OSM carries a tag
// (building:levels, raw height) and APPROXIMATED otherwise — every consumer
// stamps the tier so no approximated number can pose as surveyed.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-01]

export const TIER_DERIVED = 'derived';
export const TIER_APPROXIMATED = 'approximated';

/** Industrial floor-to-floor (m): process/warehouse halls are taller. */
export const FLOOR_INDUSTRIAL_M = 4.5;
export const FLOOR_DEFAULT_M = 3.2;
/** Ceiling for area/type approximation (m) — never a guessed high-rise. */
export const APPROX_MAX_H_M = 14;

const INDUSTRIAL_BUILDING = new Set([
  'industrial', 'manufacture', 'factory', 'warehouse', 'works', 'hangar',
]);
const CIVIC_BUILDING = new Set([
  'school', 'hospital', 'mosque', 'kindergarten', 'retail', 'commercial',
  'church', 'university', 'college', 'government', 'public', 'civic',
]);
const RESIDENTIAL_BUILDING = new Set([
  'house', 'apartments', 'residential', 'dormitory', 'terrace', 'bungalow',
]);

/**
 * Coarse kind for palette/tint + floor-height selection. Tags are the raw
 * OSM way tags (aeroway=hangar counts as a hangar even when building=yes).
 */
export function kindOf(tags = {}) {
  const b = String(tags.building ?? '').toLowerCase();
  if (String(tags.aeroway ?? '').toLowerCase() === 'hangar' || b === 'hangar') return 'hangar';
  if (INDUSTRIAL_BUILDING.has(b)) return 'industrial';
  if (CIVIC_BUILDING.has(b)) return 'civic';
  if (RESIDENTIAL_BUILDING.has(b)) return 'residential';
  return 'other';
}

export function isIndustrialKind(kind) {
  return kind === 'industrial' || kind === 'hangar';
}

/**
 * Terminal context radius (m) around the Sangachal pin. Untagged sheds inside
 * the terminal fence read as plant structures, not generic buildings.
 */
export const TERMINAL_CONTEXT_M = 2200;

/**
 * Raise a generic 'other' footprint to 'industrial' when its centroid sits
 * inside the terminal context radius. Only the KIND changes — no height is
 * invented and the tier stays whatever heightFor stamps (approximated unless
 * building:levels was tagged). Boundary is inclusive.
 */
export function contextKind(kind, cx, cz, radiusM = TERMINAL_CONTEXT_M) {
  if (kind !== 'other') return kind;
  const x = Number(cx);
  const z = Number(cz);
  const r = Number(radiusM);
  if (!Number.isFinite(x) || !Number.isFinite(z) || !(r > 0)) return kind;
  return Math.hypot(x, z) <= r ? 'industrial' : kind;
}

/**
 * Exact-duplicate ring fingerprint: coordinates rounded to `precision`
 * decimals (default 0.1 m, the sidecar precision) joined in ring order. A
 * closed ring and its open form hash the same; two rings with the same
 * vertices in a different winding do NOT (only byte-identical copies are
 * duplicates — a mirrored/reversed ring is a different polygon).
 */
export function ringSignature(pts, precision = 1) {
  if (!Array.isArray(pts) || !pts.length) return '';
  const p = Math.max(0, Math.min(9, Math.trunc(Number(precision)) || 0));
  const f = 10 ** p;
  const out = [];
  for (const pt of pts) {
    if (!Array.isArray(pt) || pt.length < 2) continue;
    const x = Math.round(Number(pt[0]) * f) / f;
    const z = Math.round(Number(pt[1]) * f) / f;
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
    out.push(`${x},${z}`);
  }
  while (out.length > 3 && out[0] === out[out.length - 1]) out.pop();
  return out.join(';');
}

/** Absolute footprint area (m²), shoelace; open or closed ring both fine. */
export function footprintArea(pts) {
  if (!Array.isArray(pts) || pts.length < 3) return 0;
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(a) / 2;
}

/** Area-weighted polygon centroid; falls back to the vertex mean if degenerate. */
export function polygonCentroid(pts) {
  if (!Array.isArray(pts) || !pts.length) return [0, 0];
  let a = 0;
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    const cross = p[0] * q[1] - q[0] * p[1];
    a += cross;
    cx += (p[0] + q[0]) * cross;
    cz += (p[1] + q[1]) * cross;
  }
  if (Math.abs(a) < 1e-6) {
    let sx = 0;
    let sz = 0;
    for (const p of pts) { sx += p[0]; sz += p[1]; }
    return [sx / pts.length, sz / pts.length];
  }
  return [cx / (3 * a), cz / (3 * a)];
}

/** Equal-area disc radius for a tank footprint (r = sqrt(A/pi)). */
export function tankRadiusM(pts) {
  const a = footprintArea(pts);
  return a > 0 ? Math.sqrt(a / Math.PI) : 0;
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

/**
 * Approximated building height from footprint area + kind. No surveyed
 * height — caller stamps TIER_APPROXIMATED.
 *   <300 m²            -> 4 m (small outbuilding / gatehouse)
 *   industrial/hangar  -> 6 m, 9 m >=1,200 m², 12 m >=5,000 m²
 *   other              -> 6 m >=1,200 m², 9 m >=5,000 m²
 * capped at APPROX_MAX_H_M.
 */
export function approxHeightM(area, kind = 'other') {
  const a = Number(area);
  if (!(a > 0)) return 4;
  let h;
  if (a < 300) h = 4;
  else if (isIndustrialKind(kind)) h = a >= 5000 ? 12 : a >= 1200 ? 9 : 6;
  else h = a >= 5000 ? 9 : a >= 1200 ? 6 : 4;
  return round1(Math.min(APPROX_MAX_H_M, h));
}

/**
 * Building height + provenance.
 * OSM building:levels wins (levels × floor height; the single raw `height`
 * tag is honoured and bucketed under `levels` because it is measured, not
 * approximated). Otherwise area/type approximation.
 * Returns { h, source: 'levels'|'area'|'type', tier }.
 */
export function heightFor({ levels, height, area, kind = 'other' } = {}) {
  const lv = Number(levels);
  if (Number.isFinite(lv) && lv > 0) {
    const raw = Number(height);
    const floor = isIndustrialKind(kind) ? FLOOR_INDUSTRIAL_M : FLOOR_DEFAULT_M;
    const h = Number.isFinite(raw) && raw > 0 ? raw : lv * floor;
    return { h: round1(h), source: 'levels', tier: TIER_DERIVED };
  }
  return {
    h: approxHeightM(area, kind),
    source: isIndustrialKind(kind) ? 'type' : 'area',
    tier: TIER_APPROXIMATED,
  };
}

/**
 * Tank height: building:levels when tagged (rare), else the radius table
 * approximated. Returns { h, source: 'levels'|'radius', tier }.
 *   r < 15 -> 8 m, r < 30 -> 12 m, r < 60 -> 20 m, else 24 m.
 */
export function tankHeightFor({ radiusM, levels } = {}) {
  const lv = Number(levels);
  const r = Number(radiusM);
  if (Number.isFinite(lv) && lv > 0) {
    return { h: round1(lv * FLOOR_INDUSTRIAL_M), source: 'levels', tier: TIER_DERIVED };
  }
  if (!(r > 0)) return { h: 8, source: 'radius', tier: TIER_APPROXIMATED };
  const h = r < 15 ? 8 : r < 30 ? 12 : r < 60 ? 20 : 24;
  return { h, source: 'radius', tier: TIER_APPROXIMATED };
}

/** Road ribbon width (m) by OSM highway class; links inherit the parent. */
export const ROAD_WIDTH_M = Object.freeze({
  motorway: 12, trunk: 12, primary: 12,
  motorway_link: 12, trunk_link: 12, primary_link: 12,
  secondary: 9, secondary_link: 9,
  tertiary: 7.5, tertiary_link: 7.5,
  unclassified: 6, residential: 6, living_street: 5,
  service: 4.5,
  track: 3.5,
  footway: 2, path: 2, cycleway: 2,
  steps: 1.5,
});

export function roadWidthM(highwayClass) {
  return ROAD_WIDTH_M[String(highwayClass ?? '').toLowerCase()] ?? 4;
}

/** Paving polygons: raw landuse classes that are hardstanding/yard, not green. */
export const PAVING_LANDUSE = Object.freeze([
  'industrial', 'commercial', 'garages', 'farmyard', 'construction',
  'greenfield', 'quarry',
]);

export function isPavingLanduse(landuse) {
  return PAVING_LANDUSE.includes(String(landuse ?? '').toLowerCase());
}

const dist2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** True when `pt` lies within `radiusM` of ANY anchor (dedupe rule). */
export function nearAny(pt, anchors, radiusM) {
  if (!Array.isArray(anchors) || !(radiusM > 0)) return false;
  for (const a of anchors) {
    if (!a) continue;
    const p = Array.isArray(a) ? a : [a.x, a.z];
    if (dist2(pt, p) <= radiusM) return true;
  }
  return false;
}

/** Nearest anchor distance (diagnostics / dedupe evidence). */
export function nearestAnchorDist(pt, anchors) {
  let best = Infinity;
  for (const a of anchors ?? []) {
    const p = Array.isArray(a) ? a : [a.x, a.z];
    best = Math.min(best, dist2(pt, p));
  }
  return best;
}
