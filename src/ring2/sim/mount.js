/* src/ring2/sim/mount.js — the ONE Phase 04 mount point used by main.js.
 *
 * Wires the seeded subsidence field, the sim clock/scenario state and the
 * HUD/watermark together. `main.js` adds one import and one call:
 *   mountSim(el, { sampleBase: (x, z) => sampleH(x, z) * VEX })
 * Everything else (query bootstrap, clock tick, probe handle) lives here.
 *
 * Query bootstrap for evidence captures: ?sim=<preset>&simseed=<seed> starts
 * the clock on that scenario. Preset clicks also enter sim time, so a preset
 * can never be shown without the SIMULATED watermark.
 *
 * [plan:2026-10-13_233337-ops3d-twin-work.md#phase-04]
 */
import { mountSimHud } from './hud-sim.js';
import { buildSubsidenceField, fieldDigest } from './subsidence.js';
import { createSimState } from './sim-state.js';
import { PRESET_ORDER } from './presets.js';
import { createSubsidenceFieldLayer } from './field-mesh.js';

const SIM_STEP_MS = 6 * 60 * 60 * 1000; // one real second = six sim hours
const TICK_MS = 1000;

function queryParams() {
  try {
    return new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
  } catch {
    return new URLSearchParams('');
  }
}

export function mountSim(root, { sampleBase = null, scene = null } = {}) {
  if (!root || typeof document === 'undefined') return null;
  const params = queryParams();
  const qPreset = String(params.get('sim') ?? '').toLowerCase();
  const qSeed = params.get('simseed');
  const startPreset = PRESET_ORDER.includes(qPreset) ? qPreset : 'steady';
  const state = createSimState({ preset: startPreset, seed: qSeed || undefined });

  let field = null;
  /* Phase 04 modeled overlay: one layer, added to the twin scene when the
   * caller supplies it. Born hidden (simState.active === false), switched
   * only by sync() from the HUD render path — same rule as the watermark.
   * [plan:2026-10-13_233337-ops3d-twin-work.md#phase-04] */
  let layer = null;
  if (scene) {
    try {
      /* heightAt = the same live DEM sampler the field weights against, so the
       * overlay is draped on the terrain instead of floating on a flat plane
       * (41% of which sat under the hills; the low coastal ground left it
       * 20-36 m in the air and it read as nothing over the ground). */
      layer = createSubsidenceFieldLayer({ simState: state, heightAt: sampleBase });
      scene.add(layer.object);
    } catch { /* overlay never breaks boot */ }
  }
  const rebuild = () => {
    field = buildSubsidenceField({
      seed: state.seed,
      preset: state.preset,
      baseHeight: sampleBase,
    });
    try { layer?.setField(field); } catch { /* stale field never breaks boot */ }
    return field;
  };
  rebuild();

  let hud = null;
  const render = () => {
    hud?.render(state);
    try { layer?.sync(state); } catch { /* visibility never breaks boot */ }
  };

  const applyPreset = (name) => {
    const key = String(name ?? '').trim().toLowerCase();
    if (!PRESET_ORDER.includes(key)) return null;
    if (state.active) state.setPreset(key);
    else state.start({ preset: key });
    rebuild();
    render();
    return state.snapshot();
  };

  const applySeed = (seed) => {
    if (state.setSeed(seed) === null) return null;
    rebuild();
    render();
    return state.snapshot();
  };

  const start = (preset = state.preset, seed = state.seed) => {
    state.start({ preset, seed });
    rebuild();
    render();
    return state.snapshot();
  };

  const stop = () => {
    state.stop();
    render();
    return state.snapshot();
  };

  const toggle = () => (state.active ? stop() : start());

  hud = mountSimHud(root, {
    getField: () => field,
    onPreset: applyPreset,
    onSeed: applySeed,
    onToggle: toggle,
  });

  if (PRESET_ORDER.includes(qPreset)) state.start({ preset: startPreset });
  render();

  const timer = setInterval(() => {
    if (!state.active) return;
    state.advance(SIM_STEP_MS);
    render();
  }, TICK_MS);
  if (timer && typeof timer.unref === 'function') timer.unref();

  const api = {
    state,
    get field() { return field; },
    get hud() { return hud; },
    get layer() { return layer; },
    start,
    stop,
    toggle,
    setPreset: applyPreset,
    setSeed: applySeed,
    snapshot: () => state.snapshot(),
    digest: () => fieldDigest(field),
    dispose() {
      try { clearInterval(timer); } catch { /* teardown is best-effort */ }
      hud?.dispose?.();
      try { layer?.dispose?.(); } catch { /* teardown is best-effort */ }
      try { layer?.object?.parent?.remove(layer.object); } catch { /* teardown is best-effort */ }
    },
  };

  try {
    window.__ring2sim = api;
    if (window.__ring2) window.__ring2.sim = api;
  } catch { /* probe handle is best-effort */ }

  return api;
}
