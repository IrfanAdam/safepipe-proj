// tests/ring2-ui.test.js — Phase 02 asset-panel formatters + filter.
// Pure only: no DOM, no three, no network. The two UI modules import their
// stylesheets beside the logic, so the shared css-stub loader (same pattern as
// tests/ring2-hud-attrib.test.js) maps `.css` to an empty ES module.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';

register('./css-stub-loader.mjs', import.meta.url);

let panel;
let registry;
let sampleBuilding;
let sampleCatalog;

before(async () => {
  panel = await import('../src/ring2/assets/panel.js');
  const { buildRegistry } = await import('../src/ring2/assets/registry.js');
  const payload = JSON.parse(readFileSync(new URL('../public/data/sangachal-assets.json', import.meta.url), 'utf8'));
  registry = buildRegistry(payload.records);
  sampleBuilding = registry.list.find((r) => r.cls === 'building' && r.source === 'osm');
  sampleCatalog = registry.list.find((r) => r.key === 't0:crude-tank-1');
});

// ---------------------------------------------------------------- Phase 02

test('formatAsset: every panel field is filled from a real OSM record', () => {
  const f = panel.formatAsset(sampleBuilding);
  assert.equal(f.title, sampleBuilding.name);
  assert.match(f.subtitle, /^BUILDING/);
  assert.match(f.tierLabel, /^(DERIVED|RECONSTRUCTED|APPROXIMATED)$/);
  assert.equal(f.sourceLabel, 'OSM');
  assert.equal(f.key, sampleBuilding.key);
  assert.equal(f.nameSource, sampleBuilding.nameSource);
  assert.equal(f.coords, `${sampleBuilding.lat.toFixed(6)}, ${sampleBuilding.lon.toFixed(6)}`);
});

test('formatAsset: coords carry exactly six decimals', () => {
  const f = panel.formatAsset(sampleBuilding);
  assert.match(f.coords, /^-?\d+\.\d{6}, -?\d+\.\d{6}$/);
});

test('formatAsset: dims list only the dimensions the record knows', () => {
  const f = panel.formatAsset(sampleCatalog);
  assert.match(f.dims, /H 20\.0 m/);
  assert.match(f.dims, /R 48\.3 m/);
  const bare = panel.formatAsset({ key: 't0:x', name: 'Bare', cls: 'structure', kind: 'shed' });
  assert.equal(bare.dims, '—');
  assert.equal(bare.coords, '—');
  assert.equal(bare.tierLabel, '—');
  assert.equal(bare.sourceLabel, '—');
});

test('formatAsset: a nameless record falls back to its key, never an empty title', () => {
  const f = panel.formatAsset({ key: 'osm:paving:289841307#2', cls: 'paving', kind: 'yard_paving' });
  assert.equal(f.title, 'osm:paving:289841307#2');
  assert.equal(f.key, 'osm:paving:289841307#2');
  assert.match(f.subtitle, /PAVING · yard paving/);
  assert.equal(panel.formatAsset(null).title, '—');
});

test('filterAssets: matches name, key and kind case-insensitively', () => {
  const byKey = panel.filterAssets(registry, 'OSM:TANK:552000931');
  assert.equal(byKey.length, 1);
  assert.equal(byKey[0].key, 'osm:tank:552000931');

  const byName = panel.filterAssets(registry, 'crude tank 1');
  assert.ok(byName.some((r) => r.key === 't0:crude-tank-1'));

  const byKind = panel.filterAssets(registry, 'storage_tank');
  assert.ok(byKind.length > 0);
  assert.ok(byKind.every((r) => String(r.kind).toLowerCase().includes('storage_tank')));
});

test('filterAssets: caps at 8 rows and an empty query returns nothing', () => {
  const broad = panel.filterAssets(registry, 'building');
  assert.equal(broad.length, panel.FILTER_LIMIT);
  assert.equal(panel.FILTER_LIMIT, 8);
  assert.deepEqual(panel.filterAssets(registry, ''), []);
  assert.deepEqual(panel.filterAssets(registry, '   '), []);
  assert.deepEqual(panel.filterAssets(registry, 'no-such-asset-xyz'), []);
  assert.deepEqual(panel.filterAssets(null, 'tank'), []);
});

test('filterAssets: an array registry works too (contract allows a bare list)', () => {
  const hits = panel.filterAssets(registry.list, 'crude tank');
  assert.ok(hits.length > 0);
  assert.ok(hits.length <= 8);
});
