// src/ring2/assets/contract.js — consumer contract for the asset registry.
//
// Phase 02 is the inventory every later layer points at: time, simulation and
// ops resolve an asset by its stable key here and read geometry from the
// record — never by rebuilding ad-hoc boxes or re-reading the massing JSON.
// This module is the one shape they share. Pure: no DOM, no three.js.
//
//   import { resolveAsset, anchorOf, geometryOf, labelOf } from './contract.js';
//   const record = resolveAsset(registry, 'osm:tank:551996655');
//   anchorOf(record);   // { x, z, lat, lon }
//   geometryOf(record); // circle | polyline | polygon | box
//
// Honesty rule: labelOf() derives `Unnamed <class> · OSM <id>` from the
// record's class + osmId whenever nameSource is 'generated', so a stale or
// hand-edited name string can never turn an unnamed survey feature into a
// fake human name.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-02]

/** Bumped when the record shape or a helper's return shape changes. */
export const ASSET_CONTRACT_VERSION = 2;

export const KEY_PREFIXES = Object.freeze({
  osm: 'osm:',
  catalog: 't0:',
  zone: 'zone:',
});

const listOf = (registry) => (Array.isArray(registry) ? registry : registry?.list);

/** 'osm' | 'catalog' | 'zone' | 'unknown' for a key or record. */
export function keyPrefix(key) {
  const text = String(key ?? '');
  for (const [name, prefix] of Object.entries(KEY_PREFIXES)) {
    if (text.startsWith(prefix)) return name;
  }
  return 'unknown';
}

/** The single lookup every consumer should use. Returns null when absent. */
export function resolveAsset(registry, key) {
  if (key === undefined || key === null) return null;
  const byKey = registry?.byKey;
  if (byKey && typeof byKey.get === 'function') return byKey.get(key) ?? null;
  const list = listOf(registry);
  if (!Array.isArray(list)) return null;
  return list.find((record) => record?.key === key) ?? null;
}

/** Resolve several keys; missing ones drop out (order preserved). */
export function resolveAssets(registry, keys) {
  const out = [];
  for (const key of keys ?? []) {
    const record = resolveAsset(registry, key);
    if (record) out.push(record);
  }
  return out;
}

/** Like resolveAsset but fails loudly — use where a missing key is a bug. */
export function requireAsset(registry, key) {
  const record = resolveAsset(registry, key);
  if (!record) throw new Error(`requireAsset: unknown asset key "${key}"`);
  return record;
}

/** True when the record's name is a generated placeholder, not a survey. */
export function isUnnamed(record) {
  return record?.nameSource === 'generated';
}

/**
 * Panel/label text. Generated labels are rebuilt from class + osmId so the
 * honesty does not depend on the stored string.
 */
export function labelOf(record) {
  if (!record) return null;
  if (isUnnamed(record) && record.osmId !== undefined && record.osmId !== null) {
    return `Unnamed ${record.cls} · OSM ${record.osmId}`;
  }
  return record.name ?? record.key ?? null;
}

/** Ground anchor every consumer should target (world metres + geo). */
export function anchorOf(record) {
  if (!record) return null;
  const { x, z, lat, lon } = record;
  if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
  return { x, z, lat: lat ?? null, lon: lon ?? null };
}

/**
 * Canonical geometry view — the only place consumers should branch on shape:
 *   { type: 'circle',   x, z, r }
 *   { type: 'polyline', pts }        roads
 *   { type: 'polygon',  pts }        paving rings
 *   { type: 'box',      x, z, bounds, w, d, h }
 */
export function geometryOf(record) {
  if (!record) return null;
  if (record.cls === 'road' && Array.isArray(record.pts)) {
    return { type: 'polyline', pts: record.pts };
  }
  if (record.cls === 'paving' && Array.isArray(record.pts)) {
    return { type: 'polygon', pts: record.pts };
  }
  if (Number.isFinite(record.r)) {
    return { type: 'circle', x: record.x, z: record.z, r: record.r };
  }
  if (record.bounds) {
    return {
      type: 'box',
      x: record.x,
      z: record.z,
      bounds: record.bounds,
      w: record.w ?? record.bounds.maxX - record.bounds.minX,
      d: record.d ?? record.bounds.maxZ - record.bounds.minZ,
      h: record.h ?? null,
    };
  }
  return null;
}

/** Evidence grade + attribution, never a verdict. */
export function provenanceOf(record) {
  if (!record) return null;
  return {
    tier: record.tier ?? null,
    source: record.source ?? null,
    nameSource: record.nameSource ?? null,
    derivedFrom: record.derivedFrom ?? null,
  };
}

/** Flat consumer view of one asset — safe to hand to sim/ops/HUD code. */
export function describeAsset(record) {
  if (!record) return null;
  return {
    contract: ASSET_CONTRACT_VERSION,
    key: record.key,
    cls: record.cls,
    kind: record.kind,
    name: labelOf(record),
    unnamed: isUnnamed(record),
    anchor: anchorOf(record),
    bounds: record.bounds ?? null,
    dims: {
      h: record.h ?? null,
      w: record.w ?? null,
      d: record.d ?? null,
      r: record.r ?? null,
    },
    geometry: geometryOf(record),
    provenance: provenanceOf(record),
  };
}

/** Every record of one class (e.g. all zones for an ops overlay). */
export function listByClass(registry, cls) {
  const list = listOf(registry);
  if (!Array.isArray(list)) return [];
  return list.filter((record) => record?.cls === cls);
}

/** Deterministic class counts for consumers that size buffers. */
export function countsByClass(registry) {
  const out = {};
  for (const record of listOf(registry) ?? []) {
    out[record.cls] = (out[record.cls] ?? 0) + 1;
  }
  return out;
}
