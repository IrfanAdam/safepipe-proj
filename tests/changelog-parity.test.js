// changelog-kit parity probe — pins vendored skill contracts to the safepipe
// parse layer. [plan:2026-12-07_134600-changelog-ds-parity.md#phase-1]
// Pure: imports src/changelog/changelog-parse.js only, no manifest coupling.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { anchorHit, anchorHitCI, isCancelledHead, split, state, isDone } from '../src/changelog/changelog-parse.js';

test('braced anchors hit their own section body', () => {
  assert.equal(anchorHit('done work {#phase-1} tail', '{#phase-1}'), true);
});

test('bare anchor never collides with a higher section number', () => {
  assert.equal(anchorHit('other work {#phase-10} tail', '{#phase-1}'), false);
  assert.equal(anchorHit('other work {#phase-10} tail', '{#phase-10}'), true);
});

test('anchor matching has a case-insensitive variant', () => {
  assert.equal(anchorHitCI('work {#PHASE-2} tail', '{#phase-2}'), true);
});

test('cancelled heads resolve, plain heads do not', () => {
  assert.equal(isCancelledHead('### Task 9: Old approach ✗ cancelled'), true);
  assert.equal(isCancelledHead('### Task 1: Current thing'), false);
});

test('split/state count sections on a two-phase fixture', () => {
  const md = [
    '## Phase 1 — First {#phase-1}',
    '### Task 1: Done thing ✓ done',
    '## Phase 2 — Second {#phase-2}',
    '### Task 1: Open thing',
    '',
  ].join('\n');
  const secs = split(md);
  assert.equal(secs.length, 2);
  // state() yields "done/total" fraction strings; isDone parses them.
  const fracs = secs.map((s) => state(s.body));
  assert.deepEqual(fracs, ['1/1', '0/1']);
  assert.equal(isDone(fracs[0]), true);
  assert.equal(isDone(fracs[1]), false);
});
