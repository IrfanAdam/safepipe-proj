#!/usr/bin/env node
/* scripts/panels-probe.mjs — evidence for minimised overlays + stable scrolling.
 *
 * Drives ops3d-ring2.html on a dev server passed with --base (never 5173-5175)
 * at 1440x900 and 1280x800 and writes:
 *   - default screenshots (all three overlays minimised)
 *   - expanded screenshots + a hit-test of every approval button
 *   - the approval queue scrolled, the WO/crew lists scrolled after >2.5 s
 *   - wheel-isolation readings (wheel over one list moves only that list)
 *   - JSON probe with panel rects/overlaps, scrollTop before/after, page errors
 *
 *   node scripts/panels-probe.mjs --base http://localhost:5211 \
 *     --out /Users/irfan/.hermes/cache/scratch/twin-panels/shots
 *
 * Screenshots/probes are scratch evidence, never repo assets.
 * [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]
 */
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = Object.fromEntries(
  process.argv.slice(2).flatMap((a, i, arr) =>
    a.startsWith('--') ? [[a.slice(2), arr[i + 1]?.startsWith('--') ? '1' : arr[i + 1]]] : [],
  ),
);
const BASE = (args.base ?? 'http://localhost:5211').replace(/\/$/, '');
const OUT = args.out;
if (!OUT) { console.error('panels-probe: --out <dir> required'); process.exit(1); }
mkdirSync(OUT, { recursive: true });

const VIEWPORTS = [[1440, 900], [1280, 800]];
const browser = await chromium.launch({
  headless: true,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'],
});
const report = { base: BASE, viewports: {}, errors: [] };

const rectOf = () => {
  const r = document.querySelector('[data-testid="ops-panel"]').getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height, bottom: r.bottom, right: r.right };
};

for (const [width, height] of VIEWPORTS) {
  const ctx = await browser.newContext({ viewport: { width, height } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 240)); });
  page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 240)));
  const tag = `${width}x${height}`;

  await page.goto(`${BASE}/ops3d-ring2.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(
    () => !!(window.__ring2?.opsPanel && window.__ring2?.actionsPanel && window.__ring2?.sim?.hud),
    { timeout: 45000 },
  );
  await page.waitForTimeout(4500);

  const read = () => page.evaluate(() => {
    const block = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        rect: { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) },
        display: cs.display,
        scrollTop: el.scrollTop,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        overscroll: cs.overscrollBehavior,
        gutter: cs.scrollbarGutter,
      };
    };
    const expandState = (sel) => {
      const el = document.querySelector(sel);
      return el ? { aria: el.getAttribute('aria-expanded'), text: el.textContent.trim() } : null;
    };
    const ops = document.querySelector('[data-testid="ops-panel"]');
    const actions = document.querySelector('[data-testid="ops-actions"]');
    const sim = document.querySelector('[data-testid="sim-panel"]');
    const rect = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) };
    };
    return {
      collapsed: {
        ops: ops?.dataset.collapsed,
        actions: actions?.classList.contains('ops-hud__ops--collapsed') ? 'true' : 'false',
        sim: sim?.dataset.collapsed,
      },
      toggles: {
        ops: expandState('[data-testid="ops-panel-toggle"]'),
        actions: expandState('.ops-hud__ops-collapse'),
        sim: expandState('[data-testid="sim-toggle"]'),
      },
      headerBadges: {
        opsCount: document.querySelector('[data-testid="ops-wo-count"]')?.textContent ?? null,
        trails: document.querySelector('[data-testid="ops-trails-toggle"]')?.textContent ?? null,
        actionsCount: document.querySelector('[data-testid="ops-actions-count"]')?.textContent ?? null,
        simBadge: document.querySelector('[data-testid="sim-modeled"]')?.textContent ?? null,
        simVisible: !!document.querySelector('[data-testid="sim-modeled"]')?.offsetParent,
      },
      rects: { ops: rect(ops), actions: rect(actions), sim: rect(sim) },
      bodies: {
        opsDisplay: getComputedStyle(document.querySelector('[data-testid="ops-panel"] .ops-panel__body')).display,
        actionsDisplay: getComputedStyle(document.querySelector('[data-testid="ops-actions"] .ops-hud__ops-body')).display,
        simDisplay: getComputedStyle(document.querySelector('[data-testid="sim-panel"] .ring2-sim__body')).display,
      },
      scrollers: {
        wo: block('[data-testid="ops-wo-list"]'),
        crew: block('[data-testid="ops-crew-list"]'),
        queue: block('.ops-hud__ops-list'),
        audit: block('[data-testid="ops-audit"]'),
      },
      pageScroll: { body: document.body.scrollTop, html: document.documentElement.scrollTop },
      rowCounts: {
        wo: document.querySelectorAll('[data-testid="ops-wo-row"]').length,
        crew: document.querySelectorAll('[data-testid="ops-crew-row"]').length,
        actions: document.querySelectorAll('[data-action-id]').length,
        presets: document.querySelectorAll('[data-preset]').length,
      },
    };
  });

  const entry = { errors, default: null, expanded: null, scrolled: null, wheel: null };
  entry.default = await read();
  await page.screenshot({ path: join(OUT, `panels-${tag}-minimised.png`) });

  // Expand every overlay through its own control (no test hooks).
  await page.click('[data-testid="ops-panel-toggle"]');
  await page.click('.ops-hud__ops-collapse');
  await page.click('[data-testid="sim-toggle"]');
  await page.waitForTimeout(400);
  entry.expanded = await read();
  entry.expanded.hitTests = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-action-id]')];
    const out = [];
    for (const row of rows.slice(0, 4)) {
      const id = row.dataset.actionId;
      for (const phase of ['request', 'approve', 'execute']) {
        const btn = row.querySelector(`[data-phase="${phase}"]`);
        const r = btn.getBoundingClientRect();
        const cx = r.x + r.width / 2;
        const cy = r.y + r.height / 2;
        const hit = document.elementFromPoint(cx, cy);
        out.push({ id, phase, w: +r.width.toFixed(1), h: +r.height.toFixed(1), reachable: hit === btn || btn.contains(hit), hit: hit?.tagName ?? null });
      }
    }
    return out;
  });
  entry.expanded.overlap = await page.evaluate(() => {
    const rect = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, w: r.width, h: r.height };
    };
    const a = rect('[data-testid="ops-panel"]');
    const b = rect('[data-testid="ops-actions"]');
    const c = rect('[data-testid="sim-panel"]');
    const isect = (p, q) => Math.max(0, Math.min(p.right, q.right) - Math.max(p.x, q.x))
      * Math.max(0, Math.min(p.bottom, q.bottom) - Math.max(p.y, q.y));
    return { opsActions: isect(a, b), opsSim: isect(a, c), actionsSim: isect(b, c) };
  });
  await page.screenshot({ path: join(OUT, `panels-${tag}-expanded.png`) });

  // --- wheel isolation: wheel over the approval queue then over the WO list ---
  const wheel = { queue: null, wo: null };
  const centre = async (sel) => page.evaluate((s) => {
    const r = document.querySelector(s).getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + Math.min(r.height / 2, 90) };
  }, sel);

  await page.evaluate(() => {
    document.querySelector('.ops-hud__ops-list').scrollTop = 0;
    document.querySelector('[data-testid="ops-wo-list"]').scrollTop = 0;
    document.querySelector('[data-testid="ops-crew-list"]').scrollTop = 0;
  });
  let p = await centre('.ops-hud__ops-list');
  await page.mouse.move(p.x, p.y);
  await page.mouse.wheel(0, 260);
  await page.waitForFunction(() => document.querySelector('.ops-hud__ops-list').scrollTop > 0, { timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(350);
  wheel.queue = await page.evaluate(() => ({
    queue: document.querySelector('.ops-hud__ops-list').scrollTop,
    wo: document.querySelector('[data-testid="ops-wo-list"]').scrollTop,
    crew: document.querySelector('[data-testid="ops-crew-list"]').scrollTop,
    page: document.scrollingElement.scrollTop,
  }));
  await page.screenshot({ path: join(OUT, `panels-${tag}-approval-scrolled.png`) });

  p = await centre('[data-testid="ops-wo-list"]');
  await page.mouse.move(p.x, p.y);
  await page.mouse.wheel(0, 220);
  await page.waitForFunction(() => document.querySelector('[data-testid="ops-wo-list"]').scrollTop > 0, { timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(350);
  wheel.wo = await page.evaluate(() => ({
    queue: document.querySelector('.ops-hud__ops-list').scrollTop,
    wo: document.querySelector('[data-testid="ops-wo-list"]').scrollTop,
    crew: document.querySelector('[data-testid="ops-crew-list"]').scrollTop,
    page: document.scrollingElement.scrollTop,
  }));
  entry.wheel = wheel;

  // Collapse SIM so the stability capture shows the WO + crew lists without
  // the (pre-existing) expanded sim overlay covering their lower rows.
  await page.click('[data-testid="sim-toggle"]');
  await page.waitForTimeout(300);

  // --- scroll stability: hold the offsets across the 1 s crew tick (>2.5 s) ---
  entry.scrolled = await page.evaluate(async () => {
    const wo = document.querySelector('[data-testid="ops-wo-list"]');
    const crew = document.querySelector('[data-testid="ops-crew-list"]');
    const queue = document.querySelector('.ops-hud__ops-list');
    wo.scrollTop = Math.min(210, wo.scrollHeight - wo.clientHeight);
    crew.scrollTop = Math.min(40, crew.scrollHeight - crew.clientHeight);
    const before = { wo: wo.scrollTop, crew: crew.scrollTop, queue: queue.scrollTop };
    await new Promise((r) => setTimeout(r, 2600));
    return {
      before,
      after: { wo: wo.scrollTop, crew: crew.scrollTop, queue: queue.scrollTop },
      page: document.scrollingElement.scrollTop,
    };
  });
  await page.screenshot({ path: join(OUT, `panels-${tag}-scrolled-2-5s.png`) });

  report.viewports[tag] = entry;
  report.errors.push(...errors.map((e) => `${tag}: ${e}`));
  await ctx.close();
}

writeFileSync(join(OUT, 'panels-probe.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 1));
await browser.close();
