// tests/ring2-sim-incidents-mount.test.js — mount wires anchors/incidents/UI.
//
// Verifies the integration contract: assets arrive lazily, the field is
// rebuilt ASSET-ANCHORED, api.incidents/api.summary become coherent (critical
// depth on real parts), the scene incident layer exists and follows sim
// visibility, and stopping clears incidents/summary while keeping the field.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-04]
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { FakeEl, installFakeDom } from './helpers/panel-fake-dom.mjs';

register('./css-stub-loader.mjs', import.meta.url);
installFakeDom();

const { mountSim, selectAnchorAssets } = await import('../src/ring2/sim/mount.js');

const assets = JSON.parse(
  readFileSync(new URL('../public/data/sangachal-assets.json', import.meta.url), 'utf8'),
).records;

test('mount derives anchored critical incidents once assets arrive', () => {
  const root = new FakeEl('div');
  const scene = new THREE.Scene();
  let registry = [];
  const api = mountSim(root, {
    getAssets: () => registry,
    scene,
    getAnchors: () => selectAnchorAssets(registry),
  });
  try {
    assert.ok(api.incidentLayer, 'scene incident layer mounted');
    assert.equal(api.incidentLayer.object.parent, scene);
    assert.equal(api.incidentLayer.object.visible, false);

    api.start('drawdown');
    // No registry yet: original no-anchor field, no incidents.
    assert.equal(api.field.anchored, undefined);
    assert.deepEqual(api.incidents, []);

    registry = assets; // registry finishes loading after mount
    api.start('drawdown');

    assert.equal(api.field.anchored, true);
    assert.equal(api.field.provenance.label, 'MODELED · ASSET-ANCHORED');
    assert.ok(api.anchors.length >= 4 && api.anchors.length <= 5);
    assert.ok(api.incidents.length >= 2);
    assert.ok(api.incidents.every((i) => i.severity === 'critical'));
    assert.equal(api.summary.total, api.incidents.length);
    assert.equal(api.summary.critical, api.incidents.length);
    assert.equal(api.summary.assets, api.incidents.length);
    assert.ok(api.summary.peakM >= 0.5);

    // Real asset coordinates, never invented peak coords.
    for (const inc of api.incidents) {
      const record = assets.find((a) => a.key === inc.assetKey);
      assert.ok(record, inc.assetKey);
      assert.equal(inc.x, record.x);
      assert.equal(inc.z, record.z);
      assert.equal(inc.assetName, record.name);
    }

    assert.equal(api.incidentLayer.object.visible, true);
    assert.equal(api.incidentLayer.markers.length, api.incidents.length);

    const fieldBeforeStop = api.field;
    api.stop();
    assert.deepEqual(api.incidents, []);
    assert.equal(api.summary, null);
    assert.equal(api.incidentLayer.object.visible, false);
    assert.equal(api.field, fieldBeforeStop, 'stopping keeps the built field');
  } finally {
    api.dispose();
  }
});

test('setAssets swaps the registry deterministically and stable-holds', () => {
  const root = new FakeEl('div');
  let registry = [];
  const api = mountSim(root, { getAssets: () => registry });
  try {
    api.start('drawdown');
    assert.deepEqual(api.incidents, []);

    const first = api.setAssets(assets);
    assert.ok(first.length >= 2);
    assert.equal(api.field.anchored, true);

    const fieldA = api.field;
    const incidentsA = api.incidents;
    // Same registry + same field identity -> no needless rebuild.
    api.setAssets(assets);
    assert.equal(api.field, fieldA);
    assert.deepEqual(api.incidents, incidentsA);
  } finally {
    api.dispose();
  }
});
