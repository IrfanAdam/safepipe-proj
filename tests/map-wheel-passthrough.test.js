// tests/map-wheel-passthrough.test.js — wheel zoom must pass through the map
// ops marker layer to the MapLibre canvas.
//
// Regression: `.ops-map-markers` is a full-bleed transparent div stacked over
// the country map. With no `pointer-events` declared it took the initial
// `auto`, so every wheel tick over the map was delivered to that empty div
// instead of MapLibre's canvas — native `scrollZoom` (the engine of the
// world<->twin journey) died across the whole map. Hotfix 453fe82 restored the
// passthrough with `pointer-events: none` on the wrapper while each marker
// keeps `pointer-events: auto`.
//
// This suite is static/unit-level (no Playwright, no browser):
//   1. CSS: wrapper transparent to the wheel, markers/crews explicitly hit-
//      testable; no full-bleed ops-layer surface may inherit pointer-events;
//   2. DOM shape: the layer root mounts `.ops-map-markers` as its child and
//      every hit target lives inside it, never on the transparent root;
//   3. behaviour: a marker click still selects and opens the readout;
//   4. the page still constructs MapLibre with `scrollZoom: true` and the
//      layer never adds a wheel handler of its own.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

register('./css-stub-loader.mjs', import.meta.url);

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

// ---- tiny CSS reader -------------------------------------------------------
// ops.css is a flat stylesheet (only @keyframes nests), so stripping the
// keyframes and reading selector{decls} pairs is enough for the layer block.
function parseCss(text) {
  const clean = text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/@keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
  const rules = new Map();
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let hit;
  while ((hit = re.exec(clean))) {
    const selectors = hit[1].split(',').map((s) => s.trim()).filter(Boolean);
    const decls = {};
    for (const part of hit[2].split(';')) {
      const i = part.indexOf(':');
      if (i < 0) continue;
      const prop = part.slice(0, i).trim().toLowerCase();
      const value = part.slice(i + 1).trim().toLowerCase().replace(/\s+/g, ' ');
      if (prop) decls[prop] = value;
    }
    for (const sel of selectors) if (sel.startsWith('.')) rules.set(sel, decls);
  }
  return rules;
}

const css = parseCss(read('../src/ring2/ops/ops.css'));
const layerSrc = read('../src/map/ops-markers.js');
const mainSrc = read('../src/map/main.js');

const rule = (sel) => {
  const found = css.get(sel);
  assert.ok(found, `${sel} rule is missing from ops.css`);
  return found;
};

// ---- 1. CSS contract -------------------------------------------------------
test('map ops wrapper is transparent to the wheel; markers stay clickable', () => {
  const layer = rule('.ops-map-layer');
  const markers = rule('.ops-map-markers');
  const mark = rule('.ops-map-mark');
  const crew = rule('.ops-map-crew');

  assert.equal(layer['pointer-events'], 'none',
    '.ops-map-layer must never intercept map gestures');

  // The hotfix: this wrapper is a full-bleed transparent div over the map.
  assert.equal(markers.position, 'absolute', 'markers wrapper still covers the map');
  assert.equal(markers.inset, '0', 'markers wrapper is still the full-bleed projection surface');
  assert.equal(markers['pointer-events'], 'none',
    '.ops-map-markers must be pointer-events:none or it eats every wheel tick (hotfix 453fe82)');

  // Interactive descendants opt back in explicitly.
  assert.equal(mark['pointer-events'], 'auto', '.ops-map-mark must receive clicks');
  assert.equal(crew['pointer-events'], 'auto', '.ops-map-crew must receive clicks');
  assert.equal(mark.cursor, 'pointer', 'markers advertise the click affordance');
});

test('no full-bleed ops layer surface inherits pointer-events:auto', () => {
  const fullBleed = [...css].filter(([sel, decls]) => (
    /^\.ops-map-[a-z0-9-]+$/i.test(sel)
    && (decls.inset === '0' || (decls.width === '100%' && decls.height === '100%'))
  ));

  assert.ok(fullBleed.length >= 2, `expected the layer surfaces, got ${fullBleed.map(([s]) => s).join(', ')}`);
  for (const [sel, decls] of fullBleed) {
    // An implicit `auto` on a full-screen transparent node is the bug: it
    // silently swallows wheel/pointer input before MapLibre's canvas sees it.
    assert.ok('pointer-events' in decls,
      `${sel} is full-bleed but never declares pointer-events — implicit auto steals the wheel`);
    assert.equal(decls['pointer-events'], 'none',
      `${sel} is a full-bleed overlay: it must pass gestures through to the map`);
  }

  // Nothing in the layer may force the passthrough back on with !important.
  assert.doesNotMatch(read('../src/ring2/ops/ops.css'),
    /pointer-events\s*:\s*auto\s*!important/i,
    'no !important override may re-capture the wheel');
});

// ---- 2. layer composition --------------------------------------------------
test('layer root mounts .ops-map-markers as its child; markers live inside it', () => {
  assert.match(layerSrc, /const layer = el\('div', 'ops-map-layer'\)/,
    'the root carries the transparent .ops-map-layer');
  assert.match(layerSrc, /const markersEl = el\('div', 'ops-map-markers'\)/,
    'the marker wrapper is its own .ops-map-markers node');
  assert.match(layerSrc, /layer\.appendChild\(markersEl\)/,
    'the root contains the markers wrapper as a child');
  assert.equal(layerSrc.match(/markersEl\.appendChild\(btn\)/g)?.length, 3,
    'facility, WO and crew buttons are all appended to the wrapper, not the root');
  assert.doesNotMatch(layerSrc, /layer\.appendChild\(btn\)/,
    'no hit target is mounted straight onto the full-bleed root');

  // The wrapper is styled only by ops.css — never re-enabled inline.
  assert.doesNotMatch(layerSrc, /markersEl\.style\.pointerEvents\s*=\s*['"]auto['"]/,
    'the wrapper must not switch pointer-events back on at runtime');
  assert.doesNotMatch(layerSrc, /layer\.style\.pointerEvents\s*=\s*['"]auto['"]/,
    'the root must not switch pointer-events back on at runtime');
});

// ---- 3. map page still owns native scroll zoom ----------------------------
test('map page enables native scrollZoom; the ops layer adds no wheel handler', () => {
  assert.match(mainSrc, /scrollZoom:\s*true/,
    'MapLibre boots with native wheel zoom enabled');
  assert.doesNotMatch(mainSrc, /scrollZoom:\s*false/,
    'no boot path may disable scroll zoom');
  assert.match(mainSrc, /map\.scrollZoom\.enable\(\)/,
    'the readiness lane re-asserts scroll zoom after boot');
  assert.match(mainSrc, /createMapOpsLayer\(\{/, 'the map page still mounts the ops layer');

  // If the layer ever owns the wheel, the passthrough contract is void.
  // (Comments may DESCRIBE the gesture window; code may not listen for it.)
  const layerCode = layerSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  assert.doesNotMatch(layerCode, /addEventListener\(\s*['"]wheel/i, 'the ops marker layer never listens for wheel events');
  assert.doesNotMatch(layerCode, /['"]wheel['"]/i, 'no wheel event name in the layer code');
  assert.doesNotMatch(layerSrc, /preventDefault\(\)[\s\S]{0,120}(wheel|scroll)/i,
    'the layer never cancels a scroll gesture');
});

// ---- 4. runtime: marker clicks still land ---------------------------------
class FakeNode {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.dataset = {};
    this.attributes = {};
    this.listeners = {};
    this.className = '';
    this.textContent = '';
    this.hidden = false;
    this.disabled = false;
    this.style = {
      setProperty(name, value) { this[name] = value; },
    };
  }

  appendChild(node) {
    node.parentNode = this;
    this.children.push(node);
    return node;
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === 'class') this.className = String(value);
  }

  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }

  removeEventListener(type, fn) {
    const list = this.listeners[type];
    if (list) this.listeners[type] = list.filter((f) => f !== fn);
  }

  getContext() { return null; }

  getBoundingClientRect() { return { left: 0, top: 0, width: 1440, height: 900 }; }

  remove() {
    const list = this.parentNode?.children;
    if (!list) return;
    const i = list.indexOf(this);
    if (i >= 0) list.splice(i, 1);
  }
}

const flatten = (node, out = []) => {
  for (const child of node.children) {
    out.push(child);
    flatten(child, out);
  }
  return out;
};

test('ops layer exposes marker clicks through the transparent wrapper', async () => {
  globalThis.document = {
    activeElement: null,
    createElement: (tag) => new FakeNode(tag),
    getElementById: () => null,
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.getComputedStyle ??= () => ({ getPropertyValue: () => '' });

  const container = new FakeNode('div');
  const map = {
    getContainer: () => container,
    project: () => ({ x: 0, y: 0 }),
    on() {},
    off() {},
    jumpTo() {},
  };

  const { buildRegistry } = await import('../src/ring2/assets/registry.js');
  const payload = JSON.parse(read('../public/data/sangachal-assets.json'));
  const registry = buildRegistry(payload.records);
  const { createMapOpsLayer } = await import('../src/map/ops-markers.js');
  const layer = createMapOpsLayer({ map, registry, container });

  const nodes = flatten(container);
  const markersEl = nodes.find((n) => n.className === 'ops-map-markers');
  assert.ok(markersEl, 'the mounted layer exposes a .ops-map-markers child');
  assert.equal(markersEl.parentNode, layer.el, 'the wrapper sits directly under the ops layer root');
  assert.equal(markersEl.listeners.click, undefined,
    'the full-bleed wrapper carries no click handler of its own');

  const markers = nodes.filter((n) => n.className.split(/\s+/).includes('ops-map-mark'));
  assert.ok(markers.length >= 4, `expected facility markers, got ${markers.length}`);
  assert.equal(markersEl.children.length, markers.length + 3,
    'every marker and crew dot is mounted inside the wrapper');

  const facility = markers[0];
  assert.ok(facility.listeners.click?.length, 'a facility marker exposes a click listener');
  let prevented = false;
  for (const fn of facility.listeners.click) {
    fn({ preventDefault() { prevented = true; }, stopPropagation() {} });
  }
  assert.equal(prevented, true, 'marker clicks cancel the map click, not the wheel');
  assert.equal(layer.stats().selected.asset, facility.dataset.key,
    'a marker click still reaches select()');
  assert.equal(layer.readout.hidden, false, 'the readout opens for the selected marker');

  layer.dispose();
  assert.equal(container.children.length, 0, 'dispose removes the layer and readout');
  delete globalThis.document;
});
