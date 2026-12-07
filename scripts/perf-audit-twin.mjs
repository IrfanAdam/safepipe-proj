#!/usr/bin/env node
/* scripts/perf-audit-twin.mjs — reproducible twin performance audit.
 *
 * Boots Vite on :5203 (strictly outside 5173–5175), waits for the ring-2 twin,
 * then measures ISO / NEAR / COASTCLOSE + a SIM preset:
 *   · renderer draw calls / triangles / frame
 *   · scene census (meshes, instanced items, geometries, textures, programs)
 *   · massing group draw calls + triangles (visibility delta, not an estimate)
 *   · per-view group breakdown (top renderers by mesh count)
 *   · allocation drift across 120 frames and a 30-day time scrub
 *   · page/console errors
 *
 * Usage:
 *   node scripts/perf-audit-twin.mjs [--out <dir>] [--base <url>]
 *        [--port 5203] [--sim drawdown|surge|steady] [--dpr 1]
 *
 * Exit code 1 when a page error is seen or a hard budget is missed
 * (massing > 20 calls, overall draw calls > 500, triangles > 500k).
 * Reference (plan evidence): massing 18 calls / 56,612 tris; ISO 354 calls,
 * NEAR 265 calls, boot 393 calls.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { createConnection } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const TWIN_PAGE = '/ops3d-ring2.html';
const VIEWPORT = { width: 1440, height: 900 };
const MASSING_CALL_BUDGET = 20;
const MASSING_TRI_REFERENCE = 56612;
const DRAW_CALL_BUDGET = 500;
const TRIANGLE_BUDGET = 500000;

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
};
const OUT = resolve(arg('out', join(process.env.TMPDIR || tmpdir(), 'twin-perf')));
const REUSE_BASE = arg('base', null);
const SIM_PRESET = String(arg('sim', 'drawdown')).toLowerCase();
const PORT_ARG = Number(arg('port', 5203));
const DPR = Math.max(1, Math.min(2, Number(arg('dpr', 1)) || 1));
if (PORT_ARG >= 5173 && PORT_ARG <= 5175) {
  throw new Error(`refusing port ${PORT_ARG}: perf runs never touch 5173–5175`);
}
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function waitForPort(host, port, timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((done, fail) => {
    const attempt = () => {
      const sock = createConnection({ host, port });
      sock.setTimeout(1000);
      sock.once('connect', () => { sock.destroy(); done(); });
      const retry = () => {
        sock.destroy();
        if (Date.now() > deadline) fail(new Error(`server never listened on ${host}:${port}`));
        else setTimeout(attempt, 250);
      };
      sock.once('error', retry);
      sock.once('timeout', retry);
    };
    attempt();
  });
}

let server = null;
let serverLog = '';
function startServer() {
  const viteBin = join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!existsSync(viteBin)) throw new Error(`vite missing at ${viteBin} — run npm install`);
  server = spawn(process.execPath, [viteBin, '--port', String(PORT_ARG), '--strictPort', '--host', '127.0.0.1'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const keep = (d) => { serverLog = (serverLog + d.toString()).slice(-8000); };
  server.stdout.on('data', keep);
  server.stderr.on('data', keep);
}
function stopServer() {
  if (!server) return;
  try { server.kill('SIGTERM'); } catch { /* gone */ }
  server = null;
}

const errors = [];
const networkErrors = [];
const gaps = [];
const probe = {
  startedAt: new Date().toISOString(),
  base: null,
  port: PORT_ARG,
  dpr: DPR,
  viewport: VIEWPORT,
  budget: {
    massingCalls: MASSING_CALL_BUDGET,
    massingTriReference: MASSING_TRI_REFERENCE,
    drawCalls: DRAW_CALL_BUDGET,
    triangles: TRIANGLE_BUDGET,
  },
  reference: { massing: { draws: 18, triangles: 56612 }, iso: 354, near: 265, boot: 393 },
  views: {},
  massing: {},
  allocation: {},
  memory: {},
  errors,
  networkErrors,
  gaps,
};

async function measureScene() {
  return page.evaluate(() => {
    const r2 = window.__ring2;
    const tw = r2?.twin;
    if (!tw?.renderer || !tw?.scene) return null;
    const info = tw.renderer.info;
    const groups = new Map();
    tw.scene.traverse((o) => {
      if (!o || o.isMesh !== true) return;
      let top = o;
      while (top.parent && top.parent !== tw.scene) top = top.parent;
      const key = top.name || top.type || '(unnamed)';
      let g = groups.get(key);
      if (!g) { g = { group: key, meshes: 0, triangles: 0, instancedItems: 0 }; groups.set(key, g); }
      g.meshes += 1;
      const geo = o.geometry;
      let tris = 0;
      try {
        const n = geo?.index ? geo.index.count : geo?.attributes?.position?.count;
        if (Number.isFinite(n)) tris = Math.floor(n / 3);
      } catch { tris = 0; }
      if (o.isInstancedMesh === true) {
        const c = Number(o.count);
        if (Number.isFinite(c) && c > 0) { g.instancedItems += Math.floor(c); tris *= Math.floor(c); }
      }
      g.triangles += tris;
    });
    const mem = performance.memory || null;
    const perf = r2.perf ? r2.perf() : null;
    return {
      frame: info.render.frame,
      calls: info.render.calls,
      triangles: info.render.triangles,
      points: info.render.points,
      lines: info.render.lines,
      memory: { ...info.memory },
      census: perf,
      heap: mem ? { used: mem.usedJSHeapSize, total: mem.totalJSHeapSize, limit: mem.jsHeapSizeLimit } : null,
      groups: [...groups.values()].sort((a, b) => b.meshes - a.meshes).slice(0, 12),
      objectCount: (() => { let n = 0; tw.scene.traverse(() => { n += 1; }); return n; })(),
    };
  });
}

function viewApply(name, extra) {
  if (name === 'ISO') return () => window.__ring2.setViewPreset('segment');
  if (name === 'NEAR') return () => window.__ring2.setViewPreset('asset');
  if (name === 'COASTCLOSE') {
    const [t, off] = extra;
    return ([tt, oo]) => {
      const tw = window.__ring2?.twin;
      if (!tw?.controls || !tw?.camera) return null;
      tw.controls.target.set(tt[0], 0, tt[1]);
      tw.camera.position.set(tt[0] + oo[0], oo[1], tt[1] + oo[2]);
      tw.updateControls();
      return 'coastclose';
    };
  }
  return null;
}

async function sampleFrames(n = 120) {
  return page.evaluate((count) => new Promise((done) => {
    const stamps = [];
    const step = (t) => {
      stamps.push(t);
      if (stamps.length >= count + 1) {
        const deltas = [];
        for (let i = 1; i < stamps.length; i += 1) deltas.push(stamps[i] - stamps[i - 1]);
        deltas.sort((a, b) => a - b);
        const pick = (p) => deltas[Math.min(deltas.length - 1, Math.floor(deltas.length * p))] ?? null;
        done({
          frames: deltas.length,
          p50: +pick(0.5).toFixed(2),
          p95: +pick(0.95).toFixed(2),
          max: +deltas[deltas.length - 1].toFixed(2),
          fps: +(1000 / pick(0.5)).toFixed(1),
        });
      } else {
        requestAnimationFrame(step);
      }
    };
    requestAnimationFrame(step);
  }), n);
}

let page = null;
let browser = null;
try {
  probe.base = REUSE_BASE ? REUSE_BASE.replace(/\/$/, '') : `http://127.0.0.1:${PORT_ARG}`;
  if (!REUSE_BASE) {
    startServer();
    await waitForPort('127.0.0.1', PORT_ARG);
  }
  browser = await chromium.launch({
    headless: true,
    args: [
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--no-sandbox',
      '--enable-precise-memory-info',
    ],
  });
  const ctx = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: DPR });
  page = await ctx.newPage();
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text().slice(0, 300);
    const url = m.location()?.url ?? '';
    if (/^Failed to load resource/i.test(text) && url && !url.startsWith(probe.base)) {
      networkErrors.push({ text, url: url.slice(0, 200) });
      return;
    }
    errors.push({ kind: 'console', text, url: url.slice(0, 200) });
  });
  page.on('pageerror', (e) => errors.push({ kind: 'pageerror', text: String(e.message ?? e).slice(0, 300) }));
  page.on('requestfailed', (r) => {
    const u = r.url();
    if (u.startsWith(probe.base)) return;
    networkErrors.push({ text: r.failure()?.errorText ?? 'requestfailed', url: u.slice(0, 200) });
  });

  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Performance.enable').catch(() => {});

  await page.goto(`${probe.base}${TWIN_PAGE}`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForFunction(() => !!window.__ring2?.twin?.renderer && !!window.__ring2.twin.scene, null, { timeout: 60000 });
  await sleep(6000);
  await page.waitForFunction(() => !!window.__ring2?.map, null, { timeout: 25000 }).catch(() => gaps.push('map instance not ready'));
  probe.build = await page.evaluate(() => window.__ring2.build ?? null);
  await page.evaluate(() => window.__ring2.setMix?.(100));
  await sleep(1500);

  const cdpMetrics = async () => {
    try {
      const { metrics } = await cdp.send('Performance.getMetrics');
      return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
    } catch { return null; }
  };
  probe.memory.boot = await cdpMetrics();

  /* ---- per-view measurement ---- */
  const coast = [[1417, 1833], [0, 1007, -1178]];
  for (const name of ['ISO', 'NEAR', 'COASTCLOSE']) {
    const apply = viewApply(name, coast);
    const applied = await page.evaluate(apply, name === 'COASTCLOSE' ? coast : undefined);
    if (applied === null) gaps.push(`${name}: pose API returned null`);
    await sleep(name === 'NEAR' ? 2500 : 3000);
    if (name === 'COASTCLOSE') await page.evaluate(() => window.__ring2.setMix?.(100));
    const scene = await measureScene();
    const frames = await sampleFrames(60);
    const file = join(OUT, `${name}.png`);
    await page.screenshot({ path: file });
    probe.views[name] = { applied, file, ...scene, frameTiming: frames };
    console.log(`VIEW ${name} calls=${scene.calls} tris=${scene.triangles} meshes=${scene.census?.meshes} fps(p50)=${frames.fps}`);
  }

  /* ---- massing: mesh census + draw-call delta via visibility ---- */
  const massingStats = await page.evaluate(() => {
    const tw = window.__ring2.twin;
    const g = tw.scene.getObjectByName('osm-massing');
    if (!g) return null;
    const out = { meshes: 0, lines: 0, triangles: 0, instancedItems: 0, names: [] };
    g.traverse((o) => {
      if (o.isLineSegments) out.lines += 1;
      if (o.isMesh !== true) return;
      out.meshes += 1;
      let tris = 0;
      const geo = o.geometry;
      try {
        const n = geo?.index ? geo.index.count : geo?.attributes?.position?.count;
        if (Number.isFinite(n)) tris = Math.floor(n / 3);
      } catch { tris = 0; }
      if (o.isInstancedMesh) {
        const c = Number(o.count);
        if (Number.isFinite(c) && c > 0) { out.instancedItems += c; tris *= c; }
      }
      out.triangles += tris;
      out.names.push({ name: o.name, tris, instanced: o.isInstancedMesh === true, count: o.isInstancedMesh ? o.count : 0 });
    });
    return out;
  });
  if (!massingStats) {
    gaps.push('osm-massing group missing — massing budget not measured');
  } else {
    await page.evaluate(() => window.__ring2.setViewPreset('segment'));
    await sleep(1500);
    const delta = await page.evaluate(() => {
      const tw = window.__ring2.twin;
      const g = tw.scene.getObjectByName('osm-massing');
      const info = tw.renderer.info;
      const snap = () => ({ calls: info.render.calls, triangles: info.render.triangles, visible: g.visible });
      tw.renderTwin({ sample: false });
      const visibleSnap = snap();
      g.visible = false;
      tw.renderTwin({ sample: false });
      const hiddenSnap = snap();
      g.visible = true;
      tw.renderTwin({ sample: false });
      const restoredSnap = snap();
      return { visibleSnap, hiddenSnap, restoredSnap };
    });
    const { visibleSnap, hiddenSnap, restoredSnap } = delta;
    const calls = Math.max(0, visibleSnap.calls - hiddenSnap.calls);
    const triangleDelta = Math.max(0, visibleSnap.triangles - hiddenSnap.triangles);
    if (calls === 0 || triangleDelta === 0) gaps.push('massing draw-call delta unmeasured (0) — direct render did not change counters');
    const pass = calls <= MASSING_CALL_BUDGET && massingStats.triangles <= MASSING_TRI_REFERENCE;
    probe.massing = {
      ...massingStats,
      calls,
      triangleDelta,
      isoVisibleCalls: visibleSnap.calls,
      isoHiddenCalls: hiddenSnap.calls,
      restoredCalls: restoredSnap.calls,
      restoredVisible: restoredSnap.visible,
      budget: MASSING_CALL_BUDGET,
      triangleReference: MASSING_TRI_REFERENCE,
      verdict: pass ? 'PASS' : 'FAIL',
    };
    console.log(`MASSING calls=${calls} tris=${massingStats.triangles} meshes=${massingStats.meshes} instanced=${massingStats.instancedItems} verdict=${pass ? 'PASS' : 'FAIL'}`);
    if (!pass) gaps.push(`massing over budget: calls=${calls}/${MASSING_CALL_BUDGET} tris=${massingStats.triangles}/${MASSING_TRI_REFERENCE}`);
  }

  /* ---- SIM preset ---- */
  const simSnap = await page.evaluate((preset) => {
    const api = window.__ring2sim ?? window.__ring2?.sim;
    if (!api) return { available: false };
    try {
      api.setSeed?.('sangachal-01');
      return { available: true, snapshot: api.setPreset?.(preset) ?? null };
    } catch (e) {
      return { available: false, error: String(e.message ?? e) };
    }
  }, SIM_PRESET);
  await sleep(1400);
  const watermark = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="sim-watermark"]');
    if (!el) return false;
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return !el.hidden && cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0 && /SIMULATED/i.test(el.textContent || '');
  });
  if (!watermark) gaps.push(`SIM watermark missing for ${SIM_PRESET}`);
  const simScene = await measureScene();
  const simFrames = await sampleFrames(60);
  const simFile = join(OUT, `SIM-${SIM_PRESET}.png`);
  await page.screenshot({ path: simFile });
  probe.views[`SIM-${SIM_PRESET}`] = { applied: SIM_PRESET, sim: simSnap, watermark, file: simFile, ...simScene, frameTiming: simFrames };
  console.log(`VIEW SIM-${SIM_PRESET} calls=${simScene.calls} tris=${simScene.triangles} watermark=${watermark}`);

  /* ---- attribute the post-Phase-02 scene additions ---- */
  const attribution = {};
  for (const groupName of ['osm-massing', 'ring2-sim-field-layer-mount', 'asset-picker:buildings', 'asset-picker:tanks', 'asset-picker:catalog']) {
    const d = await page.evaluate((name) => {
      const tw = window.__ring2.twin;
      const g = tw.scene.getObjectByName(name);
      if (!g) return null;
      const info = tw.renderer.info;
      const snap = () => ({ calls: info.render.calls, triangles: info.render.triangles, visible: g.visible });
      tw.renderTwin({ sample: false });
      const shown = snap();
      g.visible = false;
      tw.renderTwin({ sample: false });
      const hidden = snap();
      g.visible = true;
      tw.renderTwin({ sample: false });
      return {
        calls: Math.max(0, shown.calls - hidden.calls),
        triangles: Math.max(0, shown.triangles - hidden.triangles),
        wasVisible: shown.visible,
      };
    }, groupName);
    attribution[groupName] = d;
  }
  probe.attribution = attribution;
  console.log(`ATTRIB ${JSON.stringify(attribution)}`);

  /* ---- allocation drift: 120 frames at rest ---- */
  await page.evaluate(() => window.__ring2.setViewPreset('segment'));
  await sleep(1500);
  const before = await measureScene();
  const heapBefore = await cdpMetrics();
  await sampleFrames(120);
  const after = await measureScene();
  const heapAfter = await cdpMetrics();
  const delta = (a, b, k) => (a?.[k] != null && b?.[k] != null ? +(b[k] - a[k]).toFixed(3) : null);
  probe.allocation.rest = {
    frames: 120,
    geometries: delta(before.memory, after.memory, 'geometries'),
    textures: delta(before.memory, after.memory, 'textures'),
    programs: delta(before.memory, after.memory, 'programs'),
    objects: after.objectCount - before.objectCount,
    meshes: (after.census?.meshes ?? 0) - (before.census?.meshes ?? 0),
    jsHeapUsedMB: heapBefore && heapAfter ? +((heapAfter.JSHeapUsedSize - heapBefore.JSHeapUsedSize) / 1048576).toFixed(2) : null,
  };

  /* ---- allocation drift: 30-day time scrub ---- */
  const scrub = await page.evaluate(() => {
    const r2 = window.__ring2;
    if (!r2?.setTime) return null;
    const tw = r2.twin;
    const mem0 = { ...tw.renderer.info.memory };
    const objs0 = (() => { let n = 0; tw.scene.traverse(() => { n += 1; }); return n; })();
    let last = null;
    for (let d = 0; d <= 30; d += 1) last = r2.setTime(d);
    const mem1 = { ...tw.renderer.info.memory };
    const objs1 = (() => { let n = 0; tw.scene.traverse(() => { n += 1; }); return n; })();
    return {
      days: 31,
      geometries: mem1.geometries - mem0.geometries,
      textures: mem1.textures - mem0.textures,
      objects: objs1 - objs0,
      lastState: last ? { t: last.t ?? null, infra: last.infra?.length ?? null, workOrders: last.workOrders?.length ?? null } : null,
    };
  });
  probe.allocation.timeScrub = scrub;
  probe.memory.end = await cdpMetrics();
  probe.massingAfter = await page.evaluate(() => {
    const tw = window.__ring2.twin;
    const g = tw.scene.getObjectByName('osm-massing');
    if (!g) return null;
    let meshes = 0; let tris = 0;
    g.traverse((o) => {
      if (!o.isMesh) return;
      meshes += 1;
      const geo = o.geometry;
      const n = geo?.index ? geo.index.count : geo?.attributes?.position?.count;
      let t = Number.isFinite(n) ? Math.floor(n / 3) : 0;
      if (o.isInstancedMesh) t *= Number(o.count) || 0;
      tris += t;
    });
    return { meshes, triangles: tris, visible: g.visible };
  });

  probe.errors = errors;
  probe.networkErrors = [...new Map(networkErrors.map((n) => [`${n.text}|${n.url}`, n])).values()];
  if (probe.networkErrors.length) gaps.push(`external fetches failed (${probe.networkErrors.length})`);
  writeFileSync(join(OUT, 'perf.json'), JSON.stringify(probe, null, 2));

  const iso = probe.views.ISO;
  const near = probe.views.NEAR;
  const hardFail =
    errors.length > 0 ||
    !iso || !near ||
    !massingStats ||
    probe.massing.calls > MASSING_CALL_BUDGET ||
    probe.massing.triangles > MASSING_TRI_REFERENCE ||
    iso.calls > DRAW_CALL_BUDGET ||
    iso.triangles > TRIANGLE_BUDGET ||
    near.calls > DRAW_CALL_BUDGET;
  console.log(`PERF ${join(OUT, 'perf.json')}`);
  console.log(`RESULT errors=${errors.length} iso=${iso?.calls}/${iso?.triangles} near=${near?.calls}/${near?.triangles} massing=${probe.massing.calls}/${probe.massing.triangles} verdict=${hardFail ? 'FAIL' : 'PASS'}`);
  process.exitCode = hardFail ? 1 : 0;
  await browser.close();
} catch (e) {
  errors.push({ kind: 'harness', text: String(e.message ?? e).slice(0, 400) });
  probe.errors = errors;
  try { writeFileSync(join(OUT, 'perf.json'), JSON.stringify(probe, null, 2)); } catch { /* out missing */ }
  console.error(`perf-audit-twin: ${e.message}`);
  if (serverLog) console.error(serverLog.slice(-2000));
  process.exitCode = 1;
} finally {
  try { await browser?.close(); } catch { /* already gone */ }
  stopServer();
}
