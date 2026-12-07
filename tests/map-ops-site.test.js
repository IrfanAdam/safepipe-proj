// tests/map-ops-site.test.js — Phase 05 Task 24: the map-side ops site camera.
//
// The country map is the journey boot (whole world -> zoom -> twin handoff).
// The ops marker layer adds four facility anchors, sixteen WO anchors and
// three crews that all live inside ~3.1 x 1.8 km at Sangachal, so the journey
// camera cannot inspect them: below Z_HANDOFF they are a 70px cluster, above
// it the twin takes over. `?ops=1` is the explicit inspection camera this
// test pins:
//   1. mode predicate — opt-in only; sector / URL camera wins;
//   2. fit — center is the site anchor (never the point centroid), every
//      real anchor stays inside the padding, zoom is clamped to [13, 14];
//   3. main/ops wiring — the handoff is suppressed in ops mode and the jump
//      is one explicit call, so normal boot is untouched.
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  OPS_SITE,
  OPS_SITE_FIT_PADDING_PX,
  OPS_SITE_MIN_ZOOM,
  OPS_SITE_MAX_ZOOM,
  resolveOpsSiteMode,
  opsSiteCamera,
  opsSiteCloseCamera,
} from '../src/map/ops-camera.js';

const srcOf = (rel) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), rel), 'utf8');

// The real anchor envelope: facility markers + the 16 WO asset anchors
// (public/data/sangachal-assets.json). Corners are used so the fit is tested
// stricter than the actual point cloud.
const SITE_POINTS = [
  { lat: 40.207728, lon: 49.469895 }, // north-west
  { lat: 40.207728, lon: 49.491290 }, // north-east
  { lat: 40.179281, lon: 49.469895 }, // south-west
  { lat: 40.179281, lon: 49.491290 }, // south-east
  { lat: OPS_SITE.lat, lon: OPS_SITE.lon },
];

const worldPoint = (lat, lon) => {
  const sin = Math.sin((lat * Math.PI) / 180);
  return {
    x: (lon + 180) / 360,
    y: 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI),
  };
};

const project = (lat, lon, zoom) => {
  const size = 512 * 2 ** zoom;
  const p = worldPoint(lat, lon);
  return { x: p.x * size, y: p.y * size };
};

test('ops site mode is opt-in and never overrides a sector/URL camera', () => {
  assert.equal(resolveOpsSiteMode({ ops: '1' }), true, '?ops=1 asks for the inspection camera');
  assert.equal(resolveOpsSiteMode({}), false, 'normal boot keeps the journey');
  assert.equal(resolveOpsSiteMode({ ops: '0' }), false);
  assert.equal(resolveOpsSiteMode({ ops: '' }), false);
  assert.equal(resolveOpsSiteMode({ ops: '1', sector: '882c0b6c09fffff' }), false,
    'a sector restore is the caller camera');
  assert.equal(resolveOpsSiteMode({ ops: '1', cx: '49.5', cy: '40.2' }), false,
    'explicit cx/cy wins');
  assert.equal(resolveOpsSiteMode({ ops: '1', z: '11.5' }), false, 'explicit z wins');
  assert.equal(resolveOpsSiteMode({ ops: '1', cx: '' }), true, 'empty params are not an override');
});

test('ops site camera centers on the site anchor, not the marker centroid', () => {
  const cam = opsSiteCamera({ points: SITE_POINTS, width: 1440, height: 900 });
  assert.deepEqual(cam.center, { lat: OPS_SITE.lat, lon: OPS_SITE.lon },
    'the site anchor is the contract center');
  assert.ok(cam.zoom >= OPS_SITE_MIN_ZOOM, `zoom ${cam.zoom} is site-appropriate`);
  assert.ok(cam.zoom <= OPS_SITE_MAX_ZOOM, `zoom ${cam.zoom} respects the map ceiling`);
  assert.ok(cam.zoom > 13 && cam.zoom < 13.4, `1440x900 fits at ${cam.zoom} — a site frame, not the 30 km country band`);
  assert.equal(cam.padding, OPS_SITE_FIT_PADDING_PX);
  assert.equal(cam.points, SITE_POINTS.length);
});

test('every real anchor fits inside the padded viewport', () => {
  for (const [width, height] of [[1440, 900], [1280, 720], [800, 500]]) {
    const cam = opsSiteCamera({ points: SITE_POINTS, width, height });
    const centerPx = project(cam.center.lat, cam.center.lon, cam.zoom);
    const screen = (p) => {
      const q = project(p.lat, p.lon, cam.zoom);
      return { x: q.x - centerPx.x + width / 2, y: q.y - centerPx.y + height / 2 };
    };
    for (const p of SITE_POINTS) {
      const s = screen(p);
      assert.ok(s.x >= cam.padding - 0.75 && s.x <= width - cam.padding + 0.75,
        `${width}x${height}: x ${s.x.toFixed(1)} inside padding`);
      assert.ok(s.y >= cam.padding - 0.75 && s.y <= height - cam.padding + 0.75,
        `${width}x${height}: y ${s.y.toFixed(1)} inside padding`);
    }
    // Site anchor projects to the exact viewport centre.
    const site = screen(cam.center);
    assert.ok(Math.abs(site.x - width / 2) < 1e-6 && Math.abs(site.y - height / 2) < 1e-6,
      'the site anchor is dead centre');
  }
});

test('degenerate input parks safely instead of throwing', () => {
  const empty = opsSiteCamera();
  assert.equal(empty.points, 0);
  assert.deepEqual(empty.center, { lat: OPS_SITE.lat, lon: OPS_SITE.lon });
  assert.equal(empty.zoom, OPS_SITE_MAX_ZOOM, 'no points -> deepest site zoom');
  const bad = opsSiteCamera({ points: [null, { lat: NaN, lon: 49 }, { lat: '40.2', lon: 'x' }] });
  assert.equal(bad.points, 0, 'non-finite anchors are ignored');
  const tiny = opsSiteCamera({ points: SITE_POINTS, width: 0, height: -10, padding: -5 });
  assert.ok(tiny.zoom >= OPS_SITE_MIN_ZOOM && tiny.zoom <= OPS_SITE_MAX_ZOOM, 'viewport fallback stays legal');
});

test('main only suspends the handoff when the ops camera is explicit', () => {
  const main = srcOf('../src/map/main.js');
  assert.ok(main.includes('resolveOpsSiteMode({'), 'the mode predicate is imported and evaluated');
  assert.ok(main.includes('focusSite: opsSiteMode'), 'only the explicit mode asks the layer to frame the site');
  assert.ok(main.includes('if (opsSiteMode) return;'), 'the zoom-journey takeover exits in ops mode');
  assert.ok(main.includes('!opsSiteMode && !twinOpen && !busyNow'), 'the deep handoff latch is gated');
  assert.ok(main.includes('if (opsSiteMode) on = false;'), 'the journey mask never darkens the ops site view');
  assert.ok(main.includes('!opsSiteMode && prox && prox.armed ? blend : 0'), 'the ring clip is off in ops mode');
  assert.ok(main.includes('if (opsSiteMode) return next;'), 'the iso law never tilts the ops site view');
  assert.ok(main.includes('!opsSiteMode && !twinOpen && !busyFlight'), 'the iso scrub is off in ops mode');
  // Normal boot stays exactly as shipped: no unconditional site jump in main.
  assert.ok(!/map\.jumpTo\(\{\s*center: \[49\.48127/.test(main),
    'the ops camera lives in the layer/helper, not in boot');

  const layer = srcOf('../src/map/ops-markers.js');
  assert.ok(layer.includes('if (focusSite) focusSiteView();'), 'the site frame is opt-in');
  assert.ok(layer.includes('opsSiteCamera({'), 'the fit comes from the pure helper');
  assert.ok(layer.includes("map.jumpTo({\n        center: [siteCamera.center.lon, siteCamera.center.lat],"),
    'the jump uses the fitted site center');
});

// ---- twin close: the ops site camera is the close target -------------------
// Closing a twin in `?ops=1` used to run the journey reverse, receding the
// z13.17 site view to the country close band (z6.85) while the selection and
// readout stayed. The close must re-apply the site frame instead.

const SITE_FIT = opsSiteCamera({ points: SITE_POINTS, width: 1440, height: 900 });

test('ops close camera is null outside ops mode (normal close untouched)', () => {
  assert.equal(opsSiteCloseCamera({ opsMode: false, site: SITE_FIT, pose: { zoom: 11, pitch: 30 } }), null,
    'the journey close chain must never see an ops target');
  assert.equal(opsSiteCloseCamera(), null, 'no mode -> no override');
});

test('ops close re-applies the fitted site camera, not the country band', () => {
  const pose = { center: { lng: SITE_FIT.center.lon, lat: SITE_FIT.center.lat }, zoom: SITE_FIT.zoom, pitch: 0, bearing: 0 };
  const cam = opsSiteCloseCamera({ opsMode: true, site: SITE_FIT, pose });
  assert.ok(cam, 'ops mode always resolves a close frame');
  assert.deepEqual(cam.center, { lat: OPS_SITE.lat, lon: OPS_SITE.lon },
    'the site anchor is the contract center');
  assert.equal(cam.zoom, SITE_FIT.zoom, 'the close keeps the site zoom (13.17 at 1440x900)');
  assert.ok(cam.zoom > 13 && cam.zoom < 13.4, `close zoom ${cam.zoom} is a site frame, not the z6.85 country band`);
  assert.equal(cam.pitch, 0);
  assert.equal(cam.bearing, 0);
});

test('ops close carries the pre-open pose and falls back safely', () => {
  const tilted = opsSiteCloseCamera({
    opsMode: true,
    site: SITE_FIT,
    pose: { center: { lng: SITE_FIT.center.lon, lat: SITE_FIT.center.lat }, zoom: SITE_FIT.zoom, pitch: 42.5, bearing: -18 },
  });
  assert.equal(tilted.pitch, 42.5, 'an inspection tilt survives the round trip');
  assert.equal(tilted.bearing, -18);
  // No layer fit yet (registry still booting): the pre-open frame is the site.
  const poseOnly = opsSiteCloseCamera({
    opsMode: true,
    site: null,
    pose: { center: { lng: 49.48127, lat: 40.201262 }, zoom: 13.17, pitch: 5, bearing: 3 },
  });
  assert.deepEqual(poseOnly.center, { lat: OPS_SITE.lat, lon: OPS_SITE.lon });
  assert.equal(poseOnly.zoom, 13.17);
  // Degenerate: no site, no pose -> the anchor at the map ceiling, still legal.
  const bare = opsSiteCloseCamera({ opsMode: true });
  assert.deepEqual(bare.center, { lat: OPS_SITE.lat, lon: OPS_SITE.lon });
  assert.equal(bare.zoom, OPS_SITE_MAX_ZOOM);
  assert.equal(bare.pitch, 0);
  // Zoom is clamped to the ops range, never the country floor.
  const wild = opsSiteCloseCamera({ opsMode: true, site: { center: SITE_FIT.center, zoom: 3 } });
  assert.equal(wild.zoom, OPS_SITE_MIN_ZOOM);
  const deep = opsSiteCloseCamera({ opsMode: true, site: { center: SITE_FIT.center, zoom: 18 } });
  assert.equal(deep.zoom, OPS_SITE_MAX_ZOOM);
});

test('close chain restores the ops site camera and preserves selection', () => {
  const main = srcOf('../src/map/main.js');
  assert.ok(main.includes('opsSiteCloseCamera({'), 'the close target comes from the pure helper');
  assert.ok(main.includes('let opsSitePose = null;'), 'the pre-open ops frame is remembered');
  assert.ok(main.includes('opsSitePose = liveCamFrame();'), 'the pose is captured on the ops open');
  assert.ok(main.includes('!gestureReverse && !opsCloseTarget'), 'the journey auto-reverse never arms in ops mode');
  assert.ok(main.includes('if (!opsCloseTarget) {\n      autoReverseLandingTarget'), 'the country recede is skipped for an ops close');
  assert.ok(main.includes('restoreOpsSiteCamera(opsCloseTarget'), 'the close re-applies the site frame');
  assert.ok(/function restoreOpsSiteCamera\(target, reason = 'close'\)/.test(main),
    'one restore owns the ops close camera');
  assert.ok(main.includes("window.__mapProbe.recede = 'home';"), 'the close lands, not recedes');
  assert.ok(main.includes('mapOpsLayer?.setSelected?.(opsSelection);'),
    'the twin-side selection is re-applied to the marker layer on close');
  assert.ok(main.includes('opsSelection = readOpsState(undefined);'),
    'the map re-reads the shared selection instead of clearing it');
});
