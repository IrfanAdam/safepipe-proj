/* Safepipe Ops3D Ring-2 — src/ring2/hud.js (Phase 00, Task 1, P2 Lane A).
 *
 * Live-but-cheap HUD core: static v1 panel furniture + overlay chrome with
 * the clock tick, H hide, and 1/2/3 level keymap wired. Fullscreen, O/F/M,
 * and the Esc/popover manager stay owned by their lanes (overlays Lane B
 * owns popover exclusivity + Esc; O/F remain UI-only; M is wired through to
 * the Phase 05 audio bus via cbs.onMute; the fs lane owns the fullscreen
 * button) — this lane adds no second popover closer and no O/F handlers.
 * Styles come from the v1 token-only chain — design-system/ops-tokens.css
 * + src/ops3d/hud.css, imported here so the harness needs no HTML change
 * and no second copy of the stylesheet exists.
 *
 * buildRingHud(container, cbs={onLevel:()=>{}}) -> { els, closePopovers, dispose }.
 * [plan:2026-10-11_202541-ops3d-v3-realworld-iteration.md#phase-00]
 */
import '../../design-system/ops-tokens.css';
import '../ops3d/hud.css';
import { buildFurniture, formatClockUTC } from './hud-furniture.js';
import { buildOverlays } from './hud-overlays.js';

/* v1 parity (src/ops3d/hud.js): numeric level shortcut names. */
const LEVEL_NUM = { 1: 'network', 2: 'segment', 3: 'asset' };

/* Right drawer rail: [key, short tab label, full title, header selector].
 * The header selectors are how a mounted panel gets its close × injected. */
const DRAWER_TABS = [
  ['ops', 'WO', 'OPS · WORK ORDERS', '.ops-panel__head'],
  ['approval', 'APR', 'WORK ORDERS · APPROVAL', '.ops-hud__ops-head'],
  ['sim', 'SIM', 'SIMULATION', '.ring2-sim__head'],
];

/* Each panel ships its own expand control. The drawer's first open clicks it
 * once so the owner sees content, not just a header. Later opens respect
 * whatever collapsed state the owner left behind. */
const DRAWER_EXPANDERS = {
  ops: 'ops-panel__toggle',
  approval: 'ops-hud__ops-collapse',
  sim: 'ring2-sim__toggle',
};

/* Tiny class walker: the test DOM mirrors the browser enough for traversal
 * but does not always implement querySelector, so prefer it when present. */
function findByClass(root, cls) {
  if (!root) return null;
  if (typeof root.querySelector === 'function') {
    try {
      const hit = root.querySelector(`.${cls}`);
      if (hit) return hit;
    } catch { /* fall through to the walk */ }
  }
  const has = (n) => typeof n?.className === 'string'
    && n.className.split(/\s+/).includes(cls);
  if (has(root)) return root;
  for (const child of root.children ?? []) {
    const hit = findByClass(child, cls);
    if (hit) return hit;
  }
  return null;
}

const isFormTarget = (e) =>
  !!(e && e.target && e.target.tagName && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));

export function buildRingHud(container, cbs = {}) {
  if (!container) throw new Error('buildRingHud: container requires a DOM element');
  const onLevel = cbs.onLevel ?? (() => {});
  // Phase 05 Task 30: M/SOUND is real audio state, not a label. cbs.onMute
  // returns the muted state the engine applied; getMuted seeds the label.
  const onMute = cbs.onMute ?? (() => {});
  const getMuted = cbs.getMuted ?? (() => false);
  const root = document.createElement('div');
  root.className = 'ops-hud';
  root.setAttribute('data-testid', 'ops-hud');
  container.appendChild(root);
  const furniture = buildFurniture(root);
  // Forward-compat: Lane C wires level buttons via (container, { onLevel }).
  // Lane B's buildOverlays(root) ignores the extra arg until then.
  const overlays = buildOverlays(root, { container, onLevel, onMute, getMuted });

  /* Right-edge drawer: ONE host for the three docked overlays (OPS · WORK
   * ORDERS, WORK ORDERS · APPROVAL, SIMULATION) plus a vertical tab rail.
   * Only one panel is shown at a time — host[data-open=<key>] reveals the
   * matching child; the rail tab toggles it (clicking the active tab closes)
   * and every panel header carries its own close ×. Consumers (main.js) mount
   * their panels into els.drawer, then call drawer.attach(key, panelEl) so the
   * panel gets its drawer class, data key and close button. The host itself
   * never takes pointer input, only the rail and an open panel do. */
  const drawer = document.createElement('div');
  drawer.className = 'ops-hud__drawer';
  drawer.setAttribute('data-testid', 'drawer');
  drawer.dataset.open = '';
  root.appendChild(drawer);

  const drawerRail = document.createElement('div');
  drawerRail.className = 'ops-hud__drawer-rail';
  drawerRail.setAttribute('role', 'group');
  drawerRail.setAttribute('aria-label', 'Dock overlays');
  root.appendChild(drawerRail);

  const drawerTabs = {};
  const drawerPanels = new Map();
  const expandedOnce = new Set();
  let drawerOpen = null;

  /* Owner expectation: opening a rail tab must reveal panel CONTENT. Each
   * panel mounts collapsed to a header, so the first open clicks that panel's
   * own expander once. If the owner collapses it afterwards, the key is
   * already in `expandedOnce`, so close/reopen keeps their choice. */
  const expandOnFirstOpen = (key) => {
    if (expandedOnce.has(key)) return false;
    const panel = drawerPanels.get(key);
    const cls = DRAWER_EXPANDERS[key];
    if (!panel || !cls) return false;
    const toggle = findByClass(panel, cls);
    if (!toggle || typeof toggle.click !== 'function') return false;
    expandedOnce.add(key);
    const alreadyOpen = typeof toggle.getAttribute === 'function'
      && toggle.getAttribute('aria-expanded') === 'true';
    if (!alreadyOpen) toggle.click();
    return true;
  };

  const setDrawerOpen = (name) => {
    const next = name && drawerTabs[name] ? name : null;
    drawerOpen = next;
    drawer.dataset.open = next ?? '';
    if (next) {
      try { expandOnFirstOpen(next); } catch { /* expansion must never break the drawer */ }
    }
    for (const [key, tab] of Object.entries(drawerTabs)) {
      const active = key === next;
      tab.classList.toggle('ops-hud__drawer-tab--active', active);
      tab.setAttribute('aria-expanded', active ? 'true' : 'false');
    }
  };
  const toggleDrawer = (name) => setDrawerOpen(drawerOpen === name ? null : name);

  for (const [key, short, title] of DRAWER_TABS) {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'ops-hud__drawer-tab';
    tab.textContent = short;
    tab.setAttribute('data-testid', `drawer-tab-${key}`);
    tab.setAttribute('aria-label', `Toggle ${title} drawer`);
    tab.setAttribute('aria-expanded', 'false');
    tab.title = title;
    tab.addEventListener('click', () => toggleDrawer(key));
    drawerRail.appendChild(tab);
    drawerTabs[key] = tab;
  }

  const attached = new WeakSet();
  const attachDrawerPanel = (name, node) => {
    const spec = DRAWER_TABS.find(([key]) => key === name);
    if (!spec || !node) return null;
    const [, , title, headSelector] = spec;
    node.classList.add('ops-hud__drawer-panel');
    node.dataset.drawer = name;
    const owner = node.parentElement ?? node.parent ?? null;
    if (owner !== drawer) drawer.appendChild(node);
    drawerPanels.set(name, node);
    if (!attached.has(node)) {
      attached.add(node);
      const head = findByClass(node, headSelector.slice(1));
      if (head) {
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'ops-hud__drawer-close';
        close.textContent = '×';
        close.setAttribute('data-testid', 'drawer-close');
        close.setAttribute('aria-label', `Close ${title} drawer`);
        close.addEventListener('click', () => {
          setDrawerOpen(null);
          const tab = drawerTabs[name];
          if (tab && typeof tab.focus === 'function') tab.focus();
        });
        head.appendChild(close);
      }
    }
    return node;
  };

  // Live clock (v1 parity): 1s tick refreshing the furniture clock node.
  const clockTick = () => {
    try {
      if (furniture.els.clock) furniture.els.clock.textContent = formatClockUTC(new Date());
    } catch { /* clock repaint is best-effort */ }
  };
  const clockTimer = setInterval(clockTick, 1000);
  if (typeof clockTimer === 'object' && clockTimer && typeof clockTimer.unref === 'function') {
    clockTimer.unref();
  }

  // H hide (v1 parity: root.classList ops-hud--hidden), input-guarded.
  let hidden = false;
  const setHidden = (v) => {
    hidden = v;
    root.classList.toggle('ops-hud--hidden', v);
  };
  const onHideKey = (e) => {
    if (e.key !== 'h' && e.key !== 'H') return;
    if (isFormTarget(e)) return;
    setHidden(!hidden);
  };
  window.addEventListener('keydown', onHideKey);

  // Numeric 1-3 level shortcut (v1 parity), input-guarded; twin owns camera.
  const onLevelKey = (e) => {
    if (isFormTarget(e)) return;
    const name = LEVEL_NUM[e.key];
    if (name) onLevel(name);
  };
  window.addEventListener('keydown', onLevelKey);

  return {
    els: { ...furniture.els, ...overlays.els, drawer, drawerRail, drawerTabs },
    /* Drawer API: main.js mounts each panel into els.drawer then attaches it
     * here so the panel is de-floated, keyed and given a close ×. */
    drawer: {
      el: drawer,
      rail: drawerRail,
      tabs: drawerTabs,
      attach: attachDrawerPanel,
      open: setDrawerOpen,
      close: () => setDrawerOpen(null),
      toggle: toggleDrawer,
      isOpen: () => drawerOpen,
    },
    closePopovers: overlays.closePopovers,
    dispose() {
      clearInterval(clockTimer);
      window.removeEventListener('keydown', onHideKey);
      window.removeEventListener('keydown', onLevelKey);
      try {
        overlays.dispose();
      } catch { /* overlay teardown is best-effort */ }
      root.remove();
    },
  };
}
