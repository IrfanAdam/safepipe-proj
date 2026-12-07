#!/usr/bin/env node
/* scripts/ops-p5-capture.mjs — Phase 05 evidence harness (Tasks 24-28).
 *
 * Drives the local dev server (never 5173-5175) on a port passed with --base.
 * Captures twin + map screenshots and prints a JSON probe report:
 *   - marker counts / WO rows / crew rows
 *   - FOCUS anchor error (px) after the panel FOCUS action
 *   - SAT<->TWIN marker screen positions (must be identical)
 *   - WO search/row selection -> time-bar + selection ring
 *   - map -> twin trip: iframe URL carries ?asset/&wo and the twin selects it
 *   - return trip: twin-side selection re-applied on the map after close
 *
 *   node scripts/ops-p5-capture.mjs --base http://localhost:5186 \
 *     --out /Users/irfan/.hermes/cache/scratch/twin-p5v/shots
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
const BASE = (args.base ?? 'http://localhost:5186').replace(/\/$/, '');
const OUT = args.out;
if (!OUT) { console.error('ops-p5-capture: --out <dir> required'); process.exit(1); }
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
  headless: true,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'],
});
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 240)); });
page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 240)));

const report = { base: BASE, errors, twin: {}, map: {}, trip: {} };

// ---------------------------------------------------------------- twin -----
await page.goto(`${BASE}/ops3d-ring2.html?asset=t0:crude-tank-1&wo=wo-03-001`, {
  waitUntil: 'domcontentloaded', timeout: 30000,
});
await page.waitForFunction(() => !!window.__ring2?.opsLayer, { timeout: 30000 });
await page.waitForTimeout(5000);
await page.screenshot({ path: join(OUT, 'p5-twin-overview.png') });

report.twin.counts = await page.evaluate(() => {
  const painted = (sel) => [...document.querySelectorAll(sel)]
    .filter((n) => n.hidden !== true && getComputedStyle(n).display !== 'none').length;
  return {
    facilities: document.querySelectorAll('[data-testid="ops-marker"]').length,
    workOrders: document.querySelectorAll('[data-testid="ops-wo-marker"]').length,
    crews: document.querySelectorAll('[data-testid="ops-crew-marker"]').length,
    visibleFacilities: painted('[data-testid="ops-marker"]'),
    visibleWorkOrders: painted('[data-testid="ops-wo-marker"]'),
    visibleCrews: painted('[data-testid="ops-crew-marker"]'),
    woRows: document.querySelectorAll('[data-testid="ops-wo-row"]').length,
    crewRows: document.querySelectorAll('[data-testid="ops-crew-row"]').length,
    restored: window.__ring2.ops.state(),
    panelKey: document.querySelector('[data-testid="asset-panel"]')?.dataset.key,
  };
});
report.twin.markers = await page.evaluate(() => window.__ring2.ops.markers());

// FOCUS via the panel action, then measure the anchor against screen centre.
await page.evaluate(() => window.__ring2.assetPanel.els.focus.click());
await page.waitForTimeout(1200);
report.twin.focus = await page.evaluate(() => ({
  px: window.__ring2.ops.measureFocus('t0:crude-tank-1')?.px ?? null,
  tolerance: window.__ring2.ops.tolerancePx,
}));
await page.screenshot({ path: join(OUT, 'p5-twin-focus.png') });

// SAT<->TWIN slide: same projected positions at both ends of the mix.
report.twin.mix = await page.evaluate(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  window.__ring2.setMix(0);
  await sleep(500);
  const sat = window.__ring2.ops.screenPositions();
  window.__ring2.setMix(100);
  await sleep(500);
  const twin = window.__ring2.ops.screenPositions();
  let maxDeltaPx = 0;
  for (const key of Object.keys(sat)) {
    const a = sat[key]; const b = twin[key];
    if (!a || !b) continue;
    maxDeltaPx = Math.max(maxDeltaPx, Math.hypot(a.x - b.x, a.y - b.y));
  }
  return { sat, twin, maxDeltaPx: +maxDeltaPx.toFixed(3), allVisible: Object.values(twin).every((p) => p.visible) };
});

// Hover preview (ring2 had no hover before Phase 05) then restore.
report.twin.hover = await page.evaluate(() => {
  const r = window.__ring2;
  const hovered = r.ops.hover('t0:hall-scp-compressor');
  const during = document.querySelector('[data-testid="asset-panel"]')?.dataset.key;
  r.ops.hover(null);
  const after = document.querySelector('[data-testid="asset-panel"]')?.dataset.key;
  return { hovered, during, after };
});

// WO list row path: selection + time-bar readout + ring, then persistence.
report.twin.woRow = await page.evaluate(async () => {
  document.querySelector('[data-testid="ops-wo-row"][data-wo="wo-03-010"]').click();
  await new Promise((r) => setTimeout(r, 600));
  const r = window.__ring2;
  return {
    state: r.ops.state(),
    panelKey: document.querySelector('[data-testid="asset-panel"]')?.dataset.key,
    timeAsset: document.querySelector('[data-testid="asset-title"]')?.textContent,
    highlight: !!r.twin?.scene?.getObjectByName('asset-highlight'),
    ring: !!r.twin?.scene?.getObjectByName('asset-ring'),
    stored: sessionStorage.getItem('safepipe.ops.selection.v1'),
    visibleWorkOrders: [...document.querySelectorAll('[data-testid="ops-wo-marker"]')]
      .filter((n) => n.hidden !== true).length,
  };
});

// Crews move + ping age grows (fresh page state, measured twice).
report.twin.crews = await page.evaluate(async () => {
  const a = window.__ring2.ops.crews();
  await new Promise((r) => setTimeout(r, 2500));
  const b = window.__ring2.ops.crews();
  return b.map((crew, i) => ({
    id: crew.id,
    label: crew.label,
    movedM: +Math.hypot(crew.x - a[i].x, crew.z - a[i].z).toFixed(2),
    headingDeg: +crew.headingDeg.toFixed(1),
    pingAgeMs: crew.pingAgeMs,
    pingAgedMs: crew.pingAgeMs - a[i].pingAgeMs,
    stale: crew.stale,
  }));
});

// Reload with NO query; the shared selection must restore from storage.
await page.goto(`${BASE}/ops3d-ring2.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.waitForFunction(() => !!window.__ring2?.opsLayer, { timeout: 30000 });
await page.waitForTimeout(3500);
report.twin.reload = await page.evaluate(() => ({
  state: window.__ring2.ops.state(),
  panelKey: document.querySelector('[data-testid="asset-panel"]')?.dataset.key,
  woSelected: document.querySelector('[data-testid="ops-wo-row"][data-selected="true"]')?.dataset.wo ?? null,
}));

// ---------------------------------------------------------------- map ------
// Normal boot first: proves the whole-world journey is untouched by the ops
// camera mode (no query).
await page.goto(`${BASE}/ops3d-map.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.waitForFunction(() => window.__mapProbe?.ops?.ready === true, { timeout: 30000 });
await page.waitForTimeout(2000);
await page.screenshot({ path: join(OUT, 'p5-map-country.png') });
report.map.initial = await page.evaluate(() => {
  const map = window.__mapProbe.getMap();
  const c = map.getCenter();
  return {
    camera: { center: { lng: +c.lng.toFixed(6), lat: +c.lat.toFixed(6) }, zoom: +map.getZoom().toFixed(3) },
    opsSite: window.__mapProbe.opsSite,
    ops: window.__mapProbe.ops,
    markers: document.querySelectorAll('[data-testid="ops-map-marker"]').length,
    wo: document.querySelectorAll('[data-testid="ops-map-wo-marker"]').length,
    crews: document.querySelectorAll('[data-testid="ops-map-crew-marker"]').length,
    visibleWo: [...document.querySelectorAll('[data-testid="ops-map-wo-marker"]')]
      .filter((n) => n.hidden !== true).length,
    readoutHidden: document.querySelector('[data-testid="ops-map-readout"]')?.hidden,
  };
});

// Ops site view: ?ops=1 is the explicit inspection camera. It fits every real
// facility/WO anchor around Sangachal and suspends the automatic twin
// takeover, so the site evidence is the map, not a TWIN LOADING overlay.
await page.goto(`${BASE}/ops3d-map.html?ops=1`, { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.waitForFunction(() => window.__mapProbe?.opsSite?.active === true, { timeout: 30000 });
await page.waitForTimeout(4500);
await page.screenshot({ path: join(OUT, 'p5-map-site-fixed.png') });
report.map.site = await page.evaluate(() => {
  const map = window.__mapProbe.getMap();
  const c = map.getCenter();
  const site = map.project([49.48127, 40.201262]);
  const box = map.getContainer().getBoundingClientRect();
  const visible = (sel) => [...document.querySelectorAll(sel)].filter((n) => {
    const r = n.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(n).opacity !== '0'
      && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight;
  }).length;
  return {
    camera: { center: { lng: +c.lng.toFixed(6), lat: +c.lat.toFixed(6) }, zoom: +map.getZoom().toFixed(3) },
    sitePixel: { x: +site.x.toFixed(1), y: +site.y.toFixed(1) },
    viewportCenter: { x: +(box.width / 2).toFixed(1), y: +(box.height / 2).toFixed(1) },
    siteCenterErrorPx: +Math.hypot(site.x - box.width / 2, site.y - box.height / 2).toFixed(2),
    opsSite: window.__mapProbe.opsSite,
    twinOpen: window.__mapProbe.twinOpen,
    markers: document.querySelectorAll('[data-testid="ops-map-marker"]').length,
    wo: document.querySelectorAll('[data-testid="ops-map-wo-marker"]').length,
    crews: document.querySelectorAll('[data-testid="ops-map-crew-marker"]').length,
    visibleMarkers: visible('[data-testid="ops-map-marker"]'),
    visibleWo: visible('[data-testid="ops-map-wo-marker"]'),
    visibleCrews: visible('[data-testid="ops-map-crew-marker"]'),
    markersInsideSiteSpan: (() => {
      const pts = [...document.querySelectorAll('[data-testid="ops-map-marker"], [data-testid="ops-map-wo-marker"]')]
        .filter((n) => n.hidden !== true);
      const xs = pts.map((n) => n.getBoundingClientRect().x);
      return { minX: +Math.min(...xs).toFixed(0), maxX: +Math.max(...xs).toFixed(0) };
    })(),
  };
});

// Marker click -> readout + shared state.
await page.evaluate(() => document.querySelector('[data-testid="ops-map-marker"][data-key="t0:hall-scp-compressor"]').click());
await page.waitForTimeout(400);
report.map.facilityClick = await page.evaluate(() => ({
  state: window.__mapProbe.opsState?.(),
  readoutHidden: document.querySelector('[data-testid="ops-map-readout"]')?.hidden,
  name: document.querySelector('[data-testid="ops-map-name"]')?.textContent,
  key: document.querySelector('[data-testid="ops-map-key"]')?.textContent,
  selected: document.querySelector('[data-testid="ops-map-marker"][data-key="t0:hall-scp-compressor"]')?.dataset.selected,
}));
await page.screenshot({ path: join(OUT, 'p5-map-readout.png') });

// WO marker -> OPEN TWIN -> the iframe must select the same asset+WO. WO
// diamonds are hidden until selected, so drive the layer's selection API (the
// same path a restored/list selection uses) rather than clicking a hidden node.
await page.evaluate(() => window.__mapProbe.opsLayer.select({ asset: 'osm:tank:551996655', wo: 'wo-03-010' }));
await page.waitForTimeout(300);
report.map.woSelected = await page.evaluate(() => ({
  visibleWo: [...document.querySelectorAll('[data-testid="ops-map-wo-marker"]')]
    .filter((n) => n.hidden !== true).map((n) => n.dataset.wo),
  state: window.__mapProbe.opsState?.(),
}));
await page.evaluate(() => document.querySelector('[data-testid="ops-map-open-twin"]').click());
// The map prewarms a shell and then navigates the frame; the boot is heavy
// (terrain + registry + time feed), so give the final document time to settle
// before reading its selection. This is the slowest step in the harness.
await page.waitForTimeout(20000);
report.trip.toTwin = await page.evaluate(() => {
  const frame = document.querySelector('#twin-frame');
  const w = frame.contentWindow;
  return {
    url: frame.getAttribute('data-url'),
    twinOpen: window.__mapProbe.twinOpen,
    twinState: w.__ring2.ops.state(),
    twinPanelKey: w.document.querySelector('[data-testid="asset-panel"]')?.dataset.key ?? null,
    twinWoRow: w.document.querySelector('[data-testid="ops-wo-row"][data-selected="true"]')?.dataset.wo ?? null,
    twinMarkers: w.document.querySelectorAll('[data-testid="ops-marker"]').length,
    twinWoMarkers: w.document.querySelectorAll('[data-testid="ops-wo-marker"]').length,
    twinCrewMarkers: w.document.querySelectorAll('[data-testid="ops-crew-marker"]').length,
  };
});
await page.screenshot({ path: join(OUT, 'p5-map-twin-trip.png') });

// Change the selection inside the twin, close, and prove the map picked it up.
report.trip.insideTwin = await page.evaluate(() => {
  const w = document.querySelector('#twin-frame').contentWindow;
  return w.__ring2.ops.select('t0:hall-scp-compressor', { wo: null });
});
await page.evaluate(() => document.querySelector('#twin-close').click());
await page.waitForTimeout(3500);
report.trip.backToMap = await page.evaluate(() => ({
  state: window.__mapProbe.opsState?.(),
  twinOpen: window.__mapProbe.twinOpen,
  readoutVisible: !document.querySelector('[data-testid="ops-map-readout"]').hidden,
  readoutKey: document.querySelector('[data-testid="ops-map-key"]')?.textContent,
  facilitySelected: document.querySelector('[data-testid="ops-map-marker"][data-key="t0:hall-scp-compressor"]')?.dataset.selected ?? null,
  woSelected: [...document.querySelectorAll('[data-testid="ops-map-wo-marker"][data-selected="true"]')].map((n) => n.dataset.wo),
}));
await page.screenshot({ path: join(OUT, 'p5-map-return.png') });

writeFileSync(join(OUT, 'p5-probes.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 1));
await browser.close();
