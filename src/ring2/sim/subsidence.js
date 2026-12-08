/* src/ring2/sim/subsidence.js — seeded, MODELED subsidence field (Phase 04).
 *
 * Honesty contract (binding):
 *  - provenance.kind is always 'modeled'; survey is always false. There is no
 *    survey dataset in this repo, so the field never claims one.
 *  - The build is data-only (no functions on the returned object), so two
 *    builds from the same seed + preset are `assert.deepEqual` identical.
 *  - Ground sampling is reused as a WEIGHT, never as data: when a baseHeight
 *    callback is supplied (main passes the live DEM sampler), lower ground
 *    settles slightly more. The field stays procedural either way.
 *
 * [plan:2026-10-13_233337-ops3d-twin-work.md#phase-04]
 */
import { EXTENT_M } from '../site.js';
import { hashSeed, mulberry32, seedDescriptor } from './seed.js';
import { resolvePreset } from './presets.js';

export const DEFAULT_BOUNDS = Object.freeze({
  minX: -EXTENT_M / 2,
  maxX: EXTENT_M / 2,
  minZ: -EXTENT_M / 2,
  maxZ: EXTENT_M / 2,
});

export const DEFAULT_GRID = Object.freeze({ nx: 49, nz: 49 });
export const PREVIEW_MAX_DEPTH_M = 2;

export const FIELD_PROVENANCE = Object.freeze({
  kind: 'modeled',
  label: 'MODELED',
  survey: false,
  method: 'seeded procedural drawdown (bowls + value noise)',
  note: 'Not a survey measurement. Scenario geometry is synthetic; ground sampling only weights relief.',
});

/** Anchored variant: same honesty contract, asset-anchored geometry. */
export const FIELD_PROVENANCE_ANCHORED = Object.freeze({
  ...FIELD_PROVENANCE,
  label: 'MODELED · ASSET-ANCHORED',
  method: 'seeded procedural drawdown with asset-anchored bowls (random background bowls suppressed)',
  note: 'Not a survey measurement. Anchor points are registry assets; modelled depths are scenario output.',
  anchored: true,
});

const MAX_ANCHORS = 8;

/** Normalize anchor records/points into deterministic centres. */
export function normalizeAnchors(anchors = []) {
  const out = [];
  for (const a of Array.isArray(anchors) ? anchors : []) {
    const x = Number(a?.x);
    const z = Number(a?.z);
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
    out.push({ key: typeof a.key === 'string' ? a.key : `${x},${z}`, x, z });
  }
  out.sort((a, b) => a.key.localeCompare(b.key) || a.x - b.x || a.z - b.z);
  return out.slice(0, MAX_ANCHORS);
}

const round6 = (v) => Math.round(v * 1e6) / 1e6;
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smooth = (t) => t * t * (3 - 2 * t);

/** Seeded value-noise lattice over a normalized [0,1]² domain. */
function valueNoise(rand, cells) {
  const n = Math.max(2, cells | 0);
  const lat = new Float64Array((n + 1) * (n + 1));
  for (let i = 0; i < lat.length; i++) lat[i] = rand();
  return (u, v) => {
    const fx = clamp01(u) * n;
    const fz = clamp01(v) * n;
    const ix = Math.min(n - 1, Math.floor(fx));
    const iz = Math.min(n - 1, Math.floor(fz));
    const tx = smooth(fx - ix);
    const tz = smooth(fz - iz);
    const i00 = iz * (n + 1) + ix;
    const i10 = i00 + 1;
    const i01 = i00 + (n + 1);
    const i11 = i01 + 1;
    const a = lat[i00] + (lat[i10] - lat[i00]) * tx;
    const b = lat[i01] + (lat[i11] - lat[i01]) * tx;
    return a + (b - a) * tz;
  };
}

/** Sample a numeric base-height callback; null when absent or unusable. */
function sampleBase(fn, x, z) {
  if (typeof fn !== 'function') return null;
  try {
    const v = Number(fn(x, z));
    return Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * Build one deterministic subsidence field.
 * @returns {object} plain data — deep-equal across identical inputs.
 */
export function buildSubsidenceField({
  seed = 1,
  preset = 'steady',
  bounds = DEFAULT_BOUNDS,
  nx = DEFAULT_GRID.nx,
  nz = DEFAULT_GRID.nz,
  baseHeight = null,
  anchors = null,
} = {}) {
  const p = resolvePreset(preset);
  const desc = seedDescriptor(seed);
  const anchorList = normalizeAnchors(anchors);
  const anchored = anchorList.length > 0;
  const b = {
    minX: Number(bounds.minX),
    maxX: Number(bounds.maxX),
    minZ: Number(bounds.minZ),
    maxZ: Number(bounds.maxZ),
  };
  const gw = Math.max(2, nx | 0);
  const gh = Math.max(2, nz | 0);
  const w = b.maxX - b.minX;
  const d = b.maxZ - b.minZ;
  if (!(w > 0 && d > 0)) throw new Error('buildSubsidenceField: bounds must be positive');

  // One stream owns bowls then noise, in a fixed order — same seed, same field.
  const rand = mulberry32(hashSeed(`${desc.input}|${p.name}|v1`));

  // Base relief weight: reuse live ground sampling only to nudge low ground.
  const baseAt = new Float64Array(gw * gh);
  let baseOK = 0;
  let baseMin = Infinity;
  let baseMax = -Infinity;
  for (let iz = 0; iz < gh; iz++) {
    for (let ix = 0; ix < gw; ix++) {
      const x = b.minX + (w * ix) / (gw - 1);
      const z = b.minZ + (d * iz) / (gh - 1);
      const h = sampleBase(baseHeight, x, z);
      const i = iz * gw + ix;
      baseAt[i] = h === null ? 0 : h;
      if (h !== null) {
        baseOK += 1;
        baseMin = Math.min(baseMin, h);
        baseMax = Math.max(baseMax, h);
      }
    }
  }
  const relief = baseOK > 0 && baseMax - baseMin > 1e-6 ? baseMax - baseMin : 0;

  // Anchored mode SUPPRESSES random background bowls: the owner complaint was
  // that the heat red blob sat kilometres from the terminal while the incident
  // rings sat on real assets. With anchors, the modeled maxima must coincide
  // with those assets. No-anchor mode keeps the original stream byte-identical.
  const bowlCount = anchored
    ? 0
    : p.bowls[0] + Math.floor(rand() * (p.bowls[1] - p.bowls[0] + 1));
  const bowls = [];
  for (let i = 0; i < bowlCount; i++) {
    bowls.push({
      cx: b.minX + rand() * w,
      cz: b.minZ + rand() * d,
      amp: p.amplitude[0] + rand() * (p.amplitude[1] - p.amplitude[0]),
      spread: p.spreadM[0] + rand() * (p.spreadM[1] - p.spreadM[0]),
    });
  }
  const anchorBowls = anchored
    ? anchorList.map((a) => {
      const r = mulberry32(hashSeed(`${desc.input}|${p.name}|anchor|v1|${a.key}`));
      const amp = p.anchorAmplitude[0] + r() * (p.anchorAmplitude[1] - p.anchorAmplitude[0]);
      const spread = p.anchorSpreadM[0] + r() * (p.anchorSpreadM[1] - p.anchorSpreadM[0]);
      return { key: a.key, cx: a.x, cz: a.z, amp, spread };
    })
    : [];
  const noiseA = valueNoise(rand, 7);
  const noiseB = valueNoise(rand, 19);
  const midX = (b.minX + b.maxX) / 2;

  const samples = new Array(gw * gh);
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  for (let iz = 0; iz < gh; iz++) {
    for (let ix = 0; ix < gw; ix++) {
      const x = b.minX + (w * ix) / (gw - 1);
      const z = b.minZ + (d * iz) / (gh - 1);
      const i = iz * gw + ix;
      const u = ix / (gw - 1);
      const v = iz / (gh - 1);
      let bowl = 0;
      for (const o of bowls) {
        const dx = x - o.cx;
        const dz = z - o.cz;
        bowl += o.amp * Math.exp(-((dx * dx + dz * dz) / (o.spread * o.spread)));
      }
      for (const o of anchorBowls) {
        const dx = x - o.cx;
        const dz = z - o.cz;
        bowl += o.amp * Math.exp(-((dx * dx + dz * dz) / (o.spread * o.spread)));
      }
      // Low ground (relative to the sampled base relief) settles more; a flat
      // or absent base leaves the weight at 1 — the field stays procedural.
      const low = relief > 0 ? (baseMax - baseAt[i]) / relief : 0.5;
      const weight = 0.6 + 0.4 * clamp01(low);
      const regional = p.regional * ((x - midX) / (w / 2));
      const noise = p.noise * ((noiseA(u, v) - 0.5) + 0.5 * (noiseB(u, v) - 0.5));
      const depth = Math.max(0, p.bias + regional * weight + bowl * weight + noise);
      const q = round6(depth);
      samples[i] = q;
      min = Math.min(min, q);
      max = Math.max(max, q);
      sum += q;
    }
  }

  const baseField = {
    kind: 'subsidence',
    provenance: FIELD_PROVENANCE,
    seed: desc,
    preset: Object.freeze({ name: p.name, label: p.label, subtitle: p.subtitle }),
    baseSampled: baseOK > 0,
    bounds: Object.freeze({ ...b, nx: gw, nz: gh }),
    stats: Object.freeze({
      min: round6(min),
      max: round6(max),
      mean: round6(sum / samples.length),
    }),
    samples,
  };
  if (!anchored) return baseField;
  return {
    ...baseField,
    anchored: true,
    provenance: FIELD_PROVENANCE_ANCHORED,
    anchors: Object.freeze(anchorBowls.map((a) => Object.freeze({
      key: a.key,
      x: round6(a.cx),
      z: round6(a.cz),
      ampM: round6(a.amp),
      spreadM: round6(a.spread),
    }))),
  };
}

/**
 * Bilinear depth (metres, ≥ 0) at world x/z. Outside the field extent reads 0
 * — the model explicitly does not extrapolate past its bounds.
 */
export function sampleSubsidence(field, x, z) {
  const b = field?.bounds;
  if (!b || !Array.isArray(field.samples)) return 0;
  if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) return 0;
  const fx = ((x - b.minX) / (b.maxX - b.minX)) * (b.nx - 1);
  const fz = ((z - b.minZ) / (b.maxZ - b.minZ)) * (b.nz - 1);
  const ix = Math.min(b.nx - 2, Math.floor(fx));
  const iz = Math.min(b.nz - 2, Math.floor(fz));
  const tx = fx - ix;
  const tz = fz - iz;
  const i00 = iz * b.nx + ix;
  const s = field.samples;
  const a = s[i00] + (s[i00 + 1] - s[i00]) * tx;
  const c = s[i00 + b.nx] + (s[i00 + b.nx + 1] - s[i00 + b.nx]) * tx;
  return a + (c - a) * tz;
}

/** FNV-1a over quantized samples — a compact identity for tests/telemetry. */
export function fieldDigest(field) {
  let h = 2166136261;
  for (const v of field?.samples ?? []) {
    const q = Math.round(Number(v) * 1e6) | 0;
    h ^= q & 0xff; h = Math.imul(h, 16777619);
    h ^= (q >>> 8) & 0xff; h = Math.imul(h, 16777619);
    h ^= (q >>> 16) & 0xff; h = Math.imul(h, 16777619);
    h ^= (q >>> 24) & 0xff; h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}
