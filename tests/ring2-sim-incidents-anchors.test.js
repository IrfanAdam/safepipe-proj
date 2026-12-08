// tests/ring2-sim-incidents-anchors.test.js — asset-anchored model gate.
//
// Owner correction: the seeded bowls used to fall randomly across the 28 km
// field while every registry asset clustered at the terminal, so the heat
// overlay read as unrelated to the plant. buildSubsidenceField({ anchors })
// now suppresses the random background bowls and puts preset-scaled bowls on
// real WORK_ORDERS / OPS_MARKERS assets. The no-anchor field must stay
// byte-identical (digests pinned below).
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-04]
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildSubsidenceField,
  fieldDigest,
  sampleSubsidence,
  FIELD_PROVENANCE_ANCHORED,
} from '../src/ring2/sim/subsidence.js';
import { selectAnchorAssets, simAnchorKeys } from '../src/ring2/sim/anchors.js';
import { deriveIncidents, summarizeIncidents, SIM_INCIDENT_THRESHOLDS } from '../src/ring2/sim/incidents.js';

const assets = JSON.parse(
  readFileSync(new URL('../public/data/sangachal-assets.json', import.meta.url), 'utf8'),
).records;

const anchors = selectAnchorAssets(assets);

/** Local maxima at >= threshold, with distance to the nearest anchor. */
function maxima(field, threshold) {
  const { nx, nz, minX, maxX, minZ, maxZ } = field.bounds;
  const s = field.samples;
  const out = [];
  for (let iz = 1; iz < nz - 1; iz++) {
    for (let ix = 1; ix < nx - 1; ix++) {
      const d = s[iz * nx + ix];
      if (d < threshold) continue;
      let peak = true;
      for (let dz = -1; dz <= 1 && peak; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dz) continue;
          if (s[(iz + dz) * nx + ix + dx] > d) { peak = false; break; }
        }
      }
      if (!peak) continue;
      const x = minX + ((maxX - minX) * ix) / (nx - 1);
      const z = minZ + ((maxZ - minZ) * iz) / (nz - 1);
      const nearest = Math.min(...field.anchors.map((a) => Math.hypot(a.x - x, a.z - z)));
      out.push({ x, z, depthM: d, nearestM: nearest });
    }
  }
  return out;
}

describe('ring2 sim anchors — selection', () => {
  it('resolves 4–5 real building/tank/structure keys from ops fixtures', () => {
    assert.ok(anchors.length >= 4 && anchors.length <= 5, `picked ${anchors.length}`);
    for (const a of anchors) {
      assert.ok(['building', 'tank', 'structure'].includes(a.cls), `${a.key} is ${a.cls}`);
      assert.ok(Number.isFinite(a.x) && Number.isFinite(a.z));
    }
    assert.equal(new Set(anchors.map((a) => a.key)).size, anchors.length);
  });

  it('lists ops-marker keys before work-order keys', () => {
    const keys = simAnchorKeys();
    assert.equal(keys[0], 't0:hall-scp-compressor');
    assert.ok(keys.includes('osm:tank:552000931'));
  });

  it('is deterministic for the same registry', () => {
    assert.deepEqual(selectAnchorAssets(assets), selectAnchorAssets(assets));
  });
});

describe('ring2 sim anchors — field coherence', () => {
  it('keeps the no-anchor field byte-identical (pinned digests)', () => {
    assert.equal(fieldDigest(buildSubsidenceField({ seed: 'sangachal-01', preset: 'steady' })), 'f7bd8aff');
    assert.equal(fieldDigest(buildSubsidenceField({ seed: 'sangachal-01', preset: 'drawdown' })), '0f6d343d');
    assert.equal(fieldDigest(buildSubsidenceField({ seed: 'sangachal-01', preset: 'surge' })), 'c9c5a9d7');
  });

  it('labels the anchored field MODELED · ASSET-ANCHORED, never survey', () => {
    const field = buildSubsidenceField({ seed: 'sangachal-01', preset: 'drawdown', anchors });
    assert.equal(field.anchored, true);
    assert.equal(field.provenance, FIELD_PROVENANCE_ANCHORED);
    assert.equal(field.provenance.label, 'MODELED · ASSET-ANCHORED');
    assert.equal(field.provenance.survey, false);
    assert.equal(field.anchors.length, anchors.length);
  });

  it('puts drawdown critical depth on the anchor assets themselves', () => {
    const field = buildSubsidenceField({ seed: 'sangachal-01', preset: 'drawdown', anchors });
    for (const a of field.anchors) {
      const depth = sampleSubsidence(field, a.x, a.z);
      assert.ok(depth >= SIM_INCIDENT_THRESHOLDS.criticalM, `${a.key} depth ${depth}`);
    }
    const incidents = deriveIncidents(field, assets);
    assert.ok(incidents.length >= 2);
    assert.ok(incidents.every((i) => i.severity === 'critical'));
  });

  it('keeps steady watch-only (no invented critical incident)', () => {
    const field = buildSubsidenceField({ seed: 'sangachal-01', preset: 'steady', anchors });
    const summary = summarizeIncidents(deriveIncidents(field, assets), field);
    assert.equal(summary.critical, 0);
    assert.ok(summary.watch > 0, 'steady still reports watch-level settlement');
  });

  it('keeps every critical local maximum within 600 m of an anchor', () => {
    for (const preset of ['drawdown', 'surge']) {
      const field = buildSubsidenceField({ seed: 'sangachal-01', preset, anchors });
      const red = maxima(field, SIM_INCIDENT_THRESHOLDS.criticalM);
      assert.ok(red.length > 0, `${preset}: no critical maximum`);
      for (const peak of red) {
        assert.ok(peak.nearestM < 600, `${preset}: red peak ${peak.depthM} m sits ${peak.nearestM} m from an anchor`);
      }
      const global = maxima(field, 0).sort((a, b) => b.depthM - a.depthM)[0];
      assert.ok(global.nearestM < 600, `${preset}: global peak sits ${global.nearestM} m from an anchor`);
    }
  });
});
