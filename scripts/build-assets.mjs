// scripts/build-assets.mjs — named asset registry for the Ring-2 twin.
//
// Static generator (run once, commit the output; deliberately NOT wired into
// `npm run build`). Reads:
//   - public/data/sangachal-massing.json   (2,266 OSM features, world metres)
//   - public/data/osm-sangachal.json       (raw Overpass tags by way id)
//   - src/ring2/facilities/dims.js         (T0/T1 catalog structures)
// and writes public/data/sangachal-assets.json:
//
//   { meta, records: [ ...asset records... ] }
//
// Assets are *catalog labels*, not invented real names. Name precedence is
// name:en > name > ref > a generated label. Generated labels are stamped
// nameSource 'catalog' — never 'osm' — so the registry cannot claim a
// generated name was surveyed. OSM polygon geometry stays out of the file:
// each record keeps a centroid (x, z, lat, lon), bounds, and where known
// h/w/d/r; consumers can join the massing sidecar for the polygons.
//
// Keys follow ../CONTRACT.md: osm:building:<id>, osm:tank:<id>,
// osm:road:<id>, osm:paving:<id>, t0:<slug>. A handful of OSM ways carry
// more than one distinct footprint ring (the massing builder keeps them on
// purpose), so the second and later rings get a stable "#2"/"#3" suffix.
// The base key always belongs to the first ring in sidecar order.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-02]

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { geoToWorld, worldToGeo, SANGACHAL } from '../src/ring2/site.js';
import { polygonCentroid } from '../src/ring2/facilities/massing-rules.js';
import {
  TIER,
  CRUDE_TANK, EOP_TANK, CONDENSATE_TANK, OFFSPEC_TANK, GAS_SPHERES,
  OIL_TRAIN, GAS_TRAIN, RACK, HALLS, FLARE, ADMIN_BLOCK, CAMP,
} from '../src/ring2/facilities/dims.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MASSING_PATH = join(ROOT, 'public', 'data', 'sangachal-massing.json');
const RAW_PATH = join(ROOT, 'public', 'data', 'osm-sangachal.json');
const OUT_PATH = join(ROOT, 'public', 'data', 'sangachal-assets.json');
const LICENSE = 'ODbL-1.0';
const ATTRIBUTION = '© OpenStreetMap contributors';

const r1 = (n) => Math.round(n * 10) / 10;
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

const massing = readJson(MASSING_PATH);
const raw = readJson(RAW_PATH);

const rawWays = new Map();
for (const el of raw.elements ?? []) {
  if (el.type === 'way') rawWays.set(el.id, el);
}
const tagsOf = (id) => rawWays.get(id)?.tags ?? {};

/* ---------------- names ---------------- */

/** name:en > name > ref; null when the OSM way carries none of them. */
function osmName(tags) {
  for (const key of ['name:en', 'name', 'ref']) {
    const value = tags[key];
    if (typeof value === 'string' && value.trim()) {
      return { name: value.trim(), nameTag: key };
    }
  }
  return { name: null, nameTag: null };
}

const NOUN = {
  building: 'Building',
  tank: 'Storage tank',
  road: 'Road',
  paving: 'Paving',
  structure: 'Structure',
};

function generatedLabel(cls, kind, id) {
  const noun = NOUN[cls] ?? 'Asset';
  const detail = cls === 'road' && kind ? `${kind} ` : '';
  return `${noun} ${detail}${id}`.replace(/\s+/g, ' ').trim();
}

/* ---------------- geometry helpers ---------------- */

function boundsOfPts(pts, pad = 0) {
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of pts) {
    if (x < minX) minX = x;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (z > maxZ) maxZ = z;
  }
  return {
    minX: r1(minX - pad), minZ: r1(minZ - pad),
    maxX: r1(maxX + pad), maxZ: r1(maxZ + pad),
  };
}

/** Point half-way along a polyline by arc length (roads). */
function polylineMidpoint(pts) {
  if (!pts.length) return [0, 0];
  if (pts.length === 1) return pts[0];
  let total = 0;
  const segs = [];
  for (let i = 1; i < pts.length; i++) {
    const len = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    segs.push(len);
    total += len;
  }
  if (!(total > 0)) return pts[0];
  let target = total / 2;
  for (let i = 0; i < segs.length; i++) {
    if (target <= segs[i]) {
      const t = segs[i] === 0 ? 0 : target / segs[i];
      return [
        pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t,
        pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t,
      ];
    }
    target -= segs[i];
  }
  return pts[pts.length - 1];
}

const boxOf = (x, z, w, d) => ({
  minX: r1(x - w / 2), minZ: r1(z - d / 2),
  maxX: r1(x + w / 2), maxZ: r1(z + d / 2),
});
const around = (x, z, r) => boxOf(x, z, r * 2, r * 2);

/* ---------------- OSM records ---------------- */

const duplicatedIds = [];
const keyCounts = new Map();
const records = [];

function uniqueKey(cls, osmId) {
  const base = `osm:${cls}:${osmId}`;
  const seen = (keyCounts.get(base) ?? 0) + 1;
  keyCounts.set(base, seen);
  return seen === 1 ? base : `${base}#${seen}`;
}

function osmRecord({ cls, kind, id, x, z, bounds, h, w, d, r, tier }) {
  const tags = tagsOf(id);
  const named = osmName(tags);
  const name = named.name ?? generatedLabel(cls, kind, id);
  const geo = worldToGeo(x, z);
  const key = uniqueKey(cls, id);
  const record = {
    key,
    id,
    cls,
    kind,
    name,
    nameSource: named.name ? 'osm' : 'catalog',
    tier,
    source: 'osm',
    osmId: id,
    x: r1(x),
    z: r1(z),
    lat: Number(geo.lat.toFixed(7)),
    lon: Number(geo.lon.toFixed(7)),
  };
  if (h != null) record.h = h;
  if (w != null) record.w = r1(w);
  if (d != null) record.d = r1(d);
  if (r != null) record.r = r1(r);
  record.bounds = bounds;
  return record;
}

for (const b of massing.buildings ?? []) {
  const pts = (b.pts ?? []).filter((p) => Array.isArray(p) && p.length === 2);
  if (pts.length < 3) continue;
  const [cx, cz] = polygonCentroid(pts);
  const bounds = boundsOfPts(pts);
  records.push(osmRecord({
    cls: 'building', kind: b.kind ?? 'other', id: b.id,
    x: cx, z: cz, bounds,
    h: b.h, w: bounds.maxX - bounds.minX, d: bounds.maxZ - bounds.minZ,
    tier: b.tier,
  }));
}

for (const t of massing.tanks ?? []) {
  records.push(osmRecord({
    cls: 'tank', kind: 'storage_tank', id: t.id,
    x: t.x, z: t.z, bounds: around(t.x, t.z, t.r),
    h: t.h, r: t.r, tier: t.tier,
  }));
}

for (const rd of massing.roads ?? []) {
  const pts = (rd.pts ?? []).filter((p) => Array.isArray(p) && p.length === 2);
  if (!pts.length) continue;
  const [cx, cz] = polylineMidpoint(pts);
  const bounds = boundsOfPts(pts, (rd.w ?? 0) / 2);
  records.push(osmRecord({
    cls: 'road', kind: rd.cls ?? 'unclassified', id: rd.id,
    x: cx, z: cz, bounds, w: rd.w, tier: rd.tier,
  }));
}

for (const pv of massing.paving ?? []) {
  const pts = (pv.pts ?? []).filter((p) => Array.isArray(p) && p.length === 2);
  if (pts.length < 3) continue;
  const [cx, cz] = polygonCentroid(pts);
  const bounds = boundsOfPts(pts);
  records.push(osmRecord({
    cls: 'paving', kind: pv.kind ?? 'industrial', id: pv.id,
    x: cx, z: cz, bounds,
    w: bounds.maxX - bounds.minX, d: bounds.maxZ - bounds.minZ,
    tier: pv.tier,
  }));
}

/* Track duplicate-ring ids for provenance (after all keys are assigned). */
for (const [base, count] of keyCounts) {
  if (count > 1) {
    const [, cls, id] = base.split(':');
    duplicatedIds.push({ cls, id: Number(id), rings: count });
  }
}

/* ---------------- catalog structures (dims.js) ---------------- */

const catalog = [];

function catalogRecord({
  slug, name, kind, x, z, bounds, h, w, d, r, rotY, tier, source = 'board',
}) {
  const geo = worldToGeo(x, z);
  const record = {
    key: `t0:${slug}`,
    id: slug,
    cls: 'structure',
    kind,
    name,
    nameSource: 'catalog',
    tier,
    source,
    x: r1(x),
    z: r1(z),
    lat: Number(geo.lat.toFixed(7)),
    lon: Number(geo.lon.toFixed(7)),
  };
  if (h != null) record.h = h;
  if (w != null) record.w = r1(w);
  if (d != null) record.d = r1(d);
  if (r != null) record.r = r1(r);
  if (rotY != null) record.rotY = Number(rotY.toFixed(6));
  record.bounds = bounds;
  catalog.push(record);
  return record;
}

/* 3 crude tanks — F1 seed positions, DERIVED shell. */
CRUDE_TANK.seeds.forEach((seed, i) => {
  const { x, z } = geoToWorld(seed.lat, seed.lon);
  const r = CRUDE_TANK.dia / 2;
  catalogRecord({
    slug: `crude-tank-${i + 1}`,
    name: `Crude tank ${i + 1}`,
    kind: 'crude_tank',
    x, z, bounds: around(x, z, r),
    h: CRUDE_TANK.shellH, r,
    tier: CRUDE_TANK.tier,
  });
});

/* 4 EOP tanks — reconstructed shell, approximated placement. */
for (let i = 0; i < EOP_TANK.count; i++) {
  const x = EOP_TANK.anchor.x + i * EOP_TANK.rowSpacing;
  const z = EOP_TANK.anchor.z;
  const r = EOP_TANK.dia / 2;
  catalogRecord({
    slug: `eop-tank-${i + 1}`,
    name: `EOP tank ${i + 1}`,
    kind: 'eop_tank',
    x, z, bounds: around(x, z, r),
    h: EOP_TANK.shellH, r,
    tier: EOP_TANK.tier,
  });
}

/* Condensate + off-spec (SD block). */
{
  const { x, z } = CONDENSATE_TANK.anchor;
  const r = CONDENSATE_TANK.dia / 2;
  catalogRecord({
    slug: 'condensate-tank', name: 'Condensate tank', kind: 'condensate_tank',
    x, z, bounds: around(x, z, r), h: CONDENSATE_TANK.shellH, r,
    tier: CONDENSATE_TANK.tier,
  });
}
{
  const { x, z } = OFFSPEC_TANK.anchor;
  const r = OFFSPEC_TANK.dia / 2;
  catalogRecord({
    slug: 'offspec-tank', name: 'Off-spec tank', kind: 'offspec_tank',
    x, z, bounds: around(x, z, r), h: OFFSPEC_TANK.shellH, r,
    tier: OFFSPEC_TANK.tier,
  });
}

/* 5 gas spheres — F1-measured row. */
GAS_SPHERES.items.forEach((item, i) => {
  const { x, z } = geoToWorld(item.lat, item.lon);
  const r = item.dia / 2;
  catalogRecord({
    slug: `gas-sphere-${i + 1}`,
    name: `Gas sphere ${i + 1}`,
    kind: 'gas_sphere',
    x, z, bounds: around(x, z, r),
    h: item.dia, r,
    tier: GAS_SPHERES.tier,
  });
});

/* 6 oil trains + 2 gas trains — parallel module rows along +x. */
function trainRecords(spec, kind, prefix, label) {
  const w = spec.vesselLen + spec.columnDia * 2;
  const d = spec.vesselDia + spec.skidD + 2;
  for (let i = 0; i < spec.count; i++) {
    const x = spec.anchor.x + i * spec.rowSpacing;
    const z = spec.anchor.z;
    catalogRecord({
      slug: `${prefix}-${i + 1}`,
      name: `${label} ${i + 1}`,
      kind,
      x, z, bounds: boxOf(x, z, w, d),
      h: spec.columnH, w, d,
      tier: spec.tier,
    });
  }
}
trainRecords(OIL_TRAIN, 'oil_train', 'oil-train', 'Oil train');
trainRecords(GAS_TRAIN, 'gas_train', 'gas-train', 'Gas train');

/* 3 rack mains — corridors DERIVED from F1 pipeline bundles. */
RACK.mains.forEach((main, i) => {
  const dx = main.to.x - main.from.x;
  const dz = main.to.z - main.from.z;
  const len = Math.hypot(dx, dz);
  const x = (main.from.x + main.to.x) / 2;
  const z = (main.from.z + main.to.z) / 2;
  const bounds = {
    minX: r1(Math.min(main.from.x, main.to.x) - RACK.beamW / 2),
    minZ: r1(Math.min(main.from.z, main.to.z) - RACK.beamW / 2),
    maxX: r1(Math.max(main.from.x, main.to.x) + RACK.beamW / 2),
    maxZ: r1(Math.max(main.from.z, main.to.z) + RACK.beamW / 2),
  };
  catalogRecord({
    slug: `rack-main-${i + 1}`,
    name: `Pipe rack main ${i + 1}`,
    kind: 'rack_main',
    x, z, bounds,
    h: RACK.beamH, w: len, d: RACK.beamW,
    rotY: -Math.atan2(dz, dx),
    tier: main.tier ?? RACK.tier,
  });
});

/* 5 halls — footprints DERIVED, functions approximated (tier = footprint). */
const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
HALLS.items.forEach((hall) => {
  const { x, z } = geoToWorld(hall.lat, hall.lon);
  catalogRecord({
    slug: `hall-${slugify(hall.name)}`,
    name: hall.name,
    kind: 'hall',
    x, z, bounds: boxOf(x, z, hall.w, hall.d),
    h: HALLS.wallH, w: hall.w, d: hall.d,
    tier: HALLS.tierFootprint,
  });
});

/* Flare stack — 107 m height DERIVED. */
{
  const { x, z } = FLARE.anchor;
  const r = FLARE.baseDia / 2;
  catalogRecord({
    slug: 'flare-stack', name: 'Flare stack', kind: 'flare',
    x, z, bounds: around(x, z, r), h: FLARE.stackH, r,
    tier: FLARE.tierHeight,
  });
}

/* Admin block + 10 camp units — indicative. */
{
  const { x, z } = ADMIN_BLOCK.anchor;
  catalogRecord({
    slug: 'admin-block', name: 'Admin block', kind: 'admin_block',
    x, z, bounds: boxOf(x, z, ADMIN_BLOCK.w, ADMIN_BLOCK.d),
    h: ADMIN_BLOCK.h, w: ADMIN_BLOCK.w, d: ADMIN_BLOCK.d,
    tier: ADMIN_BLOCK.tier,
  });
}
let campUnit = 0;
for (let row = 0; row < CAMP.rows; row++) {
  for (let i = 0; i < CAMP.perRow; i++) {
    campUnit += 1;
    const x = CAMP.anchor.x + i * CAMP.spacingX;
    const z = CAMP.anchor.z + row * (CAMP.unitD + CAMP.spacingZ);
    catalogRecord({
      slug: `camp-unit-${campUnit}`,
      name: `Camp unit ${campUnit}`,
      kind: 'camp_unit',
      x, z, bounds: boxOf(x, z, CAMP.unitW, CAMP.unitD),
      h: CAMP.unitH, w: CAMP.unitW, d: CAMP.unitD,
      tier: CAMP.tier,
    });
  }
}

/* ---------------- stats + output ---------------- */

records.push(...catalog);

const tally = (field) => {
  const out = {};
  for (const record of records) out[record[field]] = (out[record[field]] ?? 0) + 1;
  return out;
};

const byClass = tally('cls');
const byTier = tally('tier');
const byNameSource = tally('nameSource');
const bySource = tally('source');
const byKind = {};
for (const record of records) byKind[record.kind] = (byKind[record.kind] ?? 0) + 1;

const osmCount = records.filter((r) => r.source === 'osm').length;
const catalogCount = records.filter((r) => r.source === 'board').length;

const payload = {
  meta: {
    crs: 'EPSG:4326',
    units: 'metres (world: +x east, +z south of site pin)',
    site: { lat: SANGACHAL.lat, lon: SANGACHAL.lon },
    generated: new Date().toISOString(),
    source: {
      massing: 'public/data/sangachal-massing.json',
      rawOsm: 'public/data/osm-sangachal.json',
      catalog: 'src/ring2/facilities/dims.js',
    },
    osm_base_timestamp: massing.meta?.osm_base_timestamp ?? null,
    license: LICENSE,
    attribution: ATTRIBUTION,
    naming: {
      precedence: 'name:en > name > ref > generated label',
      nameSource: "tag-derived names are 'osm'; generated labels and dims catalog names are 'catalog' — a generated label never claims a survey",
    },
    keys: {
      osm: 'osm:<cls>:<osmId>',
      catalog: 't0:<slug>',
      duplicate_rings: 'a way with several distinct footprint rings keeps the base key on its first ring; later rings get #2/#3',
    },
    counts: {
      total: records.length,
      osm: osmCount,
      catalog: catalogCount,
      sidecar_features: 2266,
      byClass,
      byTier,
      byNameSource,
      bySource,
      named: records.filter((r) => r.nameSource === 'osm').length,
      generated: records.filter((r) => r.nameSource === 'catalog').length,
    },
    duplicate_ring_ids: duplicatedIds,
    geometry: 'centroid + bounds + h/w/d/r only; full polygons stay in sangachal-massing.json',
    extra_fields: ['rotY (rack corridors only)'],
  },
  records,
};

mkdirSync(join(ROOT, 'public', 'data'), { recursive: true });
writeFileSync(OUT_PATH, JSON.stringify(payload));

const named = records.filter((r) => r.nameSource === 'osm').length;
console.log(`sangachal-assets.json: ${records.length} records (${osmCount} OSM + ${catalogCount} catalog; ${named} surveyed names, ${records.length - named} catalog labels)`);
