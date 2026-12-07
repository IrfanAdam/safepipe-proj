// tests/ring2-actions-ui.test.js — Phase 05 Task 29 HUD surface.
//
// Drives the real panel handlers against the real pipeline in a minimal fake
// DOM: EXECUTE before approval must paint BLOCKED and leave the audit empty;
// request → approve → execute must paint OK and add exactly one audit row; a
// second execute stays blocked. Also pins that the panel's CSS is token-only.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';

register('./css-stub-loader.mjs', import.meta.url);

class FakeClassList {
  constructor() {
    this._s = new Set();
  }
  add(...c) { for (const x of c) this._s.add(x); }
  remove(...c) { for (const x of c) this._s.delete(x); }
  contains(c) { return this._s.has(c); }
  toggle(c, force) {
    if (force === undefined) {
      if (this._s.has(c)) { this._s.delete(c); return false; }
      this._s.add(c);
      return true;
    }
    if (force) this._s.add(c); else this._s.delete(c);
    return force;
  }
}

class FakeEl {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parent = null;
    this.attributes = {};
    this.style = {};
    this.classList = new FakeClassList();
    this._text = '';
    this._listeners = {};
  }
  set className(v) {
    this._className = String(v);
    this.classList = new FakeClassList();
    for (const c of this._className.split(/\s+/).filter(Boolean)) this.classList.add(c);
  }
  get className() { return this._className ?? ''; }
  set textContent(v) {
    this._text = String(v);
    if (v === '') this.children = [];
  }
  get textContent() { return this._text; }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return this.attributes[k] ?? null; }
  appendChild(c) {
    c.parent = this;
    this.children.push(c);
    return c;
  }
  append(...nodes) { for (const n of nodes) this.appendChild(n); }
  insertBefore(node, ref) {
    const i = this.children.indexOf(ref);
    node.parent = this;
    if (i < 0) this.children.push(node);
    else this.children.splice(i, 0, node);
    return node;
  }
  addEventListener(t, fn) { (this._listeners[t] ??= []).push(fn); }
  removeEventListener() {}
  remove() {
    if (this.parent) {
      this.parent.children = this.parent.children.filter((c) => c !== this);
      this.parent = null;
    }
  }
  click() { (this._listeners.click ?? []).forEach((fn) => fn()); }
  get firstChild() { return this.children[0] ?? null; }
}

const find = (root, pred) => {
  if (pred(root)) return root;
  for (const c of root.children) {
    const hit = find(c, pred);
    if (hit) return hit;
  }
  return null;
};
const findAll = (root, pred, out = []) => {
  if (pred(root)) out.push(root);
  for (const c of root.children) findAll(c, pred, out);
  return out;
};
const byTestId = (id) => (n) => n.attributes?.['data-testid'] === id;

const g = globalThis;
g.document = {
  createElement: (tag) => new FakeEl(tag),
  addEventListener: () => {},
  removeEventListener: () => {},
  fullscreenElement: null,
};

const { createActionPipeline } = await import('../src/ring2/ops/actions.js');
const { mountActionsPanel, auditLine, actionSummary } = await import('../src/ring2/ops/actions-panel.js');
const { WORK_ORDERS } = await import('../src/ring2/time/work-orders.js');

const mount = () => {
  const root = new FakeEl('div');
  const events = [];
  const pipeline = createActionPipeline({
    workOrders: WORK_ORDERS,
    now: (() => {
      let t = 0;
      return () => Date.UTC(2026, 11, 7, 10, 0, ++t);
    })(),
  });
  const panel = mountActionsPanel(root, {
    pipeline,
    onEvent: (e) => events.push(e),
  });
  return { root, panel, pipeline, events };
};

const rowButton = (root, woId, phase) => {
  const id = `act-${woId}`;
  const row = find(root, (n) => n.attributes?.['data-action-id'] === id);
  assert.ok(row, `row ${id} mounted`);
  const btn = find(row, (n) => n.attributes?.['data-phase'] === phase);
  assert.ok(btn, `button ${phase} mounted`);
  return btn;
};

test('panel lists every fixture action as a draft with an empty audit', () => {
  const { root, panel } = mount();
  const rows = findAll(root, (n) => n.attributes?.['data-action-id']);
  assert.equal(rows.length, WORK_ORDERS.length);
  for (const row of rows) assert.equal(row.attributes['data-status'], 'draft');
  const auditCount = find(root, byTestId('ops-audit-count'));
  assert.equal(auditCount.textContent, '0');
  const audit = find(root, byTestId('ops-audit'));
  assert.equal(audit.children.length, 1, 'empty-state row');
  assert.match(audit.children[0].textContent, /No executed actions/);
  assert.equal(find(root, byTestId('ops-actions-count')).textContent, `0/${WORK_ORDERS.length}`);
  panel.dispose();
  assert.equal(root.children.length, 0);
});

test('queue names the scroller and reports the visible slice', () => {
  const { root, panel } = mount();
  const list = find(root, (n) => n.className === 'ops-hud__ops-list');
  assert.ok(list, 'queue list mounted');
  assert.equal(list.attributes.role, 'list');
  const rows = findAll(root, (n) => n.attributes?.['data-action-id']);
  for (const row of rows) assert.equal(row.attributes.role, 'listitem');
  // No layout in the fake DOM, so the readout falls back to the whole queue.
  assert.equal(
    find(root, byTestId('ops-actions-range')).textContent,
    `1–${WORK_ORDERS.length} / ${WORK_ORDERS.length}`,
  );
  const more = find(root, byTestId('ops-actions-more'));
  assert.equal(more.textContent, '', 'no overflow cue without layout');
  assert.ok(panel.els.listWrap.classList.contains('ops-hud__ops-listwrap'));
  // Rows carry the full summary as a tooltip so the ellipsis never hides it.
  const firstTitle = findAll(root, (n) => n.className === 'ops-hud__ops-rowtext')[0];
  assert.match(firstTitle.title, new RegExp(WORK_ORDERS[0].id));
  panel.dispose();
});

test('EXECUTE before approval paints BLOCKED and writes no audit entry', () => {
  const { root, pipeline, events } = mount();
  const wo = WORK_ORDERS[0];
  rowButton(root, wo.id, 'execute').click();
  const status = find(root, byTestId('ops-actions-status'));
  assert.match(status.textContent, /^BLOCKED · execute/);
  assert.match(status.textContent, /approval-required \(DRAFT\)/);
  assert.equal(pipeline.auditCount(), 0);
  assert.equal(find(root, byTestId('ops-audit-count')).textContent, '0');
  assert.equal(events.at(-1).ok, false);
  assert.equal(events.at(-1).phase, 'execute');
  panelDraftStill(root, wo.id);
});

const panelDraftStill = (root, woId) => {
  const row = find(root, (n) => n.attributes?.['data-action-id'] === `act-${woId}`);
  assert.equal(row.attributes['data-status'], 'draft', 'row stays draft after refusal');
};

test('APPROVE before REQUEST is blocked too', () => {
  const { root, pipeline } = mount();
  const wo = WORK_ORDERS[1];
  rowButton(root, wo.id, 'approve').click();
  assert.match(find(root, byTestId('ops-actions-status')).textContent, /BLOCKED · approve/);
  assert.equal(pipeline.get(`act-${wo.id}`).status, 'draft');
});

test('request → approve → execute paints OK, one audit row, then blocks a re-run', () => {
  const { root, pipeline, events } = mount();
  const wo = WORK_ORDERS[2];
  const id = `act-${wo.id}`;

  rowButton(root, wo.id, 'request').click();
  assert.match(find(root, byTestId('ops-actions-status')).textContent, /^OK · request/);
  assert.equal(pipeline.get(id).status, 'requested');

  rowButton(root, wo.id, 'approve').click();
  assert.match(find(root, byTestId('ops-actions-status')).textContent, /^OK · approve/);
  assert.equal(pipeline.get(id).status, 'approved');

  rowButton(root, wo.id, 'execute').click();
  assert.match(find(root, byTestId('ops-actions-status')).textContent, /^OK · execute/);
  assert.equal(pipeline.get(id).status, 'executed');

  assert.equal(find(root, byTestId('ops-audit-count')).textContent, '1');
  const audit = find(root, byTestId('ops-audit'));
  assert.equal(audit.children.length, 1);
  assert.match(audit.children[0].textContent, new RegExp(wo.id));
  assert.match(audit.children[0].textContent, /^#01/);
  assert.equal(find(root, byTestId('ops-actions-count')).textContent, `1/${WORK_ORDERS.length}`);
  assert.deepEqual(events.map((e) => [e.phase, e.ok]), [
    ['request', true], ['approve', true], ['execute', true],
  ]);

  rowButton(root, wo.id, 'execute').click();
  assert.match(find(root, byTestId('ops-actions-status')).textContent, /already-executed/);
  assert.equal(pipeline.auditCount(), 1);
  assert.equal(find(root, byTestId('ops-audit')).children.length, 1);
  // Re-request/re-approve are disabled once executed; EXECUTE stays live so
  // the double-execute guard is demonstrable.
  assert.equal(rowButton(root, wo.id, 'request').disabled, true);
  assert.equal(rowButton(root, wo.id, 'approve').disabled, true);
  assert.notEqual(rowButton(root, wo.id, 'execute').disabled, true);
});

test('audit line + row summary are stable pure formats', () => {
  const entry = {
    seq: 3, woId: 'wo-03-003', kind: 'pump',
    executedAt: '2026-12-07T10:00:03.000Z',
  };
  assert.equal(auditLine(entry), '#03 · wo-03-003 · pump · 10:00:03 UTC');
  assert.equal(auditLine(null), '—');
  assert.equal(actionSummary({ woId: 'wo-1', assetKey: 'osm:tank:1', priority: 'high' }), 'wo-1 · osm:tank:1 · HIGH');
});

test('approval panel starts collapsed and the toggle restores the body', () => {
  const { root, panel } = mount();
  const collapse = find(root, byTestId('ops-actions')).children[0].children[2];
  assert.equal(collapse.attributes['aria-expanded'], 'false', 'default is minimised');
  collapse.click();
  assert.equal(collapse.attributes['aria-expanded'], 'true');
  assert.equal(find(root, byTestId('ops-actions')).classList.contains('ops-hud__ops--collapsed'), false);
  collapse.click();
  assert.equal(collapse.attributes['aria-expanded'], 'false');
  assert.equal(find(root, byTestId('ops-actions')).classList.contains('ops-hud__ops--collapsed'), true);
  assert.equal(panel.isCollapsed(), true);
  panel.dispose();
});

/* ---------------- Task 29 regression: the queue never sits on the WO rows ----
 *
 * Gate-5 probe: the approval panel docked at `right: var(--ops-inset)` with a
 * 360 px width put its x range at 1068→1428, straight through the WO/crew
 * column (1128→1428). APPROVE/EXECUTE hit-tested the `ops-wo-row__asset` span
 * underneath, so approvals were unreachable. The panel now docks LEFT of that
 * column. This pins the CSS geometry (the browser's own rects + hit-tests are
 * captured by the Phase-05 probe on port 5206).
 */

const actionsCss = () => readFileSync(new URL('../src/ring2/ops/actions.css', import.meta.url), 'utf8');
const opsCss = () => readFileSync(new URL('../src/ring2/ops/ops.css', import.meta.url), 'utf8');

const OPS_INSET = 12; // design-system/ops-tokens.css: --ops-inset: var(--sp-spacing-md, 12px)

const pick = (source, re, label) => {
  const m = re.exec(source);
  assert.ok(m, `actions.css is missing ${label}`);
  return Number(m[1]);
};

/** Audit-panel rect from a CSS block, resolved against a viewport width. */
function auditRect(block, vw, { doubleInset }) {
  const right = OPS_INSET + pick(block, /right:\s*calc\(var\(--ops-inset\)\s*\+\s*(\d+)px\)/, 'right offset');
  const cap = pick(block, /width:\s*min\((\d+)px/, 'width cap');
  const reserve = doubleInset
    ? pick(block, /calc\(100% - var\(--ops-inset\)\s*\*\s*2\s*-\s*(\d+)px\)/, 'width reserve')
    : pick(block, /calc\(100% - var\(--ops-inset\)\s*-\s*(\d+)px\)/, 'width reserve');
  const reserveTotal = doubleInset ? reserve + OPS_INSET * 2 : reserve + OPS_INSET;
  const width = Math.min(cap, vw - reserveTotal);
  return { x: vw - right - width, y: pick(block, /top:\s*(\d+)px/, 'top'), w: width };
}

function opsColumnRect(vw) {
  const css = opsCss();
  const right = /\.ops-panel\s*\{[^}]*?right:\s*var\(--ops-inset\)/s.test(css) ? OPS_INSET : NaN;
  const width = pick(css.match(/\.ops-panel\s*\{([\s\S]*?)\}/)[1], /width:\s*(\d+)px/, '.ops-panel width');
  const top = pick(css.match(/\.ops-panel\s*\{([\s\S]*?)\}/)[1], /top:\s*(\d+)px/, '.ops-panel top');
  return { x: vw - right - width, y: top, w: width };
}

const overlapsX = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w;

test('approval panel docks left of the WO/crew column at 1440x900 and 1280x800', () => {
  const block = actionsCss().match(/\n\.ops-hud__ops \{([\s\S]*?)\n\}/)[1];
  for (const [vw, vh] of [[1440, 900], [1280, 800]]) {
    const audit = auditRect(block, vw, { doubleInset: true });
    const ops = opsColumnRect(vw);
    assert.ok(vh > audit.y && vh > ops.y, `${vw}: both panels start above the fold`);
    assert.ok(!overlapsX(audit, ops),
      `${vw}x${vh}: approval panel ${audit.x}→${audit.x + audit.w} must clear the WO column ${ops.x}→${ops.x + ops.w}`);
    assert.ok(ops.x - (audit.x + audit.w) >= 6,
      `${vw}: at least a 6 px gutter, got ${ops.x - (audit.x + audit.w)} px`);
    assert.ok(audit.x >= OPS_INSET + 288, `${vw}: clears the left asset panel (inset + 288 px)`);
  }
});

test('narrow fallback keeps the approval queue reachable without hiding a panel', () => {
  const css = actionsCss();
  const media = css.match(/@media \(max-width: 1100px\) \{([\s\S]*?)\n\}/);
  assert.ok(media, 'a <=1100px fallback exists for the two-panel column');
  const block = media[1];
  assert.match(block, /z-index:\s*calc\(var\(--ops-z-hud\)\s*\+\s*2\)/, 'raised above the sim preview');
  for (const [vw] of [[1100], [1024], [900]]) {
    const audit = auditRect(block, vw, { doubleInset: false });
    const ops = opsColumnRect(vw);
    assert.ok(!overlapsX(audit, ops), `${vw}: still clear of the WO column (${audit.x}→${audit.x + audit.w})`);
    assert.ok(audit.x >= OPS_INSET + 288, `${vw}: left edge ${audit.x} clears the asset panel`);
    assert.ok(audit.w >= 150, `${vw}: ${audit.w} px is still a usable column for three buttons`);
  }
  // Neither panel is ever hidden: the only display:none targets the collapsed
  // BODY of the queue, never the panel root or the ops column.
  assert.doesNotMatch(css, /\.ops-hud__ops(?![-\w])[^{]*\{[^}]*display:\s*none/s, 'queue root is never hidden');
  assert.match(css, /pointer-events:\s*auto/, 'queue keeps pointer input');
});

/* ---------------- purity of the panel surface ---------------- */

test('actions.css is token-only (no raw colours)', () => {
  const css = readFileSync(new URL('../src/ring2/ops/actions.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/, 'no raw hex');
  assert.doesNotMatch(css, /\b(rgb|rgba|hsl|hsla)\(/, 'no raw colour function');
  assert.match(css, /var\(--ops-panel-deep\)/, 'panel surface uses tokens');
});

test('actions.css keeps the queue scrollable with an explicit affordance', () => {
  const css = readFileSync(new URL('../src/ring2/ops/actions.css', import.meta.url), 'utf8');
  // Panel stops short of the mix + system rows (their tops sit at 100% - 102px).
  assert.match(css, /max-height:\s*calc\(100% - 340px\)/, 'panel reserves the bottom HUD');
  assert.match(css, /scrollbar-width:\s*thin/, 'scrollbars stay visible');
  assert.match(css, /ops-hud__ops-listwrap--more/, 'edge fade for a cut row');
  assert.match(css, /ops-hud__ops-listmore/, 'visible-slice overflow cue');
  assert.match(css, /@media \(max-height: 720px\)/, 'short viewport rules exist');
  assert.match(css, /@media \(max-width: 980px\)/, 'narrow viewport rules exist');
});
