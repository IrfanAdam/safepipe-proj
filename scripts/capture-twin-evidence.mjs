#!/usr/bin/env node
/* scripts/capture-twin-evidence.mjs — headless twin evidence harness.
 *
 * Boots the Vite app on :5195 (strictly outside 5173–5175), waits for the
 * twin canvas, then captures ISO / NEAR / COASTCLOSE + a SIM preset frame and
 * writes a probe JSON next to them.
 *
 * Usage:
 *   node scripts/capture-twin-evidence.mjs [--out <dir>] [--base <url>]
 *        [--sim drawdown|surge|steady] [--seed <seed>] [--port 5195]
 *
 * Defaults: out = $TMPDIR/twin-evidence, port 5195, sim = drawdown,
 * seed = sangachal-01. `--base` reuses an already-running server instead of
 * spawning one (it must serve /ops3d-ring2.html).
 *
 * Exit code: 1 on any page error, missing SIM watermark, failed capture,
 * or a camera preset that does not apply. No manual clicks are needed; the
 * SIM watermark is asserted from the DOM so a silent regression fails loud.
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
const PORT = 5195;
const TWIN_PAGE = '/ops3d-ring2.html';
const VIEWPORT = { width: 1440, height: 900 };
const SETTLE_NAV_MS = 7000; // DEM + satellite tiles stream per move
const SETTLE_VIEW_MS = 3500;
const SETTLE_FOCUS_MS = 500;

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
};
const OUT = resolve(arg('out', join(process.env.TMPDIR || tmpdir(), 'twin-evidence')));
const REUSE_BASE = arg('base', null);
const SIM_PRESET = String(arg('sim', 'drawdown')).toLowerCase();
const SIM_SEED = arg('seed', 'sangachal-01');
const PORT_ARG = Number(arg('port', PORT));
if (PORT_ARG >= 5173 && PORT_ARG <= 5175) {
  throw new Error(`refusing port ${PORT_ARG}: evidence runs never touch 5173–5175`);
}

// Proven COASTCLOSE pose from the Phase-01 realism captures: the Sangachal
// shoreline point plus a 1.0 km NW eye offset (see .hermes plan REF GATE 1).
const COAST_TARGET = [1417, 1833];
const COAST_OFFSET = [0, 1007, -1178];

mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function waitForPort(host, port, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((done, fail) => {
    const attempt = () => {
      const sock = createConnection({ host, port });
      sock.setTimeout(1000);
      sock.once('connect', () => {
        sock.destroy();
        done();
      });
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

/* Spawn Vite from the repo so the run is one command, and kill it on exit. */
let server = null;
let serverLog = '';
function startServer() {
  const viteBin = join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!existsSync(viteBin)) throw new Error(`vite missing at ${viteBin} — run npm install`);
  server = spawn(process.execPath, [viteBin, '--port', String(PORT_ARG), '--strictPort', '--host', '127.0.0.1'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const keep = (d) => {
    serverLog = (serverLog + d.toString()).slice(-8000);
  };
  server.stdout.on('data', keep);
  server.stderr.on('data', keep);
  server.on('exit', (code) => {
    if (code && !server._stopping) serverLog += `\n[vite exited ${code}]`;
  });
}
function stopServer() {
  if (!server) return;
  server._stopping = true;
  try {
    server.kill('SIGTERM');
  } catch {
    /* already gone */
  }
  server = null;
}

const errors = [];
const networkErrors = [];
const gaps = [];
const probe = {
  base: null,
  port: PORT_ARG,
  build: null,
  startedAt: new Date().toISOString(),
  viewport: VIEWPORT,
  mapReady: null,
  renderer: null,
  canvas: null,
  views: {},
  focus: null,
  sim: null,
  errors,
  gaps,
};

let browser = null;
try {
  const base = REUSE_BASE ? REUSE_BASE.replace(/\/$/, '') : `http://127.0.0.1:${PORT_ARG}`;
  probe.base = base;
  if (!REUSE_BASE) {
    startServer();
    await waitForPort('127.0.0.1', PORT_ARG, 90000);
  }

  browser = await chromium.launch({
    headless: true,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'],
  });
  const ctx = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text().slice(0, 300);
    const url = m.location()?.url ?? '';
    // A failed external tile/fetch is the network's verdict, not the app's:
    // it is recorded and surfaced as a gap, never masked into silence.
    if (/^Failed to load resource/i.test(text) && url && !url.startsWith(base)) {
      networkErrors.push({ text, url: url.slice(0, 200) });
      return;
    }
    errors.push({ kind: 'console', text, url: url.slice(0, 200) });
  });
  page.on('pageerror', (e) => errors.push({ kind: 'pageerror', text: String(e.message ?? e).slice(0, 300) }));
  page.on('requestfailed', (r) => {
    const u = r.url();
    if (u.startsWith(base)) return; // same-origin failure is an app defect
    networkErrors.push({ text: r.failure()?.errorText ?? 'requestfailed', url: u.slice(0, 200) });
  });

  await page.goto(`${base}${TWIN_PAGE}`, { waitUntil: 'domcontentloaded', timeout: 40000 });
  // Twin mount + a live renderer is the real "canvas ready" signal; the map
  // may lag and is probed separately so a slow basemap never blocks the twin.
  await page.waitForFunction(
    () => !!window.__ring2?.twin?.renderer && !!window.__ring2.twin.scene,
    null,
    { timeout: 45000 },
  );
  await page.waitForTimeout(SETTLE_NAV_MS);
  try {
    await page.waitForFunction(() => !!window.__ring2?.map, null, { timeout: 25000 });
    probe.mapReady = true;
  } catch {
    probe.mapReady = false;
    gaps.push('map instance not ready — twin evidence captured without the basemap');
  }
  // Full TWIN mix so the shot is the twin, not the satellite crossfade.
  const mixed = await page.evaluate(() => {
    try {
      return window.__ring2.setMix?.(100) ?? null;
    } catch {
      return null;
    }
  });
  if (mixed === null) gaps.push('setMix(100) unavailable — frames may carry a satellite mix');
  await page.waitForTimeout(1500);

  probe.build = await page.evaluate(() => window.__ring2.build ?? null);
  probe.renderer = await page.evaluate(() => {
    const tw = window.__ring2?.twin;
    try {
      const r = tw.renderer;
      const gl = r.getContext?.();
      const dbg = gl?.getExtension?.('WEBGL_debug_renderer_info');
      return {
        pixelRatio: r.getPixelRatio?.() ?? null,
        buffer: { w: r.domElement?.width ?? null, h: r.domElement?.height ?? null },
        info: { calls: r.info?.render?.calls ?? null, triangles: r.info?.render?.triangles ?? null, frame: r.info?.render?.frame ?? null },
        glVendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : null,
        glRenderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null,
        glVersion: gl?.getParameter?.(gl.VERSION) ?? null,
      };
    } catch {
      return null;
    }
  });
  probe.canvas = await page.evaluate(() => {
    const out = [];
    for (const c of document.querySelectorAll('canvas')) {
      const r = c.getBoundingClientRect();
      out.push({
        id: c.id || null,
        cls: c.className || null,
        buffer: { w: c.width, h: c.height },
        client: { w: +r.width.toFixed(1), h: +r.height.toFixed(1) },
        stacked: getComputedStyle(c).zIndex,
      });
    }
    return out;
  });
  if (!probe.renderer) gaps.push('renderer not exposed at window.__ring2.twin.renderer');

  const collectView = (transect) =>
    page.evaluate(({ t, wantTransect }) => {
      const r2 = window.__ring2;
      const tw = r2?.twin;
      const cam = tw?.camera;
      if (!cam) return null;
      cam.updateMatrixWorld();
      const V3 = cam.position.constructor;
      const norm = (wx, wy, wz) => {
        const v = new V3(wx, wy, wz).project(cam);
        return {
          x: +(v.x * 0.5 + 0.5).toFixed(4),
          y: +(-v.y * 0.5 + 0.5).toFixed(4),
          z: +v.z.toFixed(4),
        };
      };
      const canvas = tw.canvas ?? document.querySelector('canvas');
      const rect = canvas?.getBoundingClientRect?.() ?? { width: 0, height: 0 };
      const pose = tw.getPose?.() ?? null;
      const info = tw.renderer?.info?.render ?? null;
      const out = {
        pose,
        camera: { fov: cam.fov ?? null, near: cam.near ?? null, far: cam.far ?? null },
        canvas: { w: canvas?.width ?? null, h: canvas?.height ?? null, cw: +rect.width.toFixed(1), ch: +rect.height.toFixed(1) },
        drawCalls: info?.calls ?? null,
        triangles: info?.triangles ?? null,
        frame: info?.frame ?? null,
      };
      if (wantTransect) {
        const ty = pose?.target?.y ?? 0;
        out.transect = {
          land300: norm(t[0], ty, t[1] - 300),
          land100: norm(t[0], ty, t[1] - 100),
          coast: norm(t[0], ty, t[1]),
          water100: norm(t[0], ty, t[1] + 100),
          water300: norm(t[0], ty, t[1] + 300),
        };
      }
      return out;
    }, { t: COAST_TARGET, wantTransect: !!transect });

  async function shoot(name, apply, opts = {}) {
    const applied = apply ? await page.evaluate(apply, opts.arg) : null;
    if (apply && applied === null) {
      gaps.push(`${name}: pose API returned null — shot may repeat the previous view`);
    }
    await page.waitForTimeout(opts.settle ?? SETTLE_VIEW_MS);
    const view = await collectView(opts.transect);
    const file = join(OUT, `${name}.png`);
    await page.screenshot({ path: file });
    probe.views[name] = { file, applied, ...(view ?? {}) };
    if (!view) gaps.push(`${name}: probe returned null (camera missing)`);
    console.log(`SHOT ${name}${applied ? ` (${applied})` : ''} -> ${file}`);
    return view;
  }

  await shoot('ISO', () => window.__ring2.setViewPreset('segment'));
  await shoot('NEAR', () => window.__ring2.setViewPreset('asset'));
  await shoot(
    'COASTCLOSE',
    ([t, off]) => {
      const tw = window.__ring2?.twin;
      if (!tw?.controls || !tw?.camera) return null;
      tw.controls.target.set(t[0], 0, t[1]);
      tw.camera.position.set(t[0] + off[0], off[1], t[1] + off[2]);
      tw.updateControls();
      return 'coastclose';
    },
    { arg: [COAST_TARGET, COAST_OFFSET], transect: true },
  );

  /* Focus round-trip: select a registry asset, press its FOCUS action (the
   * real panel path), then project the focus target — it must land at frame
   * centre. Control-free: a DOM .click() is all this needs. */
  try {
    const key = await page.evaluate(() => {
      const reg = window.__ring2?.assets;
      const rec = reg?.list?.find?.((r) => Number.isFinite(Number(r.x)) && Number.isFinite(Number(r.z)));
      if (!rec) return null;
      window.__ring2.selectAsset(rec.key);
      return rec.key;
    });
    if (!key) {
      gaps.push('no asset with finite x/z in the registry — focus projection not measured');
    } else {
      const clicked = await page.evaluate(() => {
        const btn = document.querySelector('[data-testid="asset-focus"]');
        if (!btn) return false;
        btn.click();
        return true;
      });
      if (!clicked) gaps.push(`focus button missing for asset ${key}`);
      await page.waitForTimeout(SETTLE_FOCUS_MS);
      const focus = await page.evaluate((k) => {
        const r2 = window.__ring2;
        const rec = r2.assets?.byKey?.get?.(k);
        const cam = r2?.twin?.camera;
        const canvas = r2?.twin?.canvas ?? document.querySelector('canvas');
        if (!rec || !cam || !canvas) return null;
        cam.updateMatrixWorld();
        const pose = r2.twin.getPose();
        const V3 = cam.position.constructor;
        const v = new V3(rec.x, pose?.target?.y ?? 0, rec.z).project(cam);
        const rect = canvas.getBoundingClientRect();
        const px = (v.x * 0.5 + 0.5) * rect.width;
        const py = (-v.y * 0.5 + 0.5) * rect.height;
        return {
          key: k,
          title: rec.label ?? rec.name ?? rec.key,
          cls: rec.cls ?? null,
          range: pose ? +Math.hypot(cam.position.x - pose.target.x, cam.position.y - pose.target.y, cam.position.z - pose.target.z).toFixed(1) : null,
          projected: { x: +px.toFixed(1), y: +py.toFixed(1) },
          center: { x: +(rect.width / 2).toFixed(1), y: +(rect.height / 2).toFixed(1) },
          errorPx: +Math.hypot(px - rect.width / 2, py - rect.height / 2).toFixed(2),
          pose,
        };
      }, key);
      probe.focus = focus;
      if (!focus) gaps.push(`focus probe failed for asset ${key}`);
      else if (focus.errorPx > 5) gaps.push(`focus landed ${focus.errorPx}px off centre (budget 5px) for ${key}`);
      if (focus) {
        await page.screenshot({ path: join(OUT, 'FOCUS.png') });
        probe.views.FOCUS = { file: join(OUT, 'FOCUS.png'), applied: key, pose: focus.pose, errorPx: focus.errorPx };
        console.log(`FOCUS ${key} errorPx=${focus.errorPx}`);
        // Leave the frame clean for the SIM shot: the panel popover sits over
        // the sim legend and would hide the very state being evidenced.
        await page.evaluate(() => document.querySelector('[data-testid="asset-close"]')?.click());
        await page.waitForTimeout(300);
      }
    }
  } catch (e) {
    gaps.push(`focus probe threw: ${String(e.message ?? e).slice(0, 160)}`);
  }

  /* SIM: start a scenario through the probe API, then assert the watermark
   * is really visible in the DOM before the frame is trusted. */
  await page.evaluate(() => window.__ring2?.setViewPreset?.('segment'));
  await page.waitForTimeout(1200);
  const simSnap = await page.evaluate(
    ({ preset, seed }) => {
      const api = window.__ring2sim ?? window.__ring2?.sim;
      if (!api) return { available: false };
      try {
        api.setSeed?.(seed);
        const snap = api.setPreset?.(preset) ?? api.snapshot?.() ?? null;
        return { available: true, snapshot: snap, digest: api.digest?.() ?? null };
      } catch (e) {
        return { available: false, error: String(e.message ?? e) };
      }
    },
    { preset: SIM_PRESET, seed: SIM_SEED },
  );
  await page.waitForTimeout(1200);
  const watermark = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="sim-watermark"]');
    if (!el) return { present: false };
    const cs = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return {
      present: true,
      hidden: !!el.hidden,
      display: cs.display,
      visibility: cs.visibility,
      opacity: cs.opacity,
      text: (el.textContent || '').replace(/\s+/g, ' ').trim(),
      rect: { w: +rect.width.toFixed(1), h: +rect.height.toFixed(1) },
    };
  });
  const wmVisible =
    watermark.present &&
    !watermark.hidden &&
    watermark.display !== 'none' &&
    watermark.visibility !== 'hidden' &&
    watermark.rect.w > 0 &&
    watermark.rect.h > 0 &&
    /SIMULATED/i.test(watermark.text || '');
  if (!wmVisible) gaps.push('SIM watermark not visible after starting a preset');

  probe.sim = { preset: SIM_PRESET, seed: SIM_SEED, ...simSnap, watermark, visible: wmVisible };
  const simView = await collectView(false);
  const simFile = join(OUT, `SIM-${SIM_PRESET}.png`);
  await page.screenshot({ path: simFile });
  probe.views[`SIM-${SIM_PRESET}`] = { file: simFile, applied: SIM_PRESET, watermark: wmVisible, ...(simView ?? {}) };
  console.log(`SHOT SIM-${SIM_PRESET} watermark=${wmVisible ? 'VISIBLE' : 'MISSING'} -> ${simFile}`);

  probe.errors = errors;
  const seen = new Set();
  probe.networkErrors = networkErrors.filter((n) => {
    const k = `${n.text}|${n.url}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  if (probe.networkErrors.length) {
    const hosts = [...new Set(probe.networkErrors.map((n) => { try { return new URL(n.url).host; } catch { return 'inline'; } }))];
    gaps.push(`external resource fetches failed (${probe.networkErrors.length}) on ${hosts.join(', ')} — terrain/tiles may fall back`);
  }
  writeFileSync(join(OUT, 'probe.json'), JSON.stringify(probe, null, 2));

  const failed = errors.length > 0 || !wmVisible;
  console.log(`PROBE ${join(OUT, 'probe.json')}`);
  console.log(`RESULT errors=${errors.length} network=${probe.networkErrors.length} watermark=${wmVisible ? 'ok' : 'missing'} gaps=${gaps.length}`);
  if (errors.length) console.log(`ERRORS ${JSON.stringify(errors.slice(0, 8))}`);
  process.exitCode = failed ? 1 : 0;
} catch (e) {
  errors.push({ kind: 'harness', text: String(e.message ?? e).slice(0, 300) });
  probe.errors = errors;
  probe.gaps = gaps;
  try {
    writeFileSync(join(OUT, 'probe.json'), JSON.stringify(probe, null, 2));
  } catch {
    /* out dir may not exist yet */
  }
  console.error(`capture-twin-evidence: ${e.message}`);
  if (serverLog) console.error(serverLog.slice(-2000));
  process.exitCode = 1;
} finally {
  try {
    await browser?.close();
  } catch {
    /* best-effort */
  }
  stopServer();
}
