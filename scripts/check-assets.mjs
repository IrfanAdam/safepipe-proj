#!/usr/bin/env node
// scripts/check-assets.mjs — offline contract check for the committed asset
// registry (public/data/sangachal-assets.json).
//
// Static data, static check: this script never imports three.js or the app,
// reads the committed JSON, and asserts every record against the rules
// src/ring2/assets/registry.js enforces at load (unique keys, allowed cls /
// nameSource / tier / source, bounds, polyline presence, zone provenance,
// honest generated labels) plus the facts the generator promises in meta
// (counts, duplicate-ring suffixes, naming policy). It finishes with a stable
// SHA-256 digest — file bytes and canonical records — so two runs of the same
// commit print the same two lines.
//
// The registry itself is invoked afterwards as a parity pass: if the runtime
// validator would reject the file, this script fails too, so the checker
// cannot drift from the code that actually consumes the data.
//
// Usage:
//   node scripts/check-assets.mjs                       # repo file
//   node scripts/check-assets.mjs <path>                # any copy (fixtures)
//   node scripts/check-assets.mjs <path> --json         # machine report
//   node scripts/check-assets.mjs --expect-total=2320 --expect-osm=2269 ...
//
// Exit codes: 0 pass, 1 contract violation, 2 unreadable/unparseable input.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-02]

import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_PATH = join(ROOT, 'public', 'data', 'sangachal-assets.json');

/* ---------------- contract (mirrors src/ring2/assets/registry.js) ---------------- */

export const ALLOWED_CLASSES = Object.freeze([
  'building', 'tank', 'road', 'paving', 'structure', 'zone',
]);
export const OSM_CLASSES = Object.freeze(['building', 'tank', 'road', 'paving']);
export const NAME_SOURCES = Object.freeze(['osm', 'catalog', 'generated']);
export const TIERS = Object.freeze(['derived', 'reconstructed', 'approximated']);
export const SOURCES = Object.freeze(['osm', 'board']);
export const REQUIRED_FIELDS = Object.freeze([
  'key', 'id', 'cls', 'kind', 'name', 'nameSource', 'tier', 'source',
]);

/** Documented totals the generator emits; overridable for a deliberate re-cut. */
export const EXPECTED = Object.freeze({
  total: 2317,
  osm: 2266,
  catalog: 42,
  zones: 9,
});

const NOUN = Object.freeze({
  building: 'building',
  tank: 'tank',
  road: 'road',
  paving: 'paving',
  structure: 'structure',
});

/** Bounds slack: coordinates are rounded to 0.1 m, so allow one rounding step. */
const BOUNDS_TOL = 0.11;

/* ---------------- helpers ---------------- */

const isFiniteNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** Sorted-key JSON so the canonical digest ignores key order and whitespace. */
function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

const sha256 = (input) => createHash('sha256').update(input).digest('hex');

const generatedLabel = (cls, id) => `Unnamed ${NOUN[cls] ?? 'asset'} · OSM ${id}`;
const GENERATED_SHAPE = /^Unnamed .+ · OSM \d+$/;

/** Split `osm:tank:551996655#2` into base key + numeric ring suffix. */
function splitRing(key) {
  const m = /^(.*)#(\d+)$/.exec(key);
  return m ? { base: m[1], ring: Number(m[2]) } : { base: key, ring: 1 };
}

function tally(list, field) {
  const out = {};
  for (const record of list) {
    const value = record?.[field];
    out[value] = (out[value] ?? 0) + 1;
  }
  return out;
}

/* ---------------- validation ---------------- */

/**
 * Validate one assets payload (the parsed JSON object).
 * @param {unknown} payload
 * @param {{
 *   expected?: {total:number,osm:number,catalog:number,zones:number},
 *   osmTags?: Map<number, object>|null,
 *   sidecarFeatures?: number|null,
 * }} [options]
 * @returns {{ok:boolean, errors:string[], warnings:string[], counts:object, digest:{sha256:string,canonical:string}}}
 */
export function validatePayload(payload, options = {}) {
  const expected = { ...EXPECTED, ...(options.expected ?? {}) };
  const errors = [];
  const warnings = [];
  const fail = (code, where, message) => errors.push(`${code}: ${where}: ${message}`);

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    fail('SHAPE', 'payload', 'expected an object with meta + records');
    return {
      ok: false, errors, warnings,
      counts: {}, digest: { sha256: '', canonical: sha256(stableStringify(payload)) },
    };
  }

  const meta = payload.meta;
  const records = payload.records;

  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) fail('SHAPE', 'payload.meta', 'missing meta object');
  if (!Array.isArray(records)) {
    fail('SHAPE', 'payload.records', 'records must be an array');
    return {
      ok: false, errors, warnings,
      counts: {}, digest: { sha256: '', canonical: sha256(stableStringify(payload)) },
    };
  }
  if (records.length === 0) fail('SHAPE', 'payload.records', 'records is empty');

  /* --- meta: provenance the file cannot ship without --- */
  if (meta && typeof meta === 'object') {
    const where = 'meta';
    for (const field of ['crs', 'units', 'generated_from', 'geometry']) {
      if (typeof meta[field] !== 'string' || !meta[field].trim()) {
        fail('META', where, `missing string field "${field}"`);
      }
    }
    if (meta.crs !== undefined && meta.crs !== 'EPSG:4326') {
      fail('META', where, `crs must be "EPSG:4326", got "${meta.crs}"`);
    }
    if (meta.license !== 'ODbL-1.0') {
      fail('META', where, `license must be "ODbL-1.0" for OSM-derived data, got "${meta.license}"`);
    }
    if (typeof meta.attribution !== 'string' || !meta.attribution.includes('OpenStreetMap')) {
      fail('META', where, 'attribution must credit "OpenStreetMap"');
    }
    const site = meta.site;
    if (!site || typeof site !== 'object') fail('META', where, 'missing site {lat,lon}');
    else {
      if (!isFiniteNum(site.lat) || site.lat < -90 || site.lat > 90) fail('META', where, 'site.lat out of range');
      if (!isFiniteNum(site.lon) || site.lon < -180 || site.lon > 180) fail('META', where, 'site.lon out of range');
    }
    if (!meta.naming || typeof meta.naming?.precedence !== 'string') {
      fail('META', where, 'missing naming.precedence policy');
    }
    if (!meta.keys || typeof meta.keys?.osm !== 'string' || typeof meta.keys?.catalog !== 'string' ||
        typeof meta.keys?.zone !== 'string') {
      fail('META', where, 'missing keys.{osm,catalog,zone} schema');
    }
    if (meta.osm_base_timestamp !== null && typeof meta.osm_base_timestamp !== 'string') {
      fail('META', where, 'osm_base_timestamp must be an ISO string or null');
    }
  }

  /* --- per-record checks --- */
  const seenKeys = new Map();
  const seenIds = new Map();
  const ringCounts = new Map(); // base key -> [suffixes]
  const storedDuplicateRings = Array.isArray(meta?.duplicate_ring_ids) ? meta.duplicate_ring_ids : [];

  records.forEach((record, index) => {
    const label = typeof record?.key === 'string' && record.key ? record.key : `#${index}`;
    const where = `record[${index}] ${label}`;

    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      fail('RECORD', where, 'not an object');
      return;
    }

    for (const field of REQUIRED_FIELDS) {
      if (record[field] === undefined || record[field] === null || record[field] === '') {
        fail('RECORD', where, `missing required field "${field}"`);
      }
    }

    if (typeof record.key === 'string' && record.key) {
      if (seenKeys.has(record.key)) {
        fail('KEY_DUPLICATE', where, `duplicate key (also record[${seenKeys.get(record.key)}])`);
      } else {
        seenKeys.set(record.key, index);
      }
      if (/\s/.test(record.key)) fail('KEY', where, 'key contains whitespace');
      const { base, ring } = splitRing(record.key);
      if (!ringCounts.has(base)) ringCounts.set(base, []);
      ringCounts.get(base).push({ ring, index });
    }

    if (!ALLOWED_CLASSES.includes(record.cls)) {
      fail('CLASS', where, `unknown cls "${record.cls}" (allowed: ${ALLOWED_CLASSES.join(', ')})`);
    }
    if (!NAME_SOURCES.includes(record.nameSource)) {
      fail('NAME_SOURCE', where, `unknown nameSource "${record.nameSource}"`);
    }
    if (!TIERS.includes(record.tier)) {
      fail('TIER', where, `unknown tier "${record.tier}" (allowed: ${TIERS.join(', ')})`);
    }
    if (!SOURCES.includes(record.source)) {
      fail('SOURCE', where, `unknown source "${record.source}" (allowed: ${SOURCES.join(', ')})`);
    }
    if (typeof record.kind !== 'string' || !record.kind.trim()) {
      fail('RECORD', where, 'kind must be a non-empty string');
    }
    if (typeof record.name !== 'string' || !record.name.trim()) {
      fail('NAME', where, 'name must be a non-empty string');
    }

    for (const field of ['x', 'z', 'lat', 'lon']) {
      if (!isFiniteNum(record[field])) fail('GEO', where, `${field} is not a finite number`);
    }
    if (isFiniteNum(record.lat) && (record.lat < -90 || record.lat > 90)) fail('GEO', where, 'lat out of range');
    if (isFiniteNum(record.lon) && (record.lon < -180 || record.lon > 180)) fail('GEO', where, 'lon out of range');

    for (const field of ['h', 'w', 'd', 'r']) {
      if (record[field] === undefined) continue;
      if (!isFiniteNum(record[field])) fail('DIMS', where, `${field} is present but not a finite number`);
      else if (record[field] <= 0) fail('DIMS', where, `${field} must be > 0, got ${record[field]}`);
    }

    /* bounds: present, finite, ordered, and containing the anchor */
    const b = record.bounds;
    if (!b || typeof b !== 'object' || Array.isArray(b)) {
      fail('BOUNDS', where, 'missing bounds object');
    } else {
      for (const field of ['minX', 'minZ', 'maxX', 'maxZ']) {
        if (!isFiniteNum(b[field])) fail('BOUNDS', where, `bounds.${field} is not finite`);
      }
      if (isFiniteNum(b.minX) && isFiniteNum(b.maxX) && b.minX > b.maxX) {
        fail('BOUNDS', where, `inverted bounds (minX ${b.minX} > maxX ${b.maxX})`);
      }
      if (isFiniteNum(b.minZ) && isFiniteNum(b.maxZ) && b.minZ > b.maxZ) {
        fail('BOUNDS', where, `inverted bounds (minZ ${b.minZ} > maxZ ${b.maxZ})`);
      }
      if (isFiniteNum(record.x) && isFiniteNum(b.minX) && isFiniteNum(b.maxX) &&
          (record.x < b.minX - BOUNDS_TOL || record.x > b.maxX + BOUNDS_TOL)) {
        fail('BOUNDS', where, `anchor x ${record.x} outside [${b.minX}, ${b.maxX}]`);
      }
      if (isFiniteNum(record.z) && isFiniteNum(b.minZ) && isFiniteNum(b.maxZ) &&
          (record.z < b.minZ - BOUNDS_TOL || record.z > b.maxZ + BOUNDS_TOL)) {
        fail('BOUNDS', where, `anchor z ${record.z} outside [${b.minZ}, ${b.maxZ}]`);
      }
    }

    /* pts: line assets need a polyline, paving a ring */
    if (record.pts !== undefined) {
      if (!Array.isArray(record.pts)) {
        fail('PTS', where, 'pts must be an array of [x, z] pairs');
      } else {
        record.pts.forEach((pt, i) => {
          if (!Array.isArray(pt) || pt.length !== 2 || !isFiniteNum(pt[0]) || !isFiniteNum(pt[1])) {
            fail('PTS', where, `pts[${i}] is not a finite [x, z] pair`);
          }
        });
      }
    }
    if (record.cls === 'road' && (!Array.isArray(record.pts) || record.pts.length < 2)) {
      fail('PTS', where, 'road record without polyline pts (>= 2 points)');
    }
    if (record.cls === 'paving' && (!Array.isArray(record.pts) || record.pts.length < 3)) {
      fail('PTS', where, 'paving record without ring pts (>= 3 points)');
    }

    /* key namespace rules */
    const { base } = splitRing(String(record.key ?? ''));
    if (record.source === 'osm') {
      if (!OSM_CLASSES.includes(record.cls)) {
        fail('KEY', where, `source "osm" cannot carry cls "${record.cls}"`);
      }
      if (record.osmId === undefined || record.osmId === null || record.osmId === '') {
        fail('KEY', where, 'OSM record without osmId');
      } else {
        const want = `osm:${record.cls}:${record.osmId}`;
        if (base !== want) fail('KEY', where, `key base "${base}" should be "${want}"`);
      }
    } else if (record.source === 'board') {
      if (record.cls === 'structure') {
        if (!String(record.key ?? '').startsWith('t0:')) fail('KEY', where, 'catalog structure key must be "t0:<slug>"');
        if (record.key !== `t0:${record.id}`) fail('KEY', where, `structure key should be "t0:${record.id}"`);
      } else if (record.cls === 'zone') {
        if (!String(record.key ?? '').startsWith('zone:')) fail('KEY', where, 'zone key must be "zone:<slug>"');
        if (record.key !== `zone:${record.id}`) fail('KEY', where, `zone key should be "zone:${record.id}"`);
      } else {
        fail('KEY', where, `board record cannot carry cls "${record.cls}"`);
      }
    }

    /* nameSource honesty: a generated label never claims a survey */
    const nameText = typeof record.name === 'string' ? record.name : '';
    if (record.nameSource === 'generated') {
      if (record.source !== 'osm') {
        fail('NAME_SOURCE', where, 'generated labels exist only on OSM records');
      }
      const honest = generatedLabel(record.cls, record.osmId);
      if (nameText !== honest) {
        fail('NAME', where, `generated label must read "${honest}", got "${nameText}"`);
      }
    } else if (GENERATED_SHAPE.test(nameText)) {
      fail('NAME_SOURCE', where, `label "${nameText}" reads generated but claims nameSource "${record.nameSource}"`);
    }
    if (record.nameSource === 'osm' && record.source !== 'osm') {
      fail('NAME_SOURCE', where, 'nameSource "osm" on a non-OSM record');
    }
    if (record.nameSource === 'catalog' && record.source !== 'board') {
      fail('NAME_SOURCE', where, 'nameSource "catalog" on a non-board record');
    }

    /* zones: circle + provenance, never invented geometry */
    if (record.cls === 'zone') {
      if (record.source !== 'board') fail('ZONE', where, 'zone must be board-sourced');
      if (record.nameSource !== 'catalog') fail('ZONE', where, 'zone names come from the dims catalog');
      if (!isFiniteNum(record.r) || record.r <= 0) fail('ZONE', where, 'zone needs r > 0');
      if (typeof record.derivedFrom !== 'string' || !record.derivedFrom.trim()) {
        fail('ZONE', where, 'zone without derivedFrom provenance');
      }
      if (record.pts !== undefined) fail('ZONE', where, 'zone geometry is a circle (r), not pts');
    }
    if (record.cls !== 'zone' && record.derivedFrom !== undefined) {
      warnings.push(`FIELD: ${where}: derivedFrom outside a zone record`);
    }

    /* id collisions inside a namespace (OSM rings intentionally share osmId) */
    if (record.source === 'board') {
      const idKey = `${record.cls}:${record.id}`;
      if (seenIds.has(idKey)) {
        fail('KEY', where, `duplicate id "${record.id}" for cls ${record.cls}`);
      }
      seenIds.set(idKey, index);
    }

    /* name honesty against the raw Overpass tags, when the sidecar is present */
    if (options.osmTags && record.source === 'osm' && typeof record.osmId === 'number') {
      const tags = options.osmTags.get(record.osmId);
      if (!tags) {
        fail('OSM_TAGS', where, `osmId ${record.osmId} absent from osm-sangachal.json`);
      } else {
        const surveyed = ['name:en', 'name', 'ref']
          .map((k) => tags[k])
          .find((v) => typeof v === 'string' && v.trim());
        if (surveyed) {
          if (record.nameSource !== 'osm') {
            fail('OSM_TAGS', where, `way ${record.osmId} carries "${surveyed.trim()}" but nameSource is "${record.nameSource}"`);
          } else if (record.name !== surveyed.trim()) {
            fail('OSM_TAGS', where, `way ${record.osmId} name "${surveyed.trim()}" != record "${record.name}"`);
          }
        } else if (record.nameSource !== 'generated') {
          fail('OSM_TAGS', where, `way ${record.osmId} has no name tag but nameSource is "${record.nameSource}"`);
        }
      }
    }
  });

  /* --- duplicate-ring suffixes: base first, then contiguous #2..#n --- */
  const computedDuplicateRings = [];
  for (const [base, entries] of ringCounts) {
    const rings = entries.map((e) => e.ring).sort((a, b) => a - b);
    if (!rings.includes(1)) fail('SUFFIX', 'records', `ring suffix without its base key "${base}"`);
    if (entries.length > 1) {
      const expectedRings = Array.from({ length: rings.length }, (_, i) => i + 1);
      if (rings.join(',') !== expectedRings.join(',')) {
        fail('SUFFIX', 'records', `"${base}" ring suffixes are [${rings}] — expected [${expectedRings}]`);
      }
      const ordered = [...entries].sort((a, b) => a.ring - b.ring);
      if (ordered[0].index > Math.min(...entries.map((e) => e.index))) {
        fail('SUFFIX', base, 'the base key must be the first ring in file order');
      }
      const [, cls, id] = base.split(':');
      computedDuplicateRings.push({ cls, id: Number(id), rings: rings.length });
    }
  }
  const declared = storedDuplicateRings
    .map((d) => `${d?.cls}:${Number(d?.id)}:${Number(d?.rings)}`)
    .sort();
  const computed = computedDuplicateRings
    .map((d) => `${d.cls}:${Number(d.id)}:${d.rings}`)
    .sort();
  if (declared.join('|') !== computed.join('|')) {
    fail('SUFFIX', 'meta.duplicate_ring_ids',
      `declared [${declared.join(', ') || 'none'}] != actual [${computed.join(', ') || 'none'}]`);
  }

  /* --- counts: meta tallies vs the records actually present --- */
  const byClass = tally(records, 'cls');
  const byTier = tally(records, 'tier');
  const byNameSource = tally(records, 'nameSource');
  const bySource = tally(records, 'source');
  const actual = {
    total: records.length,
    osm: bySource.osm ?? 0,
    board: bySource.board ?? 0,
    structures: byClass.structure ?? 0,
    zones: byClass.zone ?? 0,
    named: byNameSource.osm ?? 0,
    generated: byNameSource.generated ?? 0,
    catalog_labels: byNameSource.catalog ?? 0,
    byClass,
    byTier,
    byNameSource,
    bySource,
  };

  const declaredCounts = meta?.counts;
  if (!declaredCounts || typeof declaredCounts !== 'object') {
    fail('COUNT', 'meta.counts', 'missing counts block');
  } else {
    for (const field of ['total', 'osm', 'board', 'structures', 'zones', 'named', 'generated', 'catalog_labels']) {
      if (declaredCounts[field] !== actual[field]) {
        fail('COUNT', 'meta.counts', `${field}: declared ${declaredCounts[field]} != actual ${actual[field]}`);
      }
    }
    for (const field of ['byClass', 'byTier', 'byNameSource', 'bySource']) {
      if (stableStringify(declaredCounts[field]) !== stableStringify(actual[field])) {
        fail('COUNT', 'meta.counts', `${field} declared ${stableStringify(declaredCounts[field])} != actual ${stableStringify(actual[field])}`);
      }
    }
  }

  /* --- documented totals (or the caller's stated current actual) --- */
  if (actual.total !== expected.total) {
    fail('COUNT', 'totals', `total ${actual.total} != expected ${expected.total}`);
  }
  if (actual.osm !== expected.osm) {
    fail('COUNT', 'totals', `OSM ${actual.osm} != expected ${expected.osm}`);
  }
  if (actual.structures !== expected.catalog) {
    fail('COUNT', 'totals', `catalog structures ${actual.structures} != expected ${expected.catalog}`);
  }
  if (actual.zones !== expected.zones) {
    fail('COUNT', 'totals', `zones ${actual.zones} != expected ${expected.zones}`);
  }

  /* --- sidecar agreement: the registry cannot outgrow its massing input --- */
  if (options.sidecarFeatures != null && declaredCounts?.sidecar_features != null) {
    if (declaredCounts.sidecar_features !== options.sidecarFeatures) {
      fail('SIDECAR', 'meta.counts',
        `sidecar_features ${declaredCounts.sidecar_features} != massing features ${options.sidecarFeatures}`);
    }
    if (actual.osm !== options.sidecarFeatures) {
      fail('SIDECAR', 'totals', `OSM records ${actual.osm} != massing features ${options.sidecarFeatures}`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    counts: actual,
    digest: { sha256: '', canonical: sha256(stableStringify(payload)) },
  };
}

/* ---------------- CLI ---------------- */

function parseArgs(argv) {
  const opts = {
    file: DEFAULT_PATH,
    json: false,
    verbose: false,
    expected: { ...EXPECTED },
  };
  for (const arg of argv) {
    if (arg === '--json') opts.json = true;
    else if (arg === '--verbose' || arg === '-v') opts.verbose = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg.startsWith('--expect-')) {
      const [name, raw] = arg.slice('--expect-'.length).split('=');
      const key = name === 'structures' ? 'catalog' : name;
      const value = Number(raw);
      if (!Number.isInteger(value) || value < 0) throw new Error(`bad --expect-${name}=${raw}`);
      if (!(key in opts.expected)) throw new Error(`unknown expectation --expect-${name}`);
      opts.expected[key] = value;
    } else if (arg.startsWith('-')) throw new Error(`unknown flag ${arg}`);
    else opts.file = resolve(arg);
  }
  return opts;
}

const HELP = `usage: node scripts/check-assets.mjs [path] [--json] [--verbose]
         [--expect-total=N] [--expect-osm=N] [--expect-catalog=N] [--expect-zones=N]

Validates public/data/sangachal-assets.json against the registry contract and
prints a stable SHA-256 digest of the file bytes and the canonical records.`;

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`check-assets: ${error.message}`);
    return 2;
  }
  if (opts.help) {
    console.log(HELP);
    return 0;
  }

  let text;
  try {
    text = readFileSync(opts.file, 'utf8');
  } catch (error) {
    console.error(`IO: cannot read ${opts.file}: ${error.message}`);
    return 2;
  }

  let payload;
  try {
    payload = JSON.parse(text);
  } catch (error) {
    console.error(`PARSE: ${opts.file}: ${error.message}`);
    return 2;
  }

  /* Optional cross-checks: raw OSM tags and the massing sidecar, when adjacent. */
  const dataDir = dirname(opts.file);
  let osmTags = null;
  try {
    const raw = JSON.parse(readFileSync(join(dataDir, 'osm-sangachal.json'), 'utf8'));
    if (Array.isArray(raw?.elements)) {
      osmTags = new Map();
      for (const el of raw.elements) {
        if (el?.type === 'way' && typeof el.id === 'number') osmTags.set(el.id, el.tags ?? {});
      }
    }
  } catch { /* sidecar absent (fixtures): skip tag-level honesty */ }

  let sidecarFeatures = null;
  try {
    const massing = JSON.parse(readFileSync(join(dataDir, 'sangachal-massing.json'), 'utf8'));
    const parts = ['buildings', 'tanks', 'roads', 'paving']
      .map((key) => (Array.isArray(massing?.[key]) ? massing[key].length : 0));
    sidecarFeatures = parts.reduce((a, b) => a + b, 0);
  } catch { /* sidecar absent: skip */ }

  const report = validatePayload(payload, { expected: opts.expected, osmTags, sidecarFeatures });
  report.digest.sha256 = sha256(text);

  /* Parity with the runtime validator the app loads the file through. */
  const registryErrors = [];
  if (report.counts.total) {
    // Import lazily so a broken app module cannot hide a data error.
    return import('../src/ring2/assets/registry.js')
      .then(({ buildRegistry }) => {
        try {
          buildRegistry(payload.records);
        } catch (error) {
          registryErrors.push(`REGISTRY: ${error.message}`);
        }
        return finish(opts, report, registryErrors);
      })
      .catch((error) => {
        registryErrors.push(`REGISTRY: cannot load src/ring2/assets/registry.js — ${error.message}`);
        return finish(opts, report, registryErrors);
      });
  }
  return finish(opts, report, registryErrors);
}

function finish(opts, report, registryErrors) {
  const errors = [...report.errors, ...registryErrors];
  const ok = errors.length === 0;
  const { counts, digest } = report;

  if (opts.json) {
    const out = {
      ok,
      file: opts.file,
      digest: { sha256: digest.sha256, canonical: digest.canonical },
      counts: {
        total: counts.total ?? 0,
        osm: counts.osm ?? 0,
        board: counts.board ?? 0,
        structures: counts.structures ?? 0,
        zones: counts.zones ?? 0,
        named: counts.named ?? 0,
        generated: counts.generated ?? 0,
        catalog_labels: counts.catalog_labels ?? 0,
        byClass: counts.byClass ?? {},
      },
      errors,
      warnings: report.warnings,
    };
    console.log(JSON.stringify(out, null, 2));
  } else {
    const clsLine = Object.entries(counts.byClass ?? {})
      .map(([k, v]) => `${k} ${v}`)
      .join(', ');
    console.log(`assets: ${opts.file}`);
    console.log(`records: ${counts.total ?? 0} (osm ${counts.osm ?? 0}, board ${counts.board ?? 0})`);
    console.log(`classes: ${clsLine}`);
    console.log(`names: osm ${counts.named ?? 0}, catalog ${counts.catalog_labels ?? 0}, generated ${counts.generated ?? 0}`);
    console.log(`sha256: ${digest.sha256}`);
    console.log(`canonical: ${digest.canonical}`);
    for (const warning of report.warnings) console.log(`warn ${warning}`);
    if (!ok) {
      console.error(`\n${errors.length} contract violation(s):`);
      for (const error of errors) console.error(`  ${error}`);
      if (errors.some((e) => /^(COUNT|SUFFIX)/.test(e))) {
        console.error('\ncounts/suffix drift? pass --expect-total/--expect-osm/--expect-catalog/--expect-zones for a deliberate re-cut.');
      }
      console.error('FAIL');
    } else {
      console.log(`OK — ${counts.total} records, ${errors.length} errors`);
    }
  }
  return ok ? 0 : 1;
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const result = main();
  if (result && typeof result.then === 'function') {
    result.then((code) => { process.exitCode = code; });
  } else {
    process.exitCode = result;
  }
}
