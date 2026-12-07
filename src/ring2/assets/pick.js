// src/ring2/assets/pick.js — zero-draw-call asset picking (Phase 02 Task 2).
//
// The twin has 2,300 named assets but must not spend a draw call on picking
// geometry. We keep three InstancedMesh proxies (building boxes, tank
// cylinders, catalog boxes) with `visible = false`, colour writes off and
// depth writes off. three's Raycaster walks an object's children and calls
// `raycast()` without consulting `visible`, so an invisible proxy is still
// hittable — proven in tests/ring2-assets.test.js. Nothing here touches the
// DOM.
//
// Precedence: solid hits (building / tank / structure) win; roads and paving
// resolve by segment distance in screen space, so a click anywhere on a road
// (not just its centroid) resolves within `maxPixels` (16 by default). Paving
// also resolves from inside its ring. Keeping line hits second stops a big
// yard polygon from stealing a click that lands on a shed.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-02]

import * as THREE from 'three';
import { SOLID_CLASSES } from './registry.js';

const SOLID = new Set(SOLID_CLASSES);

function materialForProxies() {
  return new THREE.MeshBasicMaterial({
    transparent: true,
    opacity: 0,
    colorWrite: false,
    depthWrite: false,
  });
}

function addInstance(mesh, index, x, y, z, w, h, d, rotY = 0) {
  const dummy = new THREE.Object3D();
  dummy.position.set(x, y, z);
  dummy.rotation.set(0, rotY, 0);
  dummy.scale.set(Math.max(w, 0.1), Math.max(h, 0.1), Math.max(d, 0.1));
  dummy.updateMatrix();
  mesh.setMatrixAt(index, dummy.matrix);
}

/**
 * Build the picker.
 * @param {object} options
 * @param {object} options.registry buildRegistry() result
 * @param {THREE.Camera} options.camera
 * @param {THREE.Scene} [options.scene] optional parent (proxies stay invisible)
 * @param {number} [options.maxPixels=16] road/paving anchor tolerance, pixels
 * @param {number} [options.width=1920] viewport width for pixel tolerance
 * @param {number} [options.height=1080] viewport height
 * @param {number} [options.maxDistanceM=Infinity] optional ray length cap
 * @returns {{ proxies: object, pick: Function, dispose: Function }}
 */
export function createAssetPicker({
  registry,
  camera,
  scene = null,
  maxPixels = 16,
  width = 1920,
  height = 1080,
  maxDistanceM = Infinity,
} = {}) {
  if (!registry || !Array.isArray(registry.list)) {
    throw new Error('createAssetPicker: registry.list required');
  }
  if (!camera || !(camera.isPerspectiveCamera || camera.isOrthographicCamera)) {
    throw new Error('createAssetPicker: perspective or orthographic camera required');
  }

  const viewport = {
    width: camera.userData?.viewport?.width ?? width,
    height: camera.userData?.viewport?.height ?? height,
  };

  const solids = registry.list.filter((record) => SOLID.has(record.cls));
  const buildings = solids.filter((record) => record.cls === 'building');
  const tanks = solids.filter((record) => record.cls === 'tank');
  const catalog = solids.filter((record) => record.cls === 'structure');

  const material = materialForProxies();
  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  const cylGeo = new THREE.CylinderGeometry(1, 1, 1, 12, 1, false);

  const makeProxy = (geometry, count, role) => {
    const mesh = new THREE.InstancedMesh(geometry, material, count);
    mesh.name = `asset-picker:${role}`;
    mesh.visible = false;
    mesh.frustumCulled = false;
    mesh.renderOrder = -1;
    mesh.userData.assetPickerProxy = true;
    mesh.userData.role = role;
    mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    return mesh;
  };

  const proxies = {
    buildings: makeProxy(boxGeo, buildings.length, 'buildings'),
    tanks: makeProxy(cylGeo, tanks.length, 'tanks'),
    catalog: makeProxy(boxGeo, catalog.length, 'catalog'),
  };
  const allProxies = [proxies.buildings, proxies.tanks, proxies.catalog];
  const recordAt = new Map([
    [proxies.buildings, buildings],
    [proxies.tanks, tanks],
    [proxies.catalog, catalog],
  ]);

  buildings.forEach((record, i) => {
    const { bounds } = record;
    const w = bounds.maxX - bounds.minX;
    const d = bounds.maxZ - bounds.minZ;
    const h = record.h ?? 6;
    addInstance(
      proxies.buildings, i,
      (bounds.minX + bounds.maxX) / 2, h / 2, (bounds.minZ + bounds.maxZ) / 2,
      w, h, d,
    );
  });

  tanks.forEach((record, i) => {
    const { bounds } = record;
    const r = record.r ?? Math.max(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ) / 2;
    const h = record.h ?? 8;
    addInstance(proxies.tanks, i, record.x, h / 2, record.z, r * 2, h, r * 2);
  });

  catalog.forEach((record, i) => {
    const { bounds } = record;
    const r = record.r;
    const w = r != null ? r * 2 : bounds.maxX - bounds.minX;
    const d = r != null ? r * 2 : bounds.maxZ - bounds.minZ;
    const h = record.h ?? 6;
    addInstance(proxies.catalog, i, record.x, h / 2, record.z, w, h, d, record.rotY ?? 0);
  });

  for (const mesh of allProxies) {
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    if (scene?.add) scene.add(mesh);
  }

  // Roads + paving: screen-space segment hit-test (fallback only).
  const lineAssets = registry.list
    .filter((record) => (record.cls === 'road' || record.cls === 'paving') &&
      Array.isArray(record.pts) && record.pts.length >= 2)
    .map((record) => {
      const pts = record.pts;
      const segments = [];
      for (let i = 1; i < pts.length; i++) segments.push([pts[i - 1], pts[i]]);
      if (record.cls === 'paving' && pts.length > 2) {
        segments.push([pts[pts.length - 1], pts[0]]); // ring closes
      }
      return { record, pts, segments, ring: record.cls === 'paving' };
    });
  const roadAssets = lineAssets.filter((asset) => asset.record.cls === 'road');
  const pavingAssets = lineAssets.filter((asset) => asset.record.cls === 'paving');

  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const projected = new THREE.Vector3();
  const cameraSpace = new THREE.Vector3();
  const screenA = { x: 0, y: 0, ok: false };
  const screenB = { x: 0, y: 0, ok: false };
  const tmpA = new THREE.Vector3();
  const tmpB = new THREE.Vector3();
  let disposed = false;

  /** Project a world point to CSS-pixel offsets from the pointer. */
  function projectToScreen(vec, out, ndcX, ndcY, halfW, halfH) {
    cameraSpace.copy(vec).applyMatrix4(camera.matrixWorldInverse);
    if (cameraSpace.z >= -1e-6) { out.ok = false; return out; } // behind camera
    projected.copy(vec).project(camera);
    if (projected.z < -1 || projected.z > 1) { out.ok = false; return out; }
    out.x = (projected.x - ndcX) * halfW;
    out.y = (projected.y - ndcY) * halfH;
    out.ok = true;
    return out;
  }

  /** Closest point on segment AB (screen px) to the pointer at (0, 0). */
  function segmentPixels(a, b) {
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const denom = abx * abx + aby * aby;
    const t = denom > 0
      ? Math.max(0, Math.min(1, -(a.x * abx + a.y * aby) / denom))
      : 0;
    const cx = a.x + abx * t;
    const cy = a.y + aby * t;
    return { px: Math.hypot(cx, cy), t };
  }

  function pointInRing(pts, x, z) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, zi] = pts[i];
      const [xj, zj] = pts[j];
      if (((zi > z) !== (zj > z)) && (x < ((xj - xi) * (z - zi)) / (zj - zi) + xi)) {
        inside = !inside;
      }
    }
    return inside;
  }

  function worldAt(asset, segIndex, t) {
    const [a, b] = asset.segments[segIndex];
    return new THREE.Vector3(
      a[0] + (b[0] - a[0]) * t,
      0,
      a[1] + (b[1] - a[1]) * t,
    );
  }

  function bestOnAssets(assets, ndcX, ndcY, halfW, halfH) {
    let best = null;
    let bestPx = Infinity;
    for (const asset of assets) {
      for (let i = 0; i < asset.segments.length; i++) {
        const [a, b] = asset.segments[i];
        projectToScreen(tmpA.set(a[0], 0, a[1]), screenA, ndcX, ndcY, halfW, halfH);
        if (!screenA.ok) continue;
        projectToScreen(tmpB.set(b[0], 0, b[1]), screenB, ndcX, ndcY, halfW, halfH);
        if (!screenB.ok) continue;
        const { px, t } = segmentPixels(screenA, screenB);
        if (px <= maxPixels && px < bestPx) {
          bestPx = px;
          best = { asset, segIndex: i, t, px };
        }
      }
    }
    return best;
  }

  function nearestLineAsset(ndcX, ndcY) {
    if (!lineAssets.length) return null;
    const halfW = viewport.width / 2;
    const halfH = viewport.height / 2;

    // Roads first: the network is more specific than a yard polygon.
    let best = bestOnAssets(roadAssets, ndcX, ndcY, halfW, halfH);

    if (!best) {
      best = bestOnAssets(pavingAssets, ndcX, ndcY, halfW, halfH);
      // Inside a ring: the pointer's ground point on the y=0 plane.
      if (!best) {
        const { origin, direction } = raycaster.ray;
        if (Math.abs(direction.y) > 1e-6) {
          const t = -origin.y / direction.y;
          if (t > 0) {
            const gx = origin.x + direction.x * t;
            const gz = origin.z + direction.z * t;
            for (const asset of pavingAssets) {
              if (!asset.ring) continue;
              if (pointInRing(asset.pts, gx, gz)) {
                best = { asset, segIndex: -1, t: 0, px: 0, world: new THREE.Vector3(gx, 0, gz) };
                break;
              }
            }
          }
        }
      }
    }

    if (!best) return null;
    const world = best.world ?? worldAt(best.asset, best.segIndex, best.t);
    const distance = camera.position.distanceTo(world);
    if (distance > maxDistanceM) return null;
    return { key: best.asset.record.key, record: best.asset.record, distance };
  }

  function pick(ndcX, ndcY) {
    if (disposed) return null;
    if (!Number.isFinite(ndcX) || !Number.isFinite(ndcY)) return null;
    camera.updateMatrixWorld();
    ndc.set(ndcX, ndcY);
    raycaster.setFromCamera(ndc, camera);

    const hits = raycaster.intersectObjects(allProxies, false);
    for (const hit of hits) {
      if (hit.distance > maxDistanceM) continue;
      const list = recordAt.get(hit.object);
      const record = list?.[hit.instanceId];
      if (record) return { key: record.key, record, distance: hit.distance };
    }

    return nearestLineAsset(ndcX, ndcY);
  }

  /**
   * Keep the road/paving pixel tolerance honest after a canvas resize.
   * Width/height are CSS pixels (the same space as the NDC conversion).
   */
  function setViewport(w, h) {
    const nw = Number(w);
    const nh = Number(h);
    if (Number.isFinite(nw) && nw > 0) viewport.width = nw;
    if (Number.isFinite(nh) && nh > 0) viewport.height = nh;
    return { ...viewport };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const mesh of allProxies) {
      if (scene?.remove) scene.remove(mesh);
      mesh.dispose();
    }
    boxGeo.dispose();
    cylGeo.dispose();
    material.dispose();
    recordAt.clear();
    lineAssets.length = 0;
  }

  return { proxies, pick, setViewport, dispose, maxPixels };
}
