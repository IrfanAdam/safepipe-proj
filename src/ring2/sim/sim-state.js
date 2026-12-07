/* src/ring2/sim/sim-state.js — pure sim clock + watermark state (Phase 04).
 *
 * "Sim time is active" means the scenario clock is running (RUN engaged), not
 * merely that a preset preview is on screen. While active, the SIMULATED
 * watermark is mandatory in every frame/capture; stop() returns to LIVE and
 * the watermark disappears. `simWatermark(state)` is the single source for
 * that visibility rule, so the HUD and tests cannot drift apart.
 *
 * [plan:2026-10-13_233337-ops3d-twin-work.md#phase-04]
 */
import { resolvePreset } from './presets.js';
import { seedDescriptor } from './seed.js';

export const DEFAULT_SIM_SEED = 'sangachal-01';
export const SIM_CLOCK_LABEL = 'SIMULATED';

const pad2 = (n) => String(n | 0).padStart(2, '0');

/** Sim offset -> `T+DDd HH:MM` (relative on purpose: no invented wall date). */
export function formatSimTime(ms) {
  const total = Math.max(0, Math.floor(Number(ms) / 60000) || 0);
  const days = Math.floor(total / 1440);
  const hh = Math.floor((total % 1440) / 60);
  const mm = total % 60;
  return `T+${days}d ${pad2(hh)}:${pad2(mm)}`;
}

/** Create the sim clock/scenario state. Data-only methods; no DOM. */
export function createSimState({ seed = DEFAULT_SIM_SEED, preset = 'steady' } = {}) {
  const state = {
    active: false,
    seed: String(seed ?? DEFAULT_SIM_SEED),
    preset: resolvePreset(preset).name,
    simTimeMs: 0,
    run: 0,
  };

  state.start = (opts = {}) => {
    const nextPreset = resolvePreset(opts.preset ?? state.preset);
    state.preset = nextPreset.name;
    if (opts.seed !== undefined) state.seed = String(opts.seed);
    if (opts.resetTime !== false) state.simTimeMs = 0;
    state.active = true;
    state.run += 1;
    return state.snapshot();
  };

  state.stop = () => {
    state.active = false;
    state.simTimeMs = 0;
    return state.snapshot();
  };

  state.setPreset = (name) => {
    const p = resolvePreset(name);
    if (p.name !== String(name ?? '').trim().toLowerCase() && String(name ?? '').trim()) return null;
    state.preset = p.name;
    return state.snapshot();
  };

  state.setSeed = (seed) => {
    if (seed === undefined || seed === null || String(seed).trim() === '') return null;
    state.seed = String(seed).trim();
    return state.snapshot();
  };

  state.setTime = (ms) => {
    const n = Number(ms);
    state.simTimeMs = Number.isFinite(n) ? Math.max(0, n) : 0;
    return state.simTimeMs;
  };

  state.advance = (ms) => {
    if (!state.active) return state.simTimeMs;
    const n = Number(ms);
    if (Number.isFinite(n) && n > 0) state.simTimeMs += n;
    return state.simTimeMs;
  };

  state.isActive = () => state.active;

  state.snapshot = () => {
    const p = resolvePreset(state.preset);
    const s = seedDescriptor(state.seed);
    return Object.freeze({
      active: state.active,
      seed: state.seed,
      seedHex: s.hex,
      preset: p.name,
      presetLabel: p.label,
      simTimeMs: state.simTimeMs,
      simClock: formatSimTime(state.simTimeMs),
      run: state.run,
    });
  };

  return state;
}

/**
 * Watermark visibility + copy for a sim state. Visible ONLY while sim time is
 * active; text is always SIMULATED and the detail always names the MODELED
 * provenance so a capture can never be mistaken for live survey truth.
 */
export function simWatermark(state) {
  if (!state || !state.active) return Object.freeze({ visible: false, text: '', detail: '' });
  const p = resolvePreset(state.preset);
  const s = seedDescriptor(state.seed);
  return Object.freeze({
    visible: true,
    text: SIM_CLOCK_LABEL,
    detail: `MODELED · ${p.label} · SEED ${s.hex} · ${formatSimTime(state.simTimeMs)}`,
  });
}
