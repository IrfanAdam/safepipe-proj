// src/ring2/facilities/osm-massing.js — solid OSM plant massing (Phase 01
// Task 1 provisional realism slice).
//
// Loads public/data/sangachal-massing.json (scripts/build-massing.mjs) and
// builds ONE merged, tier-stamped group:
//   · buildings — flat-roofed extruded prisms from real OSM footprints,
//                 merged by kind into a handful of BufferGeometries
//   · tanks     — InstancedMesh cylinders (flat top), only the ones the
//                 sidecar did NOT dedupe against the 14 accurate dims.js tanks
//   · roads     — flat ribbon meshes merged by width class
//   · paving    — draped landuse polygons, under roads/buildings
//
// Depth behaviour matches the solid facilities (opaque, depth write ON), not
// the no-depth overlays. Positions drape on sampleH*VEX; building bases sink
// 1 m so nothing floats on relief. No per-frame work — built once at boot.
// GateSatOnly hides the whole group at the pure-satellite endpoint (mix 0).
// NOT registered for emphasis: like facilities it stays solid at mix > 0.
//
// The redundant building hairline sublayer of ring2-vectors is hidden when
// massing mounts (road centre lines stay, reading as markings over ribbons).
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-01]

import * as THREE from 'three';
import { sampleH } from '../field.js';
import { VEX } from '../site.js';
import { DRAPE_LIFTS } from '../drape.js';
import { TIER } from './dims.js';
import { gateSatOnly } from './satgate.js';

export const MASSING_URL = '/data/sangachal-massing.json';

/** Paving sits just above the takeover ground plate (1 m). */
export const PAVING_LIFT_M = DRAPE_LIFTS.GROUND + 0.5;
/** Road ribbons above paving, below the vector centre lines (MINOR = 2). */
export const ROAD_LIFT_M = DRAPE_LIFTS.MINOR + 0.5;
/** Building bases sink this far below the lowest footprint sample. */
export const BUILDING_SINK_M = 1;

const KIND_COLORS = Object.freeze({
  industrial: 0x8a8d88,
  hangar: 0x9ba09b,
  civic: 0xa8a294,
  residential: 0x948f86,
  other: 0x8d8a82,
});
const TANK_COLOR = 0x9ba0a2;
const ROAD_COLOR = 0x45494b;
const PAVING_COLOR = 0x555a55;
/** Paving is a hardstanding TINT, not an opaque slab: at mix 50 the satellite
 * must still read through it (a solid landuse fill turned the whole terminal
 * into one flat dark polygon in the first smoke capture). */
export const PAVING_OPACITY = 0.22;

function tri(ax, ay, az, bx, by, bz, cx, cy, cz, rgb, pos, col) {
  // Orient every triangle so its geometric normal faces +y (roofs/roads) or
  // is corrected by the caller (walls). computeVertexNormals then lights the
  // merged soup correctly without any index buffer.
  const ux = bx - ax, uy = by - ay, uz = bz - az;
  const vx = cx - ax, vy = cy - ay, vz = cz - az;
  const ny = uz * vx - ux * vz;
  if (ny < 0) {
    [bx, cx] = [cx, bx];
    [by, cy] = [cy, by];
    [bz, cz] = [cz, bz];
  }
  pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
  for (let i = 0; i < 3; i++) col.push(rgb.r, rgb.g, rgb.b);
}

function makeMesh(pos, col, material, name) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(col), 3));
  g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, material);
  mesh.name = name;
  return mesh;
}

function colorFor(hex, variation = 0) {
  return new THREE.Color(hex).multiplyScalar(variation || 1);
}

/** One building: flat roof + vertical walls, base sunk below the lowest sample. */
function extrudeBuilding(b, rgb, pos, col, stats) {
  const ring = b.pts;
  if (!Array.isArray(ring) || ring.length < 3) return;
  let minH = Infinity;
  for (const p of ring) minH = Math.min(minH, sampleH(p[0], p[1]));
  if (!Number.isFinite(minH)) return;
  const baseY = minH * VEX - BUILDING_SINK_M;
  const topY = baseY + b.h;

  const contour = ring.map((p) => new THREE.Vector2(p[0], p[1]));
  let faces = [];
  try {
    faces = THREE.ShapeUtils.triangulateShape(contour, []);
  } catch { faces = []; }
  if (!faces.length) {
    // Degenerate ring: fan from vertex 0 (best effort, never a blank hole).
    for (let i = 1; i + 1 < ring.length; i++) faces.push([0, i, i + 1]);
  }
  for (const f of faces) {
    const a = ring[f[0]];
    const bb = ring[f[1]];
    const c = ring[f[2]];
    tri(a[0], topY, a[1], bb[0], topY, bb[1], c[0], topY, c[1], rgb, pos, col);
    stats.triangles += 1;
  }

  // Walls: outward normal chosen against the polygon centroid so lighting
  // never inverts on either ring orientation.
  let cx = 0;
  let cz = 0;
  for (const p of ring) { cx += p[0]; cz += p[1]; }
  cx /= ring.length;
  cz /= ring.length;
  const wallRgb = rgb.clone().multiplyScalar(0.9);
  const pushWall = (p, q, r, outX, outZ) => {
    const ux = q[0] - p[0], uy = q[1] - p[1], uz = q[2] - p[2];
    const vx = r[0] - p[0], vy = r[1] - p[1], vz = r[2] - p[2];
    // xz component of the geometric normal; flip when it faces inward.
    const nx = uy * vz - uz * vy;
    const nz = ux * vy - uy * vx;
    if (nx * outX + nz * outZ < 0) [q, r] = [r, q];
    pos.push(...p, ...q, ...r);
    for (let k = 0; k < 3; k++) col.push(wallRgb.r, wallRgb.g, wallRgb.b);
    stats.triangles += 1;
  };
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const bb = ring[(i + 1) % ring.length];
    const mx = (a[0] + bb[0]) / 2 - cx;
    const mz = (a[1] + bb[1]) / 2 - cz;
    const a0 = [a[0], baseY, a[1]];
    const b0 = [bb[0], baseY, bb[1]];
    const b1 = [bb[0], topY, bb[1]];
    const a1 = [a[0], topY, a[1]];
    // Two wall triangles, wound so the normal points outward.
    pushWall(a0, b0, b1, mx, mz);
    pushWall(a0, b1, a1, mx, mz);
  }
}

/**
 * Build the massing group from sidecar data. Pure-ish: only touches
 * sampleH + three, no DOM/network. Every mesh gets userData.tier.
 */
export function buildOsmMassing(data) {
  const group = new THREE.Group();
  group.name = 'osm-massing';
  group.userData.tier = TIER.DERIVED; // OSM-derived geometry (heights carry per-entry tier)
  group.userData.tiers = data?.meta?.tiers ?? null;

  /* ---- paving (under everything) ---- */
  const pPos = [];
  const pCol = [];
  const pStats = { triangles: 0 };
  for (const poly of data?.paving ?? []) {
    const ring = poly.pts;
    if (!Array.isArray(ring) || ring.length < 3) continue;
    const contour = ring.map((p) => new THREE.Vector2(p[0], p[1]));
    let faces = [];
    try {
      faces = THREE.ShapeUtils.triangulateShape(contour, []);
    } catch { faces = []; }
    if (!faces.length) for (let i = 1; i + 1 < ring.length; i++) faces.push([0, i, i + 1]);
    const rgb = colorFor(PAVING_COLOR, 0.94 + 0.1 * ((poly.id ?? 1) % 7) / 7);
    for (const f of faces) {
      const a = ring[f[0]];
      const b = ring[f[1]];
      const c = ring[f[2]];
      const y = (p) => sampleH(p[0], p[1]) * VEX + PAVING_LIFT_M;
      tri(a[0], y(a), a[1], b[0], y(b), b[1], c[0], y(c), c[1], rgb, pPos, pCol);
      pStats.triangles += 1;
    }
  }
  if (pPos.length) {
    // Translucent + no depth write: the photo reads through at mid mix (the
    // opaque first cut turned every industrial landuse polygon into a flat
    // black slab) while buildings/roads still depth-occlude it.
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.98, metalness: 0.0,
      transparent: true, opacity: PAVING_OPACITY, depthWrite: false,
    });
    const mesh = makeMesh(pPos, pCol, mat, 'osm-massing:paving');
    mesh.userData.tier = TIER.DERIVED;
    mesh.userData.kind = 'paving';
    mesh.renderOrder = -3;
    group.add(mesh);
  }

  /* ---- roads, merged by width class ---- */
  const byWidth = new Map();
  for (const road of data?.roads ?? []) {
    const pts = road.pts;
    if (!Array.isArray(pts) || pts.length < 2) continue;
    const w = Number(road.w) || 4;
    let acc = byWidth.get(w);
    if (!acc) { acc = { pos: [], col: [] }; byWidth.set(w, acc); }
    const rgb = colorFor(ROAD_COLOR, 0.94 + 0.09 * ((road.id ?? 1) % 5) / 5);
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const dx = b[0] - a[0];
      const dz = b[1] - a[1];
      const len = Math.hypot(dx, dz);
      if (!(len > 0.01)) continue;
      const hw = w / 2;
      const nx = (-dz / len) * hw;
      const nz = (dx / len) * hw;
      const l0 = [a[0] + nx, a[1] + nz];
      const l1 = [b[0] + nx, b[1] + nz];
      const r1 = [b[0] - nx, b[1] - nz];
      const r0 = [a[0] - nx, a[1] - nz];
      // Drape at road lift (not raw ground) — same eight corners per quad.
      const y = (p) => sampleH(p[0], p[1]) * VEX + ROAD_LIFT_M;
      tri(l0[0], y(l0), l0[1], r1[0], y(r1), r1[1], l1[0], y(l1), l1[1], rgb, acc.pos, acc.col);
      tri(l0[0], y(l0), l0[1], r0[0], y(r0), r0[1], r1[0], y(r1), r1[1], rgb, acc.pos, acc.col);
    }
  }
  const roadMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.96, metalness: 0.0 });
  let roadMeshes = 0;
  for (const [w, acc] of [...byWidth.entries()].sort((a, b) => a[0] - b[0])) {
    if (!acc.pos.length) continue;
    const mesh = makeMesh(acc.pos, acc.col, roadMat, `osm-massing:roads:${w}`);
    mesh.userData.tier = TIER.APPROXIMATED;
    mesh.userData.kind = 'road';
    mesh.userData.widthM = w;
    mesh.renderOrder = -2;
    group.add(mesh);
    roadMeshes += 1;
  }

  /* ---- buildings, merged by kind ---- */
  const byKind = new Map();
  const bStats = { triangles: 0 };
  for (const b of data?.buildings ?? []) {
    const kind = KIND_COLORS[b.kind] ? b.kind : 'other';
    let acc = byKind.get(kind);
    if (!acc) { acc = { pos: [], col: [] }; byKind.set(kind, acc); }
    const variation = 0.9 + 0.16 * (((b.id ?? 1) * 2654435761) % 1000) / 1000;
    extrudeBuilding(b, colorFor(KIND_COLORS[kind], variation), acc.pos, acc.col, bStats);
  }
  const buildingMat = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.87, metalness: 0.06, side: THREE.FrontSide,
  });
  let buildingMeshes = 0;
  for (const [kind, acc] of byKind) {
    if (!acc.pos.length) continue;
    const mesh = makeMesh(acc.pos, acc.col, buildingMat, `osm-massing:buildings:${kind}`);
    mesh.userData.tier = TIER.DERIVED;
    mesh.userData.kind = kind;
    mesh.renderOrder = 0;
    group.add(mesh);
    buildingMeshes += 1;
  }

  /* ---- tanks (only the missing ones; sidecar already deduped) ---- */
  const tanks = data?.tanks ?? [];
  let tankMesh = null;
  if (tanks.length) {
    const geo = new THREE.CylinderGeometry(1, 1, 1, 16, 1, false);
    geo.translate(0, 0.5, 0); // base at y=0 so scale/position match the sidecar h
    const mat = new THREE.MeshStandardMaterial({ color: TANK_COLOR, roughness: 0.72, metalness: 0.32 });
    tankMesh = new THREE.InstancedMesh(geo, mat, tanks.length);
    tankMesh.name = 'osm-massing:tanks';
    tankMesh.userData.tier = TIER.APPROXIMATED;
    tankMesh.userData.kind = 'storage-tank';
    const dummy = new THREE.Object3D();
    tanks.forEach((t, i) => {
      const baseY = sampleH(t.x, t.z) * VEX - 0.5;
      dummy.position.set(t.x, baseY, t.z);
      dummy.scale.set(t.r, t.h, t.r);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      tankMesh.setMatrixAt(i, dummy.matrix);
    });
    tankMesh.instanceMatrix.needsUpdate = true;
    tankMesh.frustumCulled = false; // one instanced mesh spans the whole terminal
    group.add(tankMesh);
  }

  const drawCalls = group.children.length;
  group.userData.stats = {
    buildings: data?.buildings?.length ?? 0,
    tanks: tanks.length,
    roads: data?.roads?.length ?? 0,
    paving: data?.paving?.length ?? 0,
    buildingTriangles: bStats.triangles,
    pavingTriangles: pStats.triangles,
    drawCalls,
    meshes: { buildings: buildingMeshes, roads: roadMeshes, tanks: tankMesh ? 1 : 0, paving: pPos.length ? 1 : 0 },
  };
  // Pure-satellite endpoint gate (mix 0 hides; 1..100 untouched).
  return gateSatOnly(group);
}

/** Fetch + build + mount. Never throws; returns null on any failure. */
export async function mountOsmMassing(scene, url = MASSING_URL) {
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${res.status} ${url}`);
    const data = await res.json();
    const group = buildOsmMassing(data);
    scene.add(group);
    hideBuildingHairlines(scene);
    return { group, data };
  } catch {
    return null;
  }
}

/**
 * Hide the redundant 1-px building outlines once solid massing exists.
 * Road/track/path centre lines stay visible — they read as markings over the
 * new ribbons. Idempotent; safe before the vector layer mounts (no-op).
 */
export function hideBuildingHairlines(scene) {
  try {
    const vectors = scene?.getObjectByName?.('ring2-vectors');
    if (!vectors) return false;
    const buildings = vectors.getObjectByName?.('vectors:buildings');
    if (!buildings) return false;
    buildings.visible = false;
    buildings.userData.hiddenByOsmMassing = true;
    return true;
  } catch {
    return false;
  }
}
