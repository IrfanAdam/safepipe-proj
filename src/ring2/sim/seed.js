/* src/ring2/sim/seed.js — deterministic seed handling for the Phase 04 sim.
 *
 * The subsidence field is MODELED: it is a seeded procedural drawdown, never
 * a survey measurement. Every random draw comes from mulberry32, so the same
 * seed (string or number) reproduces byte-identical field samples — no
 * Math.random, no Date, no platform entropy anywhere in the field build.
 *
 * [plan:2026-10-13_233337-ops3d-twin-work.md#phase-04]
 */

/** FNV-1a 32-bit hash of any seed input (numbers use their decimal string). */
export function hashSeed(seed) {
  const s = String(seed ?? '');
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** mulberry32 PRNG: one uint32 seed in, a deterministic [0,1) stream out. */
export function mulberry32(seed) {
  let t = seed >>> 0;
  return function next() {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/** A stable, readable descriptor carried by the field + watermark. */
export function seedDescriptor(seed) {
  const input = String(seed ?? '');
  const u32 = hashSeed(input);
  return Object.freeze({
    input,
    u32,
    hex: u32.toString(16).padStart(8, '0'),
  });
}
