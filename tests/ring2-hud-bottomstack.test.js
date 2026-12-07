// tests/ring2-hud-bottomstack.test.js — bottom-right overlay stack + history.
//
// Pins the two owner-steered layout contracts:
//   1. OPS · WORK ORDERS, WORK ORDERS · APPROVAL and SIMULATION share ONE
//      out-of-flow column (`.ops-hud__bottomstack`) anchored above the
//      SAT/TWIN mix bar. Each panel's own float (top/right/bottom/max-height)
//      is neutralised inside the stack, their shipped widths stay put, and
//      the visual order is fixed: OPS → APPROVAL → SIMULATION.
//   2. The top-centre 30-day time bar is hidden by default and only revealed
//      by the new bottom-left ◷ history button, which toggles
//      `ops-hud--history-open` on the HUD root (aria-expanded mirrors it).
//      That switch is NOT a popover — the single-popover manager is untouched.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import { FakeEl, installFakeDom, find, byTestId } from './helpers/panel-fake-dom.mjs';

register('./css-stub-loader.mjs', import.meta.url);

installFakeDom();
globalThis.window ??= { addEventListener() {}, removeEventListener() {} };

const { buildRingHud } = await import('../src/ring2/hud.js');
const { mountOpsPanel } = await import('../src/ring2/ops/ops-panel.js');
const { mountActionsPanel } = await import('../src/ring2/ops/actions-panel.js');
const { createActionPipeline } = await import('../src/ring2/ops/actions.js');
const { mountSimHud } = await import('../src/ring2/sim/hud-sim.js');
const { WORK_ORDERS } = await import('../src/ring2/time/work-orders.js');

const hudCss = readFileSync(new URL('../src/ops3d/hud.css', import.meta.url), 'utf8');
const timeCss = readFileSync(new URL('../src/ring2/time/hud-time.css', import.meta.url), 'utf8');

const buildHud = () => {
  const container = new FakeEl('div');
  const hud = buildRingHud(container);
  return { container, hud };
};

const block = (css, selector, from = 0) => {
  const i = css.indexOf(selector + ' {', from);
  if (i < 0) return '';
  const end = css.indexOf('}', i);
  return css.slice(i, end + 1);
};

/* Same rule body, from its LAST occurrence (the de-float group ends with the
 * same selector text as the per-panel width rule). */
const lastBlock = (css, selector) => block(css, selector, css.lastIndexOf(selector + ' {'));

/* ----------------------- 1. the stack exists ----------------------------- */

test('HUD exposes ONE out-of-flow bottom stack before any overlay mounts', () => {
  const { hud } = buildHud();
  const stack = hud.els.bottomStack;
  assert.ok(stack, 'els.bottomStack is returned to consumers');
  assert.ok(stack.classList.contains('ops-hud__bottomstack'));
  assert.equal(stack.attributes['data-testid'], 'ops-bottomstack');
  assert.equal(stack.parent.className, 'ops-hud', 'owned by the HUD root');

  const css = block(hudCss, '.ops-hud__bottomstack');
  assert.match(css, /position:\s*absolute/, 'out of flow');
  assert.match(css, /right:\s*var\(--ops-inset\)/, 'shares the right inset');
  assert.match(css, /bottom:\s*calc\(102px \+ var\(--ops-pad-y\)\)/, 'clears the mix bar');
  assert.match(css, /flex-direction:\s*column/);
  assert.match(css, /justify-content:\s*flex-end/, 'grows upward from the bottom');
  assert.match(css, /align-items:\s*flex-end/, 'right-aligned');
  assert.match(css, /pointer-events:\s*none/, 'column itself stays click-through');
  assert.match(css, /max-height:\s*calc\(100% - 120px\)/);
  hud.dispose();
});

test('the three panels mount INTO the stack as direct children', () => {
  const { hud } = buildHud();
  const stack = hud.els.bottomStack;
  mountOpsPanel(stack, { registry: null });
  mountActionsPanel(stack, { pipeline: createActionPipeline({ workOrders: WORK_ORDERS }) });
  mountSimHud(stack, {});

  const classes = stack.children.map((c) => c.className);
  assert.ok(classes.includes('ops-panel'), 'OPS · WORK ORDERS in the stack');
  assert.ok(classes.includes('ops-hud__ops'), 'WORK ORDERS · APPROVAL in the stack');
  assert.ok(classes.includes('ring2-sim'), 'SIMULATION in the stack');
  hud.dispose();
});

test('stack children are de-floated, keep their shipped widths and fixed order', () => {
  const base = block(hudCss, '.ops-hud__bottomstack > .ops-panel,\n.ops-hud__bottomstack > .ops-hud__ops,\n.ops-hud__bottomstack > .ring2-sim');
  const shared = base || hudCss.slice(hudCss.indexOf('.ops-hud__bottomstack > .ops-panel,'),
    hudCss.indexOf('}', hudCss.indexOf('.ops-hud__bottomstack > .ops-panel,')) + 1);
  for (const prop of ['position: relative', 'top: auto', 'right: auto', 'bottom: auto', 'flex: 0 1 auto', 'pointer-events: auto']) {
    assert.ok(shared.includes(prop), `children neutralise their float (${prop})`);
  }
  // The old free-floating offsets must not survive inside the stack scope.
  assert.doesNotMatch(shared, /top:\s*190px|top:\s*230px/, 'no inherited top offsets');

  const ops = lastBlock(hudCss, '.ops-hud__bottomstack > .ops-panel');
  const approval = lastBlock(hudCss, '.ops-hud__bottomstack > .ops-hud__ops');
  const sim = lastBlock(hudCss, '.ops-hud__bottomstack > .ring2-sim');
  assert.match(ops, /order:\s*1/);
  assert.match(ops, /width:\s*300px/);
  assert.match(approval, /order:\s*2/);
  assert.match(approval, /width:\s*360px/);
  assert.match(sim, /order:\s*3/);
  assert.match(sim, /width:\s*230px/);
  // Old right/top/max-height floats are overridden, not re-declared.
  for (const b of [ops, approval, sim]) assert.doesNotMatch(b, /max-height:\s*calc\(100% - 3\d\dpx\)/);
});

test('stack CSS is token-only (no raw colours, no raw colour functions)', () => {
  const start = hudCss.indexOf('/* ---- Bottom-right docked overlay stack');
  const end = hudCss.indexOf('.ops-hud__fs,', start);
  const scoped = hudCss.slice(start, end);
  assert.ok(scoped.length > 400, 'scoped stack block found');
  assert.doesNotMatch(scoped, /#[0-9a-fA-F]{3,8}\b/, 'no raw hex');
  assert.doesNotMatch(scoped, /\b(rgb|rgba|hsl|hsla)\(/, 'no raw colour function');
  assert.match(scoped, /var\(--ops-inset\)/);
  assert.match(scoped, /var\(--ops-z-hud\)/);
});

/* ------------------------- 2. history toggle ----------------------------- */

test('time bar is hidden by default and shown only by the HUD open class', () => {
  assert.match(block(timeCss, '.ops-hud__time'), /display:\s*none/, 'hidden at mount');
  assert.match(block(timeCss, '.ops-hud--history-open .ops-hud__time'), /display:\s*flex/,
    'revealed by the history class');
  // Still top-centre when open (no move to a corner).
  const bar = block(timeCss, '.ops-hud__time');
  assert.match(bar, /top:\s*84px/);
  assert.match(bar, /left:\s*50%/);
  assert.match(bar, /transform:\s*translateX\(-50%\)/);
});

test('◷ history button sits beside ▣ and toggles the root class + aria', () => {
  const { hud } = buildHud();
  const btn = hud.els.historyBtn;
  assert.ok(btn, 'history button is exposed');
  assert.ok(btn.classList.contains('ops-hud__help-btn'), 'shares the bottom-left button chrome');
  assert.ok(btn.classList.contains('ops-hud__history-btn'));
  assert.equal(btn.attributes['data-testid'], 'history-toggle');
  assert.equal(btn.attributes['aria-label'], 'History: 30-day timeline');
  assert.equal(btn.attributes['aria-expanded'], 'false', 'closed at mount');
  assert.equal(btn.textContent, '◷');

  // Same wrapper as the ▣ legend toggle (one flex row), and the wrapper is
  // styled as a row rather than a stack.
  const wrap = btn.parent;
  assert.equal(wrap, hud.els.legendBtn.parent, 'shares the ▣ wrapper');
  assert.ok(wrap.classList.contains('ops-hud__help--row'));
  assert.match(block(hudCss, '.ops-hud__help--row'), /display:\s*flex/);
  assert.match(block(hudCss, '.ops-hud__help--row'), /gap:\s*6px/);

  const root = hud.els.bottomStack.parent;
  assert.equal(root.classList.contains('ops-hud--history-open'), false, 'closed at mount');
  btn.click();
  assert.equal(root.classList.contains('ops-hud--history-open'), true, 'click opens the bar');
  assert.equal(btn.attributes['aria-expanded'], 'true');
  btn.click();
  assert.equal(root.classList.contains('ops-hud--history-open'), false, 'click again closes it');
  assert.equal(btn.attributes['aria-expanded'], 'false');
  hud.dispose();
});

test('history toggle is not a popover (single-popover manager untouched)', () => {
  const { hud } = buildHud();
  hud.els.historyBtn.click();
  // Opening history must not close a popover, and opening one must not close
  // history — the two surfaces are independent.
  hud.els.helpBtn.click();
  assert.equal(hud.els.bottomStack.parent.classList.contains('ops-hud--history-open'), true,
    'history stays open when the ? popover opens');
  assert.equal(hud.els.historyBtn.attributes['aria-expanded'], 'true');
  assert.ok(hud.closePopovers(), 'the popover manager still owns legend/help/menu/cam');
  assert.equal(hud.els.bottomStack.parent.classList.contains('ops-hud--history-open'), true,
    'closing popovers leaves history alone');
  hud.dispose();
});
