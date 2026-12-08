// tests/map-ops-markers.test.js — map-side ops markers without crew routes.
//
// The country map's `?ops=1` inspection view mounts four facility markers, the
// sixteen WO anchors and three crew dots. Owner feedback killed the straight
// WO-to-WO route lines personnel never walk, then reported the 16 WO diamonds
// reading as false alert density. This suite pins:
//   - 4 facility + 16 WO + 3 crew markers still mount
//   - default painted pins are 4 facilities + 3 crews + 0 WOs (hidden)
//   - selecting a WO paints exactly its one diamond at the real anchor
//   - deselecting hides it again (never 16 default diamonds)
//   - no canvas is ever created and no 2d context is ever requested
//   - crew dots sit exactly on a WO anchor of their own route
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { FakeEl, findAll, byTestId } from './helpers/panel-fake-dom.mjs';
import { CREWS } from '../src/ring2/ops/crews.js';
import { buildRegistry } from '../src/ring2/assets/registry.js';

register('./css-stub-loader.mjs', import.meta.url);

const drawCalls = { contexts: 0, canvases: 0 };
globalThis.document = {
  activeElement: null,
  createElement: (tag) => {
    if (String(tag).toLowerCase() === 'canvas') drawCalls.canvases++;
    return new FakeEl(tag);
  },
  addEventListener: () => {},
  removeEventListener: () => {},
  fullscreenElement: null,
  getElementById: () => null,
};
globalThis.getComputedStyle ??= () => ({ getPropertyValue: () => '' });

const payload = JSON.parse(readFileSync(new URL('../public/data/sangachal-assets.json', import.meta.url), 'utf8'));
const registry = buildRegistry(payload.records);

/** Minimal maplibregl.Map surface used by the ops marker layer. */
function fakeMap() {
  const container = new FakeEl('div');
  container.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1440, bottom: 900, width: 1440, height: 900 });
  const handlers = {};
  return {
    container,
    getContainer: () => container,
    // Plain mercator at z13 — the layer only needs a stable px projection.
    project: ([lon, lat]) => {
      const size = 512 * 2 ** 13;
      const sin = Math.sin((lat * Math.PI) / 180);
      return {
        x: ((lon + 180) / 360) * size,
        y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * size,
      };
    },
    on: (evt, fn) => { (handlers[evt] ??= []).push(fn); },
    off: () => {},
    jumpTo: () => {},
    handlers,
  };
}

test('map ops layer: no route canvas, crew dots stay on their WO stations', async () => {
  drawCalls.contexts = 0;
  drawCalls.canvases = 0;
  const { createMapOpsLayer } = await import('../src/map/ops-markers.js');
  const map = fakeMap();
  const layer = createMapOpsLayer({ map, registry, container: map.container });
  assert.equal(layer.update(), true);

  const stats = layer.stats();
  assert.equal(stats.facilities, 4, 'four facility markers');
  assert.equal(stats.workOrders, 16, 'sixteen WO markers mounted');
  assert.equal(stats.crews, 3, 'three crew dots');
  assert.equal(stats.visibleFacilities, 4, 'four visible asset nodes by default');
  assert.equal(stats.visibleWorkOrders, 0, 'zero WO diamonds by default');
  assert.equal(stats.visibleCrews, 3, 'three visible crew dots by default');

  // Regression for the owner complaint: the 16 scheduling records must be
  // mounted but not painted. This fails if any WO diamond is visible by default.
  const woEls = findAll(map.container, byTestId('ops-map-wo-marker'));
  assert.equal(woEls.length, 16, 'all 16 WO elements remain mounted');
  assert.equal(woEls.filter((n) => n.hidden !== true).length, 0,
    'no WO diamond is painted before selection');
  assert.ok(woEls.every((n) => n.style.pointerEvents === 'none'),
    'hidden WO diamonds take no pointer hits');

  // No trail canvas, no 2d context: the removed path can never paint a pixel.
  const canvases = findAll(map.container, (n) => n.tagName === 'CANVAS');
  assert.equal(canvases.length, 0, 'no canvas node in the map ops layer');
  assert.equal(drawCalls.canvases, 0, 'createElement("canvas") never ran');
  assert.equal(drawCalls.contexts, 0, 'getContext("2d") never ran');
  const trailHooks = findAll(map.container, (n) => /ops-map-trails|ops-trails/.test(n.className)
    || n.dataset?.testid === 'ops-trails-toggle');
  assert.equal(trailHooks.length, 0, 'no trail canvas / toggle hook');

  // The layer is the markers wrapper + the compact hotspot legend.
  const layerRoot = findAll(map.container, byTestId('ops-map-layer'))[0];
  assert.ok(layerRoot, 'ops map layer mounted');
  assert.equal(layerRoot.children.length, 2);
  assert.equal(layerRoot.children[0].className, 'ops-map-markers');
  const legend = findAll(map.container, byTestId('ops-map-legend'))[0];
  assert.ok(legend, 'map hotspot legend mounted inside the ops layer');
  assert.equal(legend.className, 'ops-map-legend');
  const legendText = findAll(legend, () => true).map((n) => String(n.textContent ?? '')).join(' | ');
  assert.match(legendText, /MARKER KEY/);
  assert.match(legendText, /CREW MODELLED/);
  assert.match(legendText, /WO SELECTED/);
  assert.match(legendText, /RED SECTOR ARCS = FIXTURE HEALTH · NOT A LIVE INCIDENT/,
    'honest red-arc note (fixture health, not a live incident)');
  const legendGlyphs = findAll(legend, (n) => n.className === 'ops-map-legend__glyph');
  assert.deepEqual(legendGlyphs.map((n) => n.textContent).sort(), ['C', 'T', 'V'],
    'short glyph key C/V/T');
  // Facility marker glyphs use the short key; the full type stays in the title.
  for (const node of findAll(map.container, byTestId('ops-map-marker'))) {
    const glyph = findAll(node, (n) => n.className === 'ops-mark__glyph')[0];
    assert.ok(['C', 'V', 'T'].includes(glyph.textContent), `${node.dataset.type}: short glyph`);
    assert.match(node.title, /COMPRESSOR|VALVE|TERMINAL/, `${node.dataset.type}: full type in title`);
  }

  // Every crew dot is placed AND sits exactly on the WO anchor it pinged from.
  const { WORK_ORDERS } = await import('../src/ring2/time/work-orders.js');
  const stateRows = layer.crewStates();
  assert.equal(stateRows.length, 3);
  assert.deepEqual(stateRows.map((s) => s.id).sort(), CREWS.map((c) => c.id).sort());
  const dotEls = findAll(map.container, byTestId('ops-map-crew-marker'));
  assert.equal(dotEls.length, 3);
  for (const state of stateRows) {
    const crew = CREWS.find((c) => c.id === state.id);
    assert.ok(crew.route.includes(state.stationId),
      `${state.id}: station ${state.stationId} belongs to its route`);
    const wo = WORK_ORDERS.find((w) => w.id === state.stationId);
    const record = registry.byKey.get(wo.assetKey);
    const expected = map.project([record.lon, record.lat]);
    const dot = dotEls.find((n) => n.dataset.crew === state.id);
    assert.ok(dot, `${state.id}: dot element`);
    const placed = /translate3d\((-?[\d.]+)px,\s*(-?[\d.]+)px/.exec(String(dot.style.transform));
    assert.ok(placed, `${state.id}: dot is placed`);
    assert.ok(Math.abs(Number(placed[1]) - expected.x) < 0.5 && Math.abs(Number(placed[2]) - expected.y) < 0.5,
      `${state.id}: dot sits on the WO anchor, not between anchors`);
    assert.equal(dot.dataset.stale === 'true', state.stale, `${state.id}: stale flag mirrors state`);
  }

  // Removing the trail path also removed its toggle wiring.
  assert.equal(layer.setTrails, undefined, 'layer exposes no setTrails');
  assert.equal(layer.trails, undefined, 'layer exposes no trails state');

  layer.dispose();
});

test('map ops layer: only the selected WO diamond paints, at its real anchor', async () => {
  const { createMapOpsLayer } = await import('../src/map/ops-markers.js');
  const { WORK_ORDERS } = await import('../src/ring2/time/work-orders.js');
  const map = fakeMap();
  const layer = createMapOpsLayer({ map, registry, container: map.container });
  layer.update();

  const wo = WORK_ORDERS.find((w) => w.id === 'wo-03-010') ?? WORK_ORDERS[0];
  const record = registry.byKey.get(wo.assetKey);
  layer.select({ asset: wo.assetKey, wo: wo.id });

  const woEls = findAll(map.container, byTestId('ops-map-wo-marker'));
  const shown = woEls.filter((n) => n.hidden !== true);
  assert.equal(shown.length, 1, 'selecting a WO shows exactly one diamond');
  assert.equal(shown[0].dataset.wo, wo.id, 'the shown diamond is the selected WO');
  assert.equal(shown[0].dataset.selected, 'true');
  assert.equal(shown[0].style.pointerEvents, 'auto', 'the selected diamond is hittable');

  const expected = map.project([record.lon, record.lat]);
  const placed = /translate3d\((-?[\d.]+)px,\s*(-?[\d.]+)px/.exec(String(shown[0].style.transform));
  assert.ok(placed, 'selected diamond is positioned');
  assert.ok(Math.abs(Number(placed[1]) - expected.x) < 0.5 &&
    Math.abs(Number(placed[2]) - expected.y) < 0.5,
  'selected diamond sits on the real registry anchor');
  assert.equal(layer.stats().visibleWorkOrders, 1);

  layer.select({ asset: null, wo: null });
  assert.equal(findAll(map.container, byTestId('ops-map-wo-marker'))
    .filter((n) => n.hidden !== true).length, 0, 'deselect hides the diamond again');
  assert.equal(layer.stats().visibleWorkOrders, 0);

  layer.dispose();
});

test('map ops markers source carries no route-line drawing', () => {
  for (const rel of ['../src/map/ops-markers.js', '../src/ring2/ops/ops.css']) {
    const src = readFileSync(new URL(rel, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /drawTrails|routeGeometry|geometries|ops-map-trails|ops-panel__trails|\.ops-trails/i,
      `${rel}: no trail/route geometry`);
  }
});
