/* src/ring2/sim/incidents.js — MODELED incidents derived from the sim field.
 *
 * Incidents are ASSET-CENTRIC: the seeded subsidence field is sampled at every
 * real building / tank / structure record in the asset registry. A registry
 * asset whose modelled depth crosses a threshold becomes an incident at its
 * ACTUAL coordinates — never a synthetic peak out in the desert. This is the
 * owner rule "red must realistically mean incident": the ring the scene paints
 * sits on a real part, and the panel names that part.
 *
 * Honesty contract:
 *  - Everything here is MODELED scenario output. No survey, no live feed.
 *  - Pure data: no Date, no Math.random, fixed iteration / sort order. The
 *    same field + same assets are `assert.deepEqual` identical.
 *
 * [plan:2026-10-13_233337-ops3d-twin-work.md#phase-04]
 */
import { sampleSubsidence } from './subsidence.js';

/** Binding thresholds for incident derivation (metres). */
export const SIM_INCIDENT_THRESHOLDS = Object.freeze({
  watchM: 0.1,
  criticalM: 0.5,
  matchRadiusM: 400,
  minSeparationM: 250,
  maxIncidents: 5,
});

/** Registry classes that can own an incident (roads/paving/zones cannot). */
export const INCIDENT_ASSET_CLASSES = Object.freeze(['building', 'tank', 'structure']);

const round4 = (v) => Math.round(Number(v) * 1e4) / 1e4;

/** Accept a plain list or a registry object ({ list }). */
export function incidentAssets(assets) {
  if (Array.isArray(assets)) return assets;
  if (Array.isArray(assets?.list)) return assets.list;
  return [];
}

/** Real-world [x, z] for a registry record; bounds centre as a fallback. */
function anchorOf(record) {
  const x = Number(record?.x);
  const z = Number(record?.z);
  if (Number.isFinite(x) && Number.isFinite(z)) return { x, z };
  const b = record?.bounds;
  if (b && Number.isFinite(Number(b.minX)) && Number.isFinite(Number(b.minZ)) &&
      Number.isFinite(Number(b.maxX)) && Number.isFinite(Number(b.maxZ))) {
    return {
      x: (Number(b.minX) + Number(b.maxX)) / 2,
      z: (Number(b.minZ) + Number(b.maxZ)) / 2,
    };
  }
  return null;
}

/** 0 = work-order asset, 1 = human/catalog name, 2 = generated OSM label. */
function nameRank(record) {
  if (record?.wo !== undefined || record?.workOrder !== undefined) return 0;
  if (record?.nameSource && record.nameSource !== 'generated') return 1;
  const name = String(record?.name ?? '');
  return name && !/^Unnamed\b/i.test(name) ? 1 : 2;
}

/**
 * Derive deterministic modeled incidents for a field + asset registry.
 *
 * @param {object} field output of buildSubsidenceField()
 * @param {Array|{list: Array}} assets registry records
 * @returns {Array<object>} incidences, critical first then deepest first.
 */
export function deriveIncidents(field, assets) {
  const records = incidentAssets(assets);
  if (!field || !Array.isArray(field.samples) || !field.bounds || !records.length) return [];

  const candidates = [];
  const seenKeys = new Set();
  for (const record of records) {
    const cls = String(record?.cls ?? '').toLowerCase();
    if (!INCIDENT_ASSET_CLASSES.includes(cls)) continue;
    const key = record?.key;
    if (typeof key !== 'string' || !key || seenKeys.has(key)) continue;
    const anchor = anchorOf(record);
    if (!anchor) continue;
    const depthM = round4(sampleSubsidence(field, anchor.x, anchor.z));
    if (!(depthM >= SIM_INCIDENT_THRESHOLDS.watchM)) continue;
    seenKeys.add(key);
    candidates.push({
      assetKey: key,
      assetName: String(record.name ?? key),
      cls,
      x: round4(anchor.x),
      z: round4(anchor.z),
      depthM,
      nameRank: nameRank(record),
    });
  }

  // Deepest first; ties prefer work-order/named parts, then stable key order.
  candidates.sort((a, b) =>
    b.depthM - a.depthM ||
    a.nameRank - b.nameRank ||
    a.assetKey.localeCompare(b.assetKey));

  // Dedupe by asset (seen above) AND by distance: one incident per 250 m
  // cluster, so a tank farm row does not fill the whole incident list.
  const picked = [];
  for (const c of candidates) {
    if (picked.length >= SIM_INCIDENT_THRESHOLDS.maxIncidents) break;
    if (picked.some((p) =>
      Math.hypot(p.x - c.x, p.z - c.z) < SIM_INCIDENT_THRESHOLDS.minSeparationM)) continue;
    picked.push(c);
  }

  // Final order is the operator order: critical before watch, then depth.
  picked.sort((a, b) =>
    severityRank(a.depthM) - severityRank(b.depthM) ||
    b.depthM - a.depthM ||
    a.nameRank - b.nameRank ||
    a.assetKey.localeCompare(b.assetKey));

  return picked.map((c, i) => ({
    id: `SIM-INC-${String(i + 1).padStart(2, '0')}`,
    assetKey: c.assetKey,
    assetName: c.assetName,
    cls: c.cls,
    x: c.x,
    z: c.z,
    depthM: c.depthM,
    severity: severityOf(c.depthM),
  }));
}

/** 0 for critical, 1 for watch — used only for deterministic ordering. */
function severityRank(depthM) {
  return depthM >= SIM_INCIDENT_THRESHOLDS.criticalM ? 0 : 1;
}

/** critical >= 0.50 m, watch >= 0.10 m. */
export function severityOf(depthM) {
  return Number(depthM) >= SIM_INCIDENT_THRESHOLDS.criticalM ? 'critical' : 'watch';
}

/**
 * Scenario roll-up for the HUD summary line.
 *
 * peakM is the deepest INCIDENT on a real asset (not the global field peak —
 * that stays in the field stats line).
 *
 * @returns {{total:number, critical:number, watch:number, assets:number, peakM:number}}
 */
export function summarizeIncidents(incidents, _field = null) {
  const list = Array.isArray(incidents) ? incidents : [];
  const keys = new Set();
  let critical = 0;
  let watch = 0;
  let peakM = 0;
  for (const inc of list) {
    if (!inc || typeof inc !== 'object') continue;
    const depthM = Number(inc.depthM);
    if (!Number.isFinite(depthM)) continue;
    if (inc.assetKey) keys.add(inc.assetKey);
    if (severityOf(depthM) === 'critical') critical += 1;
    else watch += 1;
    peakM = Math.max(peakM, depthM);
  }
  return {
    total: critical + watch,
    critical,
    watch,
    assets: keys.size,
    peakM: round4(peakM),
  };
}
