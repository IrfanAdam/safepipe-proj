// tests/ring2-sim-mesh.test.js — Phase 04 MODELED subsidence field mesh.
//
// Gates:
//   A determinism: same seed + preset -> byte-identical vertices (positions,
//     colours, indices) and the same field digest.
//   B separation: steady / drawdown / surge paint different geometry.
//   C safety: every geometry attribute is finite; the mesh is labelled MODELED
//     with provenance.survey === false and carries no texture/imagery.
//   D visibility: the overlay is hidden until sim time is active, then shown,
//     then hidden again on stop — via isVisible() and the layer API.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-04]
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { buildSubsidenceField, fieldDigest } from '../src/ring2/sim/subsidence.js';
import { createSimState } from '../src/ring2/sim/sim-state.js';
import { PRESET_ORDER } from '../src/ring2/sim/presets.js';
import {
  buildSubsidenceFieldMesh,
  createSubsidenceFieldLayer,
  isVisible,
  applySubsidenceVisibility,
  fieldLevels,
  chooseLevelStep,
  contourSegments,
  FIELD_MESH_LABEL,
} from '../src/ring2/sim/field-mesh.js';

const buildField = (over = {}) => buildSubsidenceField({
  seed: 'phase04-mesh', preset: 'drawdown', ...over,
});

const positionArray = (child) => Array.from(child.geometry.getAttribute('position').array);

const allChildren = (group) => group.children.filter((c) => c.geometry);

describe('ring2 sim field mesh — determinism', () => {
  it('same field + options -> byte-identical vertices and colours', () => {
    const field = buildField();
    const a = buildSubsidenceFieldMesh(field, { palette: { warm: 0xf0a232, hot: 0xe31919 } });
    const b = buildSubsidenceFieldMesh(field, { palette: { warm: 0xf0a232, hot: 0xe31919 } });
    assert.equal(a.userData.fieldDigest, fieldDigest(field));
    assert.equal(a.userData.fieldDigest, b.userData.fieldDigest);
    assert.deepEqual(a.userData.levels, b.userData.levels);
    assert.ok(allChildren(a).length >= 2, 'surface + at least one isobath set');
    assert.equal(a.children.length, b.children.length);
    for (let i = 0; i < a.children.length; i++) {
      const ca = a.children[i];
      const cb = b.children[i];
      assert.equal(ca.name, cb.name);
      assert.deepEqual(positionArray(ca), positionArray(cb), `${ca.name} positions`);
      assert.deepEqual(
        Array.from(ca.geometry.getAttribute('color').array),
        Array.from(cb.geometry.getAttribute('color').array),
        `${ca.name} colours`,
      );
      assert.deepEqual(
        Array.from(ca.geometry.index?.array ?? []),
        Array.from(cb.geometry.index?.array ?? []),
        `${ca.name} indices`,
      );
    }
  });

  it('two independent fields from the same seed build identical meshes', () => {
    const a = buildSubsidenceFieldMesh(buildField());
    const b = buildSubsidenceFieldMesh(buildField());
    assert.deepEqual(
      a.children.map((c) => positionArray(c)),
      b.children.map((c) => positionArray(c)),
    );
  });

  it('contour extraction is order-stable and has no empty duplicate levels', () => {
    const field = buildField();
    const levels = fieldLevels(field, chooseLevelStep(field.stats.max));
    assert.ok(levels.length >= 2 && levels.length <= 8);
    const first = contourSegments(field, levels);
    const second = contourSegments(field, levels);
    for (const L of levels) {
      assert.deepEqual(first.get(L), second.get(L));
      assert.ok(first.get(L).length > 0, `level ${L} produced isobaths`);
    }
  });
});

describe('ring2 sim field mesh — preset separation', () => {
  it('steady, drawdown and surge produce different geometry', () => {
    const meshes = Object.fromEntries(
      PRESET_ORDER.map((preset) => [preset, buildSubsidenceFieldMesh(buildField({ preset }))]),
    );
    const digests = new Set(PRESET_ORDER.map((p) => meshes[p].userData.fieldDigest));
    assert.equal(digests.size, PRESET_ORDER.length);

    for (let i = 0; i < PRESET_ORDER.length; i++) {
      for (let j = i + 1; j < PRESET_ORDER.length; j++) {
        const a = meshes[PRESET_ORDER[i]];
        const b = meshes[PRESET_ORDER[j]];
        assert.notEqual(a.userData.fieldDigest, b.userData.fieldDigest);
        const pa = a.children.map(positionArray).flat();
        const pb = b.children.map(positionArray).flat();
        assert.notDeepEqual(pa, pb, `${PRESET_ORDER[i]} vs ${PRESET_ORDER[j]}`);
      }
    }
  });

  it('different seeds move the mesh', () => {
    const a = buildSubsidenceFieldMesh(buildField({ seed: 'alpha' }));
    const b = buildSubsidenceFieldMesh(buildField({ seed: 'beta' }));
    assert.notEqual(a.userData.fieldDigest, b.userData.fieldDigest);
    assert.notDeepEqual(a.children.map(positionArray), b.children.map(positionArray));
  });

  it('peak-depth presets produce denser/deeper isobaths', () => {
    const steady = buildSubsidenceFieldMesh(buildField({ preset: 'steady' }));
    const drawdown = buildSubsidenceFieldMesh(buildField({ preset: 'drawdown' }));
    assert.ok(drawdown.userData.levels.length > steady.userData.levels.length);
    assert.ok(drawdown.userData.levels[0] < drawdown.userData.levels.at(-1));
    assert.ok(steady.children.length >= 2);
  });
});

describe('ring2 sim field mesh — finite + honest', () => {
  it('every vertex, colour and index is finite', () => {
    for (const preset of PRESET_ORDER) {
      const mesh = buildSubsidenceFieldMesh(buildField({ preset }));
      let vertices = 0;
      for (const child of allChildren(mesh)) {
        for (const [name, attr] of Object.entries(child.geometry.attributes)) {
          for (const v of attr.array) {
            assert.ok(Number.isFinite(v), `${preset}/${child.name}/${name} has non-finite ${v}`);
          }
        }
        const index = child.geometry.index;
        if (index) {
          for (const v of index.array) {
            assert.ok(Number.isFinite(v) && v >= 0 && v < child.geometry.getAttribute('position').count,
              `${preset}/${child.name} bad index ${v}`);
          }
        }
        vertices += child.geometry.getAttribute('position').count;
      }
      assert.ok(vertices > 0);
      assert.equal(mesh.userData.vertices, vertices);
      assert.ok(mesh.userData.triangles > 0);
      const box = new THREE.Box3().setFromObject(mesh);
      assert.ok(Number.isFinite(box.min.x) && Number.isFinite(box.max.y));
    }
  });

  it('is stamped MODELED, not survey, with no imagery', () => {
    const mesh = buildSubsidenceFieldMesh(buildField());
    assert.equal(mesh.userData.kind, 'subsidence-field-mesh');
    assert.equal(mesh.userData.provenance.kind, 'modeled');
    assert.equal(mesh.userData.provenance.survey, false);
    assert.equal(mesh.userData.survey, false);
    assert.equal(mesh.userData.modeled, true);
    assert.match(FIELD_MESH_LABEL, /^MODELED/);
    assert.match(mesh.userData.label, /MODELED/);
    for (const child of allChildren(mesh)) {
      assert.ok(!child.material.map, `${child.name} must not carry imagery`);
      assert.ok(!child.material.alphaMap);
    }
  });

  it('rejects a missing/invalid field instead of drawing nothing silently', () => {
    assert.throws(() => buildSubsidenceFieldMesh(null), /field is required/);
    assert.throws(() => buildSubsidenceFieldMesh({ bounds: { nx: 1, nz: 1 }, samples: [] }), /grid/);
  });
});

describe('ring2 sim field mesh — visibility', () => {
  it('isVisible follows sim time only', () => {
    const state = createSimState({ seed: 'vis', preset: 'drawdown' });
    assert.equal(isVisible(state), false);
    assert.equal(isVisible(null), false);
    assert.equal(isVisible({ active: false }), false);
    assert.equal(isVisible({ active: true }), true);
    state.start();
    assert.equal(isVisible(state), true);
    state.stop();
    assert.equal(isVisible(state), false);
    assert.equal(isVisible({ active: true }, { enabled: false }), false);
  });

  it('a built mesh is hidden until synced with an active state', () => {
    const field = buildField();
    const state = createSimState({ seed: 'vis', preset: 'drawdown' });
    const mesh = buildSubsidenceFieldMesh(field);
    assert.equal(mesh.visible, false);

    assert.equal(applySubsidenceVisibility(mesh, state), false);
    state.start();
    assert.equal(applySubsidenceVisibility(mesh, state), true);
    assert.equal(mesh.visible, true);
    state.stop();
    assert.equal(applySubsidenceVisibility(mesh, state), false);
    assert.equal(mesh.visible, false);

    const active = buildSubsidenceFieldMesh(field, { simState: state });
    assert.equal(active.visible, false, 'still inactive at build time');
  });

  it('layer API mounts one group and tracks field + state', () => {
    const state = createSimState({ seed: 'layer', preset: 'steady' });
    const layer = createSubsidenceFieldLayer({ simState: state });
    assert.equal(layer.object.visible, false);
    assert.equal(layer.mesh, null);

    layer.setField(buildField({ preset: 'surge' }));
    assert.ok(layer.mesh);
    assert.equal(layer.object.children.length, 1);
    assert.equal(layer.object.visible, false);

    state.start({ preset: 'surge' });
    assert.equal(layer.sync(), true);
    assert.equal(layer.object.visible, true);
    assert.equal(layer.mesh.visible, true);

    layer.setEnabled(false);
    assert.equal(layer.sync(state), false);
    assert.equal(layer.object.visible, false);
    layer.setEnabled(true);
    assert.equal(layer.sync(), true);

    const prev = layer.mesh;
    layer.setField(buildField({ preset: 'drawdown' }));
    assert.notEqual(layer.mesh, prev);
    assert.equal(layer.object.children.length, 1);
    assert.equal(layer.mesh.visible, true);

    layer.dispose();
    assert.equal(layer.object.children.length, 0);
    assert.equal(layer.object.visible, false);
    assert.equal(layer.mesh, null);
    assert.equal(layer.setField(buildField()), null);
  });
});
