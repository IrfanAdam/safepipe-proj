// src/map/ops-markers.js — map-side ops marker layer (Phase 05 Tasks 24/27/28).
//
// The country/hotspot map gets the same real anchors the twin carries:
//   - v1 facility markers (registry keys -> lat/lon)
//   - the 16 deterministic WO fixtures (their real asset anchors)
//   - three modelled crews (seeded fixture positions, heading, ping age)
//   - modelled crew trails drawn on a 2D canvas above the MapLibre canvas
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
import { crewStateAt, routeGeometry, CREWS, formatPingAge } from '../ring2/ops/crews.js';
import { worldToGeo } from '../ring2/site.js';
import { woStatusAtDay, woLabel } from '../ring2/ops/workorders.js';
import { readOpsState, writeOpsState } from '../ring2/ops/state.js';
import { opsSiteCamera } from './ops-camera.js';

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

function token(node, name) {
  try {
    return getComputedStyle(node).getPropertyValue(name).trim();
  } catch {
    return '';
  }
}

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
} = {}) {
  if (!map || !registry?.byKey) throw new Error('createMapOpsLayer: map + registry required');
  const root = container ?? document.getElementById('app');
  if (!root) throw new Error('createMapOpsLayer: #app container missing');

  const layer = el('div', 'ops-map-layer');
  layer.setAttribute('data-testid', 'ops-map-layer');
  const canvas = el('canvas', 'ops-map-trails');
  canvas.setAttribute('aria-hidden', 'true');
  const markersEl = el('div', 'ops-map-markers');
  layer.appendChild(canvas);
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
  const geometries = {};
  let current = null;
  let selected = { asset: state.asset, wo: state.wo };
  let crewStates = [];
  let disposed = false;

  // ---- markers ------------------------------------------------------------
  for (const anchor of facilityAnchors) {
    const sig = OPS_MARKER_TYPES[anchor.type] ?? { shape: 'rect', angle: 45, spacing: 9 };
    const btn = el('button', 'ops-map-mark');
    btn.type = 'button';
    btn.dataset.testid = 'ops-map-marker';
    btn.dataset.key = anchor.key;
    btn.dataset.type = anchor.type;
    btn.title = `${anchor.label} · ${anchor.key}`;
    btn.style.setProperty('--hatch-angle', `${sig.angle}deg`);
    btn.style.setProperty('--hatch-gap', `${Math.max(4, sig.spacing / 2)}px`);
    btn.style.setProperty('--mark-shape', sig.shape === 'circle' ? '50%' : '2px');
    btn.appendChild(el('span', 'ops-mark__glyph', sig.label));
    btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      select({ asset: anchor.key, wo: null }, { record: anchor.record, label: anchor.label });
    });
    markersEl.appendChild(btn);
    facilityEls.set(anchor.key, btn);
  }

  for (const crew of CREWS) {
    let anchors;
    try {
      anchors = crew.route.map((id) => {
        const wo = WORK_ORDERS.find((w) => w.id === id);
        const record = wo ? registry.byKey.get(wo.assetKey) : null;
        if (!record) throw new Error(`unknown route asset for ${id}`);
        return { id, x: record.x, z: record.z, lat: record.lat, lon: record.lon, record, wo };
      });
      geometries[crew.id] = routeGeometry(anchors);
    } catch {
      geometries[crew.id] = null;
    }
    for (const anchor of anchors) {
      if (woAnchors.has(anchor.id)) continue;
      woAnchors.set(anchor.id, anchor);
      const btn = el('button', 'ops-map-mark ops-map-mark--wo');
      btn.type = 'button';
      btn.dataset.testid = 'ops-map-wo-marker';
      btn.dataset.wo = anchor.id;
      btn.dataset.asset = anchor.wo.assetKey;
      btn.title = woLabel(anchor.wo);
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

  // ---- projection / painting ---------------------------------------------
  const rectCache = { width: 1, height: 1, left: 0, top: 0 };
  let siteCamera = null;

  function readViewport() {
    const node = map.getContainer();
    const rect = node.getBoundingClientRect();
    rectCache.width = Math.max(1, Math.round(rect.width));
    rectCache.height = Math.max(1, Math.round(rect.height));
    rectCache.left = rect.left;
    rectCache.top = rect.top;
    if (canvas.width !== rectCache.width || canvas.height !== rectCache.height) {
      canvas.width = rectCache.width;
      canvas.height = rectCache.height;
      canvas.style.width = `${rectCache.width}px`;
      canvas.style.height = `${rectCache.height}px`;
    }
  }

  function project(lat, lon) {
    try {
      const p = map.project([lon, lat]);
      return { x: p.x, y: p.y, visible: true };
    } catch {
      return { x: 0, y: 0, visible: false };
    }
  }

  function place(node, lat, lon) {
    const p = project(lat, lon);
    node.style.transform = `translate3d(${p.x.toFixed(2)}px, ${p.y.toFixed(2)}px, 0) translate(-50%, -50%)`;
    node.style.opacity = p.visible ? '1' : '0';
    node.style.pointerEvents = p.visible ? 'auto' : 'none';
  }

  function refreshCrews(now = Date.now()) {
    crewStates = CREWS.map((crew) => {
      const geometry = geometries[crew.id];
      if (!geometry) return null;
      return crewStateAt(crew, geometry, now);
    }).filter(Boolean);
    for (const stateRow of crewStates) {
      const node = crewEls.get(stateRow.id);
      if (!node) continue;
      node.dataset.stale = stateRow.stale ? 'true' : 'false';
      const geo = worldToGeo(stateRow.x, stateRow.z);
      place(node, geo.lat, geo.lon);
      node.title = `${stateRow.label} · FIXTURE/MODELED · ${stateRow.status} · ping ${formatPingAge(stateRow.pingAgeMs)} · ${stateRow.headingDeg.toFixed(0)}°`;
    }
    return crewStates;
  }

  function drawTrails() {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, rectCache.width, rectCache.height);
    const ink = token(layer, '--ops-amber-watch') || token(layer, '--ops-amber');
    if (!ink) return;
    const casing = token(layer, '--ops-panel-deep');
    for (const crew of CREWS) {
      const geometry = geometries[crew.id];
      if (!geometry) continue;
      ctx.beginPath();
      geometry.anchors.forEach((anchor, i) => {
        const p = project(anchor.lat, anchor.lon);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      // Two-pass stroke: a dark casing under the amber keeps the route legible
      // over bright sand / water instead of vanishing into the imagery.
      if (casing) {
        ctx.strokeStyle = casing;
        ctx.globalAlpha = 0.55;
        ctx.lineWidth = 3.5;
        ctx.setLineDash([]);
        ctx.stroke();
      }
      ctx.strokeStyle = ink;
      ctx.globalAlpha = crew.id === 'crew-c' ? 0.55 : 0.9;
      ctx.lineWidth = 1.5;
      ctx.setLineDash(crew.id === 'crew-c' ? [3, 5] : []);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.setLineDash([]);
  }

  function update() {
    if (disposed) return false;
    readViewport();
    for (const anchor of facilityAnchors) {
      const node = facilityEls.get(anchor.key);
      if (node) place(node, anchor.lat, anchor.lon);
    }
    for (const [id, anchor] of woAnchors) {
      const node = woEls.get(id);
      if (!node) continue;
      node.dataset.status = woStatusAtDay(anchor.wo, 30);
      node.dataset.selected = selected.wo === id ? 'true' : 'false';
      place(node, anchor.lat, anchor.lon);
    }
    refreshCrews();
    for (const [key, node] of facilityEls) {
      node.dataset.selected = key === selected.asset ? 'true' : 'false';
    }
    drawTrails();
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
    return siteCamera;
  }

  // ---- selection / readout ------------------------------------------------
  function select(next, detail = {}) {
    selected = { asset: next?.asset ?? null, wo: next?.wo ?? null };
    writeOpsState(selected);
    for (const [key, node] of facilityEls) node.dataset.selected = key === selected.asset ? 'true' : 'false';
    for (const [id, node] of woEls) node.dataset.selected = id === selected.wo ? 'true' : 'false';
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
      ? `${crew.label} · ${String(crew.status).toUpperCase()} · ping ${formatPingAge(crew.pingAgeMs)} · hdg ${Math.round(crew.headingDeg)}°`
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

  const onMove = () => {
    try { update(); } catch { /* move repaint is best-effort */ }
  };
  map.on('move', onMove);
  map.on('zoom', onMove);
  map.on('resize', onMove);
  const timer = setInterval(() => {
    try { update(); } catch { /* crew tick never breaks the map */ }
  }, 1000);

  update();

  if (focusSite) focusSiteView();

  function stats() {
    return {
      facilities: facilityEls.size,
      workOrders: woEls.size,
      crews: crewEls.size,
      selected: { ...selected },
      readout: !readout.hidden,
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
    map.off('move', onMove);
    map.off('zoom', onMove);
    map.off('resize', onMove);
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
    stats,
    dispose,
  };
}
