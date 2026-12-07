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
 * Owner gate: the twin's ops layer is settled-site instrumentation. While the
 * parent map is outside the site band the layer does no projection, no crew
 * route walk and no DOM writes — the prewarmed twin iframe stays silent during
 * a country→site scroll and resumes when the site view settles.
 */
export const OPS_MIN_ZOOM = 12.8;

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
  let explicitActive = null; // test/caller override; null = follow the parent map zoom
  let opsSuspended = false;
  let roadGraphRequested = false;
  let roadGraphHandle = 0;
  function loadRoadGraphIdle() {
    roadGraphHandle = 0;
    if (disposed || roadGraphRequested || roadGraph) return;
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
    if (disposed || roadGraphRequested || roadGraph) return;
    // After the first paint: rAF -> idle -> fetch.
    const idle = () => {
      if (typeof requestIdleCallback === 'function') {
        try { roadGraphHandle = requestIdleCallback(loadRoadGraphIdle, { timeout: 3000 }); return; } catch { /* fall through */ }
      }
      roadGraphHandle = setTimeout(loadRoadGraphIdle, 600);
    };
    try { requestAnimationFrame(() => setTimeout(idle, 0)); } catch { idle(); }
  }
  scheduleRoadGraphIdle();

  /**
   * Zoom of the map page that embeds this twin (same-origin). Returns:
   *   undefined — no map parent (standalone twin / gallery embed): stay active
   *   null      — map parent present but no zoom telemetry yet: hold inert
   *   number    — live map zoom
   */
  function parentMapZoom() {
    try {
      const win = typeof window !== 'undefined' ? window : null;
      if (!win || win === win.parent) return undefined;
      const probe = win.parent.__mapProbe;
      if (!probe || typeof probe !== 'object') return undefined;
      const z = Number(probe.mapZoom ?? probe.view?.z ?? probe.scrub?.zoom);
      return Number.isFinite(z) ? z : null;
    } catch {
      return undefined; // cross-origin parent: keep the layer active
    }
  }

  /** True only in the settled site band (parent z >= OPS_MIN_ZOOM). */
  function opsActive() {
    if (disposed) return false;
    if (explicitActive !== null) return explicitActive;
    try { if (typeof isActive === 'function' && !isActive()) return false; } catch { /* gate is best-effort */ }
    const z = parentMapZoom();
    if (z === undefined) return true;
    if (z === null) return false;
    return z >= OPS_MIN_ZOOM;
  }

  /** Hide/show once per crossing; repeat frames below the band cost nothing. */
  function gate() {
    if (opsActive()) {
      if (opsSuspended) {
        opsSuspended = false;
        layer.hidden = false;
        lastPos.clear();
      }
      return true;
    }
    if (!opsSuspended) {
      opsSuspended = true;
      layer.hidden = true;
      lastPos.clear();
    }
    return false;
  }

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
    if (!opsActive()) return crewStates;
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
    // Owner gate: below the site band the twin's ops layer is inert — no
    // projections, no crew route walk, no DOM writes.
    if (!gate()) return false;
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
    const visibleWo = [...woMarkerEls.values()].filter((node) => !node.hidden).length;
    return {
      facilities: facilities.length,
      workOrders: woMarkerEls.size,
      crews: crewEls.size,
      visibleFacilities: facilities.length,
      visibleWorkOrders: visibleWo,
      visibleCrews: crewEls.size,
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
    /** Force the site gate (true/false) or hand control back to the parent map (null). */
    setActive(next) {
      explicitActive = next === null || next === undefined ? null : !!next;
      update();
      return opsActive();
    },
    facilities,
    dispose,
  };
}
