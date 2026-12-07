# Changelog DS parity — preflight gate, token pipeline, gallery canonical

**Goal:** The safepipe changelog matches the vendored changelog-kit v0.4.0 contracts (plan grammar, tracker, link layer, gates) and the design-system token pipeline is reproducible from source instead of hand-synced.

**Architecture:** Plan files stay the source of truth; `scripts/plan-track.mjs` joins git-log trailers to phases and writes `src/ds/plan-manifest.json`; `scripts/preflight.mjs` (adapted from the vendored template, safepipe GENERATED set) gates every lane before work starts; pure parse/link helpers in `src/changelog/` carry no DOM. Phase 2 restores the token generator the stylesheet header already names and pins the gallery to canonical output.

**Tech Stack:** Vite 5 MPA, vanilla `src/changelog/` views, Node stdlib + git CLI scripts, `node:test` suites.

**Tags:** changelog, traceability, design-system, preflight
<!-- changelog: hide -->

---

## How to read a phase

- *What the build gains* = one-line outcome.
- Table = tasks + done-when. Details below in `### Task N`.
- `REF GATE` = what to open, what pass means. Gate fails = phase not done.
- Ontology: Phases hold Tasks; the word is always **tasks**, never items. Re-runs and fixes are evals on the existing phase/task, never new phases. New Phase only for new scope.

---

## Phase 1 — Changelog parity + preflight {#phase-1}

*Tags: changelog, preflight*

*What the build gains:* every future lane starts from a green preflight; the parse/link layer is probed against the skill contracts; the build order is specified for the parent to wire without races.

| # | Task | Done when |
|---|---|---|
| 1 | Preflight script adapted for safepipe | `scripts/preflight.mjs` exists, `--check` passes, `plan-track.mjs` carries the AUTOFIX block |
| 2 | Predev hook + build order spec | Parent-ready `package.json` lines reported (preflight → track → tokens → vite); no edit in this lane |
| 3 | Anchor/cancelled/filter parity probe | `tests/changelog-parity.test.js` green: braced anchors, bare-collision guard, cancelled heads, section state |

### Task 1: Preflight script adapted for safepipe ✓ done 5003f0b

**Objective:** Port `templates/preflight.mjs` to `scripts/preflight.mjs` with safepipe paths so lanes gate before dispatch.

**Files:**
- Create: `scripts/preflight.mjs`
- Modify: `scripts/plan-track.mjs` (AUTOFIX markers only, no behavior change)

**Changes:**
- Mirror the live tracker GENERATED set (`src/ds/plan-manifest.json`, `src/ds/plan-history.json`, `src/ds/plan-retro.json`, `public/version.json`) in the plumbing filter — the template only knows `changelog-manifest.json`.
- Skip `--allow-empty` commits (zero files, e.g. deploy triggers) as plumbing by definition — no TRACKED list can see them.
- Keep template defaults (`--plans .hermes/plans`, manifest/retro/history under `src/ds/`); keep `--fix`/`--check` semantics and the `PREFLIGHT FAIL:<reason>` loud-fail contract.
- Add the `AUTOFIX:CONFIG` marker block to `plan-track.mjs` so the `tracker-autofix` check passes; the `const TRACKED = [...]` line stays the only patch surface (first `--fix` widened it `+= tests, .gitignore, vercel.json, api`; one `.gitignore`-only hygiene commit retro-mapped LOW to the plan live at its date).

**Verify:** `node scripts/preflight.mjs --check` exits 0 with 10/10 green; `node scripts/plan-track.mjs` exits 0.

### Task 2: Predev hook + build order spec

**Objective:** Specify the `package.json` script order so history snapshots ride every dev session and every build, with zero drift between lanes.

**Files:**
- Report only — parent integrates (this lane never edits `package.json`, avoiding the lane-race on the shared file).

**Changes:**
- Proposed lines (order binding — preflight gates, track snapshots, tokens materialize, vite bundles):
  - `"preflight": "node scripts/preflight.mjs --check"`
  - `"predev": "node scripts/preflight.mjs --fix && node scripts/plan-track.mjs"`
  - `"plan:track": "node scripts/plan-track.mjs"` (already present, unchanged)
  - `"build": "node scripts/preflight.mjs --check && node scripts/plan-track.mjs && node scripts/build-tokens.mjs && vite build"` (Phase 2 restores `build-tokens.mjs`; until then the tokens step is a no-op placeholder and build stays `plan-track && vite build`)
- Rule: manifest-only refresh commits carry NO trailer (GENERATED exclusion only drops plan-less commits; a trailered sync commit bakes perpetual 1-behind dirt).

**Verify:** Parent confirms the lines land verbatim; `npm run predev` then `git status` shows no unexpected churn (timestamp-stable second run).

### Task 3: Anchor/cancelled/filter parity probe ✓ done 5003f0b

**Objective:** Pin the already-present parse behavior to the skill contracts so future edits cannot silently drift.

**Files:**
- Create: `tests/changelog-parity.test.js` (imports `src/changelog/changelog-parse.js` only — no manifest coupling)

**Changes:**
- Assert braced anchors hit (`{#phase-1}` matches its body) and bare `#phase-1` never matches a `{#phase-10}` body (digit-boundary guard).
- Assert `anchorHitCI` case-insensitive match and `isCancelledHead` true only for `✗ cancelled` heads.
- Assert `split`/`state` section counts on a two-phase fixture with one done task (proves the filter inputs, not the views).

**Verify:** `node --test tests/changelog-parity.test.js` all green.

- REF GATE 1 (OPEN, by lane lead): `node scripts/preflight.mjs --check` 8/8 green, `node scripts/plan-track.mjs` exit 0, parity suite green, package.json lines reported and unwired. Evidence: tool output pasted in the closeout commit. Owed: parent wiring the reported lines.

---

## Phase 2 — DS triad: tokens generator, gate, gallery canonical {#phase-2}

*Tags: design-system, tokens*

*What the build gains:* `design-system/tokens.css` is reproducible from `tokens.json` (the header already names `scripts/build-tokens.mjs`, which does not exist in `scripts/` — verified 2026-12-07); raw values and gallery drift are gated, not eyeballed.

| # | Task | Done when |
|---|---|---|
| 1 | `build-tokens` generator restored | `scripts/build-tokens.mjs` regenerates `tokens.css` byte-identical; build order gains the tokens step |
| 2 | `ds-gate` zero-raw-values gate | Gate script fails on raw hex/px/rgba outside `var()` in app CSS; rides build or predev |
| 3 | Gallery canonical output | `src/ds/gallery-shell.js` renders the canonical component docs from tokens; no hand-synced values |

### Task 1: `build-tokens` generator restored

**Objective:** Restore the missing generator so the token pipeline is source-driven.

**Files:**
- Create: `scripts/build-tokens.mjs`
- Modify: `package.json` build order (parent lane — add `node scripts/build-tokens.mjs` between track and `vite build`)

**Changes:**
- Read `design-system/tokens.json` (66 keys, `color.*`/`type`/`value` shape) and emit the `:root` variable block that `design-system/tokens.css` already carries; preserve the legacy v0 dark block byte-identical and the GENERATED header.
- Byte-identical output when the source is unchanged (no rebuild churn, same stability contract as the tracker).

**Verify:** Delete-and-regenerate round-trip is byte-identical (`cmp` clean); `npm run build` green.

### Task 2: `ds-gate` zero-raw-values gate

**Objective:** Mechanize the token-adherence check the skill states as a grep probe.

**Files:**
- Create: `scripts/ds-gate.mjs` (or equivalent gate the lane chooses)

**Changes:**
- Fail on raw hex/rgba/px outside `var(` across app CSS (same probe as the skill's tooltip bullet: `grep -rn -E '#[0-9a-fA-F]{3,8}|rgba?\(|[0-9]+px'` shows 0 outside `var(`); page-local vars keep a unique prefix and derive odd steps via `calc()` off base tokens so the gate stays green without `:root` overrides.
- Wire into build or predev (parent call at integration).

**Verify:** Gate red on a fixture violation, green on the tree; build green with the gate wired.

### Task 3: Gallery canonical output

**Objective:** Pin the gallery to canonical token-driven output.

**Files:**
- Modify: `src/ds/gallery-shell.js` (+ docs page wiring)

**Changes:**
- Render component docs strictly from tokens (no hand-synced hex); every colour/size via `var(--token)`.
- Link the gallery from the host nav/sidebar in the same build (a shipped-but-unlinked page is found only by URL).

**Verify:** Gallery shows token-driven values only; build green; chromium screenshot attached.

- REF GATE 2 (OPEN, by owner): tokens round-trip byte-identical, gate green on tree / red on fixture, gallery screenshot shows canonical components with zero page errors. Evidence: `cmp` output + screenshots. Owed: owner sign-off on the gallery capture.
