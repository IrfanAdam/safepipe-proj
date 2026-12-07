// src/ring2/ops/markers.js — v1 marker vocabulary ported onto Phase 02 assets.
//
// Task 24: the hatch marker types from src/ops3d/markers.js (compressor,
// valve, terminal, wellhead/sensor) are re-pointed at the committed asset
// registry. There are NO marker coordinates in this file — every marker is a
// registry KEY, and consumers resolve the anchor through contract.js. A
// missing key therefore fails loudly instead of drawing at a made-up spot.
//
// Placement is limited to facilities whose surveyed/catalog identity matches
// the signature. The v1 wellhead/sensor signature ships in the type table but
// has zero instances: the Phase 02 inventory contains no surveyed wellhead or
// sensor mast, and a demo may not invent one.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]

import { HATCH_SIGNATURES } from '../../ops3d/markers.js';

/** The ported v1 hatch vocabulary (shape/angle/spacing per type). */
export const OPS_MARKER_TYPES = Object.freeze({
  ...HATCH_SIGNATURES,
});

const KNOWN = new Set(Object.keys(OPS_MARKER_TYPES));

/**
 * Marker instances. `key` MUST exist in public/data/sangachal-assets.json;
 * `label` is the registry label at the time of writing and is re-read from
 * the record by markerAnchors() — never trusted as a coordinate source.
 */
export const OPS_MARKERS = Object.freeze([
  {
    id: 'mk-compressor-scp',
    type: 'compressor',
    key: 't0:hall-scp-compressor',
    label: 'SCP compressor',
  },
  {
    id: 'mk-valve-gas-train-1',
    type: 'valve',
    key: 't0:gas-train-1',
    label: 'Gas train 1',
  },
  {
    id: 'mk-valve-gas-train-2',
    type: 'valve',
    key: 't0:gas-train-2',
    label: 'Gas train 2',
  },
  {
    id: 'mk-terminal-paving',
    type: 'terminal',
    key: 'osm:paving:1363840844',
    label: 'Səngəçal Neft Terminalı',
  },
]);

/** Types carried in the v1 set that have no honest Phase 02 instance. */
export const UNPLACED_MARKER_TYPES = Object.freeze({
  wellhead:
    'no surveyed wellhead/sensor asset exists in the Phase 02 inventory — not placed rather than invented',
});

/** Marker instance for a registry key, or null. */
export function markerForKey(key) {
  return OPS_MARKERS.find((marker) => marker.key === key) ?? null;
}

/** Marker instances of one v1 type. */
export function markersOfType(type) {
  return OPS_MARKERS.filter((marker) => marker.type === type);
}

/**
 * Resolve marker anchors through the registry. Every entry must resolve;
 * a missing key throws (a marker without geometry is a wiring bug).
 *
 * @param {Array<object>} markers OPS_MARKERS (or a subset)
 * @param {object} registry buildRegistry() result
 * @returns {Array<{id,type,key,label,x,z,lat,lon,record}>}
 */
export function markerAnchors(markers, registry) {
  const byKey = registry?.byKey;
  if (!byKey || typeof byKey.get !== 'function') {
    throw new Error('markerAnchors: registry.byKey required');
  }
  return (markers ?? OPS_MARKERS).map((marker) => {
    if (!KNOWN.has(marker.type)) {
      throw new Error(`markerAnchors: unknown v1 marker type "${marker.type}"`);
    }
    const record = byKey.get(marker.key);
    if (!record) throw new Error(`markerAnchors: unknown asset key "${marker.key}"`);
    return {
      id: marker.id,
      type: marker.type,
      key: marker.key,
      label: record.name ?? marker.label,
      x: record.x,
      z: record.z,
      lat: record.lat,
      lon: record.lon,
      record,
    };
  });
}

/** Deterministic census for tests/probes. */
export function markerSetStats(markers = OPS_MARKERS) {
  const byType = {};
  for (const marker of markers) byType[marker.type] = (byType[marker.type] ?? 0) + 1;
  return {
    total: markers.length,
    byType,
    types: Object.keys(OPS_MARKER_TYPES),
    unplaced: { ...UNPLACED_MARKER_TYPES },
  };
}
