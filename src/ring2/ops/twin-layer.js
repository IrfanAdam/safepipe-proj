// src/ring2/ops/twin-layer.js — spatial ops overlay for the shipped Ring-2 twin.
//
// Task 24 (markers), 27 (WO markers + trails), 28 (crews). One DOM layer above
// the twin canvas and below the HUD:
//
//   .ops-twin-layer
//     <canvas class="ops-trails">          modelled crew routes
//     .ops-twin-markers                    facility / WO / crew buttons
//
// Every anchor is projected from the twin camera each frame, so the markers
// stay glued to the facility while the SAT<->TWIN mix slides (the mix changes
// which base is visible, never the camera pose). Marker positions are registry
// x/z; crew positions come from the seeded fixture in ops/crews.js.
//
// Click/hover is DOM-native (buttons), so a marker is hittable before the
// three.js picker resolves anything and the twin canvas keeps orbit input
// everywhere else. No three.js scene objects are added: zero draw calls.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]

import * as THREE from 'three';
import { OPS_MARKERS, OPS_MARKER_TYPES, markerAnchors } from './markers.js';
import { CREWS, allCrewStates, routeGeometry, formatPingAge } from './crews.js';
import { trailForRoute, woStatusAtDay, woLabel } from './workorders.js';

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const isFiniteNum = (v) => Number.isFinite(Number(v));

/** CSS token read from the layer's inherited custom properties. */
function token(node, name) {
  try {
    return getComputedStyle(node).getPropertyValue(name).trim();
  } catch {
    return '';
  }
}

/**
 * @param {object} opts
 * @param {HTMLElement} opts.container #ring2-dev (position: relative/fixed)
 * @param {THREE.Camera} opts.camera twin camera
 * @param {object} opts.registry asset registry
 * @param {(x:number,z:number)=>number} [opts.yAt] ground height
 * @param {(record:object)=>void} [opts.onSelect] facility marker click
 * @param {(record:object|null)=>void} [opts.onHover] hover preview
 * @param {(wo:object, record:object)=>void} [opts.onWorkOrder]
 * @param {(crew:object, record:object)=>void} [opts.onCrew]
 */
export function createTwinOpsLayer({
  container,
  camera,
  registry,
  yAt = () => 0,
  onSelect = null,
  onHover = null,
  onWorkOrder = null,
  onCrew = null,
} = {}) {
  if (!container || !camera) throw new Error('createTwinOpsLayer: container + camera required');
  if (!registry?.byKey) throw new Error('createTwinOpsLayer: registry required');

  const layer = el('div', 'ops-twin-layer');
  layer.setAttribute('data-testid', 'ops-twin-layer');
  const canvas = el('canvas', 'ops-trails');
  canvas.setAttribute('aria-hidden', 'true');
  const markersEl = el('div', 'ops-twin-markers');
  layer.appendChild(canvas);
  layer.appendChild(markersEl);
  container.appendChild(layer);

  const facilities = markerAnchors(OPS_MARKERS, registry);
  const woAnchors = new Map();
  const woMarkerEls = new Map();
  const facilityEls = new Map();
  const crewEls = new Map();
  const crewGeometries = {};
  const lastPos = new Map();
  let selectedAsset = null;
  let selectedWo = null;
  let day = 30;
  let trailsOn = true;
  let disposed = false;
  let crewStates = [];

  // ---- facility markers ---------------------------------------------------
  for (const anchor of facilities) {
    const sig = OPS_MARKER_TYPES[anchor.type] ?? { shape: 'rect', angle: 45, spacing: 9 };
    const btn = el('button', `ops-mark ops-mark--facility ops-mark--${anchor.type}`);
    btn.type = 'button';
    btn.dataset.testid = 'ops-marker';
    btn.dataset.key = anchor.key;
    btn.dataset.type = anchor.type;
    btn.title = `${anchor.label} · ${anchor.key}`;
    btn.setAttribute('aria-label', `${anchor.label} facility marker`);
    btn.style.setProperty('--hatch-angle', `${sig.angle}deg`);
    btn.style.setProperty('--hatch-gap', `${Math.max(4, sig.spacing / 2)}px`);
    btn.style.setProperty('--mark-shape', sig.shape === 'circle' ? '50%' : '2px');
    const glyph = el('span', 'ops-mark__glyph', sig.label);
    const label = el('span', 'ops-mark__label', anchor.label);
    btn.appendChild(glyph);
    btn.appendChild(label);
    btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      try { onSelect?.(anchor.record); } catch { /* selection is best-effort */ }
    });
    btn.addEventListener('pointerenter', () => {
      try { onHover?.(anchor.record); } catch { /* hover is best-effort */ }
    });
    btn.addEventListener('pointerleave', () => {
      try { onHover?.(null); } catch { /* hover is best-effort */ }
    });
    markersEl.appendChild(btn);
    facilityEls.set(anchor.key, btn);
  }

  // ---- work-order markers -------------------------------------------------
  for (const wo of trailAllAnchors()) {
    const btn = el('button', 'ops-mark ops-mark--wo');
    btn.type = 'button';
    btn.dataset.testid = 'ops-wo-marker';
    btn.dataset.wo = wo.id;
    btn.dataset.asset = wo.assetKey;
    btn.title = `${woLabel(wo.wo)} · ${wo.record.name}`;
    btn.setAttribute('aria-label', `Work order ${wo.id}: ${wo.wo.title}`);
    btn.appendChild(el('span', 'ops-mark__glyph', 'WO'));
    btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      try { onWorkOrder?.(wo.wo, wo.record); } catch { /* selection is best-effort */ }
    });
    markersEl.appendChild(btn);
    woMarkerEls.set(wo.id, btn);
  }

  function trailAllAnchors() {
    const seen = new Map();
    const all = [];
    for (const crew of CREWS) {
      let anchors;
      try {
        anchors = trailForRoute(registry, crew.route);
      } catch {
        anchors = [];
      }
      crewGeometries[crew.id] = anchors.length >= 2 ? routeGeometry(anchors) : null;
      for (const anchor of anchors) {
        if (!seen.has(anchor.id)) {
          seen.set(anchor.id, true);
          all.push(anchor);
        }
      }
    }
    return all;
  }

  // ---- crew markers -------------------------------------------------------
  for (const crew of CREWS) {
    const btn = el('button', 'ops-crew');
    btn.type = 'button';
    btn.dataset.testid = 'ops-crew-marker';
    btn.dataset.crew = crew.id;
    btn.setAttribute('aria-label', `${crew.label} (modelled crew)`);
    btn.appendChild(el('span', 'ops-crew__dot'));
    const arrow = el('span', 'ops-crew__heading');
    btn.appendChild(arrow);
    btn.appendChild(el('span', 'ops-crew__id', crew.label.replace('Crew ', '')));
    btn.appendChild(el('span', 'ops-crew__age', '—'));
    btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const state = crewStates.find((c) => c.id === crew.id);
      try { onCrew?.(state ?? crew, null); } catch { /* selection is best-effort */ }
    });
    markersEl.appendChild(btn);
    crewEls.set(crew.id, { btn, arrow, age: btn.querySelector('.ops-crew__age') });
  }

  const tmp = new THREE.Vector3();
  const viewport = { width: 1, height: 1, left: 0, top: 0 };

  function readViewport() {
    const rect = container.getBoundingClientRect();
    viewport.width = Math.max(1, Math.round(rect.width));
    viewport.height = Math.max(1, Math.round(rect.height));
    viewport.left = rect.left;
    viewport.top = rect.top;
    if (canvas.width !== viewport.width || canvas.height !== viewport.height) {
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      canvas.style.width = `${viewport.width}px`;
      canvas.style.height = `${viewport.height}px`;
    }
  }

  /** Project a world point to CSS px inside the layer. */
  function project(x, y, z) {
    tmp.set(x, y, z).project(camera);
    return {
      x: ((tmp.x + 1) / 2) * viewport.width,
      y: ((1 - tmp.y) / 2) * viewport.height,
      visible: tmp.z >= -1 && tmp.z <= 1,
    };
  }

  function place(node, x, y, z, key) {
    const p = project(x, y, z);
    const prev = lastPos.get(key);
    if (prev && Math.abs(prev.x - p.x) < 0.3 && Math.abs(prev.y - p.y) < 0.3 &&
        prev.visible === p.visible) {
      return p;
    }
    lastPos.set(key, p);
    node.style.transform = `translate3d(${p.x.toFixed(2)}px, ${p.y.toFixed(2)}px, 0) translate(-50%, -50%)`;
    node.style.opacity = p.visible ? '1' : '0';
    node.style.pointerEvents = p.visible ? 'auto' : 'none';
    return p;
  }

  function drawTrails() {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, viewport.width, viewport.height);
    if (!trailsOn) return;
    const ink = token(layer, '--ops-amber-watch') || token(layer, '--ops-amber');
    const live = token(layer, '--ops-pale') || ink;
    if (!ink) return;
    ctx.lineWidth = 1;
    for (const crew of CREWS) {
      const geometry = crewGeometries[crew.id];
      if (!geometry) continue;
      ctx.beginPath();
      geometry.anchors.forEach((anchor, i) => {
        const p = project(anchor.x, yAt(anchor.x, anchor.z) + 1.2, anchor.z);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.strokeStyle = crew.id === 'crew-a' ? live : ink;
      ctx.globalAlpha = crew.id === 'crew-c' ? 0.35 : 0.7;
      ctx.setLineDash(crew.id === 'crew-c' ? [3, 5] : []);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.setLineDash([]);
  }

  /** Recompute crew states (positions, heading, ping age) for `now`. */
  function refreshCrews(now = Date.now()) {
    crewStates = allCrewStates(crewGeometries, now);
    for (const state of crewStates) {
      const node = crewEls.get(state.id);
      if (!node) continue;
      node.btn.dataset.stale = state.stale ? 'true' : 'false';
      node.btn.dataset.moving = state.moving ? 'true' : 'false';
      node.btn.dataset.testid = 'ops-crew-marker';
      node.arrow.style.transform = `rotate(${state.headingDeg.toFixed(1)}deg)`;
      node.age.textContent = formatPingAge(state.pingAgeMs);
      node.btn.title = `${state.label} · FIXTURE/MODELED · ${state.status} · ping ${formatPingAge(state.pingAgeMs)} · ${state.headingDeg.toFixed(0)}°`;
    }
    return crewStates;
  }

  function updateFacilities() {
    for (const anchor of facilities) {
      const node = facilityEls.get(anchor.key);
      if (!node) continue;
      place(node, anchor.x, yAt(anchor.x, anchor.z) + 3, anchor.z, `f:${anchor.key}`);
    }
  }

  function updateWorkOrders() {
    const anchors = woAnchorCache();
    for (const [id, node] of woMarkerEls) {
      const anchor = anchors.get(id);
      if (!anchor) continue;
      const status = woStatusAtDay(anchor.wo, day);
      node.dataset.status = status;
      node.dataset.selected = selectedWo === id ? 'true' : 'false';
      place(node, anchor.x, yAt(anchor.x, anchor.z) + 6.5, anchor.z, `w:${id}`);
    }
  }

  let woAnchorCacheValue = null;
  function woAnchorCache() {
    if (woAnchorCacheValue) return woAnchorCacheValue;
    woAnchorCacheValue = new Map();
    for (const crew of CREWS) {
      try {
        for (const anchor of trailForRoute(registry, crew.route)) woAnchorCacheValue.set(anchor.id, anchor);
      } catch { /* a bad fixture route is reported by tests, not the frame */ }
    }
    return woAnchorCacheValue;
  }

  function updateCrewMarkers() {
    for (const state of crewStates) {
      const node = crewEls.get(state.id);
      if (!node) continue;
      // place() writes node.style.transform, so it takes the BUTTON — the
      // registry entry is {btn, arrow, age} and passing it threw
      // "Cannot set properties of undefined (setting 'transform')", which
      // killed the whole frame and left every crew marker at transform:null.
      place(node.btn, state.x, yAt(state.x, state.z) + 2.2, state.z, `c:${state.id}`);
    }
  }

  function update() {
    if (disposed) return false;
    readViewport();
    updateFacilities();
    updateWorkOrders();
    refreshCrews(Date.now());
    updateCrewMarkers();
    drawTrails();
    return true;
  }

  function setSelected(assetKey, woId = null) {
    selectedAsset = assetKey ?? null;
    selectedWo = woId ?? null;
    for (const [key, node] of facilityEls) {
      node.dataset.selected = key === selectedAsset ? 'true' : 'false';
    }
    for (const [id, node] of woMarkerEls) {
      node.dataset.selected = id === selectedWo ? 'true' : 'false';
    }
    for (const [id, node] of crewEls) {
      node.btn.dataset.selected = selectedWo && crewRouteHas(id, selectedWo) ? 'true' : 'false';
    }
  }

  /** Highlight one crew (clicked from the crew list or its marker). */
  function setCrewFocus(crewId) {
    for (const [id, node] of crewEls) {
      node.btn.dataset.focus = id === crewId ? 'true' : 'false';
    }
  }

  function crewRouteHas(crewId, woId) {
    const crew = CREWS.find((c) => c.id === crewId);
    return !!crew?.route.includes(woId);
  }

  function setDay(next) {
    const n = Number(next);
    if (Number.isFinite(n)) day = Math.max(0, Math.min(30, n));
    return day;
  }

  function setTrails(on) {
    trailsOn = !!on;
    drawTrails();
    return trailsOn;
  }

  /** Selected/focused anchor error in CSS px after the current camera pose. */
  function measureAnchor(record, lift = 0) {
    if (!record) return null;
    readViewport();
    const p = project(record.x, yAt(record.x, record.z) + lift, record.z);
    if (!p.visible) return null;
    return {
      px: Math.hypot(p.x - viewport.width / 2, p.y - viewport.height / 2),
      x: p.x,
      y: p.y,
      width: viewport.width,
      height: viewport.height,
    };
  }

  /** Screen positions for the SAT<->TWIN survival probe. */
  function screenPositions() {
    readViewport();
    const out = {};
    for (const anchor of facilities) {
      const p = project(anchor.x, yAt(anchor.x, anchor.z) + 3, anchor.z);
      out[anchor.key] = { x: +p.x.toFixed(2), y: +p.y.toFixed(2), visible: p.visible };
    }
    return out;
  }

  function stats() {
    return {
      facilities: facilities.length,
      workOrders: woMarkerEls.size,
      crews: crewEls.size,
      trails: trailsOn,
      selectedAsset,
      selectedWo,
      day,
    };
  }

  function dispose() {
    disposed = true;
    layer.remove();
  }

  return {
    el: layer,
    update,
    refreshCrews,
    setSelected,
    setDay,
    setTrails,
    setCrewFocus,
    measureAnchor,
    screenPositions,
    stats,
    crewStates: () => crewStates,
    facilities,
    dispose,
  };
}
