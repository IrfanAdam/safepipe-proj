// tests/map-wheel-hotpath.test.js — the wheel/zoom hot path is CAMERA-ONLY.
//
// Owner rule (2026-12-07): the scroll listener does only the camera
// transition. All detail — proximity re-projection, centre-settle, tile/DEM
// warm, precache ladders, registry/asset fetches, iframe boot, road-graph
// work, ops marker layout, crew animation — waits for DETAIL_SETTLE_MS
// (180-220ms) of no wheel (or a real scrollend/zoomend) and then runs inside
// requestIdleCallback. Ops vectors/crews only activate at the SETTLED site
// (moveend + zoom >= OPS_MIN_ZOOM), never on a tick.
//
// Static source-contract tests: they fail if a fetch, iframe boot, graph or
// marker-layout call leaks back into the per-tick listener.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { OPS_MIN_ZOOM } from '../src/map/scrolltrigger.js';

const src = readFileSync(new URL('../src/map/main.js', import.meta.url), 'utf8');

const between = (startMarker, endMarker, label) => {
  const a = src.indexOf(startMarker);
  assert.ok(a !== -1, `${label}: start marker missing`);
  const b = src.indexOf(endMarker, a + startMarker.length);
  assert.ok(b > a, `${label}: end marker missing`);
  return src.slice(a, b);
};

const wheel = between('function installBandTakeover()', 'function installWheelFlip(', 'wheel lane');
const onWheel = between('const onWheel = (e) => {', "window.addEventListener('wheel', onWheel", 'onWheel body');
const gesture = between('function beginWheelGesture(', 'function flushWheelFrame(', 'gesture cache');
const frame = between('function flushWheelFrame(', 'function installBandTakeover(', 'per-frame writer');
const settle = between('function scrollBurstActive(', 'let opsRegistryPromise', 'settle stage');
const ops = between('function activateOpsAtSite(', 'function runSettledDetail(', 'ops gate');
const driver = between('function onNativeZoomStep(', 'function boot(', 'zoom driver');

const numConstant = (name) => {
  const m = src.match(new RegExp(`const ${name} = ([^;]+);`));
  assert.ok(m, `${name} missing`);
  return Number(eval(m[1])); // eslint-disable-line no-eval
};

test('wheel tick does no fetch, iframe, graph or marker-layout work', () => {
  assert.ok(!/\bfetch\s*\(/.test(wheel), 'the wheel lane must never fetch');
  for (const banned of [
    'earlyBootTwin', 'prewarmThenReveal', 'flyToSectorThenTwin',
    'openTwin(', 'loadRegistry', 'createMapOpsLayer', 'ensureRoadGraph',
    'prefetchSatTiles', 'prefetchDemTiles', 'warmSatLadder', 'warmDemLadder',
    'warmOutboundLevel', 'trackAndPrecache', 'holdVectorWarm',
    'progressiveRetarget', 'positionDomPins', 'mapOpsLayer',
  ]) {
    assert.ok(!wheel.includes(banned), `wheel lane still calls ${banned}`);
  }
});

test('per-tick handler computes only the target zoom', () => {
  assert.ok(onWheel.includes('wheelGoalZoom'), 'dedicated the goal zoom to the frame writer');
  assert.ok(onWheel.includes('requestAnimationFrame(flushWheelFrame)'), 'one camera write per frame');
  for (const heavy of [
    'proximityInfo(', 'getBoundingClientRect', 'unproject(',
    'centerSettleTargetFor', 'applyCenterSettle', 'noteCenterArm',
    'noteDiveFrame', 'mapRef.easeTo',
  ]) {
    assert.ok(!onWheel.includes(heavy), `per-tick onWheel must not call ${heavy}`);
  }
  // The expensive reads live in the once-per-burst gesture cache.
  for (const once of ['getBoundingClientRect', 'unproject(', 'proximityInfo(', 'noteDiveFrame', 'stallSwallowForward']) {
    assert.ok(gesture.includes(once), `gesture cache should pay ${once} once per burst`);
  }
});

test('per-notch zoom is capped and the handoff is eased, never a cut', () => {
  assert.equal(numConstant('WHEEL_STEP_CAP'), 0.25);
  assert.ok(onWheel.includes('WHEEL_STEP_CAP'), 'the tick clamps its step');
  assert.ok(onWheel.includes('getMaxZoom'), 'the accumulated goal is still clamped to the map bounds');
  assert.ok(frame.includes('WHEEL_LERP_RATE'), 'the frame writer eases the remaining distance');
  assert.ok(frame.includes('WHEEL_LERP_MAX_STEP'), 'a per-frame ceiling prevents big steps');
  assert.equal((frame.match(/mapRef\.easeTo\(opts\)/g) || []).length, 1, 'exactly one camera write per frame');
  assert.ok(frame.includes('target >= Z_CENTER'), 'z14/handoff laws stay in the writer');
});

test('detail is debounced 180-220ms and runs on idle', () => {
  const ms = numConstant('DETAIL_SETTLE_MS');
  assert.ok(ms >= 180 && ms <= 220, `settle window must be 180-220ms, got ${ms}`);
  assert.ok(settle.includes('setTimeout('), 'the settle clock is a timer');
  assert.ok(settle.includes('DETAIL_SETTLE_MS'), 'the timer uses the shared constant');
  assert.ok(settle.includes('if (scrollBurstActive()) { armDetailSettle(); return; }'), 'still-scrolling re-arms instead of firing');
  assert.ok(settle.includes('requestIdleCallback'), 'detail runs inside requestIdleCallback');
  assert.ok(settle.includes('function onScrollSettle('), 'one shared onScrollSettle hook');
  assert.ok(src.includes("window.addEventListener('scrollend'"), 'scrollend also settles');
  assert.ok(src.includes("map.on('zoomend', () => { if (!scrollBurstActive()) runDetailIdle('zoomend'); })"), 'zoomend is a settle signal');
  assert.ok(src.includes("map.on('moveend', () => { if (!scrollBurstActive()) runDetailIdle('moveend'); })"), 'moveend is a settle signal');
});

test('detail body owns the warm/boot work, not the tick', () => {
  const detail = between('function runSettledDetail(', 'onScrollSettle((reason)', 'detail pass');
  for (const owned of ['noteZoomDirection', 'trackAndPrecache', 'holdVectorWarm', 'earlyBootTwin', 'prefetchSatTiles']) {
    assert.ok(detail.includes(owned), `settle detail should own ${owned}`);
  }
});

test('ops activation is gated on the settled site, never on scroll', () => {
  // One owner: the ops gate constant lives in scrolltrigger.js and is
  // imported by main.js (the lane's local duplicate must never come back).
  assert.equal(OPS_MIN_ZOOM, 12.8);
  assert.ok(ops.includes('z >= OPS_MIN_ZOOM'), 'the gate reads the settled zoom');
  // The registry fetch lives in the LAZY loader (dynamic import), never in
  // the gate body: a country-frame boot carries no ops/registry module.
  assert.ok(ops.includes('ensureMapOpsLayer()'), 'the gate mounts through the lazy loader');
  assert.ok(src.includes('registryMod.loadRegistry()'), 'registry fetch happens only inside the lazy loader');
  assert.equal((src.match(/createMapOpsLayer\(/g) || []).length, 1, 'ops layer is constructed in exactly one place');
  assert.ok(!wheel.includes('activateOpsAtSite'), 'a wheel tick cannot activate ops');
  const detail = between('function runSettledDetail(', 'onScrollSettle((reason)', 'detail pass');
  assert.ok(detail.includes('if (z >= OPS_MIN_ZOOM) activateOpsAtSite()'), 'activation hangs off the settled site gate');
});

test('zoom driver defers its detail work during a live wheel burst', () => {
  const gates = (driver.match(/scrollBurstActive\(\)/g) || []).length;
  assert.ok(gates >= 4, `zoom driver gates detail on the burst state (found ${gates})`);
});

test('site pass-through: canvas stays native, the sibling blip keeps the clone', () => {
  const flip = between('function installWheelFlip(', 'function installAnchorGuard', 'flip lane');
  const passAt = flip.indexOf('zNow > Z_HANDOFF + 0.5');
  const preventAt = flip.indexOf('e.preventDefault()');
  assert.ok(passAt > 0, 'the site pass-through exists');
  assert.ok(preventAt > passAt, 'the pass-through returns before any preventDefault/clone');
  const branchEnd = flip.indexOf('// GESTURE CACHE', passAt);
  assert.ok(branchEnd > passAt, 'the site branch ends before the flip clone path');
  const passBody = flip.slice(passAt, branchEnd);
  // Canvas targets stay native; the sibling pin overlay must be replayed.
  assert.ok(passBody.includes('laneEl.contains(t)'), 'the canvas container is recognized as native land');
  assert.ok(passBody.includes("document.getElementById('map-pins')"), 'the sibling blip layer is recognized');
  assert.ok(passBody.includes('if (inLane) return;'), 'a wheel on the canvas is left to native scrollZoom');
  assert.ok(passBody.includes('if (!inPins) return;'), 'HUD/panel/input targets are never hijacked');
  assert.ok(!/e\.preventDefault\(\)/.test(passBody), 'the site branch itself never preventDefaults');
  assert.ok(!/dispatchEvent/.test(passBody), 'the site branch itself never replay-dispatchs');
  assert.ok(flip.includes('laneEl.dispatchEvent(clone)'), 'below the handoff the flip still passes a clone');
});
