// tests/ring2-ops-panels-min.test.js — minimised OPS + APPROVAL, stable scroll.
//
// Owner feedback: OPS and WORK ORDERS · APPROVAL opened fully expanded over the
// scene and their lists jumped while the scene scrolled underneath them. These
// contracts pin:
//   - both panels mount collapsed (header/badge only, aria-expanded=false)
//   - expanding restores the exact same body nodes (no rebuild, no loss)
//   - WO/crew/approval/audit scrollers keep scrollTop + focus across a re-render
//   - crew rows are updated in place, so the 1 s tick never resets the list
//   - every panel scroller contains its own wheel (contain + stable gutter)
//   - the approval buttons are still mounted + pointer-reachable when expanded
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import { FakeEl, installFakeDom, find, findAll, byTestId } from './helpers/panel-fake-dom.mjs';

register('./css-stub-loader.mjs', import.meta.url);

const doc = installFakeDom();

const { mountOpsPanel } = await import('../src/ring2/ops/ops-panel.js');
const { createActionPipeline } = await import('../src/ring2/ops/actions.js');
const { mountActionsPanel } = await import('../src/ring2/ops/actions-panel.js');
const { WORK_ORDERS } = await import('../src/ring2/time/work-orders.js');
const { CREWS } = await import('../src/ring2/ops/crews.js');

const opsCss = readFileSync(new URL('../src/ring2/ops/ops.css', import.meta.url), 'utf8');
const actionsCss = readFileSync(new URL('../src/ring2/ops/actions.css', import.meta.url), 'utf8');
const pageHtml = readFileSync(new URL('../ops3d-ring2.html', import.meta.url), 'utf8');

const mountOps = (opts = {}) => {
  const root = new FakeEl('div');
  const panel = mountOpsPanel(root, opts);
  return { root, panel };
};

const mountActions = () => {
  const root = new FakeEl('div');
  const pipeline = createActionPipeline({ workOrders: WORK_ORDERS });
  const panel = mountActionsPanel(root, { pipeline });
  return { root, panel, pipeline };
};

/* --------------------------- 1. OPS collapsed ---------------------------- */

test('OPS panel defaults to a header-only collapsed state', () => {
  const { root, panel } = mountOps();
  const host = find(root, byTestId('ops-panel'));
  assert.equal(host.dataset.collapsed, 'true', 'collapsed on mount');

  const toggle = find(root, byTestId('ops-panel-toggle'));
  assert.equal(toggle.textContent, '+', 'expand affordance is +');
  assert.equal(toggle.attributes['aria-expanded'], 'false');
  assert.match(toggle.attributes['aria-label'], /^Expand/);

  // Discoverable while minimised: count badge + TRAILS control stay in the head.
  const count = find(root, byTestId('ops-wo-count'));
  assert.ok(count, 'count badge in the collapsed header');
  assert.equal(count.textContent, '16');
  assert.match(count.title, /16 work orders/);
  assert.match(count.title, /3 field crews/);
  const trails = find(root, byTestId('ops-trails-toggle'));
  assert.ok(trails, 'trails control stays reachable');
  assert.equal(trails.textContent, 'TRAILS ON');

  // The body is fully built but hidden by the collapsed attribute rule.
  assert.ok(panel.els.body, 'body wrapper exists');
  assert.equal(findAll(root, byTestId('ops-wo-row')).length, 16);
  assert.equal(findAll(root, byTestId('ops-crew-row')).length, CREWS.length);
  assert.match(opsCss, /\.ops-panel\[data-collapsed="true"\] \.ops-panel__body\s*\{\s*display:\s*none;?\s*\}/);
  panel.dispose();
});

test('OPS expand restores the identical body and TRAILS still toggles when collapsed', () => {
  const calls = [];
  const { root, panel } = mountOps({ onTrails: (on) => calls.push(on) });
  const host = find(root, byTestId('ops-panel'));
  const bodyBefore = panel.els.body.children.slice();

  // Trails works from the collapsed header (it never lived in the body).
  find(root, byTestId('ops-trails-toggle')).click();
  assert.deepEqual(calls, [false]);
  assert.equal(find(root, byTestId('ops-trails-toggle')).textContent, 'TRAILS OFF');
  find(root, byTestId('ops-trails-toggle')).click();
  assert.deepEqual(calls, [false, true]);

  find(root, byTestId('ops-panel-toggle')).click();
  assert.equal(host.dataset.collapsed, 'false');
  const toggle = find(root, byTestId('ops-panel-toggle'));
  assert.equal(toggle.attributes['aria-expanded'], 'true');
  assert.equal(toggle.textContent, '–');
  assert.match(toggle.attributes['aria-label'], /^Collapse/);
  // Same nodes, same order: the expand is a CSS reveal, not a rebuild.
  assert.deepEqual(panel.els.body.children, bodyBefore);
  assert.equal(findAll(root, byTestId('ops-wo-row')).length, 16);

  find(root, byTestId('ops-panel-toggle')).click();
  assert.equal(host.dataset.collapsed, 'true');
  panel.dispose();
});

test('OPS WO list keeps scrollTop and focus across a rebuild (setDay)', () => {
  const { root, panel } = mountOps();
  const list = panel.els.list;
  list.scrollTop = 168;
  const row = findAll(root, byTestId('ops-wo-row'))[7];
  row.focus();
  assert.equal(doc.activeElement, row);

  panel.setDay(10);

  assert.equal(list.scrollTop, 168, 'scroller offset survives the rebuild');
  assert.equal(findAll(root, byTestId('ops-wo-row')).length, 16);
  assert.notEqual(doc.activeElement, row, 'row nodes are rebuilt');
  assert.equal(doc.activeElement.dataset.wo, row.dataset.wo, 'focus follows the same WO');
  panel.dispose();
});

test('OPS crew tick updates rows in place (no scroll reset, same nodes)', () => {
  const states = CREWS.map((crew, i) => ({
    id: crew.id, label: crew.label, status: i === 2 ? 'stale' : 'moving',
    headingDeg: 90 + i, pingAgeMs: 5000 + i * 1000, stale: i === 2, moving: i !== 2,
  }));
  const { root, panel } = mountOps({ getCrewStates: () => states });
  panel.setCrewStates(states);
  const crewList = panel.els.crewList;
  crewList.scrollTop = 42;
  const before = findAll(root, byTestId('ops-crew-row'));
  assert.equal(before.length, CREWS.length);
  const ageBefore = find(before[0], (n) => n.className === 'ops-crew-row__age').textContent;

  // The 1 s tick hands over fresh ages/headings.
  const next = states.map((s, i) => ({ ...s, pingAgeMs: s.pingAgeMs + 9000, headingDeg: s.headingDeg + 5 }));
  panel.setCrewStates(next);

  const after = findAll(root, byTestId('ops-crew-row'));
  assert.deepEqual(after, before, 'same row nodes — no clear/rebuild');
  assert.equal(crewList.scrollTop, 42, 'crew list scroll offset is untouched');
  const ageAfter = find(after[0], (n) => n.className === 'ops-crew-row__age').textContent;
  assert.notEqual(ageAfter, ageBefore, 'the age text still advances');
  assert.equal(after[2].dataset.stale, 'true');
  assert.equal(find(after[2], (n) => n.className === 'ops-crew-row__status').textContent, 'STALE');
  panel.dispose();
});

/* ----------------------- 2. Approval queue collapsed --------------------- */

test('WORK ORDERS · APPROVAL defaults collapsed with its count visible', () => {
  const { root, panel } = mountActions();
  const host = find(root, byTestId('ops-actions'));
  assert.equal(panel.isCollapsed(), true);
  assert.ok(host.classList.contains('ops-hud__ops--collapsed'));
  const collapse = find(root, byTestId('ops-actions')).children[0].children[2];
  assert.equal(collapse.attributes['aria-expanded'], 'false');
  assert.equal(collapse.textContent, '+');
  assert.match(collapse.attributes['aria-label'], /^Expand/);
  assert.equal(find(root, byTestId('ops-actions-count')).textContent, `0/${WORK_ORDERS.length}`);
  assert.match(actionsCss, /\.ops-hud__ops--collapsed \.ops-hud__ops-body\s*\{\s*display:\s*none;?\s*\}/);
  panel.dispose();
});

test('approval expand restores every widget and buttons stay pointer-reachable', () => {
  const { root, panel } = mountActions();
  const bodyBefore = panel.els.body.children.slice();
  panel.els.collapse.click();

  assert.equal(panel.isCollapsed(), false);
  assert.equal(panel.els.collapse.attributes['aria-expanded'], 'true');
  assert.equal(find(root, byTestId('ops-actions')).classList.contains('ops-hud__ops--collapsed'), false);
  assert.deepEqual(panel.els.body.children, bodyBefore, 'same body nodes after expand');

  const rows = findAll(root, (n) => n.dataset?.actionId);
  assert.equal(rows.length, WORK_ORDERS.length);
  const buttons = findAll(root, (n) => n.tagName === 'BUTTON' && n.dataset?.phase);
  assert.equal(buttons.length, WORK_ORDERS.length * 3, 'REQUEST/APPROVE/EXECUTE per row');
  for (const b of buttons) assert.notEqual(b.type, '', 'real buttons, not spans');
  // Nothing in the expanded surface removes pointer input from the queue.
  assert.doesNotMatch(actionsCss, /\.ops-hud__ops-btn[^{]*\{[^}]*pointer-events:\s*none/s);
  assert.doesNotMatch(actionsCss, /\.ops-hud__ops-btns[^{]*\{[^}]*overflow:\s*hidden/s);
  assert.match(actionsCss, /\.ops-hud__ops\s*\{[^}]*pointer-events:\s*auto/s);
  panel.dispose();
});

test('approval queue + audit keep scrollTop and focused button across refresh', () => {
  const { root, panel } = mountActions();
  panel.els.collapse.click();
  const list = panel.els.list;
  const audit = panel.els.auditList;
  list.scrollTop = 96;
  audit.scrollTop = 24;
  const target = findAll(root, (n) => n.tagName === 'BUTTON' && n.dataset?.phase === 'approve')[1];
  target.focus();

  panel.refresh();

  assert.equal(list.scrollTop, 96, 'queue offset survives buildRows');
  assert.equal(audit.scrollTop, 24, 'audit offset survives renderAudit');
  assert.equal(doc.activeElement.dataset.phase, 'approve', 'focus lands on the rebuilt button');
  const focusedRow = find(root, (n) => n.dataset?.actionId === doc.activeElement.parent.parent.dataset.actionId);
  assert.ok(focusedRow, 'focused button still sits in a real queue row');
  panel.dispose();
});

/* --------------------- 3. scroll isolation / page lock -------------------- */

const blockFor = (css, selector) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`(?:^|\\n)\\s*${escaped}(?![\\w:-])[^{]*\\{([\\s\\S]*?)\\}`).exec(css);
  return m ? m[1] : null;
};

test('every panel scroller contains its own wheel and keeps a stable gutter', () => {
  for (const [css, selector] of [
    [opsCss, '.ops-wo-list'],
    [opsCss, '.ops-crew-list'],
    [actionsCss, '.ops-hud__ops-list'],
    [actionsCss, '.ops-hud__ops-audit'],
  ]) {
    const block = blockFor(css, selector);
    assert.ok(block, `${selector} block exists`);
    assert.match(block, /overscroll-behavior:\s*contain/, `${selector}: no scroll chaining`);
    assert.match(block, /scrollbar-gutter:\s*stable/, `${selector}: stable gutter`);
    assert.match(block, /scrollbar-width:\s*thin/, `${selector}: thin scrollbar`);
  }
  for (const selector of ['.ops-wo-list', '.ops-crew-list']) {
    assert.match(opsCss, new RegExp(`${selector.replace('.', '\\.')}::-webkit-scrollbar\\b`), `${selector}: webkit thumb`);
  }
  for (const selector of ['.ops-hud__ops-list', '.ops-hud__ops-audit']) {
    assert.match(actionsCss, new RegExp(`${selector.replace(/\./g, '\\.')}::-webkit-scrollbar\\b`), `${selector}: webkit thumb`);
  }
});

test('the page itself never scrolls behind the overlays', () => {
  const rule = /html,\s*body\s*\{([^}]*)\}/.exec(pageHtml);
  assert.ok(rule, 'html/body rule exists');
  assert.match(rule[1], /overflow:\s*hidden/, 'body cannot scroll');
  assert.match(rule[1], /overscroll-behavior:\s*none/, 'no wheel chaining to the page');
  assert.match(pageHtml, /#ring2-dev\s*\{[^}]*overflow:\s*hidden/);
});
