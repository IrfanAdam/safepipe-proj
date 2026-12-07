// src/ring2/ops/actions-panel.js — the human surface for Task 29.
//
// A docked HUD panel listing every fixture work order as an action with its
// three gates (REQUEST / APPROVE / EXECUTE) and the append-only audit below.
// The panel is a thin view over the pure pipeline (./actions.js): every click
// calls the pipeline, a refusal is shown verbatim as BLOCKED · <reason>, and
// the audit list is rendered from pipeline.audit() only. No local "approved"
// flags exist here, so the UI can never execute something the pipeline would
// refuse.
//
// mountActionsPanel(root, { pipeline, onEvent })
//   -> { refresh, els, dispose }
// onEvent({ phase, ok, reason, action, entry }) fires after every attempt so
// main.js can drive sound/haptics without this module importing audio.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]

import './actions.css';
import { statusLabel } from './actions.js';

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

const PRIORITY_ORDER = Object.freeze({ high: 0, med: 1, low: 2 });

/** Pure: one audit row's text — stable order, no locale drift. */
export function auditLine(entry) {
  if (!entry) return '—';
  const clock = String(entry.executedAt ?? '').slice(11, 19);
  return `#${String(entry.seq).padStart(2, '0')} · ${entry.woId} · ${entry.kind} · ${clock} UTC`;
}

/** Pure: the row summary a reviewer reads before approving. */
export function actionSummary(action) {
  if (!action) return '—';
  return `${action.woId} · ${action.assetKey} · ${String(action.priority ?? '—').toUpperCase()}`;
}

export function mountActionsPanel(root, { pipeline, onEvent = null } = {}) {
  if (!root) throw new Error('mountActionsPanel: root requires a DOM element');
  if (!pipeline) throw new Error('mountActionsPanel: pipeline is required');

  const panel = el('div', 'ops-hud__ops');
  panel.setAttribute('data-testid', 'ops-actions');
  panel.setAttribute('role', 'region');
  panel.setAttribute('aria-label', 'Work order approvals and audit');

  const head = el('div', 'ops-hud__ops-head');
  const title = el('span', 'ops-hud__ops-title', 'WORK ORDERS · APPROVAL');
  const counter = el('span', 'ops-hud__ops-count', '0/0');
  counter.setAttribute('data-testid', 'ops-actions-count');
  const collapse = el('button', 'ops-hud__ops-collapse', '–');
  collapse.type = 'button';
  collapse.setAttribute('aria-label', 'Collapse work order panel');
  collapse.setAttribute('aria-expanded', 'true');
  head.append(title, counter, collapse);
  panel.appendChild(head);

  const body = el('div', 'ops-hud__ops-body');
  panel.appendChild(body);

  const note = el(
    'div',
    'ops-hud__ops-note',
    'FIXTURE WO · APPROVE THEN EXECUTE · DEMO AUDIT',
  );
  note.title = 'FIXTURE work orders · approve then execute · demo audit';
  body.appendChild(note);

  const status = el('div', 'ops-hud__ops-status', 'Select an action.');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  status.setAttribute('data-testid', 'ops-actions-status');
  body.appendChild(status);

  // Queue header: names the scroller and reports the visible slice, so the
  // 16-row list reads as a scrollable queue rather than a truncated panel.
  const listWrap = el('div', 'ops-hud__ops-listwrap');
  const listHead = el('div', 'ops-hud__ops-listhead');
  const listLabel = el('span', 'ops-hud__ops-listlabel', 'QUEUE');
  const listRange = el('span', 'ops-hud__ops-listrange', '');
  listRange.setAttribute('data-testid', 'ops-actions-range');
  listRange.setAttribute('aria-hidden', 'true');
  const listMore = el('span', 'ops-hud__ops-listmore', '');
  listMore.setAttribute('data-testid', 'ops-actions-more');
  listMore.setAttribute('aria-hidden', 'true');
  listHead.append(listLabel, listRange, listMore);
  listWrap.appendChild(listHead);

  const list = el('div', 'ops-hud__ops-list');
  list.setAttribute('role', 'list');
  listWrap.appendChild(list);
  body.appendChild(listWrap);

  const auditHead = el('div', 'ops-hud__ops-audit-head');
  const auditTitle = el('span', 'ops-hud__ops-audit-title', 'AUDIT');
  const auditCount = el('span', 'ops-hud__ops-audit-count', '0');
  auditCount.setAttribute('data-testid', 'ops-audit-count');
  auditHead.append(auditTitle, auditCount);
  body.appendChild(auditHead);

  const auditList = el('ol', 'ops-hud__ops-audit');
  auditList.setAttribute('data-testid', 'ops-audit');
  body.appendChild(auditList);

  let collapsed = true;
  const applyCollapsed = () => {
    panel.classList.toggle('ops-hud__ops--collapsed', collapsed);
    collapse.textContent = collapsed ? '+' : '–';
    collapse.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    collapse.setAttribute('aria-label', collapsed ? 'Expand work order panel' : 'Collapse work order panel');
  };
  const setCollapsed = (next) => {
    collapsed = Boolean(next);
    applyCollapsed();
    if (!collapsed) scheduleRange();
    return collapsed;
  };
  collapse.addEventListener('click', () => setCollapsed(!collapsed));
  // Owner feedback: the approval queue opened expanded over the scene; it now
  // starts as a compact header (title + count + expand) and restores fully.
  applyCollapsed();

  const PHASES = Object.freeze([
    ['request', 'REQUEST'],
    ['approve', 'APPROVE'],
    ['execute', 'EXECUTE'],
  ]);

  const statusText = {
    draft: 'Requested? No — action is a draft.',
    requested: 'Requested · awaiting supervisor approval.',
    approved: 'Approved · ready to execute.',
    executed: 'Executed · audit entry written.',
  };

  let rows = new Map();

  // Scroll/focus stability: buildRows() and renderAudit() rebuild their lists
  // after every gate click, so the scroller offset (and the focused button)
  // must survive the rebuild instead of snapping back to the top.
  const captureScroller = (scroller, focusKeyOf) => {
    const top = Number(scroller.scrollTop) || 0;
    const active = globalThis.document?.activeElement ?? null;
    const inside = !!(active && typeof scroller.contains === 'function' && scroller.contains(active));
    return { top, focusKey: inside ? focusKeyOf(active) : null };
  };

  const restoreScroller = (scroller, saved, resolveFocus) => {
    if ((Number(scroller.scrollTop) || 0) !== saved.top) scroller.scrollTop = saved.top;
    if (!saved.focusKey) return;
    const node = resolveFocus(saved.focusKey);
    if (!node || typeof node.focus !== 'function') return;
    try { node.focus({ preventScroll: true }); } catch { node.focus(); }
  };

  const buttonFocusKey = (node) => {
    const phase = node?.dataset?.phase;
    if (!phase) return null;
    let row = node.parentElement ?? node.parent ?? null;
    while (row && !row.dataset?.actionId) row = row.parentElement ?? row.parent ?? null;
    return row?.dataset?.actionId ? `${row.dataset.actionId}:${phase}` : null;
  };

  function buildRows() {
    const saved = captureScroller(list, buttonFocusKey);
    list.textContent = '';
    rows = new Map();
    const actions = pipeline.list().sort(
      (a, b) => (PRIORITY_ORDER[a.priority] ?? 9) - (PRIORITY_ORDER[b.priority] ?? 9),
    );
    for (const action of actions) {
      const row = el('div', 'ops-hud__ops-row');
      row.setAttribute('data-action-id', action.id);
      row.setAttribute('data-status', action.status);
      row.setAttribute('role', 'listitem');

      const text = el('div', 'ops-hud__ops-rowtext');
      text.title = `${action.title} — ${actionSummary(action)}`;
      text.appendChild(el('div', 'ops-hud__ops-rowtitle', action.title));
      text.appendChild(el('div', 'ops-hud__ops-rowmeta', actionSummary(action)));
      row.appendChild(text);

      const chip = el('span', 'ops-hud__ops-chip', statusLabel(action.status));
      chip.setAttribute('data-testid', `ops-status-${action.id}`);
      row.appendChild(chip);

      const btns = el('div', 'ops-hud__ops-btns');
      const buttons = {};
      for (const [phase, label] of PHASES) {
        const b = el('button', `ops-hud__ops-btn ops-hud__ops-btn--${phase}`, label);
        b.type = 'button';
        b.setAttribute('data-phase', phase);
        b.setAttribute('aria-label', `${label} ${action.woId}`);
        // Executed actions cannot be re-requested/re-approved; EXECUTE stays
        // live so the audit's double-execute guard is visible if attempted.
        if (action.status === 'executed' && phase !== 'execute') b.disabled = true;
        b.addEventListener('click', () => run(phase, action.id));
        btns.appendChild(b);
        buttons[phase] = b;
      }
      row.appendChild(btns);
      list.appendChild(row);
      rows.set(action.id, { row, chip, buttons });
    }
    restoreScroller(list, saved, (key) => {
      const [actionId, phase] = key.split(':');
      return rows.get(actionId)?.buttons?.[phase] ?? null;
    });
  }

  function renderAudit() {
    const savedTop = Number(auditList.scrollTop) || 0;
    const entries = pipeline.audit();
    auditCount.textContent = String(entries.length);
    auditList.textContent = '';
    if (!entries.length) {
      const empty = el('li', 'ops-hud__ops-audit-empty', 'No executed actions.');
      auditList.appendChild(empty);
      auditList.scrollTop = savedTop;
      return;
    }
    for (const entry of entries.slice().reverse()) {
      const li = el('li', 'ops-hud__ops-audit-row', auditLine(entry));
      li.setAttribute('data-audit-seq', String(entry.seq));
      li.title = `${entry.title} · approved by ${entry.approvedBy ?? '—'}`;
      auditList.appendChild(li);
    }
    if ((Number(auditList.scrollTop) || 0) !== savedTop) auditList.scrollTop = savedTop;
  }

  // Visible-slice readout + edge fades: the queue is 16 rows, so the panel
  // must say "there is more" without relying on a hover-only scrollbar.
  function updateRange() {
    const total = list.children.length;
    listMore.textContent = '';
    if (!total) {
      listRange.textContent = '0 / 0';
      listWrap.classList.remove('ops-hud__ops-listwrap--more', 'ops-hud__ops-listwrap--less');
      return;
    }
    const viewH = list.clientHeight;
    if (!viewH) {
      // Layout not ready (or a non-layout test DOM): report the whole queue.
      listRange.textContent = `1–${total} / ${total}`;
      return;
    }
    const scrollTop = list.scrollTop || 0;
    const viewBottom = scrollTop + viewH;
    let first = 0;
    let last = 0;
    let clipped = false;
    const items = list.children;
    for (let i = 0; i < items.length; i += 1) {
      const row = items[i];
      const top = row.offsetTop;
      const bottom = top + row.offsetHeight;
      if (bottom > scrollTop + 1 && top < viewBottom - 1) {
        if (!first) first = i + 1;
        last = i + 1;
      }
      if (top < viewBottom - 1 && bottom > viewBottom + 1) clipped = true;
    }
    listRange.textContent = `${first || 1}–${last || total} / ${total}`;
    const hasMore = viewBottom < list.scrollHeight - 1;
    const hasLess = scrollTop > 1;
    const above = first > 1 ? first - 1 : 0;
    const below = hasMore && last < total ? total - last : 0;
    const cues = [];
    if (above) cues.push(`▲ ${above}`);
    if (below) cues.push(`▼ ${below}`);
    listMore.textContent = cues.join('  ');
    // Dim only a genuinely half-cut row; a clean row boundary keeps the
    // last row's buttons at full contrast and leaves the count to do the
    // talking.
    listWrap.classList.toggle('ops-hud__ops-listwrap--more', clipped);
    listWrap.classList.toggle('ops-hud__ops-listwrap--less', hasLess);
  }

  function scheduleRange() {
    const raf = globalThis.requestAnimationFrame;
    if (typeof raf === 'function') raf(updateRange);
    else updateRange();
  }

  const onResize = () => updateRange();
  list.addEventListener('scroll', updateRange, { passive: true });
  if (typeof globalThis.addEventListener === 'function') {
    globalThis.addEventListener('resize', onResize);
  }

  function refresh() {
    buildRows();
    renderAudit();
    const counts = pipeline.counts();
    counter.textContent = `${counts.executed}/${pipeline.list().length}`;
    scheduleRange();
  }

  function run(phase, id) {
    const res = pipeline[phase](id);
    if (res.ok) {
      status.textContent = `OK · ${phase} ${res.action.woId} — ${statusText[res.action.status] ?? statusLabel(res.action.status)}`;
      status.classList.remove('ops-hud__ops-status--blocked');
      status.classList.add('ops-hud__ops-status--ok');
    } else {
      status.textContent = `BLOCKED · ${phase} ${res.id} — ${res.reason}${res.status ? ` (${statusLabel(res.status)})` : ''}`;
      status.classList.remove('ops-hud__ops-status--ok');
      status.classList.add('ops-hud__ops-status--blocked');
    }
    refresh();
    if (typeof onEvent === 'function') {
      try {
        onEvent({ phase, ok: res.ok, reason: res.reason ?? null, action: pipeline.get(id) });
      } catch { /* feedback is best-effort */ }
    }
    return res;
  }

  // Docked before the HUD popovers so an open menu/cam panel paints on top.
  if (root.firstChild) root.insertBefore(panel, root.firstChild);
  else root.appendChild(panel);
  refresh();

  return {
    refresh,
    setCollapsed,
    isCollapsed: () => collapsed,
    els: {
      panel, body, status, list, listWrap, listRange, listMore, auditList, counter, auditCount, collapse,
    },
    dispose() {
      list.removeEventListener('scroll', updateRange);
      if (typeof globalThis.removeEventListener === 'function') {
        globalThis.removeEventListener('resize', onResize);
      }
      panel.remove();
    },
    _run: run, // test hook: drive a phase without synthesising a click
  };
}
