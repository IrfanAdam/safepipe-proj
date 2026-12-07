// src/ring2/ops/focus.js — the one FOCUS pose law (Task 25/26).
//
// Extracted from main.js so node can prove the promise without a browser:
// after FOCUS the selected anchor projects to the viewport centre within the
// 5 px budget at NEAR. The pose is the same oblique NW quarter the camera
// preset uses (azimuth -45deg, polar 58deg) and a range derived from the
// record's own size, clamped 450..2600 m and never inside the orbit floor.
//
// Pure: no DOM, no three.js (callers apply the pose to their camera/controls).
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]

export const FOCUS_AZIMUTH_DEG = -45;
export const FOCUS_POLAR_DEG = 58;
export const FOCUS_MIN_RANGE_M = 450;
export const FOCUS_MAX_RANGE_M = 2600;
export const FOCUS_TOLERANCE_PX = 5;

const D2R = Math.PI / 180;

/** Size used for the range law (w/d/r/h with honest fallbacks). */
export function spanOf(record) {
  if (!record) return 1;
  const w = Number.isFinite(record.w)
    ? record.w
    : (Number.isFinite(record.r) ? record.r * 2 : 0);
  const d = Number.isFinite(record.d)
    ? record.d
    : (Number.isFinite(record.r) ? record.r * 2 : 0);
  const h = Number.isFinite(record.h) ? record.h : 6;
  return Math.max(w, d, h, 1);
}

/**
 * Camera pose that centres a record's ground anchor.
 *
 * @param {object} record registry asset record (contract shape)
 * @param {object} [opts]
 * @param {number} [opts.groundY=0] local terrain height at the anchor
 * @param {number} [opts.minDistance=250] OrbitControls floor (metres)
 * @returns {{target:{x,y,z}, position:{x,y,z}, range:number, span:number}|null}
 */
export function focusPoseFor(record, { groundY = 0, minDistance = 250 } = {}) {
  if (!record) return null;
  const tx = Number(record.x);
  const tz = Number(record.z);
  if (!Number.isFinite(tx) || !Number.isFinite(tz)) return null;
  const ty = Number.isFinite(Number(groundY)) ? Number(groundY) : 0;
  const span = spanOf(record);
  let range = Math.max(
    FOCUS_MIN_RANGE_M,
    Math.min(FOCUS_MAX_RANGE_M, span * 4 + 300),
  );
  const floor = Number(minDistance);
  if (Number.isFinite(floor) && floor > range) range = floor;

  const azim = FOCUS_AZIMUTH_DEG * D2R;
  const polar = FOCUS_POLAR_DEG * D2R;
  const sp = Math.sin(polar);
  const cp = Math.cos(polar);
  return {
    target: { x: tx, y: ty, z: tz },
    position: {
      x: tx + range * sp * Math.sin(azim),
      y: ty + range * cp,
      z: tz + range * sp * Math.cos(azim),
    },
    range,
    span,
  };
}

/**
 * Expected screen-space error (CSS px) of the anchor at the pose for a
 * pinhole camera looking at `target`. Used by tests and the live probe; the
 * browser probe measures the real camera, this is the law's own answer.
 *
 * @param {object} record
 * @param {object} pose focusPoseFor() result
 * @param {object} view { fovDeg, width, height }
 */
export function focusErrorPx(record, pose, { fovDeg = 36.87, width = 1440, height = 900 } = {}) {
  if (!record || !pose) return Infinity;
  const { target, position } = pose;
  const fov = Number(fovDeg) * D2R;
  const w = Math.max(1, Number(width));
  const h = Math.max(1, Number(height));
  const aspect = w / h;
  const forward = norm({
    x: target.x - position.x,
    y: target.y - position.y,
    z: target.z - position.z,
  });
  const right = norm(cross(forward, { x: 0, y: 1, z: 0 }));
  const up = cross(right, forward);
  const anchor = { x: record.x, y: target.y, z: record.z };
  const rel = {
    x: anchor.x - position.x,
    y: anchor.y - position.y,
    z: anchor.z - position.z,
  };
  const zCam = dot(rel, forward);
  if (zCam <= 1e-6) return Infinity;
  const xCam = dot(rel, right);
  const yCam = dot(rel, up);
  const f = 1 / Math.tan(fov / 2);
  const ndcX = (xCam * f) / (aspect * zCam);
  const ndcY = (yCam * f) / zCam;
  return Math.hypot((ndcX * w) / 2, (ndcY * h) / 2);
}

function dot(a, b) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function cross(a, b) {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function norm(v) {
  const len = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}
