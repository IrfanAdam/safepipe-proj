/* src/ring2/sim/presets.js — the three Phase 04 subsidence scenarios.
 *
 * A preset only shapes the procedural model (bias, bowl density, spread,
 * noise). It carries no measurement claim: every field object built from a
 * preset is stamped `provenance.kind = 'modeled'`.
 *
 * Presets are deliberately far apart so the same seed under different
 * scenarios paints visibly different fields (steady ≈ 0.2 m pitting,
 * drawdown ≈ 1.5 m localised bowls, surge ≈ 0.9 m broad regional sag).
 *
 * [plan:2026-10-13_233337-ops3d-twin-work.md#phase-04]
 */

export const SIM_PRESETS = Object.freeze({
  steady: Object.freeze({
    name: 'steady',
    label: 'STEADY',
    subtitle: 'baseline settlement',
    bias: 0.015,
    regional: 0.02,
    bowls: [2, 3],
    amplitude: [0.04, 0.12],
    spreadM: [2200, 4200],
    noise: 0.012,
    anchorAmplitude: [0.04, 0.08],
    anchorSpreadM: [700, 1200],
  }),
  drawdown: Object.freeze({
    name: 'drawdown',
    label: 'DRAWDOWN',
    subtitle: 'localised depletion',
    bias: 0.06,
    regional: 0.08,
    bowls: [4, 5],
    amplitude: [0.9, 2.2],
    spreadM: [550, 1500],
    noise: 0.045,
    anchorAmplitude: [0.58, 0.92],
    anchorSpreadM: [380, 680],
  }),
  surge: Object.freeze({
    name: 'surge',
    label: 'SURGE',
    subtitle: 'rapid pressure loss',
    bias: 0.22,
    regional: 0.35,
    bowls: [3, 4],
    amplitude: [0.25, 0.65],
    spreadM: [1300, 2600],
    noise: 0.09,
    anchorAmplitude: [0.36, 0.58],
    anchorSpreadM: [520, 900],
  }),
});

export const PRESET_ORDER = Object.freeze(['steady', 'drawdown', 'surge']);

/** Resolve a preset name (case-insensitive); unknown names fall back to steady. */
export function resolvePreset(name) {
  const key = String(name ?? '').trim().toLowerCase();
  return SIM_PRESETS[key] ?? SIM_PRESETS.steady;
}
