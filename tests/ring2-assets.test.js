// tests/ring2-assets.test.js — Phase 02 Task 2 named asset registry + picker.
//
// Pins the asset contract: 2,266 OSM massing features + 42 dims.js catalog
// structures + 9 dims-derived zones resolve to unique named records; registry
// validation rejects duplicate keys, line assets without polylines, zones
// without provenance and generated names that impersonate a survey. The
// picker hits a known tank/building through invisible InstancedMesh proxies,
// resolves a mid-road point by line segment (not the stored centroid), and
// honours the 16 px line tolerance.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-02]

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import {
  buildRegistry, loadRegistry, assetKeyFor, ASSET_KEYS_URL,
} from '../src/ring2/assets/registry.js';
import { createAssetPicker } from '../src/ring2/assets/pick.js';
import {
  ASSET_CONTRACT_VERSION, resolveAsset, resolveAssets, requireAsset,
  anchorOf, geometryOf, labelOf, isUnnamed, provenanceOf, describeAsset,
  listByClass, countsByClass,
} from '../src/ring2/assets/contract.js';

const readJson = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const payload = readJson('../public/data/sangachal-assets.json');
const massing = readJson('../public/data/sangachal-massing.json');
const raw = readJson('../public/data/osm-sangachal.json');
const rawTags = new Map(
  (raw.elements ?? [])
    .filter((el) => el.type === 'way')
    .map((el) => [el.id, el.tags ?? {}]),
);
const records = payload.records;

const CATALOG_KINDS = {
  crude_tank: 3,
  eop_tank: 4,
  condensate_tank: 1,
  offspec_tank: 1,
  gas_sphere: 5,
  oil_train: 6,
  gas_train: 2,
  rack_main: 3,
  hall: 5,
  flare: 1,
  admin_block: 1,
  camp_unit: 10,
};

const ZONE_KEYS = [
  'zone:containment-dyke',
  'zone:flare-clearance',
  'zone:tank-bund-crude-1',
  'zone:tank-bund-crude-2',
  'zone:tank-bund-crude-3',
  'zone:tank-bund-eop-1',
  'zone:tank-bund-eop-2',
  'zone:tank-bund-eop-3',
  'zone:tank-bund-eop-4',
];

const registry = buildRegistry(records);

test('massing sidecar still carries 2,266 features', () => {
  assert.equal(massing.meta.counts.total, 2266);
  const total = ['buildings', 'tanks', 'roads', 'paving']
    .reduce((sum, key) => sum + massing[key].length, 0);
  assert.equal(total, 2266);
});

test('registry = 2,266 OSM features + 42 catalog structures + 9 zones', () => {
  assert.equal(registry.list.length, 2266 + 42 + 9);
  assert.equal(registry.stats.total, 2317);
  assert.equal(registry.stats.osm, 2266);
  assert.equal(registry.stats.catalog, 42);
  assert.equal(registry.stats.zones, 9);
  assert.deepEqual(registry.stats.byClass, {
    building: 968, tank: 108, road: 1097, paving: 93, structure: 42, zone: 9,
  });
  assert.equal(registry.stats.byTier.reconstructed, 10); // 4 EOP + condensate + offspec + 4 EOP bunds
  assert.equal(registry.stats.named, 98);
  assert.equal(registry.stats.generated, 2168);
  assert.equal(registry.stats.catalogLabels, 51); // 42 structures + 9 zones
  assert.equal(registry.stats.named + registry.stats.generated + registry.stats.catalogLabels, 2317);
  assert.equal(payload.meta.counts.total, 2317);
  assert.equal(payload.meta.counts.zones, 9);
});

test('every key is unique and every record carries the contract fields', () => {
  assert.equal(new Set(records.map((r) => r.key)).size, records.length);
  assert.equal(registry.byKey.size, records.length);
  for (const record of records) {
    for (const field of ['key', 'id', 'cls', 'kind', 'name', 'nameSource', 'tier', 'source']) {
      assert.ok(record[field] !== undefined && record[field] !== '', `${record.key}: ${field}`);
    }
    assert.ok(['osm', 'catalog', 'generated'].includes(record.nameSource), `${record.key}: nameSource`);
    assert.ok(['derived', 'reconstructed', 'approximated'].includes(record.tier), `${record.key}: tier`);
    assert.ok(['osm', 'board'].includes(record.source), `${record.key}: source`);
    assert.ok(record.name.trim().length > 0, `${record.key}: name`);
    for (const field of ['minX', 'minZ', 'maxX', 'maxZ']) {
      assert.ok(Number.isFinite(record.bounds[field]), `${record.key}: bounds.${field}`);
    }
    assert.ok(record.bounds.minX <= record.bounds.maxX, `${record.key}: x bounds`);
    assert.ok(record.bounds.minZ <= record.bounds.maxZ, `${record.key}: z bounds`);
    assert.ok(Number.isFinite(record.lat) && Number.isFinite(record.lon), `${record.key}: geo`);
  }
});

test('generated labels never masquerade as surveyed names', () => {
  // Catalog structures are labels by definition.
  for (const record of records.filter((r) => r.cls === 'structure')) {
    assert.equal(record.nameSource, 'catalog', record.key);
    assert.equal(record.source, 'board', record.key);
  }
  // Generated OSM labels say Unnamed + class + OSM id — nothing human-sounding.
  const generatedOsm = records.filter((r) => r.source === 'osm' && r.nameSource === 'generated');
  assert.equal(generatedOsm.length, 2168);
  for (const record of generatedOsm) {
    assert.equal(record.name, `Unnamed ${record.cls} · OSM ${record.osmId}`, record.key);
    assert.match(record.name, /^Unnamed (building|tank|road|paving) · OSM \d+$/, record.key);
    assert.doesNotMatch(record.name, /^(Building|Storage tank|Road|Paving)\b/, record.key);
  }
  // Named OSM records keep the surveyed string and say so; generated ones
  // only exist where the raw way has no name/name:en/ref tag.
  const namedOsm = records.filter((r) => r.source === 'osm' && r.nameSource === 'osm');
  assert.equal(namedOsm.length, 98);
  for (const record of namedOsm) {
    const tags = rawTags.get(record.osmId) ?? {};
    const expected = ['name:en', 'name', 'ref']
      .map((key) => tags[key])
      .find((value) => typeof value === 'string' && value.trim());
    assert.equal(record.name, expected?.trim(), record.key);
  }
  for (const record of generatedOsm) {
    const tags = rawTags.get(record.osmId) ?? {};
    assert.ok(!tags['name:en'] && !tags.name && !tags.ref, `${record.key}: had a name tag`);
  }
});

test('every OSM record round-trips its way id', () => {
  const osm = records.filter((r) => r.source === 'osm');
  assert.equal(osm.length, 2266);
  for (const record of osm) {
    assert.equal(record.osmId, record.id);
    assert.ok(
      record.key === assetKeyFor(record.cls, record.osmId) ||
        record.key.startsWith(`${assetKeyFor(record.cls, record.osmId)}#`),
      record.key,
    );
    assert.equal(registry.byOsmId.get(record.osmId)?.osmId, record.osmId);
  }
  assert.equal(registry.byOsmId.size, new Set(osm.map((r) => r.osmId)).size);
  // Two ways carry several rings; the duplicate-ring suffix is the only
  // legal departure from the bare base key.
  const suffixed = osm.filter((r) => r.key.includes('#'));
  assert.equal(suffixed.length, 3); // building #2, paving #2 + #3
});

test('assetKeyFor builds the contract keys and rejects unknown classes', () => {
  assert.equal(assetKeyFor('building', 178256665), 'osm:building:178256665');
  assert.equal(assetKeyFor('tank', 551996655), 'osm:tank:551996655');
  assert.throws(() => assetKeyFor('structure', 1), /unknown OSM class/);
  assert.throws(() => assetKeyFor('road', null), /missing osmId/);
});

test('catalog structures: 42 t0 keys, names, bounds and dims tiers', () => {
  const catalog = records.filter((r) => r.cls === 'structure');
  assert.equal(catalog.length, 42);
  for (const record of catalog) assert.match(record.key, /^t0:[a-z0-9-]+$/);
  for (const [kind, count] of Object.entries(CATALOG_KINDS)) {
    assert.equal(catalog.filter((r) => r.kind === kind).length, count, kind);
  }
  const byKey = new Map(catalog.map((r) => [r.key, r]));
  for (const key of [
    't0:crude-tank-1', 't0:crude-tank-3',
    't0:eop-tank-1', 't0:eop-tank-4',
    't0:condensate-tank', 't0:offspec-tank',
    't0:gas-sphere-1', 't0:gas-sphere-5',
    't0:oil-train-1', 't0:oil-train-6',
    't0:gas-train-1', 't0:gas-train-2',
    't0:rack-main-1', 't0:rack-main-3',
    't0:hall-btc-pump-hall', 't0:hall-scp-compressor',
    't0:flare-stack', 't0:admin-block',
    't0:camp-unit-1', 't0:camp-unit-10',
  ]) {
    assert.ok(byKey.has(key), `missing ${key}`);
  }
  assert.equal(byKey.get('t0:hall-btc-pump-hall').name, 'BTC pump hall');
  assert.equal(byKey.get('t0:hall-btc-pump-hall').tier, 'derived');
  assert.equal(byKey.get('t0:crude-tank-1').r, 48.3);
  assert.equal(byKey.get('t0:crude-tank-1').h, 20);
  assert.equal(byKey.get('t0:flare-stack').h, 107);
  assert.equal(byKey.get('t0:rack-main-1').tier, 'derived');
  assert.ok(Number.isFinite(byKey.get('t0:rack-main-1').rotY));
});

/* ---------------- zones ---------------- */

test('zones exist only where dims.js already draws geometry', () => {
  const zones = records.filter((r) => r.cls === 'zone');
  assert.equal(zones.length, 9);
  assert.deepEqual(zones.map((r) => r.key).sort(), [...ZONE_KEYS].sort());
  assert.ok(zones.every((r) => !/^Unnamed/.test(r.name)), 'zones carry dims labels');

  for (const zone of zones) {
    assert.equal(zone.source, 'board', zone.key);
    assert.equal(zone.nameSource, 'catalog', zone.key);
    assert.equal(zone.osmId, undefined, zone.key);
    assert.ok(Number.isFinite(zone.r) && zone.r > 0, `${zone.key}: r`);
    assert.equal(typeof zone.derivedFrom, 'string', `${zone.key}: derivedFrom`);
    assert.match(zone.derivedFrom, /dims\.js/, `${zone.key}: names its source`);
    assert.match(zone.key, /^zone:[a-z0-9-]+$/, zone.key);
    assert.ok(zone.bounds.minX <= zone.x && zone.x <= zone.bounds.maxX, zone.key);
    assert.ok(zone.bounds.minZ <= zone.z && zone.z <= zone.bounds.maxZ, zone.key);
  }

  const byKey = new Map(zones.map((z) => [z.key, z]));
  const dyke = byKey.get('zone:containment-dyke');
  assert.equal(dyke.r, 1480); // dims.js PERIMETER.dykeR
  assert.equal(dyke.x, 0);
  assert.equal(dyke.z, 0);
  assert.equal(dyke.tier, 'approximated');
  assert.match(dyke.derivedFrom, /PERIMETER\.dykeR/);

  const flare = byKey.get('zone:flare-clearance');
  assert.equal(flare.r, 175); // dims.js FLARE.clearanceR
  assert.equal(flare.x, 860);
  assert.equal(flare.z, 560);
  assert.match(flare.derivedFrom, /FLARE\.clearanceR/);

  for (let i = 1; i <= 3; i++) {
    const bund = byKey.get(`zone:tank-bund-crude-${i}`);
    assert.equal(bund.kind, 'tank_bund');
    assert.equal(bund.r, 60.3); // 96.5/2 + 12
    assert.equal(bund.tier, 'derived');
    assert.match(bund.derivedFrom, /CRUDE_TANK/);
  }
  for (let i = 1; i <= 4; i++) {
    const bund = byKey.get(`zone:tank-bund-eop-${i}`);
    assert.equal(bund.r, 21); // 30/2 + 6
    assert.equal(bund.tier, 'reconstructed');
    assert.match(bund.derivedFrom, /EOP_TANK/);
  }
});

test('buildRegistry rejects zones without provenance and line assets without pts', () => {
  const zone = records.find((r) => r.cls === 'zone');
  assert.throws(
    () => buildRegistry([{ ...zone, derivedFrom: '' }]),
    /zone without derivedFrom/,
  );
  const road = records.find((r) => r.cls === 'road');
  const { pts, ...noPts } = road;
  assert.throws(() => buildRegistry([noPts]), /without polyline pts/);
  const generated = records.find((r) => r.nameSource === 'generated');
  assert.throws(
    () => buildRegistry([{ ...generated, name: 'Building 178256665' }]),
    /generated label must read/,
  );
});

/* ---------------- line geometry ---------------- */

test('roads and paving retain polyline/ring geometry from the massing sidecar', () => {
  const roads = records.filter((r) => r.cls === 'road');
  const paving = records.filter((r) => r.cls === 'paving');
  assert.equal(roads.length, 1097);
  assert.equal(paving.length, 93);
  for (const record of roads) {
    assert.ok(Array.isArray(record.pts), `${record.key}: pts`);
    assert.ok(record.pts.length >= 2, `${record.key}: polyline`);
    for (const [x, z] of record.pts) {
      assert.ok(Number.isFinite(x) && Number.isFinite(z), record.key);
    }
  }
  for (const record of paving) {
    assert.ok(Array.isArray(record.pts) && record.pts.length >= 3, `${record.key}: ring`);
  }
  // Point-for-point provenance: the committed polyline is the sidecar's.
  const byId = new Map(massing.roads.map((r) => [r.id, r]));
  for (const record of roads.slice(0, 50)) {
    assert.deepEqual(record.pts, byId.get(record.id).pts, record.key);
  }
  const roadPoints = roads.reduce((sum, r) => sum + r.pts.length, 0);
  assert.equal(roadPoints, 8828);
  assert.equal(paving.reduce((sum, r) => sum + r.pts.length, 0), 864);
  assert.match(payload.meta.geometry, /polyline/);
});

/* ---------------- picker ---------------- */

function cameraAbove(x, z, y = 300) {
  const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 5000);
  camera.position.set(x, y, z + Math.max(10, y * 0.25));
  camera.lookAt(x, 0, z);
  camera.updateMatrixWorld();
  return camera;
}

function distance2D(a, b) {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

test('picker proxies are invisible, non-rendering and cover every solid asset', () => {
  const scene = new THREE.Scene();
  const camera = cameraAbove(0, 0);
  const picker = createAssetPicker({ registry, camera, scene });
  const { proxies } = picker;
  assert.deepEqual(Object.keys(proxies).sort(), ['buildings', 'catalog', 'tanks']);
  assert.equal(proxies.buildings.count, 968);
  assert.equal(proxies.tanks.count, 108);
  assert.equal(proxies.catalog.count, 42);
  assert.equal(picker.maxPixels, 16, 'default line tolerance is 16 px');

  let visibleMeshes = 0;
  scene.traverse((object) => {
    if (object.isMesh && object.visible && object.material?.visible !== false) visibleMeshes += 1;
  });
  assert.equal(visibleMeshes, 0, 'zero visible draw calls');

  for (const mesh of Object.values(proxies)) {
    assert.ok(mesh.isInstancedMesh);
    assert.equal(mesh.visible, false);
    assert.equal(mesh.frustumCulled, false);
    assert.equal(mesh.material.colorWrite, false);
    assert.equal(mesh.material.depthWrite, false);
    assert.equal(mesh.material.transparent, true);
    assert.equal(mesh.material.opacity, 0);
  }
  picker.dispose();
  assert.equal(scene.children.length, 0);
});

test('picker raycasts a known tank through an invisible proxy', () => {
  const tanks = registry.list.filter((r) => r.cls === 'tank');
  const others = registry.list.filter((r) => r.cls === 'tank' || r.cls === 'structure');
  // Pick the tank with the clearest surroundings so the assertion is exact.
  let target = tanks[0];
  let clearance = -Infinity;
  for (const tank of tanks) {
    const nearest = Math.min(...others.filter((r) => r !== tank).map((r) => distance2D(tank, r)));
    if (nearest > clearance) { clearance = nearest; target = tank; }
  }
  const camera = cameraAbove(target.x, target.z);
  const picker = createAssetPicker({ registry, camera });
  const hit = picker.pick(0, 0);
  assert.ok(hit, 'expected a tank hit');
  assert.equal(hit.record.cls, 'tank');
  assert.equal(hit.key, target.key);
  assert.ok(hit.distance > 0 && Number.isFinite(hit.distance));
  picker.dispose();
});

test('picker raycasts a known building through an invisible proxy', () => {
  const buildings = registry.list.filter((r) => r.cls === 'building');
  let target = buildings[0];
  let clearance = -Infinity;
  for (const building of buildings) {
    const nearest = Math.min(
      ...buildings.filter((r) => r !== building).map((r) => distance2D(building, r)),
    );
    if (nearest > clearance) { clearance = nearest; target = building; }
  }
  const camera = cameraAbove(target.x, target.z, 400);
  const picker = createAssetPicker({ registry, camera });
  const hit = picker.pick(0, 0);
  assert.ok(hit, 'expected a building hit');
  assert.equal(hit.record.cls, 'building');
  assert.equal(hit.key, target.key);
  picker.dispose();
});

test('a mid-road point resolves — not just the stored centroid', () => {
  const solids = registry.list.filter((r) => ['building', 'tank', 'structure'].includes(r.cls));
  const roads = registry.list.filter((r) => r.cls === 'road' && r.pts.length >= 2);

  // Pick the road whose longest-segment midpoint is farthest from the stored
  // anchor and clear of solids, so the old anchor-only picker must miss it.
  let best = null;
  for (const road of roads) {
    let segIndex = 1;
    let bestLen = -1;
    for (let i = 1; i < road.pts.length; i++) {
      const len = distance2D(
        { x: road.pts[i - 1][0], z: road.pts[i - 1][1] },
        { x: road.pts[i][0], z: road.pts[i][1] },
      );
      if (len > bestLen) { bestLen = len; segIndex = i; }
    }
    const [a] = [road.pts[segIndex - 1]];
    const b = road.pts[segIndex];
    const mid = { x: (a[0] + b[0]) / 2, z: (a[1] + b[1]) / 2 };
    const clearance = Math.min(...solids.map((r) => distance2D(mid, r)));
    const anchorGap = distance2D(mid, road);
    if (clearance >= 200 && anchorGap >= 200 && (!best || clearance > best.clearance)) {
      best = { road, mid, clearance, anchorGap };
    }
  }
  assert.ok(best, 'expected a road with an isolated mid-segment point');
  assert.ok(best.anchorGap > 200, 'mid-road point is far from the stored anchor');

  const camera = cameraAbove(best.mid.x, best.mid.z, 500);
  const picker = createAssetPicker({ registry, camera });
  const hit = picker.pick(0, 0);
  assert.ok(hit, 'expected a road hit at the mid-road point');
  assert.equal(hit.record.cls, 'road');
  assert.equal(hit.key, best.road.key);
  assert.ok(hit.distance > 0 && Number.isFinite(hit.distance));
  picker.dispose();
});

test('paving resolves from inside its ring', () => {
  const solids = registry.list.filter((r) => ['building', 'tank', 'structure'].includes(r.cls));
  const pointInRing = (pts, x, z) => {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, zi] = pts[i];
      const [xj, zj] = pts[j];
      if (((zi > z) !== (zj > z)) && (x < ((xj - xi) * (z - zi)) / (zj - zi) + xi)) {
        inside = !inside;
      }
    }
    return inside;
  };
  const paving = registry.list
    .filter((r) => r.cls === 'paving' && r.pts.length >= 4)
    .find((r) => pointInRing(r.pts, r.x, r.z) &&
      Math.min(...solids.map((s) => distance2D(r, s))) > 100);
  assert.ok(paving, 'expected a clear paving ring');

  const camera = cameraAbove(paving.x, paving.z, 600);
  const picker = createAssetPicker({ registry, camera, maxPixels: 0 });
  const hit = picker.pick(0, 0);
  assert.ok(hit, 'expected the paving ring under the pointer');
  assert.equal(hit.key, paving.key);
  picker.dispose();
});

test('line tolerance: 16 px by default, pixels are honoured', () => {
  const cross = {
    key: 'osm:road:900001',
    id: 900001,
    cls: 'road',
    kind: 'service',
    name: 'Unnamed road · OSM 900001',
    nameSource: 'generated',
    tier: 'approximated',
    source: 'osm',
    osmId: 900001,
    x: 0, z: 0, lat: 40.2, lon: 49.48,
    w: 6,
    bounds: { minX: -200, minZ: -1, maxX: 200, maxZ: 1 },
    pts: [[-200, 0], [200, 0]],
  };
  const local = buildRegistry([cross]);
  const camera = cameraAbove(0, 0, 500);
  const picker = createAssetPicker({ registry: local, camera });
  assert.equal(picker.maxPixels, 16);

  const centre = picker.pick(0, 0);
  assert.equal(centre?.key, cross.key, 'centre of the road hits');

  // Walk a ground offset along z (perpendicular to the road) and read back
  // the screen-space offset it produces. ~10 px must hit, ~40 px must miss.
  const halfH = 1080 / 2;
  const pxFor = (dz) => {
    const p = new THREE.Vector3(0, 0, dz).project(camera);
    return Math.abs(p.y) * halfH;
  };
  let near = 0;
  let edge = 0;
  let out = 0;
  for (let dz = 0.1; dz < 200; dz += 0.05) {
    const px = pxFor(dz);
    if (!near && px >= 10 && px <= 12) near = dz;
    if (!edge && px >= 15 && px <= 15.9) edge = dz;
    if (!out && px >= 20 && px <= 22) out = dz;
    if (near && edge && out) break;
  }
  assert.ok(near > 0 && edge > near && out > edge, 'sampled all offsets');

  const ndcY = (dz) => new THREE.Vector3(0, 0, dz).project(camera).y;
  assert.equal(picker.pick(0, ndcY(near))?.key, cross.key, '~11 px from the centreline hits');
  assert.equal(picker.pick(0, ndcY(edge))?.key, cross.key, '~15 px still hits');
  assert.equal(picker.pick(0, ndcY(out)), null, '~21 px is outside the 16 px tolerance');

  picker.dispose();
});

test('picker rejects invalid input and is idempotent on dispose', () => {
  const camera = cameraAbove(0, 0);
  const picker = createAssetPicker({ registry, camera });
  assert.equal(picker.pick(NaN, 0), null);
  assert.equal(picker.pick(Infinity, 0), null);
  picker.dispose();
  picker.dispose();
  assert.equal(picker.pick(0, 0), null);
  assert.throws(() => createAssetPicker({ registry, camera: {} }), /camera required/);
});

/* ---------------- consumer contract ---------------- */

test('contract: sim/ops resolve any asset by key, including named + zoned ones', () => {
  assert.equal(ASSET_CONTRACT_VERSION, 2);

  const namedOsm = records.find((r) => r.source === 'osm' && r.nameSource === 'osm');
  const catalog = records.find((r) => r.key === 't0:crude-tank-1');
  const zone = records.find((r) => r.key === 'zone:containment-dyke');

  for (const record of [namedOsm, catalog, zone]) {
    assert.equal(resolveAsset(registry, record.key), record);
    assert.equal(requireAsset(registry, record.key), record);
    assert.equal(resolveAsset(registry.list, record.key), record);
    assert.equal(labelOf(record), record.name);
    assert.equal(isUnnamed(record), false);
    assert.deepEqual(anchorOf(record), {
      x: record.x, z: record.z, lat: record.lat, lon: record.lon,
    });
  }

  assert.equal(resolveAsset(registry, 'osm:building:does-not-exist'), null);
  assert.equal(resolveAsset(registry, null), null);
  assert.throws(() => requireAsset(registry, 'nope'), /unknown asset key/);
  assert.deepEqual(
    resolveAssets(registry, ['t0:flare-stack', 'nope', 't0:admin-block'])
      .map((r) => r.key),
    ['t0:flare-stack', 't0:admin-block'],
  );
});

test('contract: geometry shapes match the record class', () => {
  const road = records.find((r) => r.cls === 'road');
  const paving = records.find((r) => r.cls === 'paving');
  const tank = records.find((r) => r.cls === 'tank');
  const building = records.find((r) => r.cls === 'building');
  const zone = records.find((r) => r.key === 'zone:flare-clearance');

  const gRoad = geometryOf(road);
  assert.equal(gRoad.type, 'polyline');
  assert.equal(gRoad.pts, road.pts);

  const gPaving = geometryOf(paving);
  assert.equal(gPaving.type, 'polygon');
  assert.equal(gPaving.pts, paving.pts);

  assert.deepEqual(geometryOf(tank), { type: 'circle', x: tank.x, z: tank.z, r: tank.r });
  assert.deepEqual(geometryOf(zone), { type: 'circle', x: zone.x, z: zone.z, r: zone.r });

  const gBuilding = geometryOf(building);
  assert.equal(gBuilding.type, 'box');
  assert.equal(gBuilding.w, building.w);
  assert.equal(gBuilding.d, building.d);
});

test('contract: labels stay honest and provenance is explicit', () => {
  const generated = records.find((r) => r.nameSource === 'generated');
  const stale = { ...generated, name: 'Building 178256665' };
  assert.equal(isUnnamed(generated), true);
  assert.equal(labelOf(generated), `Unnamed ${generated.cls} · OSM ${generated.osmId}`);
  assert.equal(labelOf(stale), `Unnamed ${generated.cls} · OSM ${generated.osmId}`);
  assert.match(labelOf(generated), /^Unnamed (building|tank|road|paving) · OSM \d+$/);

  const zone = records.find((r) => r.cls === 'zone');
  const provenance = provenanceOf(zone);
  assert.equal(provenance.source, 'board');
  assert.equal(provenance.nameSource, 'catalog');
  assert.match(provenance.derivedFrom, /dims\.js/);

  const view = describeAsset(generated);
  assert.equal(view.contract, 2);
  assert.equal(view.unnamed, true);
  assert.equal(view.name, generated.name);
  assert.deepEqual(countsByClass(registry), registry.stats.byClass);
  assert.equal(listByClass(registry, 'zone').length, 9);
  assert.equal(listByClass(registry, 'tank').length, 108);
});

test('registry/contract/picker are DOM-free and the registry is three-free', () => {
  const registrySrc = readFileSync(new URL('../src/ring2/assets/registry.js', import.meta.url), 'utf8');
  const pickSrc = readFileSync(new URL('../src/ring2/assets/pick.js', import.meta.url), 'utf8');
  const contractSrc = readFileSync(new URL('../src/ring2/assets/contract.js', import.meta.url), 'utf8');
  for (const src of [registrySrc, pickSrc, contractSrc]) {
    assert.ok(!/document\./.test(src), 'no document access');
    assert.ok(!/window\./.test(src), 'no window access');
    assert.ok(!/HTMLElement/.test(src), 'no DOM types');
  }
  assert.ok(!/from ['"]three['"]/.test(registrySrc), 'registry must stay three-free');
  assert.ok(!/from ['"]three['"]/.test(contractSrc), 'contract must stay three-free');
});

test('loadRegistry fetches the static asset JSON and builds the index', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return { ok: true, status: 200, json: async () => payload };
  };
  const loaded = await loadRegistry(fetchImpl);
  assert.deepEqual(calls, [ASSET_KEYS_URL]);
  assert.equal(loaded.list.length, 2317);
  assert.equal(loaded.byKey.get('t0:flare-stack').name, 'Flare stack');
  assert.equal(loaded.byKey.get('zone:containment-dyke').r, 1480);
  assert.equal(
    loaded.byKey.get('osm:building:178256665').name,
    'Unnamed building · OSM 178256665',
  );
  await assert.rejects(
    () => loadRegistry(async () => ({ ok: false, status: 404, json: async () => ({}) })),
    /HTTP 404/,
  );
});

test('buildRegistry rejects duplicate keys and malformed records', () => {
  assert.throws(() => buildRegistry([...records, records[0]]), /duplicate key/);
  const noName = { ...records[0] };
  delete noName.name;
  assert.throws(() => buildRegistry([noName]), /missing required field "name"/);
  const badBounds = { ...records[0], bounds: { ...records[0].bounds, maxX: -1e9 } };
  assert.throws(() => buildRegistry([badBounds]), /inverted bounds/);
  const badKey = { ...records[0], key: 'osm:tank:1' };
  assert.throws(() => buildRegistry([badKey]), /key does not match/);
});
