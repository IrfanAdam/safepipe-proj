/* src/ring2/sim/anchors.js — deterministic asset anchors for the modeled field.
 *
 * The owner's coherence rule: modeled heat must land on real facility
 * coordinates. Anchor candidates come only from WORK_ORDERS and OPS_MARKERS
 * keys, resolve through the registry, and must be building/tank/structure
 * records with finite coordinates. Selection is spaced so bowls spread over
 * the terminal instead of stacking on one tank row.
 *
 * Pure: no DOM, no three.js, no Date/random.
 *
 * [plan:2026-10-13_233337-ops3d-twin-work.md#phase-04]
 */
import { incidentAssets, INCIDENT_ASSET_CLASSES } from './incidents.js';
import { WORK_ORDERS } from '../time/work-orders.js';
import { OPS_MARKERS } from '../ops/markers.js';

export const SIM_ANCHOR_COUNT = 5;
export const SIM_ANCHOR_MIN = 4;
export const SIM_ANCHOR_SEPARATION_M = 300;

/** Registry keys that may anchor the model, in ops priority order. */
export function simAnchorKeys() {
  const keys = [];
  const seen = new Set();
  for (const marker of OPS_MARKERS) {
    if (!marker?.key || seen.has(marker.key)) continue;
    seen.add(marker.key);
    keys.push(marker.key);
  }
  for (const wo of WORK_ORDERS) {
    if (!wo?.assetKey || seen.has(wo.assetKey)) continue;
    seen.add(wo.assetKey);
    keys.push(wo.assetKey);
  }
  return keys;
}

/**
 * Choose 4-5 deterministic anchor records.
 * @param {Array|{list:Array}} assets registry records
 */
export function selectAnchorAssets(assets, {
  count = SIM_ANCHOR_COUNT,
  minSeparationM = SIM_ANCHOR_SEPARATION_M,
} = {}) {
  const list = incidentAssets(assets);
  if (!list.length) return [];
  const byKey = new Map();
  for (const record of list) {
    if (typeof record?.key === 'string' && !byKey.has(record.key)) byKey.set(record.key, record);
  }
  const candidates = [];
  for (const key of simAnchorKeys()) {
    const record = byKey.get(key);
    if (!record) continue;
    const cls = String(record.cls ?? '').toLowerCase();
    if (!INCIDENT_ASSET_CLASSES.includes(cls)) continue;
    if (!Number.isFinite(Number(record.x)) || !Number.isFinite(Number(record.z))) continue;
    candidates.push(record);
  }

  const picked = [];
  const has = (record) => picked.some((p) => p.key === record.key);
  for (const record of candidates) {
    if (picked.length >= count) break;
    if (has(record)) continue;
    const tooClose = picked.some((p) =>
      Math.hypot(Number(p.x) - Number(record.x), Number(p.z) - Number(record.z)) < minSeparationM);
    if (tooClose) continue;
    picked.push(record);
  }
  // Keep the 4-anchor floor even when spacing rejects otherwise valid keys.
  if (picked.length < SIM_ANCHOR_MIN) {
    const target = Math.max(SIM_ANCHOR_MIN, Math.min(count, SIM_ANCHOR_COUNT));
    for (const record of candidates) {
      if (picked.length >= target) break;
      if (!has(record)) picked.push(record);
    }
  }
  return picked.slice(0, count);
}
