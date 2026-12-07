// tests/ring2-assets.test.js — Phase 02 Task 2 named asset registry + picker.
//
// Pins the asset contract: 2,266 OSM massing features + 42 dims.js catalog
// structures resolve to unique named records; registry validation rejects
// duplicate keys; the picker hits a known tank/building through invisible
// InstancedMesh proxies and spends zero visible draw calls.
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

const registry = buildRegistry(records);

test('massing sidecar still carries 2,266 features', () => {
  assert.equal(massing.meta.counts.total, 2266);
  const total = ['buildings', 'tanks', 'roads', 'paving']
    .reduce((sum, key) => sum + massing[key].length, 0);
  assert.equal(total, 2266);
});

test('registry = 2,266 OSM features + 42 catalog structures', () => {
  assert.equal(registry.list.length, 2266 + 42);
  assert.equal(registry.stats.osm, 2266);
  assert.equal(registry.stats.catalog, 42);
  assert.deepEqual(registry.stats.byClass, {
    building: 968, tank: 108, road: 1097, paving: 93, structure: 42,
  });
  assert.equal(registry.stats.byTier.reconstructed, 6); // 4 EOP + condensate + offspec
  assert.equal(registry.stats.named + registry.stats.generated, 2308);
});

test('every key is unique and every record carries the contract fields', () => {
  assert.equal(new Set(records.map((r) => r.key)).size, records.length);
  assert.equal(registry.byKey.size, records.length);
  for (const record of records) {
    for (const field of ['key', 'id', 'cls', 'kind', 'name', 'nameSource', 'tier', 'source']) {
      assert.ok(record[field] !== undefined && record[field] !== '', `${record.key}: ${field}`);
    }
    assert.ok(['osm', 'catalog'].includes(record.nameSource), `${record.key}: nameSource`);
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
  // A generated OSM label must not claim source osm.
  const generatedOsm = records.filter((r) => r.source === 'osm' && r.nameSource === 'catalog');
  assert.ok(generatedOsm.length > 2000);
  for (const record of generatedOsm) {
    assert.match(record.name, /^(Building|Storage tank|Road|Paving)\b/, record.key);
    assert.match(record.name, /\d+$/, `${record.key}: expected generated label with id`);
  }
  // Named OSM records keep the surveyed string and say so; generated ones
  // only exist where the raw way has no name/name:en/ref tag.
  const namedOsm = records.filter((r) => r.source === 'osm' && r.nameSource === 'osm');
  assert.ok(namedOsm.length > 0);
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

test('loadRegistry fetches the static asset JSON and builds the index', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return { ok: true, status: 200, json: async () => payload };
  };
  const loaded = await loadRegistry(fetchImpl);
  assert.deepEqual(calls, [ASSET_KEYS_URL]);
  assert.equal(loaded.list.length, 2308);
  assert.equal(loaded.byKey.get('t0:flare-stack').name, 'Flare stack');
  await assert.rejects(
    () => loadRegistry(async () => ({ ok: false, status: 404, json: async () => ({}) })),
    /HTTP 404/,
  );
});

test('registry/picker are DOM-free and the registry is three-free', () => {
  const registrySrc = readFileSync(new URL('../src/ring2/assets/registry.js', import.meta.url), 'utf8');
  const pickSrc = readFileSync(new URL('../src/ring2/assets/pick.js', import.meta.url), 'utf8');
  for (const src of [registrySrc, pickSrc]) {
    assert.ok(!/document\./.test(src), 'no document access');
    assert.ok(!/window\./.test(src), 'no window access');
    assert.ok(!/HTMLElement/.test(src), 'no DOM types');
  }
  assert.ok(!/from ['"]three['"]/.test(registrySrc), 'registry must stay three-free');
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

test('roads/paving resolve by nearest projected anchor only when nothing solid is hit', () => {
  const solids = registry.list.filter((r) => ['building', 'tank', 'structure'].includes(r.cls));
  const lines = registry.list.filter((r) => r.cls === 'road' || r.cls === 'paving');
  let target = null;
  let clearance = -Infinity;
  for (const line of lines) {
    const nearest = Math.min(...solids.map((r) => distance2D(line, r)));
    if (nearest > clearance) { clearance = nearest; target = line; }
  }
  assert.ok(clearance > 50, 'expected an isolated road/paving anchor');

  const camera = cameraAbove(target.x, target.z, 500);
  const picker = createAssetPicker({ registry, camera, maxPixels: 8 });
  const hit = picker.pick(0, 0);
  assert.ok(hit, 'expected the line asset fallback');
  assert.equal(hit.key, target.key);
  assert.ok(hit.record.cls === 'road' || hit.record.cls === 'paving');

  // Same ray with a zero pixel tolerance misses: no solid proxy under it.
  const strict = createAssetPicker({ registry, camera, maxPixels: 0 });
  assert.equal(strict.pick(0.9, 0.9), null);
  picker.dispose();
  strict.dispose();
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
