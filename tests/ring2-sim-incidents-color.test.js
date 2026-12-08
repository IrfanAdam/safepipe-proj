// tests/ring2-sim-incidents-color.test.js — red means CRITICAL, everywhere.
//
// Audit fix: the field surface used to normalize by per-field max, so steady
// (peak 0.14 m) painted full red while the legend promised red ≥0.50 m. The
// surface, isobaths and HUD preview now share the ABSOLUTE thresholds:
// amber below 0.50, red only at/above 0.50, major isobaths pale (never red).
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-04]
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { buildSubsidenceField } from '../src/ring2/sim/subsidence.js';
import { buildSubsidenceFieldMesh } from '../src/ring2/sim/field-mesh.js';
import { selectAnchorAssets } from '../src/ring2/sim/anchors.js';
import { SIM_INCIDENT_THRESHOLDS } from '../src/ring2/sim/incidents.js';

const assets = JSON.parse(
  readFileSync(new URL('../public/data/sangachal-assets.json', import.meta.url), 'utf8'),
).records;
const anchors = selectAnchorAssets(assets);

const PALETTE = { warm: 0xf0a232, hot: 0xe31919, pale: 0xffc86a };
const RED = new THREE.Color(PALETTE.hot);
const AMBER = new THREE.Color(PALETTE.warm);

const fieldFor = (preset) => buildSubsidenceField({ seed: 'sangachal-01', preset, anchors });
const meshFor = (preset) => buildSubsidenceFieldMesh(fieldFor(preset), { palette: PALETTE });
const surface = (mesh) => mesh.getObjectByName('sim-field-surface');
const sameColor = (r, g, b, c) =>
  Math.abs(r - c.r) < 1e-3 && Math.abs(g - c.g) < 1e-3 && Math.abs(b - c.b) < 1e-3;

function countVertexColors(mesh, field, target) {
  const attr = surface(mesh).geometry.getAttribute('color');
  const { nx, nz, minX, maxX, minZ, maxZ } = field.bounds;
  let hit = 0;
  for (let i = 0; i < attr.count; i++) {
    if (!sameColor(attr.getX(i), attr.getY(i), attr.getZ(i), target)) continue;
    hit += 1;
    const x = surface(mesh).geometry.getAttribute('position').getX(i);
    const z = surface(mesh).geometry.getAttribute('position').getZ(i);
    const ix = Math.round(((x - minX) / (maxX - minX)) * (nx - 1));
    const iz = Math.round(((z - minZ) / (maxZ - minZ)) * (nz - 1));
    const depth = field.samples[iz * nx + ix];
    if (sameColor(target.r, target.g, target.b, RED)) {
      assert.ok(depth >= SIM_INCIDENT_THRESHOLDS.criticalM - 1e-6,
        `red vertex at ${depth} m must be critical`);
    }
  }
  return hit;
}

describe('ring2 sim colour ramp — absolute critical threshold', () => {
  it('steady paints amber only: no red surface or red isobath vertices', () => {
    const field = fieldFor('steady');
    assert.ok(field.stats.max < SIM_INCIDENT_THRESHOLDS.criticalM);
    const mesh = meshFor('steady');
    assert.equal(countVertexColors(mesh, field, RED), 0, 'steady must not paint red');
    assert.ok(countVertexColors(mesh, field, AMBER) > 0, 'steady still paints amber');
  });

  it('drawdown paints red cores only at critical depth', () => {
    const field = fieldFor('drawdown');
    const mesh = meshFor('drawdown');
    assert.ok(countVertexColors(mesh, field, RED) > 0, 'drawdown has critical cores');
  });

  it('major isobaths are pale, never red; minor stay amber', () => {
    for (const preset of ['steady', 'drawdown']) {
      const mesh = meshFor(preset);
      const lineColor = (name) => {
        const line = mesh.getObjectByName(name);
        assert.ok(line, `${preset}: ${name} exists`);
        const attr = line.geometry.getAttribute('color');
        return [attr.getX(0), attr.getY(0), attr.getZ(0)];
      };
      const [mr, mg, mb] = lineColor('sim-field-contour-major');
      assert.ok(sameColor(mr, mg, mb, new THREE.Color(PALETTE.pale)), `${preset}: major must be pale`);
      assert.ok(!sameColor(mr, mg, mb, RED), `${preset}: major must not be red`);
      const [nr, ng, nb] = lineColor('sim-field-contour-minor');
      assert.ok(sameColor(nr, ng, nb, AMBER), `${preset}: minor amber`);
    }
  });
});
