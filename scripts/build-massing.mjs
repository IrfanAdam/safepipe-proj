// scripts/build-massing.mjs — OSM -> solid plant massing sidecar.
//
// Reads the read-only raw Overpass snapshot public/data/osm-sangachal.json
// (tags + lon/lat geometry) and the compact boot asset
// public/data/sangachal-vectors.json (already AOI/disc-clipped world pts),
// and emits public/data/sangachal-massing.json:
//
//   buildings — one entry per compact building footprint (world m), height
//               from building:levels or approximated by area/type, kind,
//               tier; excludes the 5 halls + admin/camp footprints already
//               built by facilities/dims.js and the storage-tank footprints
//               (rendered as cylinders, not prisms).
//   tanks     — raw man_made=storage_tank ways projected to world, radius
//               from polygon area, height from levels/radius table, deduped
//               within TANK_DEDUPE_M of the 14 accurate dims.js tank/sphere
//               anchors.
//   roads     — compact roads + streets joined to the raw highway class;
//               ribbon width by class.
//   paving    — compact landuse + terminal polygons whose raw landuse is a
//               hardstanding class; exact-duplicate rings emitted once.
//
// The boot vector asset is left BYTE-IDENTICAL (its pinned tests must not
// move). Every approximated number carries tier 'approximated'; the raw
// snapshot and this sidecar are ODbL, derived from the same OSM base.
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-01]

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { geoToWorld, RING_RADIUS_M } from '../src/ring2/site.js';
import {
  HALLS, ADMIN_BLOCK, CAMP, CRUDE_TANK, EOP_TANK, CONDENSATE_TANK,
  OFFSPEC_TANK, GAS_SPHERES,
} from '../src/ring2/facilities/dims.js';
import {
  footprintArea, polygonCentroid, tankRadiusM, kindOf, heightFor,
  tankHeightFor, roadWidthM, isPavingLanduse, nearAny, contextKind, ringSignature,
  TERMINAL_CONTEXT_M, TIER_DERIVED, TIER_APPROXIMATED,
} from '../src/ring2/facilities/massing-rules.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const RAW_PATH = join(ROOT, 'public', 'data', 'osm-sangachal.json');
const COMPACT_PATH = join(ROOT, 'public', 'data', 'sangachal-vectors.json');
const OUT_PATH = join(ROOT, 'public', 'data', 'sangachal-massing.json');
const MANIFEST_PATH = join(ROOT, 'docs', 'source-manifest.json');

/** Same disc inset as scripts/process-osm.mjs — never a copied literal. */
export const DISC_R = RING_RADIUS_M - 150;
/** Dedupe radius around the 14 accurate tank/sphere anchors (m). */
export const TANK_DEDUPE_M = 25;
/** Exclusion margin around already-built hall/admin/camp footprints (m). */
export const BUILT_MARGIN_M = 8;

const r1 = (n) => Math.round(n * 10) / 10;
const closePt = (p, q) => Math.abs(p[0] - q[0]) < 1e-6 && Math.abs(p[1] - q[1]) < 1e-6;

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function stripClosing(pts) {
  const out = pts.map((p) => [p[0], p[1]]);
  while (out.length > 3 && closePt(out[0], out[out.length - 1])) out.pop();
  return out;
}

/** World anchors of every tank/sphere already built accurately by dims.js. */
export function builtTankAnchors() {
  const anchors = [];
  for (const s of CRUDE_TANK.seeds) {
    const w = geoToWorld(s.lat, s.lon);
    anchors.push({ x: w.x, z: w.z });
  }
  for (let i = 0; i < EOP_TANK.count; i++) {
    anchors.push({ x: EOP_TANK.anchor.x + i * EOP_TANK.rowSpacing, z: EOP_TANK.anchor.z });
  }
  anchors.push({ x: CONDENSATE_TANK.anchor.x, z: CONDENSATE_TANK.anchor.z });
  anchors.push({ x: OFFSPEC_TANK.anchor.x, z: OFFSPEC_TANK.anchor.z });
  for (const s of GAS_SPHERES.items) {
    const w = geoToWorld(s.lat, s.lon);
    anchors.push({ x: w.x, z: w.z });
  }
  return anchors;
}

/** True when a centroid falls inside a hall/admin/camp footprint we already build. */
export function insideBuiltFootprint(cx, cz, margin = BUILT_MARGIN_M) {
  for (const h of HALLS.items) {
    const w = geoToWorld(h.lat, h.lon);
    if (Math.abs(cx - w.x) <= h.w / 2 + margin && Math.abs(cz - w.z) <= h.d / 2 + margin) return true;
  }
  if (
    Math.abs(cx - ADMIN_BLOCK.anchor.x) <= ADMIN_BLOCK.w / 2 + margin &&
    Math.abs(cz - ADMIN_BLOCK.anchor.z) <= ADMIN_BLOCK.d / 2 + margin
  ) return true;
  for (let row = 0; row < CAMP.rows; row++) {
    for (let i = 0; i < CAMP.perRow; i++) {
      const ux = CAMP.anchor.x + i * CAMP.spacingX;
      const uz = CAMP.anchor.z + row * (CAMP.unitD + CAMP.spacingZ);
      if (
        Math.abs(cx - ux) <= CAMP.unitW / 2 + margin &&
        Math.abs(cz - uz) <= CAMP.unitD / 2 + margin
      ) return true;
    }
  }
  return false;
}

const raw = readJson(RAW_PATH);
const compact = readJson(COMPACT_PATH);
const rawWays = new Map();
for (const el of raw.elements ?? []) {
  if (el.type === 'way') rawWays.set(el.id, el);
}
const tagsOf = (id) => rawWays.get(id)?.tags ?? {};

/* ---------------- buildings ---------------- */
const buildings = [];
const buildingTiers = { derived: 0, approximated: 0 };
const buildingSources = { levels: 0, area: 0, type: 0 };
const buildingKinds = {};
let excludedBuilt = 0;
let excludedTanks = 0;
let buildingDeduped = 0;
let terminalContextReclassified = 0;
const seenBuildingRings = new Set();
for (const f of compact.layers?.buildings ?? []) {
  const tags = tagsOf(f.id);
  if (tags.man_made === 'storage_tank') { excludedTanks += 1; continue; }
  const pts = stripClosing(f.pts ?? []);
  if (pts.length < 3) continue;
  const [cx, cz] = polygonCentroid(pts);
  if (insideBuiltFootprint(cx, cz)) { excludedBuilt += 1; continue; }
  const world = pts.map(([x, z]) => [r1(x), r1(z)]);
  // Exact-duplicate rings only (same way copied into two compact layers).
  // Distinct rings that happen to share an id are real and stay.
  const sig = ringSignature(world);
  if (!sig) continue;
  if (seenBuildingRings.has(sig)) { buildingDeduped += 1; continue; }
  seenBuildingRings.add(sig);
  const area = footprintArea(pts);
  const rawKind = kindOf(tags);
  // Terminal context: untagged 'other' sheds inside the fence use the
  // industrial floor table. Kind only — the tier below still says approximated.
  const kind = contextKind(rawKind, cx, cz);
  if (kind !== rawKind) terminalContextReclassified += 1;
  const { h, source, tier } = heightFor({
    levels: tags['building:levels'], height: tags.height, area, kind,
  });
  buildings.push({
    id: f.id,
    pts: world,
    h, hs: source, tier, kind,
  });
  buildingTiers[tier] += 1;
  buildingSources[source] += 1;
  buildingKinds[kind] = (buildingKinds[kind] ?? 0) + 1;
}

/* ---------------- tanks ---------------- */
const anchors = builtTankAnchors();
const tanks = [];
const tankTiers = { derived: 0, approximated: 0 };
let tanksOutsideDisc = 0;
let tanksDeduped = 0;
for (const el of raw.elements ?? []) {
  if (el.type !== 'way' || el.tags?.man_made !== 'storage_tank') continue;
  if (!Array.isArray(el.geometry) || el.geometry.length < 3) continue;
  const pts = el.geometry.map((p) => {
    const w = geoToWorld(p.lat, p.lon);
    return [w.x, w.z];
  });
  const ring = stripClosing(pts);
  const [cx, cz] = polygonCentroid(ring);
  if (Math.hypot(cx, cz) > DISC_R) { tanksOutsideDisc += 1; continue; }
  if (nearAny([cx, cz], anchors, TANK_DEDUPE_M)) { tanksDeduped += 1; continue; }
  const radiusM = tankRadiusM(ring);
  if (!(radiusM >= 0.5)) continue;
  const { h, source, tier } = tankHeightFor({ radiusM, levels: el.tags['building:levels'] });
  tanks.push({
    id: el.id, x: r1(cx), z: r1(cz), r: r1(radiusM), h, hs: source, tier,
  });
  tankTiers[tier] += 1;
}

/* ---------------- roads ---------------- */
const ROAD_LAYERS = ['roads', 'streets'];
const roads = [];
const roadClasses = {};
const roadCounts = { roads: 0, streets: 0 };
let roadsUnjoined = 0;
const seenRoadIds = new Set();
for (const layer of ROAD_LAYERS) {
  for (const f of compact.layers?.[layer] ?? []) {
    if (seenRoadIds.has(f.id)) continue;
    seenRoadIds.add(f.id);
    const cls = tagsOf(f.id).highway;
    if (!cls) { roadsUnjoined += 1; continue; }
    const w = roadWidthM(cls);
    roads.push({
      id: f.id,
      cls,
      w,
      pts: (f.pts ?? []).map(([x, z]) => [r1(x), r1(z)]),
      tier: TIER_APPROXIMATED,
    });
    roadClasses[cls] = (roadClasses[cls] ?? 0) + 1;
    roadCounts[layer] += 1;
  }
}

/* ---------------- paving ---------------- */
const paving = [];
const pavingKinds = {};
let pavingSkipped = 0;
let pavingDeduped = 0;
const seenPavingRings = new Set();
for (const layer of ['landuse', 'terminal']) {
  for (const f of compact.layers?.[layer] ?? []) {
    const landuse = tagsOf(f.id).landuse;
    if (!isPavingLanduse(landuse)) { pavingSkipped += 1; continue; }
    const pts = stripClosing(f.pts ?? []);
    if (pts.length < 3) continue;
    const world = pts.map(([x, z]) => [r1(x), r1(z)]);
    // The compact landuse and terminal layers both carry the same industrial
    // polygons: drop only byte-identical rings. A way split into several runs
    // gives several DISTINCT rings under one id — those all stay.
    const sig = ringSignature(world);
    if (!sig) continue;
    if (seenPavingRings.has(sig)) { pavingDeduped += 1; continue; }
    seenPavingRings.add(sig);
    paving.push({
      id: f.id,
      kind: landuse,
      pts: world,
      tier: TIER_DERIVED,
    });
    pavingKinds[landuse] = (pavingKinds[landuse] ?? 0) + 1;
  }
}

const counts = {
  buildings: buildings.length,
  tanks: tanks.length,
  roads: roads.length,
  paving: paving.length,
  total: buildings.length + tanks.length + roads.length + paving.length,
  paving_deduped: pavingDeduped,
  building_deduped: buildingDeduped,
  terminal_context_reclassified: terminalContextReclassified,
};

const sidecar = {
  meta: {
    site: compact.meta?.site ?? { lat: 40.201262, lon: 49.48127 },
    disc_r_m: DISC_R,
    ring_r_m: RING_RADIUS_M,
    crs: 'EPSG:4326',
    units: 'metres (world: +x east, +z south of site pin)',
    precision_m: 0.1,
    license: 'ODbL-1.0',
    attribution: '© OpenStreetMap contributors',
    osm_base_timestamp: compact.meta?.osm_base_timestamp ?? null,
    source: {
      raw: 'public/data/osm-sangachal.json',
      compact: 'public/data/sangachal-vectors.json',
    },
    counts,
    tiers: {
      buildings: buildingTiers,
      tanks: tankTiers,
      roads: { approximated: roads.length },
      paving: { derived: paving.length },
    },
    sources: {
      buildings: buildingSources,
      tanks: { levels: tanks.filter((t) => t.hs === 'levels').length, radius: tanks.filter((t) => t.hs === 'radius').length },
    },
    kinds: { buildings: buildingKinds, paving: pavingKinds, roads: roadClasses },
   /* Exclusions are evidence, not guesses: every dropped footprint is one the
     * twin already builds solid (halls/admin/camp) or renders as a tank. */
    excluded: {
      storage_tank_footprints: excludedTanks,
      already_built_footprints: excludedBuilt,
      tanks_outside_disc: tanksOutsideDisc,
      tanks_deduped_near_dims_anchors: tanksDeduped,
      roads_without_raw_class: roadsUnjoined,
      paving_polygons_skipped: pavingSkipped,
      paving_deduped: pavingDeduped,
      building_deduped: buildingDeduped,
      terminal_context_reclassified: terminalContextReclassified,
    },
    rules: {
      building_height: 'building:levels × floor (industrial/manufacture/hangar 4.5 m, else 3.2 m); raw height honoured when present; else area/type approximation (small <300 m² -> 4 m, industrial 6/9/12 m by area, other 6/9 m, cap 14 m)',
      terminal_context: `kind 'other' with a centroid within ${TERMINAL_CONTEXT_M.toLocaleString('en-US')} m of the site pin is read as industrial (6/9/12 m height table, 4.5 m floor); approximation only, tier stays approximated`,
      ring_dedupe: 'paving + building rings deduped on an exact rounded 0.1 m ring signature (first kept); distinct rings sharing a way id are kept — a way can carry several runs',
      tank_radius: 'sqrt(footprint area / pi)',
      tank_height: 'building:levels × 4.5 m when tagged; else r<15 -> 8 m, r<30 -> 12 m, r<60 -> 20 m, else 24 m',
      tank_dedupe: `centroid within ${TANK_DEDUPE_M} m of a dims.js tank/sphere anchor is dropped`,
      road_width: 'motorway/trunk/primary(+links) 12 m, secondary 9 m, tertiary 7.5 m, unclassified/residential 6 m, living_street 5 m, service 4.5 m, track 3.5 m, footway/path 2 m, steps 1.5 m',
      paving: 'raw landuse in industrial/commercial/garages/farmyard/construction/greenfield/quarry',
      built_footprint_exclusion: `${HALLS.items.length} halls + admin + ${CAMP.rows * CAMP.perRow} camp units, ${BUILT_MARGIN_M} m margin`,
    },
    generated: new Date().toISOString(),
  },
  buildings,
  tanks,
  roads,
  paving,
};

mkdirSync(join(ROOT, 'public', 'data'), { recursive: true });
writeFileSync(OUT_PATH, JSON.stringify(sidecar));

/* ---------------- source manifest ---------------- */
try {
  const manifest = readJson(MANIFEST_PATH);
  const name = 'OSM plant massing 2026-12-06 (building prisms, storage tanks, road ribbons, industrial paving)';
  const entry = {
    name,
    source: 'Derived from the same cached Overpass snapshot as public/data/sangachal-vectors.json (public/data/osm-sangachal.json, way ids joined to the compact clipped world pts)',
    raw_inputs: ['public/data/osm-sangachal.json', 'public/data/sangachal-vectors.json'],
    output: 'public/data/sangachal-massing.json',
    osm_base_timestamp: sidecar.meta.osm_base_timestamp,
    processed: new Date().toISOString().slice(0, 10),
    license: 'Open Database License (ODbL) 1.0 — https://opendatacommons.org/licenses/odbl/',
    attribution: '© OpenStreetMap contributors',
    counts,
    tiers: sidecar.meta.tiers,
    rules: sidecar.meta.rules,
    steps: [
      'join compact building/road/landuse features to raw OSM way tags by id',
      'project raw tank geometry lon/lat -> world metres via src/ring2/site.js geoToWorld; keep centroids inside DISC_R',
      'dedupe paving/building rings on an exact 0.1 m ring signature (compact landuse + terminal carry the same industrial polygons); distinct rings sharing a way id are kept',
      'apply terminal context: untagged (kind other) centroids within 2,200 m of the site pin read as industrial — approximation only, tier unchanged',
      'derive heights (building:levels or area/type approximation) and widths (highway class) — every approximated number stamped approximated',
      'exclude the 5 halls + admin + 10 camp footprints already built by facilities/dims.js and tanks within 25 m of the 14 accurate dims.js anchors',
      'emit public/data/sangachal-massing.json (boot vector asset left byte-identical)',
    ],
    limitations: [
      'no surveyed heights: only the raw building:levels tag is measured; all other heights are area/type approximations capped at 14 m',
      'tank radii are equal-area discs from footprint area; tank heights are a radius table, not measured',
      'road widths are class defaults (source has 46 lane tags, 0 width tags); no lane-level geometry',
      'paving is landuse polygons only — no verified surface material',
      'exact-duplicate rings dropped; where a way splits into several runs the distinct rings are all kept, so paving ids still repeat',
      'terminal context is a 2,200 m kind rule around the site pin, not a surveyed fence line',
    ],
  };
  const datasets = Array.isArray(manifest.datasets) ? manifest.datasets : [];
  const idx = datasets.findIndex((d) => String(d?.name ?? '').startsWith('OSM plant massing 2026-12-06'));
  if (idx >= 0) datasets[idx] = entry;
  else datasets.push(entry);
  writeFileSync(MANIFEST_PATH, `${JSON.stringify({ ...manifest, datasets }, null, 2)}\n`);
} catch (err) {
  console.warn(`source-manifest update skipped: ${err?.message ?? err}`);
}

console.log(
  `massing: buildings=${counts.buildings} tanks=${counts.tanks} roads=${counts.roads} paving=${counts.paving}` +
  ` (excluded built=${excludedBuilt} tank-footprints=${excludedTanks} deduped=${tanksDeduped}` +
  ` paving-deduped=${pavingDeduped} building-deduped=${buildingDeduped}` +
  ` terminal-context=${terminalContextReclassified})`,
);
