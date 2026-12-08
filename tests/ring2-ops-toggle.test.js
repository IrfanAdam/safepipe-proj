// tests/ring2-ops-toggle.test.js — bottom-left OPS switch.
//
// Contract:
//   * OPS is the fourth bottom-left button (after ?/▣/◷), sharing the ▣/◷
//     flex row, default OFF.
//   * Click flips `ops-hud--ops-on` on the HUD root + aria-pressed and emits
//     `ops3d:ops-toggle` with `{ detail: { on } }`; main wires that to the
//     ops layer (this module imports no layer).
//   * Like ◷ history it is a visibility switch, never a popover: the
//     single-popover manager neither owns nor closes it.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { FakeEl, installFakeDom } from './helpers/panel-fake-dom.mjs';

register('./css-stub-loader.mjs', import.meta.url);
installFakeDom();

/* Window stub that both records dispatched events and forwards them to
 * listeners, so the test exercises the real event contract main will use. */
const listeners = {};
const dispatched = [];
globalThis.window = {
  addEventListener(type, fn) { (listeners[type] ??= []).push(fn); },
  removeEventListener(type, fn) {
    listeners[type] = (listeners[type] ?? []).filter((f) => f !== fn);
  },
  dispatchEvent(ev) {
    dispatched.push(ev);
    for (const fn of listeners[ev.type] ?? []) fn(ev);
    return true;
  },
};

const { buildRingHud } = await import('../src/ring2/hud.js');

const buildHud = () => {
  const container = new FakeEl('div');
  return { container, hud: buildRingHud(container) };
};

const rowLabels = (wrap) => wrap.children.map((c) => c.textContent);

test('OPS sits after ▣ and ◷ in the shared bottom-left row, default OFF', () => {
  const { hud } = buildHud();
  const btn = hud.els.opsBtn;
  assert.ok(btn, 'ops button is exposed to consumers');
  assert.ok(btn.classList.contains('ops-hud__help-btn'), 'shares the bottom-left chrome');
  assert.ok(btn.classList.contains('ops-hud__ops-btn'));
  assert.equal(btn.attributes['data-testid'], 'ops-toggle');
  assert.equal(btn.textContent, 'OPS');
  assert.equal(btn.attributes['aria-pressed'], 'false', 'off at mount');
  assert.equal(btn.title, 'Toggle operations markers in twin mode');
  assert.equal(btn.attributes['aria-label'], 'Toggle operations markers in twin mode');
  assert.equal(btn.attributes['aria-expanded'], undefined, 'a switch, not a popover toggle');

  const wrap = btn.parent;
  assert.equal(wrap, hud.els.legendBtn.parent, 'shares the ▣/◷ wrapper');
  assert.ok(wrap.classList.contains('ops-hud__help--row'));
  assert.deepEqual(rowLabels(wrap), ['▣', '◷', 'OPS'], 'order: legend, history, ops');
  assert.equal(hud.els.historyBtn.parent, wrap);

  const root = wrap.parent;
  assert.equal(root.classList.contains('ops-hud--ops-on'), false, 'root class off at mount');
  assert.equal(dispatched.filter((e) => e.type === 'ops3d:ops-toggle').length, 0,
    'mount does not emit');
  hud.dispose();
});

test('click turns OPS on: root class + aria-pressed + event detail true', () => {
  const { hud } = buildHud();
  const btn = hud.els.opsBtn;
  const root = btn.parent.parent;
  const heard = [];
  window.addEventListener('ops3d:ops-toggle', (e) => heard.push(e.detail));

  btn.click();
  assert.equal(root.classList.contains('ops-hud--ops-on'), true);
  assert.equal(btn.attributes['aria-pressed'], 'true');
  assert.ok(btn.classList.contains('ops-hud__ops-btn--active'), 'active class');
  assert.deepEqual(heard, [{ on: true }], 'listener got detail.on === true');
  hud.dispose();
});

test('second click turns OPS off again (detail false, state cleaned)', () => {
  const { hud } = buildHud();
  const btn = hud.els.opsBtn;
  const root = btn.parent.parent;
  const heard = [];
  window.addEventListener('ops3d:ops-toggle', (e) => heard.push(e.detail));

  btn.click();
  btn.click();
  assert.equal(root.classList.contains('ops-hud--ops-on'), false);
  assert.equal(btn.attributes['aria-pressed'], 'false');
  assert.equal(btn.classList.contains('ops-hud__ops-btn--active'), false);
  assert.deepEqual(heard, [{ on: true }, { on: false }]);
  hud.dispose();
});

test('OPS is independent of the single-popover manager', () => {
  const { hud } = buildHud();
  const root = hud.els.legendBtn.parent.parent;
  hud.els.opsBtn.click();
  hud.els.historyBtn.click();

  // Opening a popover must not close either switch.
  hud.els.helpBtn.click();
  assert.equal(root.classList.contains('ops-hud--ops-on'), true, 'OPS stays on');
  assert.equal(hud.els.opsBtn.attributes['aria-pressed'], 'true');
  assert.equal(root.classList.contains('ops-hud--history-open'), true, 'history stays on');

  // Closing popovers leaves both switches alone.
  assert.equal(hud.closePopovers(), true, 'the manager still owns legend/help/menu/cam');
  assert.equal(root.classList.contains('ops-hud--ops-on'), true);
  assert.equal(root.classList.contains('ops-hud--history-open'), true);
  assert.equal(hud.els.opsBtn.attributes['aria-expanded'], undefined);
  hud.dispose();
});

test('▣ legend rows reflect current marker reality (short key, crew, incident)', () => {
  const { hud } = buildHud();
  const flat = (node, out = []) => {
    out.push(node);
    for (const child of node.children ?? []) flat(child, out);
    return out;
  };
  const text = flat(hud.els.legend).map((n) => String(n.textContent ?? '')).join(' | ');
  assert.match(text, /COMPRESSOR · C/);
  assert.match(text, /VALVE · V/);
  assert.match(text, /TERMINAL · T/);
  assert.match(text, /CREW · MODELLED/);
  assert.match(text, /RED = MODELED INCIDENT/);
  assert.match(text, /MARKERS DENOTE TYPE · PLACED ASSETS ONLY/);
  assert.doesNotMatch(text, /PHASE-2 OVERPASS|POSITIONS SCHEMATIC/i,
    'stale schematic-overpass copy is gone');
  hud.dispose();
});

test('OPS styling is token-only (no raw hex in its source block)', () => {
  const src = readFileSync(new URL('../src/ring2/hud-overlays.js', import.meta.url), 'utf8');
  const start = src.indexOf('/* OPS toggle active ink/edge');
  const end = src.indexOf('// — Bottom-left ? help', start);
  assert.ok(start > 0 && end > start, 'OPS block found');
  const scoped = src.slice(start, end);
  assert.doesNotMatch(scoped, /#[0-9a-fA-F]{3,8}\b/, 'no raw hex');
  assert.doesNotMatch(scoped, /\b(rgb|rgba|hsl|hsla)\(/, 'no raw colour function');
  assert.match(scoped, /var\(--ops-amber-watch\)/);
  assert.match(scoped, /var\(--ops-amber\)/);
});
