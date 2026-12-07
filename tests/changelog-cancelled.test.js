// Cancelled-task accounting tests · [plan:2026-12-07_134600-changelog-ds-parity.md#phase-1]
// Ported peer seam (crm cancelled.js): cancelled rows leave the live fraction,
// whole-phase cancellation wins. Covers BOTH flag shapes (`- [ ]` legacy,
// `- [x]` current norm) plus norm()/state() integration — state() keeps counting
// cancelled as resolved (v0.4.0 contract unchanged); liveState() is the view split.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cancelled, liveState, phaseCancelled, cxTag } from '../src/changelog/changelog/cancelled.js';
import { norm, state } from '../src/changelog/changelog-parse.js';

describe('cancelled', () => {
  it('counts norm-shaped cancelled rows ([x] + ds-cancelled span)', () => {
    const body = [
      '- [x] **1 Shipped** ✓ done — yes',
      '- [x] **2 Dropped** <span class="ds-cancelled">✗ cancelled</span> — no longer needed',
    ].join('\n');
    assert.equal(cancelled(body), 1);
  });
  it('counts legacy unchecked cancelled rows too', () => {
    const body = '- [ ] **2 Dropped** <span class="ds-cancelled">✗ cancelled</span> — stale';
    assert.equal(cancelled(body), 1);
  });
  it('counts a bare ✗ row without the span', () => {
    assert.equal(cancelled('- [x] **2 Dropped** ✗ cancelled — stale'), 1);
  });
  it('ignores ✗ inside fenced code blocks', () => {
    const body = ['```', '✗ not a task', '```', '- [x] **1 Done** ✓ done — yes'].join('\n');
    assert.equal(cancelled(body), 0);
  });
  it('falls back to raw ### Task ✗ headings on un-normalised bodies', () => {
    const body = ['### Task 1: Keep', '### Task 2: Drop ✗ cancelled'].join('\n');
    assert.equal(cancelled(body), 1);
  });
});

describe('liveState', () => {
  it('drops cancelled rows from numerator AND denominator', () => {
    const body = [
      '- [x] **1 Shipped** ✓ done — yes',
      '- [x] **2 Dropped** <span class="ds-cancelled">✗ cancelled</span> — stale',
      '- [ ] **3 Open** still going',
    ].join('\n');
    assert.equal(liveState(body), '1/2');
  });
  it('reads DONE when only live task is done', () => {
    const body = [
      '- [x] **1 Shipped** ✓ done — yes',
      '- [x] **2 Dropped** <span class="ds-cancelled">✗ cancelled</span> — stale',
    ].join('\n');
    assert.equal(liveState(body), '1/1');
  });
  it('is empty when nothing live remains', () => {
    assert.equal(liveState('- [x] **2 Dropped** <span class="ds-cancelled">✗ cancelled</span> — stale'), '');
    assert.equal(liveState('no checkboxes here'), '');
  });
});

describe('phaseCancelled / cxTag', () => {
  it('head ✗ wins regardless of body', () => {
    assert.equal(phaseCancelled('Task 2 — Drop ✗ cancelled', '- [x] **1 Shipped** ✓ done'), true);
  });
  it('zero-live body with cancelled rows is cancelled', () => {
    assert.equal(phaseCancelled('Task 2 — Drop', '- [x] **2 Dropped** ✗ cancelled — stale'), true);
  });
  it('live work is not cancelled', () => {
    assert.equal(phaseCancelled('Task 2 — Drop', '- [ ] **3 Open** going'), false);
  });
  it('cxTag renders the K-cancelled subtext', () => {
    assert.equal(cxTag(2), '2 cancelled');
    assert.equal(cxTag(0), '');
  });
});

describe('norm integration', () => {
  const md = [
    '## Task 2 — Drop',
    '### Task 1: Shipped ✓ done',
    'did the thing.',
    '### Task 2: Dropped ✗ cancelled',
    'no longer needed.',
  ].join('\n');
  it('state() keeps the raw fraction (cancelled counts resolved)', () => {
    const body = norm(md.split('\n').slice(1).join('\n'));
    assert.equal(state(body), '2/2');
  });
  it('liveState() splits the live fraction out', () => {
    const body = norm(md.split('\n').slice(1).join('\n'));
    assert.equal(liveState(body), '1/1');
    assert.equal(cancelled(body), 1);
  });
});
