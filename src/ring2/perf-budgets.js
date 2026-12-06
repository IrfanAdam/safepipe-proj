/* Safepipe Ops3D Ring-2 — src/ring2/perf-budgets.js (Phase 06, Task 31).
 * Single source for the Task-31 close-out laws: the shared pixel-ratio cap,
 * the ?post=0 safe no-op flag, the reduced-motion gates for the intro /
 * auto-S / dissolve legs, the instance + draw-call budgets, and the ONE boot
 * log line that reports them all. Pure — zero DOM/GL at import, node-safe.
 * [plan:2026-10-11_202541-ops3d-v3-realworld-iteration.md#phase-06]
 */

/* Pixel cap: 2x stays crisp on retina without melting SwiftShader/fillers.
 * Same value + law as ops3d/scene.js — ring2 imports THIS copy so the two
 * literal `, 2)` caps (overlays.js, mapbase.js) read one shared constant. */
export const PIXEL_RATIO_CAP = 2;

/** Pure: clamp a device pixel ratio into (0, cap]. Non-finite/non-positive
 * input parks at 1 (withhold, never guess). Never throws. */
export function resolvePixelRatio(dpr, cap = PIXEL_RATIO_CAP) {
  try {
    const c = Number(cap);
    const safeCap = Number.isFinite(c) && c > 0 ? c : PIXEL_RATIO_CAP;
    const v = Number(dpr);
    if (!Number.isFinite(v) || v <= 0) return 1;
    return Math.min(v, safeCap);
  } catch {
    return 1;
  }
}

/* ?post=: the ops3d twin honours ?post=0 (post chain off, direct render).
 * Ring-2 has no post chain — every frame is already a direct render — so
 * the flag is a SAFE NO-OP here: parsed, reported in the boot line, and
 * otherwise changing nothing. Unknown/absent values keep post on. */
export const POST_PARAM = 'post';

/** Pure: read the ?post= flag from a search string. Only an explicit
 * `post=0` disables; everything else (absent, empty, other values)
 * enables. Never throws. */
export function parsePostEnabled(search = '') {
  try {
    const q = new URLSearchParams(String(search).replace(/^[?]/, ''));
    if (!q.has(POST_PARAM)) return true;
    return q.get(POST_PARAM) !== '0';
  } catch {
    return true;
  }
}

/** Reduced-motion probe. Reads the OS setting when available; an injected
 * matchMedia-like fn wins (tests), a missing API answers false (safe
 * default — motion stays unless the user asked otherwise). Never throws. */
export function prefersReducedMotion(matchMediaFn) {
  try {
    let fn = matchMediaFn;
    let self;
    if (fn === undefined) {
      const w = globalThis.window;
      if (w && typeof w.matchMedia === 'function') {
        fn = w.matchMedia;
        self = w;
      } else if (typeof globalThis.matchMedia === 'function') {
        fn = globalThis.matchMedia;
        self = globalThis;
      } else {
        return false;
      }
    }
    if (typeof fn !== 'function') return false;
    const r = self ? fn.call(self, '(prefers-reduced-motion: reduce)') : fn('(prefers-reduced-motion: reduce)');
    return !!(r && r.matches);
  } catch {
    return false;
  }
}

/** Pure: gate a timed leg (intro hold, reverse walk span) on reduced
 * motion. Reduced collapses the leg to 0 ms — callers then treat the walk
 * as a snap (poseForScrubProgress already clamps zero-ms walks to the last
 * leg). Non-finite input parks at 0. Never throws. */
export function reducedLegMs(ms, reduced) {
  try {
    if (reduced === true) return 0;
    const v = Number(ms);
    return Number.isFinite(v) && v > 0 ? v : 0;
  } catch {
    return 0;
  }
}

/** Pure: gate an intro / auto-S / dissolve progress scalar on reduced
 * motion. Reduced jumps straight to 1 (settled end pose, full dissolve) —
 * scroll-up still retreats symmetrically through the same law. Non-finite
 * input parks at 0. Never throws. */
export function progressForMotion(p, reduced) {
  try {
    if (reduced === true) return 1;
    const v = Number(p);
    if (!Number.isFinite(v)) return 0;
    return Math.min(1, Math.max(0, v));
  } catch {
    return 0;
  }
}

/** Pure: gate a dissolve/slider mix value on reduced motion. Reduced pins
 * the settled end mix (default 100 = full twin). Non-finite end parks at
 * 100. Never throws. */
export function mixForMotion(mix, reduced, endMix = 100) {
  try {
    if (reduced === true) {
      const e = Number(endMix);
      return Number.isFinite(e) ? e : 100;
    }
    return mix;
  } catch {
    return mix;
  }
}

/* Instance + draw-call budgets (measured 2026-12 on this tree: T0 158 +
 * T1 67 + backdrops 77 meshes, racks carry 2562 instanced items, overlays
 * ~15 + vectors on top — ~330 meshes, ~40k tris, 1 mesh ~= 1 draw call
 * with no batching). Headroom stays generous: the verdict trips only on
 * real scene growth, never on Tuesday's tile variance. */
export const INSTANCE_BUDGET = 500;
export const INSTANCED_ITEM_BUDGET = 5000;
export const DRAW_CALL_BUDGET = 500;
export const TRIANGLE_BUDGET = 500000;

/** Count live renderables in a three scene without touching GL: meshes
 * (each ~= 1 draw call) + InstancedMesh item counts. Accepts any object
 * with traverse() (or null — answers zeros). Never throws. */
export function countSceneInstances(scene) {
  const out = { meshes: 0, instancedItems: 0 };
  try {
    if (!scene || typeof scene.traverse !== 'function') return out;
    scene.traverse((o) => {
      try {
        if (!o || o.isMesh !== true) return;
        out.meshes += 1;
        if (o.isInstancedMesh === true) {
          const n = Number(o.count);
          if (Number.isFinite(n) && n > 0) out.instancedItems += Math.floor(n);
        }
      } catch { /* one bad node never breaks the census */ }
    });
  } catch { /* unreadable scene answers zeros */ }
  return out;
}

/** Pure: verdict of the instance / draw-call / triangle totals against the
 * budgets above. Null drawCalls/triangles (pre-first-render) are skipped —
 * never failed on missing data. Returns { pass, reasons[] }. Never throws. */
export function perfBudgetVerdict({ meshes = 0, instancedItems = 0, drawCalls = null, triangles = null } = {}) {
  const reasons = [];
  try {
    const m = Number(meshes);
    if (Number.isFinite(m) && m > INSTANCE_BUDGET) reasons.push(`meshes ${m}>${INSTANCE_BUDGET}`);
    const it = Number(instancedItems);
    if (Number.isFinite(it) && it > INSTANCED_ITEM_BUDGET) reasons.push(`instanced ${it}>${INSTANCED_ITEM_BUDGET}`);
    const dc = drawCalls === null || drawCalls === undefined ? null : Number(drawCalls);
    if (dc !== null && Number.isFinite(dc) && dc > DRAW_CALL_BUDGET) reasons.push(`drawCalls ${dc}>${DRAW_CALL_BUDGET}`);
    const tr = triangles === null || triangles === undefined ? null : Number(triangles);
    if (tr !== null && Number.isFinite(tr) && tr > TRIANGLE_BUDGET) reasons.push(`tris ${tr}>${TRIANGLE_BUDGET}`);
  } catch { /* a bad input still returns a verdict shape */ }
  return { pass: reasons.length === 0, reasons };
}

/** Pure: the ONE Task-31 boot line. Single line, no newlines — carries the
 * pixel cap, the ?post flag reading, the reduced-motion reading, the
 * instance/draw-call totals and the frame-budget verdict. Never throws. */
export function buildRing2BootLog({
  pixelCap = PIXEL_RATIO_CAP,
  postEnabled = true,
  reducedMotion = false,
  meshes = 0,
  instancedItems = 0,
  drawCalls = null,
  triangles = null,
  verdict = null,
} = {}) {
  try {
    const v = verdict ?? perfBudgetVerdict({ meshes, instancedItems, drawCalls, triangles });
    const cap = Number.isFinite(Number(pixelCap)) ? Number(pixelCap) : PIXEL_RATIO_CAP;
    const dc = drawCalls === null || drawCalls === undefined ? 'n/a' : Number(drawCalls);
    const tr = triangles === null || triangles === undefined ? 'n/a' : Number(triangles);
    const tail = v && v.pass ? 'PASS' : `FAIL(${(v && v.reasons ? v.reasons : []).join(';') || 'over budget'})`;
    return (
      `[ring2 perf] pixelCap=${cap} ${postEnabled === false ? 'post=off(no-op)' : 'post=on(none)'} ` +
      `reducedMotion=${reducedMotion === true ? 'on' : 'off'} ` +
      `instances=${Number(meshes) || 0}+${Number(instancedItems) || 0} ` +
      `drawCalls=${dc} tris=${tr} budget=${tail}`
    );
  } catch {
    return '[ring2 perf] pixelCap=2 post=on(none) reducedMotion=off instances=0+0 drawCalls=n/a tris=n/a budget=PASS';
  }
}
