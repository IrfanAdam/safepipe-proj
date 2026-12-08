// tests/ring2-sim-incidents-layer.test.js — 3D incident rings + beacons.
//
// Gate: born hidden, visible only while sim is active, every ring sits on the
// incident's REAL asset coordinates draped on heightAt, critical carries the
// red token and an extra halo, watch stays amber, and no 3D labels are added.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-04]
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createSimState } from '../src/ring2/sim/sim-state.js';
import {
  createIncidentsLayer,
  incidentsPalette,
  INCIDENT_RING_LIFT_M,
} from '../src/ring2/sim/incidents-layer.js';

const ground = (x, z) => -30 + 0.004 * x + 0.002 * z;

const INCIDENTS = [
  {
    id: 'SIM-INC-01', assetKey: 't0:hall-scp-compressor', assetName: 'SCP compressor',
    x: 614.6, z: -105.5, depthM: 1.42, severity: 'critical',
  },
  {
    id: 'SIM-INC-02', assetKey: 't0:gas-train-1', assetName: 'Gas train 1',
    x: -950, z: 420, depthM: 0.22, severity: 'watch',
  },
];

const markers = (layer) => layer.object.children.filter((n) => n.name.startsWith('sim-incident-'));

describe('ring2 sim incidents layer', () => {
  it('is born hidden and shows only while sim time is active', () => {
    const scene = new THREE.Scene();
    const state = createSimState({ seed: 'layer', preset: 'drawdown' });
    const layer = createIncidentsLayer({ incidents: INCIDENTS, simState: state, heightAt: ground });
    scene.add(layer.object);

    assert.equal(layer.object.visible, false);
    assert.equal(markers(layer).length, 2);
    for (const m of markers(layer)) assert.equal(m.visible, false);

    state.start({ preset: 'drawdown' });
    assert.equal(layer.sync(state), true);
    assert.equal(layer.object.visible, true);
    for (const m of markers(layer)) assert.equal(m.visible, true);

    state.stop();
    assert.equal(layer.sync(state), false);
    assert.equal(layer.object.visible, false);
    layer.dispose();
  });

  it('drapes each marker on the incident asset coordinates', () => {
    const layer = createIncidentsLayer({ incidents: INCIDENTS, heightAt: ground });
    for (const incident of INCIDENTS) {
      const marker = layer.object.getObjectByName(`sim-incident-${incident.id}`);
      assert.ok(marker, incident.id);
      assert.equal(marker.position.x, incident.x);
      assert.equal(marker.position.z, incident.z);
      assert.ok(Math.abs(marker.position.y - (ground(incident.x, incident.z) + INCIDENT_RING_LIFT_M)) < 1e-6);
    }
    layer.dispose();
  });

  it('draws critical red with a halo and watch amber without one', () => {
    const palette = incidentsPalette({ critical: 0xff0000, watch: 0x00ff00 });
    const layer = createIncidentsLayer({ incidents: INCIDENTS, heightAt: ground, palette });
    const critical = layer.object.getObjectByName('sim-incident-SIM-INC-01');
    const watch = layer.object.getObjectByName('sim-incident-SIM-INC-02');

    const criticalRing = critical.getObjectByName('sim-incident-ring');
    assert.equal(criticalRing.material.color.getHex(), 0xff0000);
    assert.ok(critical.getObjectByName('sim-incident-halo'), 'critical halo');
    assert.ok(critical.getObjectByName('sim-incident-beacon'), 'critical beacon');
    assert.equal(critical.userData.severity, 'critical');

    const watchRing = watch.getObjectByName('sim-incident-ring');
    assert.equal(watchRing.material.color.getHex(), 0x00ff00);
    assert.equal(watch.getObjectByName('sim-incident-halo'), undefined);
    assert.equal(watch.userData.severity, 'watch');
    layer.dispose();
  });

  it('uses the ops token fallbacks headless and adds no 3D labels', () => {
    const layer = createIncidentsLayer({ incidents: INCIDENTS, heightAt: ground });
    const critical = layer.object.getObjectByName('sim-incident-SIM-INC-01');
    const watch = layer.object.getObjectByName('sim-incident-SIM-INC-02');
    assert.equal(critical.getObjectByName('sim-incident-ring').material.color.getHex(), 0xe31919);
    assert.equal(watch.getObjectByName('sim-incident-ring').material.color.getHex(), 0xf0a232);

    let sprites = 0;
    layer.object.traverse((node) => { if (node.isSprite) sprites += 1; });
    assert.equal(sprites, 0, 'HUD owns the names; the 3D layer has no labels');
    layer.dispose();
  });

  it('clears markers when incidents go away and on dispose', () => {
    const layer = createIncidentsLayer({ incidents: INCIDENTS, heightAt: ground });
    layer.setIncidents([]);
    assert.equal(markers(layer).length, 0);
    layer.setIncidents(INCIDENTS);
    assert.equal(markers(layer).length, 2);
    layer.dispose();
    assert.equal(markers(layer).length, 0);
  });
});
