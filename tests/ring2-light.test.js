// tests/ring2-light.test.js — lane-C light + air rig (Phase 01 realism).
//
// Pins the look decisions, not a screenshot: hemisphere fill scaled by the
// same GATE-3 tone grade as ambient/sun, PCFSoft shadows with a 3 km ortho
// box on a 2 k map, the sun's shadow-arming traversal (lit meshes cast,
// paving/road/terrain only receive, water never casts, Basic overlays stay
// untouched), the lifted authored ground bands, and the water material
// decision — MeshStandardMaterial is only legitimate while three keeps the
// per-vertex RGBA alpha feather, so that path is pinned against three's own
// shader chunk.
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-01]
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  AMBIENT_BASE, SUN_BASE, HEMI_BASE, HEMI_SKY_COL, HEMI_GROUND_COL,
  SUN_POS, SHADOW_MAP_SIZE, SHADOW_BOX_M, SHADOW_NEAR, SHADOW_FAR,
  SHADOW_BIAS, SHADOW_NORMAL_BIAS, SHADOW_ARM_MAX_FRAMES,
  WATER_ROUGHNESS, WATER_METALNESS,
  TONE_MAPPING, TONE_EXPOSURE,
  shadowRole, groundPlateAlpha,
} from '../src/ring2/overlays.js';

const srcOf = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const THREE_SRC = 'node_modules/three/src';

/* The sun that shipped before this slice: the new position must keep its
 * direction (only the distance to the shadow box changed). */
const OLD_SUN = [-35000, 52000, 22000];

test('rig: hemisphere fill joins a lowered ambient + sun, one grade law', () => {
  assert.equal(AMBIENT_BASE, 0.55, 'ambient floor dropped 0.85 -> 0.55 for shape');
  assert.equal(SUN_BASE, 1.35, 'sun dropped 1.5 -> 1.35');
  assert.equal(HEMI_BASE, 0.35, 'hemisphere fill base');
  assert.equal(HEMI_SKY_COL, 0xcfd6da);
  assert.equal(HEMI_GROUND_COL, 0x2a2622);
  // The hemisphere adds ungraded light, so ambient+hemi must still not blow
  // out: flat-sky total stays near the old 0.85 ambient.
  assert.ok(HEMI_BASE <= 0.45, 'hemisphere must stay a FILL, not a key');
  assert.ok(AMBIENT_BASE + HEMI_BASE <= 1.0, 'ambient + fill stays a floor');

  const src = srcOf('src/ring2/overlays.js');
  assert.match(src, /new THREE\.HemisphereLight\(HEMI_SKY_COL, HEMI_GROUND_COL, HEMI_BASE\)/);
  // Same grade law and clamps as before — all three lights ride it.
  assert.match(src, /Math\.min\(1\.1, Math\.max\(0\.5, n\)\)/);
  assert.match(src, /ambLight\.intensity = AMBIENT_BASE \* n/);
  assert.match(src, /hemiLight\.intensity = HEMI_BASE \* n/);
  assert.match(src, /takeSun\.intensity = SUN_BASE \* n/);
});

test('sun direction survives the move to a 3 km shadow box', () => {
  assert.deepEqual({ ...SUN_POS }, { x: -6000, y: 9000, z: 4000 });
  const dot = (a, b) => {
    const la = Math.hypot(...a), lb = Math.hypot(...b);
    return (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (la * lb);
  };
  const cos = dot([SUN_POS.x, SUN_POS.y, SUN_POS.z], OLD_SUN);
  assert.ok(cos > 0.999, `sun direction must hold (cos ${cos.toFixed(5)})`);
  assert.ok(SUN_POS.y > 0 && SUN_POS.x < 0 && SUN_POS.z > 0, 'same NW morning octant');
});

test('shadow rig: PCFSoft, 2 k map, +/-3 km ortho, tuned bias', () => {
  assert.equal(SHADOW_MAP_SIZE, 2048);
  assert.equal(SHADOW_BOX_M, 3000);
  assert.equal(SHADOW_NEAR, 1);
  assert.equal(SHADOW_FAR, 30000);
  assert.equal(SHADOW_BIAS, -0.0004);
  assert.equal(SHADOW_NORMAL_BIAS, 0.6);
  assert.ok(SHADOW_ARM_MAX_FRAMES > 0 && SHADOW_ARM_MAX_FRAMES <= 600, 'bounded arm wait');

  const src = srcOf('src/ring2/overlays.js');
  assert.match(src, /renderer\.shadowMap\.enabled = true/);
  assert.match(src, /renderer\.shadowMap\.type = THREE\.PCFSoftShadowMap/);
  assert.match(src, /takeSun\.castShadow = true/);
  assert.match(src, /takeSun\.shadow\.mapSize\.set\(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE\)/);
  assert.match(src, /sunShadowCam\.left = -SHADOW_BOX_M/);
  assert.match(src, /sunShadowCam\.right = SHADOW_BOX_M/);
  assert.match(src, /sunShadowCam\.top = SHADOW_BOX_M/);
  assert.match(src, /sunShadowCam\.bottom = -SHADOW_BOX_M/);
  assert.match(src, /sunShadowCam\.near = SHADOW_NEAR/);
  assert.match(src, /sunShadowCam\.far = SHADOW_FAR/);
  assert.match(src, /takeSun\.shadow\.bias = SHADOW_BIAS/);
  assert.match(src, /takeSun\.shadow\.normalBias = SHADOW_NORMAL_BIAS/);
});

test('shadowRole: lit casts, ground cover receives, water never casts', () => {
  // Unlit overlay / label / mask: out of the shadow pass entirely.
  assert.equal(shadowRole({ lit: false, kind: 'road' }), 'none');
  assert.equal(shadowRole({}), 'none');
  // Buildings, tanks, halls, racks: cast + receive.
  assert.equal(shadowRole({ lit: true, kind: 'industrial' }), 'both');
  assert.equal(shadowRole({ lit: true, kind: 'storage-tank' }), 'both');
  // Draped cover: receive only (no fake slabs under the plant).
  assert.equal(shadowRole({ lit: true, kind: 'paving' }), 'receive');
  assert.equal(shadowRole({ lit: true, kind: 'road' }), 'receive');
  assert.equal(shadowRole({ lit: true, kind: 'ground' }), 'receive');
  // Water: receives, never casts — even if someone tags it.
  assert.equal(shadowRole({ lit: true, isWater: true, kind: 'storage-tank' }), 'receive');
});

test('arming runs once from renderTwin, behind a flag, tolerant of mount order', () => {
  const src = srcOf('src/ring2/overlays.js');
  const arm = src.indexOf('function armShadows()');
  const paint = src.indexOf('function renderTwin(opts = {})');
  assert.ok(arm > 0 && paint > arm, 'armShadows lives before renderTwin');
  assert.match(src, /if \(shadowsArmed\) return false;/);
  assert.match(src, /if \(!shadowsArmed\) armShadows\(\);/);
  // Guarded call must precede the paint, not follow it.
  const body = src.slice(paint, paint + 260);
  assert.ok(body.indexOf('armShadows()') < body.indexOf('renderer.render(scene, camera)'),
    'shadows arm before the frame that uses them');
  // Waits for the async massing mount, bounded so a missing sidecar cannot
  // leave the rig dark forever.
  assert.match(src, /scene\.getObjectByName\('osm-massing'\)/);
  assert.match(src, /shadowArmFrames\+\+/);
  // The traversal only ADDS flags; a throw is caught (never breaks a frame).
  assert.match(src, /o\.receiveShadow = true;/);
  assert.match(src, /o\.castShadow = role === 'both';/);
  assert.match(src, /catch \{\s*return false;\s*\}/);
});

test('ground: authored low/high bands lifted, plate alpha is a plateau', () => {
  const src = srcOf('src/ring2/overlays.js');
  assert.match(src, /low: \[0x34, 0x3a, 0x3f\]/);
  assert.match(src, /high: \[0x7a, 0x7b, 0x72\]/);
  assert.match(src, /sea: \[0x23, 0x2f, 0x38\]/, 'sea key unchanged');
  assert.match(src, /const APPLY_DERIVED_GROUND = false;/, 'derivation stays held');
  // Plateau takeover alpha: OFF through the resting band, endpoints intact.
  assert.equal(groundPlateAlpha(0), 0);
  assert.equal(groundPlateAlpha(0.5), 0, 'mix 50: plate must not paint the photo at all');
  assert.ok(groundPlateAlpha(0.6) < 0.01, 'plate stays negligible just past the band');
  assert.equal(groundPlateAlpha(1), 1, 'mix-100 endpoint still opaque twin ground');
  assert.equal(groundPlateAlpha('nope'), 0);
});

test('water: Standard sheen is safe — RGBA vertex alpha survives the shader', () => {
  assert.equal(WATER_ROUGHNESS, 0.28);
  assert.equal(WATER_METALNESS, 0.12);
  const src = srcOf('src/ring2/overlays.js');
  const w0 = src.indexOf('function buildWater');
  const w1 = src.indexOf('function buildMask');
  assert.ok(w0 > 0 && w1 > w0, 'buildWater body found');
  const water = src.slice(w0, w1);
  // The decision: lit Standard water, still transparent and depthWrite-off.
  assert.match(water, /new THREE\.MeshStandardMaterial\(/);
  assert.match(water, /vertexColors: true/);
  assert.match(water, /roughness: WATER_ROUGHNESS/);
  assert.match(water, /metalness: WATER_METALNESS/);
  assert.match(water, /transparent: true/);
  assert.match(water, /depthWrite: false/);
  assert.match(water, /const WATER_MAX_OPACITY = 0\.65;|opacity: WATER_MAX_OPACITY/);
  // Shoreline feather is still a per-vertex RGBA attribute, never dropped.
  assert.match(water, /new THREE\.BufferAttribute\(col, 4\)/);
  assert.match(water, /alphaAt\(x, z\)/);
  // Shadow role: receive only, never cast.
  assert.match(water, /m\.receiveShadow = true;/);
  assert.ok(!/castShadow = true/.test(water), 'water must never cast');
});

test('three keeps USE_COLOR_ALPHA in the lit shade path (Standard too)', () => {
  // If a three upgrade changes this, the Standard water would silently lose
  // the shoreline feather and become a slab — fail here instead.
  const frag = readFileSync(new URL(`../${THREE_SRC}/renderers/shaders/ShaderChunk/color_fragment.glsl.js`, import.meta.url), 'utf8');
  assert.match(frag, /USE_COLOR_ALPHA/);
  assert.match(frag, /diffuseColor \*= vColor;/, 'alpha included in the vertex-colour merge');
  const prog = readFileSync(new URL(`../${THREE_SRC}/renderers/webgl/WebGLProgram.js`, import.meta.url), 'utf8');
  assert.match(prog, /vertexAlphas \? '#define USE_COLOR_ALPHA'/, 'RGBA attribute turns the alpha path on');
});

/* ------------------------------------------------------------------ *
 * Phase 01 light/air: tone mapping decision (no visual tone map).    *
 * ------------------------------------------------------------------ */

test('tone mapping: shipped curve is the measured winner, pinned', () => {
  // A/B (dpr2 mix100 ISO, full-frame mean luma; NoToneMapping = 45.7 (pre-Lane-L)):
  // ACES 1.0/1.2/1.4 = 30.0/34.8/39.2 (darker), ACES 2.4 = 57.0 but clips
  // the hills; Neutral 1.0/1.2/1.4 = 25.3/28.6/31.9; AgX 1.2 = 50.2,
  // AgX 2.0 = 66.8 with milky blacks. NoToneMapping at 1.0 ships.
  assert.equal(TONE_MAPPING, 0, 'NoToneMapping');
  assert.equal(TONE_EXPOSURE, 1.0);
  const src = srcOf('src/ring2/overlays.js');
  assert.match(src, /renderer\.toneMapping = TONE_MAPPING;/);
  assert.match(src, /renderer\.toneMappingExposure = TONE_EXPOSURE;/);
});
