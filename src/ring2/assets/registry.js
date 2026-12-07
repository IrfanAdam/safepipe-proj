// src/ring2/assets/registry.js — stable, named asset index (Phase 02 Task 2).
//
// Pure: no DOM and no three.js. The registry is the single lookup for the
// twin's pickable assets — one record per OSM massing feature (2,266), every
// dims.js catalog structure (42) and every dims-derived zone (9). Records are
// validated here so a duplicate key, a missing name/bounds, a line asset
// without its polyline, or a zone without provenance fails loudly at load,
// not in a picker three frames later.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-02]

export const ASSET_KEYS_URL = '/data/sangachal-assets.json';

const CLASSES = new Set(['building', 'tank', 'road', 'paving', 'structure', 'zone']);
const NAME_SOURCES = new Set(['osm', 'catalog', 'generated']);
const TIERS = new Set(['derived', 'reconstructed', 'approximated']);
const SOURCES = new Set(['osm', 'board']);

export const OSM_CLASSES = Object.freeze(['building', 'tank', 'road', 'paving']);

/** Stable OSM asset key: `osm:<cls>:<osmId>`. */
export function assetKeyFor(cls, osmId) {
  if (!OSM_CLASSES.includes(cls)) {
    throw new Error(`assetKeyFor: unknown OSM class "${cls}"`);
  }
  if (osmId === undefined || osmId === null || osmId === '') {
    throw new Error('assetKeyFor: missing osmId');
  }
  return `osm:${cls}:${osmId}`;
}

function assertRecord(record, index) {
  const where = `asset record ${index}${record?.key ? ` (${record.key})` : ''}`;
  if (!record || typeof record !== 'object') throw new Error(`${where}: not an object`);
  for (const field of ['key', 'id', 'cls', 'kind', 'name', 'nameSource', 'tier', 'source']) {
    if (record[field] === undefined || record[field] === null || record[field] === '') {
      throw new Error(`${where}: missing required field "${field}"`);
    }
  }
  if (typeof record.key !== 'string' || !record.key) throw new Error(`${where}: bad key`);
  if (!CLASSES.has(record.cls)) throw new Error(`${where}: unknown cls "${record.cls}"`);
  if (!NAME_SOURCES.has(record.nameSource)) {
    throw new Error(`${where}: unknown nameSource "${record.nameSource}"`);
  }
  if (!TIERS.has(record.tier)) throw new Error(`${where}: unknown tier "${record.tier}"`);
  if (!SOURCES.has(record.source)) throw new Error(`${where}: unknown source "${record.source}"`);
  if (typeof record.name !== 'string' || !record.name.trim()) throw new Error(`${where}: bad name`);

  for (const field of ['x', 'z', 'lat', 'lon']) {
    if (!Number.isFinite(record[field])) throw new Error(`${where}: ${field} is not finite`);
  }
  for (const field of ['h', 'w', 'd', 'r']) {
    if (record[field] !== undefined && !Number.isFinite(record[field])) {
      throw new Error(`${where}: ${field} is not finite`);
    }
  }

  const b = record.bounds;
  if (!b || typeof b !== 'object') throw new Error(`${where}: missing bounds`);
  for (const field of ['minX', 'minZ', 'maxX', 'maxZ']) {
    if (!Number.isFinite(b[field])) throw new Error(`${where}: bounds.${field} is not finite`);
  }
  if (b.minX > b.maxX || b.minZ > b.maxZ) throw new Error(`${where}: inverted bounds`);

  if (record.source === 'osm') {
    if (record.osmId === undefined || record.osmId === null) {
      throw new Error(`${where}: OSM record without osmId`);
    }
    if (record.key !== assetKeyFor(record.cls, record.osmId) &&
        !record.key.startsWith(`${assetKeyFor(record.cls, record.osmId)}#`)) {
      throw new Error(`${where}: key does not match cls/osmId`);
    }
    if (record.nameSource === 'generated') {
      const honest = `Unnamed ${record.cls} · OSM ${record.osmId}`;
      if (record.name !== honest) {
        throw new Error(`${where}: generated label must read "${honest}"`);
      }
    }
  }

  if (record.cls === 'road' || record.cls === 'paving') {
    if (!Array.isArray(record.pts) || record.pts.length < 2) {
      throw new Error(`${where}: ${record.cls} record without polyline pts`);
    }
  }
  if (record.pts !== undefined) {
    if (!Array.isArray(record.pts)) throw new Error(`${where}: pts must be an array`);
    for (const pt of record.pts) {
      if (!Array.isArray(pt) || pt.length !== 2 ||
          !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
        throw new Error(`${where}: pts entry is not a finite [x, z] pair`);
      }
    }
  }

  if (record.cls === 'zone') {
    if (record.source !== 'board') throw new Error(`${where}: zone must be catalog-sourced`);
    if (!Number.isFinite(record.r) || record.r <= 0) throw new Error(`${where}: zone needs r > 0`);
    if (typeof record.derivedFrom !== 'string' || !record.derivedFrom.trim()) {
      throw new Error(`${where}: zone without derivedFrom provenance`);
    }
  }
}

/**
 * Build the asset registry.
 * @param {Array<object>} records asset records (see CONTRACT.md)
 * @param {object} [dims] src/ring2/facilities/dims.js exports, optional
 * @returns {{ list: object[], byKey: Map, byOsmId: Map, stats: object }}
 */
export function buildRegistry(records, dims = null) {
  if (!Array.isArray(records)) throw new Error('buildRegistry: records must be an array');
  const list = [];
  const byKey = new Map();
  const byOsmId = new Map();
  let duplicateOsmIds = 0;

  records.forEach((record, i) => {
    assertRecord(record, i);
    if (byKey.has(record.key)) throw new Error(`buildRegistry: duplicate key "${record.key}"`);
    byKey.set(record.key, record);
    list.push(record);
    if (record.source === 'osm') {
      if (byOsmId.has(record.osmId)) duplicateOsmIds += 1;
      else byOsmId.set(record.osmId, record); // first ring owns the id
    }
  });

  const byClass = {};
  const byTier = {};
  const byNameSource = {};
  const bySource = {};
  for (const record of list) {
    byClass[record.cls] = (byClass[record.cls] ?? 0) + 1;
    byTier[record.tier] = (byTier[record.tier] ?? 0) + 1;
    byNameSource[record.nameSource] = (byNameSource[record.nameSource] ?? 0) + 1;
    bySource[record.source] = (bySource[record.source] ?? 0) + 1;
  }

  const stats = {
    total: list.length,
    osm: bySource.osm ?? 0,
    board: bySource.board ?? 0,
    catalog: byClass.structure ?? 0,
    zones: byClass.zone ?? 0,
    named: byNameSource.osm ?? 0,
    generated: byNameSource.generated ?? 0,
    catalogLabels: byNameSource.catalog ?? 0,
    byClass,
    byTier,
    byNameSource,
    bySource,
    duplicateOsmIds,
    dims: Boolean(dims),
  };

  return { list, byKey, byOsmId, stats };
}

/**
 * Fetch + build the registry. `fetchImpl` keeps this testable in node.
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{ list: object[], byKey: Map, byOsmId: Map, stats: object }>}
 */
export async function loadRegistry(fetchImpl = globalThis.fetch) {
  if (typeof fetchImpl !== 'function') throw new Error('loadRegistry: fetch unavailable');
  const response = await fetchImpl(ASSET_KEYS_URL);
  if (!response || response.ok === false) {
    throw new Error(`loadRegistry: ${ASSET_KEYS_URL} -> HTTP ${response?.status ?? 'error'}`);
  }
  const payload = await response.json();
  const records = Array.isArray(payload) ? payload : payload?.records;
  if (!Array.isArray(records)) throw new Error('loadRegistry: payload has no records array');
  return buildRegistry(records, payload?.dims ?? null);
}

/** Records whose class is solid enough to take pick precedence. */
export const SOLID_CLASSES = Object.freeze(['building', 'tank', 'structure']);
