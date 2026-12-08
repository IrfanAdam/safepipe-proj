/* Safepipe Ops3D Ring-2 — src/ring2/hud-overlays.js (Phase 00, Task 1, Lane B).
 * HUD overlay controls: legend popover + ▣ toggle, ? help button +
 * shortcuts popover, VIEW box (buttons live → onLevel), and the
 * ··· menu (OVERLAY cycle + SOUND, UI-only) / ◉ cam panel (UI-only) /
 * FULLSCREEN (real) cluster. Single-popover manager: at most one of
 * legend / help / menu / cam open; Esc closes.
 *
 * Bottom-left OPS switch: the fourth button in the ?/▣/◷ row toggles the
 * `ops-hud--ops-on` root class + aria-pressed and emits
 * `ops3d:ops-toggle` with `{ detail: { on } }`. It owns no layer — main
 * listens and calls opsLayer.setActive(on) — and, like ◷ history, it is
 * NOT a popover (the single-popover manager never sees it). Active ink/edge
 * come from the amber tokens; no raw values.
 *
 * REAL vs UI-only (no twin backend exists in Ring-2 yet):
 * - REAL: fullscreen (requestFullscreen/exitFullscreen + label swap),
 *   VIEW buttons (click → onLevel(name) + active class), popover
 *   open/close + Esc + O/F/M keymap, SOUND (click/M → onMute(next), label
 *   mirrors the returned engine state — Phase 05 Task 30).
 * - UI-only: OVERLAY cycle (OFF→WEATHER→TECTONIC→FORECAST label state
 *   only — no twin scene to drive until twin wiring lands), cam
 *   sliders/toggles (readouts only — no camera to push params to).
 *
 * Same ops-hud__* class names + aria labels as src/ops3d/hud.js so the
 * token-only hud.css (+ design-system/ops-tokens.css) styles this lane
 * with zero new CSS. Styling discipline: classes + var(--ops-*) tokens
 * only. The one geometry v1 carries inline (legend toggle offset 42px)
 * is expressed here as a token calc — no raw hex anywhere; the sole px
 * values live in the injected OPS chrome rule (border/padding, like CSS).
 * Host page must load ops-tokens.css + hud.css (CSS lane owns that).
 * [plan:2026-10-11_202541-ops3d-v3-realworld-iteration.md#phase-00]
 */

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

/* Static legend rows — short glyph + full type (glyphs match the 20px
 * twin/map markers). Markers denote TYPE on placed assets only; crews are
 * modelled dots and red marks a modelled SIM incident, never live data. */
const LEGEND_ROWS = [
  ['hatch-compressor', 'COMPRESSOR · C', 'HATCHED RECT · 45° DENSE'],
  ['hatch-valve', 'VALVE · V', 'HATCHED CIRCLE · 135° FINE'],
  ['hatch-terminal', 'TERMINAL · T', 'HATCHED RECT · 30° SPARSE'],
  ['hatch-wellhead', 'WELLHEAD · SENSOR · W', 'HATCHED CIRCLE · 60° (UNPLACED)'],
  ['dot', 'CREW · MODELLED', 'FIXTURE DOTS · NO REAL PEOPLE'],
  ['incident', 'RED = MODELED INCIDENT', 'SIM ONLY · NOT A LIVE INCIDENT'],
  ['dash', 'BURIED LINE', 'DASHED · STAYS BURIED BY DESIGN'],
];

const LEGEND_HINTS = [
  'MARKERS DENOTE TYPE · PLACED ASSETS ONLY',
  'DRAG ORBIT / WHEEL ZOOM / CLICK DRILL / 1-3 VIEWS / ESC UP / H HUD',
];

/* Static shortcuts + controls — verbatim rows from v1 hud.js.
 * [key, desc]; empty desc = section head. */
const HELP_ROWS = [
  ['SHORTCUTS', ''],
  ['DRAG', 'ORBIT'],
  ['WHEEL', 'ZOOM'],
  ['CLICK', 'DRILL IN'],
  ['1 / 2 / 3', 'NETWORK / SEGMENT / ASSET VIEW'],
  ['O', 'CYCLE OVERLAY'],
  ['F', 'CAMERA FOCUS'],
  ['M', 'SOUND ON·OFF'],
  ['ESC', 'UP A LEVEL'],
  ['H', 'HIDE HUD'],
  ['CONTROLS', ''],
  ['··· MENU', 'OVERLAY / SOUND'],
  ['◉ CAMERA', 'APERTURE / FOCAL / FOCUS DIST'],
];

/* VIEW presets — v1 level names; click → onLevel(name) + active class.
 * The box stays hidden until the selection lane shows it (v1 parity). */
const VIEW_LEVELS = [
  ['network', 'TOP'],
  ['segment', 'ISO'],
  ['asset', 'NEAR'],
];

/* UI-only overlay cycle — label state only until twin wiring lands. */
const OVERLAY_MODES = [null, 'weather', 'tectonic', 'forecast'];

/* Aperture full-stop convention (v1 parity): 1.4 wide open → 16 deep. */
const FSTOPS = [1.4, 1.8, 2, 2.8, 4, 5.6, 8, 11, 16];
const fstopFmt = (v) => `ƒ/${FSTOPS[Math.round(v)] ?? v}`;

/* Legend toggle sits beside ? bottom-left (v1: inline 42px). Token-only
 * equivalent — no raw px. */
const LEGEND_BTN_OFFSET = 'calc(var(--ops-inset) + var(--ops-cut-lg) + var(--ops-cut-sm))';

/* OPS toggle active ink/edge — token-only (amber = watch); no raw values. */
const OPS_ACTIVE_EDGE = 'var(--ops-amber-watch)';
const OPS_ACTIVE_INK = 'var(--ops-amber)';

/* Base chrome comes from .ops-hud__help-btn, but actions.css also owns the
 * bare .ops-hud__ops-btn name for the approval rows (later in the bundle), so
 * it would strip the panel fill and padding off our switch. This row-scoped
 * rule (higher specificity) restores the shared chrome and carries the
 * active amber edge/ink — tokens only, no raw colours. */
const OPS_STYLE_ID = 'ops-hud-ops-toggle-style';
function ensureOpsStyle() {
  if (typeof document === 'undefined' || !document.head) return;
  if (document.getElementById(OPS_STYLE_ID)) return;
  const style = el('style');
  style.id = OPS_STYLE_ID;
  style.textContent = [
    '.ops-hud__help--row .ops-hud__ops-btn {',
    '  background: var(--ops-panel);',
    '  border: 1px solid var(--ops-border-strong);',
    '  padding: 5px var(--ops-pad-x);',
    '  flex: 0 1 auto;',
    '  font: inherit;',
    '  font-size: inherit;',
    '  line-height: inherit;',
    '  letter-spacing: inherit;',
    '  white-space: nowrap;',
    '}',
    `.ops-hud__help--row .ops-hud__ops-btn[aria-pressed="true"] {`,
    `  border-color: ${OPS_ACTIVE_EDGE};`,
    `  color: ${OPS_ACTIVE_INK};`,
    '}',
    /* Legend marks that are not hatch swatches: a modelled crew dot and the
     * modelled-incident red. Token-only; same ink the scene markers use. */
    '.ops-hud__swatch--dot {',
    '  background: var(--ops-pale);',
    '}',
    '.ops-hud__swatch--incident {',
    '  height: 8px;',
    '  width: 8px;',
    '  margin: 0 6px;',
    '  background: var(--ops-red-critical);',
    '}',
  ].join('\n');
  document.head.appendChild(style);
}

/* buildOverlays(root, { container, onLevel, onMute, getMuted }) → { els, closePopovers, dispose }.
 * root: the .ops-hud container (or any element) to append into.
 * container: fullscreen target (defaults to root's parent); may be null
 *   (fullscreen guarded). onLevel: VIEW button callback (default noop).
 * onMute: called with the next mute state, returns the state the audio bus
 *   actually applied (falls back to the requested state). getMuted: initial
 *   truth so the label reports the engine, never a stale local guess.
 * els: named nodes for later wiring lanes to adopt. */
export function buildOverlays(root, opts = {}) {
  if (!root) throw new Error('buildOverlays: root requires a DOM element');
  const onLevel = opts.onLevel ?? (() => {});
  // Fullscreen target: explicit container, else root's parent once mounted,
  // resolved lazily at click time so mount order never matters. May be null
  // (e.g. detached test DOM) — the click handler guards.
  const fsTarget = () => opts.container ?? root.parentElement ?? root ?? null;

  // — Bottom-left legend popover (static, hidden until ▣) —
  const legend = el('div', 'ops-hud__legend ops-hud__legend--hidden');
  legend.setAttribute('role', 'dialog');
  legend.setAttribute('aria-label', 'Legend: infrastructure hatch types');
  for (const [sample, label, sub] of LEGEND_ROWS) {
    const row = el('div', 'ops-hud__legend-row');
    row.appendChild(el('span', `ops-hud__swatch ops-hud__swatch--${sample}`));
    row.appendChild(el('span', 'ops-hud__legend-label', label));
    legend.appendChild(row);
    legend.appendChild(el('div', 'ops-hud__legend-sub', sub));
  }
  for (const hint of LEGEND_HINTS) {
    legend.appendChild(el('div', 'ops-hud__hints', hint));
  }

  // — ▣ legend toggle (bottom-left, beside ?) —
  const legendWrap = el('div', 'ops-hud__help ops-hud__help--row');
  legendWrap.style.left = LEGEND_BTN_OFFSET;
  const legendBtn = el('button', 'ops-hud__help-btn', '▣');
  legendBtn.type = 'button';
  legendBtn.setAttribute('aria-label', 'Legend: infrastructure hatch types');
  legendBtn.setAttribute('aria-expanded', 'false');
  legendWrap.appendChild(legendBtn);

  /* ◷ history toggle (bottom-left, beside ▣): reveals the top-centre 30-day
   * timeline, which is hidden by default so the scene stays clear. This is a
   * visibility switch, NOT a popover — the single-popover manager below never
   * sees it; it only flips ops-hud--history-open on the HUD root, which the
   * time-bar CSS keys off. */
  let historyOpen = false;
  const historyBtn = el('button', 'ops-hud__help-btn ops-hud__history-btn', '◷');
  historyBtn.type = 'button';
  historyBtn.setAttribute('data-testid', 'history-toggle');
  historyBtn.setAttribute('aria-label', 'History: 30-day timeline');
  historyBtn.setAttribute('aria-expanded', 'false');
  const setHistory = (v) => {
    historyOpen = v;
    root.classList.toggle('ops-hud--history-open', v);
    historyBtn.setAttribute('aria-expanded', v ? 'true' : 'false');
  };
  historyBtn.addEventListener('click', () => setHistory(!historyOpen));
  legendWrap.appendChild(historyBtn);

  /* OPS switch (bottom-left, after ▣ and ◷): flips every operations marker
   * in twin mode. This module must not import the ops layer, so the button
   * owns only UI state (root class + aria-pressed) and broadcasts intent on
   * `ops3d:ops-toggle`; main wires that to opsLayer.setActive(on). Like ◷,
   * it is a visibility switch, not a popover. */
  let opsOn = false;
  ensureOpsStyle();
  const opsBtn = el('button', 'ops-hud__help-btn ops-hud__ops-btn', 'OPS');
  opsBtn.type = 'button';
  opsBtn.setAttribute('data-testid', 'ops-toggle');
  opsBtn.setAttribute('aria-pressed', 'false');
  opsBtn.title = 'Toggle operations markers in twin mode';
  opsBtn.setAttribute('aria-label', 'Toggle operations markers in twin mode');
  const setOps = (v) => {
    opsOn = v;
    root.classList.toggle('ops-hud--ops-on', v);
    opsBtn.classList.toggle('ops-hud__ops-btn--active', v);
    opsBtn.setAttribute('aria-pressed', v ? 'true' : 'false');
    window.dispatchEvent(new CustomEvent('ops3d:ops-toggle', { detail: { on: v } }));
  };
  opsBtn.addEventListener('click', () => setOps(!opsOn));
  legendWrap.appendChild(opsBtn);

  // — Bottom-left ? help + shortcuts popover (static) —
  const help = el('div', 'ops-hud__help');
  const helpPanel = el('div', 'ops-hud__help-panel ops-hud__help-panel--hidden');
  helpPanel.setAttribute('role', 'dialog');
  helpPanel.setAttribute('aria-label', 'Shortcuts and controls');
  for (const [key, desc] of HELP_ROWS) {
    if (!desc) {
      helpPanel.appendChild(el('div', 'ops-hud__help-head', key));
    } else {
      const row = el('div', 'ops-hud__help-row');
      row.appendChild(el('span', 'ops-hud__help-key', key));
      row.appendChild(el('span', 'ops-hud__help-desc', desc));
      helpPanel.appendChild(row);
    }
  }
  const helpBtn = el('button', 'ops-hud__help-btn', '?');
  helpBtn.type = 'button';
  helpBtn.setAttribute('aria-label', 'Shortcuts and controls');
  helpBtn.setAttribute('aria-expanded', 'false');
  help.appendChild(helpPanel);
  help.appendChild(helpBtn);

  // — VIEW box: buttons live (click → onLevel + active class). The box
  // itself stays hidden until the selection lane shows it (v1 parity:
  // visible only while an asset is selected).
  // The rightcol shell is positional — without it the box falls into static
  // flow over the sector block. The asset panel + search join it in P3.
  const viewBox = el('div', 'ops-hud__viewbox ops-hud__viewbox--hidden');
  viewBox.appendChild(el('div', 'ops-hud__viewbox-head', 'VIEW'));
  const levelRow = el('div', 'ops-hud__levels');
  levelRow.setAttribute('role', 'group');
  levelRow.setAttribute('aria-label', 'Camera view');
  const levelBtns = VIEW_LEVELS.map(([name, label]) => {
    const b = el('button', 'ops-hud__level-btn', label);
    b.type = 'button';
    b.dataset.level = name;
    b.title = `${label} — ${name} view`;
    b.setAttribute('aria-label', `${label} view (${name})`);
    b.setAttribute('aria-pressed', 'false');
    b.addEventListener('click', () => {
      for (const other of levelBtns) {
        const active = other === b;
        other.classList.toggle('ops-hud__level-btn--active', active);
        other.setAttribute('aria-pressed', active ? 'true' : 'false');
      }
      onLevel(name);
    });
    levelRow.appendChild(b);
    return b;
  });
  viewBox.appendChild(levelRow);

  // — ··· menu popover: OVERLAY cycle + SOUND. OVERLAY is label-only (no
  // twin scene to drive yet); SOUND is live — Phase 05 Task 30 wires the
  // click/M path to the audio bus and mirrors the state it returns, so the
  // button can never claim ON while every voice is muted.
  const menu = el('div', 'ops-hud__menu ops-hud__menu--hidden');
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', 'Display settings');
  const ovBtn = el('button', 'ops-hud__overlay-btn', 'OVERLAY · OFF');
  ovBtn.type = 'button';
  ovBtn.setAttribute('aria-label', 'Cycle data overlay: off, weather, tectonic, forecast');
  let overlayIdx = 0;
  ovBtn.addEventListener('click', () => {
    overlayIdx = (overlayIdx + 1) % OVERLAY_MODES.length;
    const mode = OVERLAY_MODES[overlayIdx];
    ovBtn.textContent = `OVERLAY · ${mode ? mode.toUpperCase() : 'OFF'}`;
    ovBtn.classList.toggle('ops-hud__overlay-btn--active', !!mode);
  });
  const muteBtn = el('button', 'ops-hud__mute-btn', 'SOUND · ON');
  muteBtn.type = 'button';
  muteBtn.setAttribute('aria-label', 'Toggle sound (M)');
  let muted = typeof opts.getMuted === 'function' ? !!opts.getMuted() : false;
  const paintMute = () => {
    muteBtn.textContent = muted ? 'SOUND · OFF' : 'SOUND · ON';
    muteBtn.setAttribute('aria-pressed', muted ? 'true' : 'false');
  };
  paintMute();
  muteBtn.addEventListener('click', () => {
    const next = !muted;
    const applied = typeof opts.onMute === 'function' ? opts.onMute(next) : next;
    muted = typeof applied === 'boolean' ? applied : next;
    paintMute();
  });
  menu.appendChild(ovBtn);
  menu.appendChild(muteBtn);

  // — Bottom-right system cluster: ··· menu toggle, ◉ cam toggle, FULLSCREEN.
  const sys = el('div', 'ops-hud__sys');
  const moreBtn = el('button', 'ops-hud__more', '···');
  moreBtn.type = 'button';
  moreBtn.setAttribute('aria-label', 'Display settings: overlay, sound');
  moreBtn.setAttribute('aria-expanded', 'false');
  const camBtn = el('button', 'ops-hud__cam-btn', '◉');
  camBtn.type = 'button';
  camBtn.setAttribute('aria-label', 'Camera controls: aperture, zoom, focus (F)');
  camBtn.setAttribute('aria-expanded', 'false');

  // — Camera panel: hidden popover above the cluster. Sliders/toggles are
  // UI-only readouts — no camera owns these params until twin wiring lands
  // (v1 calls onCamParam here). Solo-managed via toggleSolo('cam').
  const camPanel = el('div', 'ops-hud__cam-panel ops-hud__cam-panel--hidden');
  camPanel.setAttribute('role', 'dialog');
  camPanel.setAttribute('aria-label', 'Camera focus settings');
  camPanel.appendChild(el('div', 'ops-hud__cam-title', 'CAMERA · FOCUS'));
  const mkCamRow = (label, min, max, step, val, fmt) => {
    const row = el('div', 'ops-hud__slider-row');
    row.appendChild(el('span', 'ops-hud__slider-label', label));
    const input = document.createElement('input');
    input.type = 'range';
    input.className = 'ops-hud__slider';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(val);
    input.setAttribute('aria-label', label);
    const out = el('span', 'ops-hud__cam-val', fmt(val));
    input.addEventListener('input', () => {
      out.textContent = fmt(Number(input.value));
    });
    row.appendChild(input);
    row.appendChild(out);
    camPanel.appendChild(row);
    return { input, out, fmt };
  };
  mkCamRow('APERTURE', 0, FSTOPS.length - 1, 1, 5, fstopFmt);
  mkCamRow('FOCAL', 18, 120, 1, 32, (v) => `${v}mm`);
  mkCamRow('FOCUS', 0.2, 120, 0.1, 10, (v) => `${v.toFixed(1)}m`);
  const camToggles = el('div', 'ops-hud__cam-toggles');
  const afBtn = el('button', 'ops-hud__cam-toggle', 'AF · ON');
  afBtn.type = 'button';
  afBtn.dataset.on = '1';
  afBtn.setAttribute('aria-label', 'Autofocus: track hovered or clicked point');
  afBtn.classList.add('ops-hud__cam-toggle--active');
  afBtn.addEventListener('click', () => {
    const on = !(afBtn.dataset.on === '1');
    afBtn.dataset.on = on ? '1' : '0';
    afBtn.textContent = on ? 'AF · ON' : 'AF · OFF';
    afBtn.classList.toggle('ops-hud__cam-toggle--active', on);
  });
  const dofBtn = el('button', 'ops-hud__cam-toggle', 'DOF · AUTO');
  dofBtn.type = 'button';
  dofBtn.dataset.mode = 'auto';
  dofBtn.setAttribute('aria-label', 'Depth of field: auto, on, off');
  dofBtn.addEventListener('click', () => {
    const cur = dofBtn.dataset.mode ?? 'auto';
    const next = cur === 'auto' ? 'on' : cur === 'on' ? 'off' : 'auto';
    dofBtn.dataset.mode = next;
    dofBtn.textContent = `DOF · ${next.toUpperCase()}`;
    dofBtn.classList.toggle('ops-hud__cam-toggle--active', next === 'on');
  });
  camToggles.appendChild(afBtn);
  camToggles.appendChild(dofBtn);
  camPanel.appendChild(camToggles);

  // — FULLSCREEN: real. Targets the explicit container, else root's
  // parent; guarded when neither can go fullscreen (null container).
  const fsBtn = el('button', 'ops-hud__fs', 'FULLSCREEN');
  fsBtn.type = 'button';
  fsBtn.setAttribute('aria-label', 'Toggle fullscreen');
  fsBtn.setAttribute('aria-pressed', 'false');
  const syncFs = () => {
    const on = !!document.fullscreenElement && document.fullscreenElement === fsTarget();
    fsBtn.textContent = on ? 'EXIT FULL' : 'FULLSCREEN';
    fsBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
  };
  fsBtn.addEventListener('click', async () => {
    const t = fsTarget();
    try {
      if (document.fullscreenElement === t) await document.exitFullscreen();
      else if (t && t.requestFullscreen) await t.requestFullscreen();
    } catch {
      /* fullscreen unavailable — stay inline */
    }
  });
  document.addEventListener('fullscreenchange', syncFs);

  sys.appendChild(menu);
  sys.appendChild(moreBtn);
  sys.appendChild(camBtn);
  sys.appendChild(camPanel);
  sys.appendChild(fsBtn);

  root.appendChild(legend);
  root.appendChild(legendWrap);
  root.appendChild(help);
  const rightcol = el('div', 'ops-hud__rightcol');
  rightcol.appendChild(viewBox);
  root.appendChild(rightcol);
  root.appendChild(sys);

  // — Single-popover manager: at most ONE of legend / ? help / ··· menu /
  // cam panel open. Opening one closes the rest; Esc closes whichever is
  // open. This manager stays the sole owner of popover exclusivity — no
  // second closer elsewhere.
  let legendOpen = false;
  let helpOpen = false;
  let menuOpen = false;
  let camOpen = false;
  const setLegendRaw = (v) => {
    legendOpen = v;
    legend.classList.toggle('ops-hud__legend--hidden', !v);
    legendBtn.setAttribute('aria-expanded', v ? 'true' : 'false');
  };
  const setHelpRaw = (v) => {
    helpOpen = v;
    helpPanel.classList.toggle('ops-hud__help-panel--hidden', !v);
    helpBtn.setAttribute('aria-expanded', v ? 'true' : 'false');
  };
  const setMenuRaw = (v) => {
    menuOpen = v;
    menu.classList.toggle('ops-hud__menu--hidden', !v);
    moreBtn.setAttribute('aria-expanded', v ? 'true' : 'false');
  };
  const setCamRaw = (v) => {
    camOpen = v;
    camPanel.classList.toggle('ops-hud__cam-panel--hidden', !v);
    camBtn.setAttribute('aria-expanded', v ? 'true' : 'false');
    camBtn.classList.toggle('ops-hud__cam-btn--active', v);
  };
  function toggleSolo(which) {
    const isOpen =
      which === 'legend' ? legendOpen
      : which === 'help' ? helpOpen
      : which === 'menu' ? menuOpen
      : camOpen;
    if (!isOpen) {
      if (which !== 'legend' && legendOpen) setLegendRaw(false);
      if (which !== 'help' && helpOpen) setHelpRaw(false);
      if (which !== 'menu' && menuOpen) setMenuRaw(false);
      if (which !== 'cam' && camOpen) setCamRaw(false);
    }
    if (which === 'legend') setLegendRaw(!legendOpen);
    else if (which === 'help') setHelpRaw(!helpOpen);
    else if (which === 'menu') setMenuRaw(!menuOpen);
    else setCamRaw(!camOpen);
  }
  function closePopovers() {
    const any = legendOpen || helpOpen || menuOpen || camOpen;
    if (legendOpen) setLegendRaw(false);
    if (helpOpen) setHelpRaw(false);
    if (menuOpen) setMenuRaw(false);
    if (camOpen) setCamRaw(false);
    return any;
  }
  legendBtn.addEventListener('click', () => toggleSolo('legend'));
  helpBtn.addEventListener('click', () => toggleSolo('help'));
  moreBtn.addEventListener('click', () => toggleSolo('menu'));
  camBtn.addEventListener('click', () => toggleSolo('cam'));

  const inField = (e) => e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
  const onKey = (e) => {
    if (e.key === 'Escape') {
      if (inField(e)) return;
      // Close a popover first and swallow the key so one press never both
      // closes a popover and drives a level-up owned by another lane.
      if (closePopovers() && e.stopImmediatePropagation) e.stopImmediatePropagation();
      return;
    }
    if (inField(e)) return;
    if (e.key === 'o' || e.key === 'O') ovBtn.click();
    else if (e.key === 'f' || e.key === 'F') camBtn.click();
    else if (e.key === 'm' || e.key === 'M') muteBtn.click();
  };
  window.addEventListener('keydown', onKey);

  const els = {
    legend,
    legendWrap,
    legendBtn,
    historyBtn,
    opsBtn,
    help,
    helpPanel,
    helpBtn,
    rightcol,
    viewBox,
    levelRow,
    levelBtns,
    sys,
    menu,
    moreBtn,
    ovBtn,
    muteBtn,
    camBtn,
    camPanel,
    afBtn,
    dofBtn,
    fsBtn,
  };
  return {
    els,
    closePopovers,
    dispose() {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('fullscreenchange', syncFs);
      legend.remove();
      legendWrap.remove();
      help.remove();
      rightcol.remove();
      sys.remove();
    },
  };
}
