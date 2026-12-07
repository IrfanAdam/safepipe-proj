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
import { PREVIEW_MAX_DEPTH_M } from './subsidence.js';
import { PRESET_ORDER, resolvePreset } from './presets.js';
import { simWatermark } from './sim-state.js';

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

export function mountSimHud(root, { getField = () => null, onPreset = () => {}, onSeed = () => {}, onToggle = () => {} } = {}) {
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
  body.appendChild(el('div', 'ring2-sim__caption', 'MODELED SUBSIDENCE · 0–2 M · NOT SURVEY DATA'));
  const stats = el('div', 'ring2-sim__stats', 'PEAK — · SEED —');
  stats.setAttribute('data-testid', 'sim-stats');
  body.appendChild(stats);
  body.appendChild(el('div', 'ring2-sim__note', 'same seed → same field'));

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
    for (let iz = 0; iz < nz; iz++) {
      for (let ix = 0; ix < nx; ix++) {
        const depth = field.samples[iz * nx + ix];
        const t = Math.min(1, Math.max(0, depth / PREVIEW_MAX_DEPTH_M));
        ctx.globalAlpha = 0.06 + 0.92 * t;
        ctx.fillStyle = t > 0.6 ? hot : warm;
        ctx.fillRect(ix * cw, iz * ch, Math.ceil(cw), Math.ceil(ch));
      }
    }
    ctx.globalAlpha = 1;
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
    stats.textContent = `PEAK ${Number.isFinite(peak) ? peak.toFixed(2) : '—'} M · SEED ${snap?.seedHex ?? '—'}`;
    drawPreview(field);
  }

  return {
    els: { panel, body, head, toggle, wm, wmText, wmDetail, preview, stats, seedInput, runBtn, clock, buttons },
    render,
    setCollapsed,
    isCollapsed: () => collapsed,
    dispose() {
      try { panel.remove(); } catch { /* teardown is best-effort */ }
      try { wm.remove(); } catch { /* teardown is best-effort */ }
    },
  };
}
