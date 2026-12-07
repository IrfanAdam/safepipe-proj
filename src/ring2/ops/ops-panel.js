// src/ring2/ops/ops-panel.js — WO list + crew list HUD (Tasks 27/28).
//
// The list is the text side of the spatial layer: 16 deterministic work-order
// fixtures (never "items"), each row keyed to its real asset, plus the three
// modelled crews with a live ping age. Clicking a row selects its asset and
// focuses it (the same round-trip the marker takes); clicking a crew marks the
// crew and its route.
//
// Styling is token-only (ops.css -> --ops-*). Pure formatting lives in
// ops/workorders.js + ops/crews.js so node can pin it without a DOM.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]

import './ops.css';
import { woRows, WO_META } from './workorders.js';
import { CREWS, formatPingAge } from './crews.js';

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const STATUS_LABEL = Object.freeze({
  open: 'OPEN',
  due: 'DUE',
  done: 'DONE',
});

/**
 * @param {HTMLElement} root `.ops-hud`
 * @param {object} opts
 * @param {object} opts.registry
 * @param {(wo:object, record:object)=>void} [opts.onWorkOrder]
 * @param {(crew:object)=>void} [opts.onCrew]
 * @param {(on:boolean)=>void} [opts.onTrails]
 * @param {()=>Array<object>} [opts.getCrewStates]
 */
export function mountOpsPanel(root, {
  registry = null,
  onWorkOrder = null,
  onCrew = null,
  onTrails = null,
  getCrewStates = null,
} = {}) {
  if (!root) throw new Error('mountOpsPanel: root element required');

  const panel = el('div', 'ops-panel');
  panel.setAttribute('data-testid', 'ops-panel');

  const head = el('div', 'ops-panel__head');
  head.appendChild(el('span', 'ops-panel__title', 'OPS · WORK ORDERS'));
  const trailsBtn = el('button', 'ops-panel__trails', 'TRAILS ON');
  trailsBtn.type = 'button';
  trailsBtn.setAttribute('data-testid', 'ops-trails-toggle');
  head.appendChild(trailsBtn);
  panel.appendChild(head);

  const note = el('div', 'ops-panel__note', `FIXTURE · ${WO_META.count} deterministic WOs — not real maintenance records`);
  note.setAttribute('data-testid', 'ops-wo-note');
  panel.appendChild(note);

  const list = el('div', 'ops-wo-list');
  list.setAttribute('data-testid', 'ops-wo-list');
  panel.appendChild(list);

  const crewHead = el('div', 'ops-panel__head ops-panel__head--crew');
  crewHead.appendChild(el('span', 'ops-panel__title', 'FIELD CREWS'));
  crewHead.appendChild(el('span', 'ops-panel__note-inline', 'FIXTURE · MODELED'));
  panel.appendChild(crewHead);

  const crewList = el('div', 'ops-crew-list');
  crewList.setAttribute('data-testid', 'ops-crew-list');
  panel.appendChild(crewList);

  root.appendChild(panel);

  let day = WO_META.windowDays;
  let selected = { asset: null, wo: null };
  let rows = woRows(day);
  let trailsOn = true;
  const rowEls = new Map();
  const crewEls = new Map();

  function renderRows() {
    list.textContent = '';
    rowEls.clear();
    for (const row of rows) {
      const record = registry?.byKey?.get?.(row.assetKey) ?? null;
      const btn = el('button', 'ops-wo-row');
      btn.type = 'button';
      btn.dataset.testid = 'ops-wo-row';
      btn.dataset.wo = row.id;
      btn.dataset.status = row.status;
      if (row.id === selected.wo) btn.dataset.selected = 'true';
      const top = el('span', 'ops-wo-row__top');
      top.appendChild(el('span', 'ops-wo-row__id', row.id.replace('wo-03-', 'WO-')));
      const chip = el('span', 'ops-wo-chip', STATUS_LABEL[row.status] ?? row.status.toUpperCase());
      chip.dataset.status = row.status;
      top.appendChild(chip);
      btn.appendChild(top);
      btn.appendChild(el('span', 'ops-wo-row__title', row.title));
      btn.appendChild(el('span', 'ops-wo-row__asset', record?.name ?? row.assetKey));
      const bar = el('span', 'ops-wo-row__bar');
      const fill = el('span', 'ops-wo-row__fill');
      fill.style.width = `${Math.round((Number(row.progress) || 0) * 100)}%`;
      bar.appendChild(fill);
      btn.appendChild(bar);
      btn.addEventListener('click', () => {
        selectRow(row, record);
      });
      list.appendChild(btn);
      rowEls.set(row.id, btn);
    }
  }

  function renderCrews(states = null) {
    const listStates = states ?? getCrewStates?.() ?? [];
    crewList.textContent = '';
    crewEls.clear();
    for (const crew of CREWS) {
      const state = listStates.find((s) => s.id === crew.id) ?? {
        id: crew.id, label: crew.label, status: '—', headingDeg: 0,
        pingAgeMs: 0, stale: false, moving: false,
      };
      const btn = el('button', 'ops-crew-row');
      btn.type = 'button';
      btn.dataset.testid = 'ops-crew-row';
      btn.dataset.crew = crew.id;
      btn.dataset.stale = state.stale ? 'true' : 'false';
      const top = el('span', 'ops-crew-row__top');
      top.appendChild(el('span', 'ops-crew-row__id', state.label ?? crew.label));
      top.appendChild(el('span', 'ops-crew-row__status', String(state.status).toUpperCase()));
      btn.appendChild(top);
      const meta = el('span', 'ops-crew-row__meta');
      meta.appendChild(el('span', 'ops-crew-row__age', `PING ${formatPingAge(state.pingAgeMs)}`));
      meta.appendChild(el('span', 'ops-crew-row__head', `HDG ${Math.round(state.headingDeg) || 0}°`));
      btn.appendChild(meta);
      btn.addEventListener('click', () => {
        try { onCrew?.(state, crew); } catch { /* selection is best-effort */ }
      });
      crewList.appendChild(btn);
      crewEls.set(crew.id, btn);
    }
  }

  function selectRow(row, record) {
    selected = { asset: row.assetKey, wo: row.id };
    for (const [id, node] of rowEls) node.dataset.selected = id === row.id ? 'true' : 'false';
    try { onWorkOrder?.(row.fixture ?? row, record); } catch { /* selection is best-effort */ }
  }

  function setDay(next) {
    const n = Number(next);
    if (!Number.isFinite(n)) return day;
    day = Math.max(0, Math.min(WO_META.windowDays, n));
    rows = woRows(day);
    renderRows();
    return day;
  }

  function setFeedState(state) {
    if (!state) return;
    if (Array.isArray(state.workOrders)) {
      rows = woRows(day, state.workOrders);
      renderRows();
    }
  }

  function setSelected(next = {}) {
    selected = { asset: next.asset ?? null, wo: next.wo ?? null };
    for (const [id, node] of rowEls) node.dataset.selected = id === selected.wo ? 'true' : 'false';
    return { ...selected };
  }

  function setCrewStates(states) {
    renderCrews(states);
    return states;
  }

  function onTrailsClick() {
    trailsOn = !trailsOn;
    trailsBtn.textContent = trailsOn ? 'TRAILS ON' : 'TRAILS OFF';
    trailsBtn.dataset.on = trailsOn ? 'true' : 'false';
    try { onTrails?.(trailsOn); } catch { /* toggle is best-effort */ }
  }

  trailsBtn.addEventListener('click', onTrailsClick);

  renderRows();
  renderCrews();

  const timer = setInterval(() => {
    try {
      renderCrews(getCrewStates?.() ?? null);
    } catch { /* a bad tick never breaks the HUD */ }
  }, 1000);
  if (timer && typeof timer.unref === 'function') timer.unref();

  return {
    el: panel,
    setDay,
    setFeedState,
    setSelected,
    setCrewStates,
    els: { panel, list, crewList, trailsBtn, note },
    dispose() {
      clearInterval(timer);
      panel.remove();
    },
  };
}
