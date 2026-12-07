// src/ring2/ops/state.js — ops selection state that survives the map<->twin trip.
//
// One small serialisable shape shared by both pages:
//   { asset: <registry key|null>, wo: <fixture work-order id|null> }
//
// The map writes it before opening the twin, the twin writes it on every
// selection, and both read it on boot. Keys are validated against the same
// prefixes the asset contract owns, so a hand-edited storage value can never
// smuggle a non-registry key into a panel.
//
// Pure except for the optional storage helpers, which are guarded for node.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]

export const OPS_STATE_KEY = 'safepipe.ops.selection.v1';
export const OPS_STATE_VERSION = 1;

const ASSET_KEY_RE = /^(?:osm:[a-z]+:\d+(?:#\d+)?|t0:[a-z0-9-]+|zone:[a-z0-9-]+)$/;
const WO_ID_RE = /^wo-\d{2}-\d{3}$/;

/** True for a key the Phase 02 registry can own. */
export function isAssetKey(value) {
  return typeof value === 'string' && ASSET_KEY_RE.test(value);
}

/** True for a deterministic WO fixture id (`wo-03-001`). */
export function isWorkOrderId(value) {
  return typeof value === 'string' && WO_ID_RE.test(value);
}

/** Empty state (never shared/mutated). */
export function emptyOpsState() {
  return { asset: null, wo: null };
}

/**
 * Normalise any input into the contract shape. Unknown/invalid fields drop to
 * null; this never throws on junk storage.
 */
export function normalizeOpsState(input) {
  const out = emptyOpsState();
  try {
    if (!input || typeof input !== 'object') return out;
    if (isAssetKey(input.asset)) out.asset = input.asset;
    if (isWorkOrderId(input.wo)) out.wo = input.wo;
  } catch { /* junk state is empty state */ }
  return out;
}

/** JSON string for storage. Stable key order for easy diffing. */
export function serializeOpsState(input) {
  const state = normalizeOpsState(input);
  return JSON.stringify({
    v: OPS_STATE_VERSION,
    asset: state.asset,
    wo: state.wo,
  });
}

/** Parse storage/URL text. Junk, wrong version and partial values are safe. */
export function parseOpsState(text) {
  if (!text || typeof text !== 'string') return emptyOpsState();
  try {
    const raw = JSON.parse(text);
    if (!raw || typeof raw !== 'object') return emptyOpsState();
    // Version 1 is the current shape; a missing version is treated as v1 so a
    // hand-written test value still reads.
    if (raw.v !== undefined && raw.v !== OPS_STATE_VERSION) return emptyOpsState();
    return normalizeOpsState(raw);
  } catch {
    return emptyOpsState();
  }
}

/** Read the persisted selection; never throws (private mode, SSR, node). */
export function readOpsState(storage = safeStorage()) {
  try {
    if (!storage || typeof storage.getItem !== 'function') return emptyOpsState();
    return parseOpsState(storage.getItem(OPS_STATE_KEY));
  } catch {
    return emptyOpsState();
  }
}

/** Persist the selection; returns the normalised state. */
export function writeOpsState(input, storage = safeStorage()) {
  const state = normalizeOpsState(input);
  try {
    if (storage && typeof storage.setItem === 'function') {
      storage.setItem(OPS_STATE_KEY, serializeOpsState(state));
    }
  } catch { /* private mode / quota — state stays in memory */ }
  return state;
}

/** Merge a patch into a state (null clears one field). */
export function mergeOpsState(base, patch) {
  const current = normalizeOpsState(base);
  const next = { ...current };
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'asset')) {
    next.asset = isAssetKey(patch.asset) ? patch.asset : null;
  }
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'wo')) {
    next.wo = isWorkOrderId(patch.wo) ? patch.wo : null;
  }
  return next;
}

function safeStorage() {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}
