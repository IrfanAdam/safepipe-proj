// tests/ds-tokens.test.js — ds-gate self-tests on scratch fixtures.
// Table-driven: one passing shape + one fixture per violation class.
// NOTE(cap): this file stays <=100 lines by convention (js-size rule).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const gate = join(root, 'scripts', 'ds-gate.mjs');

function runGate(files, extra = []) {
  const dir = mkdtempSync(join(tmpdir(), 'ds-gate-'));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
  try {
    execFileSync(process.execPath, [gate, '--root', root, dir, ...extra], { encoding: 'utf8' });
    return 0;
  } catch (err) { return err.status; }
}

const GOOD_CSS = '.a{color:var(--sp-text-primary);border:1px solid var(--sp-border-default);'
  + 'border-left:4px solid var(--sp-accent);border-radius:var(--sp-radius-sm);'
  + 'font-family:var(--sp-font-ui);flex:1 1 120px;}\n'
  + '.g{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));}\n';

const cases = [
  ['clean css+js passes', { 'a.css': GOOD_CSS, 'a.js': 'export const a = 1;\n' }, 0],
  ['raw hex fails', { 'a.css': '.a{color:#fff;}\n' }, 1],
  ['raw rgba fails', { 'a.css': '.a{color:rgba(0,0,0,.5);}\n' }, 1],
  ['raw px fails', { 'a.css': '.a{padding:12px;}\n' }, 1],
  ['literal radius fails', { 'a.css': '.a{border-radius:4px;}\n' }, 1],
  ['literal font fails', { 'a.css': '.a{font-family:Arial;}\n' }, 1],
  ['inline style paint fails', { 'a.html': '<div style="color:#fff"></div>\n' }, 1],
  ['undefined var fails', { 'a.css': '.a{color:var(--sp-nope);}\n' }, 1],
  ['js inline paint fails', { 'a.js': 'el.style.color = "#fff";\n' }, 1],
  ['js over 100 lines fails', { 'a.js': '// pad\n'.repeat(101) }, 1],
];

describe('ds-gate', () => {
  for (const [name, files, want] of cases) {
    it(name, () => assert.equal(runGate(files), want, name));
  }
  it('empty scan exits 2', () => {
    assert.equal(runGate({}, ['no-such-dir-xyz']), 2);
  });
});
