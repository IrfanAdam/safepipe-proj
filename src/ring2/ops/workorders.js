// src/ring2/ops/workorders.js — spatial view of the deterministic WO fixtures.
//
// Task 27: every one of the 16 Phase 03 fixtures becomes a spatial marker at
// its REAL asset anchor (resolved through the Phase 02 registry), and each
// crew route becomes the ordered list of WO anchors it is scheduled to touch.
// Nothing here fabricates a work order or a position: the fixture list is the
// shipped one and the coordinates are registry x/z.
//
// The route list is STATIONS ONLY — the ops layer places crew dots at the WO
// they last reported from. No path/line geometry is derived from it: people do
// not walk perfect diagonals, so the UI never draws one.
//
// Status is derived from the fixture window (`openDay` / `dueDay` / `doneDay`)
// for map-side use; the twin reuses the time feed's own WO rows so both sides
// agree at a glance.
//
// Pure: no DOM, no three.js.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]

import { WORK_ORDERS, WORK_ORDER_META } from '../time/work-orders.js';

export const WO_FIXTURES = WORK_ORDERS;
export const WO_META = WORK_ORDER_META;

const byId = new Map(WORK_ORDERS.map((wo) => [wo.id, wo]));

/** Fixture row by id, or null. */
export function workOrderById(id) {
  return byId.get(id) ?? null;
}

/** Clock label from the fixture windows: open | due | done. */
export function woStatusAtDay(wo, day) {
  const d = Number.isFinite(Number(day)) ? Number(day) : 0;
  if (!wo) return 'open';
  if (d >= wo.doneDay) return 'done';
  if (d >= wo.dueDay) return 'due';
  return 'open';
}

/** 0..1 progress between open and done (clamped). */
export function woProgressAtDay(wo, day) {
  if (!wo) return 0;
  const d = Number.isFinite(Number(day)) ? Number(day) : 0;
  const span = Math.max(0.5, wo.doneDay - wo.openDay);
  return Math.max(0, Math.min(1, (d - wo.openDay) / span));
}

/**
 * Resolve every fixture against the registry. Throws on a missing key — a WO
 * that cannot be placed is a wiring bug, never a reason to guess.
 *
 * @param {object} registry buildRegistry() result
 * @returns {Array<{id,assetKey,x,z,lat,lon,record,wo}>}
 */
export function woAnchors(registry) {
  const byKey = registry?.byKey;
  if (!byKey || typeof byKey.get !== 'function') {
    throw new Error('woAnchors: registry.byKey required');
  }
  return WORK_ORDERS.map((wo) => {
    const record = byKey.get(wo.assetKey);
    if (!record) throw new Error(`woAnchors: unknown asset key "${wo.assetKey}" (${wo.id})`);
    return {
      id: wo.id,
      assetKey: wo.assetKey,
      x: record.x,
      z: record.z,
      lat: record.lat,
      lon: record.lon,
      record,
      wo,
    };
  });
}

/** Map from WO id -> resolved anchor. */
export function woAnchorMap(registry) {
  return new Map(woAnchors(registry).map((anchor) => [anchor.id, anchor]));
}

/**
 * A crew's route as resolved stations, in route order. Route ids that are not
 * fixtures throw (same honesty rule as woAnchors). Positions only — no legs,
 * segments or bearings are derived here.
 *
 * @param {object} registry
 * @param {string[]} routeIds
 * @returns {Array<object>} resolved anchors
 */
export function routeStations(registry, routeIds) {
  const map = woAnchorMap(registry);
  return (routeIds ?? []).map((id) => {
    const anchor = map.get(id);
    if (!anchor) throw new Error(`routeStations: unknown work-order id "${id}"`);
    return anchor;
  });
}

/** List rows at a given day (or the feed's own WO rows when supplied). */
export function woRows(day, feedRows = null) {
  if (Array.isArray(feedRows)) {
    return feedRows.map((row) => {
      const fixture = byId.get(row.id) ?? null;
      return {
        id: row.id,
        title: row.title,
        kind: row.kind,
        priority: row.priority,
        assetKey: row.assetKey,
        status: row.status === 'in_progress' ? 'due' : row.status,
        feedStatus: row.status,
        progress: Number(row.progress) || 0,
        fixture,
      };
    });
  }
  return WORK_ORDERS.map((wo) => ({
    id: wo.id,
    title: wo.title,
    kind: wo.kind,
    priority: wo.priority,
    assetKey: wo.assetKey,
    status: woStatusAtDay(wo, day),
    feedStatus: woStatusAtDay(wo, day),
    progress: woProgressAtDay(wo, day),
    fixture: wo,
  }));
}

/** Compact label for a WO row/marker tooltip. */
export function woLabel(wo) {
  if (!wo) return '—';
  return `${wo.id} · ${wo.title}`;
}

/** Census for probes/tests. */
export function woStats(registry) {
  const anchors = woAnchors(registry);
  return {
    count: anchors.length,
    source: WORK_ORDER_META.source,
    fixture: WORK_ORDER_META.label,
    assets: new Set(anchors.map((a) => a.assetKey)).size,
  };
}
