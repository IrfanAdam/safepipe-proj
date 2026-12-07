// tests/map-wheel-site-blip.browser.test.js — LIVE proof that a wheel over the
// centre SANGACHAL blip reaches MapLibre at the site camera, that bare canvas
// stays native, that HUD panels never hijack, and that `?ops=1` still moves a
// single notch (≤0.25) with no double-handling.
//
//   node scripts/... no — run it directly:
//   MAP_BROWSER=1 MAP_BASE=http://127.0.0.1:5232 node --test tests/map-wheel-site-blip.browser.test.js
//
// MAP_BROWSER=1 is required: the default `npm test` pass is static-only and
// skips this file (no dev server / browser download in the unit lane).
//
// Root cause pinned by the live run: #map-pins is a SIBLING of #map, so a wheel
// on the dot bubbles #map-pins -> #app and never reaches MapLibre's canvas
// container. installWheelFlip now replays it as the sign-flipped clone.
//
// Camera forcing: `jumpTo` at z13.17 with the hotspot centred arms the
// deep-intent latch (it stages the twin and clamps maxZoom to Z_HANDOFF), so
// the page jumps to a far centre first and PANs the hotspot to ~200px left of
// screen centre — pan fires no zoom event, so the latch stays clear and the
// site camera is a plain, inspectable map frame.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const RUN = process.env.MAP_BROWSER === '1';
const BASE = (process.env.MAP_BASE || 'http://127.0.0.1:5232').replace(/\/$/, '');
const SHOTS = process.env.MAP_SHOT_DIR || '';
const SKIP = RUN ? false : 'set MAP_BROWSER=1 with a dev server on MAP_BASE';
const SITE_Z = 13.17;

const shot = async (page, name) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, name) });
};

async function boot(page, query = '') {
  await page.goto(`${BASE}/ops3d-map.html${query}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(
    () => !!(window.__mapProbe && window.__mapProbe.ready && document.querySelector('#map-pins .map-pin__dot')),
    null,
    { timeout: 90000 },
  );
}

const zoomOf = (page) => page.evaluate(() => +window.__mapProbe.getMap().getZoom());

const dotCentre = (page) => page.evaluate(() => {
  const dot = document.querySelector('#map-pins .map-pin__dot');
  const r = dot.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height };
});

/** Non-ops site camera at z13.17 with the hotspot ~200px left of centre. */
async function forceSiteCamera(page) {
  const out = await page.evaluate((z) => {
    const m = window.__mapProbe.getMap();
    const s = window.__mapProbe.site;
    try { m.stop(); } catch { /* no ease in flight */ }
    m.setMinZoom(6.4);
    m.setMaxZoom(14);
    // Far centre: the hotspot is off-screen, so the deep-intent latch cannot
    // arm on the zoom event. Pan (no zoom event) then places it on screen.
    m.jumpTo({ center: [s.lon + 1, s.lat], zoom: z });
    const p = m.project([s.lon, s.lat]);
    const targetX = Math.round(window.innerWidth / 2 - 200);
    const targetY = Math.round(window.innerHeight / 2 - 30);
    m.panBy([p.x - targetX, p.y - targetY], { duration: 0 });
    m.setMaxZoom(14);
    return { z: m.getZoom(), max: m.getMaxZoom(), targetX, targetY };
  }, SITE_Z);
  await page.waitForTimeout(250);
  return out;
}

/** Dispatch a wheel on the blip dot (proximity stays cold: no mouse move). */
const wheelOnDot = (page, deltaY) => page.evaluate((dy) => {
  const dot = document.querySelector('#map-pins .map-pin__dot');
  const r = dot.getBoundingClientRect();
  const ev = new WheelEvent('wheel', {
    bubbles: true, cancelable: true, deltaMode: 0, deltaY: dy,
    clientX: r.x + r.width / 2, clientY: r.y + r.height / 2,
  });
  const notCancelled = dot.dispatchEvent(ev);
  return { notCancelled, prevented: ev.defaultPrevented };
}, deltaY);

async function runChromiumOrWebKit(engineName, engine) {
  const browser = await engine.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e && e.message || e).slice(0, 300)));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 300)); });
  const rects = {};
  try {
    await boot(page);
    rects.forced = await forceSiteCamera(page);
    assert.ok(Math.abs(rects.forced.z - SITE_Z) < 0.02,
      `${engineName}: forced site camera holds z${SITE_Z}, got ${rects.forced.z.toFixed(3)}`);

    const dot = await dotCentre(page);
    rects.dot = dot;
    assert.ok(dot.x > 0 && dot.x < 1280 && dot.y > 0 && dot.y < 800,
      `${engineName}: blip is on screen at ${JSON.stringify(dot)}`);
    await shot(page, `${engineName}-site-rest.png`);

    // --- 1. centre blip: wheel UP zooms OUT, wheel DOWN zooms IN ----------
    const z0 = await zoomOf(page);
    const up = await wheelOnDot(page, -120);
    await page.waitForTimeout(900);
    const z1 = await zoomOf(page);
    assert.equal(up.notCancelled, false, `${engineName}: blip wheel is preventDefaulted`);
    assert.equal(up.prevented, true, `${engineName}: blip wheel records defaultPrevented`);
    assert.ok(z0 - z1 > 0.05,
      `${engineName}: wheel up over the blip zooms OUT (${z0.toFixed(3)} -> ${z1.toFixed(3)})`);

    const down = await wheelOnDot(page, 120);
    await page.waitForTimeout(900);
    const z2 = await zoomOf(page);
    assert.equal(down.prevented, true, `${engineName}: blip wheel down is preventDefaulted`);
    assert.ok(z2 - z1 > 0.05,
      `${engineName}: wheel down over the blip zooms IN (${z1.toFixed(3)} -> ${z2.toFixed(3)})`);

    // --- 2. bare canvas: native scrollZoom, both directions ---------------
    const cx = Math.round(1280 * 0.62), cy = Math.round(800 * 0.22);
    await page.mouse.move(cx, cy);
    await page.mouse.wheel(0, -120);
    await page.waitForTimeout(900);
    const z3 = await zoomOf(page);
    assert.ok(Math.abs(z3 - z2) > 0.05,
      `${engineName}: canvas wheel up moves zoom (${z2.toFixed(3)} -> ${z3.toFixed(3)})`);
    await page.mouse.wheel(0, 120);
    await page.waitForTimeout(900);
    const z4 = await zoomOf(page);
    assert.ok(Math.abs(z4 - z3) > 0.05,
      `${engineName}: canvas wheel down moves zoom (${z3.toFixed(3)} -> ${z4.toFixed(3)})`);

    // --- 3. ops readout panel: wheel must NOT zoom the map ----------------
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="ops-map-marker"]').length > 0,
      null, { timeout: 30000 },
    );
    await page.evaluate(() => {
      document.querySelector('[data-testid="ops-map-marker"]').click();
    });
    await page.waitForTimeout(250);
    const panel = await page.evaluate(() => {
      const ro = document.querySelector('[data-testid="ops-map-readout"]');
      const r = ro.getBoundingClientRect();
      return { hidden: ro.hidden === true, x: r.x, y: r.y, w: r.width, h: r.height };
    });
    rects.panel = panel;
    assert.equal(panel.hidden, false, `${engineName}: ops readout is visible`);
    assert.ok(panel.w > 100 && panel.h > 60, `${engineName}: readout has a real rect`);
    await page.mouse.move(panel.x + panel.w / 2, panel.y + panel.h / 2);
    const zp0 = await zoomOf(page);
    await page.mouse.wheel(0, -120);
    await page.waitForTimeout(700);
    const zp1 = await zoomOf(page);
    await page.mouse.wheel(0, 120);
    await page.waitForTimeout(700);
    const zp2 = await zoomOf(page);
    assert.ok(Math.abs(zp1 - zp0) < 0.005,
      `${engineName}: wheel over the ops panel cannot zoom (${zp0.toFixed(3)} -> ${zp1.toFixed(3)})`);
    assert.ok(Math.abs(zp2 - zp0) < 0.005,
      `${engineName}: reverse wheel over the ops panel still cannot zoom (${zp2.toFixed(3)})`);
    await shot(page, `${engineName}-site-panel.png`);

    // --- 4. ?ops=1: one notch ≤0.25, no double-handling -------------------
    const opsPage = await ctx.newPage();
    const opsErrors = [];
    opsPage.on('pageerror', (e) => opsErrors.push(String(e && e.message || e).slice(0, 300)));
    try {
      await boot(opsPage, '?ops=1');
      // The ops site camera eases to its fit on boot. Measure only after it
      // has landed on __mapProbe.opsSite.zoom, or a still-easing camera makes
      // the first notch read short.
      await opsPage.waitForFunction(
        () => {
          const p = window.__mapProbe;
          if (!p || !p.opsSite) return false;
          const fit = p.opsSite.zoom;
          const z = p.getMap().getZoom();
          return Number.isFinite(fit) && fit > 1 && Math.abs(z - fit) < 0.01;
        },
        null, { timeout: 30000 },
      );
      await opsPage.waitForTimeout(400);
      const opsDot = await dotCentre(opsPage);
      rects.opsDot = opsDot;
      await opsPage.mouse.move(opsDot.x, opsDot.y);
      const zo0 = await zoomOf(opsPage);
      const opsFit = await opsPage.evaluate(() => +window.__mapProbe.opsSite.zoom);
      assert.ok(Math.abs(zo0 - opsFit) < 0.02,
        `${engineName} ?ops=1: camera settled on the ops fit (${zo0.toFixed(3)} vs ${opsFit.toFixed(3)})`);
      await opsPage.mouse.wheel(0, 120);
      await opsPage.waitForTimeout(900);
      const zo1 = await zoomOf(opsPage);
      const d1 = zo1 - zo0;
      assert.ok(d1 > 0.2 && d1 <= 0.26,
        `${engineName} ?ops=1: one notch lands on the 0.25 cap, got ${d1.toFixed(3)}`);
      await opsPage.mouse.wheel(0, -120);
      await opsPage.waitForTimeout(900);
      const zo2 = await zoomOf(opsPage);
      const d2 = zo2 - zo1;
      assert.ok(d2 < -0.2 && d2 >= -0.26,
        `${engineName} ?ops=1: reverse notch lands on the 0.25 cap, got ${d2.toFixed(3)}`);
      rects.ops = { zo0, zo1, zo2, down: +d1.toFixed(4), up: +d2.toFixed(4) };
      await shot(opsPage, `${engineName}-ops-site.png`);
    } finally {
      await opsPage.close();
    }
    assert.deepEqual(opsErrors, [], `${engineName} ?ops=1: zero page errors`);
    assert.deepEqual(pageErrors, [], `${engineName}: zero page errors on the site page`);
    return { engine: engineName, rects, zoom: { z0, z1, z2, z3, z4, panel: [zp0, zp1, zp2] } };
  } finally {
    if (consoleErrors.length) console.log(`[${engineName}] console errors:`, consoleErrors.slice(0, 5));
    await browser.close();
  }
}

test('chromium: site blip wheel zooms, canvas stays native, panels are not hijacked', { skip: SKIP }, async () => {
  const out = await runChromiumOrWebKit('chromium', chromium);
  console.log('WEBSITE-BLIP-PROBE ' + JSON.stringify(out));
});

test('webkit: site blip wheel zooms, canvas stays native, panels are not hijacked', { skip: SKIP }, async () => {
  const out = await runChromiumOrWebKit('webkit', webkit);
  console.log('WEBSITE-BLIP-PROBE ' + JSON.stringify(out));
});
