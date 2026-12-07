// safepipe changelog — filter dropdown paint · [plan:2026-12-07_134600-changelog-ds-parity.md#phase-1]
// Pure, no DOM. Extracted from paint-chips.js (budget split — peer seam:
// crm_proj src/pitch/changelog/filter-menu.js). Owns the anchored filter
// dropdown markup only (funnel toggle + Tags/Status tabbed drawer); chips-row
// assembly, counts, and graph paint stay in paint-chips.js.
const ICON = '<svg class="ds-chip-filter__icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 3h12L9.5 8.2V12l-3 1.5V8.2L2 3z"/></svg>';
const STATUSES = [['done', 'Done'], ['incomplete', 'Incomplete'], ['cancelled', 'Cancelled']];
export function filterMenu({ counts, active, statusFilter, filterTab, statusCounts }) {
  const filterCountN = active.size + (statusFilter ? 1 : 0);
  const filterCount = filterCountN ? `<span class="ds-chip-filter__n">${filterCountN}</span>` : `${counts.length}`;
  const filterLabel = `Open filters, ${counts.length} tags${filterCountN ? `, ${filterCountN} active` : ''}`;
  const tab = filterTab === 'status' ? 'status' : 'tags';
  if (!counts.length && !STATUSES.length) return '';
  return [
    `<button class="ds-chip ds-chip-filter" data-filter-toggle data-tag-filter aria-haspopup="dialog" aria-expanded="false" aria-label="${filterLabel}">`,
    `${ICON} ${filterCount}`,
    `</button>`,
    `<div class="ds-tag-dropdown ds-filter-drawer" data-filter-drawer data-tag-dropdown hidden role="dialog" aria-label="Filters">`,
    `<div class="ds-filter-tabs" role="tablist" aria-label="Filter categories">`,
    `<button role="tab" class="ds-filter-tab${tab === 'tags' ? ' is-active' : ''}" data-filter-tab="tags" aria-selected="${tab === 'tags'}" ${tab === 'tags' ? 'aria-current="true"' : ''}>Tags${active.size ? ` · ${active.size}` : ''}</button>`,
    `<button role="tab" class="ds-filter-tab${tab === 'status' ? ' is-active' : ''}" data-filter-tab="status" aria-selected="${tab === 'status'}" ${tab === 'status' ? 'aria-current="true"' : ''}>Status${statusFilter ? ` · 1` : ''}</button>`,
    `</div>`,
    `<div class="ds-filter-panels">`,
    `<div data-filter-panel="tags" ${tab !== 'tags' ? 'hidden' : ''}>`,
    counts.map(([t, n]) => [
      `<label class="ds-tag-option">`,
      `<input type="checkbox" data-tag-opt="${t}" ${active.has(t) ? 'checked' : ''}>`,
      `${t} (${n})`,
      `</label>`,
    ].join('')).join(''),
    `</div>`,
    `<div data-filter-panel="status" ${tab !== 'status' ? 'hidden' : ''}>`,
    STATUSES.map(([v, label]) => [
      `<label class="ds-tag-option">`,
      `<input type="radio" name="ds-status" data-status-opt="${v}" ${statusFilter === v ? 'checked' : ''}>`,
      `${label} (${statusCounts[v] || 0})`,
      `</label>`,
    ].join('')).join(''),
    `</div>`,
    `</div>`,
    `</div>`,
  ].join('');
}
