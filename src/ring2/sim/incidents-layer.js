/* src/ring2/sim/incidents-layer.js — Phase 04 incident rings + beacons.
 *
 * Draws each MODELED incident at its REAL asset coordinates as a ground-
 * draped ring (watch amber / critical red) plus a vertical beacon so the
 * critical parts read from the oblique twin camera. There are deliberately no
 * text labels in 3D: the HUD names the asset; the scene only draws attention.
 *
 * Visibility contract (same as the field overlay): born hidden, visible only
 * while sim time is active and at least one incident exists. `sync(state)` is
 * the single switch.
 *
 * [plan:2026-10-13_233337-ops3d-twin-work.md#phase-04]
 */
import * as THREE from 'three';
import { DRAPE_LIFTS } from '../drape.js';

export const INCIDENT_RING_LIFT_M = DRAPE_LIFTS.RIM + 4;
export const INCIDENT_WATCH_RADIUS_M = 55;
export const INCIDENT_CRITICAL_RADIUS_M = 78;
export const INCIDENT_WATCH_BEACON_M = 110;
export const INCIDENT_CRITICAL_BEACON_M = 165;

const LAYER_NAME = 'ring2-sim-incidents-layer';

const COLOR_TOKENS = Object.freeze({
  watch: ['--ops-watch', '--ops-amber-watch'],
  critical: ['--ops-red-critical'],
});
const COLOR_FALLBACK = Object.freeze({
  watch: 0xf0a232,
  critical: 0xe31919,
});

const severityOf = (incident) => (incident?.severity === 'critical' ? 'critical' : 'watch');

function tokenHex(names, root) {
  try {
    const el = root ?? (typeof document !== 'undefined' ? document.documentElement : null);
    if (el && typeof getComputedStyle === 'function') {
      const style = getComputedStyle(el);
      for (const name of names) {
        const v = style.getPropertyValue(name).trim();
        if (v) return new THREE.Color(v).getHex();
      }
    }
  } catch { /* headless/tests: fall through to the token value */ }
  return COLOR_FALLBACK[severityFromNames(names)];
}

function severityFromNames(names) {
  return names.includes('--ops-red-critical') ? 'critical' : 'watch';
}

/** Palette override for tests / integrators. */
export function incidentsPalette({ watch = null, critical = null, root = null } = {}) {
  return Object.freeze({
    watch: watch ?? tokenHex(COLOR_TOKENS.watch, root),
    critical: critical ?? tokenHex(COLOR_TOKENS.critical, root),
  });
}

function groundY(heightAt, x, z) {
  if (typeof heightAt !== 'function') return 0;
  try {
    const v = Number(heightAt(x, z));
    return Number.isFinite(v) ? v : 0;
  } catch {
    return 0;
  }
}

function ringMesh(radius, color, opacity, name) {
  const geo = new THREE.RingGeometry(radius * 0.82, radius, 48);
  const mat = new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity,
    side: THREE.DoubleSide,
    depthWrite: false,
    depthTest: false,
    toneMapped: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = name;
  mesh.rotation.x = -Math.PI / 2;
  mesh.renderOrder = 30;
  mesh.frustumCulled = false;
  return mesh;
}

function beaconMesh(height, color, name) {
  const geo = new THREE.CylinderGeometry(3.2, 6, height, 10, 1, true);
  const mat = new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
    depthTest: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = name;
  mesh.renderOrder = 31;
  mesh.frustumCulled = false;
  return mesh;
}

function tipMesh(color, name) {
  const geo = new THREE.SphereGeometry(9, 12, 8);
  const mat = new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
    depthTest: false,
    toneMapped: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = name;
  mesh.renderOrder = 32;
  mesh.frustumCulled = false;
  return mesh;
}

function buildMarker(incident, { palette, heightAt }) {
  const severity = severityOf(incident);
  const color = palette[severity];
  const critical = severity === 'critical';
  const x = Number(incident.x);
  const z = Number(incident.z);
  if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
  const ground = groundY(heightAt, x, z);
  const y = ground + INCIDENT_RING_LIFT_M;

  const marker = new THREE.Group();
  marker.name = `sim-incident-${incident.id ?? 'unknown'}`;
  marker.position.set(x, y, z);
  marker.renderOrder = 30;
  marker.frustumCulled = false;

  const radius = critical ? INCIDENT_CRITICAL_RADIUS_M : INCIDENT_WATCH_RADIUS_M;
  marker.add(ringMesh(radius, color, critical ? 0.95 : 0.8, 'sim-incident-ring'));
  if (critical) {
    const halo = ringMesh(radius * 1.18, color, 0.38, 'sim-incident-halo');
    halo.position.y = 0.4;
    marker.add(halo);
  }

  const height = critical ? INCIDENT_CRITICAL_BEACON_M : INCIDENT_WATCH_BEACON_M;
  const shaft = beaconMesh(height, color, 'sim-incident-beacon');
  shaft.position.y = height / 2;
  marker.add(shaft);
  const tip = tipMesh(color, 'sim-incident-tip');
  tip.position.y = height;
  marker.add(tip);

  marker.userData = {
    kind: 'sim-incident-marker',
    id: incident.id ?? null,
    assetKey: incident.assetKey ?? null,
    assetName: incident.assetName ?? null,
    severity,
    depthM: Number(incident.depthM) || 0,
    groundY: ground,
    modeled: true,
    survey: false,
  };
  return marker;
}

function disposeObject(obj) {
  obj.traverse?.((node) => {
    node.geometry?.dispose?.();
    const mats = Array.isArray(node.material) ? node.material : [node.material];
    for (const m of mats) m?.dispose?.();
  });
}

/**
 * Integrator-facing incident layer.
 *
 * @param {{incidents?:Array, simState?:object, heightAt?:Function, palette?:object,
 *          enabled?:boolean}} options
 */
export function createIncidentsLayer({
  incidents = [],
  simState = null,
  heightAt = null,
  palette = null,
  enabled = true,
  root = null,
} = {}) {
  const object = new THREE.Group();
  object.name = LAYER_NAME;
  object.visible = false;
  const pal = palette ?? incidentsPalette({ root });
  let state = simState;
  let current = [];
  let isEnabled = enabled !== false;
  let disposed = false;

  const clear = () => {
    for (const marker of current) {
      object.remove(marker);
      disposeObject(marker);
    }
    current = [];
  };

  const setIncidents = (list) => {
    if (disposed) return [];
    clear();
    for (const incident of Array.isArray(list) ? list : []) {
      const marker = buildMarker(incident, { palette: pal, heightAt });
      if (!marker) continue;
      current.push(marker);
      object.add(marker);
    }
    object.userData.count = current.length;
    applyVisibility();
    return current.map((m) => m.userData);
  };

  const isVisible = (nextState = state) =>
    !disposed && isEnabled && !!(nextState && nextState.active === true) && current.length > 0;

  const applyVisibility = () => {
    const visible = isVisible();
    object.visible = visible;
    for (const marker of current) marker.visible = visible;
    return visible;
  };

  const sync = (nextState = state) => {
    state = nextState ?? state;
    return applyVisibility();
  };

  const setEnabled = (on) => {
    isEnabled = on !== false;
    return applyVisibility();
  };

  object.userData = {
    kind: 'sim-incidents-layer',
    label: 'MODELED INCIDENTS',
    modeled: true,
    survey: false,
    count: 0,
  };

  setIncidents(incidents);

  return {
    object,
    setIncidents,
    sync,
    setEnabled,
    isVisible: () => object.visible,
    get markers() { return current.slice(); },
    dispose() {
      if (disposed) return;
      disposed = true;
      clear();
      object.visible = false;
    },
  };
}
