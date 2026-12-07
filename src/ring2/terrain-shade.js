/* Safepipe Ops3D Ring-2 — src/ring2/terrain-shade.js (Phase 01 light/air).
 *
 * NW-SUN HILLSHADE (pure, node-testable — no DOM, no three, no fetch):
 * the takeover ground plate is a height-draped polar grid whose ONLY signal
 * was the hypsometric ramp (sea / low / high). At 12 km that ramp reads as a
 * flat planimetric map: the coastal plain is flat and the northern hills only
 * varied in colour, not in light. This module bakes a modeled relief term
 * into the plate's vertex colours WITHOUT touching the geometry, the lift,
 * the endpoints or the mix law:
 *
 *   shade(x, z) = clamp(1 + GAIN * (dot(n, L) - L.y), MIN, MAX)
 *
 * where n = normalize(-dh/dx, 1, -dh/dz) from central differences of the
 * live height field, and L is the SAME sun the scene lights use (SUN_POS,
 * the NW morning octant). A flat plane returns exactly 1.0; slopes that face
 * the sun brighten toward MAX, slopes that face away darken toward MIN.
 *
 * A central difference (not a forward one) is used so the term is
 * sign-symmetric: swapping the sample order across a ridge inverts the sign
 * instead of biasing one direction, which is what lets the unit tests pin
 * the slope sign rather than just the magnitude.
 *
 * The authored palette and the photo-derived solve stay in overlays.js; this
 * is a multiplier on the plate's vertex colour only (0.82..1.14, mean ~1 so
 * the plate's overall exposure is unchanged — relief, not a grade).
 *
 * [plan:2026-10-13_233337-ops3d-twin-work.md#phase-01]
 */
import { sampleH } from './field.js';

/* Sun the plate is shaded against. Kept identical in ratio to overlays.js
 * SUN_POS (-6000, 9000, 4000) so the baked hillshade agrees with the live
 * Lambert key: a face the sun lights is also a face this term brightens. */
export const SHADE_SUN = Object.freeze({ x: -6000, y: 9000, z: 4000 });

/* Half-range of the multiplier. The spec band is 0.82..1.14; the clamp
 * keeps a cliff from painting a black or blown slab. */
export const SHADE_MIN = 0.82;
export const SHADE_MAX = 1.14;

/* Slope gain: how many units of illumination above the flat plane map to
 * one unit of shade. Calibrated on the procedural north hill (230 m over a
 * 1600 m sigma -> dh/dz ~ 0.09): dot(n,L) - L.y ~ 0.046 there, so 3.0 lands
 * that slope near +0.14 — the top of the band — while the rolling plain
 * (dh ~ 0.004) stays a whisper under 1%. */
export const SHADE_GAIN = 3.0;

/* Central-difference step, metres. Wider than the z15 Terrarium cell
 * (~30 m at this latitude) so the gradient is a real slope, not a DEM
 * quantisation stair, and narrow enough to keep a 1.2 km close-up sharp. */
export const SHADE_STEP_M = 120;

const LEN = Math.hypot(SHADE_SUN.x, SHADE_SUN.y, SHADE_SUN.z) || 1;
const LX = SHADE_SUN.x / LEN;
const LY = SHADE_SUN.y / LEN;
const LZ = SHADE_SUN.z / LEN;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/**
 * Hillshade multiplier for one ground sample.
 * @param {number} x local twin x (metres, +east)
 * @param {number} z local twin z (metres, +south)
 * @param {(x:number,z:number)=>number} [sample] height sampler (defaults to
 *   the live field; tests inject a plane/ridge).
 * @param {number} [step] central-difference step in metres
 * @returns {number} 0.82..1.14, exactly 1 on a flat plane
 */
export function terrainShade(x, z, sample = sampleH, step = SHADE_STEP_M) {
  const px = Number(x);
  const pz = Number(z);
  if (!Number.isFinite(px) || !Number.isFinite(pz)) return 1;
  const s = typeof sample === 'function' ? sample : sampleH;
  const e = Number.isFinite(step) && step > 0 ? step : SHADE_STEP_M;
  let dhdx;
  let dhdz;
  try {
    dhdx = (s(px + e, pz) - s(px - e, pz)) / (2 * e);
    dhdz = (s(px, pz + e) - s(px, pz - e)) / (2 * e);
  } catch {
    return 1; // a sampler failure must never darken the plate
  }
  if (!Number.isFinite(dhdx) || !Number.isFinite(dhdz)) return 1;
  // Surface normal in height units: n = (-dh/dx, 1, -dh/dz), normalized.
  const invLen = 1 / Math.sqrt(dhdx * dhdx + 1 + dhdz * dhdz);
  const nx = -dhdx * invLen;
  const ny = invLen;
  const nz = -dhdz * invLen;
  const illum = nx * LX + ny * LY + nz * LZ;
  return clamp(1 + SHADE_GAIN * (illum - LY), SHADE_MIN, SHADE_MAX);
}
