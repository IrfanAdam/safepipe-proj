// tests/ring2-perf-budgets.test.js — Task 31 close-out: single boot perf
// line, shared pixel cap, ?post=0 safe no-op, reduced-motion gates on the
// intro / auto-S / dissolve legs, instance + draw-call budgets.
// [plan:2026-10-11_202541-ops3d-v3-realworld-iteration.md#phase-06]
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  PIXEL_RATIO_CAP,
  POST_PARAM,
  resolvePixelRatio,
  parsePostEnabled,
  prefersReducedMotion,
  reducedLegMs,
  progressForMotion,
  mixForMotion,
  INSTANCE_BUDGET,
  INSTANCED_ITEM_BUDGET,
  DRAW_CALL_BUDGET,
  TRIANGLE_BUDGET,
  countSceneInstances,
  perfBudgetVerdict,
  buildRing2BootLog,
} from '../src/ring2/perf-budgets.js';

/* ---------- shared pixel cap ---------- */

test('PIXEL_RATIO_CAP is 2 and the resolver clamps into it', () => {
  assert.equal(PIXEL_RATIO_CAP, 2);
  assert.equal(resolvePixelRatio(1), 1);
  assert.equal(resolvePixelRatio(3), 2, 'retina clamps to the cap');
  assert.equal(resolvePixelRatio(3, 1), 1, 'explicit cap wins');
  assert.equal(resolvePixelRatio(NaN), 1, 'non-finite parks at 1');
  assert.equal(resolvePixelRatio(0), 1);
  assert.equal(resolvePixelRatio(-2), 1);
  assert.equal(resolvePixelRatio('nonsense'), 1);
});

test('ring2 sources share the cap — no scattered literal 2s', () => {
  const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
  for (const p of ['src/ring2/overlays.js', 'src/ring2/mapbase.js']) {
    const src = read(p);
    assert.ok(!/Math\.min\([^)]*,\s*2\s*\)/.test(src), `${p}: no literal Math.min(..., 2) cap`);
    assert.ok(src.includes('perf-budgets.js'), `${p}: imports the shared cap module`);
    assert.ok(src.includes('PIXEL_RATIO_CAP'), `${p}: references PIXEL_RATIO_CAP`);
  }
});

/* ---------- ?post=0 safe no-op ---------- */

test('parsePostEnabled: only an explicit post=0 disables', () => {
  assert.equal(POST_PARAM, 'post');
  assert.equal(parsePostEnabled(''), true, 'absent flag keeps post on');
  assert.equal(parsePostEnabled('?sector=abc'), true);
  assert.equal(parsePostEnabled('?post=0'), false);
  assert.equal(parsePostEnabled('?sector=abc&post=0'), false);
  assert.equal(parsePostEnabled('?post=1'), true);
  assert.equal(parsePostEnabled('?post='), true, 'empty value is not a disable');
  assert.equal(parsePostEnabled('?post=no'), true, 'only 0 disables');
});

test('ring2 honours ?post=0 as a safe no-op (parsed, reported, never branching render)', () => {
  const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
  const main = read('src/ring2/main.js');
  assert.ok(main.includes('parsePostEnabled'), 'main parses the flag at boot');
  // A no-op by construction: the flag reaches the boot line + probe only.
  // No render-path branch may key off it.
  assert.ok(!/postEnabled\s*\?\s*[^:]+:\s*[^;]+render/i.test(main), 'no render branch keys off the flag');
  assert.ok(main.includes('postEnabled'), 'the reading is surfaced (boot line + probe)');
  // Ring-2 owns no post chain module to toggle.
  assert.ok(!/EffectComposer|createPost|post\.render/.test(main), 'no post chain exists to toggle');
});

/* ---------- reduced-motion gates ---------- */

test('prefersReducedMotion: injected matcher wins, missing API is motion', () => {
  assert.equal(prefersReducedMotion(() => ({ matches: true })), true);
  assert.equal(prefersReducedMotion(() => ({ matches: false })), false);
  assert.equal(prefersReducedMotion(() => null), false);
  assert.equal(prefersReducedMotion('not-a-function'), false);
  assert.equal(
    prefersReducedMotion(() => { throw new Error('x'); }),
    false,
    'a throwing matcher never breaks boot',
  );
});

test('reducedLegMs collapses timed legs to 0 under reduced motion', () => {
  assert.equal(reducedLegMs(900, true), 0, 'intro hold collapses');
  assert.equal(reducedLegMs(2600, true), 0, 'swoop leg collapses');
  assert.equal(reducedLegMs(900, false), 900);
  assert.equal(reducedLegMs(900, undefined), 900, 'unset flag keeps tempo');
  assert.equal(reducedLegMs(NaN, false), 0);
});

test('progressForMotion jumps intro/auto-S/dissolve progress to 1 when reduced', () => {
  assert.equal(progressForMotion(0.13, true), 1);
  assert.equal(progressForMotion(0, true), 1);
  assert.equal(progressForMotion(0.13, false), 0.13);
  assert.equal(progressForMotion(2, false), 1, 'normal path still clamps');
  assert.equal(progressForMotion(NaN, false), 0);
});

test('mixForMotion pins the settled end mix when reduced', () => {
  assert.equal(mixForMotion(37, true), 100);
  assert.equal(mixForMotion(37, true, 100), 100);
  assert.equal(mixForMotion(37, false), 37);
});

test('ring2 gates the intro hold, autoplay, dissolve and reverse on reduced motion', () => {
  const main = readFileSync(new URL('../src/ring2/main.js', import.meta.url), 'utf8');
  assert.ok(main.includes('prefersReducedMotion()'), 'boot reads the OS setting');
  assert.ok(main.includes('reducedLegMs(HANDOFF_HOLD_MS'), 'intro hold gated');
  assert.ok(main.includes('progressForMotion('), 'autoplay/dissolve progress gated');
  assert.ok(main.includes('mixForMotion('), 'dissolve mix gated');
  assert.ok(main.includes('reducedLegMs('), 'reverse walk span gated');
});

/* ---------- budgets + the single boot line ---------- */

test('countSceneInstances censuses meshes + instanced items, never throws', () => {
  const mesh = (count) => ({ isMesh: true, ...(count === undefined ? {} : { isInstancedMesh: true, count }) });
  const fake = { traverse: (fn) => [mesh(), mesh(2562), mesh(0), { isMesh: false }, null].forEach(fn) };
  assert.deepEqual(countSceneInstances(fake), { meshes: 3, instancedItems: 2562 });
  assert.deepEqual(countSceneInstances(null), { meshes: 0, instancedItems: 0 });
  assert.deepEqual(countSceneInstances({}), { meshes: 0, instancedItems: 0 });
});

test('perfBudgetVerdict passes under budget and names the breach', () => {
  assert.deepEqual(perfBudgetVerdict({ meshes: 10 }).reasons, []);
  assert.equal(perfBudgetVerdict({ meshes: 10 }).pass, true);
  // Missing GL info is skipped, never failed.
  assert.equal(perfBudgetVerdict({ meshes: 10, drawCalls: null, triangles: null }).pass, true);
  const overMesh = perfBudgetVerdict({ meshes: INSTANCE_BUDGET + 1 });
  assert.equal(overMesh.pass, false);
  assert.ok(overMesh.reasons.join(' ').includes('meshes'));
  const overCalls = perfBudgetVerdict({ meshes: 1, drawCalls: DRAW_CALL_BUDGET + 1 });
  assert.equal(overCalls.pass, false);
  assert.ok(overCalls.reasons.join(' ').includes('drawCalls'));
  const overTris = perfBudgetVerdict({ meshes: 1, triangles: TRIANGLE_BUDGET + 1 });
  assert.equal(overTris.pass, false);
  const overInst = perfBudgetVerdict({ meshes: 1, instancedItems: INSTANCED_ITEM_BUDGET + 1 });
  assert.equal(overInst.pass, false);
});

test('buildRing2BootLog is ONE line carrying cap + flags + totals + verdict', () => {
  const line = buildRing2BootLog({
    pixelCap: 2,
    postEnabled: false,
    reducedMotion: true,
    meshes: 320,
    instancedItems: 2562,
    drawCalls: 321,
    triangles: 40000,
    verdict: perfBudgetVerdict({ meshes: 320, instancedItems: 2562, drawCalls: 321, triangles: 40000 }),
  });
  assert.ok(!line.includes('\n'), 'single line');
  assert.ok(line.startsWith('[ring2 perf]'), 'tagged');
  assert.ok(line.includes('pixelCap=2'), 'cap present');
  assert.ok(line.includes('post=off(no-op)'), '?post=0 reading present');
  assert.ok(line.includes('reducedMotion=on'), 'reduced reading present');
  assert.ok(line.includes('instances=320+2562'), 'instance totals present');
  assert.ok(line.includes('drawCalls=321'), 'draw-call total present');
  assert.ok(line.includes('tris=40000'), 'triangle total present');
  assert.ok(line.includes('budget=PASS'), 'verdict present');

  const fail = buildRing2BootLog({ meshes: INSTANCE_BUDGET + 5, drawCalls: DRAW_CALL_BUDGET + 1 });
  assert.ok(fail.includes('budget=FAIL('), 'breach names itself');
  assert.ok(fail.includes('meshes'), 'mesh breach named');
  assert.ok(fail.includes('drawCalls'), 'draw-call breach named');

  const defaults = buildRing2BootLog({});
  assert.ok(defaults.includes('post=on(none)') && defaults.includes('reducedMotion=off'), 'safe defaults');
});

test('main.js emits exactly one boot perf line through the shared builder', () => {
  const main = readFileSync(new URL('../src/ring2/main.js', import.meta.url), 'utf8');
  const infos = main.match(/console\.info\(/g) || [];
  assert.equal(infos.length, 1, `one console.info per boot (got ${infos.length})`);
  assert.ok(main.includes('buildRing2BootLog('), 'the line goes through the shared builder');
  assert.ok(main.includes('logPerfBootOnce'), 'once-per-boot guarded');
});

test('real facility scene fits the budgets (grounds the verdict numbers)', async () => {
  const { buildT0, buildT1, buildBackdrops } = await import('../src/ring2/facilities/index.js');
  const scene = { _kids: [], traverse(fn) { this._kids.forEach((g) => g.traverse(fn)); } };
  for (const build of [buildT0, buildT1, buildBackdrops]) {
    const g = build();
    if (g) scene._kids.push(g);
  }
  const census = countSceneInstances(scene);
  assert.ok(census.meshes > 200, `scene is non-trivial (got ${census.meshes} meshes)`);
  const verdict = perfBudgetVerdict({ ...census, drawCalls: census.meshes });
  assert.equal(verdict.pass, true, `real scene passes: ${JSON.stringify(census)}`);
});
