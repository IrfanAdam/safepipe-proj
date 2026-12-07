// src/ring2/time/scene-time.js — Phase 03 scene consumer for the time feed.
//
// The feed (time/feed.js) answers "what was the plant doing at t"; the bar
// (time/hud-time.js) prints it and tints the DOM. Until this module nothing
// applied that state to the 3D twin: `lastTimeState` was stored and exposed
// while the scene stayed frozen. This is the missing consumer.
//
// What it draws, all from registry anchors + feed state (never invented
// coordinates):
//   · infra   — one flat status ring per DEGRADED asset (instanced; the
//               count changes as the scrubber moves: 60 at day 0, ~127 at
//               day 15 on the shipped seed). Nominal/watch stay unmarked so
//               the plant does not turn into a carpet of rings.
//   · work    — one ground ring + one beacon per WO fixture (16), coloured
//               by status (open / in progress / done) with progress in the
//               ring's inner radius. Anchors are the fixture asset keys
//               resolved through the Phase 02 registry contract.
//   · weather — 3D wind streaks that travel with the feed's wind vector, and
//               a temperature-driven ambient fill light (warm day / cool
//               night). The land/water palette is untouched: no fog, no
//               tonemap, no ground material edits.
//   · quakes  — an epicentre beacon + ground ring per catalogued event at its
//               real lat/lon projected into the ring2 world (site.geoToWorld).
//               The expanding pulse ring is drawn ONLY while the feed flags
//               `pulse` (M4.5 / 150 km gate + 24 h window); below-gate events
//               stay as silent markers.
//
// Honesty rules:
//  - No coordinate is authored here. Assets come from registry records, quakes
//    from the feed's projected lat/lon, streaks from the site extent.
//  - No time state = no markers (empty feed draws an empty layer, never a
//    plausible default).
//  - The layer never touches terrain/water materials or the ground palette.
//
// Pure derivation (`deriveTimeScene`) has no three/DOM so node pins every
// value; `createSceneTimeLayer` is the three builder used by main.js.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-03]

import * as THREE from 'three';
import { geoToWorld } from '../site.js';
import { RISK } from '../feeds/seismic.js';
import { hashSeed, mulberry32 } from './feed.js';

/** Coarse status/kind palette. Scene-only (three has no CSS vars). */
export const SCENE_TIME_COLORS = Object.freeze({
  degraded: 0xd0453b,
  watch: 0xcda24a,
  nominal: 0x4a9d6b,
  woOpen: 0xd99a3d,
  woWip: 0x43a9ef,
  woDone: 0x5c8f74,
  quake: 0x9c8f86,
  quakePulse: 0xff6a3d,
  /* Phase 03 revision: the first pass shipped #cfe0ea at 0.6 and read as
   * bright painted bars over the tanks. Desaturated a step (S 39% -> ~19%)
   * so the streaks read as air, not paint. */
  wind: 0xc8d3d8,
});

/** Marker capacities — instanced buffers, sized once, count set per tick. */
export const SCENE_TIME_CAPACITY = Object.freeze({
  degraded: 640,
  workOrders: 32,
  quakes: 64,
  /* Phase 03 revision: 90 quads carpeted the plant at NEAR. 50 sparse
   * streaks (44% off the first pass) read as air motion and never compete
   * with the tanks/roads. */
  windStreaks: 50,
});

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v, n) => Math.round(v * 10 ** n) / 10 ** n;

/* ---------------------------------------------------------------- colours */

/** Status key -> scene colour (hex int). Unknown statuses read as watch. */
export function statusColor(status) {
  if (status === 'nominal') return SCENE_TIME_COLORS.nominal;
  if (status === 'degraded') return SCENE_TIME_COLORS.degraded;
  return SCENE_TIME_COLORS.watch;
}

/** Work-order status -> scene colour (hex int). */
export function woColor(status) {
  if (status === 'done') return SCENE_TIME_COLORS.woDone;
  if (status === 'in_progress') return SCENE_TIME_COLORS.woWip;
  return SCENE_TIME_COLORS.woOpen;
}

/* ---------------------------------------------------------------- weather */

export const TEMP_RANGE_C = Object.freeze({ min: -10, max: 40 });

/** Fill-light intensity band (cool end … warm end). Exported for the pins. */
export const TEMP_LIGHT_MIN = 0.1;
export const TEMP_LIGHT_MAX = 0.34;

/**
 * Where the cool→warm hue ramp spends its endpoints, in normalised
 * temperature (0 = -10 °C, 1 = +40 °C). 0.14 ≈ -3 °C, 0.74 ≈ +27 °C: the
 * plausible Sangachal band, so a mild day already reads warm and a cold night
 * already reads cool instead of both landing on neutral grey.
 */
export const COLOR_SPAN = Object.freeze({ lo: 0.14, hi: 0.74 });

/**
 * Temperature -> fill-light recipe. Cold reads cool blue and dim; warm reads
 * amber and stronger.
 *
 * Phase 03 revision: ±0.11 (0.201 max) was invisible at ISO — the base rig
 * already runs a 0.55 neutral ambient, so a fifth of that could not move the
 * land tone. Two things changed:
 *   · intensity band 0.10…0.34 — wide enough to read at ISO, still a fill.
 *   · the hue follows a *colour* curve (COLOR_SPAN) that is steeper than the
 *     linear temperature curve. A straight cool→warm lerp crosses neutral at
 *     the middle of the range, so a 4 °C night and a 17 °C afternoon landed
 *     ~0.4 RGB apart and were indistinguishable. The hue curve spends the
 *     authored cool/warm endpoints across the plausible site band (roughly
 *     -3…27 °C) and clamps outside it, so mild-warm reads warm and mild-cold
 *     reads cool without touching the land/water palette.
 * No fog, no tonemap, no material edit.
 * @param {number|null} tempC
 */
export function temperatureProfile(tempC) {
  const c = tempC === null || tempC === undefined || tempC === '' ? NaN : Number(tempC);
  if (!Number.isFinite(c)) {
    return { known: false, t: null, color: null, hex: null, intensity: 0 };
  }
  const { min, max } = TEMP_RANGE_C;
  const t = clamp((c - min) / (max - min), 0, 1);
  // Hue curve: 0 at TEMP_RANGE_C.min + span below, 1 at the top of the band.
  const tc = clamp((t - COLOR_SPAN.lo) / (COLOR_SPAN.hi - COLOR_SPAN.lo), 0, 1);
  // Cool 0x9db4d2 -> warm 0xffb877, linear in the colour curve.
  const cool = { r: 157, g: 180, b: 210 };
  const warm = { r: 255, g: 184, b: 119 };
  const mix = (a, b) => Math.round(a + (b - a) * tc);
  const color = { r: mix(cool.r, warm.r), g: mix(cool.g, warm.g), b: mix(cool.b, warm.b) };
  const hex = (color.r << 16) | (color.g << 8) | color.b;
  const intensity = round(TEMP_LIGHT_MIN + (TEMP_LIGHT_MAX - TEMP_LIGHT_MIN) * t, 3);
  return { known: true, t: round(t, 3), color, hex, intensity };
}

/**
 * Meteorological wind (speed m/s, bearing the wind comes FROM) -> world
 * travel vector. Ring2 +x = east, +z = south, so a wind from 0° (north)
 * travels toward +z.
 */
export function windVector(windMs, windDeg) {
  const speed = Number.isFinite(Number(windMs)) && Number(windMs) > 0 ? Number(windMs) : 0;
  const raw = Number(windDeg);
  const deg = Number.isFinite(raw) ? ((raw % 360) + 360) % 360 : 0;
  const rad = (deg * Math.PI) / 180;
  return {
    speed,
    deg,
    x: round(-Math.sin(rad) * speed, 3) || 0,
    z: round(Math.cos(rad) * speed, 3) || 0,
    /** Streak length in metres, clamped so calm air still reads as air. */
    streakM: round(clamp(speed * 6, 4, 90), 2),
  };
}

/* ---------------------------------------------------------------- registry */

const recordRadius = (record) => {
  if (!record) return 0;
  if (Number.isFinite(record.r) && record.r > 0) return record.r;
  const b = record.bounds;
  if (b && Number.isFinite(b.minX)) {
    return Math.max(b.maxX - b.minX, b.maxZ - b.minZ) / 2;
  }
  return 0;
};

/** Resolve a key through the registry (Map or list), null when absent. */
export function resolveRecord(registry, key) {
  if (!key) return null;
  const byKey = registry?.byKey;
  if (byKey && typeof byKey.get === 'function') return byKey.get(key) ?? null;
  const list = Array.isArray(registry) ? registry : registry?.list;
  if (!Array.isArray(list)) return null;
  return list.find((r) => r?.key === key) ?? null;
}

/* ---------------------------------------------------------------- derive */

/**
 * Pure scene state for one feed instant.
 *
 * @param {object} state feed.at(t) / feed.liveAt(now)
 * @param {object} [opts]
 * @param {object} [opts.registry] Phase 02 registry (Map/list)
 * @returns {{
 *   t: string|null, live: boolean,
 *   infra: {degraded: Array, counts: object},
 *   workOrders: Array, weather: object, quakes: Array
 * }}
 */
export function deriveTimeScene(state, { registry = null } = {}) {
  const s = state ?? {};
  const infraRows = Array.isArray(s.infra) ? s.infra : [];
  const counts = { nominal: 0, watch: 0, degraded: 0 };
  const degraded = [];

  for (const row of infraRows) {
    if (!row || counts[row.status] === undefined) continue;
    counts[row.status] += 1;
    if (row.status !== 'degraded') continue;
    const record = resolveRecord(registry, row.assetKey);
    if (!record || !Number.isFinite(record.x) || !Number.isFinite(record.z)) continue;
    const r = recordRadius(record);
    degraded.push({
      key: row.assetKey,
      name: row.name ?? record.name ?? row.assetKey,
      status: row.status,
      state: Number(row.state),
      color: SCENE_TIME_COLORS.degraded,
      x: record.x,
      z: record.z,
      radius: round(clamp(r * 1.9, 9, 80), 2),
      // Severity: 0 at the watch edge, 1 at fully degraded.
      severity: round(clamp((0.5 - Number(row.state)) / 0.5, 0, 1), 3),
    });
  }

  const workOrders = [];
  for (const wo of Array.isArray(s.workOrders) ? s.workOrders : []) {
    if (!wo?.assetKey) continue;
    const record = resolveRecord(registry, wo.assetKey);
    if (!record || !Number.isFinite(record.x) || !Number.isFinite(record.z)) continue;
    const h = Number.isFinite(record.h) ? record.h : 6;
    workOrders.push({
      id: wo.id,
      assetKey: wo.assetKey,
      title: wo.title ?? wo.id,
      kind: wo.kind ?? null,
      priority: wo.priority ?? null,
      status: wo.status ?? 'open',
      progress: Number.isFinite(wo.progress) ? wo.progress : 0,
      color: woColor(wo.status),
      x: record.x,
      z: record.z,
      h,
      radius: round(clamp(recordRadius(record) * 1.5, 18, 70), 2),
      /** Only in-progress work animates; open/done are static markers. */
      pulse: wo.status === 'in_progress',
    });
  }

  const w = s.weather ?? null;
  const wind = windVector(w?.windMs, w?.windDeg);
  const temp = temperatureProfile(w?.tempC);

  const quakes = [];
  for (const q of Array.isArray(s.quakes) ? s.quakes : []) {
    if (!Number.isFinite(q?.lat) || !Number.isFinite(q?.lon)) continue;
    const { x, z } = geoToWorld(q.lat, q.lon);
    const mag = Number.isFinite(q.mag) ? q.mag : null;
    quakes.push({
      id: q.id,
      mag,
      time: q.time ?? null,
      lat: q.lat,
      lon: q.lon,
      distanceKm: Number.isFinite(q.distanceKm) ? round(q.distanceKm, 1) : null,
      pulse: q.pulse === true,
      // Silent unless the risk gate fired — the marker exists either way.
      silent: q.pulse !== true,
      x: round(x, 1),
      z: round(z, 1),
      radius: round(clamp(60 + (mag ?? 2.5) * 40, 60, 320), 1),
      color: q.pulse === true ? SCENE_TIME_COLORS.quakePulse : SCENE_TIME_COLORS.quake,
    });
  }

  return {
    t: s.t ?? null,
    live: s.live === true,
    infra: { degraded, counts, marked: degraded.length, total: infraRows.length },
    workOrders,
    weather: {
      known: !!w && Number.isFinite(Number(w.tempC)),
      tempC: w && Number.isFinite(Number(w.tempC)) ? Number(w.tempC) : null,
      rainMm: w && Number.isFinite(Number(w.rainMm)) ? Number(w.rainMm) : null,
      windMs: wind.speed,
      windDeg: wind.deg,
      source: w?.source ?? null,
      wind,
      temp,
      rainOpacity: round(clamp((Number(w?.rainMm) || 0) / 8, 0, 1) * 0.22, 3),
    },
    quakes,
    thresholds: { minMag: RISK.minMag, maxRadiusKm: RISK.maxRadiusKm, pulseWindowHours: RISK.pulseWindowHours },
  };
}

/* ---------------------------------------------------------------- layer */

const LAYER_LIFT_M = 1.5; // above the paving/road stack, below the ring line
const PULSE_PERIOD_MS = 2600;
/* Phase 03 revision: the first pass drew 14 m-wide opaque quads and they read
 * as painted bars. The nominal width is kept (it is what survives the 2.6 km
 * NEAR view) but the geometry tapers and the alphaMap feathers the edge, so
 * the same footprint reads as a streak instead of tape. */
const WIND_STREAK_WIDTH_M = 14;
const WIND_GAIN = 6; // visual time-lapse for streaks (m/s -> m/s on screen)
const WIND_BOX_M = 950;
const WIND_LIFT_MIN_M = 40; // streak band above the plant roofs …
const WIND_LIFT_MAX_M = 185; // … never a column up to 385 m
const WIND_OPACITY_BASE = 0.17;
const WIND_OPACITY_GAIN = 0.11;
const WIND_OPACITY_SPEED_REF = 75; // 7 m/s -> ~0.26, 8+ m/s -> 0.28 cap

const flatQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
const UP = new THREE.Vector3(0, 1, 0);

/**
 * One wind streak as a tapered ribbon, in the same unit space as the old
 * plane (x = length, y = width) so the instance scale still means metres.
 * Width peaks a third of the way back from the tail and thins to a hairline
 * at the head; 10 segments = 20 tris, still one instanced draw call.
 */
export function buildStreakGeometry(segments = 10) {
  const positions = [];
  const uvs = [];
  const index = [];
  for (let i = 0; i <= segments; i += 1) {
    const u = i / segments;
    const taper = Math.pow(Math.sin(Math.PI * u), 0.5) * (0.78 + 0.22 * (1 - u));
    const half = 0.5 * taper;
    const x = u - 0.5;
    positions.push(x, -half, 0, x, half, 0);
    uvs.push(u, 0, u, 1);
    if (i < segments) {
      const a = i * 2;
      index.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(index);
  geo.computeVertexNormals();
  geo.userData = { kind: 'tapered-streak', segments };
  return geo;
}

/**
 * Soft-edge alpha ramp for the streak ribbon: a solid core with feathered
 * flanks and both ends faded (short tail ramp, long head ramp). A pure
 * triangle profile read as "nearly invisible" at 2.6 km, so the core holds
 * full alpha and only the outer 40% feathers. three's alphaMap reads the
 * green channel; a DataTexture keeps this node-safe (no canvas).
 */
export function buildStreakAlphaMap(w = 48, h = 8) {
  const data = new Uint8Array(w * h * 4);
  for (let j = 0; j < h; j += 1) {
    const v = h > 1 ? j / (h - 1) : 0.5;
    const lateral = clamp((1 - Math.abs(v * 2 - 1)) / 0.62, 0, 1);
    for (let i = 0; i < w; i += 1) {
      const u = w > 1 ? i / (w - 1) : 0.5;
      const tail = Math.min(1, u / 0.12);
      const head = Math.min(1, (1 - u) / 0.3);
      const a = lateral * Math.min(tail, head);
      const k = (j * w + i) * 4;
      data[k] = 255;
      data[k + 1] = Math.round(clamp(a, 0, 1) * 255);
      data[k + 2] = 255;
      data[k + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

function makeRing(count, color) {
  const geo = new THREE.RingGeometry(0.72, 1, 28);
  const mat = new THREE.MeshBasicMaterial({
    color,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
    toneMapped: false,
  });
  const mesh = new THREE.InstancedMesh(geo, mat, count);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(count * 3), 3);
  mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  mesh.name = 'scene-time';
  return mesh;
}

function makeBeacon(count, color) {
  const geo = new THREE.OctahedronGeometry(1, 0);
  const mat = new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
    toneMapped: false,
  });
  const mesh = new THREE.InstancedMesh(geo, mat, count);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(count * 3), 3);
  mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.renderOrder = 6;
  mesh.name = 'scene-time-beacons';
  return mesh;
}

/**
 * Build the three side of the layer and add it to `scene`.
 *
 * @param {object} opts
 * @param {object} opts.scene        three scene (twin.scene)
 * @param {object} opts.registry     Phase 02 registry (Map/list)
 * @param {(x:number,z:number)=>number} [opts.groundY]  DEM height sampler
 * @param {()=>number} [opts.getMix] current mix 0..100 (markers fade with it)
 * @param {string|number} [opts.seed] streak seed
 */
export function createSceneTimeLayer({
  scene,
  registry = null,
  groundY = () => 0,
  getMix = () => 100,
  seed = 'sangachal-03',
} = {}) {
  if (!scene || typeof scene.add !== 'function') {
    throw new Error('createSceneTimeLayer: scene required');
  }

  const group = new THREE.Group();
  group.name = 'scene-time-layer';
  scene.add(group);

  // --- infra: degraded asset rings ---------------------------------------
  const degradedMesh = makeRing(SCENE_TIME_CAPACITY.degraded, 0xffffff);
  group.add(degradedMesh);

  // --- work orders: ground ring + beacon ----------------------------------
  const woRing = makeRing(SCENE_TIME_CAPACITY.workOrders, 0xffffff);
  woRing.name = 'scene-time-wo';
  group.add(woRing);
  const woBeacon = makeBeacon(SCENE_TIME_CAPACITY.workOrders, 0xffffff);
  group.add(woBeacon);

  // --- quakes: ground ring + beacon + expanding pulse ---------------------
  const quakeRing = makeRing(SCENE_TIME_CAPACITY.quakes, 0xffffff);
  quakeRing.name = 'scene-time-quakes';
  group.add(quakeRing);
  const quakeBeacon = makeBeacon(SCENE_TIME_CAPACITY.quakes, 0xffffff);
  quakeBeacon.name = 'scene-time-quake-beacons';
  group.add(quakeBeacon);

  const pulseGeo = new THREE.RingGeometry(0.82, 1, 48);
  const pulseMat = new THREE.MeshBasicMaterial({
    color: SCENE_TIME_COLORS.quakePulse,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    toneMapped: false,
  });
  const pulseRing = new THREE.Mesh(pulseGeo, pulseMat);
  pulseRing.name = 'scene-time-quake-pulse';
  pulseRing.visible = false;
  pulseRing.renderOrder = 7;
  group.add(pulseRing);

  // --- weather: wind streaks + temperature fill light ----------------------
  /* Streaks are thin tapered ribbons (not LineSegments and not quads): a
   * WebGL line is always 1 px and vanished against the plant at 2.6 km, while
   * a 10 m soft-edged ribbon reads as air motion at NEAR and at ISO without
   * touching the ground palette. 34 instances = one draw call; alphaMap
   * feathers the silhouette so no bar edge ever lands on a tank. */
  const windCount = SCENE_TIME_CAPACITY.windStreaks;
  const windGeometry = buildStreakGeometry(10);
  const windAlphaMap = buildStreakAlphaMap();
  const windMat = new THREE.MeshBasicMaterial({
    color: SCENE_TIME_COLORS.wind,
    transparent: true,
    opacity: 0,
    depthWrite: false, // never punches a hole in the tanks it passes over
    depthTest: true, // …but a tank in front still hides it
    alphaMap: windAlphaMap,
    side: THREE.DoubleSide,
    blending: THREE.NormalBlending,
    toneMapped: false,
  });
  const windMesh = new THREE.InstancedMesh(windGeometry, windMat, windCount);
  windMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  windMesh.count = 0;
  windMesh.frustumCulled = false;
  windMesh.renderOrder = 3;
  windMesh.name = 'scene-time-wind';
  group.add(windMesh);
  const streakPositions = new Float32Array(windCount * 3);

  const tempLight = new THREE.AmbientLight(0xffffff, 0);
  tempLight.name = 'scene-time-temp-light';
  scene.add(tempLight);

  // Streak bases: deterministic in the site footprint, so two builds agree.
  // Per-streak length/width jitter keeps the field from reading as a grid.
  const rnd = mulberry32(hashSeed(`${seed}|wind`));
  const streakBase = [];
  for (let i = 0; i < windCount; i += 1) {
    streakBase.push({
      x: (rnd() * 2 - 1) * WIND_BOX_M,
      z: (rnd() * 2 - 1) * WIND_BOX_M,
      y: WIND_LIFT_MIN_M + rnd() * (WIND_LIFT_MAX_M - WIND_LIFT_MIN_M),
      lenK: 0.8 + rnd() * 0.55,
      widK: 0.75 + rnd() * 0.4,
    });
  }
  // Live head positions (metres) — advanced per frame along the wind vector.
  const heads = streakBase.map((b) => ({ x: b.x, z: b.z, y: b.y, lenK: b.lenK, widK: b.widK }));

  let derived = deriveTimeScene(null, { registry });
  let lastApplyMs = 0;
  let lastTickMs = 0;
  let opacityScale = 1;

  const groundYAt = (x, z) => {
    try {
      const y = Number(groundY(x, z));
      return Number.isFinite(y) ? y : 0;
    } catch {
      return 0;
    }
  };

  // Scratch objects for instance writes (apply runs per feed tick, not per
  // frame, but there is still no reason to allocate 700 matrices a second).
  const scratchPos = new THREE.Vector3();
  const scratchQuat = new THREE.Quaternion();
  const scratchScale = new THREE.Vector3();
  const scratchMat = new THREE.Matrix4();
  const scratchColor = new THREE.Color();

  /** Write one instance matrix (position + per-axis scale, flat on ground). */
  function setInstance(mesh, i, x, y, z, sx, sy, sz, flat = true) {
    scratchPos.set(x, y, z);
    scratchQuat.copy(flat ? flatQuat : scratchQuat.identity());
    scratchScale.set(sx, sy, sz);
    scratchMat.compose(scratchPos, scratchQuat, scratchScale);
    mesh.setMatrixAt(i, scratchMat);
  }

  /** Upright instance (beacons are octahedra, never laid flat). */
  function setBeacon(mesh, i, x, y, z, sx, sy, sz) {
    scratchPos.set(x, y, z);
    scratchQuat.identity();
    scratchScale.set(sx, sy, sz);
    scratchMat.compose(scratchPos, scratchQuat, scratchScale);
    mesh.setMatrixAt(i, scratchMat);
  }

  function setColor(mesh, i, hex) {
    scratchColor.setHex(hex); // sRGB -> linear, same conversion as setHex on a material
    mesh.setColorAt(i, scratchColor);
  }

  function mixScale() {
    const m = Number(getMix());
    return Number.isFinite(m) ? clamp(m / 100, 0, 1) : 1;
  }

  /**
   * Streak alpha. Bounded on purpose (0.15 … 0.28): the first pass ran to 0.6
   * and the streaks became the brightest thing on screen at NEAR.
   */
  function windOpacity() {
    const speed = derived.weather.wind.speed;
    if (!(speed > 0)) return 0;
    const k = WIND_OPACITY_BASE + Math.min(WIND_OPACITY_GAIN, speed / WIND_OPACITY_SPEED_REF);
    return round(k * opacityScale, 3);
  }

  /** Visible streak length: a real motion dash, not a 300 m tape line. */
  function streakLength(wind) {
    return Math.round(clamp(wind.streakM * 3.2, 34, 170));
  }

  function applyOpacity() {
    const k = opacityScale;
    degradedMesh.material.opacity = 0.8 * k;
    woRing.material.opacity = 0.9 * k;
    woBeacon.material.opacity = 0.95 * k;
    quakeRing.material.opacity = 0.85 * k;
    quakeBeacon.material.opacity = 0.95 * k;
    windMat.opacity = windOpacity();
    // pulse opacity is owned by tick(); it applies this same opacityScale.
  }

  /** Apply one feed state to the scene. Returns the derived summary. */
  function apply(state, { nowMs = Date.now() } = {}) {
    derived = deriveTimeScene(state, { registry });
    lastApplyMs = nowMs;
    opacityScale = mixScale();

    // Infra — degraded rings only.
    const list = derived.infra.degraded.slice(0, SCENE_TIME_CAPACITY.degraded);
    degradedMesh.count = list.length;
    list.forEach((row, i) => {
      setInstance(degradedMesh, i, row.x, groundYAt(row.x, row.z) + LAYER_LIFT_M, row.z, row.radius, row.radius, 1);
      setColor(degradedMesh, i, row.color);
    });
    if (degradedMesh.instanceMatrix) degradedMesh.instanceMatrix.needsUpdate = true;
    if (degradedMesh.instanceColor) degradedMesh.instanceColor.needsUpdate = true;

    // Work orders — ground ring (radius by asset) + beacon at asset top.
    const wos = derived.workOrders.slice(0, SCENE_TIME_CAPACITY.workOrders);
    woRing.count = wos.length;
    woBeacon.count = wos.length;
    wos.forEach((wo, i) => {
      const gy = groundYAt(wo.x, wo.z);
      const scale = wo.radius * (0.75 + 0.25 * clamp(wo.progress, 0, 1));
      setInstance(woRing, i, wo.x, gy + LAYER_LIFT_M + 0.4, wo.z, scale, scale, 1);
      setColor(woRing, i, wo.color);
      const beaconY = gy + wo.h + 22;
      const bScale = clamp(wo.h * 0.5, 6, 16);
      setBeacon(woBeacon, i, wo.x, beaconY, wo.z, bScale, bScale * 1.6, bScale);
      setColor(woBeacon, i, wo.color);
    });
    woRing.instanceMatrix.needsUpdate = true;
    if (woRing.instanceColor) woRing.instanceColor.needsUpdate = true;
    woBeacon.instanceMatrix.needsUpdate = true;
    if (woBeacon.instanceColor) woBeacon.instanceColor.needsUpdate = true;

    // Quakes — every catalogued event; pulse ring only when the gate fired.
    const qs = derived.quakes.slice(0, SCENE_TIME_CAPACITY.quakes);
    quakeRing.count = qs.length;
    quakeBeacon.count = qs.length;
    qs.forEach((q, i) => {
      const gy = groundYAt(q.x, q.z);
      setInstance(quakeRing, i, q.x, gy + LAYER_LIFT_M + 1.2, q.z, q.radius, q.radius, 1);
      setColor(quakeRing, i, q.color);
      const beaconY = gy + 120 + (q.mag ?? 0) * 45;
      const b = clamp(8 + (q.mag ?? 0) * 3, 8, 30);
      setBeacon(quakeBeacon, i, q.x, beaconY, q.z, b, b * 2.2, b);
      setColor(quakeBeacon, i, q.color);
    });
    quakeRing.instanceMatrix.needsUpdate = true;
    if (quakeRing.instanceColor) quakeRing.instanceColor.needsUpdate = true;
    quakeBeacon.instanceMatrix.needsUpdate = true;
    if (quakeBeacon.instanceColor) quakeBeacon.instanceColor.needsUpdate = true;

    const pulse = qs.find((q) => q.pulse);
    pulseRing.visible = !!pulse && opacityScale > 0.02;
    if (pulse) {
      pulseRing.position.set(pulse.x, groundYAt(pulse.x, pulse.z) + LAYER_LIFT_M + 2, pulse.z);
      pulseRing.userData.baseRadius = pulse.radius;
    }

    // Weather — light + wind streaks.
    const temp = derived.weather.temp;
    if (temp.known) {
      tempLight.color.setHex(temp.hex);
      tempLight.intensity = temp.intensity;
    } else {
      tempLight.intensity = 0;
    }
    const wind = derived.weather.wind;
    const streak = streakLength(wind);
    const yaw = wind.speed > 0 ? Math.atan2(-wind.z / wind.speed, wind.x / wind.speed) : 0;
    windMesh.count = wind.speed > 0 ? heads.length : 0;
    for (let i = 0; i < heads.length; i += 1) writeStreak(i, heads[i], streak, yaw);
    windMesh.instanceMatrix.needsUpdate = true;
    streakPositions.set(heads.slice(0, 1).flatMap((h) => [h.x, h.y, h.z]));

    applyOpacity();

    return derived;
  }

  /**
   * One streak: a flat tapered ribbon yawed onto the wind bearing. Width is
   * tied to length (short calm-air dashes stay hairline-thin instead of
   * turning into stubs), then jittered per instance so the field is not a grid.
   */
  function writeStreak(i, head, length, yaw) {
    const len = length * (head.lenK ?? 1);
    scratchPos.set(head.x, head.y, head.z);
    scratchQuat.setFromAxisAngle(UP, yaw).multiply(flatQuat);
    scratchScale.set(len, WIND_STREAK_WIDTH_M * (head.widK ?? 1) * clamp(len / 120, 0.55, 1), 1);
    scratchMat.compose(scratchPos, scratchQuat, scratchScale);
    windMesh.setMatrixAt(i, scratchMat);
  }

  /** Per-frame animation: drift streaks, expand the pulse ring. */
  function tick(nowMs = Date.now()) {
    const dt = lastTickMs ? Math.min(0.25, Math.max(0, (nowMs - lastTickMs) / 1000)) : 0;
    lastTickMs = nowMs;
    const prevScale = opacityScale;
    opacityScale = mixScale();
    if (opacityScale !== prevScale) applyOpacity();

    const wind = derived.weather.wind;
    if (dt > 0 && wind.speed > 0) {
      const vx = (wind.x / wind.speed) * wind.speed * WIND_GAIN * dt;
      const vz = (wind.z / wind.speed) * wind.speed * WIND_GAIN * dt;
      const streak = streakLength(wind);
      const yaw = Math.atan2(-wind.z / wind.speed, wind.x / wind.speed);
      for (let i = 0; i < heads.length; i += 1) {
        const head = heads[i];
        head.x += vx;
        head.z += vz;
        if (head.x > WIND_BOX_M) head.x -= WIND_BOX_M * 2;
        if (head.x < -WIND_BOX_M) head.x += WIND_BOX_M * 2;
        if (head.z > WIND_BOX_M) head.z -= WIND_BOX_M * 2;
        if (head.z < -WIND_BOX_M) head.z += WIND_BOX_M * 2;
        writeStreak(i, head, streak, yaw);
      }
      windMesh.instanceMatrix.needsUpdate = true;
      streakPositions.set([heads[0].x, heads[0].y, heads[0].z]);
    }

    windMat.opacity = windOpacity();

    if (pulseRing.visible) {
      const base = pulseRing.userData.baseRadius ?? 120;
      const phase = ((nowMs - lastApplyMs) % PULSE_PERIOD_MS) / PULSE_PERIOD_MS;
      const scale = base * (1 + phase * 2.6);
      pulseRing.scale.set(scale, scale, 1);
      pulseMat.opacity = (1 - phase) * 0.75 * opacityScale;
      pulseRing.visible = opacityScale > 0.02;
    } else {
      pulseMat.opacity = 0;
    }
    return { dt };
  }

  function stats() {
    return {
      t: derived.t,
      live: derived.live,
      degraded: degradedMesh.count,
      degradedCounts: { ...derived.infra.counts },
      workOrders: woRing.count,
      woStatus: derived.workOrders.reduce((acc, wo) => {
        acc[wo.status] = (acc[wo.status] ?? 0) + 1;
        return acc;
      }, {}),
      quakes: quakeRing.count,
      pulsing: pulseRing.visible ? 1 : 0,
      windMs: derived.weather.windMs,
      windDeg: derived.weather.windDeg,
      tempC: derived.weather.tempC,
      tempIntensity: tempLight.intensity,
      tempHex: `#${tempLight.color.getHexString()}`,
      opacityScale,
      streaks: windMesh.count,
      windOpacity: windMat.opacity,
      windWidthM: WIND_STREAK_WIDTH_M,
      windGeometry: windMesh.geometry?.userData?.kind ?? windMesh.geometry?.type ?? null,
      windMoved: Array.from(streakPositions.slice(0, 3)),
    };
  }

  function dispose() {
    scene.remove(group);
    scene.remove(tempLight);
    for (const mesh of [degradedMesh, woRing, woBeacon, quakeRing, quakeBeacon]) {
      mesh.geometry?.dispose?.();
      mesh.material?.dispose?.();
      mesh.dispose?.();
    }
    pulseGeo.dispose();
    pulseMat.dispose();
    windMesh.dispose?.();
    windGeometry.dispose();
    windAlphaMap.dispose();
    windMat.dispose();
    tempLight.dispose?.();
  }

  // Start empty: no time state yet -> zero markers (never a fake default).
  apply(null);

  return {
    apply,
    tick,
    stats,
    dispose,
    get last() { return derived; },
    objects: {
      group, degradedMesh, woRing, woBeacon, quakeRing, quakeBeacon, pulseRing, windMesh, tempLight,
    },
  };
}
