// scripts/build-tokens.mjs — DS token generator (Lane 3, Phase 2).
// Reads design-system/tokens.json → writes design-system/tokens.css.
// Stdlib only (node:fs, node:path, node:url). Deterministic output:
// same input bytes ⇒ same output bytes. If output is identical to the
// existing file, the write is skipped so the mtime is preserved.
// Usage: node scripts/build-tokens.mjs [--check]
//   --check  exit 1 when tokens.css drifts from tokens.json (CI gate).

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'design-system', 'tokens.json');
const DEST = join(ROOT, 'design-system', 'tokens.css');

// Key set contract: update in the SAME commit as any tokens.json key change.
const EXPECTED_KEYS = 66;

// Font stacks: tokens.json holds the family head only; the full
// fallback stack lives here so every consumer gets identical text.
// Values are byte-identical to the hand-maintained Plan A block.
const FONT_STACKS = {
  'font.ui': 'Barlow, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
  'font.display': 'MuseoModerno, Barlow, ui-sans-serif, system-ui, sans-serif',
};

// Section order mirrors the Plan A block. Each entry lists token keys
// in emitted order; unknown keys fail closed (see below).
const GROUPS = [
  ['brand / accent', ['color.brand.navy', 'color.brand.sky', 'color.accent.violet']],
  ['semantic', ['color.semantic.danger', 'color.semantic.success', 'color.semantic.warning', 'color.semantic.info']],
  ['neutral', [
    'color.neutral.0', 'color.neutral.1', 'color.neutral.2', 'color.neutral.3',
    'color.neutral.4', 'color.neutral.5', 'color.neutral.6', 'color.neutral.7',
    'color.neutral.8', 'color.neutral.9', 'color.neutral.10',
  ]],
  ['surface', ['color.surface.page', 'color.surface.card', 'color.surface.input']],
  ['border', ['color.border.default', 'color.border.strong']],
  ['text roles', ['color.text.primary', 'color.text.secondary', 'color.text.muted', 'color.text.inverse', 'color.text.link']],
  ['font family', ['font.ui', 'font.display', 'font.mono']],
  ['text size', ['text.xs', 'text.sm', 'text.md', 'text.lg', 'text.xl', 'text.2xl', 'text.3xl']],
  ['line height', ['lineheight.xs', 'lineheight.sm', 'lineheight.md', 'lineheight.lg', 'lineheight.xl', 'lineheight.2xl', 'lineheight.3xl']],
  ['font weight', ['fontweight.regular', 'fontweight.medium', 'fontweight.semibold', 'fontweight.bold']],
  ['spacing', ['spacing.base', 'spacing.xs', 'spacing.sm', 'spacing.md', 'spacing.lg', 'spacing.xl', 'spacing.2xl', 'spacing.3xl']],
  ['radius', ['radius.none', 'radius.sm', 'radius.md', 'radius.lg', 'radius.full']],
  ['elevation', ['elevation.0', 'elevation.1', 'elevation.2', 'elevation.3']],
];

// Plan B integration aliases (read-only consumers map here).
// Literal var() targets; zero visual delta by construction.
const ALIASES = [
  ['--sp-bg', 'var(--sp-surface-page)'],
  ['--sp-bg2', 'var(--sp-surface-card)'],
  ['--sp-surface', 'var(--sp-surface-input)'],
  ['--sp-line', 'var(--sp-border-default)'],
  ['--sp-ink', 'var(--sp-text-primary)'],
  ['--sp-muted', 'var(--sp-text-secondary)'],
  ['--sp-accent', 'var(--sp-sky)'],
  ['--sp-warn', 'var(--sp-warning)'],
  ['--sp-bad', 'var(--sp-danger)'],
  ['--sp-ok', 'var(--sp-success)'],
];

// v0 dark block — verbatim legacy, never derived from tokens.json.
const LEGACY_BLOCK = `:root {
  --bg: #0e1116; --bg-2: #151b24; --surface: #1a222e;
  --line: #2a3546; --ink: #eef2f7; --muted: #9aa7b8;
  --teal: #2dd4bf; --amber: #f59e0b; --red: #f87171; --green: #34d399;
  --radius: 14px; --radius-s: 9px;
}`;

function cssVar(key) {
  // Historical Plan A names drop the `color.` namespace, and singleton
  // groups (brand/accent/semantic) drop the middle segment too, so the
  // short names hold: color.brand.navy → --sp-navy,
  // color.neutral.0 → --sp-neutral-0, color.surface.page → --sp-surface-page.
  let rest = key.startsWith('color.') ? key.slice('color.'.length) : key;
  const singleton = /^(brand|accent|semantic)\.(.+)$/.exec(rest);
  if (singleton) rest = singleton[2];
  return `--sp-${rest.replaceAll('.', '-')}`;
}

function main() {
  const tokens = JSON.parse(readFileSync(SRC, 'utf8'));
  const keys = Object.keys(tokens);

  if (keys.length !== EXPECTED_KEYS) {
    console.error(
      `tokens.json holds ${keys.length} keys, generator expects ${EXPECTED_KEYS}. ` +
      `Update EXPECTED_KEYS in scripts/build-tokens.mjs in the same commit as the key change.`,
    );
    process.exit(1);
  }

  const known = new Set(GROUPS.flatMap(([, ks]) => ks));
  const unknown = keys.filter((k) => !known.has(k)).sort();
  if (unknown.length > 0) {
    console.error(`tokens.json keys missing from GROUPS (no emitted position): ${unknown.join(', ')}`);
    process.exit(1);
  }

  const lines = [];
  lines.push(`/* GENERATED — do not hand-edit · regenerate: node scripts/build-tokens.mjs`);
  lines.push(` * Source: design-system/tokens.json (${keys.length} keys). */`);
  lines.push(`@import url('https://fonts.googleapis.com/css2?family=Barlow:wght@400;500;600;700&family=MuseoModerno:wght@500;600;700&display=swap');`);
  lines.push(`/* Safepipe tokens v0 — single source. App CSS uses var(--*) only. */`);
  lines.push(LEGACY_BLOCK);
  lines.push(``);
  lines.push(`/* ---- Plan A: measured light-theme tokens (live .fig, 2026-10-05) ----`);
  lines.push(` * Materialized from design-system/tokens.json by scripts/build-tokens.mjs.`);
  lines.push(` * Every color occurs >=5x in live fills/strokes.`);
  lines.push(` * v0 dark block above is byte-identical (legacy). */`);
  lines.push(`:root {`);
  for (const [label, ks] of GROUPS) {
    lines.push(`  /* ${label} */`);
    for (const k of ks) {
      const value = FONT_STACKS[k] ?? tokens[k].value;
      lines.push(`  ${cssVar(k)}: ${value};`);
    }
  }
  lines.push(`  /* Plan B integration aliases (read-only consumers map here) */`);
  for (const [name, target] of ALIASES) lines.push(`  ${name}: ${target};`);
  lines.push(`}`);
  lines.push(``);

  const next = lines.join('\n');
  let prev = null;
  try {
    prev = readFileSync(DEST, 'utf8');
  } catch { /* first run */ }

  if (process.argv.includes('--check')) {
    if (prev !== next) {
      console.error('tokens.css drifts from tokens.json — run: node scripts/build-tokens.mjs');
      process.exit(1);
    }
    console.log(`tokens.css in sync (${keys.length} keys).`);
    return;
  }

  if (prev === next) {
    console.log(`tokens.css unchanged (byte-identical, ${keys.length} keys) — write skipped, timestamp preserved.`);
    return;
  }
  writeFileSync(DEST, next);
  console.log(`tokens.css written (${keys.length} keys, ${ALIASES.length} aliases).`);
}

main();
