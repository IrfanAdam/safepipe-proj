// tests/map-wheel-speed.test.js — wheel zoom must be responsive at site scale.
//
// Regression: MapLibre's stock rates (wheel 1/450, trackpad 1/100) are tuned
// for country travel. At the ops site (~z13.17, `?ops=1`) the band takeover
// hands scroll back to native (`z > Z_HANDOFF + 0.5`), so one 100px notch
// moved only ~0.17 zoom while the +/- buttons moved ~0.83 — the site read as
// "extremely slow". main.js now sets explicit rates (1/150 wheel, 1/50
// trackpad) on `map.scrollZoom` and the band takeover mirrors the same
// constants, so speed does not change at the journey seam.
//
// Static/unit level (no browser): the source contract plus the sigmoid math
// MapLibre applies to a tick, so a regression to the 1/450 default fails here
// before someone has to spin a wheel at z13.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const mainSrc = readFileSync(new URL('../src/map/main.js', import.meta.url), 'utf8');

// MapLibre's own scroll handler (scroll_zoom.ts): sigmoid on |delta * rate|,
// capped at maxScalePerFrame = 2, then log2 to zoom units.
const MAX_SCALE_PER_FRAME = 2;
const zoomDeltaFor = (delta, rate) => {
  const scale = MAX_SCALE_PER_FRAME / (1 + Math.exp(-Math.abs(delta * rate)));
  return Math.abs(Math.log2(scale));
};

const constant = (name) => {
  const m = mainSrc.match(new RegExp(`const ${name} = ([^;]+);`));
  assert.ok(m, `${name} is missing from src/map/main.js`);
  return Number(eval(m[1])); // eslint-disable-line no-eval
};

test('wheel speed: explicit native rates are 1/150 and 1/50', () => {
  assert.equal(constant('WHEEL_ZOOM_RATE'), 1 / 150);
  assert.equal(constant('TRACK_ZOOM_RATE'), 1 / 50);
});

test('wheel speed: map.scrollZoom receives both explicit rates', () => {
  const wheel = mainSrc.match(/setWheelZoomRate\(([^)]*)\)/);
  const track = mainSrc.match(/setZoomRate\(([^)]*)\)/);
  assert.ok(wheel, 'setWheelZoomRate is never called — native wheel stays at 1/450');
  assert.ok(track, 'setZoomRate is never called — native trackpad stays at 1/100');
  assert.equal(wheel[1].trim(), 'WHEEL_ZOOM_RATE', 'wheel rate must use the shared constant');
  assert.equal(track[1].trim(), 'TRACK_ZOOM_RATE', 'trackpad rate must use the shared constant');

  // The setters must land after the enabled-state re-assert and be individually
  // guarded (best-effort), never one throw that aborts boot.
  const enableAt = mainSrc.indexOf('if (map.scrollZoom) map.scrollZoom.enable();');
  assert.ok(enableAt > 0, 'scrollZoom.enable() anchor is missing');
  assert.ok(mainSrc.indexOf('setWheelZoomRate') > enableAt, 'rates must be set after enable()');
  assert.match(mainSrc, /typeof map\.scrollZoom\.setWheelZoomRate === 'function'/);
  assert.match(mainSrc, /typeof map\.scrollZoom\.setZoomRate === 'function'/);
});

test('wheel speed: band takeover mirrors the native constants, not literals', () => {
  const band = mainSrc.slice(mainSrc.indexOf('function installBandTakeover()'));
  const body = band.slice(0, band.indexOf('const onWheel'));
  assert.match(body, /const WHEEL_RATE = WHEEL_ZOOM_RATE;/, 'takeover wheel rate must mirror native');
  assert.match(body, /const TRACK_RATE = TRACK_ZOOM_RATE;/, 'takeover trackpad rate must mirror native');
  assert.doesNotMatch(body, /1 \/ 450|1 \/ 100/, 'stale MapLibre default literal in the takeover');
});

test('wheel speed: one notch is materially faster but cannot skip the site band', () => {
  const before = zoomDeltaFor(100, 1 / 450); // MapLibre default
  const after = zoomDeltaFor(100, 1 / 150); // shipped
  const trackBefore = zoomDeltaFor(10, 1 / 100);
  const trackAfter = zoomDeltaFor(10, 1 / 50);

  assert.ok(after > before * 2, `one notch ${after.toFixed(3)} must be >2x the ${before.toFixed(3)} default`);
  assert.ok(after > 0.3 && after < 0.5, `one notch ~0.40 zoom, got ${after.toFixed(3)}`);
  assert.ok(trackAfter > trackBefore * 1.8,
    `a 10px trackpad step ${trackAfter.toFixed(3)} must be ~2x the ${trackBefore.toFixed(3)} default`);
  // The site ceiling is z14 and the handoff seam is z11.5 (Z_HANDOFF). One
  // notch at 0.40 can never jump the 2.5-level band in a single tick.
  assert.ok(after < 14 - 13.17, 'one notch must not skip past the z14 ops ceiling');
});
