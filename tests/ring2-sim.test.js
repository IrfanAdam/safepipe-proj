// tests/ring2-sim.test.js — Phase 04 sim verification.
// Covers: seeded determinism (same seed -> deep-equal field), preset
// separation (visibly different fields), MODELED provenance, ground-sample
// weighting, and the SIMULATED watermark rule (visible exactly while sim
// time is active).
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-04]
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSubsidenceField,
  sampleSubsidence,
  fieldDigest,
  DEFAULT_GRID,
  FIELD_PROVENANCE,
} from '../src/ring2/sim/subsidence.js';
import { PRESET_ORDER } from '../src/ring2/sim/presets.js';
import {
  createSimState,
  simWatermark,
  formatSimTime,
  DEFAULT_SIM_SEED,
} from '../src/ring2/sim/sim-state.js';

const build = (over = {}) => buildSubsidenceField({ seed: 'phase04-test', preset: 'steady', ...over });

describe('ring2 sim — seeded subsidence field', () => {
  it('stamps every field MODELED (never survey data)', () => {
    const f = build();
    assert.equal(f.kind, 'subsidence');
    assert.equal(f.provenance.kind, 'modeled');
    assert.equal(f.provenance.label, 'MODELED');
    assert.equal(f.provenance.survey, false);
    assert.match(f.provenance.note, /not a survey/i);
    assert.equal(f.provenance, FIELD_PROVENANCE);
  });

  it('same seed + preset -> deep-equal field', () => {
    const a = build({ preset: 'drawdown' });
    const b = build({ preset: 'drawdown' });
    assert.deepEqual(a, b);
    assert.equal(fieldDigest(a), fieldDigest(b));
    assert.equal(a.samples.length, DEFAULT_GRID.nx * DEFAULT_GRID.nz);
  });

  it('different seeds -> different field', () => {
    const a = build({ seed: 'alpha' });
    const b = build({ seed: 'beta' });
    assert.notEqual(fieldDigest(a), fieldDigest(b));
    assert.notDeepEqual(a.samples, b.samples);
  });

  it('numeric and string forms of a seed agree', () => {
    assert.deepEqual(build({ seed: 42 }), build({ seed: '42' }));
  });

  it('samples the field bilinearly and refuses to extrapolate', () => {
    const f = build();
    assert.equal(sampleSubsidence(f, f.bounds.minX, f.bounds.minZ), f.samples[0]);
    const mid = sampleSubsidence(f, 0, 0);
    assert.ok(Number.isFinite(mid) && mid >= 0);
    assert.equal(sampleSubsidence(f, f.bounds.maxX + 1, 0), 0);
    assert.equal(sampleSubsidence(f, 0, f.bounds.minZ - 1), 0);
  });

  it('reuses ground sampling as a weight, deterministically', () => {
    let calls = 0;
    const baseHeight = (x) => { calls += 1; return x / 1000; };
    const weighted = build({ baseHeight });
    const plain = build();
    assert.equal(calls, DEFAULT_GRID.nx * DEFAULT_GRID.nz);
    assert.equal(weighted.baseSampled, true);
    assert.equal(plain.baseSampled, false);
    assert.notDeepEqual(weighted.samples, plain.samples);
    assert.deepEqual(weighted, build({ baseHeight }));
  });
});

describe('ring2 sim — presets', () => {
  it('exposes three ordered presets', () => {
    assert.deepEqual(PRESET_ORDER, ['steady', 'drawdown', 'surge']);
  });

  it('each preset produces a visibly different field from the same seed', () => {
    const fields = Object.fromEntries(PRESET_ORDER.map((p) => [p, build({ preset: p })]));
    const digests = new Set(PRESET_ORDER.map((p) => fieldDigest(fields[p])));
    assert.equal(digests.size, PRESET_ORDER.length);

    for (let i = 0; i < PRESET_ORDER.length; i++) {
      for (let j = i + 1; j < PRESET_ORDER.length; j++) {
        const a = fields[PRESET_ORDER[i]].samples;
        const b = fields[PRESET_ORDER[j]].samples;
        let changed = 0;
        let maxDelta = 0;
        for (let k = 0; k < a.length; k++) {
          const d = Math.abs(a[k] - b[k]);
          if (d > 0.05) changed += 1;
          maxDelta = Math.max(maxDelta, d);
        }
        assert.ok(changed > a.length * 0.25, `${PRESET_ORDER[i]} vs ${PRESET_ORDER[j]}: ${changed} cells`);
        assert.ok(maxDelta > 0.2, `${PRESET_ORDER[i]} vs ${PRESET_ORDER[j]}: max Δ ${maxDelta}`);
      }
    }
  });

  it('orders peak depth: drawdown > surge > steady', () => {
    const steady = build({ preset: 'steady' }).stats.max;
    const surge = build({ preset: 'surge' }).stats.max;
    const drawdown = build({ preset: 'drawdown' }).stats.max;
    assert.ok(drawdown > surge, `${drawdown} > ${surge}`);
    assert.ok(surge > steady, `${surge} > ${steady}`);
    assert.ok(drawdown > steady * 3, `${drawdown} > 3×${steady}`);
  });

  it('unknown preset names fall back to steady', () => {
    assert.deepEqual(build({ preset: 'nope' }), build({ preset: 'steady' }));
  });
});

describe('ring2 sim — clock + SIMULATED watermark', () => {
  it('watermark is hidden until sim time is active', () => {
    const s = createSimState({ seed: 'wm', preset: 'steady' });
    assert.equal(simWatermark(s).visible, false);
    assert.equal(simWatermark(s).text, '');
    assert.equal(s.active, false);
  });

  it('is visible for every active preset and names MODELED provenance', () => {
    for (const preset of PRESET_ORDER) {
      const s = createSimState({ seed: 'wm', preset });
      s.start();
      const wm = simWatermark(s);
      assert.equal(wm.visible, true, preset);
      assert.equal(wm.text, 'SIMULATED');
      assert.match(wm.detail, /MODELED/);
      assert.match(wm.detail, new RegExp(preset.toUpperCase()));
      assert.match(wm.detail, /SEED [0-9a-f]{8}/);
      assert.match(wm.detail, /T\+/);
      s.stop();
      assert.equal(simWatermark(s).visible, false);
    }
  });

  it('stays visible while active across preset/seed changes and clock advance', () => {
    const s = createSimState({ seed: DEFAULT_SIM_SEED });
    s.start({ preset: 'steady' });
    s.advance(90 * 60 * 1000);
    assert.equal(formatSimTime(s.simTimeMs), 'T+0d 01:30');
    assert.equal(simWatermark(s).visible, true);
    s.setPreset('drawdown');
    s.setSeed('next-seed');
    assert.equal(simWatermark(s).visible, true);
    assert.match(simWatermark(s).detail, /DRAWDOWN/);
  });

  it('advance only moves an active clock; stop returns to LIVE', () => {
    const s = createSimState();
    assert.equal(s.advance(1000), 0);
    s.start();
    assert.equal(s.advance(60 * 1000), 60 * 1000);
    s.stop();
    assert.equal(s.simTimeMs, 0);
    assert.equal(s.active, false);
    assert.equal(simWatermark(s).visible, false);
  });

  it('formats relative sim offsets without inventing a wall date', () => {
    assert.equal(formatSimTime(0), 'T+0d 00:00');
    assert.equal(formatSimTime(26 * 60 * 60 * 1000), 'T+1d 02:00');
    assert.match(formatSimTime(5 * 60 * 1000), /^T\+\d+d \d{2}:\d{2}$/);
  });
});
