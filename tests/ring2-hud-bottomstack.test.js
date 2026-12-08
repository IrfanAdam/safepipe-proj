// tests/ring2-hud-bottomstack.test.js — right drawer (OPS/APPROVAL/SIM).
//
// Pins the owner-steered layout contract:
//   OPS · WORK ORDERS, WORK ORDERS · APPROVAL and SIMULATION live in ONE
//   right-edge drawer host (`.ops-hud__drawer`) with a vertical tab rail.
//   Default closed; a tab opens exactly one panel; a second tab switches;
//   clicking the active tab or the header × closes and focuses the tab.
//   No bottom stack survives.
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
const { buildRegistry } = await import('../src/ring2/assets/registry.js');

const hudCss = readFileSync(new URL('../src/ops3d/hud.css', import.meta.url), 'utf8');
const payload = JSON.parse(readFileSync(new URL('../public/data/sangachal-assets.json', import.meta.url), 'utf8'));
const registry = buildRegistry(payload.records);

const buildHud = (cbs = {}) => {
  const container = new FakeEl('div');
  const hud = buildRingHud(container, cbs);
  return { container, hud };
};

const block = (css, selector, from = 0) => {
  const i = css.indexOf(selector + ' {', from);
  if (i < 0) return '';
  const end = css.indexOf('}', i);
  return css.slice(i, end + 1);
};

const mountAll = (hud) => {
  const ops = mountOpsPanel(hud.els.drawer, { registry });
  hud.drawer.attach('ops', ops.els.panel);
  const approval = mountActionsPanel(hud.els.drawer, {
    pipeline: createActionPipeline({ workOrders: WORK_ORDERS }),
  });
  hud.drawer.attach('approval', approval.els.panel);
  const sim = mountSimHud(hud.els.drawer, { getField: () => null });
  hud.drawer.attach('sim', sim.els.panel);
  return { ops, approval, sim };
};

/* ------------------------ 1. drawer host + rail ------------------------- */

test('HUD exposes a right drawer host and rail, and no bottom stack', () => {
  const { hud } = buildHud();
  const host = hud.els.drawer;
  assert.ok(host, 'els.drawer is returned to consumers');
  assert.ok(host.classList.contains('ops-hud__drawer'));
  assert.equal(host.attributes['data-testid'], 'drawer');
  assert.equal(host.parent.className, 'ops-hud', 'owned by the HUD root');
  assert.equal(host.dataset.open, '', 'closed by default');

  const rail = hud.els.drawerRail;
  assert.ok(rail, 'els.drawerRail is returned to consumers');
  assert.ok(rail.classList.contains('ops-hud__drawer-rail'));
  assert.equal(rail.parent.className, 'ops-hud', 'rail is a direct child of the HUD root');

  assert.equal(hud.els.bottomStack, undefined, 'old bottom stack is gone');
  assert.equal(find(host.parent, byTestId('ops-bottomstack')), null);
  assert.doesNotMatch(hudCss, /\.ops-hud__bottomstack/);
  hud.dispose();
});

test('rail carries the three WO / APR / SIM tabs with full titles', () => {
  const { hud } = buildHud();
  const rail = hud.els.drawerRail;
  assert.equal(rail.children.length, 3);
  const expect = [
    ['ops', 'WO', 'OPS · WORK ORDERS'],
    ['approval', 'APR', 'WORK ORDERS · APPROVAL'],
    ['sim', 'SIM', 'SIMULATION'],
  ];
  for (const [key, short, title] of expect) {
    const tab = hud.els.drawerTabs[key];
    assert.ok(tab, `${key} tab exposed`);
    assert.equal(tab.textContent, short);
    assert.equal(tab.attributes['data-testid'], `drawer-tab-${key}`);
    assert.equal(tab.title, title, `${key}: full title tooltip`);
    assert.match(tab.attributes['aria-label'], new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.equal(tab.attributes['aria-expanded'], 'false', `${key}: closed at mount`);
  }
  hud.dispose();
});

test('drawer host + rail CSS is token-only and anchored right', () => {
  const host = block(hudCss, '.ops-hud__drawer');
  assert.match(host, /position:\s*absolute/);
  assert.match(host, /top:\s*84px/);
  assert.match(host, /right:\s*0/);
  assert.match(host, /bottom:\s*calc\(102px \+ var\(--ops-pad-y\)\)/);
  assert.match(host, /width:\s*min\(380px, calc\(100% - 24px\)\)/);
  assert.match(host, /z-index:\s*calc\(var\(--ops-z-hud\) \+ 1\)/);
  assert.match(host, /pointer-events:\s*none/);

  const rail = block(hudCss, '.ops-hud__drawer-rail');
  assert.match(rail, /right:\s*var\(--ops-inset\)/);
  assert.match(rail, /top:\s*50%/);
  assert.match(rail, /transform:\s*translateY\(-50%\)/);
  assert.match(rail, /flex-direction:\s*column/);
  assert.match(rail, /gap:\s*6px/);

  const start = hudCss.indexOf('/* ---- Right-edge drawer');
  const end = hudCss.indexOf('.ops-hud__fs,', start);
  const scoped = hudCss.slice(start, end);
  assert.ok(scoped.length > 800, 'scoped drawer block found');
  assert.doesNotMatch(scoped, /#[0-9a-fA-F]{3,8}\b/, 'no raw hex');
  assert.doesNotMatch(scoped, /\b(rgb|rgba|hsl|hsla)\(/, 'no raw colour function');
  assert.match(scoped, /var\(--ops-amber-watch\)/);
});

/* --------------------------- 2. drawer state --------------------------- */

test('panels mount into the drawer and each header gets a close ×', () => {
  const { hud } = buildHud();
  const { ops, approval, sim } = mountAll(hud);

  for (const [key, panel] of [['ops', ops.els.panel], ['approval', approval.els.panel], ['sim', sim.els.panel]]) {
    assert.equal(panel.parent, hud.els.drawer, `${key}: mounted into the drawer`);
    assert.ok(panel.classList.contains('ops-hud__drawer-panel'), `${key}: drawer panel class`);
    assert.equal(panel.dataset.drawer, key, `${key}: data-drawer key`);
    const close = find(panel, byTestId('drawer-close'));
    assert.ok(close, `${key}: close button injected`);
    assert.ok(close.classList.contains('ops-hud__drawer-close'));
    assert.match(close.attributes['aria-label'], /^Close .* drawer$/);
    assert.equal(close.textContent, '×');
  }
  assert.equal(find(ops.els.panel, byTestId('drawer-close')).parent, ops.els.head,
    'close sits in the OPS panel header');
  hud.dispose();
});

test('one drawer at a time: tabs open, switch, and toggle closed', () => {
  const { hud } = buildHud();
  mountAll(hud);
  const { drawerTabs } = hud.els;

  drawerTabs.ops.click();
  assert.equal(hud.els.drawer.dataset.open, 'ops');
  assert.equal(drawerTabs.ops.attributes['aria-expanded'], 'true');
  assert.equal(drawerTabs.approval.attributes['aria-expanded'], 'false');

  drawerTabs.approval.click();
  assert.equal(hud.els.drawer.dataset.open, 'approval', 'switching tabs swaps the open panel');
  assert.equal(drawerTabs.ops.attributes['aria-expanded'], 'false');
  assert.equal(drawerTabs.approval.attributes['aria-expanded'], 'true');

  drawerTabs.sim.click();
  assert.equal(hud.els.drawer.dataset.open, 'sim');

  drawerTabs.sim.click();
  assert.equal(hud.els.drawer.dataset.open, '', 'clicking the active tab closes');
  assert.equal(drawerTabs.sim.attributes['aria-expanded'], 'false');

  assert.equal(hud.drawer.isOpen(), null);
  hud.dispose();
});

test('close × clears the host state and returns focus to the rail tab', () => {
  const { hud } = buildHud();
  const { ops } = mountAll(hud);
  hud.els.drawerTabs.ops.click();
  assert.equal(hud.els.drawer.dataset.open, 'ops');

  const close = find(ops.els.panel, byTestId('drawer-close'));
  close.click();
  assert.equal(hud.els.drawer.dataset.open, '', 'close clears data-open');
  assert.equal(hud.els.drawerTabs.ops.attributes['aria-expanded'], 'false');
  assert.equal(globalThis.document.activeElement, hud.els.drawerTabs.ops,
    'focus returns to the tab that opened the panel');
  hud.dispose();
});

test('drawer children are de-floated, shown only by the matching data-open', () => {
  const base = block(hudCss, '.ops-hud__drawer > .ops-hud__drawer-panel');
  for (const prop of [
    'position: absolute', 'top: 0', 'right: 0',
    'width: 100%', 'max-height: 100%',
    'opacity: 0', 'pointer-events: none',
  ]) {
    assert.ok(base.includes(prop), `children neutralise their float (${prop})`);
  }
  assert.match(base, /transform:\s*translateX\(calc\(100% \+ 16px\)\)/);
  assert.match(base, /transition:\s*transform 180ms ease, opacity 140ms ease/);
  assert.doesNotMatch(base, /top:\s*190px|top:\s*230px|right:\s*calc\(var\(--ops-inset\) \+ 312px\)/,
    'no inherited offsets');

  for (const key of ['ops', 'approval', 'sim']) {
    assert.ok(hudCss.includes(`.ops-hud__drawer[data-open="${key}"] > .ops-hud__drawer-panel[data-drawer="${key}"]`),
      `${key}: open selector paired with its child`);
  }
  const openSel = '.ops-hud__drawer[data-open="ops"] > .ops-hud__drawer-panel[data-drawer="ops"]';
  const openStart = hudCss.indexOf(openSel);
  const open = openStart < 0 ? '' : hudCss.slice(openStart, hudCss.indexOf('}', openStart) + 1);
  assert.match(open, /transform:\s*none/);
  assert.match(open, /opacity:\s*1/);
  assert.match(open, /pointer-events:\s*auto/);

  // Each panel keeps its own collapse/scroller inside the drawer.
  for (const sel of ['.ops-hud__drawer .ops-panel__body', '.ops-hud__drawer .ring2-sim__body']) {
    assert.match(block(hudCss, sel), /min-height:\s*0/);
  }
});

/* --------------- 2b. first open reveals panel content ---------------- */

test('first open of each tab expands that panel, showing its rows', () => {
  const { hud } = buildHud();
  const { ops, approval, sim } = mountAll(hud);

  assert.equal(ops.isCollapsed(), true, 'OPS still mounts collapsed');
  assert.equal(approval.isCollapsed(), true, 'APPROVAL still mounts collapsed');
  assert.equal(sim.isCollapsed(), true, 'SIM still mounts collapsed');

  hud.els.drawerTabs.ops.click();
  assert.equal(hud.els.drawer.dataset.open, 'ops');
  assert.equal(ops.isCollapsed(), false, 'first OPS open expands the panel');
  assert.equal(ops.els.toggle.textContent, '–');
  assert.equal(ops.els.toggle.attributes['aria-expanded'], 'true');
  assert.ok(ops.els.list.children.length > 0, 'WO rows are visible');
  assert.equal(ops.els.crewList.children.length, 3, 'crew rows are visible');

  hud.els.drawerTabs.approval.click();
  assert.equal(approval.isCollapsed(), false, 'first APPROVAL open expands the panel');
  assert.ok(approval.els.list.children.length > 0, 'approval queue is visible');

  hud.els.drawerTabs.sim.click();
  assert.equal(sim.isCollapsed(), false, 'first SIM open expands the panel');
  assert.ok(sim.els.buttons.size > 0, 'sim controls are visible');
  hud.dispose();
});

test('a manual collapse survives close and reopen for every tab', () => {
  const { hud } = buildHud();
  const { ops, approval, sim } = mountAll(hud);
  const cases = [['ops', ops], ['approval', approval], ['sim', sim]];

  for (const [key, panel] of cases) {
    hud.els.drawerTabs[key].click();
    assert.equal(panel.isCollapsed(), false, `${key}: auto-expanded on first open`);
    panel.setCollapsed(true); // the owner collapses it
    hud.drawer.close();
    assert.equal(hud.els.drawer.dataset.open, '', `${key}: closed`);

    hud.els.drawerTabs[key].click();
    assert.equal(hud.els.drawer.dataset.open, key, `${key}: reopened`);
    assert.equal(panel.isCollapsed(), true, `${key}: user collapse is preserved`);
    hud.drawer.close();
  }
  hud.dispose();
});

test('close × still clears state after the auto-expand', () => {
  const { hud } = buildHud();
  const { ops } = mountAll(hud);
  hud.els.drawerTabs.ops.click();
  assert.equal(ops.isCollapsed(), false);

  const close = find(ops.els.panel, byTestId('drawer-close'));
  close.click();
  assert.equal(hud.els.drawer.dataset.open, '', '× closes the drawer');
  assert.equal(hud.els.drawerTabs.ops.attributes['aria-expanded'], 'false');
  assert.equal(globalThis.document.activeElement, hud.els.drawerTabs.ops,
    'focus returns to the rail tab');
  assert.equal(ops.isCollapsed(), false, 'closing does not re-collapse the panel');
  hud.dispose();
});

test('missing panel or toggle never throws and does not burn the first open', () => {
  const { hud } = buildHud();
  assert.doesNotThrow(() => hud.els.drawerTabs.ops.click());
  assert.equal(hud.els.drawer.dataset.open, 'ops', 'drawer still opens without a panel');

  const bare = new FakeEl('div');
  bare.className = 'ops-panel';
  hud.drawer.attach('ops', bare);
  assert.doesNotThrow(() => hud.drawer.close());
  assert.doesNotThrow(() => hud.els.drawerTabs.ops.click());

  const { ops } = mountAll(hud);
  hud.drawer.close();
  hud.els.drawerTabs.ops.click();
  assert.equal(ops.isCollapsed(), false,
    'a later real panel still auto-expands because the bare one had no toggle');
  hud.dispose();
});

/* ---------------------- 3. history toggle (unchanged) ------------------ */

test('◷ history button sits beside ▣ and toggles the root class + aria', () => {
  const { hud } = buildHud();
  const btn = hud.els.historyBtn;
  assert.ok(btn, 'history button is exposed');
  assert.ok(btn.classList.contains('ops-hud__help-btn'));
  assert.ok(btn.classList.contains('ops-hud__history-btn'));
  assert.equal(btn.attributes['data-testid'], 'history-toggle');
  assert.equal(btn.attributes['aria-label'], 'History: 30-day timeline');
  assert.equal(btn.attributes['aria-expanded'], 'false', 'closed at mount');
  assert.equal(btn.textContent, '◷');

  const wrap = btn.parent;
  assert.equal(wrap, hud.els.legendBtn.parent, 'shares the ▣ wrapper');
  assert.ok(wrap.classList.contains('ops-hud__help--row'));
  assert.match(block(hudCss, '.ops-hud__help--row'), /display:\s*flex/);
  assert.match(block(hudCss, '.ops-hud__help--row'), /gap:\s*6px/);

  const root = hud.els.drawer.parent;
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
  hud.els.helpBtn.click();
  const root = hud.els.drawer.parent;
  assert.equal(root.classList.contains('ops-hud--history-open'), true,
    'history stays open when the ? popover opens');
  assert.ok(hud.closePopovers(), 'the popover manager still owns legend/help/menu/cam');
  assert.equal(root.classList.contains('ops-hud--history-open'), true,
    'closing popovers leaves history alone');
  hud.dispose();
});
