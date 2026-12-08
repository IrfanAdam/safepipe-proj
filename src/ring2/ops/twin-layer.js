// src/ring2/ops/twin-layer.js — spatial ops overlay for the shipped Ring-2 twin.
//
// Task 24 (markers), 27 (WO markers), 28 (crews). One DOM layer above the twin
// canvas and below the HUD:
//
//   .ops-twin-layer
//     .ops-twin-markers                    facility / WO / crew buttons
//
// No canvas, no route lines: crew dots sit at the WO station of their last
// ping, because personnel do not walk straight station-to-station diagonals.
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
import { CREWS, allCrewStates, formatPingAge } from './crews.js';
import { routeStations, woStatusAtDay, woLabel } from './workorders.js';
import { ensureRoadGraph, assetSupplyBounds } from './road-graph.js';

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

/**
 * Camera-settle deadline (ms). The ops overlay is a layout job, not a
 * per-frame animation: while the twin camera moves (orbit/zoom/damping) the
 * layer hides and does no projection at all; once the pose has been still for
 * this long it re-projects once and shows. This is the alignment fix — markers
 * never chase a moving camera and the settled frame gets one clean layout.
 *
 * The parent-map zoom gate (OPS_MIN_ZOOM) deliberately does NOT live here:
 * twin ops are gated by the OPS switch + twin mode + this settle, so a
 * forced-on layer is evaluable at any parent zoom. The map-side ops layer
 * still owns OPS_MIN_ZOOM.
 */
export const OPS_SETTLE_MS = 180;

/* Screen-space settle law. OrbitControls damping decays asymptotically: a
 * released drag keeps nudging the camera by micrometres for many seconds, so
 * any raw / quantised pose key reads that invisible tail as "still moving" and
 * the layer never comes back. Instead, project a few probe points through the
 * previous and current view and treat the frame as still once nothing moves
 * more than OPS_STILL_PX on screen. Real motion (orbit, zoom, flight) always
 * exceeds it on the first frame. */
export const OPS_STILL_PX = 0.05;

const OPS_PROBE_POINTS = Object.freeze([
  new THREE.Vector3(0, 0, 0),
  new THREE.Vector3(750, 0, 0),
  new THREE.Vector3(0, 0, 750),
  new THREE.Vector3(0, 140, 0),
]);

/** Snapshot the view matrices a later frame is compared against. */
export function snapshotCamera(camera) {
  return {
    inv: new THREE.Matrix4().copy(camera.matrixWorld).invert(),
    proj: new THREE.Matrix4().copy(camera.projectionMatrix),
  };
}

/** Largest on-screen displacement (px) of the probe points since `prev`. */
export function cameraScreenDeltaPx(prev, camera, width, height) {
  if (!prev || !camera) return Infinity;
  const inv = new THREE.Matrix4().copy(camera.matrixWorld).invert();
  const proj = camera.projectionMatrix;
  const v = new THREE.Vector3();
  let max = 0;
  for (const point of OPS_PROBE_POINTS) {
    const a = v.copy(point).applyMatrix4(prev.inv).applyMatrix4(prev.proj);
    const ax = a.x, ay = a.y;
    const b = v.copy(point).applyMatrix4(inv).applyMatrix4(proj);
    max = Math.max(max, Math.abs(ax - b.x) * width / 2, Math.abs(ay - b.y) * height / 2);
  }
  return max;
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
 * @param {()=>boolean} [opts.isActive] extra gate (e.g. overlay visible)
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
  isActive = null,
} = {}) {
  if (!container || !camera) throw new Error('createTwinOpsLayer: container + camera required');
  if (!registry?.byKey) throw new Error('createTwinOpsLayer: registry required');

  const layer = el('div', 'ops-twin-layer');
  layer.setAttribute('data-testid', 'ops-twin-layer');
  // Default hidden: only the OPS switch (via setActive) can show it.
  layer.hidden = true;
  const markersEl = el('div', 'ops-twin-markers');
  layer.appendChild(markersEl);
  container.appendChild(layer);

  const facilities = markerAnchors(OPS_MARKERS, registry);
  const woAnchors = new Map();
  const woMarkerEls = new Map();
  const facilityEls = new Map();
  const crewEls = new Map();
  const crewStations = {};
  const lastPos = new Map();
  let selectedAsset = null;
  let selectedWo = null;
  let day = 30;
  let disposed = false;
  let crewStates = [];
  let roadGraph = null;
  let supplyBounds = null;
  /* ROAD GRAPH DEFERRAL (perf): the twin is already AT the site, but its
   * first paint owns the boot budget — the vectors fetch + graph build wait
   * for an idle slot after the first frame instead of competing with it.
   * Crews hold their WO station until the graph lands (crewPositionAt's
   * no-graph path), so a slow fetch never draws a diagonal or an error. */
  // Default OFF: the twin's ops markers are hidden until the OPS switch
  // explicitly forces them on. There is no standalone auto-active path.
  let explicitActive = false;
  // Layer visibility as last applied by the settle gate (stats read this).
  let layerShown = false;
  // View matrices at the last update call. When the probe points have moved
  // more than OPS_STILL_PX on screen the camera is moving: hide, do no
  // projection, and wait for the settle deadline before the one settled
  // layout. Measured in pixels so the invisible damping tail cannot keep the
  // gate armed forever.
  let lastCam = snapshotCamera(camera);
  let settleDeadline = 0;
  let roadGraphRequested = false;
  let roadGraphHandle = 0;
  function loadRoadGraphIdle() {
    roadGraphHandle = 0;
    if (disposed || roadGraphRequested || roadGraph) return;
    // Hidden/default-off layer: no graph fetch or crew routing at all.
    if (!layerShown || !opsActive()) return;
    roadGraphRequested = true;
    ensureRoadGraph()
      .then((g) => {
        if (disposed) return;
        roadGraph = g;
        try { refreshCrews(Date.now()); } catch { /* repaint is best-effort */ }
      })
      .catch(() => { roadGraphRequested = false; });
  }
  function scheduleRoadGraphIdle() {
    if (disposed || roadGraphRequested || roadGraph || roadGraphHandle) return;
    if (!layerShown || !opsActive()) return;
    // After the first paint: rAF -> idle -> fetch.
    const idle = () => {
      if (typeof requestIdleCallback === 'function') {
        try { roadGraphHandle = requestIdleCallback(loadRoadGraphIdle, { timeout: 3000 }); return; } catch { /* fall through */ }
      }
      roadGraphHandle = setTimeout(loadRoadGraphIdle, 600);
    };
    try { requestAnimationFrame(() => setTimeout(idle, 0)); } catch { idle(); }
  }

  /**
   * True only when the OPS switch has forced the layer on and the host's
   * twin-mode callback agrees (mix 0 = satellite → no twin ops). There is no
   * standalone auto-active path and no parent-map zoom gate here.
   */
  function opsActive() {
    if (disposed) return false;
    if (explicitActive !== true) return false;
    try {
      if (typeof isActive === 'function' && !isActive()) return false;
    } catch { return false; }
    return true;
  }

  /** Hide once; repeat frames while hidden cost nothing. A pending idle/timer
   * road-graph fetch is cancelled — a quick toggle-on/off must not build the
   * graph while hidden. */
  function hideOps() {
    if (!layer.hidden) {
      layer.hidden = true;
      lastPos.clear();
    }
    layerShown = false;
    if (roadGraphHandle) {
      try { cancelIdleCallback(roadGraphHandle); } catch { /* not an idle handle */ }
      try { clearTimeout(roadGraphHandle); } catch { /* not a timer */ }
      roadGraphHandle = 0;
    }
  }

  /** Show once; the caller then runs the settled projection pass. */
  function showOps() {
    const wasHidden = layer.hidden;
    if (wasHidden) {
      layer.hidden = false;
      lastPos.clear();
    }
    layerShown = true;
    if (wasHidden) scheduleRoadGraphIdle();
  }

  // ---- facility markers ---------------------------------------------------
  for (const anchor of facilities) {
    const sig = OPS_MARKER_TYPES[anchor.type] ?? { shape: 'rect', angle: 45, spacing: 9 };
    const btn = el('button', `ops-mark ops-mark--facility ops-mark--${anchor.type}`);
    btn.type = 'button';
    btn.dataset.testid = 'ops-marker';
    btn.dataset.key = anchor.key;
    btn.dataset.type = anchor.type;
    btn.title = `${sig.label} · ${anchor.label} · ${anchor.key}`;
    btn.setAttribute('aria-label', `${anchor.label} (${sig.label}) facility marker`);
    btn.style.setProperty('--hatch-angle', `${sig.angle}deg`);
    btn.style.setProperty('--hatch-gap', `${Math.max(4, sig.spacing / 2)}px`);
    btn.style.setProperty('--mark-shape', sig.shape === 'circle' ? '50%' : '2px');
    // The 20px glyph carries the short key (C/V/T/W); the full type name stays
    // in title/aria, and the drawer MARKER KEY spells it out.
    const glyph = el('span', 'ops-mark__glyph', sig.short ?? sig.label);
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
  for (const wo of routeStationAnchors()) {
    const btn = el('button', 'ops-mark ops-mark--wo');
    btn.type = 'button';
    btn.dataset.testid = 'ops-wo-marker';
    btn.dataset.wo = wo.id;
    btn.dataset.asset = wo.assetKey;
    btn.title = `${woLabel(wo.wo)} · ${wo.record.name}`;
    btn.setAttribute('aria-label', `Work order ${wo.id}: ${wo.wo.title}`);
    btn.appendChild(el('span', 'ops-mark__glyph', 'WO'));
    // A WO diamond is a scheduling record, not a physical hotspot. Keep it
    // mounted for the row/list wiring but do not paint it until selected.
    btn.hidden = true;
    btn.style.pointerEvents = 'none';
    btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      try { onWorkOrder?.(wo.wo, wo.record); } catch { /* selection is best-effort */ }
    });
    markersEl.appendChild(btn);
    woMarkerEls.set(wo.id, btn);
  }

  function routeStationAnchors() {
    const seen = new Map();
    const all = [];
    for (const crew of CREWS) {
      let stations;
      try {
        stations = routeStations(registry, crew.route);
      } catch {
        stations = [];
      }
      crewStations[crew.id] = stations;
      for (const station of stations) {
        if (!seen.has(station.id)) {
          seen.set(station.id, true);
          all.push(station);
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

  // The layer rect changes only on layout (container resize / device rotate),
  // so it is read at mount and on resize events — never inside the frame loop.
  const viewport = { width: 1, height: 1, left: 0, top: 0 };

  function readViewport() {
    const rect = container.getBoundingClientRect();
    viewport.width = Math.max(1, Math.round(rect.width));
    viewport.height = Math.max(1, Math.round(rect.height));
    viewport.left = rect.left;
    viewport.top = rect.top;
    return viewport;
  }

  let resizeObserver = null;
  const onViewportResize = () => { try { readViewport(); } catch { /* probe geometry is best-effort */ } };
  try { readViewport(); } catch { /* 1x1 fallback until the first resize */ }
  try {
    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(onViewportResize);
      resizeObserver.observe(container);
    }
    if (typeof window !== 'undefined') window.addEventListener('resize', onViewportResize);
  } catch { /* resize tracking is best-effort */ }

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
    const moved = !prev || Math.abs(prev.x - p.x) >= 0.005 || Math.abs(prev.y - p.y) >= 0.005;
    if (moved) {
      node.style.transform = `translate3d(${p.x.toFixed(2)}px, ${p.y.toFixed(2)}px, 0) translate(-50%, -50%)`;
    }
    if (!prev || prev.visible !== p.visible) {
      node.style.opacity = p.visible ? '1' : '0';
      node.style.pointerEvents = p.visible ? 'auto' : 'none';
    }
    lastPos.set(key, p);
    return p;
  }

  /** Recompute crew states (station, heading, ping age) for `now`. */
  // Each refresh walks the OSM footpath/service graph per crew, so it is
  // sampled on a cadence instead of every frame: legs dwell 45 s, and a
  // 250 ms sample moves a dot sub-pixel at site zoom.
  const CREW_REFRESH_MS = 250;
  let lastCrewRefreshAt = 0;

  function refreshCrews(now = Date.now(), force = false) {
    // Actual visibility gate: a hidden/default-off/settling layer samples no
    // crew states and runs no route walk (zero crew ticks, zero graph work).
    if (!opsActive() || !layerShown) return crewStates;
    if (!force && now >= lastCrewRefreshAt && now - lastCrewRefreshAt < CREW_REFRESH_MS) return crewStates;
    lastCrewRefreshAt = now;
    if (!supplyBounds) {
      try { supplyBounds = assetSupplyBounds([...woAnchorCache().values()]); } catch { /* still warming */ }
    }
    const opts = roadGraph && supplyBounds ? { roadGraph, assetBounds: supplyBounds } : {};
    // Extend the same footpath/service graph used for crew→asset shuttles to idle crew↔crew wander.
    crewStates = allCrewStates(crewStations, now, opts);
    for (const state of crewStates) {
      const node = crewEls.get(state.id);
      if (!node) continue;
      const stale = state.stale ? 'true' : 'false';
      if (node.btn.dataset.stale !== stale) node.btn.dataset.stale = stale;
      const moving = state.moving ? 'true' : 'false';
      if (node.btn.dataset.moving !== moving) node.btn.dataset.moving = moving;
      const rot = `rotate(${state.headingDeg.toFixed(1)}deg)`;
      if (node.arrow.style.transform !== rot) node.arrow.style.transform = rot;
      const age = formatPingAge(state.pingAgeMs);
      if (node.age.textContent !== age) node.age.textContent = age;
      const title = `${state.label} · FIXTURE/MODELED · ${state.status} · at ${state.stationId ?? '—'} · ping ${formatPingAge(state.pingAgeMs)} · ${state.headingDeg.toFixed(0)}°`;
      if (node.btn.title !== title) node.btn.title = title;
    }
    return crewStates;
  }

  // Facility anchors never move and the terrain sample is static, so both the
  // ground height and the placement are resolved once at mount.
  const facilityY = new Map();
  function facilityHeight(anchor) {
    let y = facilityY.get(anchor.key);
    if (y === undefined) {
      try { y = yAt(anchor.x, anchor.z) + 3; } catch { y = 3; }
      facilityY.set(anchor.key, y);
    }
    return y;
  }

  function updateFacilities() {
    for (const anchor of facilities) {
      const node = facilityEls.get(anchor.key);
      if (!node) continue;
      place(node, anchor.x, facilityHeight(anchor), anchor.z, `f:${anchor.key}`);
    }
  }

  // WO status depends only on (fixture, day), so it is cached per day and the
  // dataset is written only when the value actually changes.
  const woStatusCache = new Map(); // id -> { day, status }
  function statusFor(id, woFixture) {
    const cached = woStatusCache.get(id);
    if (cached && cached.day === day) return cached.status;
    const status = woStatusAtDay(woFixture, day);
    woStatusCache.set(id, { day, status });
    return status;
  }

  // WO stations are fixed anchors; their lifted height is resolved once.
  const woHeights = new Map();
  function woHeight(anchor) {
    let y = woHeights.get(anchor.id);
    if (y === undefined) {
      try { y = yAt(anchor.x, anchor.z) + 6.5; } catch { y = 6.5; }
      woHeights.set(anchor.id, y);
    }
    return y;
  }

  function updateWorkOrders() {
    // No projection/DOM placement while hidden (default off, or mid-settle).
    if (!layerShown) return;
    const anchors = woAnchorCache();
    for (const [id, node] of woMarkerEls) {
      const anchor = anchors.get(id);
      if (!anchor) continue;
      const status = statusFor(id, anchor.wo);
      const isSelected = selectedWo === id;
      if (node.dataset.status !== status) node.dataset.status = status;
      const sel = isSelected ? 'true' : 'false';
      if (node.dataset.selected !== sel) node.dataset.selected = sel;
      if (!isSelected) {
        // Not a hotspot: no diamond, no hit area. The element stays mounted so
        // selection/list state keeps resolving the fixture.
        if (node.hidden !== true) {
          node.hidden = true;
          node.style.pointerEvents = 'none';
          lastPos.delete(`w:${id}`);
        }
        continue;
      }
      // A marker coming back from hidden must bypass place()'s position cache,
      // or it would keep the pointer-events:none it was hidden with.
      if (node.hidden) {
        node.hidden = false;
        lastPos.delete(`w:${id}`);
        node.style.pointerEvents = 'auto';
      }
      place(node, anchor.x, woHeight(anchor), anchor.z, `w:${id}`);
    }
  }

  let woAnchorCacheValue = null;
  function woAnchorCache() {
    if (woAnchorCacheValue) return woAnchorCacheValue;
    woAnchorCacheValue = new Map();
    for (const crew of CREWS) {
      try {
        for (const anchor of routeStations(registry, crew.route)) woAnchorCacheValue.set(anchor.id, anchor);
      } catch { /* a bad fixture route is reported by tests, not the frame */ }
    }
    return woAnchorCacheValue;
  }

  // Crew ground height is re-sampled only when the dot actually moves.
  const crewGround = new Map();
  function crewHeight(state) {
    const prev = crewGround.get(state.id);
    if (prev && Math.abs(prev.x - state.x) < 0.25 && Math.abs(prev.z - state.z) < 0.25) return prev.y;
    let y;
    try { y = yAt(state.x, state.z) + 2.2; } catch { y = 2.2; }
    crewGround.set(state.id, { x: state.x, z: state.z, y });
    return y;
  }

  function updateCrewMarkers() {
    for (const state of crewStates) {
      const node = crewEls.get(state.id);
      if (!node) continue;
      // place() writes node.style.transform, so it takes the BUTTON — the
      // registry entry is {btn, arrow, age} and passing it threw
      // "Cannot set properties of undefined (setting 'transform')", which
      // killed the whole frame and left every crew marker at transform:null.
      place(node.btn, state.x, crewHeight(state), state.z, `c:${state.id}`);
    }
  }

  function update() {
    if (disposed) return false;
    /* CAMERA SETTLE GATE (alignment fix): any camera move — orbit, zoom,
     * damping residue, a flight leg — hides the layer immediately and starts
     * the settle deadline. No projection, no layout, no DOM writes happen
     * until the pose has been still for OPS_SETTLE_MS; then exactly one
     * settled pass re-projects and shows. */
    const deltaPx = cameraScreenDeltaPx(lastCam, camera, viewport.width, viewport.height);
    lastCam = snapshotCamera(camera);
    if (deltaPx > OPS_STILL_PX) {
      settleDeadline = Date.now() + OPS_SETTLE_MS;
      hideOps();
      return false;
    }
    // OPS switch + twin mode only: default off, no parent-map zoom gate.
    if (!opsActive()) {
      hideOps();
      return false;
    }
    if (Date.now() < settleDeadline) {
      hideOps();
      return false;
    }
    showOps();
    updateFacilities();
    updateWorkOrders();
    refreshCrews(Date.now());
    updateCrewMarkers();
    return true;
  }

  function setSelected(assetKey, woId = null) {
    selectedAsset = assetKey ?? null;
    selectedWo = woId ?? null;
    for (const [key, node] of facilityEls) {
      const sel = key === selectedAsset ? 'true' : 'false';
      if (node.dataset.selected !== sel) node.dataset.selected = sel;
    }
    for (const [id, node] of woMarkerEls) {
      const sel = id === selectedWo ? 'true' : 'false';
      if (node.dataset.selected !== sel) node.dataset.selected = sel;
    }
    for (const [id, node] of crewEls) {
      const sel = selectedWo && crewRouteHas(id, selectedWo) ? 'true' : 'false';
      if (node.btn.dataset.selected !== sel) node.btn.dataset.selected = sel;
    }
    // Show/hide the single selected WO immediately; every other diamond stays
    // unpainted. A deselect hides the previously shown marker too.
    updateWorkOrders();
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
    // Actual visibility, not mounted counts: a hidden/default-off/settling
    // layer reports zero of everything even though the nodes stay mounted.
    const shown = layerShown && !layer.hidden;
    const visibleFacilities = shown
      ? [...facilityEls.values()].filter((node) => node.style?.opacity !== '0').length
      : 0;
    const visibleWorkOrders = shown
      ? [...woMarkerEls.values()].filter((node) => !node.hidden).length
      : 0;
    const visibleCrews = shown
      ? [...crewEls.values()].filter((node) => node.btn.style?.opacity !== '0').length
      : 0;
    return {
      facilities: facilities.length,
      workOrders: woMarkerEls.size,
      crews: crewEls.size,
      visibleFacilities,
      visibleWorkOrders,
      visibleCrews,
      hidden: !shown,
      selectedAsset,
      selectedWo,
      day,
    };
  }

  function dispose() {
    disposed = true;
    if (roadGraphHandle) {
      try { cancelIdleCallback(roadGraphHandle); } catch { /* not an idle handle */ }
      try { clearTimeout(roadGraphHandle); } catch { /* not a timer */ }
      roadGraphHandle = 0;
    }
    try { if (resizeObserver) resizeObserver.disconnect(); } catch { /* already gone */ }
    try { if (typeof window !== 'undefined') window.removeEventListener('resize', onViewportResize); } catch { /* no window */ }
    layer.remove();
  }

  return {
    el: layer,
    update,
    refreshCrews,
    setSelected,
    setDay,
    setCrewFocus,
    measureAnchor,
    screenPositions,
    stats,
    crewStates: () => crewStates,
    active: () => opsActive(),
    isActive: () => opsActive(),
    /** Force the layer on (subject to twin mode + camera settle) or off.
     * `null`/undefined resolve to off — default-hidden is the contract. */
    setActive(next) {
      explicitActive = next === null || next === undefined ? false : !!next;
      update();
      return opsActive();
    },
    facilities,
    dispose,
  };
}
