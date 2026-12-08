/* src/ring2/sim/mount.js — the ONE Phase 04 mount point used by main.js.
 *
 * Wires the seeded subsidence field, the sim clock/scenario state, the HUD,
 * the field overlay and the MODELED incident rings together. `main.js` adds
 * one import and one call:
 *   mountSim(el, { sampleBase: (x, z) => sampleH(x, z) * VEX })
 * Everything else (query bootstrap, clock tick, probe handle) lives here.
 *
 * ASSET-ANCHORED model (owner fix): the field samples every registry asset,
 * but a purely random field put its deep bowls kilometres from the terminal —
 * the heat overlay read as unrelated to the site. When the registry has
 * arrived, 4-5 real work-order/ops-marker assets (building/tank/structure only)
 * become deterministic anchor bowls, and the random background bowls are
 * suppressed. The modeled red cores and the incident rings therefore land on
 * the same real parts. Before the registry arrives the field is the original
 * no-anchor field; no-anchor output stays byte-identical.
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
import { createIncidentsLayer } from './incidents-layer.js';
import {
  deriveIncidents,
  summarizeIncidents,
  incidentAssets,
} from './incidents.js';
import {
  selectAnchorAssets,
  SIM_ANCHOR_COUNT,
  SIM_ANCHOR_MIN,
  SIM_ANCHOR_SEPARATION_M,
} from './anchors.js';

export { selectAnchorAssets, SIM_ANCHOR_COUNT, SIM_ANCHOR_MIN, SIM_ANCHOR_SEPARATION_M };
export { simAnchorKeys } from './anchors.js';

const SIM_STEP_MS = 6 * 60 * 60 * 1000; // one real second = six sim hours
const TICK_MS = 1000;

const EMPTY = Object.freeze([]);

function queryParams() {
  try {
    return new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
  } catch {
    return new URLSearchParams('');
  }
}

const assetListOf = (value) => {
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.list)) return value.list;
  return EMPTY;
};

export function mountSim(root, {
  sampleBase = null,
  scene = null,
  getAssets = null,
  getAnchors = null,
} = {}) {
  if (!root || typeof document === 'undefined') return null;
  const params = queryParams();
  const qPreset = String(params.get('sim') ?? '').toLowerCase();
  const qSeed = params.get('simseed');
  const startPreset = PRESET_ORDER.includes(qPreset) ? qPreset : 'steady';
  const state = createSimState({ preset: startPreset, seed: qSeed || undefined });

  let field = null;
  let assetsOverride = null;
  let incidentCache = null;
  let anchorAssets = EMPTY;
  let anchorSignature = null;

  const readAssets = () => {
    if (assetsOverride !== null) return assetListOf(assetsOverride);
    if (typeof getAssets === 'function') {
      try {
        const v = getAssets();
        if (v) return assetListOf(v);
      } catch { /* fall through to the live probe handle */ }
    }
    try {
      const g = globalThis.__ring2;
      if (!g) return EMPTY;
      if (Array.isArray(g.assetList)) return g.assetList;
      return assetListOf(g.assets);
    } catch {
      return EMPTY;
    }
  };

  const refreshAnchors = () => {
    let list;
    if (typeof getAnchors === 'function') {
      try { list = getAnchors(); } catch { list = null; }
      list = incidentAssets(list);
    } else {
      list = selectAnchorAssets(readAssets());
    }
    const clean = (Array.isArray(list) ? list : []).filter((a) =>
      Number.isFinite(Number(a?.x)) && Number.isFinite(Number(a?.z)));
    const sig = clean
      .map((a) => `${a.key ?? ''}@${Number(a.x)},${Number(a.z)}`)
      .join('|');
    if (sig === anchorSignature) return false;
    anchorSignature = sig;
    anchorAssets = clean;
    return true;
  };

  /* Phase 04 modeled overlay: one layer, added to the twin scene when the
   * caller supplies it. Born hidden, switched only by sync() from the HUD
   * render path — same rule as the watermark. */
  let layer = null;
  let incidentLayer = null;
  if (scene) {
    try {
      layer = createSubsidenceFieldLayer({ simState: state, heightAt: sampleBase });
      scene.add(layer.object);
    } catch { /* overlay never breaks boot */ }
    try {
      incidentLayer = createIncidentsLayer({ simState: state, heightAt: sampleBase });
      scene.add(incidentLayer.object);
    } catch { /* incident rings never break boot */ }
  }

  const ensureIncidents = (force = false) => {
    if (!field) return null;
    const assets = readAssets();
    if (!force && incidentCache &&
        incidentCache.field === field && incidentCache.assets === assets) {
      return incidentCache;
    }
    const incidents = deriveIncidents(field, assets);
    const summary = summarizeIncidents(incidents, field);
    incidentCache = { field, assets, incidents, summary };
    try { incidentLayer?.setIncidents(incidents); } catch { /* stale incidents never break boot */ }
    return incidentCache;
  };

  const rebuild = () => {
    refreshAnchors();
    field = buildSubsidenceField({
      seed: state.seed,
      preset: state.preset,
      baseHeight: sampleBase,
      anchors: anchorAssets,
    });
    try { layer?.setField(field); } catch { /* stale field never breaks boot */ }
    ensureIncidents(true);
    return field;
  };
  rebuild();

  const activeIncidents = () => (state.active ? incidentCache?.incidents ?? EMPTY : EMPTY);
  const activeSummary = () => (state.active ? incidentCache?.summary ?? null : null);

  const focusIncident = (incident) => {
    const key = incident?.assetKey;
    if (!key) return null;
    try {
      const api = globalThis.__ring2;
      if (!api) return null;
      const opsSelect = api.ops?.select;
      if (typeof opsSelect === 'function') return opsSelect(key, { focus: true });
      const select = api.selectAsset;
      if (typeof select === 'function') {
        return select.length >= 2 ? select(key, { focus: true }) : select(key);
      }
    } catch { /* selection is best-effort */ }
    return null;
  };

  let hud = null;
  const render = () => {
    // Registry arrives async after boot: when anchors appear, rebuild the
    // field once (not per frame) so the heat cores move onto real assets.
    if (refreshAnchors()) rebuild();
    else ensureIncidents();
    hud?.render(state);
    try { layer?.sync(state); } catch { /* visibility never breaks boot */ }
    try { incidentLayer?.sync(state); } catch { /* visibility never breaks boot */ }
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

  const setAssets = (next) => {
    assetsOverride = next ?? null;
    if (refreshAnchors()) rebuild();
    else ensureIncidents(true);
    render();
    return activeIncidents();
  };

  hud = mountSimHud(root, {
    getField: () => field,
    getIncidents: activeIncidents,
    getSummary: activeSummary,
    onPreset: applyPreset,
    onSeed: applySeed,
    onToggle: toggle,
    onIncident: focusIncident,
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
    get incidentLayer() { return incidentLayer; },
    get incidents() { return activeIncidents(); },
    get summary() { return activeSummary(); },
    get anchors() { return anchorAssets.slice(); },
    start,
    stop,
    toggle,
    setPreset: applyPreset,
    setSeed: applySeed,
    setAssets,
    snapshot: () => state.snapshot(),
    digest: () => fieldDigest(field),
    dispose() {
      try { clearInterval(timer); } catch { /* teardown is best-effort */ }
      hud?.dispose?.();
      try { layer?.dispose?.(); } catch { /* teardown is best-effort */ }
      try { layer?.object?.parent?.remove(layer.object); } catch { /* teardown is best-effort */ }
      try { incidentLayer?.dispose?.(); } catch { /* teardown is best-effort */ }
      try { incidentLayer?.object?.parent?.remove(incidentLayer.object); } catch { /* teardown is best-effort */ }
    },
  };

  try {
    window.__ring2sim = api;
    if (window.__ring2) window.__ring2.sim = api;
  } catch { /* probe handle is best-effort */ }

  return api;
}
