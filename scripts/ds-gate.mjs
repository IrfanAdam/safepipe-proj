#!/usr/bin/env node
/* ds-gate — design-system adherence gate (stdlib only).
 * Scope: DS-governed surfaces ONLY — src/components/** and
 * design-system/** except the two token-definition sources
 * (design-system/tokens.css, design-system/ops-tokens.css), whose
 * literals ARE the definitions. Legacy harness + product pages
 * (gallery.html/css, ops3d, changelog, app) are grandfathered out;
 * future phases adopt them file by file (ratchet, never broaden).
 * Usage: node scripts/ds-gate.mjs [--root DIR] [path ...]
 *   no paths → enumerate via `git ls-files` (empty scan exits 2).
 * Rules: raw-hex (outside var() fallback), raw-rgba/hsla (outside
 * var()), raw-px (exemptions: 0, 1-2px hairline/focus widths —
 * no border-width tokens exist, border-width and outline-width values, flex-basis,
 * minmax() track floors), literal border-radius/font-family (must be
 * var(--*)), inline paint (style= / .style.* / cssText literals),
 * undefined var(--name) (must resolve to a token file), js-size
 * (component JS stays <=100 lines; logic lives in src/logic).
 * Exit 0 clean · 1 violations · 2 empty/unreadable scan.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync, readdirSync } from 'node:fs';
import { join, resolve, relative, extname } from 'node:path';

const SCOPE_PREFIXES = ['src/components/', 'design-system/'];
const DEF_FILES = ['design-system/tokens.css', 'design-system/ops-tokens.css'];
const SCAN_EXTS = new Set(['.css', '.html', '.js']);
const FLEX_PROPS = new Set(['flex', 'flex-basis']);
const RADIUS_PROPS = new Set([
  'border-radius', 'border-top-left-radius', 'border-top-right-radius',
  'border-bottom-left-radius', 'border-bottom-right-radius',
]);

const args = process.argv.slice(2);
let root = process.cwd();
const paths = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--root') root = resolve(args[++i]);
  else paths.push(args[i]);
}

function collect(dir, out) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) collect(p, out);
    else if (SCAN_EXTS.has(extname(e.name))) out.push(p);
  }
}

let files = [];
if (paths.length) {
  for (const p of paths) {
    const abs = resolve(root, p);
    let st = null;
    try { st = statSync(abs); } catch { continue; }
    if (st.isDirectory()) collect(abs, files);
    else if (SCAN_EXTS.has(extname(abs))) files.push(abs);
  }
} else {
  let list = [];
  try {
    list = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n');
  } catch { list = []; }
  files = list
    .map((f) => f.trim())
    .filter((f) => SCAN_EXTS.has(extname(f)) && SCOPE_PREFIXES.some((s) => f.startsWith(s)))
    .filter((f) => !DEF_FILES.includes(f))
    .map((f) => join(root, f));
}

if (!files.length) {
  console.error('ds-gate: empty scan (no files) — refusing to pass a gate that measured nothing.');
  process.exit(2);
}

const defSrc = DEF_FILES.map((f) => {
  try { return readFileSync(join(root, f), 'utf8'); } catch { return ''; }
}).join('\n');
const defined = new Set(
  [...defSrc.matchAll(/--([A-Za-z0-9-]+)\s*:/g)].map((m) => `--${m[1]}`),
);
if (!defined.size) {
  console.error('ds-gate: token definitions unreadable — refusing to run undefined-var checks blind.');
  process.exit(2);
}

const stripCssComments = (t) => t.replace(/\/\*[\s\S]*?\*\//g, (m) => '\n'.repeat((m.match(/\n/g) || []).length));
const stripJsComments = (t) => t
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:'"\\])\/\/[^\n]*/g, '$1');
const lineOf = (t, i) => t.slice(0, i).split('\n').length;
const withoutVarFallbacks = (t) => t.replace(/var\(\s*--[A-Za-z0-9-]+\s*,[^)]*\)/g, (m) => ' '.repeat(m.length));

const violations = [];
const flag = (file, line, rule, detail) =>
  violations.push({ file: relative(root, file), line, rule, detail });

function checkCssText(text, baseLine, file, isAttr) {
  const clean = withoutVarFallbacks(stripCssComments(text));
  for (const m of clean.matchAll(/#[0-9a-fA-F]{3,8}\b/g))
    flag(file, baseLine + lineOf(text, m.index) - 1, 'raw-hex', m[0]);
  for (const m of clean.matchAll(/\b(?:rgb|hsl)a?\s*\(/g))
    flag(file, baseLine + lineOf(text, m.index) - 1, 'raw-rgba', m[0].trim());
  const declRe = /([a-zA-Z-]+)\s*:\s*([^;{}]+)/g;
  let d;
  while ((d = declRe.exec(clean))) {
    const prop = d[1].toLowerCase();
    const val = d[2];
    const dLine = baseLine + lineOf(text, d.index) - 1;
    if (RADIUS_PROPS.has(prop) && !val.includes('var(--'))
      flag(file, dLine, 'literal-radius', `${prop}: ${val.trim().slice(0, 60)}`);
    if (prop === 'font-family' && !val.includes('var(--'))
      flag(file, dLine, 'literal-font', val.trim().slice(0, 60));
    for (const px of val.matchAll(/(\d+(?:\.\d+)?)px/g)) {
      const n = Number(px[1]);
      const inMinmax = /minmax\([^)]*$/.test(val.slice(0, px.index));
      const borderish = /^(border|outline)/.test(prop);
      if (n !== 0 && n > 2 && !borderish && !FLEX_PROPS.has(prop) && !inMinmax)
        flag(file, dLine, 'raw-px', `${prop}: …${px[0]}…`);
    }
  }
}

for (const file of files) {
  const ext = extname(file);
  let raw = '';
  try { raw = readFileSync(file, 'utf8'); } catch {
    flag(file, 0, 'unreadable', 'cannot read file'); continue;
  }
  if (ext === '.js') {
    if (raw.split('\n').length > 100)
      flag(file, 101, 'js-size', `${raw.split('\n').length} lines (cap 100)`);
    const js = stripJsComments(raw);
    for (const m of js.matchAll(/\.style\s*\.\s*[A-Za-z]+\s*=\s*(['"`])([^'"`]*)\1/g))
      if (/#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/.test(m[2]))
        flag(file, lineOf(raw, m.index), 'js-paint', `.style paint literal: ${m[2].slice(0, 60)}`);
    for (const m of js.matchAll(/cssText\s*=\s*(['"`])([^'"`]*)\1/g))
      if (/#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/.test(m[2]))
        flag(file, lineOf(raw, m.index), 'js-paint', `cssText literal: ${m[2].slice(0, 60)}`);
    for (const m of js.matchAll(/var\(\s*(--[A-Za-z0-9-]+)/g))
      if (!defined.has(m[1])) flag(file, lineOf(raw, m.index), 'undef-var', m[1]);
  } else if (ext === '.html') {
    for (const m of raw.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi))
      checkCssText(m[1], lineOf(raw, m.index + m[0].indexOf(m[1])), file, false);
    for (const m of raw.matchAll(/\sstyle\s*=\s*(["'])(.*?)\1/gis))
      checkCssText(m[2], lineOf(raw, m.index), file, true);
    for (const m of stripJsComments(raw).matchAll(/var\(\s*(--[A-Za-z0-9-]+)/g))
      if (!defined.has(m[1])) flag(file, lineOf(raw, m.index), 'undef-var', m[1]);
  } else {
    checkCssText(raw, 1, file, false);
    for (const m of stripCssComments(raw).matchAll(/var\(\s*(--[A-Za-z0-9-]+)/g))
      if (!defined.has(m[1])) flag(file, lineOf(raw, m.index), 'undef-var', m[1]);
  }
}

violations.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
if (violations.length) {
  for (const v of violations) console.error(`${v.file}:${v.line} [${v.rule}] ${v.detail}`);
  console.error(`ds-gate: FAIL · ${violations.length} violation(s) in ${files.length} file(s).`);
  process.exit(1);
}
console.log(`ds-gate: PASS · ${files.length} files · 0 violations.`);
