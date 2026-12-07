// tests/ring2-sim-field-visible.test.js — Phase 04 field mesh: mounted, on/off, draped.
//
// The audit gate for "the modeled field must actually read in SIM mode":
//   A mount     — the layer is a real scene member with a named surface and
//                 named isobath sets, not an unattached group.
//   B on/off    — visible while sim time is active, hidden after stop, and
//                 hidden again on a rebuild while stopped.
//   C bounds    — the rendered object has non-zero X/Z extent and a real
//                 vertical relief (a zero-size or flat-only box is invisible).
//   D drape     — with `heightAt`, every surface vertex / isobath point sits
//                 exactly ground(x, z) + lift - depth * relief above terrain
//                 (the pre-fix mesh was a flat y≈9 m plane, buried under 41%
//                 of the DEM and floating 20-36 m over the tank farm flat).
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-04]
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { buildSubsidenceField } from '../src/ring2/sim/subsidence.js';
import { createSimState } from '../src/ring2/sim/sim-state.js';
import {
  buildSubsidenceFieldMesh,
  createSubsidenceFieldLayer,
  FIELD_MESH_LIFT_M,
  FIELD_MESH_RELIEF,
} from '../src/ring2/sim/field-mesh.js';

const field = (over = {}) => buildSubsidenceField({ seed: 'visible', preset: 'surge', ...over });

// Deterministic synthetic ground: a tilted plane plus a hill, so a wrong
// drape (flat plane, constant lift) can never coincidentally match.
const ground = (x, z) => -30 + 0.004 * x + 0.002 * z + 40 * Math.exp(-((x * x + z * z) / (2 * 4000 * 4000)));

const byName = (group, name) => group.getObjectByName(name);

describe('ring2 sim field mesh — mounted + on/off', () => {
  it('mounts into a scene as one named layer with a surface and isobaths', () => {
    const scene = new THREE.Scene();
    const state = createSimState({ seed: 'mount', preset: 'surge' });
    const layer = createSubsidenceFieldLayer({ field: field(), simState: state, heightAt: ground });
    scene.add(layer.object);

    assert.equal(scene.children.length, 1);
    assert.equal(scene.children[0], layer.object);
    assert.equal(layer.object.visible, false, 'born hidden while sim time is stopped');

    const mesh = layer.mesh;
    assert.ok(mesh, 'field mesh built');
    assert.equal(mesh.userData.kind, 'subsidence-field-mesh');
    assert.ok(byName(mesh, 'sim-field-surface'), 'surface mesh mounted');
    assert.ok(byName(mesh, 'sim-field-contour-minor'), 'minor isobaths mounted');
    assert.ok(byName(mesh, 'sim-field-contour-major'), 'index isobaths mounted');
    assert.equal(mesh.visible, false);
  });

  it('is visible while active and hidden after stop (layer + mesh)', () => {
    const scene = new THREE.Scene();
    const state = createSimState({ seed: 'onoff', preset: 'surge' });
    const layer = createSubsidenceFieldLayer({ field: field(), simState: state, heightAt: ground });
    scene.add(layer.object);

    state.start({ preset: 'surge' });
    assert.equal(layer.sync(), true);
    assert.equal(layer.object.visible, true);
    assert.equal(layer.mesh.visible, true);
    assert.equal(layer.mesh.getObjectByName('sim-field-surface').visible, true);

    state.stop();
    assert.equal(layer.sync(), false);
    assert.equal(layer.object.visible, false);
    assert.equal(layer.mesh.visible, false);

    // A rebuild while stopped must not paint: the new mesh is born synced.
    layer.setField(field({ preset: 'steady' }));
    assert.equal(layer.object.visible, false);
    assert.equal(layer.mesh.visible, false);

    // Restart paints again.
    state.start({ preset: 'steady' });
    assert.equal(layer.sync(), true);
    assert.equal(layer.mesh.visible, true);
  });

  it('has non-zero rendered bounds in every axis', () => {
    const scene = new THREE.Scene();
    const state = createSimState({ seed: 'bounds', preset: 'surge' });
    const layer = createSubsidenceFieldLayer({ field: field(), simState: state, heightAt: ground });
    scene.add(layer.object);
    scene.updateMatrixWorld(true);

    const box = new THREE.Box3().setFromObject(layer.mesh);
    assert.ok(Number.isFinite(box.min.x) && Number.isFinite(box.max.y));
    const size = new THREE.Vector3();
    box.getSize(size);
    assert.ok(size.x > 10_000, `x extent ${size.x} must span the field`);
    assert.ok(size.z > 10_000, `z extent ${size.z} must span the field`);
    assert.ok(size.y > 5, `y relief ${size.y} must be non-zero (drape + relief)`);
    assert.ok(box.max.y > box.min.y);
    assert.ok(layer.mesh.userData.vertices > 0);
    assert.ok(layer.mesh.userData.triangles > 0);
  });
});

describe('ring2 sim field mesh — terrain drape', () => {
  it('drapes every surface vertex on the ground + lift - depth relief', () => {
    const f = field();
    const mesh = buildSubsidenceFieldMesh(f, { heightAt: ground });
    assert.equal(mesh.userData.draped, true);

    const surface = byName(mesh, 'sim-field-surface');
    const pos = surface.geometry.getAttribute('position');
    const { nx, nz, minX, maxX, minZ, maxZ } = f.bounds;
    let checked = 0;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const ix = Math.round(((x - minX) / (maxX - minX)) * (nx - 1));
      const iz = Math.round(((z - minZ) / (maxZ - minZ)) * (nz - 1));
      const d = f.samples[iz * nx + ix];
      const want = ground(x, z) + FIELD_MESH_LIFT_M - d * FIELD_MESH_RELIEF;
      assert.ok(Math.abs(y - want) < 1e-3, `vertex ${i} y=${y} want ${want}`);
      assert.ok(y > ground(x, z), `vertex ${i} must sit above ground`);
      checked++;
    }
    assert.ok(checked > 100, `checked ${checked} surface vertices`);
  });

  it('drapes isobath points on the ground too', () => {
    const f = field();
    const mesh = buildSubsidenceFieldMesh(f, { heightAt: ground });
    const minor = byName(mesh, 'sim-field-contour-minor');
    assert.ok(minor, 'minor isobaths exist');
    const pos = minor.geometry.getAttribute('position');
    let onGround = 0;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      if (y - ground(x, z) > FIELD_MESH_LIFT_M - 3.2 && y - ground(x, z) < FIELD_MESH_LIFT_M + 1) onGround++;
    }
    assert.equal(onGround, pos.count, 'every isobath point rides the DEM, not a flat plane');
  });

  it('without heightAt the surface stays a flat plane (explicit opt-out)', () => {
    const mesh = buildSubsidenceFieldMesh(field());
    assert.equal(mesh.userData.draped, false);
    const pos = byName(mesh, 'sim-field-surface').geometry.getAttribute('position');
    let mn = Infinity;
    let mx = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      mn = Math.min(mn, pos.getY(i));
      mx = Math.max(mx, pos.getY(i));
    }
    assert.ok(mx - mn < 2.5, 'flat mode keeps the small modelled relief only');
  });
});
