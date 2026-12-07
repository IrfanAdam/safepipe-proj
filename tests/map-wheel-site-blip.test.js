// tests/map-wheel-site-blip.test.js — a wheel over the centre SANGACHAL blip
// must zoom the site map (up = out), and a wheel over a HUD/panel must never.
//
// Root cause (verified 2026-12-08): #map-pins is appended to #app as a SIBLING
// of #map. A wheel whose target is the central span.map-pin__dot bubbles
// #map-pins -> #app and never reaches .maplibregl-canvas-container, where
// MapLibre's scrollZoom listens. The site pass-through in installWheelFlip
// returned for every target above Z_HANDOFF+0.5, so the tick was dropped:
// 0 camera writes, wheel dead over the blip while +/- kept working.
//
// Contract pinned here:
//   1. At z > Z_HANDOFF+0.5 the canvas target stays native (no preventDefault,
//      no clone) — bare-canvas zoom is MapLibre's own lane.
//   2. A #map-pins target falls through to the SAME sign-flipped clone, at the
//      same cursor anchor, so siblings get the only delivery path.
//   3. Any other HUD/panel/input target returns untouched — never hijacked.
//   4. No per-tick heavy work leaks into the decision branch.
//
// The live browser proof (zoom deltas, ±0.25 ops notch, pageErrors 0) lives in
// tests/map-wheel-site-blip.browser.test.js (MAP_BROWSER=1, local dev server).
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const mainSrc = readFileSync(new URL('../src/map/main.js', import.meta.url), 'utf8');

const between = (start, end) => {
  const a = mainSrc.indexOf(start);
  assert.ok(a !== -1, `${start} is missing from src/map/main.js`);
  const b = mainSrc.indexOf(end, a + start.length);
  assert.ok(b > a, `${end} is missing after ${start}`);
  return mainSrc.slice(a, b);
};

const flip = between('function installWheelFlip(', 'function installAnchorGuard');
const siteAt = flip.indexOf('zNow > Z_HANDOFF + 0.5');
const branchEnd = flip.indexOf('// GESTURE CACHE', siteAt);
const site = flip.slice(siteAt, branchEnd);

test('site branch: canvas targets are left to native scrollZoom', () => {
  assert.ok(siteAt > 0, 'the site branch exists');
  assert.ok(site.includes('laneEl.contains(t)'),
    'the canvas container is tested against the event target');
  assert.match(site, /if \(inLane\) return;/, 'canvas targets return to native (no flip)');
  assert.doesNotMatch(site, /e\.preventDefault\(\)/, 'the canvas path must not preventDefault');
  assert.doesNotMatch(site, /dispatchEvent/, 'the canvas path must not replay a clone');
});

test('site branch: the sibling #map-pins blip falls through to the flip clone', () => {
  assert.ok(site.includes("document.getElementById('map-pins')"),
    'the pin overlay is recognized by id');
  assert.ok(site.includes('pins.contains(t)'), 'target containment is tested against the pin layer');
  assert.match(site, /if \(!inPins\) return;/, 'only pin targets continue; everything else bails');
  assert.ok(!/if \(inPins\) return/.test(site), 'pin targets must NOT bail out of the flip');

  // The clone itself is the shared below-handoff path, sign-flipped, anchored
  // at the same cursor point the event carried.
  const clone = flip.slice(branchEnd);
  assert.match(clone, /deltaY:\s*flipWheelDelta\(dy\)/, 'the replay is sign-flipped (up = out)');
  assert.match(clone, /clientX:\s*px == null \? e\.clientX : px/,
    'the replay keeps the cursor anchor');
  assert.match(clone, /clientY:\s*py == null \? e\.clientY : py/,
    'the replay keeps the cursor anchor on Y');
  assert.match(clone, /e\.preventDefault\(\);\s*e\.stopPropagation\(\);\s*laneEl\.dispatchEvent\(clone\);/,
    'the original is stopped before the clone is dispatched to the canvas lane');
});

test('site branch: HUD/panel/input targets are never hijacked', () => {
  assert.match(site, /if \(!inPins\) return;/,
    'a target outside #map-pins (and not the canvas) returns without preventDefault/clone');
  const beforeBail = site.slice(0, site.indexOf('if (!inPins) return;'));
  assert.doesNotMatch(beforeBail, /e\.preventDefault\(\)/, 'nothing above the bail-out hijacks the wheel');
  assert.ok(site.indexOf('if (inLane) return;') < site.indexOf('if (!inPins) return;'),
    'canvas is classified before the pin/panel split');
});

test('site branch: no heavy work in the wheel decision', () => {
  for (const banned of ['fetch(', 'loadRegistry', 'positionDomPins', 'createMapOpsLayer',
    'prewarmThenReveal', 'earlyBootTwin', 'iframe', 'getBoundingClientRect']) {
    assert.ok(!site.includes(banned), `the site wheel branch must not call ${banned}`);
  }
  // Guarded once at entry: an already-handled tick (another lane's
  // preventDefault, or the replay clone) is never double-processed.
  assert.ok(flip.includes('if (e.__zoomFlipped || e.defaultPrevented) return;'),
    'the flip lane skips ticks another lane already claimed');
});

test('wheel rates and notch cap are unchanged', () => {
  assert.match(mainSrc, /const WHEEL_ZOOM_RATE = 1 \/ 240;/);
  assert.match(mainSrc, /const TRACK_ZOOM_RATE = 1 \/ 70;/);
  assert.match(mainSrc, /const WHEEL_STEP_CAP = 0\.25;/);
  assert.match(mainSrc, /WHEEL_LERP_RATE/, 'the eased per-frame writer still exists');
  assert.ok(!/const WHEEL_ZOOM_RATE = 1 \/ (?!240)/.test(mainSrc));
});
