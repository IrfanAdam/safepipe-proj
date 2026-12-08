// tests/ring2-hud-time-position.test.js — opened history bar docks bottom-right.
//
// Owner steer: the 30-day time/history bar no longer floats top-centre under
// the compass. When the bottom-left ◷ toggle flips `ops-hud--history-open`,
// the card rises from the SAT/TWIN mix bar's top edge in the bottom-right
// corner, sized so its readings wrap and stay readable. The toggle itself
// (and the hidden-by-default contract) is unchanged.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const timeCss = readFileSync(new URL('../src/ring2/time/hud-time.css', import.meta.url), 'utf8');

/** Rule body for an exact selector, first occurrence. */
const block = (css, selector) => {
  const i = css.indexOf(selector + ' {');
  if (i < 0) return '';
  const end = css.indexOf('}', i);
  return css.slice(i, end + 1);
};

const bar = () => block(timeCss, '.ops-hud__time');

test('history card is anchored bottom-right above the SAT/TWIN mix bar', () => {
  const css = bar();
  assert.ok(css, '.ops-hud__time rule exists');
  assert.match(css, /position:\s*absolute/);
  assert.match(css, /right:\s*var\(--ops-inset\)/);
  assert.match(css, /bottom:\s*calc\(102px \+ var\(--ops-pad-y\)\)/, 'sits on the mix bar top edge');
  assert.match(css, /left:\s*auto/, 'no inherited left anchor');
  assert.match(css, /top:\s*auto/, 'no inherited top anchor');
  assert.match(css, /transform:\s*none/, 'no translate centring');
});

test('card is 380px max and never runs past the viewport', () => {
  const css = bar();
  assert.match(css, /width:\s*min\(380px, calc\(100% - 24px\)\)/);
  assert.match(css, /max-height:\s*calc\(100% - 220px\)/);
  assert.match(css, /overflow:\s*auto/);
  assert.match(css, /box-sizing:\s*border-box/);
  // Token-only: the inset comes from the ops scale, never a raw value.
  assert.match(css, /var\(--ops-inset\)/);
});

test('history bar stays hidden until the HUD open class lands', () => {
  assert.match(bar(), /display:\s*none/, 'hidden at mount');
  assert.match(block(timeCss, '.ops-hud--history-open .ops-hud__time'), /display:\s*flex/,
    'revealed only by the ◷ toggle class');
});

test('top-centre placement does not survive', () => {
  const css = bar();
  assert.doesNotMatch(css, /top:\s*84px/, 'old top-centre offset is gone');
  assert.doesNotMatch(css, /left:\s*50%/, 'no centring left anchor');
  assert.doesNotMatch(css, /translateX/, 'no centring transform');
  assert.doesNotMatch(css, /width:\s*min\(620px/, 'old 620px bar width is gone');
});

test('rows wrap as whole readings and stay readable', () => {
  const rows = block(timeCss, '.ops-hud__time-rows');
  assert.match(rows, /display:\s*flex/);
  assert.match(rows, /flex-wrap:\s*wrap/, 'readings wrap instead of clipping');
  const row = block(timeCss, '.ops-hud__time-row');
  assert.match(row, /white-space:\s*nowrap/, 'a single reading never breaks mid-number');
  assert.match(bar(), /line-height:\s*1\.4/, 'wrapped lines keep a readable leading');
});

test('history card block is token-only (no raw colours)', () => {
  const css = bar();
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/, 'no raw hex');
  assert.doesNotMatch(css, /\b(rgb|rgba|hsl|hsla)\(/, 'no raw colour function');
});
