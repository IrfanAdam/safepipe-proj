// tests/ring2-ui.test.js — Phase 02 panel / Phase 03 time-bar formatters.
// Pure only: no DOM, no three, no network. The two UI modules import their
// stylesheets beside the logic, so the shared css-stub loader (same pattern as
// tests/ring2-hud-attrib.test.js) maps `.css` to an empty ES module.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';

register('./css-stub-loader.mjs', import.meta.url);

let panel;
let hudTime;
let registry;
let sampleBuilding;
let sampleCatalog;

before(async () => {
  panel = await import('../src/ring2/assets/panel.js');
  hudTime = await import('../src/ring2/time/hud-time.js');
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

test('formatAsset: unnamed OSM features show Unnamed <class> · OSM <id>', () => {
  const unnamed = registry.list.find((r) => r.nameSource === 'generated' && r.cls === 'building');
  assert.ok(unnamed);
  const f = panel.formatAsset(unnamed);
  assert.equal(f.unnamed, true);
  assert.equal(f.nameSource, 'generated');
  assert.equal(f.title, `Unnamed ${unnamed.cls} · OSM ${unnamed.osmId}`);
  assert.match(f.title, /^Unnamed building · OSM \d+$/);
  assert.doesNotMatch(f.title, /^Building \d+/);
  // A stale stored name cannot fabricate a human name in the panel either.
  assert.equal(
    panel.formatAsset({ ...unnamed, name: 'Building 178256665' }).title,
    f.title,
  );
});

test('formatAsset: named catalog structures and zones keep real labels', () => {
  const tank = panel.formatAsset(sampleCatalog);
  assert.equal(tank.unnamed, false);
  assert.equal(tank.title, 'Crude tank 1');
  assert.equal(tank.nameSource, 'catalog');

  const zone = panel.formatAsset(registry.byKey.get('zone:containment-dyke'));
  assert.equal(zone.title, 'Containment dyke');
  assert.equal(zone.unnamed, false);
  assert.match(zone.subtitle, /^ZONE · containment dyke/);
  assert.equal(zone.tierLabel, 'APPROXIMATED');
  assert.equal(zone.sourceLabel, 'BOARD');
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

// ---------------------------------------------------------------- Phase 03

const STATE = Object.freeze({
  t: '2026-11-22T06:00:00.000Z',
  weather: { tempC: 12.4, rainMm: 0, windMs: 4.2, windDeg: 315 },
  infra: [
    { status: 'nominal' }, { status: 'nominal' },
    { status: 'watch' }, { status: 'degraded' },
  ],
  workOrders: [
    { status: 'open' }, { status: 'in_progress' }, { status: 'in_progress' }, { status: 'done' },
  ],
  quakes: [],
});

test('formatTimeState: date + mode + weather + wind labels', () => {
  const f = hudTime.formatTimeState(STATE, { live: false, catalog: 1 });
  assert.equal(f.dateLabel, '2026-11-22 06:00 UTC');
  assert.equal(f.modeLabel, 'HISTORY');
  assert.equal(f.weatherLabel, 'TEMP 12.4°C · RAIN 0.0 mm');
  assert.equal(f.windLabel, 'WIND 4.2 m/s NW');
  assert.equal(hudTime.formatTimeState(STATE, { live: true, catalog: 1 }).modeLabel, 'LIVE');
});

test('formatTimeState: infra and work-order counts follow the state', () => {
  const f = hudTime.formatTimeState(STATE, { live: false, catalog: 1 });
  assert.equal(f.infraLabel, 'INFRA 2 nom / 1 watch / 1 deg');
  assert.equal(f.woLabel, 'WO 1 open / 2 wip / 1 done');
});

test('formatTimeState: quake line reports the catalogue and the gate verdict', () => {
  const below = hudTime.formatTimeState(STATE, { live: false, catalog: 1 });
  assert.equal(below.quakeLabel, 'SEISMIC catalog 1 · below gate');

  const pulse = hudTime.formatTimeState(
    { ...STATE, quakes: [{ mag: 4.6, pulse: true }] },
    { live: false, catalog: 1 },
  );
  assert.equal(pulse.quakeLabel, 'SEISMIC M4.6 PULSE');

  // Empty state + no catalogue = the feed is missing: say so, invent nothing.
  const offline = hudTime.formatTimeState({ ...STATE, quakes: [] }, { live: false, catalog: null });
  assert.equal(offline.quakeLabel, 'SEISMIC — · feed offline');
  const noWeather = hudTime.formatTimeState({ ...STATE, weather: null }, {});
  assert.equal(noWeather.weatherLabel, 'TEMP — · RAIN —');
});

test('formatTimeState: missing feeds print em dashes, never fabricated values', () => {
  const f = hudTime.formatTimeState({ t: 'not-a-date', infra: [], workOrders: [], weather: null, quakes: [] }, {});
  assert.equal(f.dateLabel, '—');
  assert.equal(f.weatherLabel, 'TEMP — · RAIN —');
  assert.equal(f.windLabel, 'WIND —');
  assert.equal(f.infraLabel, 'INFRA —');
  assert.equal(f.woLabel, 'WO —');
  assert.equal(hudTime.formatTimeState(null, {}).modeLabel, 'HISTORY');
});

test('compassPoint: eight sectors, clamped and wraparound', () => {
  assert.equal(hudTime.compassPoint(0), 'N');
  assert.equal(hudTime.compassPoint(45), 'NE');
  assert.equal(hudTime.compassPoint(90), 'E');
  assert.equal(hudTime.compassPoint(315), 'NW');
  assert.equal(hudTime.compassPoint(359), 'N');
  assert.equal(hudTime.compassPoint(-45), 'NW');
  assert.equal(hudTime.compassPoint(NaN), '—');
});

test('rainOpacity: dry is 0, heavy clamps at the 0.22 cap', () => {
  assert.equal(hudTime.rainOpacity(0), 0);
  assert.equal(hudTime.rainOpacity(-1), 0);
  assert.equal(hudTime.rainOpacity(NaN), 0);
  assert.equal(hudTime.rainOpacity(8), 0.22);
  assert.equal(hudTime.rainOpacity(50), 0.22);
  const mid = hudTime.rainOpacity(4);
  assert.ok(mid > 0 && mid < 0.22);
});
