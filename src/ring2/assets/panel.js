// src/ring2/assets/panel.js — named-asset detail panel (Phase 02 UI lane).
//
// The picker answers "what did I click"; this panel is where the answer is
// read. Pure formatting/filtering (formatAsset / filterAssets) lives here so
// node can pin every field without a DOM, and mountAssetPanel owns the one
// DOM surface: a hidden-by-default card with name, class/kind, tier + source
// chips, 6-decimal lat/lon, dims, the stable key, a FOCUS button and a
// compact filter list. Filtering NEVER invents a record: it searches the
// committed registry by name / key / kind and caps at 8 rows.
//
// Styling is token-only (design-system/ops-tokens.css); the stylesheet is
// imported beside this module so the harness needs no HTML change.
//
// mountAssetPanel(root, { registry, onFocus, onClose })
//   -> { show(record), hide, els, dispose }
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-02]

import './hud-assets.css';
import { labelOf, isUnnamed } from './contract.js';

const TIER_LABELS = Object.freeze({
  derived: 'DERIVED',
  reconstructed: 'RECONSTRUCTED',
  approximated: 'APPROXIMATED',
});

const SOURCE_LABELS = Object.freeze({
  osm: 'OSM',
  board: 'BOARD',
});

export const FILTER_LIMIT = 8;

const fancy = (value) => String(value ?? '').replace(/_/g, ' ');

/**
 * Panel-ready fields for one registry record. Pure; never throws on a record
 * that lacks optional dims (h/w/d/r) — those simply drop out of the dims line.
 *
 * @param {object} record asset record (CONTRACT.md shape)
 * @returns {{title,subtitle,tierLabel,sourceLabel,coords,dims,key,nameSource,unnamed}}
 */
export function formatAsset(record) {
  const r = record ?? {};
  const lat = Number(r.lat);
  const lon = Number(r.lon);
  const coords = Number.isFinite(lat) && Number.isFinite(lon)
    ? `${lat.toFixed(6)}, ${lon.toFixed(6)}`
    : '—';

  const dims = [];
  const push = (label, value, unit = '') => {
    const n = Number(value);
    if (!Number.isFinite(n)) return;
    dims.push(`${label} ${n.toFixed(1)}${unit}`);
  };
  push('H', r.h, ' m');
  push('W', r.w, ' m');
  push('D', r.d, ' m');
  push('R', r.r, ' m');

  const cls = fancy(r.cls);
  const kind = fancy(r.kind);
  const subtitle = [cls ? cls.toUpperCase() : '—', kind].filter(Boolean).join(' · ');

  return {
    title: labelOf(r) ?? String(r.key ?? '—'),
    subtitle: subtitle || '—',
    tierLabel: TIER_LABELS[r.tier] ?? String(r.tier ?? '—').toUpperCase(),
    sourceLabel: SOURCE_LABELS[r.source] ?? String(r.source ?? '—').toUpperCase(),
    coords,
    dims: dims.join(' · ') || '—',
    key: String(r.key ?? '—'),
    nameSource: r.nameSource ?? null,
    unnamed: isUnnamed(r),
  };
}

/**
 * Case-insensitive search over name / key / kind, capped at FILTER_LIMIT.
 * An empty query returns [] — the list is a search result, never a dump.
 *
 * @param {object|Array} registry buildRegistry() result (or a bare list)
 * @param {string} query
 * @returns {object[]}
 */
export function filterAssets(registry, query) {
  const list = Array.isArray(registry) ? registry : registry?.list;
  const q = String(query ?? '').trim().toLowerCase();
  if (!q || !Array.isArray(list)) return [];
  const out = [];
  for (const record of list) {
    if (!record) continue;
    const hay = `${record.name ?? ''}\u0000${record.key ?? ''}\u0000${record.kind ?? ''}`.toLowerCase();
    if (hay.includes(q)) {
      out.push(record);
      if (out.length >= FILTER_LIMIT) break;
    }
  }
  return out;
}

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

/**
 * Mount the asset panel into `root` (the .ops-hud element). Hidden until
 * show(record); the close button hides it and calls onClose.
 *
 * @param {HTMLElement} root
 * @param {object} opts
 * @param {object} opts.registry
 * @param {(record: object) => void} [opts.onFocus]
 * @param {(record: object) => void} [opts.onSelect] full selection path
 * @param {() => void} [opts.onClose]
 */
export function mountAssetPanel(root, {
  registry = null,
  onFocus = null,
  onSelect = null,
  onClose = null,
} = {}) {
  if (!root) throw new Error('mountAssetPanel: root element required');

  const panel = el('div', 'ops-hud__asset');
  panel.setAttribute('data-testid', 'asset-panel');
  panel.setAttribute('hidden', '');

  // ---- head: title + close ------------------------------------------------
  const head = el('div', 'ops-hud__asset-head');
  const headText = el('div', 'ops-hud__asset-headtext');
  const title = el('div', 'ops-hud__asset-title', '—');
  title.setAttribute('data-testid', 'asset-title');
  const subtitle = el('div', 'ops-hud__asset-sub', '—');
  subtitle.setAttribute('data-testid', 'asset-subtitle');
  headText.appendChild(title);
  headText.appendChild(subtitle);
  const close = el('button', 'ops-hud__asset-close', '✕');
  close.type = 'button';
  close.setAttribute('data-testid', 'asset-close');
  close.setAttribute('aria-label', 'Close asset panel');
  head.appendChild(headText);
  head.appendChild(close);

  // ---- chips --------------------------------------------------------------
  const chips = el('div', 'ops-hud__asset-chips');
  const tier = el('span', 'ops-hud__asset-chip ops-hud__asset-chip--tier', '—');
  tier.setAttribute('data-testid', 'asset-tier');
  const source = el('span', 'ops-hud__asset-chip ops-hud__asset-chip--source', '—');
  source.setAttribute('data-testid', 'asset-source');
  chips.appendChild(tier);
  chips.appendChild(source);

  // ---- field rows ---------------------------------------------------------
  const fields = el('div', 'ops-hud__asset-fields');
  const field = (label, testid) => {
    const row = el('div', 'ops-hud__asset-row');
    row.appendChild(el('span', 'ops-hud__asset-label', label));
    const value = el('span', 'ops-hud__asset-value', '—');
    value.setAttribute('data-testid', testid);
    row.appendChild(value);
    fields.appendChild(row);
    return value;
  };
  const coords = field('LAT/LON', 'asset-coords');
  const dims = field('DIMS', 'asset-dims');
  const key = field('KEY', 'asset-key');

  // ---- focus button -------------------------------------------------------
  const focus = el('button', 'ops-hud__asset-focus', 'FOCUS');
  focus.type = 'button';
  focus.setAttribute('data-testid', 'asset-focus');

  // ---- search -------------------------------------------------------------
  const searchWrap = el('div', 'ops-hud__asset-searchwrap');
  const search = el('input', 'ops-hud__asset-search');
  search.type = 'search';
  search.placeholder = 'FILTER ASSETS';
  search.setAttribute('data-testid', 'asset-search');
  search.setAttribute('aria-label', 'Filter assets by name, key or kind');
  searchWrap.appendChild(search);
  const results = el('div', 'ops-hud__asset-results');
  results.setAttribute('data-testid', 'asset-results');

  panel.appendChild(head);
  panel.appendChild(chips);
  panel.appendChild(fields);
  panel.appendChild(focus);
  panel.appendChild(searchWrap);
  panel.appendChild(results);
  root.appendChild(panel);

  let current = null;
  let resultsFor = '';

  function renderResults(query) {
    resultsFor = query;
    results.textContent = '';
    const trimmed = String(query ?? '').trim();
    if (!trimmed) return;
    const hits = filterAssets(registry, trimmed);
    if (!hits.length) {
      const empty = el('div', 'ops-hud__asset-empty', 'NO MATCH');
      empty.setAttribute('data-testid', 'asset-empty');
      results.appendChild(empty);
      return;
    }
    hits.forEach((record) => {
      const btn = el('button', 'ops-hud__asset-result');
      btn.type = 'button';
      btn.setAttribute('data-testid', 'asset-result');
      btn.dataset.key = String(record.key ?? '');
      const name = el('span', 'ops-hud__asset-result-name', record.name ?? record.key ?? '—');
      const meta = el('span', 'ops-hud__asset-result-key', record.key ?? '');
      btn.appendChild(name);
      btn.appendChild(meta);
      btn.addEventListener('click', () => {
        // Phase 05 Task 26: a search hit takes the SAME selection path as a
        // marker/pick (panel + ring + time-bar readout + persistence), then
        // focuses — no dead-end branch that skipped the highlight.
        try {
          if (onSelect) onSelect(record);
          else show(record);
        } catch { /* selection is best-effort — the panel stays readable */ }
        try {
          onFocus?.(record);
        } catch { /* focus is best-effort — the panel stays readable */ }
      });
      results.appendChild(btn);
    });
  }

  function show(record) {
    if (!record) return false;
    current = record;
    const f = formatAsset(record);
    title.textContent = f.title;
    subtitle.textContent = f.subtitle;
    tier.textContent = f.tierLabel;
    tier.dataset.tier = String(record.tier ?? '');
    source.textContent = f.sourceLabel;
    source.dataset.source = String(record.source ?? '');
    coords.textContent = f.coords;
    dims.textContent = f.dims;
    key.textContent = f.key;
    key.title = f.key;
    panel.removeAttribute('hidden');
    panel.dataset.key = f.key;
    return true;
  }

  function hide() {
    panel.setAttribute('hidden', '');
    delete panel.dataset.key;
    // A closed panel is also a cleared search: the next open starts clean.
    if (search.value) {
      search.value = '';
      renderResults('');
    }
    current = null;
  }

  function onCloseClick() {
    hide();
    try {
      onClose?.();
    } catch { /* close is best-effort */ }
  }

  function onFocusClick() {
    if (!current) return;
    try {
      onFocus?.(current);
    } catch { /* focus is best-effort */ }
  }

  function onSearchInput() {
    renderResults(search.value);
  }

  function onKeyDown(e) {
    if (e?.key !== 'Escape') return;
    if (panel.hasAttribute('hidden')) return;
    onCloseClick();
  }

  close.addEventListener('click', onCloseClick);
  focus.addEventListener('click', onFocusClick);
  search.addEventListener('input', onSearchInput);
  window.addEventListener('keydown', onKeyDown);

  return {
    show,
    hide,
    els: { panel, title, subtitle, tier, source, coords, dims, key, focus, search, results, close },
    dispose() {
      close.removeEventListener('click', onCloseClick);
      focus.removeEventListener('click', onFocusClick);
      search.removeEventListener('input', onSearchInput);
      window.removeEventListener('keydown', onKeyDown);
      panel.remove();
    },
  };
}
