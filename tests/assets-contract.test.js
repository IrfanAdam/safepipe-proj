// tests/assets-contract.test.js — the committed asset registry must pass
// scripts/check-assets.mjs, and the checker must fail on corruption.
//
// The registry JSON (2,317 records) is shipped data: nothing regenerates it at
// build time, so a hand edit, a bad merge or a stale generator run is only
// caught if something reads the file. This test runs the real checker in a
// child process against the committed file (exit 0, digest report present) and
// then against deliberately corrupted copies in a temp dir (exit 1, the right
// rule named). Fixtures are written outside the repo and never touch the
// committed data — the sha256 of the real file is asserted unchanged at the end.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-02]

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CHECKER = join(ROOT, 'scripts', 'check-assets.mjs');
const DATA = join(ROOT, 'public', 'data', 'sangachal-assets.json');
const OSM = join(ROOT, 'public', 'data', 'osm-sangachal.json');
const DIGEST = /^[0-9a-f]{64}$/;

const sha256File = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

/** Run the checker with --json and parse its report (null when it died early). */
function runChecker(file, args = []) {
  const res = spawnSync(process.execPath, [CHECKER, file, '--json', ...args], {
    encoding: 'utf8',
    timeout: 60_000,
  });
  let report = null;
  try {
    report = JSON.parse(res.stdout);
  } catch { /* surfaced by the caller's assertion message */ }
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, report };
}

const basePayload = readJson(DATA);
const baseDigest = sha256File(DATA);
const scratch = mkdtempSync(join(tmpdir(), 'assets-contract-'));
test.after(() => rmSync(scratch, { recursive: true, force: true }));

let fixtureSeq = 0;
/** Write a mutated copy of the committed payload into the scratch dir. */
function writeFixture(mutate, { withOsm = false } = {}) {
  const payload = structuredClone(basePayload);
  mutate(payload);
  const dir = join(scratch, `fixture-${++fixtureSeq}`);
  mkdirSync(dir, { recursive: true });
  if (withOsm) copyFileSync(OSM, join(dir, 'osm-sangachal.json'));
  const path = join(dir, 'assets.json');
  writeFileSync(path, JSON.stringify(payload));
  return { path, payload };
}

/* ---------------- the committed file ---------------- */

test('committed registry passes the contract check', () => {
  const { status, stderr, report } = runChecker(DATA);
  assert.equal(status, 0, `checker failed:\n${stderr}\n${JSON.stringify(report?.errors, null, 2)}`);
  assert.ok(report, 'checker did not print a JSON report');
  assert.equal(report.ok, true);
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.warnings, []);

  assert.equal(report.counts.total, 2317);
  assert.equal(report.counts.osm, 2266);
  assert.equal(report.counts.structures, 42);
  assert.equal(report.counts.zones, 9);
  assert.equal(report.counts.board, 51);
  assert.deepEqual(report.counts.byClass, {
    building: 968, tank: 108, road: 1097, paving: 93, structure: 42, zone: 9,
  });
  assert.equal(report.counts.named + report.counts.generated, report.counts.osm);
});

test('digest is stable, 64-hex, and the byte digest matches the file', () => {
  const first = runChecker(DATA);
  const second = runChecker(DATA);
  assert.equal(first.status, 0);
  assert.equal(second.status, 0);
  assert.match(first.report.digest.sha256, DIGEST);
  assert.match(first.report.digest.canonical, DIGEST);
  assert.equal(first.report.digest.sha256, second.report.digest.sha256);
  assert.equal(first.report.digest.canonical, second.report.digest.canonical);
  assert.equal(first.report.digest.sha256, baseDigest);
  assert.notEqual(first.report.digest.canonical, first.report.digest.sha256);
});

/* ---------------- corruption must fail loudly ---------------- */

const firstGenerated = basePayload.records.find((r) => r.nameSource === 'generated');
const firstZone = basePayload.records.find((r) => r.cls === 'zone');
const firstSuffixed = basePayload.records.find((r) => r.key.endsWith('#2'));

const CASES = [
  {
    name: 'duplicate key',
    code: 'KEY_DUPLICATE',
    mutate: (p) => { p.records[6].key = p.records[5].key; },
  },
  {
    name: 'unknown class',
    code: 'CLASS',
    mutate: (p) => { p.records[5].cls = 'pipeline'; },
    mentions: (p) => p.records[5].key,
  },
  {
    name: 'inverted bounds',
    code: 'BOUNDS',
    mutate: (p) => { p.records[5].bounds.minX = p.records[5].bounds.maxX + 10; },
    mentions: (p) => p.records[5].key,
  },
  {
    name: 'generated label renamed to a friendly name',
    code: 'NAME',
    mutate: (p) => { p.records.find((r) => r.nameSource === 'generated').name = 'Noble Tower'; },
    mentions: () => firstGenerated.key,
  },
  {
    name: 'generated label claims to be surveyed',
    code: 'NAME_SOURCE',
    mutate: (p) => { p.records.find((r) => r.nameSource === 'generated').nameSource = 'osm'; },
    mentions: () => firstGenerated.key,
  },
  {
    name: 'unknown tier',
    code: 'TIER',
    mutate: (p) => { p.records[5].tier = 'measured'; },
  },
  {
    name: 'road loses its polyline',
    code: 'PTS',
    mutate: (p) => { delete p.records.find((r) => r.cls === 'road').pts; },
  },
  {
    name: 'zone loses provenance',
    code: 'ZONE',
    mutate: (p) => { delete p.records.find((r) => r.cls === 'zone').derivedFrom; },
    mentions: () => firstZone.key,
  },
  {
    name: 'duplicate-ring suffix skipped',
    code: 'SUFFIX',
    mutate: (p) => {
      const r = p.records.find((x) => x.key.endsWith('#2'));
      r.key = r.key.replace(/#2$/, '#3');
    },
    mentions: () => firstSuffixed.key.replace(/#2$/, ''),
  },
  {
    name: 'meta counts tampered',
    code: 'COUNT',
    mutate: (p) => { p.meta.counts.total += 1; },
  },
  {
    name: 'duplicate_ring_ids declaration desynced',
    code: 'SUFFIX',
    mutate: (p) => { p.meta.duplicate_ring_ids = []; },
  },
  {
    name: 'surveyed name invented for an unnamed way',
    code: 'OSM_TAGS',
    withOsm: true,
    mutate: (p) => {
      const r = p.records.find((x) => x.nameSource === 'generated');
      r.nameSource = 'osm';
      r.name = 'Khazar Terminal';
    },
  },
];

test('checker rejects every corrupted fixture', async (t) => {
  for (const item of CASES) {
    await t.test(item.name, () => {
      const { path, payload } = writeFixture(item.mutate, { withOsm: item.withOsm });
      const { status, report, stderr } = runChecker(path);
      assert.equal(status, 1, `expected exit 1 for "${item.name}", got ${status}: ${stderr}`);
      assert.ok(report, `checker printed no JSON report for "${item.name}"`);
      assert.equal(report.ok, false);
      assert.ok(report.errors.length > 0, 'report carried no errors');
      const joined = report.errors.join('\n');
      assert.match(joined, new RegExp(item.code), `expected ${item.code} in:\n${joined}`);
      if (item.mentions) {
        const key = item.mentions(payload);
        assert.ok(joined.includes(key), `error did not name the offending record ${key}:\n${joined}`);
      }
      assert.match(report.digest.sha256, DIGEST, 'digest report missing on a failing run');
    });
  }
});

test('a stated re-cut is accepted only when it is self-consistent', () => {
  const { path } = writeFixture((p) => {
    const zone = p.records.pop();
    p.meta.counts.total -= 1;
    p.meta.counts.board -= 1;
    p.meta.counts.zones -= 1;
    p.meta.counts.catalog_labels -= 1;
    p.meta.counts.byClass.zone -= 1;
    p.meta.counts.bySource.board -= 1;
    p.meta.counts.byNameSource.catalog -= 1;
    p.meta.counts.byTier[zone.tier] -= 1;
  });

  // Shipped totals no longer match: the file must fail.
  const drift = runChecker(path);
  assert.equal(drift.status, 1);
  assert.ok(drift.report.errors.some((e) => /^COUNT: totals: zones/.test(e)),
    `expected a zones total error, got:\n${drift.report.errors.join('\n')}`);

  // Stating the current actual passes, and the byClass tally is still checked.
  const stated = runChecker(path, ['--expect-total=2316', '--expect-zones=8']);
  assert.equal(stated.status, 0, `stated totals rejected:\n${stated.report?.errors?.join('\n')}`);
  assert.equal(stated.report.counts.total, 2316);
  assert.equal(stated.report.counts.zones, 8);
});

test('checker is read-only and rejects an unreadable path', () => {
  const before = sha256File(DATA);
  runChecker(DATA);
  assert.equal(sha256File(DATA), before, 'the committed registry changed during the run');
  const { status } = runChecker(join(scratch, 'does-not-exist.json'));
  assert.equal(status, 2);
});
