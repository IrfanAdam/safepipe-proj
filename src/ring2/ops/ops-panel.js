// src/ring2/ops/ops-panel.js — WO list + crew list HUD (Tasks 27/28).
//
// The list is the text side of the spatial layer: 16 deterministic work-order
// fixtures (never "items"), each row keyed to its real asset, plus the three
// modelled crews with a live ping age. Clicking a row selects its asset and
// focuses it (the same round-trip the marker takes); clicking a crew marks the
// crew (its dot on the map is the only spatial claim).
//
// Styling is token-only (ops.css -> --ops-*). Pure formatting lives in
// ops/workorders.js + ops/crews.js so node can pin it without a DOM.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]

import './ops.css';
import { woRows, WO_META } from './workorders.js';
import { CREWS, formatPingAge } from './crews.js';
import { OPS_MARKERS, OPS_MARKER_TYPES } from './markers.js';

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
 * @param {()=>Array<object>} [opts.getCrewStates]
 */
export function mountOpsPanel(root, {
  registry = null,
  onWorkOrder = null,
  onCrew = null,
  getCrewStates = null,
} = {}) {
  if (!root) throw new Error('mountOpsPanel: root element required');

  const panel = el('div', 'ops-panel');
  panel.setAttribute('data-testid', 'ops-panel');

  const head = el('div', 'ops-panel__head');
  head.appendChild(el('span', 'ops-panel__title', 'OPS · WORK ORDERS'));
  // Collapsed state must still answer "how much is in here?": the badge is
  // the WO count and its tooltip carries the crew count. No route-line toggle
  // lives here any more — the map draws no crew routes to switch off.
  const count = el('span', 'ops-panel__count', String(WO_META.count));
  count.setAttribute('data-testid', 'ops-wo-count');
  count.title = `${WO_META.count} work orders · ${CREWS.length} field crews`;
  head.appendChild(count);
  const toggle = el('button', 'ops-panel__toggle', '+');
  toggle.type = 'button';
  toggle.setAttribute('data-testid', 'ops-panel-toggle');
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-label', 'Expand work orders panel');
  head.appendChild(toggle);
  panel.appendChild(head);

  const body = el('div', 'ops-panel__body');
  panel.appendChild(body);

  const note = el('div', 'ops-panel__note', `FIXTURE · ${WO_META.count} deterministic WOs — not real maintenance records`);
  note.setAttribute('data-testid', 'ops-wo-note');
  body.appendChild(note);

  /* MARKER KEY — the 20px map/twin glyphs carry a one-letter key (C/V/T/W);
   * this block spells each placed type out with its hatch swatch + count, and
   * states the two non-hatch marks honestly (modelled crews; red = modelled
   * incident for the SIM lane, never a live incident feed). */
  const markerKey = el('div', 'ops-marker-key');
  markerKey.setAttribute('data-testid', 'ops-marker-key');
  markerKey.appendChild(el('div', 'ops-marker-key__head', 'MARKER KEY'));
  const placedCounts = {};
  for (const marker of OPS_MARKERS) {
    placedCounts[marker.type] = (placedCounts[marker.type] ?? 0) + 1;
  }
  for (const [type, sig] of Object.entries(OPS_MARKER_TYPES)) {
    const count = placedCounts[type] ?? 0;
    if (!count) continue;
    const row = el('div', 'ops-marker-key__row');
    row.dataset.type = type;
    const swatch = el('span', 'ops-marker-key__swatch');
    swatch.style.setProperty('--hatch-angle', `${sig.angle}deg`);
    swatch.style.setProperty('--hatch-gap', `${Math.max(3, sig.spacing / 3)}px`);
    swatch.style.setProperty('--mark-shape', sig.shape === 'circle' ? '50%' : '2px');
    swatch.appendChild(el('span', 'ops-marker-key__glyph', sig.short ?? sig.label));
    row.appendChild(swatch);
    row.appendChild(el('span', 'ops-marker-key__label', sig.label));
    row.appendChild(el('span', 'ops-marker-key__count', `×${count}`));
    markerKey.appendChild(row);
  }
  const crewKey = el('div', 'ops-marker-key__row');
  crewKey.appendChild(el('span', 'ops-marker-key__swatch ops-marker-key__swatch--crew'));
  crewKey.appendChild(el('span', 'ops-marker-key__label', 'CREW · MODELLED'));
  crewKey.appendChild(el('span', 'ops-marker-key__count', `×${CREWS.length}`));
  markerKey.appendChild(crewKey);
  const incidentKey = el('div', 'ops-marker-key__row ops-marker-key__row--incident');
  incidentKey.appendChild(el('span', 'ops-marker-key__swatch ops-marker-key__swatch--incident'));
  incidentKey.appendChild(el('span', 'ops-marker-key__label', 'RED = MODELED INCIDENT (SIM)'));
  markerKey.appendChild(incidentKey);
  body.appendChild(markerKey);

  const list = el('div', 'ops-wo-list');
  list.setAttribute('data-testid', 'ops-wo-list');
  body.appendChild(list);

  const crewHead = el('div', 'ops-panel__head ops-panel__head--crew');
  crewHead.appendChild(el('span', 'ops-panel__title', 'FIELD CREWS'));
  crewHead.appendChild(el('span', 'ops-panel__note-inline', 'FIXTURE · MODELED'));
  body.appendChild(crewHead);

  const crewList = el('div', 'ops-crew-list');
  crewList.setAttribute('data-testid', 'ops-crew-list');
  body.appendChild(crewList);

  root.appendChild(panel);

  // Owner feedback: the overlay opened fully expanded over the scene. It now
  // starts as a header only; everything inside __body is restored untouched.
  let collapsed = true;
  panel.dataset.collapsed = 'true';
  function setCollapsed(next) {
    collapsed = Boolean(next);
    panel.dataset.collapsed = collapsed ? 'true' : 'false';
    toggle.textContent = collapsed ? '+' : '–';
    toggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    toggle.setAttribute('aria-label', collapsed ? 'Expand work orders panel' : 'Collapse work orders panel');
    return collapsed;
  }
  toggle.addEventListener('click', () => setCollapsed(!collapsed));
  setCollapsed(true);

  let day = WO_META.windowDays;
  let selected = { asset: null, wo: null };
  let rows = woRows(day);
  const rowEls = new Map();
  const crewEls = new Map();

  // ---------- scroll stability ----------
  // Rebuilding a list must never move the reader. Capture the scroller offset
  // plus the focused row key before the DOM churn, then put both back after it.
  function captureScroller(scroller, keyOf) {
    const top = Number(scroller.scrollTop) || 0;
    const active = globalThis.document?.activeElement ?? null;
    const inside = !!(active && typeof scroller.contains === 'function' && scroller.contains(active));
    return { top, focusKey: inside ? keyOf(active) : null };
  }

  function restoreScroller(scroller, saved, resolve) {
    if ((Number(scroller.scrollTop) || 0) !== saved.top) scroller.scrollTop = saved.top;
    if (!saved.focusKey) return;
    const node = resolve(saved.focusKey);
    if (node && typeof node.focus === 'function') {
      try { node.focus({ preventScroll: true }); } catch { node.focus(); }
    }
  }

  function renderRows() {
    const saved = captureScroller(list, (node) => node.dataset?.wo ?? null);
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
    restoreScroller(list, saved, (id) => rowEls.get(id));
  }

  // Crews tick every second, so their rows are updated IN PLACE: row nodes are
  // created once and only their text/dataset changes. Rebuilding the list here
  // reset crewList.scrollTop every second (the reported scroll jump).
  function crewRow(crew) {
    let ref = crewEls.get(crew.id);
    if (ref) return ref;
    const btn = el('button', 'ops-crew-row');
    btn.type = 'button';
    btn.dataset.testid = 'ops-crew-row';
    btn.dataset.crew = crew.id;
    const top = el('span', 'ops-crew-row__top');
    const id = el('span', 'ops-crew-row__id', crew.label);
    const status = el('span', 'ops-crew-row__status', '—');
    top.appendChild(id);
    top.appendChild(status);
    btn.appendChild(top);
    const meta = el('span', 'ops-crew-row__meta');
    const age = el('span', 'ops-crew-row__age', 'PING —');
    const headDeg = el('span', 'ops-crew-row__head', 'HDG 0°');
    meta.appendChild(age);
    meta.appendChild(headDeg);
    btn.appendChild(meta);
    ref = { btn, id, status, age, heading: headDeg, state: null };
    btn.addEventListener('click', () => {
      try { onCrew?.(ref.state, crew); } catch { /* selection is best-effort */ }
    });
    crewEls.set(crew.id, ref);
    crewList.appendChild(btn);
    return ref;
  }

  function renderCrews(states = null) {
    const listStates = states ?? getCrewStates?.() ?? [];
    for (const crew of CREWS) {
      const state = listStates.find((s) => s.id === crew.id) ?? {
        id: crew.id, label: crew.label, status: '—', headingDeg: 0,
        pingAgeMs: 0, stale: false, moving: false,
      };
      const ref = crewRow(crew);
      ref.state = state;
      ref.btn.dataset.stale = state.stale ? 'true' : 'false';
      const label = String(state.label ?? crew.label);
      if (ref.id.textContent !== label) ref.id.textContent = label;
      const status = String(state.status).toUpperCase();
      if (ref.status.textContent !== status) ref.status.textContent = status;
      const age = `PING ${formatPingAge(state.pingAgeMs)}`;
      if (ref.age.textContent !== age) ref.age.textContent = age;
      const heading = `HDG ${Math.round(state.headingDeg) || 0}°`;
      if (ref.heading.textContent !== heading) ref.heading.textContent = heading;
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
    setCollapsed,
    isCollapsed: () => collapsed,
    els: { panel, head, body, list, crewList, note, toggle, count },
    dispose() {
      clearInterval(timer);
      panel.remove();
    },
  };
}
