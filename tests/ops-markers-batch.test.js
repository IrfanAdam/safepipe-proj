// tests/ops-markers-batch.test.js — marker/crew loop hygiene + site gate.
//
// Owner gate: ops markers and crew animation belong to the settled site view
// (z >= 12.8) and nowhere else. This suite pins the frame contract for both
// ops layers:
//   - a repeated frame with an unchanged camera writes NOTHING to the DOM
//   - no getBoundingClientRect (layout read) inside the frame loop
//   - crew states are sampled on a cadence, not recomputed per frame
//   - below OPS_MIN_ZOOM both update() and refreshCrews() are inert and the
//     layer is hidden (country scrolling stays silent)
//   - crossing into the site band resumes markers, WO selection stays 1-of-16
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import * as THREE from 'three';
import { FakeEl, findAll, byTestId } from './helpers/panel-fake-dom.mjs';
import { buildRegistry } from '../src/ring2/assets/registry.js';
import { WORK_ORDERS } from '../src/ring2/time/work-orders.js';

register('./css-stub-loader.mjs', import.meta.url);

/* ---------------------------- instrumented DOM --------------------------- */

const writes = [];
const layoutReads = { rect: 0 };
const resetWrites = () => { writes.length = 0; layoutReads.rect = 0; };
const count = (label) => writes.push(label);

function instrument(node) {
  const style = node.style;
  node.style = new Proxy(style, {
    set(target, key, value) {
      count(`style.${String(key)}`);
      target[key] = value;
      return true;
    },
  });
  const dataset = node.dataset;
  node.dataset = new Proxy(dataset, {
    set(target, key, value) {
      count(`data.${String(key)}`);
      target[key] = value;
      return true;
    },
  });
  let hidden = false;
  Object.defineProperty(node, 'hidden', {
    configurable: true,
    get: () => hidden,
    set: (v) => { count('hidden'); hidden = !!v; },
  });
  let title = '';
  Object.defineProperty(node, 'title', {
    configurable: true,
    get: () => title,
    set: (v) => { count('title'); title = String(v); },
  });
  let text = node._text ?? '';
  Object.defineProperty(node, 'textContent', {
    configurable: true,
    get: () => text,
    set: (v) => {
      count('text');
      text = String(v);
      if (v === '') node.children = [];
    },
  });
  node.getBoundingClientRect = () => {
    layoutReads.rect += 1;
    return { left: 0, top: 0, right: 1440, bottom: 900, width: 1440, height: 900 };
  };
  node.querySelector = (sel) => {
    const cls = String(sel).startsWith('.') ? String(sel).slice(1) : null;
    if (!cls) return null;
    return findAll(node, (n) => n !== node && String(n.className).split(/\s+/).includes(cls))[0] ?? null;
  };
  node.dispatch = (type, event = {}) => {
    const fn = (node._listeners?.[type] ?? [])[0];
    if (!fn) return false;
    fn({ preventDefault() {}, stopPropagation() {}, ...event });
    return true;
  };
  return node;
}

globalThis.document = {
  activeElement: null,
  createElement: (tag) => instrument(new FakeEl(tag)),
  addEventListener: () => {},
  removeEventListener: () => {},
  fullscreenElement: null,
  getElementById: () => null,
};
globalThis.getComputedStyle ??= () => ({ getPropertyValue: () => '' });

const payload = JSON.parse(readFileSync(new URL('../public/data/sangachal-assets.json', import.meta.url), 'utf8'));
const registry = buildRegistry(payload.records);

/** maplibregl.Map stand-in with a controllable zoom + projection. */
function fakeMap(zoom = 13.17) {
  const container = instrument(new FakeEl('div'));
  const cam = { zoom, dx: 0, dy: 0 };
  const handlers = {};
  return {
    container,
    cam,
    getContainer: () => container,
    getZoom: () => cam.zoom,
    setZoom: (z) => { cam.zoom = z; },
    move: (dx, dy) => { cam.dx += dx; cam.dy += dy; },
    project: ([lon, lat]) => {
      const size = 512 * 2 ** 13;
      const sin = Math.sin((lat * Math.PI) / 180);
      return {
        x: ((lon + 180) / 360) * size + cam.dx,
        y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * size + cam.dy,
      };
    },
    on: (evt, fn) => { (handlers[evt] ??= []).push(fn); },
    off: () => {},
    fire: (evt) => { for (const fn of handlers[evt] ?? []) fn(); },
    handlers,
  };
}

/* ------------------------------- map layer ------------------------------- */

test('map ops layer: a still camera writes nothing and reads no layout', async (t) => {
  const { createMapOpsLayer } = await import('../src/map/ops-markers.js');
  const map = fakeMap(13.17);
  const layer = createMapOpsLayer({ map, registry, container: map.container });
  t.after(() => layer.dispose());
  assert.equal(layer.update(), true, 'site zoom activates the layer');
  assert.ok(writes.length > 0, 'first paint writes transforms');
  assert.equal(layer.active(), true);

  resetWrites();
  for (let i = 0; i < 60; i += 1) layer.update();
  assert.equal(writes.length, 0, `unchanged frames must not touch the DOM (${writes.slice(0, 6).join(',')})`);
  assert.equal(layoutReads.rect, 0, 'no getBoundingClientRect inside the loop');

  // Real motion still repaints exactly once per changed marker.
  map.move(7, -5);
  resetWrites();
  layer.update();
  const facilityPaints = writes.filter((w) => w === 'style.transform').length;
  assert.equal(facilityPaints, 4 + 3, 'four facilities + three crews repaint once each');
  assert.equal(layoutReads.rect, 0, 'pan repaint still reads no layout');

});

test('map ops layer: crew states are sampled on a cadence, not per frame', async (t) => {
  const { createMapOpsLayer } = await import('../src/map/ops-markers.js');
  const map = fakeMap(13.17);
  const layer = createMapOpsLayer({ map, registry, container: map.container });
  t.after(() => layer.dispose());
  layer.update();

  const first = layer.crewStates();
  layer.update();
  layer.update();
  assert.equal(layer.crewStates(), first, 'same second: the route walk is not re-run');

  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 3000;
    layer.update();
    assert.notEqual(layer.crewStates(), first, 'past the 250 ms cadence states refresh');
  } finally {
    Date.now = realNow;
  }

});

test('map ops layer: inert + hidden below OPS_MIN_ZOOM, resumes at the site', async (t) => {
  const { createMapOpsLayer, OPS_MIN_ZOOM } = await import('../src/map/ops-markers.js');
  assert.equal(OPS_MIN_ZOOM, 12.8, 'gate sits at z12.8');

  const map = fakeMap(5.2); // country
  const layer = createMapOpsLayer({ map, registry, container: map.container });
  t.after(() => layer.dispose());
  const layerEl = findAll(map.container, byTestId('ops-map-layer'))[0];
  assert.ok(layerEl, 'layer mounted');
  assert.equal(layer.active(), false, 'country zoom is inactive');
  assert.equal(layerEl.hidden, true, 'markers hidden outside the site band');
  assert.equal(layer.crewStates().length, 0, 'no crew state work below the band');

  resetWrites();
  for (let i = 0; i < 30; i += 1) {
    assert.equal(layer.update(), false, 'update() is a no-op below the band');
  }
  assert.equal(writes.length, 0, `country scroll mutates nothing (${writes.slice(0, 6).join(',')})`);
  assert.equal(layoutReads.rect, 0, 'no layout read below the band');

  // Site settle: the fitted camera crosses the gate and markers come back.
  map.setZoom(13.17);
  assert.equal(layer.update(), true, 'site settle resumes the layer');
  assert.equal(layerEl.hidden, false, 'markers are visible again');
  assert.equal(layer.crewStates().length, 3, 'three crews animate at the site');
  const stats = layer.stats();
  assert.equal(stats.visibleFacilities, 4, 'four facilities painted');
  assert.equal(stats.visibleWorkOrders, 0, 'zero WO diamonds by default');
  assert.equal(stats.visibleCrews, 3, 'three crews painted');

  // WO selection still paints exactly one diamond, then hides again.
  const wo = WORK_ORDERS[0];
  layer.select({ asset: wo.assetKey, wo: wo.id });
  assert.equal(layer.stats().visibleWorkOrders, 1, 'selecting a WO paints one diamond');
  layer.select({ asset: null, wo: null });
  assert.equal(layer.stats().visibleWorkOrders, 0, 'deselect hides it');

  // Leaving the site band goes inert again (no writes once suspended).
  map.setZoom(6.85);
  layer.update();
  assert.equal(layerEl.hidden, true, 'recede hides the layer');
  resetWrites();
  for (let i = 0; i < 20; i += 1) layer.update();
  assert.equal(writes.length, 0, 'post-recede frames are silent');

});

test('map ops layer: marker clicks still resolve the readout and shape', async (t) => {
  const { createMapOpsLayer } = await import('../src/map/ops-markers.js');
  const map = fakeMap(13.17);
  const layer = createMapOpsLayer({ map, registry, container: map.container });
  t.after(() => layer.dispose());
  layer.update();
  const facilities = findAll(map.container, byTestId('ops-map-marker'));
  assert.equal(facilities.length, 4);
  const target = facilities[1];
  assert.equal(target.dispatch('click'), true, 'facility marker has a click handler');
  const shown = layer.stats();
  assert.equal(shown.selected.asset, target.dataset.key, 'click selects the facility');
  assert.equal(shown.readout, true, 'readout opens');
});

/* ------------------------------- twin layer ------------------------------ */

function twinHarness({ parentZoom = null } = {}) {
  const container = instrument(new FakeEl('div'));
  const camera = new THREE.PerspectiveCamera(36.87, 1440 / 900, 1, 50000);
  camera.position.set(0, 26000, 0.03);
  camera.lookAt(0, -10, 0);
  camera.updateMatrixWorld();
  if (parentZoom !== null) {
    globalThis.window = {
      parent: { __mapProbe: { mapZoom: parentZoom } },
      addEventListener: () => {},
      removeEventListener: () => {},
    };
  }
  return { container, camera };
}

test('twin ops layer: repeated frames write nothing and read no layout', async (t) => {
  const { createTwinOpsLayer } = await import('../src/ring2/ops/twin-layer.js');
  const { container, camera } = twinHarness();
  const layer = createTwinOpsLayer({ container, camera, registry, yAt: () => 100 });
  t.after(() => layer.dispose());
  t.after(() => layer.dispose());
  layer.setActive(true);
  assert.equal(layer.update(), true);
  assert.ok(writes.length > 0, 'first frame paints');

  resetWrites();
  for (let i = 0; i < 60; i += 1) layer.update();
  assert.equal(writes.length, 0, `static frames are silent (${writes.slice(0, 8).join(',')})`);
  assert.equal(layoutReads.rect, 0, 'no getBoundingClientRect in the frame loop');

  // Ground height is sampled once per facility, not per frame.
});

test('twin ops layer: crew cadence + WO selection stays one diamond', async (t) => {
  const { createTwinOpsLayer } = await import('../src/ring2/ops/twin-layer.js');
  const { container, camera } = twinHarness();
  const layer = createTwinOpsLayer({ container, camera, registry, yAt: () => 100 });
  t.after(() => layer.dispose());
  t.after(() => layer.dispose());
  layer.setActive(true);
  layer.update();

  const first = layer.crewStates();
  layer.update();
  assert.equal(layer.crewStates(), first, 'states are cached between samples');

  const wo = WORK_ORDERS[0];
  layer.setSelected(wo.assetKey, wo.id);
  const woEls = findAll(container, byTestId('ops-wo-marker'));
  assert.equal(woEls.length, 16, 'all 16 WO markers stay mounted');
  assert.equal(woEls.filter((n) => !n.hidden).length, 1, 'exactly one WO diamond paints');
  layer.setSelected(null, null);
  assert.equal(findAll(container, byTestId('ops-wo-marker')).filter((n) => !n.hidden).length, 0,
    'deselect hides the diamond');
});

test('twin ops layer: default hidden; parent-map zoom is no longer a gate', async (t) => {
  const { createTwinOpsLayer, OPS_SETTLE_MS } = await import('../src/ring2/ops/twin-layer.js');
  assert.equal(OPS_SETTLE_MS, 180, 'settle deadline is 180ms');

  // Embedded in the map page at country zoom: the parent zoom must not matter.
  const { container, camera } = twinHarness({ parentZoom: 5.1 });
  t.after(() => { delete globalThis.window; });
  const layer = createTwinOpsLayer({ container, camera, registry, yAt: () => 100 });
  t.after(() => layer.dispose());
  assert.equal(layer.active(), false, 'default hidden, not auto-active');
  assert.equal(layer.update(), false, 'default update does no ops work');
  assert.equal(layer.el.hidden, true, 'markers hidden at the country parent zoom');
  resetWrites();
  for (let i = 0; i < 30; i += 1) layer.update();
  assert.equal(writes.length, 0, `hidden twin writes nothing (${writes.slice(0, 6).join(',')})`);
  assert.equal(layoutReads.rect, 0, 'no layout read while hidden');

  // OPS forced on: a fixed camera shows immediately at the same country zoom.
  assert.equal(layer.setActive(true), true, 'force on + twin mode');
  assert.equal(layer.update(), true, 'forced layer settles at any parent zoom');
  assert.equal(layer.el.hidden, false, 'markers visible at the country zoom');
  assert.equal(layer.crewStates().length, 3, 'three crews animate once shown');
  assert.equal(layer.stats().visibleFacilities, 4, 'actual-visible stats agree');

  // A camera move parks it again (settle gate, not zoom).
  camera.position.x += 5;
  camera.updateMatrixWorld();
  assert.equal(layer.update(), false, 'moving camera hides the layer');
  assert.equal(layer.el.hidden, true, 'markers hidden during motion');
  assert.equal(layer.stats().visibleCrews, 0, 'actual-visible stats read 0');
});

test('ops layer sources carry no layout reads on the frame path', () => {
  for (const rel of ['../src/map/ops-markers.js', '../src/ring2/ops/twin-layer.js']) {
    const src = readFileSync(new URL(rel, import.meta.url), 'utf8');
    const updateBody = src.slice(src.indexOf('function update('), src.indexOf('function update(') + 900);
    assert.ok(!/getBoundingClientRect/.test(updateBody),
      `${rel}: update() must not read layout`);
    // ONE owner: the map layer imports the gate value from scrolltrigger.js
    // (a4a6a9c) — a local re-declaration is the regression this pins. The
    // twin layer has NO parent-map zoom gate any more: it is default-hidden
    // and settles on the OPS switch + twin mode.
    assert.match(src, rel.includes('twin-layer')
      ? /OPS_SETTLE_MS = 180/
      : /OPS_MIN_ZOOM \} from '\.\/scrolltrigger\.js'/, `${rel}: site gate constant`);
    if (rel.includes('twin-layer')) {
      assert.doesNotMatch(src, /OPS_MIN_ZOOM\s*=/, 'twin ops has no parent-map zoom gate');
    }
    assert.match(src, /CREW_REFRESH_MS = 250/, `${rel}: crew cadence`);
  }
});
