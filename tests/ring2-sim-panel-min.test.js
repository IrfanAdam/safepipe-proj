// tests/ring2-sim-panel-min.test.js — SIMULATION starts minimised.
//
// Owner feedback: the SIMULATION instrument stack opened expanded over the
// scene. It must mount as SIMULATION + MODELED + expand, keep render() honest
// (badge + SIMULATED watermark) while collapsed, and restore the exact body —
// presets, seed, run, preview, stats and note — on expand.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-04]

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import { FakeEl, installFakeDom, find, findAll, byTestId } from './helpers/panel-fake-dom.mjs';

register('./css-stub-loader.mjs', import.meta.url);

installFakeDom();

const { mountSimHud } = await import('../src/ring2/sim/hud-sim.js');
const { createSimState } = await import('../src/ring2/sim/sim-state.js');
const { PRESET_ORDER } = await import('../src/ring2/sim/presets.js');

const simCss = readFileSync(new URL('../src/ring2/sim/sim.css', import.meta.url), 'utf8');

const mountSim = () => {
  const root = new FakeEl('div');
  const panel = mountSimHud(root, {
    getField: () => null,
    onPreset: () => {},
    onSeed: () => {},
    onToggle: () => {},
  });
  return { root, panel };
};

test('SIMULATION defaults collapsed to header + MODELED badge', () => {
  const { root, panel } = mountSim();
  const host = find(root, byTestId('sim-panel'));
  assert.equal(host.dataset.collapsed, 'true');
  const toggle = find(root, byTestId('sim-toggle'));
  assert.equal(toggle.textContent, '+');
  assert.equal(toggle.attributes['aria-expanded'], 'false');
  assert.match(toggle.attributes['aria-label'], /^Expand/);
  assert.equal(find(root, byTestId('sim-modeled')).textContent, 'MODELED');

  // Body holds every instrument, untouched, and CSS hides it while collapsed.
  assert.equal(findAll(panel.els.body, (n) => n.tagName === 'BUTTON' && n.dataset?.preset).length, PRESET_ORDER.length);
  assert.ok(find(panel.els.body, byTestId('sim-seed')), 'seed input kept');
  assert.ok(find(panel.els.body, byTestId('sim-run')), 'run button kept');
  assert.ok(find(panel.els.body, byTestId('sim-preview')), 'preview kept');
  assert.ok(find(panel.els.body, byTestId('sim-stats')), 'stats kept');
  assert.match(simCss, /\.ring2-sim\[data-collapsed="true"\] \.ring2-sim__body\s*\{\s*display:\s*none;?\s*\}/);

  // render() must keep working while minimised (badge + watermark logic).
  panel.render(null);
  assert.equal(panel.els.runBtn.textContent, 'RUN SIM');
  assert.equal(panel.els.wm.hidden, true);
  panel.dispose();
});

test('SIM expand restores preset/seed/run/preview/stats and render repaints them', () => {
  const { root, panel } = mountSim();
  const bodyBefore = panel.els.body.children.slice();
  panel.els.toggle.click();
  assert.equal(panel.isCollapsed(), false);
  assert.equal(panel.els.toggle.attributes['aria-expanded'], 'true');
  assert.equal(panel.els.toggle.textContent, '–');
  assert.deepEqual(panel.els.body.children, bodyBefore, 'same body nodes after expand');

  const state = createSimState({ seed: 'minimise-test', preset: 'drawdown' });
  state.start({ preset: 'drawdown' });
  panel.render(state);
  assert.equal(panel.els.runBtn.textContent, 'STOP SIM');
  assert.equal(panel.els.wm.hidden, false, 'watermark still follows the sim clock');
  assert.equal(panel.els.wmText.textContent, 'SIMULATED');
  assert.match(find(root, byTestId('sim-stats')).textContent, /^PEAK/);

  panel.els.toggle.click();
  assert.equal(panel.isCollapsed(), true);
  panel.dispose();
});
