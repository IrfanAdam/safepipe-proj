// src/map/ops-markers.js — map-side ops marker layer (Phase 05 Tasks 24/27/28).
//
// The country/hotspot map gets the same real anchors the twin carries:
//   - v1 facility markers (registry keys -> lat/lon)
//   - the 16 deterministic WO fixtures (their real asset anchors)
//   - three modelled crews (seeded station, heading, ping age)
//
// Crews are dots at the WO they last checked in from. There is deliberately no
// route line drawn between work orders — real crews do not walk straight
// station-to-station diagonals, so the map never implies one.
//
// Positions come from `map.project()` each move, so the layer follows pan,
// zoom and pitch without adding a style layer or touching the journey camera.
// Clicking anything opens a small readout; OPEN TWIN hands the selected key to
// the parent's existing openTwin() path (the URL then carries ?asset=&wo=).
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]

import '../ring2/ops/ops.css';
import { OPS_MARKERS, OPS_MARKER_TYPES, markerAnchors } from '../ring2/ops/markers.js';
import { WORK_ORDERS } from '../ring2/time/work-orders.js';
import { crewStateAt, CREWS, formatPingAge } from '../ring2/ops/crews.js';
import { worldToGeo } from '../ring2/site.js';
import { woStatusAtDay, woLabel } from '../ring2/ops/workorders.js';
import { readOpsState, writeOpsState } from '../ring2/ops/state.js';
import { opsSiteCamera } from './ops-camera.js';
import { ensureRoadGraph, assetSupplyBounds } from '../ring2/ops/road-graph.js';
import { Z_HANDOFF, OPS_MIN_ZOOM } from './scrolltrigger.js';
// Re-exported (never re-declared): scrolltrigger.js owns the gate value, the
// layer and its tests read it through this module.
export { OPS_MIN_ZOOM };

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

/**
 * Owner gate: ops markers/crews are settled-site instrumentation. Below the
 * site band the layer does no work at all — no DOM writes, no layout reads, no
 * crew route walk — so a country→site scroll is silent until the site view
 * settles at z≈13.17. `?ops=1` jumps straight to 13.17; the country journey
 * never crosses this line. The gate constant is owned by scrolltrigger.js
 * (imported above) — one source for every lane, never a local duplicate.
 */

/**
 * @param {object} opts
 * @param {object} opts.map maplibregl.Map
 * @param {object} opts.registry asset registry
 * @param {HTMLElement} [opts.container] defaults to #app
 * @param {boolean} [opts.focusSite] frame Sangachal at a marker-legible zoom
 * @param {(state:{asset:?string,wo:?string})=>void} [opts.onOpenTwin]
 * @param {(state:{asset:?string,wo:?string})=>void} [opts.onSelect]
 */
export function createMapOpsLayer({
  map,
  registry,
  container = null,
  focusSite = false,
  onOpenTwin = null,
  onSelect = null,
  // GESTURE RULE: marker layout is a settle job. The host passes its wheel
  // gesture predicate; while the fingers are scrolling this layer skips its
  // per-move projection (no forced layout, no DOM writes) and repaints once
  // on settle. Absent predicate = always paint (tests, static mounts).
  isGesturing = null,
} = {}) {
  if (!map || !registry?.byKey) throw new Error('createMapOpsLayer: map + registry required');
  const root = container ?? document.getElementById('app');
  if (!root) throw new Error('createMapOpsLayer: #app container missing');

  const layer = el('div', 'ops-map-layer');
  layer.setAttribute('data-testid', 'ops-map-layer');
  const markersEl = el('div', 'ops-map-markers');
  layer.appendChild(markersEl);
  root.appendChild(layer);

  // ---- readout ------------------------------------------------------------
  const readout = el('div', 'ops-map-readout');
  readout.setAttribute('data-testid', 'ops-map-readout');
  readout.hidden = true;
  const readoutHead = el('div', 'ops-map-readout__head');
  const readoutTitle = el('div', 'ops-map-readout__title', '—');
  const readoutClose = el('button', 'ops-map-readout__close', '✕');
  readoutClose.type = 'button';
  readoutClose.setAttribute('aria-label', 'Close ops readout');
  readoutHead.appendChild(readoutTitle);
  readoutHead.appendChild(readoutClose);
  const row = (label, testid) => {
    const line = el('div', 'ops-map-readout__row');
    line.appendChild(el('span', 'ops-map-readout__label', label));
    const value = el('span', 'ops-map-readout__value', '—');
    value.dataset.testid = testid;
    line.appendChild(value);
    readout.appendChild(line);
    return value;
  };
  readout.appendChild(readoutHead);
  const readName = row('FACILITY', 'ops-map-name');
  const readKey = row('KEY', 'ops-map-key');
  const readCoords = row('LAT/LON', 'ops-map-coords');
  const readWo = row('WORK ORDER', 'ops-map-wo');
  const readCrew = row('CREW', 'ops-map-crew');
  const note = el('div', 'ops-map-readout__note', 'FIXTURE / MODELED — no live telemetry, no real people.');
  readout.appendChild(note);
  const openBtn = el('button', 'ops-map-readout__open', 'OPEN TWIN →');
  openBtn.type = 'button';
  openBtn.dataset.testid = 'ops-map-open-twin';
  readout.appendChild(openBtn);
  root.appendChild(readout);

  const state = readOpsState();
  const facilityAnchors = markerAnchors(OPS_MARKERS, registry);
  const woAnchors = new Map();
  const facilityEls = new Map();
  const woEls = new Map();
  const crewEls = new Map();
  const crewStations = {};
  let current = null;
  let selected = { asset: state.asset, wo: state.wo };
  let crewStates = [];
  let disposed = false;
  let roadGraph = null;
  let supplyBounds = null;
  let siteCamera = null; // ops site fit (declared here: the gate reads it)
  try { supplyBounds = assetSupplyBounds([...woAnchors.values()]); } catch {}

  /* ROAD GRAPH DEFERRAL (perf): the OSM footpath/service graph (~vectors
   * JSON + build) only routes CREW MOTION, and crews exist only in the
   * settled ops view (z >= OPS_MIN_ZOOM). Loading it at mount put a vectors
   * fetch + graph build on the country-frame boot for a layer the camera
   * could not read. So: wait for the ops top gate, then fetch on an idle slot
   * AFTER the camera settles. Until it lands, crews hold their WO station
   * (crewPositionAt's no-graph path) — no errors, no invented diagonal. */
  let roadGraphRequested = false;
  let roadGraphHandle = 0;
  let settleRepaint = false; // a gesture skipped a repaint: paint on settle
  let paused = false;        // ops top-zoom gate: hidden + no crew tick
  let hostGateSet = false;   // the host (syncOpsLayerGate) owns `paused` once it calls setActive()
  function roadGraphAllowed() {
    if (disposed || paused) return false;
    if (siteCamera) return true; // ops site fit: the camera IS the site
    try {
      const z = +map.getZoom();
      return Number.isFinite(z) && z >= OPS_MIN_ZOOM;
    } catch { return false; }
  }
  function loadRoadGraphNow() {
    roadGraphHandle = 0;
    if (disposed || roadGraphRequested || roadGraph) return;
    if (!roadGraphAllowed()) return;
    roadGraphRequested = true;
    ensureRoadGraph()
      .then((g) => {
        if (disposed) return;
        roadGraph = g;
        try { update(); } catch { /* repaint is best-effort */ }
      })
      .catch(() => { roadGraphRequested = false; });
  }
  function scheduleRoadGraph() {
    if (disposed || roadGraphRequested || roadGraph) return;
    if (!roadGraphAllowed()) return;
    if (typeof requestIdleCallback === 'function') {
      try {
        roadGraphHandle = requestIdleCallback(loadRoadGraphNow, { timeout: 2500 });
        return;
      } catch { /* fall through to a timer */ }
    }
    roadGraphHandle = setTimeout(loadRoadGraphNow, 400);
  }
  /** Camera settled: the only place marker layout + the graph fetch run. */
  const onSettle = () => {
    try { scheduleRoadGraph(); } catch { /* scheduling is best-effort */ }
    if (settleRepaint) {
      settleRepaint = false;
      try { update(); } catch { /* settle repaint is best-effort */ }
    }
  };
  map.on('moveend', onSettle);
  map.on('zoomend', onSettle);
  scheduleRoadGraph(); // no-op unless the layer mounts already at the site

  /** True only while the layer is live. ONE gate, two drivers: once the host
   * installs its decision through setActive() (syncOpsLayerGate, driven by the
   * map's settled zoom) `paused` is the source; before that — a direct mount in
   * a test or a standalone embed — the live map zoom answers. */
  function opsActive() {
    if (disposed) return false;
    if (hostGateSet) return !paused;
    try {
      if (typeof map.getZoom !== 'function') return true; // camera unknown: stay live
      const z = Number(map.getZoom());
      return Number.isFinite(z) ? z >= OPS_MIN_ZOOM : true;
    } catch { return true; }
  }

  // ---- markers ------------------------------------------------------------
  for (const anchor of facilityAnchors) {
    const sig = OPS_MARKER_TYPES[anchor.type] ?? { shape: 'rect', angle: 45, spacing: 9 };
    const btn = el('button', 'ops-map-mark');
    btn.type = 'button';
    btn.dataset.testid = 'ops-map-marker';
    btn.dataset.key = anchor.key;
    btn.dataset.type = anchor.type;
    btn.title = `${sig.label ?? anchor.type.toUpperCase()} · ${anchor.label} · ${anchor.key}`;
    btn.setAttribute('aria-label', `${anchor.label} (${sig.label ?? anchor.type}) facility marker`);
    btn.style.setProperty('--hatch-angle', `${sig.angle}deg`);
    btn.style.setProperty('--hatch-gap', `${Math.max(4, sig.spacing / 2)}px`);
    btn.style.setProperty('--mark-shape', sig.shape === 'circle' ? '50%' : '2px');
    btn.appendChild(el('span', 'ops-mark__glyph', sig.short ?? sig.label ?? anchor.type));
    btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      select({ asset: anchor.key, wo: null }, { record: anchor.record, label: anchor.label });
    });
    markersEl.appendChild(btn);
    facilityEls.set(anchor.key, btn);
  }

  for (const crew of CREWS) {
    let anchors = [];
    try {
      anchors = crew.route.map((id) => {
        const wo = WORK_ORDERS.find((w) => w.id === id);
        const record = wo ? registry.byKey.get(wo.assetKey) : null;
        if (!record) throw new Error(`unknown route asset for ${id}`);
        return { id, x: record.x, z: record.z, lat: record.lat, lon: record.lon, record, wo };
      });
    } catch {
      anchors = [];
    }
    crewStations[crew.id] = anchors;
    for (const anchor of anchors) {
      if (woAnchors.has(anchor.id)) continue;
      woAnchors.set(anchor.id, anchor);
      const btn = el('button', 'ops-map-mark ops-map-mark--wo');
      btn.type = 'button';
      btn.dataset.testid = 'ops-map-wo-marker';
      btn.dataset.wo = anchor.id;
      btn.dataset.asset = anchor.wo.assetKey;
      btn.title = woLabel(anchor.wo);
      // WO diamonds are scheduling records, not physical hotspots: they are
      // mounted (readout/list still resolve them) but never painted until the
      // work order is selected. `hidden` + display:none is the paint guard.
      btn.hidden = true;
      btn.style.pointerEvents = 'none';
      btn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        select({ asset: anchor.wo.assetKey, wo: anchor.id }, {
          record: anchor.record,
          label: anchor.record.name,
          wo: anchor.wo,
        });
      });
      markersEl.appendChild(btn);
      woEls.set(anchor.id, btn);
    }
  }

  for (const crew of CREWS) {
    const btn = el('button', 'ops-map-crew');
    btn.type = 'button';
    btn.dataset.testid = 'ops-map-crew-marker';
    btn.dataset.crew = crew.id;
    btn.title = `${crew.label} · FIXTURE/MODELED`;
    btn.appendChild(el('span', 'ops-map-crew__dot'));
    btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const crewState = crewStates.find((c) => c.id === crew.id) ?? null;
      select({ asset: null, wo: null }, { crew: crewState, label: crew.label });
    });
    markersEl.appendChild(btn);
    crewEls.set(crew.id, btn);
  }

  /* ---- compact marker key (map hotspot legend) --------------------------
   * Lives inside the ops layer so the layer's own visibility gate hides it.
   * Short glyphs only (C/V/T); full names belong to the marker titles. The
   * red-arc note is honest: sector arcs are fixture health, never a live
   * incident feed. Pointer-events:none — it never steals a map gesture. */
  const mapLegend = el('div', 'ops-map-legend');
  mapLegend.setAttribute('data-testid', 'ops-map-legend');
  mapLegend.setAttribute('aria-hidden', 'true');
  mapLegend.appendChild(el('div', 'ops-map-legend__head', 'MARKER KEY'));
  const placedTypes = new Set(facilityAnchors.map((anchor) => anchor.type));
  for (const [type, sig] of Object.entries(OPS_MARKER_TYPES)) {
    if (!placedTypes.has(type)) continue;
    const row = el('div', 'ops-map-legend__row');
    const swatch = el('span', 'ops-map-legend__swatch');
    swatch.dataset.type = type;
    swatch.style.setProperty('--hatch-angle', `${sig.angle}deg`);
    swatch.style.setProperty('--hatch-gap', `${Math.max(3, sig.spacing / 3)}px`);
    swatch.style.setProperty('--mark-shape', sig.shape === 'circle' ? '50%' : '2px');
    swatch.appendChild(el('span', 'ops-map-legend__glyph', sig.short ?? sig.label));
    row.appendChild(swatch);
    row.appendChild(el('span', 'ops-map-legend__label', sig.label));
    mapLegend.appendChild(row);
  }
  const crewLegend = el('div', 'ops-map-legend__row');
  crewLegend.appendChild(el('span', 'ops-map-legend__swatch ops-map-legend__swatch--crew'));
  crewLegend.appendChild(el('span', 'ops-map-legend__label', 'CREW MODELLED'));
  mapLegend.appendChild(crewLegend);
  const woLegend = el('div', 'ops-map-legend__row');
  woLegend.appendChild(el('span', 'ops-map-legend__swatch ops-map-legend__swatch--wo', '◇'));
  woLegend.appendChild(el('span', 'ops-map-legend__label', 'WO SELECTED'));
  mapLegend.appendChild(woLegend);
  mapLegend.appendChild(el('div', 'ops-map-legend__note',
    'RED SECTOR ARCS = FIXTURE HEALTH · NOT A LIVE INCIDENT'));
  layer.appendChild(mapLegend);

  // ---- projection / painting ---------------------------------------------
  // Layout reads are event-driven (map resize / focus fit), never per frame:
  // the rect is only needed to fit the site camera, not to project points.
  const rectCache = { width: 1, height: 1, left: 0, top: 0 };

  function readViewport() {
    const node = map.getContainer();
    const rect = node.getBoundingClientRect();
    rectCache.width = Math.max(1, Math.round(rect.width));
    rectCache.height = Math.max(1, Math.round(rect.height));
    rectCache.left = rect.left;
    rectCache.top = rect.top;
  }

  function project(lat, lon) {
    try {
      const p = map.project([lon, lat]);
      return { x: p.x, y: p.y, visible: true };
    } catch {
      return { x: 0, y: 0, visible: false };
    }
  }

  // Paint cache: a node is rewritten only when its projection actually moved
  // (or its visibility flipped). Panning still repaints; a still camera costs
  // zero style writes instead of ~23 per frame.
  const POS_EPSILON = 0.05;
  const lastPlacement = new Map();

  function place(node, lat, lon) {
    const p = project(lat, lon);
    const prev = lastPlacement.get(node);
    if (prev && Math.abs(prev.x - p.x) <= POS_EPSILON &&
        Math.abs(prev.y - p.y) <= POS_EPSILON && prev.visible === p.visible) {
      return p;
    }
    node.style.transform = `translate3d(${p.x.toFixed(2)}px, ${p.y.toFixed(2)}px, 0) translate(-50%, -50%)`;
    if (!prev || prev.visible !== p.visible) {
      node.style.opacity = p.visible ? '1' : '0';
      node.style.pointerEvents = p.visible ? 'auto' : 'none';
    }
    lastPlacement.set(node, p);
    return p;
  }

  // Crew states drive an OSM route walk per crew, so they are sampled on a
  // cadence (4 Hz) instead of every frame. Crew legs dwell 45 s — a 250 ms
  // sample is sub-pixel at site zoom, and the per-frame loop only re-places
  // the cached states.
  const CREW_REFRESH_MS = 250;
  let lastCrewRefreshAt = 0;

  function refreshCrews(now = Date.now(), force = false) {
    if (!opsActive()) return crewStates;
    if (!force && now >= lastCrewRefreshAt && now - lastCrewRefreshAt < CREW_REFRESH_MS) return crewStates;
    lastCrewRefreshAt = now;
    if (!supplyBounds) try { supplyBounds = assetSupplyBounds([...woAnchors.values()]); } catch {}
    const opts = roadGraph && supplyBounds ? { roadGraph, assetBounds: supplyBounds } : {};
    crewStates = CREWS.map((crew) => {
      const stations = crewStations[crew.id];
      if (!Array.isArray(stations) || stations.length === 0) return null;
      return crewStateAt(crew, stations, now, opts);
    }).filter(Boolean);
    for (const stateRow of crewStates) {
      const node = crewEls.get(stateRow.id);
      if (!node) continue;
      const stale = stateRow.stale ? 'true' : 'false';
      if (node.dataset.stale !== stale) node.dataset.stale = stale;
      const title = `${stateRow.label} · FIXTURE/MODELED · ${stateRow.status} · at ${stateRow.stationId} · ping ${formatPingAge(stateRow.pingAgeMs)} · ${stateRow.headingDeg.toFixed(0)}°`;
      if (node.title !== title) node.title = title;
    }
    return crewStates;
  }

  /** Crew dots follow the camera every active frame; only their state is
   * sampled on the cadence above. */
  function placeCrews() {
    for (const stateRow of crewStates) {
      const node = crewEls.get(stateRow.id);
      if (!node) continue;
      const geo = worldToGeo(stateRow.x, stateRow.z);
      place(node, geo.lat, geo.lon);
    }
  }

  // WO status is day-fixed in this view, so it is computed once at mount.
  const woStatus = new Map();
  for (const [id, anchor] of woAnchors) woStatus.set(id, woStatusAtDay(anchor.wo, 30));
  const UNSET = Symbol('unset');
  let lastAssetSelected = UNSET;

  function update() {
    if (disposed) return false;
    if (!opsActive()) {
      if (!layer.hidden) { layer.hidden = true; lastPlacement.clear(); }
      return false;
    }
    if (layer.hidden) { layer.hidden = false; lastPlacement.clear(); }
    for (const anchor of facilityAnchors) {
      const node = facilityEls.get(anchor.key);
      if (node) place(node, anchor.lat, anchor.lon);
    }
    for (const [id, anchor] of woAnchors) {
      const node = woEls.get(id);
      if (!node) continue;
      const isSelected = selected.wo === id;
      const status = woStatus.get(id);
      if (node.dataset.status !== status) node.dataset.status = status;
      const sel = isSelected ? 'true' : 'false';
      if (node.dataset.selected !== sel) node.dataset.selected = sel;
      if (node.hidden !== !isSelected) {
        node.hidden = !isSelected;
        // A marker coming back from hidden must bypass the paint cache, or it
        // would keep the pointer-events:none it was hidden with.
        lastPlacement.delete(node);
        node.style.pointerEvents = isSelected ? 'auto' : 'none';
      }
      if (!isSelected) continue;
      // The selected diamond gets the real anchor every repaint; nothing else
      // is placed, so 16 scheduling records cannot read as 16 alerts.
      place(node, anchor.lat, anchor.lon);
    }
    refreshCrews(Date.now());
    placeCrews();
    if (lastAssetSelected !== selected.asset) {
      for (const [key, node] of facilityEls) {
        node.dataset.selected = key === selected.asset ? 'true' : 'false';
      }
      lastAssetSelected = selected.asset;
    }
    return true;
  }

  /**
   * Task 24 site view: frame Sangachal with every real anchor inside the
   * viewport. This is opt-in (`?ops=1`) — the country journey boot keeps its
   * own camera, and the map's handoff is suspended by the caller in this
   * mode so the markers stay inspectable instead of diving into the twin.
   */
  function focusSiteView() {
    if (disposed) return null;
    readViewport();
    const points = [
      ...facilityAnchors.map((a) => ({ lat: a.lat, lon: a.lon })),
      ...[...woAnchors.values()].map((a) => ({ lat: a.lat, lon: a.lon })),
    ];
    siteCamera = opsSiteCamera({
      points,
      width: rectCache.width,
      height: rectCache.height,
    });
    try {
      map.jumpTo({
        center: [siteCamera.center.lon, siteCamera.center.lat],
        zoom: siteCamera.zoom,
        pitch: 0,
        bearing: 0,
      });
    } catch { /* the fit is best-effort; the layer still mounts */ }
    update();
    // The fit IS the site: crews are legible now, so the road graph may load
    // (idle-scheduled — the jump itself must not wait on a fetch).
    try { scheduleRoadGraph(); } catch { /* scheduling is best-effort */ }
    return siteCamera;
  }

  // ---- selection / readout ------------------------------------------------
  function select(next, detail = {}) {
    selected = { asset: next?.asset ?? null, wo: next?.wo ?? null };
    writeOpsState(selected);
    update();
    current = {
      asset: selected.asset,
      wo: selected.wo,
      record: detail.record ?? (selected.asset ? registry.byKey.get(selected.asset) : null),
      crew: detail.crew ?? null,
      label: detail.label ?? null,
      woFixture: detail.wo ?? (selected.wo ? WORK_ORDERS.find((w) => w.id === selected.wo) : null),
    };
    paintReadout();
    try { onSelect?.({ ...selected }); } catch { /* selection is best-effort */ }
    return current;
  }

  function paintReadout() {
    if (!current || (!current.asset && !current.crew)) {
      readout.hidden = true;
      return;
    }
    readout.hidden = false;
    const record = current.record;
    readoutTitle.textContent = current.crew
      ? `${current.label ?? 'CREW'} — FIXTURE/MODELED`
      : (record?.name ?? current.label ?? current.asset ?? '—');
    readName.textContent = record ? `${String(record.cls).toUpperCase()} · ${String(record.kind).replace(/_/g, ' ')}` : '—';
    readKey.textContent = record?.key ?? current.asset ?? '—';
    readCoords.textContent = record && Number.isFinite(record.lat)
      ? `${record.lat.toFixed(6)}, ${record.lon.toFixed(6)}`
      : '—';
    const wo = current.woFixture;
    readWo.textContent = wo ? `${wo.id} · ${wo.title} (${woStatusAtDay(wo, 30).toUpperCase()})` : '—';
    const crew = current.crew;
    readCrew.textContent = crew
      ? `${crew.label} · ${String(crew.status).toUpperCase()} · at ${crew.stationId ?? '—'} · ping ${formatPingAge(crew.pingAgeMs)} · hdg ${Math.round(crew.headingDeg)}°`
      : '—';
    openBtn.disabled = !current.asset;
    openBtn.style.opacity = current.asset ? '1' : '0.4';
  }

  function onOpenClick() {
    if (!current?.asset) return;
    const payload = { asset: current.asset, wo: current.wo };
    writeOpsState(payload);
    try { onOpenTwin?.(payload); } catch { /* open is parent-owned */ }
  }

  function onCloseClick() {
    readout.hidden = true;
  }

  openBtn.addEventListener('click', onOpenClick);
  readoutClose.addEventListener('click', onCloseClick);

  // BATCHING (bb16b5c): MapLibre emits 'move' + 'zoom' on every gesture frame;
  // coalesce them into ONE scheduled pass per frame instead of repainting
  // twice. GESTURE RULE (a4a6a9c): while the wheel owns the camera no marker
  // layout runs at all — one repaint lands on settle.
  let framePending = false;
  let frameHandle = 0;
  function scheduleUpdate() {
    if (framePending || disposed) return;
    framePending = true;
    const run = () => {
      framePending = false;
      frameHandle = 0;
      try { update(); } catch { /* move repaint is best-effort */ }
    };
    if (typeof requestAnimationFrame === 'function') frameHandle = requestAnimationFrame(run);
    else run();
  }

  const onMove = () => {
    try { if (typeof isGesturing === 'function' && isGesturing()) { settleRepaint = true; return; } } catch { /* predicate is best-effort */ }
    scheduleUpdate();
  };
  const onResize = () => {
    try { readViewport(); } catch { /* fit geometry is best-effort */ }
    onMove();
  };
  map.on('move', onMove);
  map.on('zoom', onMove);
  map.on('resize', onResize);
  const crewTick = () => {
    try {
      if (!opsActive()) return;
      if (typeof isGesturing === 'function' && isGesturing()) { settleRepaint = true; return; }
      update();
    } catch { /* crew tick never breaks the map */ }
  };
  let timer = setInterval(crewTick, 1000);

  update();

  /** OPS TOP-ZOOM GATE: pause = hide every ops DOM node + stop the crew tick
   * (and the marker writes); resume = show + repaint immediately. The layer
   * stays mounted so selection/state survive a zoom-out/zoom-in. */
  function setActive(on) {
    if (disposed) return false;
    hostGateSet = true;
    const next = !!on;
    if (next === !paused) return next;
    paused = !next;
    try { lastPlacement.clear(); } catch { /* paint cache reset is best-effort */ }
    if (paused) {
      try { clearInterval(timer); } catch { /* timer teardown is best-effort */ }
      timer = 0;
      try { layer.hidden = true; } catch { /* cosmetic */ }
      try { readout.hidden = true; } catch { /* cosmetic */ }
    } else {
      try { layer.hidden = false; } catch { /* cosmetic */ }
      if (!timer) timer = setInterval(crewTick, 1000);
      try { update(); } catch { /* resume repaint is best-effort */ }
      try { scheduleRoadGraph(); } catch { /* graph scheduling is best-effort */ }
    }
    return next;
  }

  if (focusSite) focusSiteView();

  function stats() {
    const visible = (nodes) => [...nodes.values()].filter((node) => !node.hidden).length;
    return {
      facilities: facilityEls.size,
      workOrders: woEls.size,
      crews: crewEls.size,
      visibleFacilities: visible(facilityEls),
      visibleWorkOrders: visible(woEls),
      visibleCrews: visible(crewEls),
      selected: { ...selected },
      readout: !readout.hidden,
      active: opsActive(),
      siteCamera: siteCamera ? { ...siteCamera, center: { ...siteCamera.center } } : null,
      crewStates: crewStates.map((s) => ({
        id: s.id, x: +s.x.toFixed(1), z: +s.z.toFixed(1),
        headingDeg: +s.headingDeg.toFixed(1), pingAgeMs: s.pingAgeMs, stale: s.stale,
      })),
    };
  }

  function dispose() {
    disposed = true;
    clearInterval(timer);
    if (frameHandle && typeof cancelAnimationFrame === 'function') {
      try { cancelAnimationFrame(frameHandle); } catch { /* frame already gone */ }
    }
    map.off('move', onMove);
    map.off('zoom', onMove);
    map.off('resize', onResize);
    map.off('moveend', onSettle);
    map.off('zoomend', onSettle);
    if (roadGraphHandle) {
      try { cancelIdleCallback(roadGraphHandle); } catch { /* not an idle handle */ }
      try { clearTimeout(roadGraphHandle); } catch { /* not a timer */ }
      roadGraphHandle = 0;
    }
    layer.remove();
    readout.remove();
  }

  return {
    el: layer,
    readout,
    update,
    select,
    focusSiteView,
    siteCamera: () => siteCamera,
    setSelected(stateNext) {
      return select(stateNext ?? { asset: null, wo: null });
    },
    crewStates: () => crewStates,
    active: () => opsActive(),
    isActive: () => opsActive(),
    /** Ops top-zoom gate: hide the DOM + stop the crew tick, or resume.
     * Driven by syncOpsLayerGate() from the map's settled zoom. */
    setActive,
    stats,
    dispose,
  };
}
