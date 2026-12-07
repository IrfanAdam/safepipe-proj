// tests/map-wheel-speed.test.js — wheel zoom must be responsive AND smooth.
//
// History: MapLibre's stock rates (wheel 1/450, trackpad 1/100) are tuned for
// country travel, so at the ops site (~z13.17) one 100px notch moved ~0.17
// zoom and the site read as "extremely slow". The first fix raised the rates
// to 1/150 + 1/50 but left the in-band takeover writing `easeTo({duration:0})`
// per event, so one notch jumped 0.67 zoom on a single frame — the owner's
// "stepped, not smooth" read. The shipped law keeps the responsive gain and
// removes the jump:
//   - native wheel rate 1/240 (~0.27 zoom per 100px notch through MapLibre's
//     sigmoid), trackpad 1/70;
//   - the takeover caps ONE event at TAKEOVER_STEP_MAX and glides it over
//     TAKEOVER_EASE_MS (150-200ms), matching MapLibre's own 200ms wheel ease;
//   - no duration-0 camera write exists in the wheel lane.
//
// Static/unit level (no browser): the source contract plus the sigmoid math
// MapLibre applies to a tick.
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

const takeover = (() => {
  const at = mainSrc.indexOf('function installBandTakeover()');
  assert.ok(at !== -1, 'the band takeover exists');
  return mainSrc.slice(at, mainSrc.indexOf('/** Owner wheel preference', at));
})();

test('wheel feel: native rates are 1/240 wheel and 1/70 trackpad', () => {
  assert.equal(constant('WHEEL_ZOOM_RATE'), 1 / 240);
  assert.equal(constant('TRACK_ZOOM_RATE'), 1 / 70);
});

test('wheel feel: map.scrollZoom receives both explicit rates', () => {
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

test('wheel feel: the takeover mirrors the native constants, not literals', () => {
  const body = takeover.slice(0, takeover.indexOf('const onWheel'));
  assert.match(body, /const WHEEL_RATE = WHEEL_ZOOM_RATE;/, 'takeover wheel rate must mirror native');
  assert.match(body, /const TRACK_RATE = TRACK_ZOOM_RATE;/, 'takeover trackpad rate must mirror native');
  assert.doesNotMatch(body, /1 \/ 450|1 \/ 100|1 \/ 150|1 \/ 50/, 'no stale rate literal in the takeover');
});

test('wheel feel: one event is capped, so no notch can jump the camera', () => {
  const max = constant('TAKEOVER_STEP_MAX');
  assert.ok(max > 0.15 && max <= 0.3, `cap should sit near a quarter zoom, got ${max}`);
  assert.match(takeover, /let request = dy \* rate;/, 'the raw request is computed once');
  assert.match(takeover, /if \(request > TAKEOVER_STEP_MAX\) request = TAKEOVER_STEP_MAX;/, 'upward cap');
  assert.match(takeover, /if \(request < -TAKEOVER_STEP_MAX\) request = -TAKEOVER_STEP_MAX;/, 'downward cap');
  // 100px * 1/240 = 0.4167 raw -> 0.25 shipped: the responsive gain survives,
  // the 0.67 seam jump (100px * 1/150) is gone.
  const raw = 100 * (1 / 240);
  assert.ok(raw > max, 'a wheel notch still asks for more than the cap');
  assert.equal(Math.min(raw, max), max, 'and is clamped to the cap');
  assert.ok(max < 13.17 - 11.5, 'one capped notch still cannot skip the handoff band');
});

test('wheel feel: the takeover eases, never writes duration 0', () => {
  const ease = constant('TAKEOVER_EASE_MS');
  assert.ok(ease >= 150 && ease <= 200, `glide should be 150-200ms, got ${ease}`);
  assert.match(takeover, /duration: TAKEOVER_EASE_MS,/, 'the camera glides over the shared ease');
  const code = takeover.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/duration:\s*0\b/.test(code), 'no duration-0 camera write survives in the wheel lane');
  assert.ok(code.includes('mapRef.easeTo(opts)'), 'one camera write per event');
});

test('wheel feel: native one-notch size matches the owner target (~0.25)', () => {
  const before = zoomDeltaFor(100, 1 / 450); // MapLibre default
  const after = zoomDeltaFor(100, 1 / 240); // shipped native
  const trackBefore = zoomDeltaFor(10, 1 / 100);
  const trackAfter = zoomDeltaFor(10, 1 / 70);

  assert.ok(after > before * 1.4, `one notch ${after.toFixed(3)} must beat the ${before.toFixed(3)} default`);
  assert.ok(after > 0.2 && after < 0.32, `one notch ~0.27 zoom, got ${after.toFixed(3)}`);
  assert.ok(trackAfter > trackBefore, `a 10px trackpad step ${trackAfter.toFixed(3)} must beat ${trackBefore.toFixed(3)}`);
  assert.ok(trackAfter < 0.14, 'trackpad steps stay small (they arrive in bursts)');
});

test('wheel feel: the probe records every takeover step for the harness', () => {
  assert.match(mainSrc, /wheelTrace: \[\]/, 'the probe exposes a wheel trace');
  assert.match(takeover, /window\.__mapProbe\.wheelTrace/, 'the takeover appends to it');
  assert.match(takeover, /while \(trace\.length > 200\) trace\.shift\(\)/, 'the trace is bounded');
});
