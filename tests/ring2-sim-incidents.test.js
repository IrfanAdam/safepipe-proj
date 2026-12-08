// tests/ring2-sim-incidents.test.js — pure MODELED incident derivation.
//
// Owner rule: incidents must land on real registry parts at their actual
// coordinates. These tests pin the asset-centric contract (sample the field at
// every building/tank/structure), determinism, severity thresholds, distance /
// asset dedupe, the 5-incident cap, named-asset tie-break, and the summary.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-04]
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SIM_INCIDENT_THRESHOLDS,
  deriveIncidents,
  summarizeIncidents,
  severityOf,
  incidentAssets,
} from '../src/ring2/sim/incidents.js';

const SIZE = 2000;
const N = 5;
const STEP = SIZE / (N - 1);

/** 5x5 field over 0..2000; rows are iz, cols are ix. */
function fieldWith(depths) {
  const samples = new Array(N * N).fill(0);
  for (const [ix, iz, value] of depths) samples[iz * N + ix] = value;
  return {
    kind: 'subsidence',
    bounds: { minX: 0, maxX: SIZE, minZ: 0, maxZ: SIZE, nx: N, nz: N },
    stats: { min: 0, max: Math.max(0, ...samples), mean: 0 },
    samples,
  };
}

const node = (ix, iz) => ({ x: ix * STEP, z: iz * STEP });

const asset = (key, ix, iz, over = {}) => ({
  key,
  cls: 'building',
  name: key,
  nameSource: 'generated',
  ...node(ix, iz),
  ...over,
});

describe('ring2 sim incidents — thresholds + severity', () => {
  it('pins the binding thresholds', () => {
    assert.deepEqual(SIM_INCIDENT_THRESHOLDS, {
      watchM: 0.1,
      criticalM: 0.5,
      matchRadiusM: 400,
      minSeparationM: 250,
      maxIncidents: 5,
    });
    assert.equal(Object.isFrozen(SIM_INCIDENT_THRESHOLDS), true);
  });

  it('maps depth to watch / critical at the boundaries', () => {
    assert.equal(severityOf(0.0999), 'watch');
    assert.equal(severityOf(0.1), 'watch');
    assert.equal(severityOf(0.4999), 'watch');
    assert.equal(severityOf(0.5), 'critical');
    assert.equal(severityOf(2), 'critical');
  });
});

describe('ring2 sim incidents — asset-centric derivation', () => {
  it('samples the field at real asset coordinates and names the asset', () => {
    const field = fieldWith([
      [0, 0, 0.8],
      [2, 2, 0.3],
      [4, 4, 0.04],
    ]);
    const assets = [
      asset('osm:building:1', 0, 0, { name: 'Pump hall', cls: 'building' }),
      asset('osm:tank:2', 2, 2, { name: 'Tank 12', cls: 'tank' }),
      asset('osm:building:3', 4, 4),
    ];
    const incidents = deriveIncidents(field, assets);
    assert.equal(incidents.length, 2);
    assert.equal(incidents[0].assetKey, 'osm:building:1');
    assert.equal(incidents[0].assetName, 'Pump hall');
    assert.equal(incidents[0].x, 0);
    assert.equal(incidents[0].z, 0);
    assert.equal(incidents[0].depthM, 0.8);
    assert.equal(incidents[0].severity, 'critical');
    assert.equal(incidents[0].id, 'SIM-INC-01');
    assert.equal(incidents[1].severity, 'watch');
    assert.equal(incidents[1].id, 'SIM-INC-02');
  });

  it('ignores non-building/tank/structure classes and out-of-field assets', () => {
    const field = fieldWith([[0, 0, 9]]);
    const incidents = deriveIncidents(field, [
      { key: 'osm:road:1', cls: 'road', name: 'Road', x: 0, z: 0 },
      { key: 'zone:1', cls: 'zone', name: 'Zone', x: 0, z: 0 },
      asset('osm:building:far', 4, 4, { x: 99999, z: 99999 }),
    ]);
    assert.deepEqual(incidents, []);
  });

  it('accepts a registry object as well as a plain list', () => {
    const field = fieldWith([[0, 0, 0.7]]);
    const list = [asset('a', 0, 0)];
    assert.deepEqual(incidentAssets({ list }), list);
    assert.equal(deriveIncidents(field, { list }).length, 1);
  });

  it('is deterministic — same field + assets deep-equal', () => {
    const field = fieldWith([[0, 0, 1.2], [2, 2, 0.4], [4, 0, 0.3]]);
    const assets = [
      asset('c', 4, 0),
      asset('b', 2, 2, { name: 'Named B', nameSource: 'catalog' }),
      asset('a', 0, 0),
    ];
    assert.deepEqual(deriveIncidents(field, assets), deriveIncidents(field, assets));
  });

  it('dedupes by distance (one incident per 250 m cluster)', () => {
    const field = fieldWith([[0, 0, 0.9]]);
    const incidents = deriveIncidents(field, [
      asset('osm:building:a', 0, 0),
      asset('osm:building:b', 0, 0, { x: 120, z: 0 }),
    ]);
    assert.equal(incidents.length, 1);
    assert.equal(incidents[0].assetKey, 'osm:building:a');
  });

  it('dedupes duplicate asset records', () => {
    const field = fieldWith([[0, 0, 0.9]]);
    const a = asset('osm:building:a', 0, 0);
    assert.equal(deriveIncidents(field, [a, { ...a }]).length, 1);
  });

  it('caps at five incidents', () => {
    const field = fieldWith([
      [0, 0, 1.1], [1, 0, 1.0], [2, 0, 0.9], [3, 0, 0.8], [4, 0, 0.7], [0, 2, 0.6],
    ]);
    const assets = [
      asset('a', 0, 0), asset('b', 1, 0), asset('c', 2, 0),
      asset('d', 3, 0), asset('e', 4, 0), asset('f', 0, 2),
    ];
    const incidents = deriveIncidents(field, assets);
    assert.equal(incidents.length, SIM_INCIDENT_THRESHOLDS.maxIncidents);
    assert.deepEqual(incidents.map((i) => i.id), ['SIM-INC-01', 'SIM-INC-02', 'SIM-INC-03', 'SIM-INC-04', 'SIM-INC-05']);
  });

  it('orders critical first, then depth', () => {
    const field = fieldWith([[0, 0, 0.2], [2, 0, 0.9], [4, 0, 0.3]]);
    const incidents = deriveIncidents(field, [
      asset('a', 0, 0), asset('b', 2, 0), asset('c', 4, 0),
    ]);
    assert.deepEqual(incidents.map((i) => i.assetKey), ['b', 'c', 'a']);
    assert.deepEqual(incidents.map((i) => i.severity), ['critical', 'watch', 'watch']);
  });

  it('prefers named assets over generated labels on a depth tie', () => {
    const field = fieldWith([[0, 0, 0.6], [4, 0, 0.6]]);
    const incidents = deriveIncidents(field, [
      asset('aaa-generated', 0, 0, { name: 'Unnamed building · OSM 1', nameSource: 'generated' }),
      asset('zzz-named', 4, 0, { name: 'Admin block', nameSource: 'catalog' }),
    ]);
    assert.equal(incidents[0].assetKey, 'zzz-named');
  });
});

describe('ring2 sim incidents — summary', () => {
  it('rolls up totals, unique assets and incident peak', () => {
    const field = fieldWith([[0, 0, 1.4], [2, 2, 0.6], [4, 4, 0.2]]);
    const incidents = deriveIncidents(field, [
      asset('a', 0, 0), asset('b', 2, 2), asset('c', 4, 4),
    ]);
    assert.deepEqual(summarizeIncidents(incidents, field), {
      total: 3,
      critical: 2,
      watch: 1,
      assets: 3,
      peakM: 1.4,
    });
  });

  it('is zeroed for no incidents and ignores junk entries', () => {
    const summary = summarizeIncidents([null, {}], null);
    assert.equal(summary.total, 0);
    assert.equal(summary.critical, 0);
    assert.equal(summary.watch, 0);
    assert.equal(summary.assets, 0);
    assert.equal(summary.peakM, 0);
  });
});
