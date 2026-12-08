// tests/ring2-ops-toggle-wiring.test.js — OPS switch → ops layer force wiring.
//
// hud-overlays.js owns the bottom-left OPS button and only broadcasts
// `ops3d:ops-toggle` ({ detail: { on } }); it never imports the layer. main.js
// must listen, keep the force when the layer is not mounted yet, apply it on
// create, and leave the normal 12.8 gate in charge until the switch is used.
// The combined HUD CSS must also lift the right drawer above the bottom-right
// history card whenever `ops-hud--history-open` is set.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const mainJs = readFileSync(new URL('../src/ring2/main.js', import.meta.url), 'utf8');
const hudCss = readFileSync(new URL('../src/ops3d/hud.css', import.meta.url), 'utf8');

/** Rule body for an exact selector, first occurrence. */
const block = (css, selector) => {
  const i = css.indexOf(selector + ' {');
  if (i < 0) return '';
  const end = css.indexOf('}', i);
  return css.slice(i, end + 1);
};

/** The createTwinOpsLayer({...}) call text, braces balanced from the call. */
const createCall = () => {
  const i = mainJs.indexOf('opsLayer = createTwinOpsLayer({');
  if (i < 0) return '';
  const end = mainJs.indexOf('});', i);
  return mainJs.slice(i, end + 3);
};

test('main listens for the ops toggle and keeps the force in a flag', () => {
  assert.match(mainJs, /let opsForced = false;/, 'force flag starts off');
  assert.match(mainJs, /addEventListener\('ops3d:ops-toggle'/, 'window listener present');
  assert.match(mainJs, /opsForced = !!event\?\.detail\?\.on/, 'listener records the requested state');
});

test('listener applies the force to a mounted layer inside try/catch', () => {
  const i = mainJs.indexOf("addEventListener('ops3d:ops-toggle'");
  const body = mainJs.slice(i, mainJs.indexOf('});', i));
  assert.match(body, /opsLayer\?\.setActive\?\.\(opsForced\)/, 'calls setActive with the force');
  assert.match(body, /try \{/, 'guarded: a missing layer never throws');
});

test('the kept force is applied on create (press before mount still wins)', () => {
  const i = mainJs.indexOf('opsLayer = createTwinOpsLayer({');
  const after = mainJs.slice(i, i + 1400);
  assert.match(after, /if \(opsForced\) opsLayer\.setActive\(true\);/, 'post-create force');
});

test('the layer is gated by twin mode (mix >= 50), not the parent-map zoom', () => {
  const call = createCall();
  assert.ok(call, 'createTwinOpsLayer call found');
  assert.match(call, /isActive:/, 'a twin-mode predicate is passed');
  assert.match(call, /mixCtl\?\.getMix\?\.\(\)/, 'predicate reads the live mix');
  assert.match(call, /!Number\.isFinite\(m\) \|\| m >= 50/, 'twin floor is mix 50');
  assert.match(call, /container:/);
  assert.match(call, /registry,/);
});

test('registry probe exposes assetList + registry without touching the assets getter', () => {
  assert.match(mainJs, /get assets\(\) \{ return assetRegistry; \}/, 'assets stays the registry getter');
  assert.doesNotMatch(mainJs, /__ring2\.assets\s*=/, 'never assigns over the assets getter');
  assert.match(mainJs, /window\.__ring2\.assetList = registry\?\.list \?\? \[\]/,
    'exposes the registry list array for other lanes');
  assert.match(mainJs, /window\.__ring2\.registry = registry/, 'exposes the registry itself');
});

test('selectAsset probe forwards opts so incident focus can request it', () => {
  assert.match(mainJs, /selectAsset: \(key, opts\) => selectAsset\(key, opts\)/,
    'opts are forwarded (focus:true reaches applySelection)');
});

test('the late-open wait is bounded at 300 s and keeps the gate marker', () => {
  assert.match(mainJs, /waitForTwinVisible\(300000\)/, 'bounded 300 s wait');
  assert.match(mainJs, /__ring2opsGate = \{ mounted: false, reason: 'hidden-prewarm' \}/,
    'honest skip marker after timeout');
});

test('history open lifts the drawer above the bottom-right history card', () => {
  const css = block(hudCss, '.ops-hud--history-open .ops-hud__drawer');
  assert.ok(css, 'combined rule exists');
  assert.match(css, /bottom:\s*calc\(102px \+ var\(--ops-pad-y\) \+ 142px\)/,
    '134px card + 8px gap above the mix bar anchor');
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/, 'token-only: no raw hex');
  assert.doesNotMatch(css, /\b(rgb|rgba|hsl|hsla)\(/, 'token-only: no raw colour function');
});

test('no bottom-stack remnant survives in the drawer CSS', () => {
  assert.doesNotMatch(hudCss, /\.ops-hud__bottomstack/, 'old stack class is gone');
});
