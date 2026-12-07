// tests/map-cache-fast.test.js — boot/prefetch lane. CACHE-FAST originally
// booted the twin shell on page idle at any zoom; HEAVY-LOAD DEFERRAL moved
// that behind the site gate (z >= Z_HANDOFF) and parked the unopened shell,
// because a 10.7 MB iframe + a second WebGL context must never start while
// the user is still on the country frame. This file now pins the gate, the
// parked shell, hotspot-first warming, and the boot->grant instrumentation.
// Own file — sibling lanes own lock/pan, iso-pose, and their own tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Z_CENTER,
  Z_HANDOFF,
  Z_FAR_INTENT,
  CACHE_FAST_IDLE_TTL_MS,
  CACHE_FAST_SLOW_FIRST_FRAME_MS,
  readyByArm,
} from '../src/map/scrolltrigger.js';

const srcOf = (rel) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), rel), 'utf8');

// Load->gate arm on a steady dive: the fingers travel home (z~6.4) to the
// handoff gate in about 5 s. The slow-network first-frame cost (shell doc +
// JS compile + first tile paint) runs ~2.5 s — longer than the mask-arm
// lead (~z7 to gate, <1 s), so intent-only boots always miss the arm.
const DIVE_LOAD_TO_ARM_MS = 5000;
const MASK_ARM_LEAD_MS = 700;

test('far-intent threshold sits one level below the mask arm', () => {
  assert.equal(Z_FAR_INTENT, Z_CENTER - 1);
  assert.equal(Z_FAR_INTENT, 6);
});

test('far-intent keeps its boot call site, gated low (the gate decides)', () => {
  const main = srcOf('../src/map/main.js');
  const at = main.indexOf('// CACHE-FAST: far-intent tile warm');
  assert.ok(at !== -1, 'the far-intent block exists');
  const block = main.slice(at, main.indexOf('// INTENT-PRECACHE', at));
  assert.ok(block.includes('z >= Z_FAR_INTENT'), 'the far threshold is below the mask arm');
  // The call site stays: earlyBootTwin() is where the one heavy-load gate
  // lives, so every path (far intent, intent, takeover) is refused by the
  // same rule below Z_HANDOFF instead of each carrying its own threshold.
  assert.ok(block.includes('earlyBootTwin()'), 'far intent still asks for the boot');
  assert.ok(main.includes('if (!atSiteGate()) {\n      try {\n        window.__mapProbe.bootTiming.earlyGateRefused'), 'the boot refuses below the site gate');
  assert.ok(block.includes('prefetchSatTiles(SITE_LNGLAT, fz)'), 'it still warms the current-level site patch');
  const code = block.replace(/\/\/[^\n]*/g, ''); // comments may describe; code must not flip
  for (const flip of ['flyToSectorThenTwin', 'prewarmThenReveal', 'openTwin(', 'twinOpen = true', 'setMaxZoom', 'pushState', 'pendingReveal = {']) {
    assert.ok(!code.includes(flip), `far-intent never ${flip} — boots only, no state flips`);
  }
});

test('idle shell prewarm is armed on the site gate and parked', () => {
  const main = srcOf('../src/map/main.js');
  const html = srcOf('../ops3d-map.html');
  // HEAVY-LOAD DEFERRAL: no boot-time idle timer — the prewarm is armed by the
  // one-shot site gate, so a country frame never starts the twin iframe.
  assert.ok(!main.includes('requestIdleCallback(fireIdle'), 'the boot-time idle prewarm is gone');
  assert.ok(main.includes('onSiteGate('), 'the deferred loads arm a one-shot gate listener');
  assert.ok(main.includes('if (!atSiteGate())'), 'the prewarm refuses below the handoff zoom');
  const at = main.indexOf('function preloadTwinShellIdle()');
  assert.ok(at !== -1, 'the idle preload exists');
  const body = main.slice(at, main.indexOf('/** Handoff-4 Lane A seeded reveal', at));
  assert.ok(body.includes("setFrameUrl(ov.frame, twinUrl(h3, frame))"), 'idle boot navigates the shell once');
  assert.ok(body.includes('twinBootKey = h3'), 'the idle shell registers its key');
  assert.ok(body.includes('parkTwinShell()'), 'the unopened shell is parked — its rAF loop is suspended');
  assert.ok(body.includes('CACHE_FAST_IDLE_TTL_MS'), 'an unarmed idle shell is released by TTL');
  assert.ok(html.includes('#twin-overlay.parked iframe { display: none; }'), 'parked takes the iframe out of the render tree');
  const code = body.replace(/\/\/[^\n]*/g, '');
  assert.ok(!code.includes('earlyTwinArmed = true'), 'the idle shell stays UNARMED — the abort lifecycle is untouched');
  assert.ok(!code.includes('twinOpen = true'), 'idle never opens');
});

test('intent and takeover adopt the idle shell — no second navigation', () => {
  const main = srcOf('../src/map/main.js');
  const at = main.indexOf('function earlyBootTwin()');
  const body = main.slice(at, main.indexOf('function abortEarlyBootTwin()', at));
  assert.ok(body.includes('twinBootKey === h3'), 'adoption keys on the live shell');
  assert.ok(body.includes('earlyTwinArmed = true'), 'adoption arms the shell for arrival reuse');
  assert.equal(body.match(/setFrameUrl\(/g)?.length ?? 0, 1, 'adoption navigates nothing — the one site still boots');
});

test('every tile patch orders hotspot-first with priority hints', () => {
  const main = srcOf('../src/map/main.js');
  const at = main.indexOf('function prefetchSatTiles(');
  const body = main.slice(at, main.indexOf('function trackAndPrecache', at));
  const orderAt = body.indexOf('[[0, 0]');
  assert.ok(orderAt !== -1, 'the patch order starts at the center tile');
  assert.ok(body.indexOf('[1, 1]') > orderAt, 'the ring follows the center');
  assert.ok(body.includes("opts.lowPriority ? 'low' : (hot ? 'high' : 'low')"), 'hotspot high, ring deprioritized (outbound all low)');
});

test('boot->grant wall-clock is instrumented on the probe', () => {
  const main = srcOf('../src/map/main.js');
  assert.ok(main.includes('bootTiming: { idleArmed'), 'the probe carries bootTiming');
  for (const f of ['idleFiredMs', 'intentMs', 'bootMs', 'firstBootMs', 'armMs', 'readyMs', 'paintedMs', 'bootToReadyMs', 'bootToPaintedMs', 'readyByArm']) {
    assert.ok(main.includes(f), `bootTiming records ${f}`);
  }
  assert.ok(main.includes("stampGrant('ready')"), 'ready grants stamp');
  assert.ok(main.includes("stampGrant('painted')"), 'painted grants stamp');
  assert.ok(main.includes('stampArm()'), 'arrival arms stamp');
  assert.ok(main.includes('shellRetargetable(h3)'), 'reuse is gated on the retarget window');
  assert.ok(main.includes('resetGrantStampsForFreshShell()'), 'fresh shells reset the race');
});

test('retarget gate: hold reuses, loading adopts, past-hold navigates fresh', () => {
  const main = srcOf('../src/map/main.js');
  const at = main.indexOf('function shellRetargetable(h3)');
  assert.ok(at !== -1, 'the retarget gate exists');
  const body = main.slice(at, main.indexOf('function reuseWarmTwin', at));
  assert.ok(body.includes("probe.handoffPhase() !== 'hold'"), 'only hold-phase shells retarget');
  // CONTENT-READY (2026-10-25, map-content-ready lane): a shell that matched
  // an earlier pin re-arms on retarget (twin-side resets the post + settle
  // count), so readiness no longer blocks reuse — a pre-arm ready post used
  // to seal the warmest shell and force a 7s fresh navigation at arrival.
  assert.ok(!body.includes('probe.ready()'), 'matched shells reuse too (re-armed twin-side), no fresh-nav seal');
  assert.ok(body.includes('__ring2'), 'the gate reads the live shell probe');
  const reuse = main.slice(main.indexOf('function reuseWarmTwin('), main.indexOf('function abortEarlyBootTwin'));
  assert.ok(reuse.includes('if (!shellRetargetable(h3)) {'), 'reuse branches on the gate, not a flat reject');
  assert.ok(reuse.includes('if (!booting) return false'), 'a provably past-hold shell still navigates fresh');
  assert.ok(reuse.includes('return true; // adopted while loading'), 'a still-booting shell is adopted — no second navigation');
});

test('replacing a live unarmed idle shell arms the stale-echo guard on both arrival paths', () => {
  const main = srcOf('../src/map/main.js');
  const arrival = main.slice(main.indexOf('function prewarmThenReveal('), main.indexOf('/* Unstaged + staged fallback reveal'));
  assert.ok(arrival.includes('if (!warmReused && !earlyTwinArmed && twinBootKey)'), 'arrival guards the idle-shell replace');
  const open = main.slice(main.indexOf('function openTwin('), main.indexOf('function doCloseTwin'));
  assert.ok(open.includes('if (!warmReused && !earlyTwinArmed && twinBootKey)'), 'direct opens guard the idle-shell replace');
  assert.ok(arrival.includes('if (earlyTwinArmed && !warmReused)'), 'the armed-shell guard is untouched');
});

test('arrival replays a pre-arm first frame: paint-log poll + direct-open arm stamp', () => {
  const main = srcOf('../src/map/main.js');
  assert.ok(main.includes('__ring2paintOut'), 'the arm stamp polls the shell paint log read-only');
  const at = main.indexOf('function openTwin(');
  assert.ok(at !== -1, 'direct opens exist');
  const body = main.slice(at, main.indexOf('function doCloseTwin', at));
  assert.ok(body.includes('stampArm()'), 'direct opens stamp the arm too');
});

test('vector + sat tile hosts preconnect in <head>', () => {
  const html = srcOf('../ops3d-map.html');
  assert.ok(html.includes('https://server.arcgisonline.com'), 'sat host preconnects');
  assert.ok(html.includes('https://basemaps.cartocdn.com'), 'vector host preconnects');
});

test('readyByArm helper: a boot that starts at the gate still lands inside the hold', () => {
  // The helper is a pure wall-clock model. It is no longer the prewarm LAW —
  // the prewarm now starts at the site gate — but the arithmetic it encodes
  // (boot + first frame vs the arm) is what the gate-time boot is judged by.
  assert.equal(
    readyByArm({
      bootAtMs: 1500,
      armAtMs: 5000,
      firstFrameCostMs: CACHE_FAST_SLOW_FIRST_FRAME_MS,
    }),
    true,
    'a 1.5s boot + slow first frame lands before a 5s arm',
  );
  assert.equal(
    readyByArm({
      bootAtMs: DIVE_LOAD_TO_ARM_MS - MASK_ARM_LEAD_MS,
      armAtMs: DIVE_LOAD_TO_ARM_MS,
      firstFrameCostMs: CACHE_FAST_SLOW_FIRST_FRAME_MS,
    }),
    false,
    'a boot 700ms before the arm + slow first frame misses it',
  );
  assert.equal(CACHE_FAST_IDLE_TTL_MS > DIVE_LOAD_TO_ARM_MS, true, 'the idle TTL outlives a normal dive');
});

test('readyByArm withholds on non-finite or negative input', () => {
  for (const bad of [
    { bootAtMs: NaN, armAtMs: 5000, firstFrameCostMs: 2500 },
    { bootAtMs: 1500, armAtMs: NaN, firstFrameCostMs: 2500 },
    { bootAtMs: 1500, armAtMs: 5000, firstFrameCostMs: NaN },
    { bootAtMs: -1, armAtMs: 5000, firstFrameCostMs: 2500 },
    { bootAtMs: 5000, armAtMs: 5000, firstFrameCostMs: 1 },
  ]) {
    assert.equal(readyByArm(bad), false, `withholds for ${JSON.stringify(bad)}`);
  }
  assert.equal(
    readyByArm({ bootAtMs: 2500, armAtMs: 5000, firstFrameCostMs: 2500 }),
    true,
    'exact-fit (boot + cost == arm) counts as ready',
  );
});
