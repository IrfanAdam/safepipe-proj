/* src/ring2/sim/hud-sim.js — Phase 04 sim panel, field preview + watermark.
 *
 * The panel is a MODELED-scenario instrument, never a live feed: every label
 * says MODELED, the preview caption says "not survey data", and the persistent
 * SIMULATED watermark is driven by sim-state.js (`simWatermark`) so it cannot
 * disagree with the active-clock rule. The panel paints its own bounded
 * preview canvas and never touches the scene, land or water materials.
 *
 * mountSimHud(root, { getField, onPreset, onSeed, onToggle })
 *   -> { els, render(state), dispose }
 *
 * [plan:2026-10-13_233337-ops3d-twin-work.md#phase-04]
 */
import './sim.css';
import { PRESET_ORDER, resolvePreset } from './presets.js';
import { simWatermark } from './sim-state.js';
import { SIM_INCIDENT_THRESHOLDS } from './incidents.js';

const fmtM = (v, digits = 2) => (Number.isFinite(Number(v)) ? Number(v).toFixed(digits) : '—');

/** Focus a real asset: prefer the ops selector (it takes {focus}), else the
 * plain __ring2.selectAsset probe that only sets the selection. */
function focusAsset(assetKey) {
  if (!assetKey) return null;
  try {
    const api = globalThis.__ring2;
    if (!api) return null;
    const opsSelect = api.ops?.select;
    if (typeof opsSelect === 'function') return opsSelect(assetKey, { focus: true });
    const select = api.selectAsset;
    if (typeof select === 'function') {
      return select.length >= 2 ? select(assetKey, { focus: true }) : select(assetKey);
    }
  } catch { /* selection is best-effort; the panel still shows the row */ }
  return null;
}

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

const tokenColor = (node, name, fallback) => {
  try {
    const v = getComputedStyle(node).getPropertyValue(name).trim();
    return v || fallback;
  } catch {
    return fallback;
  }
};

export function mountSimHud(root, {
  getField = () => null,
  getIncidents = () => [],
  getSummary = () => null,
  onPreset = () => {},
  onSeed = () => {},
  onToggle = () => {},
  onIncident = (incident) => focusAsset(incident?.assetKey),
} = {}) {
  if (!root) throw new Error('mountSimHud: root requires a DOM element');

  const panel = el('div', 'ring2-sim');
  panel.setAttribute('data-testid', 'sim-panel');
  panel.dataset.active = 'false';

  const head = el('div', 'ring2-sim__head');
  head.appendChild(el('span', 'ring2-sim__title', 'SIMULATION'));
  const badge = el('span', 'ring2-sim__badge', 'MODELED');
  badge.setAttribute('data-testid', 'sim-modeled');
  head.appendChild(badge);
  const toggle = el('button', 'ring2-sim__toggle', '+');
  toggle.type = 'button';
  toggle.setAttribute('data-testid', 'sim-toggle');
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-label', 'Expand simulation panel');
  head.appendChild(toggle);
  panel.appendChild(head);

  // Everything the operator can change lives in __body so the panel can open
  // as a MODELED header only; expanding restores each control untouched.
  const body = el('div', 'ring2-sim__body');
  panel.appendChild(body);

  const presets = el('div', 'ring2-sim__presets');
  const buttons = new Map();
  for (const name of PRESET_ORDER) {
    const p = resolvePreset(name);
    const btn = el('button', 'ring2-sim__preset', p.label);
    btn.type = 'button';
    btn.dataset.preset = name;
    btn.title = p.subtitle;
    btn.setAttribute('aria-pressed', 'false');
    btn.addEventListener('click', () => onPreset(name));
    buttons.set(name, btn);
    presets.appendChild(btn);
  }
  body.appendChild(presets);

  const seedRow = el('div', 'ring2-sim__row');
  const seedLabel = el('label', 'ring2-sim__seed');
  seedLabel.appendChild(el('span', 'ring2-sim__k', 'SEED'));
  const seedInput = el('input', 'ring2-sim__seed-input');
  seedInput.type = 'text';
  seedInput.setAttribute('data-testid', 'sim-seed');
  seedInput.setAttribute('aria-label', 'Simulation seed');
  seedLabel.appendChild(seedInput);
  seedRow.appendChild(seedLabel);
  const applyBtn = el('button', 'ring2-sim__apply', 'APPLY');
  applyBtn.type = 'button';
  applyBtn.addEventListener('click', () => onSeed(seedInput.value));
  seedInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') onSeed(seedInput.value);
  });
  seedRow.appendChild(applyBtn);
  body.appendChild(seedRow);

  const runRow = el('div', 'ring2-sim__row');
  const runBtn = el('button', 'ring2-sim__run', 'RUN SIM');
  runBtn.type = 'button';
  runBtn.setAttribute('data-testid', 'sim-run');
  runBtn.addEventListener('click', () => onToggle());
  runRow.appendChild(runBtn);
  const clock = el('span', 'ring2-sim__clock', 'LIVE');
  clock.setAttribute('data-testid', 'sim-clock');
  runRow.appendChild(clock);
  body.appendChild(runRow);

  const preview = el('canvas', 'ring2-sim__preview');
  preview.width = 168;
  preview.height = 112;
  preview.setAttribute('data-testid', 'sim-preview');
  body.appendChild(preview);
  const caption = el('div', 'ring2-sim__caption', 'MODELED SUBSIDENCE · 0–2 M · NOT SURVEY DATA');
  caption.setAttribute('data-testid', 'sim-caption');
  body.appendChild(caption);
  const stats = el('div', 'ring2-sim__stats', 'PEAK — · SEED —');
  stats.setAttribute('data-testid', 'sim-stats');
  body.appendChild(stats);
  body.appendChild(el('div', 'ring2-sim__note', 'same seed → same field'));

  /* Owner ask: the heat overlay must say what the colours mean and which real
   * parts are affected. Legend values come from SIM_INCIDENT_THRESHOLDS so the
   * copy can never drift from derivation. */
  const legend = el('div', 'ring2-sim__legend');
  legend.setAttribute('data-testid', 'sim-legend');
  legend.appendChild(el('div', 'ring2-sim__legend-title', 'SIM · LEGEND'));
  const legendRow = (swatchCls, label) => {
    const row = el('div', 'ring2-sim__legend-row');
    row.appendChild(el('span', `ring2-sim__sw ${swatchCls}`));
    row.appendChild(el('span', 'ring2-sim__legend-text', label));
    return row;
  };
  const watchBand = `${fmtM(SIM_INCIDENT_THRESHOLDS.watchM)}–${fmtM(SIM_INCIDENT_THRESHOLDS.criticalM)} M`;
  const criticalBand = `≥${fmtM(SIM_INCIDENT_THRESHOLDS.criticalM)} M`;
  legend.appendChild(legendRow('ring2-sim__sw--watch', `WATCH ${watchBand}`));
  legend.appendChild(legendRow('ring2-sim__sw--critical', `CRITICAL ${criticalBand}`));
  legend.appendChild(legendRow('ring2-sim__sw--ring', 'RING INCIDENT AT ASSET'));
  body.appendChild(legend);

  const summary = el('div', 'ring2-sim__summary', 'NO ACTIVE SCENARIO');
  summary.setAttribute('data-testid', 'sim-summary');
  body.appendChild(summary);

  const incidentHead = el('div', 'ring2-sim__incident-head');
  incidentHead.appendChild(el('span', 'ring2-sim__incident-title', 'INCIDENTS'));
  const focusCritical = el('button', 'ring2-sim__focus', 'FOCUS CRITICAL');
  focusCritical.type = 'button';
  focusCritical.setAttribute('data-testid', 'sim-focus-critical');
  focusCritical.disabled = true;
  incidentHead.appendChild(focusCritical);
  body.appendChild(incidentHead);

  const incidentsList = el('div', 'ring2-sim__incidents');
  incidentsList.setAttribute('data-testid', 'sim-incidents');
  body.appendChild(incidentsList);

  let lastIncidents = [];

  root.appendChild(panel);

  // Owner feedback: SIMULATION opened as a full instrument stack over the
  // scene. It now starts as SIMULATION + MODELED + expand, and the whole body
  // (presets/seed/run/preview/stats/note) returns exactly as built.
  let collapsed = true;
  panel.dataset.collapsed = 'true';
  function setCollapsed(next) {
    collapsed = Boolean(next);
    panel.dataset.collapsed = collapsed ? 'true' : 'false';
    toggle.textContent = collapsed ? '+' : '–';
    toggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    toggle.setAttribute('aria-label', collapsed ? 'Expand simulation panel' : 'Collapse simulation panel');
    return collapsed;
  }
  toggle.addEventListener('click', () => setCollapsed(!collapsed));
  setCollapsed(true);

  const wm = el('div', 'ring2-sim__watermark');
  wm.setAttribute('data-testid', 'sim-watermark');
  wm.hidden = true;
  const wmText = el('span', 'ring2-sim__watermark-text', '');
  const wmDetail = el('span', 'ring2-sim__watermark-detail', '');
  wm.appendChild(wmText);
  wm.appendChild(wmDetail);
  root.appendChild(wm);

  const ctx = preview.getContext ? preview.getContext('2d') : null;

  function drawPreview(field) {
    if (!ctx) return;
    ctx.clearRect(0, 0, preview.width, preview.height);
    if (!field || !Array.isArray(field.samples)) return;
    const { nx, nz } = field.bounds;
    const cw = preview.width / nx;
    const ch = preview.height / nz;
    const hot = tokenColor(preview, '--sim-field-hot', 'gray');
    const warm = tokenColor(preview, '--sim-field-warm', 'gray');
    const criticalM = SIM_INCIDENT_THRESHOLDS.criticalM;
    for (let iz = 0; iz < nz; iz++) {
      for (let ix = 0; ix < nx; ix++) {
        const depth = field.samples[iz * nx + ix];
        /* Same absolute rule as the 3D overlay: red ONLY at critical depth. */
        const t = Math.min(1, Math.max(0, depth / criticalM));
        ctx.globalAlpha = 0.06 + 0.92 * t;
        ctx.fillStyle = depth >= criticalM ? hot : warm;
        ctx.fillRect(ix * cw, iz * ch, Math.ceil(cw), Math.ceil(ch));
      }
    }
    ctx.globalAlpha = 1;
  }

  function renderIncidentRows(list) {
    incidentsList.textContent = '';
    lastIncidents = Array.isArray(list) ? list : [];
    for (const incident of lastIncidents) {
      const severity = incident.severity === 'critical' ? 'critical' : 'watch';
      const row = el('button', `ring2-sim__incident ring2-sim__incident--${severity}`);
      row.type = 'button';
      row.setAttribute('data-testid', 'sim-incident');
      row.dataset.incidentId = incident.id ?? '';
      row.dataset.assetKey = incident.assetKey ?? '';
      row.dataset.severity = severity;
      row.setAttribute('aria-label', `${severity} incident at ${incident.assetName ?? incident.assetKey} — ${fmtM(incident.depthM)} metres modelled — focus asset`);
      const chip = el('span', `ring2-sim__chip ring2-sim__chip--${severity}`, severity === 'critical' ? 'CRIT' : 'WATCH');
      const name = el('span', 'ring2-sim__incident-name', incident.assetName ?? incident.assetKey ?? '—');
      name.title = name.textContent;
      const depth = el('span', 'ring2-sim__incident-depth', `${fmtM(incident.depthM)} M`);
      row.appendChild(chip);
      row.appendChild(name);
      row.appendChild(depth);
      row.addEventListener('click', () => onIncident(incident));
      incidentsList.appendChild(row);
    }
    const criticals = lastIncidents.filter((i) => i.severity === 'critical');
    focusCritical.disabled = criticals.length === 0;
    return lastIncidents.length;
  }

  focusCritical.addEventListener('click', () => {
    const critical = lastIncidents.find((i) => i.severity === 'critical');
    if (critical) onIncident(critical);
  });

  function formatSummary(summaryState) {
    if (!summaryState) return 'NO ACTIVE SCENARIO';
    return `${summaryState.critical | 0} CRITICAL · ${summaryState.watch | 0} WATCH · ` +
      `${summaryState.assets | 0} ASSETS · ASSET PEAK ${fmtM(summaryState.peakM)} M`;
  }

  function render(state) {
    const wmState = simWatermark(state);
    wm.hidden = !wmState.visible;
    wmText.textContent = wmState.text;
    wmDetail.textContent = wmState.detail;
    panel.dataset.active = state?.active ? 'true' : 'false';
    const snap = state?.snapshot ? state.snapshot() : null;
    for (const [name, btn] of buttons) {
      const on = snap?.preset === name;
      btn.classList.toggle('ring2-sim__preset--on', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    if (document.activeElement !== seedInput) seedInput.value = snap?.seed ?? '';
    runBtn.textContent = state?.active ? 'STOP SIM' : 'RUN SIM';
    runBtn.classList.toggle('ring2-sim__run--on', !!state?.active);
    clock.textContent = state?.active ? (snap?.simClock ?? 'T+0d 00:00') : 'LIVE';
    const field = getField();
    const peak = field?.stats?.max;
    stats.textContent = `PEAK FIELD ${Number.isFinite(peak) ? peak.toFixed(2) : '—'} M · SEED ${snap?.seedHex ?? '—'}`;
    const peakLabel = Number.isFinite(peak) ? (Math.ceil(Number(peak) * 10) / 10).toFixed(1) : '—';
    caption.textContent = `${field?.anchored ? 'MODELED · ASSET-ANCHORED' : 'MODELED SUBSIDENCE'} · 0–${peakLabel} M · NOT SURVEY DATA`;
    const active = !!state?.active;
    const incidents = active ? (getIncidents() ?? []) : [];
    const summaryState = active ? getSummary() : null;
    summary.textContent = formatSummary(summaryState);
    summary.dataset.severity = summaryState?.critical > 0 ? 'critical' : (summaryState ? 'watch' : 'idle');
    renderIncidentRows(incidents);
    drawPreview(field);
  }

  return {
    els: {
      panel, body, head, toggle, wm, wmText, wmDetail, preview, stats, seedInput, runBtn, clock, buttons,
      caption, legend, summary, incidents: incidentsList, focusCritical,
    },
    render,
    setCollapsed,
    isCollapsed: () => collapsed,
    dispose() {
      try { panel.remove(); } catch { /* teardown is best-effort */ }
      try { wm.remove(); } catch { /* teardown is best-effort */ }
    },
  };
}
