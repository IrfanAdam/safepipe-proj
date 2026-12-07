// src/ring2/facilities/osm-massing.js — solid OSM plant massing (Phase 01
// Task 1 realism detail pass).
//
// Loads public/data/sangachal-massing.json (scripts/build-massing.mjs) and
// builds ONE merged, tier-stamped group:
//   · buildings — extruded prisms from real OSM footprints, merged by kind,
//                 with a baked vertical wall gradient (0.6x base -> 1.0x top)
//                 so every facade reads as ambient occlusion
//   · roof edges — one merged LineSegments for footprints >= 300 m²
//   · tanks     — one InstancedMesh of multi-part tanks (dark base ring,
//                 gradient shell, proud top rim, darker roof disc)
//   · roads     — flat ribbon meshes merged by width class
//   · curbs     — light edge strips for ribbons >= 6 m, merged into one mesh
//   · paving    — draped landuse polygons, under roads/buildings
//   · AO        — one merged contact-shadow decal mesh under every building
//                 and tank (JS radial-gradient CanvasTexture, no external art)
//
// 18 draw calls at the shipped snapshot (paving 1, roads 8, curbs 1, AO 1,
// buildings 5, roof edges 1, tanks 1) — inside the <= 20 massing budget.
//
// Depth behaviour matches the solid facilities (opaque, depth write ON), not
// the no-depth overlays. Positions drape on sampleH*VEX; building bases sink
// 1 m so nothing floats on relief. No per-frame work — built once at boot.
// castShadow/receiveShadow flags are set here, but the shadow map itself is
// Lane C's slice (enabling it here would darken the shipped scene).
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
import { footprintArea } from './massing-rules.js';
import { gateSatOnly } from './satgate.js';
import {
  wallShade, roofEdgeEligible, curbCenters, aoQuadForBuilding, aoQuadForTank,
  CURB_WIDTH_M, CURB_MIN_ROAD_WIDTH_M, CURB_LIFT_M,
  ROOF_EDGE_LIFT_M, AO_BUILDING_EXPAND_M,
  TANK_RADIAL_SEGMENTS, TANK_PARTS,
} from './massing-geometry.js';

export const MASSING_URL = '/data/sangachal-massing.json';

/** Paving sits just above the takeover ground plate (1 m). */
export const PAVING_LIFT_M = DRAPE_LIFTS.GROUND + 0.5;
/** Road ribbons above paving, below the vector centre lines (MINOR = 2). */
export const ROAD_LIFT_M = DRAPE_LIFTS.MINOR + 0.5;
/** Building bases sink this far below the lowest footprint sample. */
export const BUILDING_SINK_M = 1;
/** Contact decals ride just above the road surface (the top of the ground
 * stack: paving 1.5, roads 2.5) so they never z-fight a ribbon. */
export const AO_LIFT_M = ROAD_LIFT_M + 0.02;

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
const CURB_COLOR = 0x9a9d98;
/** Roof-edge hairline: dark, translucent, depth-write off so it never fights
 * the roof plane it traces. */
export const ROOF_EDGE_COLOR = 0x3f4548;
export const ROOF_EDGE_OPACITY = 0.65;
/** Paving is a hardstanding TINT, not an opaque slab: at mix 50 the satellite
 * must still read through it (a solid landuse fill turned the whole terminal
 * into one flat dark polygon in the first smoke capture). */
export const PAVING_OPACITY = 0.22;
/** Contact decals: 0.52 mesh opacity over a 0.40-alpha texture core, with the
 * dark core held to 0.90 of the card radius (~0.18 net where the skirt is
 * visible) — a shadow hint, never a black splat. The earlier 0.45 x 0.35 card
 * fell off at 0.82 of the radius, so the 1.5 m skirt sat in the faint tail. */
export const AO_OPACITY = 0.52;
export const AO_TEXTURE_ALPHA = 0.40;
/* Contact-AO draw passes. three splits a transparent DoubleSide draw into two
 * passes (back then front) unless forceSinglePass is set, which made the AO
 * card cost two calls — the massing measured 19 draw calls, one over the
 * documented 18. The card is a flat ground quad with no depth write, so a
 * single double-sided pass blends identically; the soft double-sided read is
 * kept, the second pass is not. three r170 supports this on MeshBasicMaterial
 * (Material.forceSinglePass, WebGLRenderer.js back/front split). */
export const AO_FORCE_SINGLE_PASS = true;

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

/* ---------- contact AO ---------- */

/**
 * Soft radial shadow card, generated in JS (no committed texture). The dark
 * core holds to 0.90 of the card radius so the skirt just outside a wall is
 * still dark, then it drops steeply to zero at the card edge. Holding the core
 * further out is what lets the card widen without washing the visible ring to
 * the faint tail of the gradient (the walls hide the inner 85% of the card).
 */
function makeContactAoTexture() {
  try {
    if (typeof document === 'undefined') return null;
    const size = 128;
    const cv = document.createElement('canvas');
    cv.width = size;
    cv.height = size;
    const ctx = cv.getContext('2d');
    if (!ctx) return null;
    const half = size / 2;
    const g = ctx.createRadialGradient(half, half, 0, half, half, half);
    g.addColorStop(0, `rgba(0,0,0,${AO_TEXTURE_ALPHA})`);
    g.addColorStop(0.55, `rgba(0,0,0,${AO_TEXTURE_ALPHA * 0.98})`);
    g.addColorStop(0.90, `rgba(0,0,0,${AO_TEXTURE_ALPHA * 0.86})`);
    g.addColorStop(0.97, `rgba(0,0,0,${AO_TEXTURE_ALPHA * 0.34})`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
    const tex = new THREE.CanvasTexture(cv);
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    return tex;
  } catch {
    return null;
  }
}

/** Push a draped ground quad (4 [x,z] corners) into the AO soup. */
function pushGroundQuad(ao, corners) {
  const v = corners.map(([x, z]) => [x, sampleH(x, z) * VEX + AO_LIFT_M, z]);
  const [a, b, c, d] = v;
  ao.pos.push(...a, ...b, ...c, ...a, ...c, ...d);
  ao.uv.push(0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1);
}

/* ---------- tanks ---------- */

/**
 * Multi-part unit tank (radius 1, height 1, base at y=0): dark base ring,
 * gradient shell, proud top rim, darker roof disc. 24 radial segments.
 * Instances scale (r, h, r); the profile is proportional by construction.
 */
function buildTankUnitGeometry(segments = TANK_RADIAL_SEGMENTS) {
  const pos = [];
  const col = [];
  const base = new THREE.Color(TANK_COLOR);
  const shade = (s) => [base.r * s, base.g * s, base.b * s];
  const at = (r, y, i) => {
    const a = (i / segments) * Math.PI * 2;
    return [Math.cos(a) * r, y, Math.sin(a) * r];
  };
  const band = (r, y0, y1, s0, s1) => {
    for (let i = 0; i < segments; i++) {
      const A = at(r, y0, i);
      const B = at(r, y0, i + 1);
      const C = at(r, y1, i + 1);
      const D = at(r, y1, i);
      // Outward winding: (A, C, B) then (A, D, C).
      pos.push(...A, ...C, ...B, ...A, ...D, ...C);
      const c0 = shade(s0);
      const c1 = shade(s1);
      col.push(...c0, ...c1, ...c0, ...c0, ...c1, ...c1);
    }
  };

  // Darker base ring (reads as a footing / AO skirt at the ground line).
  band(TANK_PARTS.shellRadius, 0, TANK_PARTS.baseBand, TANK_PARTS.baseShade, TANK_PARTS.baseShade);
  // Shell: vertical gradient 0.6 -> 1.0, same law as the building walls.
  band(TANK_PARTS.shellRadius, TANK_PARTS.baseBand, TANK_PARTS.shellTop, wallShade(0), wallShade(1));
  // Top rim, proud of the shell so the tank has a real edge in ISO/NEAR.
  band(TANK_PARTS.rimRadius, TANK_PARTS.shellTop, 1, TANK_PARTS.rimShade, TANK_PARTS.rimShade);

  // Roof disc, slightly darker than the shell top; closes the rim opening.
  const ry = TANK_PARTS.roofY;
  const rr = TANK_PARTS.roofRadius;
  const rc = shade(TANK_PARTS.roofShade);
  const centre = [0, ry, 0];
  for (let i = 0; i < segments; i++) {
    const A = at(rr, ry, i);
    const B = at(rr, ry, i + 1);
    pos.push(...centre, ...A, ...B); // winding faces +y
    col.push(...rc, ...rc, ...rc);
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(col), 3));
  g.computeVertexNormals();
  return g;
}

/**
 * One building: flat roof + vertical walls, base sunk below the lowest
 * sample. Walls carry a per-vertex 0.6 -> 1.0 gradient; footprints >= 800 m²
 * contribute a roof-edge segment pair; every footprint contributes a
 * contact-AO quad.
 */
function extrudeBuilding(b, rgb, pos, col, stats, edges, ao) {
  const ring = b.pts;
  if (!Array.isArray(ring) || ring.length < 3) return;
  let minH = Infinity;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of ring) {
    minH = Math.min(minH, sampleH(p[0], p[1]));
    if (p[0] < minX) minX = p[0];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] < minZ) minZ = p[1];
    if (p[1] > maxZ) maxZ = p[1];
  }
  if (!Number.isFinite(minH)) return;
  const baseY = minH * VEX - BUILDING_SINK_M;
  const topY = baseY + b.h;
  const wallH = Math.max(topY - baseY, 1e-3);
  const shadeAtY = (y) => wallShade((y - baseY) / wallH);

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
  // never inverts on either ring orientation. Each vertex carries the wall
  // gradient at its own height, so the AO read survives triangle merging.
  let cx = 0;
  let cz = 0;
  for (const p of ring) { cx += p[0]; cz += p[1]; }
  cx /= ring.length;
  cz /= ring.length;
  const pushWall = (p, q, r, outX, outZ) => {
    const ux = q[0] - p[0], uy = q[1] - p[1], uz = q[2] - p[2];
    const vx = r[0] - p[0], vy = r[1] - p[1], vz = r[2] - p[2];
    // xz component of the geometric normal; flip when it faces inward.
    const nx = uy * vz - uz * vy;
    const nz = ux * vy - uy * vx;
    if (nx * outX + nz * outZ < 0) [q, r] = [r, q];
    pos.push(...p, ...q, ...r);
    for (const v of [p, q, r]) {
      const s = shadeAtY(v[1]);
      col.push(rgb.r * s, rgb.g * s, rgb.b * s);
    }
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

  // Roof-edge hairline for halls/warehouses only (>= 800 m²).
  if (roofEdgeEligible(footprintArea(ring))) {
    const ey = topY + ROOF_EDGE_LIFT_M;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const bb = ring[(i + 1) % ring.length];
      edges.push(a[0], ey, a[1], bb[0], ey, bb[1]);
    }
    stats.roofEdgeFootprints += 1;
  }

  // Contact AO card: bbox + 1.5 m, draped on the ground stack.
  pushGroundQuad(ao, aoQuadForBuilding(minX, maxX, minZ, maxZ, AO_BUILDING_EXPAND_M));
  stats.aoQuads += 1;
}

/**
 * Build the massing group from sidecar data. Pure-ish: only touches
 * sampleH + three, no DOM/network (the AO canvas texture is the one optional
 * DOM read, skipped in node). Every mesh gets userData.tier.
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
    mesh.receiveShadow = true; // solid massing throws onto the hardstanding
    group.add(mesh);
  }

  /* ---- roads, merged by width class (+ merged curbs for wide ribbons) ---- */
  const byWidth = new Map();
  const curb = { pos: [], col: [], triangles: 0 };
  const rStats = { triangles: 0 };
  for (const road of data?.roads ?? []) {
    const pts = road.pts;
    if (!Array.isArray(pts) || pts.length < 2) continue;
    const w = Number(road.w) || 4;
    let acc = byWidth.get(w);
    if (!acc) { acc = { pos: [], col: [] }; byWidth.set(w, acc); }
    const rgb = colorFor(ROAD_COLOR, 0.94 + 0.09 * ((road.id ?? 1) % 5) / 5);
    const wide = w >= CURB_MIN_ROAD_WIDTH_M;
    const curbRgb = wide
      ? colorFor(CURB_COLOR, 0.97 + 0.06 * ((road.id ?? 1) % 4) / 4)
      : null;
    const [curbPos, curbNeg] = wide ? curbCenters(w) : [0, 0];
    const curbHalf = CURB_WIDTH_M / 2;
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
      rStats.triangles += 2;

      if (!wide) continue;
      // Curbs: two 0.6 m strips hung outside the asphalt, lifted 0.05 m.
      const ux = -dz / len;
      const uz = dx / len;
      const cy = (p) => sampleH(p[0], p[1]) * VEX + ROAD_LIFT_M + CURB_LIFT_M;
      for (const centre of [curbPos, curbNeg]) {
        const sign = centre < 0 ? -1 : 1;
        const inner = centre - sign * curbHalf;
        const outer = centre + sign * curbHalf;
        const ai = [a[0] + ux * inner, a[1] + uz * inner];
        const aO = [a[0] + ux * outer, a[1] + uz * outer];
        const bi = [b[0] + ux * inner, b[1] + uz * inner];
        const bO = [b[0] + ux * outer, b[1] + uz * outer];
        tri(ai[0], cy(ai), ai[1], aO[0], cy(aO), aO[1], bO[0], cy(bO), bO[1], curbRgb, curb.pos, curb.col);
        tri(ai[0], cy(ai), ai[1], bO[0], cy(bO), bO[1], bi[0], cy(bi), bi[1], curbRgb, curb.pos, curb.col);
      }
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
    mesh.receiveShadow = true;
    group.add(mesh);
    roadMeshes += 1;
  }
  if (curb.pos.length) {
    curb.triangles = curb.pos.length / 9;
    const curbMat = new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.95, metalness: 0.02,
    });
    const mesh = makeMesh(curb.pos, curb.col, curbMat, 'osm-massing:curbs');
    mesh.userData.tier = TIER.APPROXIMATED;
    mesh.userData.kind = 'curb';
    mesh.renderOrder = -1.9; // above roads, below AO + solids
    mesh.receiveShadow = true;
    group.add(mesh);
  }

  /* ---- buildings, merged by kind ---- */
  const byKind = new Map();
  const bStats = { triangles: 0, roofEdgeFootprints: 0, aoQuads: 0 };
  const edges = [];
  const ao = { pos: [], uv: [], triangles: 0 };
  for (const b of data?.buildings ?? []) {
    const kind = KIND_COLORS[b.kind] ? b.kind : 'other';
    let acc = byKind.get(kind);
    if (!acc) { acc = { pos: [], col: [] }; byKind.set(kind, acc); }
    const variation = 0.9 + 0.16 * (((b.id ?? 1) * 2654435761) % 1000) / 1000;
    extrudeBuilding(b, colorFor(KIND_COLORS[kind], variation), acc.pos, acc.col, bStats, edges, ao);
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
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    buildingMeshes += 1;
  }

  /* ---- roof edges (one merged LineSegments) ---- */
  if (edges.length) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(edges), 3));
    const mat = new THREE.LineBasicMaterial({
      color: ROOF_EDGE_COLOR,
      transparent: true,
      opacity: ROOF_EDGE_OPACITY,
      depthWrite: false,
    });
    const lines = new THREE.LineSegments(g, mat);
    lines.name = 'osm-massing:roof-edges';
    lines.userData.tier = TIER.DERIVED;
    lines.userData.kind = 'roof-edge';
    lines.renderOrder = 1; // after the roofs it traces (depth-tested)
    group.add(lines);
  }

  /* ---- tanks (only the missing ones; sidecar already deduped) ---- */
  const tanks = data?.tanks ?? [];
  let tankMesh = null;
  let tankTrisPerInstance = 0;
  if (tanks.length) {
    const geo = buildTankUnitGeometry(TANK_RADIAL_SEGMENTS);
    tankTrisPerInstance = geo.getAttribute('position').count / 3;
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.68, metalness: 0.28,
    });
    tankMesh = new THREE.InstancedMesh(geo, mat, tanks.length);
    tankMesh.name = 'osm-massing:tanks';
    tankMesh.userData.tier = TIER.APPROXIMATED;
    tankMesh.userData.kind = 'storage-tank';
    tankMesh.castShadow = true;
    tankMesh.receiveShadow = true;
    const dummy = new THREE.Object3D();
    tanks.forEach((t, i) => {
      const baseY = sampleH(t.x, t.z) * VEX - 0.5;
      dummy.position.set(t.x, baseY, t.z);
      dummy.scale.set(t.r, t.h, t.r);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      tankMesh.setMatrixAt(i, dummy.matrix);
      // Contact AO under every tank: quad radius r * 1.35.
      pushGroundQuad(ao, aoQuadForTank(t.r).map(([x, z]) => [t.x + x, t.z + z]));
      bStats.aoQuads += 1;
    });
    tankMesh.instanceMatrix.needsUpdate = true;
    tankMesh.frustumCulled = false; // one instanced mesh spans the whole terminal
    group.add(tankMesh);
  }

  /* ---- contact AO decals (one merged mesh, last so it owns renderOrder) ---- */
  if (ao.pos.length) {
    ao.triangles = ao.pos.length / 9;
    const tex = makeContactAoTexture();
    if (tex) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(ao.pos), 3));
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(ao.uv), 2));
      const mat = new THREE.MeshBasicMaterial({
        map: tex,
        color: 0x000000,
        transparent: true,
        opacity: AO_OPACITY,
        depthWrite: false,
        side: THREE.DoubleSide,
        forceSinglePass: AO_FORCE_SINGLE_PASS,
      });
      const mesh = new THREE.Mesh(g, mat);
      mesh.name = 'osm-massing:contact-ao';
      mesh.userData.tier = TIER.DERIVED;
      mesh.userData.kind = 'contact-ao';
      mesh.renderOrder = -1.5; // above paving/roads, below solids
      group.add(mesh);
    }
  }

  const drawCalls = group.children.length; // every child is single-pass now: 1 child = 1 draw
  group.userData.stats = {
    buildings: data?.buildings?.length ?? 0,
    tanks: tanks.length,
    roads: data?.roads?.length ?? 0,
    paving: data?.paving?.length ?? 0,
    buildingTriangles: bStats.triangles,
    pavingTriangles: pStats.triangles,
    roadTriangles: rStats.triangles,
    curbTriangles: curb.triangles,
    aoTriangles: ao.triangles,
    tankTrianglesPerInstance: tankTrisPerInstance,
    roofEdgeFootprints: bStats.roofEdgeFootprints,
    roofEdgeSegments: edges.length / 6,
    drawCalls,
    meshes: {
      buildings: buildingMeshes,
      roads: roadMeshes,
      tanks: tankMesh ? 1 : 0,
      paving: pPos.length ? 1 : 0,
      curbs: curb.pos.length ? 1 : 0,
      roofEdges: edges.length ? 1 : 0,
      contactAo: group.getObjectByName('osm-massing:contact-ao') ? 1 : 0,
    },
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
