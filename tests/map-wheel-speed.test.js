// tests/map-wheel-speed.test.js — wheel zoom must be responsive at site scale
// WITHOUT ever reading as a jump.
//
// History: MapLibre's stock rates (wheel 1/450, trackpad 1/100) moved ~0.17
// zoom per 100px notch — the site read as "extremely slow". The first fix
// raised them to 1/150 + 1/50, which bought speed at the cost of a 0.40
// notch and a measured single-frame 0.6667 step at the z11.8 handoff.
//
// Owner rev 2026-12-07: 1/240 wheel + 1/70 trackpad AND a hard per-notch cap
// (WHEEL_STEP_CAP = 0.25) shared by every camera lane, with the takeover
// easing the remaining distance over ~150-200ms of frames. Speed stays
// responsive; no notch can skip a band or cut the handoff.
//
// Static/unit level (no browser): the source contract plus the sigmoid math
// MapLibre applies to a tick, so a regression fails here before someone has
// to spin a wheel at z13.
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

test('wheel speed: explicit native rates are 1/240 and 1/70', () => {
  assert.equal(constant('WHEEL_ZOOM_RATE'), 1 / 240);
  assert.equal(constant('TRACK_ZOOM_RATE'), 1 / 70);
  assert.equal(constant('WHEEL_STEP_CAP'), 0.25);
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

test('wheel speed: one notch is capped at 0.25 and cannot skip the site band', () => {
  const cap = constant('WHEEL_STEP_CAP');
  const before = zoomDeltaFor(100, 1 / 450); // MapLibre default
  const raw = zoomDeltaFor(100, 1 / 240);    // shipped rate
  const notch = Math.min(cap, raw);          // per-notch cap every lane applies
  const track = zoomDeltaFor(10, 1 / 70);

  assert.ok(raw > before * 1.4, `one notch ${raw.toFixed(3)} must beat the ${before.toFixed(3)} default`);
  assert.ok(raw > cap, `the raw notch (${raw.toFixed(3)}) must sit above the cap so the cap is real`);
  assert.equal(notch, cap, 'a 100px notch lands exactly on the 0.25 ceiling');
  assert.ok(track > 0.07 && track < 0.15, `a 10px trackpad step is a small fraction, got ${track.toFixed(3)}`);
  // The site ceiling is z14 and the handoff seam is z11.5 (Z_HANDOFF). A
  // capped notch can never jump the 2.5-level band in a single tick.
  assert.ok(notch < 14 - 13.17, 'one notch must not skip past the z14 ops ceiling');
  assert.ok(notch < 11.5 - 9.0, 'one notch must not skip the iso band');
});
