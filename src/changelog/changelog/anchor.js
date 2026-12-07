// safepipe changelog — anchor matcher · [plan:2026-12-07_134600-changelog-ds-parity.md#phase-1]
// Pure, no DOM. Extracted from changelog-parse.js (budget split — peer seam:
// crm_proj src/pitch/changelog/anchor.js). hits()/unlinked()/plan-track share
// this one rule so task-47 never matches task-470 in any layer.
// Canonical numeric anchor: `task-05` ≡ `task-5` — commit trailers are often
// zero-padded while anchorOf() derives via Number(), so both sides are
// canonicalized at match time (prefix case preserved — the CI twin handles
// case). Digit boundaries still apply, so `task-1` never hits `task-10`.
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const canonAnchors = (s) =>
  String(s || '').replace(/((?:phase|task|step)-)0*(\d+)/gi, (_, p, n) => `${p}${Number(n)}`);
// Digit-boundary match: `task-1` hits `{#task-1}` but never `{#task-10}`.
export const anchorHit = (text, anchor) =>
  new RegExp(`(?<![\\w-])${escRe(canonAnchors(anchor))}(?![\\d])`).test(canonAnchors(text));

// Case-insensitive twin for whole-plan presence checks (unlinked triage):
// a `#follow-up` trailer refers to the plan's `## Follow-up` heading,
// which never matches the case-sensitive section rule. Digit boundaries
// are kept, so `task-1` still never matches `task-10`.
export const anchorHitCI = (text, anchor) =>
  new RegExp(`(?<![\\w-])${escRe(canonAnchors(anchor))}(?![\\d])`, 'i').test(canonAnchors(text));

// Brace-strip (peer seam: crm ds-track commitOf): trailers cite braced form
// for N<10 (`[plan:file#phase-1]` collides with `#phase-10`), so the stored
// anchor is the bare token — `{#phase-1}` / `#phase-1` / `phase-1` → `phase-1`.
// The bare token still matches `{#phase-1}` bodies: `#` is outside [\w-]
// and `}` is outside [\d], so the digit-boundary regex fires inside braces.
export const stripBrace = (a) => String(a || '').replace(/^\{#|^#|\}$/g, '');
export const trailerAnchor = (a) => { const b = stripBrace(String(a || '').trim()); return b || null; };
