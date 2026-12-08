// tests/ring2-sim-incidents-ui.test.js — SIM legend, summary and incident rows.
//
// Owner ask: the sim panel must explain what the heat colours mean, summarise
// the scenario, and list the affected REAL assets with a severity chip, name
// and modelled depth. Rows focus the asset; FOCUS CRITICAL selects the deepest
// critical incident. Stopping sim clears incidents/summary in the HUD but
// keeps the field.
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

const simCss = readFileSync(new URL('../src/ring2/sim/sim.css', import.meta.url), 'utf8');

const INCIDENTS = [
  {
    id: 'SIM-INC-01', assetKey: 't0:hall-scp-compressor', assetName: 'SCP compressor',
    cls: 'structure', x: 614.6, z: -105.5, depthM: 1.42, severity: 'critical',
  },
  {
    id: 'SIM-INC-02', assetKey: 't0:gas-train-1', assetName: 'Gas train 1',
    cls: 'structure', x: -950, z: 420, depthM: 0.22, severity: 'watch',
  },
];

const SUMMARY = { total: 2, critical: 1, watch: 1, assets: 2, peakM: 1.42 };

function mount({
  incidents = INCIDENTS,
  summary = SUMMARY,
  field = { anchored: true, stats: { max: 1.19 }, samples: [], bounds: { nx: 1, nz: 1 } },
  onIncident = () => {},
} = {}) {
  const root = new FakeEl('div');
  const panel = mountSimHud(root, {
    getField: () => field,
    getIncidents: () => incidents,
    getSummary: () => summary,
    onPreset: () => {},
    onSeed: () => {},
    onToggle: () => {},
    onIncident,
  });
  return { root, panel };
}

const incidentRows = (panel) => findAll(panel.els.incidents, byTestId('sim-incident'));

test('legend explains watch/critical bands and the asset ring', () => {
  const { panel } = mount();
  panel.els.toggle.click();
  const legend = panel.els.legend;
  const texts = findAll(legend, () => true).map((n) => n.textContent).filter(Boolean);
  assert.ok(texts.includes('SIM · LEGEND'));
  assert.ok(texts.includes('WATCH 0.10–0.50 M'), texts.join('|'));
  assert.ok(texts.includes('CRITICAL ≥0.50 M'), texts.join('|'));
  assert.ok(texts.includes('RING INCIDENT AT ASSET'), texts.join('|'));
  panel.dispose();
});

test('active scenario renders summary + clickable incident rows', () => {
  const clicked = [];
  const { panel } = mount({ onIncident: (incident) => clicked.push(incident) });
  panel.els.toggle.click();
  const state = createSimState({ seed: 'ui', preset: 'drawdown' });
  state.start({ preset: 'drawdown' });
  panel.render(state);

  assert.equal(panel.els.summary.textContent, '1 CRITICAL · 1 WATCH · 2 ASSETS · ASSET PEAK 1.42 M');
  assert.equal(panel.els.summary.dataset.severity, 'critical');
  const rows = incidentRows(panel);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].dataset.severity, 'critical');
  assert.equal(rows[0].dataset.assetKey, 't0:hall-scp-compressor');
  assert.deepEqual(findAll(rows[0], () => true).map((n) => n.textContent).filter(Boolean),
    ['CRIT', 'SCP compressor', '1.42 M']);
  assert.deepEqual(findAll(rows[1], () => true).map((n) => n.textContent).filter(Boolean),
    ['WATCH', 'Gas train 1', '0.22 M']);

  rows[0].click();
  assert.equal(clicked.length, 1);
  assert.equal(clicked[0].id, 'SIM-INC-01');
  panel.dispose();
});

test('FOCUS CRITICAL selects the highest critical incident', () => {
  const clicked = [];
  const { panel } = mount({ onIncident: (incident) => clicked.push(incident) });
  panel.els.toggle.click();
  const state = createSimState({ seed: 'ui', preset: 'drawdown' });
  state.start({ preset: 'drawdown' });
  panel.render(state);

  assert.equal(panel.els.focusCritical.disabled, false);
  panel.els.focusCritical.click();
  assert.equal(clicked.length, 1);
  assert.equal(clicked[0].severity, 'critical');
  assert.equal(clicked[0].id, 'SIM-INC-01');
  panel.dispose();
});

test('stopping sim clears incidents and summary but keeps the field', () => {
  const { panel } = mount();
  panel.els.toggle.click();
  const state = createSimState({ seed: 'ui', preset: 'drawdown' });
  state.start({ preset: 'drawdown' });
  panel.render(state);
  assert.equal(incidentRows(panel).length, 2);

  state.stop();
  panel.render(state);
  assert.equal(incidentRows(panel).length, 0);
  assert.equal(panel.els.summary.textContent, 'NO ACTIVE SCENARIO');
  assert.equal(panel.els.focusCritical.disabled, true);
  assert.match(panel.els.stats.textContent, /^PEAK FIELD 1\.19 M/);
  panel.dispose();
});

test('anchored field caption says MODELED · ASSET-ANCHORED, never survey', () => {
  const { panel } = mount();
  panel.els.toggle.click();
  const state = createSimState({ seed: 'ui', preset: 'drawdown' });
  state.start({ preset: 'drawdown' });
  panel.render(state);
  assert.equal(panel.els.caption.textContent, 'MODELED · ASSET-ANCHORED · 0–1.2 M · NOT SURVEY DATA');
  panel.dispose();
});

test('default row focus goes through __ring2 ops.select with {focus:true}', () => {
  const calls = [];
  globalThis.__ring2 = { ops: { select: (key, opts) => calls.push([key, opts]) } };
  try {
    const root = new FakeEl('div');
    const panel = mountSimHud(root, {
      getField: () => null,
      getIncidents: () => INCIDENTS,
      getSummary: () => SUMMARY,
    });
    const state = createSimState({ seed: 'ui', preset: 'drawdown' });
    state.start({ preset: 'drawdown' });
    panel.render(state);
    panel.els.focusCritical.click();
    assert.deepEqual(calls, [['t0:hall-scp-compressor', { focus: true }]]);
    panel.dispose();
  } finally {
    delete globalThis.__ring2;
  }
});

test('drawer CSS fills 380 px host and scrolls the incident list, token-only', () => {
  assert.match(simCss, /\.ring2-sim\.ops-hud__drawer-panel\s*\{[^}]*width:\s*100%/);
  assert.match(simCss, /\.ring2-sim__incidents\s*\{[^}]*overflow-y:\s*auto/);
  assert.match(simCss, /\.ring2-sim__incidents\s*\{[^}]*max-height:\s*176px/);
  assert.match(simCss, /\.ring2-sim__incidents\s*\{[^}]*padding-right:\s*2px/);
  // Summary wraps instead of clipping: five incident rows and the full
  // "ASSET PEAK …" phrase must be readable at 380 px.
  assert.match(simCss, /\.ring2-sim__summary\s*\{[^}]*white-space:\s*normal/);
  assert.match(simCss, /\.ring2-sim__summary\s*\{[^}]*overflow-wrap:\s*anywhere/);
  assert.doesNotMatch(simCss, /\.ring2-sim__summary\s*\{[^}]*text-overflow:\s*ellipsis/);
  assert.match(simCss, /\.ring2-sim__chip--critical\s*\{\s*color:\s*var\(--ops-red-critical\)/);
  assert.match(simCss, /\.ring2-sim__chip--watch\s*\{\s*color:\s*var\(--ops-amber-watch\)/);
  assert.doesNotMatch(simCss, /#[0-9a-f]{3,8}\b/i, 'sim.css must stay token-only');
});
