/* src/ring2/sim/field-mesh.js — Phase 04 MODELED subsidence field overlay.
 *
 * The HUD preview paints a bounded swatch; this module turns the SAME seeded
 * field (subsidence.js) into a Three.js overlay the integrator can add to the
 * twin scene:
 *   - a vertex-coloured depth surface draped over the terrain relief, and
 *   - marching-squares isobaths (minor + index) at fixed depth intervals.
 *
 * DRAPE (2026-12 fix): the overlay used to sit on a FLAT plane at
 * FIELD_MESH_LIFT_M ≈ 9 m. The site DEM runs -60..194 m, so 41% of that plane
 * sat under the terrain and the low coastal ground (the tank farm, h ≈ -9..-28)
 * left it floating 20-36 m up — it read as nothing over the ground. Pass
 * `heightAt(x, z)` (the same sampleH * VEX sampler main.js gives mountSim) and
 * every surface vertex / isobath point becomes
 *   ground(x, z) + lift [- depth * relief]
 *
 * Honesty contract (binding):
 *   - The mesh is a visualisation of `buildSubsidenceField` output only. It
 *     carries `provenance.kind === 'modeled'`, `survey === false` and the
 *     MODELED label in userData — never imagery, never invented soundings.
 *   - Same field + options -> byte-identical vertices (no Math.random, no
 *     Date, fixed iteration order). The only non-deterministic input is the
 *     CSS token lookup for colour, which falls back to the ops-token values.
 *
 * Visibility contract:
 *   - `isVisible(simState)` is true ONLY while sim time is active
 *     (`state.active === true`), matching sim-state.js's watermark rule.
 *     A freshly built group is born hidden; `applySubsidenceVisibility`
 *     (or `createSubsidenceFieldLayer().sync`) is the single switch.
 *
 * Integrator API (no edits to main.js/mount.js needed):
 *   const layer = createSubsidenceFieldLayer({ simState });
 *   scene.add(layer.object);          // or any sim-owned group
 *   layer.setField(field);            // on preset/seed rebuild
 *   layer.sync(state);                // each HUD render / toggle
 *   layer.dispose();                  // teardown
 *
 * [plan:2026-10-13_233337-ops3d-twin-work.md#phase-04]
 */
import * as THREE from 'three';
import { VEX, EXTENT_M } from '../site.js';
import { DRAPE_LIFTS } from '../drape.js';
import { FIELD_PROVENANCE, fieldDigest } from './subsidence.js';
import { SIM_INCIDENT_THRESHOLDS } from './incidents.js';

/** Drape height (m): above ring/rim linework, below label sprites. */
export const FIELD_MESH_LIFT_M = DRAPE_LIFTS.MASK + 3;
/** Visual relief per metre of modeled depth (m). Not a real elevation claim. */
export const FIELD_MESH_RELIEF = 0.6;
/** Surface mesh is decimated to at most this many quads per axis. */
export const FIELD_MESH_MAX_QUADS = 24;
/** Contour interval ladder (m). The first interval with <= 8 levels wins. */
export const FIELD_LEVEL_INTERVALS = Object.freeze([0.05, 0.1, 0.2, 0.25, 0.5, 1, 2]);
export const FIELD_MESH_LABEL = 'MODELED SUBSIDENCE';

const LAYER_NAME = 'ring2-sim-field-layer';

/* Colour keys resolve from the ops tokens at mount time; the fallbacks are
 * the token values themselves (design-system/ops-tokens.css). */
const COLOR_TOKENS = Object.freeze({
  warm: '--ops-amber-watch',
  hot: '--ops-red-critical',
  pale: '--ops-pale',
});
const COLOR_FALLBACK = Object.freeze({
  '--ops-amber-watch': 0xf0a232,
  '--ops-red-critical': 0xe31919,
  '--ops-pale': 0xffc86a,
});

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smooth = (t) => t * t * (3 - 2 * t);

/** World y of the ground under (x, z); 0 when no sampler is supplied. */
function groundY(heightAt, x, z) {
  if (typeof heightAt !== 'function') return 0;
  try {
    const v = Number(heightAt(x, z));
    return Number.isFinite(v) ? v : 0;
  } catch {
    return 0;
  }
}

function tokenHex(name, root) {
  try {
    const el = root ?? (typeof document !== 'undefined' ? document.documentElement : null);
    if (el && typeof getComputedStyle === 'function') {
      const v = getComputedStyle(el).getPropertyValue(name).trim();
      if (v) return new THREE.Color(v).getHex();
    }
  } catch { /* headless/tests: fall through to the token value */ }
  return COLOR_FALLBACK[name] ?? 0xffffff;
}

/** Draw call palette; override with numeric colours from the caller. */
export function fieldMeshPalette({ warm = null, hot = null, pale = null, root = null } = {}) {
  return Object.freeze({
    warm: warm ?? tokenHex(COLOR_TOKENS.warm, root),
    hot: hot ?? tokenHex(COLOR_TOKENS.hot, root),
    pale: pale ?? tokenHex(COLOR_TOKENS.pale, root),
  });
}

/** First interval that keeps the isobath count small and readable. */
export function chooseLevelStep(maxDepth) {
  const max = Number(maxDepth);
  if (!(max > 0)) return FIELD_LEVEL_INTERVALS[0];
  for (const step of FIELD_LEVEL_INTERVALS) {
    if (max / step <= 8) return step;
  }
  return FIELD_LEVEL_INTERVALS[FIELD_LEVEL_INTERVALS.length - 1];
}

/** Depth levels (m) strictly inside (0, max], at `step`, capped at 8. */
export function fieldLevels(field, step = chooseLevelStep(field?.stats?.max)) {
  const levels = [];
  const max = Number(field?.stats?.max);
  if (!(max > 0) || !(step > 0)) return levels;
  for (let L = step; L <= max + 1e-9 && levels.length < 8; L += step) {
    levels.push(Math.round(L * 1e6) / 1e6);
  }
  return levels;
}

/** Normalized coverage fade over the outer 14% of the field square. */
function edgeFade(x, z, bounds) {
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cz = (bounds.minZ + bounds.maxZ) / 2;
  const hx = (bounds.maxX - bounds.minX) / 2;
  const hz = (bounds.maxZ - bounds.minZ) / 2;
  const r = Math.max(Math.abs(x - cx) / hx, Math.abs(z - cz) / hz);
  const inner = 0.86;
  if (r <= inner) return 1;
  if (r >= 1) return 0;
  return 1 - smooth((r - inner) / (1 - inner));
}

/**
 * Marching squares over the field grid. Returns one flat array of segments
 * per level: [x0,z0,x1,z1, ...]. Deterministic cell/edge order.
 */
export function contourSegments(field, levels) {
  const { nx, nz } = field.bounds;
  const s = field.samples;
  const dx = (field.bounds.maxX - field.bounds.minX) / (nx - 1);
  const dz = (field.bounds.maxZ - field.bounds.minZ) / (nz - 1);
  const out = new Map();
  for (const L of levels) {
    const segs = [];
    for (let iz = 0; iz < nz - 1; iz++) {
      for (let ix = 0; ix < nx - 1; ix++) {
        const h00 = s[iz * nx + ix] - L;
        const h10 = s[iz * nx + ix + 1] - L;
        const h11 = s[(iz + 1) * nx + ix + 1] - L;
        const h01 = s[(iz + 1) * nx + ix] - L;
        let idx = 0;
        if (h00 > 0) idx |= 8;
        if (h10 > 0) idx |= 4;
        if (h11 > 0) idx |= 2;
        if (h01 > 0) idx |= 1;
        if (idx === 0 || idx === 15) continue;
        const ax = field.bounds.minX + ix * dx;
        const az = field.bounds.minZ + iz * dz;
        const bx = ax + dx;
        const bz = az;
        const cx = ax + dx;
        const cz = az + dz;
        const dxx = ax;
        const dzz = az + dz;
        const lerp = (x0, z0, x1, z1, hA, hB) => {
          const t = hA / (hA - hB);
          return [x0 + (x1 - x0) * t, z0 + (z1 - z0) * t];
        };
        const top = () => lerp(ax, az, bx, bz, h00, h10);
        const right = () => lerp(bx, bz, cx, cz, h10, h11);
        const bottom = () => lerp(dxx, dzz, cx, cz, h01, h11);
        const left = () => lerp(ax, az, dxx, dzz, h00, h01);
        const emit = (p, q) => segs.push(p[0], p[1], q[0], q[1]);
        switch (idx) {
          case 1: case 14: emit(left(), bottom()); break;
          case 2: case 13: emit(bottom(), right()); break;
          case 3: case 12: emit(left(), right()); break;
          case 4: case 11: emit(top(), right()); break;
          case 5: emit(top(), left()); emit(bottom(), right()); break;
          case 6: case 9: emit(top(), bottom()); break;
          case 7: case 8: emit(top(), left()); break;
          case 10: emit(top(), right()); emit(left(), bottom()); break;
          default: break;
        }
      }
    }
    out.set(L, segs);
  }
  return out;
}

/** Depth at grid node (ix, iz), shared by surface + contour builders. */
const depthAt = (field, ix, iz) => field.samples[iz * field.bounds.nx + ix];

function buildSurface(field, { palette, lift, relief, stride, heightAt }) {
  const { nx, nz } = field.bounds;
  const cols = Math.floor((nx - 1) / stride) + 1;
  const rows = Math.floor((nz - 1) / stride) + 1;
  const pos = new Float32Array(cols * rows * 3);
  const col = new Float32Array(cols * rows * 4);
  const warm = new THREE.Color(palette.warm);
  const hot = new THREE.Color(palette.hot);
  const criticalM = SIM_INCIDENT_THRESHOLDS.criticalM;
  const c = new THREE.Color();
  for (let r = 0; r < rows; r++) {
    const iz = Math.min(nz - 1, r * stride);
    for (let q = 0; q < cols; q++) {
      const ix = Math.min(nx - 1, q * stride);
      const i = r * cols + q;
      const x = field.bounds.minX + ((field.bounds.maxX - field.bounds.minX) * ix) / (nx - 1);
      const z = field.bounds.minZ + ((field.bounds.maxZ - field.bounds.minZ) * iz) / (nz - 1);
      const d = depthAt(field, ix, iz);
      /* ABSOLUTE threshold ramp (owner rule): amber below 0.50 m, red ONLY at
       * or above 0.50 m, saturating there. The old per-field max made steady
       * (0.14 m peak) paint fully red while the legend promised red = critical. */
      const t = clamp01(d / criticalM);
      const fade = edgeFade(x, z, field.bounds);
      pos[i * 3] = x;
      pos[i * 3 + 1] = groundY(heightAt, x, z) + lift - d * relief;
      pos[i * 3 + 2] = z;
      c.copy(d >= criticalM ? hot : warm);
      col[i * 4] = c.r;
      col[i * 4 + 1] = c.g;
      col[i * 4 + 2] = c.b;
      /* Depth-weighted only: no flat wash. Zero modelled depth stays invisible
       * so the approved land palette is untouched; the cores carry the tint. */
      col[i * 4 + 3] = 0.42 * smooth(t) * fade;
    }
  }
  const idx = new Uint32Array((cols - 1) * (rows - 1) * 6);
  let k = 0;
  for (let r = 0; r < rows - 1; r++) {
    for (let q = 0; q < cols - 1; q++) {
      const a = r * cols + q;
      const b = a + 1;
      const d = a + cols;
      const e = d + 1;
      idx[k++] = a; idx[k++] = d; idx[k++] = b;
      idx[k++] = b; idx[k++] = d; idx[k++] = e;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 4));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeBoundingSphere();
  const m = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 1,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  const mesh = new THREE.Mesh(g, m);
  mesh.name = 'sim-field-surface';
  mesh.frustumCulled = false;
  mesh.renderOrder = 1; // over the ground plate, under the isobaths
  return mesh;
}

function buildContourLines(field, levels, { palette, lift, relief, majorEvery, heightAt }) {
  const major = [];
  const minor = [];
  const majorFade = [];
  const minorFade = [];
  const segsByLevel = contourSegments(field, levels);
  for (let li = 0; li < levels.length; li++) {
    const L = levels[li];
    const segs = segsByLevel.get(L) ?? [];
    const isMajor = (li + 1) % majorEvery === 0;
    const arr = isMajor ? major : minor;
    const fades = isMajor ? majorFade : minorFade;
    for (let i = 0; i < segs.length; i += 2) {
      const x = segs[i];
      const z = segs[i + 1];
      const fade = edgeFade(x, z, field.bounds);
      arr.push(x, groundY(heightAt, x, z) + lift - L * relief + (isMajor ? 0.4 : 0.2), z);
      fades.push(fade);
    }
  }
  const mk = (arr, fades, color, opacity, name) => {
    if (!arr.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(arr), 3));
    const c = new THREE.Color(color);
    const carr = new Float32Array(fades.length * 4);
    for (let i = 0; i < fades.length; i++) {
      carr[i * 4] = c.r;
      carr[i * 4 + 1] = c.g;
      carr[i * 4 + 2] = c.b;
      carr[i * 4 + 3] = smooth(fades[i]);
    }
    g.setAttribute('color', new THREE.BufferAttribute(carr, 4));
    g.computeBoundingSphere();
    const m = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity,
      depthWrite: false,
      toneMapped: false,
    });
    const line = new THREE.LineSegments(g, m);
    line.name = name;
    line.frustumCulled = false;
    /* Paint isobaths over the surface wash: every material here is
     * depthWrite:false, so paint order alone composites. */
    line.renderOrder = 2;
    return line;
  };
  return [
    mk(minor, minorFade, palette.warm, 0.55, 'sim-field-contour-minor'),
    mk(major, majorFade, palette.pale ?? palette.warm, 0.9, 'sim-field-contour-major'),
  ].filter(Boolean);
}

/**
 * Build the MODELED subsidence overlay for one field.
 * @param {object} field output of buildSubsidenceField()
 * @returns {THREE.Group} hidden unless `simState` is active.
 */
export function buildSubsidenceFieldMesh(field, {
  simState = null,
  palette = null,
  levels = null,
  stride = null,
  lift = FIELD_MESH_LIFT_M,
  relief = FIELD_MESH_RELIEF,
  heightAt = null,
  root = null,
} = {}) {
  if (!field || !Array.isArray(field.samples) || !field.bounds) {
    throw new Error('buildSubsidenceFieldMesh: a subsidence field is required');
  }
  const { nx, nz } = field.bounds;
  if (!(nx > 1 && nz > 1)) throw new Error('buildSubsidenceFieldMesh: field grid must be > 1x1');

  const maxDepth = Number.isFinite(field.stats?.max) ? field.stats.max : 0;
  const step = chooseLevelStep(maxDepth);
  const lv = levels ?? fieldLevels(field, step);
  const pal = palette ?? fieldMeshPalette({ root });
  const qStride = stride ?? Math.max(1, Math.ceil((Math.max(nx, nz) - 1) / FIELD_MESH_MAX_QUADS));
  const majorEvery = lv.length > 4 ? 2 : Math.max(1, lv.length);

  const group = new THREE.Group();
  group.name = LAYER_NAME;
  group.add(buildSurface(field, { palette: pal, lift, relief, stride: qStride, heightAt }));
  for (const line of buildContourLines(field, lv, { palette: pal, lift, relief, majorEvery, heightAt })) {
    group.add(line);
  }

  const geometry = group.children.reduce(
    (sum, child) => sum + (child.geometry?.getAttribute('position')?.count ?? 0),
    0,
  );
  const triangles = group.children.reduce(
    (sum, child) => sum + (child.geometry?.index ? child.geometry.index.count / 3 : 0),
    0,
  );

  group.userData = {
    kind: 'subsidence-field-mesh',
    label: field.anchored ? (field.provenance?.label ?? FIELD_MESH_LABEL) : FIELD_MESH_LABEL,
    provenance: field.provenance ?? FIELD_PROVENANCE,
    modeled: true,
    survey: false,
    anchored: !!field.anchored,
    fieldDigest: fieldDigest(field),
    seed: field.seed?.hex ?? null,
    preset: field.preset?.name ?? null,
    bounds: { ...field.bounds },
    levels: Object.freeze([...lv]),
    levelStep: step,
    lift,
    relief,
    draped: typeof heightAt === 'function',
    vertices: geometry,
    triangles,
    extentM: EXTENT_M,
    vex: VEX,
  };
  group.visible = isVisible(simState);
  return group;
}

/** True only while sim time is active (and the layer is enabled). */
export function isVisible(simState, { enabled = true } = {}) {
  return enabled === true && !!(simState && simState.active === true);
}

/** Apply the visibility rule to a built group; returns the new visibility. */
export function applySubsidenceVisibility(group, simState, opts = {}) {
  if (!group) return false;
  group.visible = isVisible(simState, opts);
  return group.visible;
}

function disposeObject(obj) {
  obj.traverse?.((node) => {
    node.geometry?.dispose?.();
    const mats = Array.isArray(node.material) ? node.material : [node.material];
    for (const m of mats) m?.dispose?.();
  });
}

/**
 * Integrator-facing layer. Owns one group, rebuilds it on field changes and
 * keeps visibility in lockstep with the sim state.
 *
 * @returns {{object: THREE.Group, setField, setSimState, sync, setEnabled,
 *            isVisible: () => boolean, dispose, get mesh }}
 */
export function createSubsidenceFieldLayer({
  field = null,
  simState = null,
  enabled = true,
  ...buildOptions
} = {}) {
  const object = new THREE.Group();
  object.name = `${LAYER_NAME}-mount`;
  object.visible = false;
  let current = null;
  let state = simState;
  let isEnabled = enabled !== false;
  let disposed = false;

  const clear = () => {
    if (!current) return;
    object.remove(current);
    disposeObject(current);
    current = null;
  };

  const setField = (next) => {
    if (disposed) return null;
    clear();
    if (!next) return null;
    current = buildSubsidenceFieldMesh(next, { ...buildOptions, simState: state });
    object.add(current);
    object.userData = { ...current.userData, enabled: isEnabled };
    return current;
  };

  const setSimState = (next) => {
    state = next ?? null;
    return sync();
  };

  const sync = (nextState = state) => {
    state = nextState ?? state;
    const visible = !disposed && isVisible(state, { enabled: isEnabled });
    object.visible = visible;
    if (current) current.visible = visible;
    return visible;
  };

  const setEnabled = (on) => {
    isEnabled = on !== false;
    return sync();
  };

  if (field) setField(field);
  sync();

  return {
    object,
    get mesh() { return current; },
    setField,
    setSimState,
    sync,
    setEnabled,
    isVisible: () => object.visible,
    dispose() {
      if (disposed) return;
      disposed = true;
      clear();
      object.visible = false;
    },
  };
}
