/* Safepipe Ops3D Ring-2 — src/ring2/main.js (Phase 3, Task 8/9 wiring).
 * Harness entry for /ops3d-ring2.html. Wires mapbase (ground) + overlays
 * (transparent twin) + mix (one slider) + per-frame sync (twin -> map).
 *
 * Camera authority is the twin orbit at EVERY mix: each frame the twin
 * pose drives the map via applyTwinToMap with the twin's own viewport/fov
 * so zoom parity holds. The map is constructed non-interactive and the
 * twin canvas stays pointer-interactive at all mixes, so satellite mode
 * (mix 0) orbits exactly like twin mode — OrbitControls always receives
 * input and the map follows via sync, never fighting it with native
 * handlers. Mix consumes the same pose's pitch for the TOP-only
 * satellite rule.
 * Exposes window.__ring2 { map, twin, mix, getPose, setMix } for the probe
 * lane, screenshots, and console driving.
 * [plan:2026-10-10_191500-ops3d-ring2-seamless-redo.md#phase-3]
 */
import * as maplibregl from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { VEX, SANGACHAL } from './site.js';
import { ensureField, getStatus } from './field.js';
import { mountMapBase, assertTerrainOn, releaseMap, sampleBasemapTone } from './mapbase.js';
import { applyTwinToMap, assertTerrainVex, pitchForPose, bearingForPose, groundResForZoom, niceScale, MAP_TRUE_FOV_DEG, TWIN_MAX_RANGE_M, aspectMismatch } from './sync.js';
import { createOverlayTwin } from './overlays.js';
import * as THREE from 'three';
import { buildT0, buildT1, buildBackdrops } from './facilities/index.js';
import { mountOsmMassing, hideBuildingHairlines } from './facilities/osm-massing.js';
import { sampleH } from './field.js';
import { mountVectorsFromData } from './vectors.js';
import { mountMixBar, loadMix } from './mix.js';
import { buildRingHud } from './hud.js';
import { mountSim } from './sim/mount.js';
import { loadRegistry } from './assets/registry.js';
import { createAssetPicker } from './assets/pick.js';
import { mountAssetPanel } from './assets/panel.js';
import { labelOf } from './assets/contract.js';
import { focusPoseFor, FOCUS_TOLERANCE_PX } from './ops/focus.js';
import { createTwinOpsLayer } from './ops/twin-layer.js';
import { mountOpsPanel } from './ops/ops-panel.js';
import { markerSetStats } from './ops/markers.js';
import {
  emptyOpsState, mergeOpsState, readOpsState, writeOpsState,
} from './ops/state.js';
import { workOrderById } from './ops/workorders.js';
import { parseAssetParam, parseWoParam } from '../map/twinlink.js';
import { createTimeFeed } from './time/feed.js';
import { mountTimeBar } from './time/hud-time.js';
import { createSceneTimeLayer } from './time/scene-time.js';
import { createLiveSource, LIVE_REFRESH_MS } from './time/live.js';
import { WORK_ORDERS } from './time/work-orders.js';
import { createSoundEngine } from './sound.js';
import { createActionPipeline } from './ops/actions.js';
import { mountActionsPanel } from './ops/actions-panel.js';
import { loadFixture as loadWeatherFixture } from './feeds/weather.js';
import { loadFixture as loadSeismicFixture } from './feeds/seismic.js';
import { scaleForLevel } from './hud-furniture.js';
import { parseSectorQuery, resolveSector, TWIN_CLOSE_MSG, TWIN_READY_MSG, TWIN_FULLSCREEN_MSG, frameTarget, frameRange, clampHandoffRange, holdPolarForFrame, easeInOutCubic, easeInOutSmoother, buildTwinCloseMessage, buildTwinReadyMessage, buildTwinPaintedMessage, firstPaintDue, isTwinCloseMessage, isTwinFullscreenMessage, reversePlanForPhase, twinHoldPoseMatch, twinHoldPoseError, precacheStatus, toneGradeForMix, HANDOFF_PREWARM_MIN_FRAMES, READY_SETTLE_FRAMES, HANDOFF_HOLD_MS, HANDOFF_SWOOP_MS, HANDOFF_PUSH_MS, HANDOFF_REVERSE_MS, HANDOFF_START_MIX, HANDOFF_END_MIX, handoffRangeForFrame, HANDOFF_ISO_POLAR_DEG, isAtMaxZoom, scrubProgressForWheel, scrubProgressForWalk, scrubEntryForDelta, poseForScrubProgress, TWIN_SCRUB_PINCH_ENTER_PX, scrubTotalMs, buildForwardLegs, fwdProgressForStagedS, forwardRingPForProgress, poseAtIsoPolar, isTwinStagedMessage, isTwinRetargetMessage, parseTwinRetargetFrame, fwdStagedOwnsIntro, fwdAutoplayHeld, TWIN_FWD_REVEAL_START_PX, terminalPoseForAnchor, handoffRefitDue, poseAtAnchor, twinContentPass, frameAnchorOnSite, twinContentVerdict, TWIN_CONTENT_MIN_MIX, stagedReleaseAnchors, poseAtRangePure } from './sector.js';
import { isSizedWH, waitForSized } from './sizeGate.js';
import { overlayPaintsNow, renderDue, sampleDue } from '../map/frame-pacing.js';
/* Namespace read of the inbound stage table (Handoff-6-closewalk): the
 * generic reverse walker resolves stage ORDER + values through here so a
 * Lane A constant move applies with no further edits. Named imports above
 * stay the static contract; this is the forward-compatible lookup. */
import * as sectorNs from './sector.js';
import { Z_HANDOFF } from '../map/scrolltrigger.js';
import {
  createCtxMon,
  ctxLive,
  ctxLost,
  ctxRestored,
  mapLostPending,
  noteMapAdopted,
  killGL,
  pxToken,
  ctxToken,
  cxlToken,
  tileToken,
  ldTerrToken,
  effToken,
} from './ctxmon.js';
/* Task-31 perf close-out: shared pixel cap, ?post=0 safe no-op, reduced-
 * motion gates, instance/draw-call budgets + the one boot line.
 * [plan:2026-10-11_202541-ops3d-v3-realworld-iteration.md#phase-06] */
import {
  PIXEL_RATIO_CAP,
  parsePostEnabled,
  prefersReducedMotion,
  reducedLegMs,
  progressForMotion,
  mixForMotion,
  countSceneInstances,
  perfBudgetVerdict,
  buildRing2BootLog,
} from './perf-budgets.js';

const el = document.getElementById('ring2-dev');
if (!el) throw new Error('ring2 harness: #ring2-dev missing');

// Dev + build worker: vite serves the real worker file as an asset URL.
// (mapbase.js owns the map; this only pins the global worker config the
// map constructor reads. Without it, vite-dev 404s the derived worker.)
if (maplibregl?.config) maplibregl.config.WORKER_URL = workerUrl;

el.innerHTML =
  '<div class="ring2-map" data-ring2="map"></div>' +
  '<div class="ring2-twin" data-ring2="twin-wrap"></div>' +
  '<div class="ring2-bar" data-ring2="bar"></div>' +
  '<div class="ring2-status" data-ring2="status" aria-live="polite"></div>';

let mapDiv = el.querySelector('[data-ring2="map"]');
const twinDiv = el.querySelector('[data-ring2="twin-wrap"]');
const barDiv = el.querySelector('[data-ring2="bar"]');
const statusDiv = el.querySelector('[data-ring2="status"]');
// Console mirror of the (now hidden) status chip: log only on change so the
// 500 ms paint loop never spams. Owner steer 2026-10-12: subtext is
// console-only, never painted.
let lastConsoleStatus = '';

/* Twin vertical fov === the MapLibre camera's true fov (sync.js
 * MAP_TRUE_FOV_DEG, pinned to maplibre-gl 6.13.0 transform_helper.ts
 * _fovInRadians 0.6435011087932844 ≈36.87°). The Map class has no public
 * fov setter, so the twin adopts the map — FOV 60 agreed with the map only
 * at nadir and drifted tens of px oblique (owner rotate/tilt finding).
 * [plan:2026-10-11_202541-ops3d-v3-realworld-iteration.md#phase-00] */
const FOV_DEG = MAP_TRUE_FOV_DEG;
// Bump on every user-visible Ring-2 change: proves from a screenshot alone
// which build Safari actually ran (stale-build confusion ends here).
const BUILD_ID = 'b67twinentry';
/* Task-31 boot flags (module scope so frameOnce + probe share them):
 * - ?post=0 is a SAFE NO-OP: ring2 has no post chain (every frame is a
 *   direct render), so the flag is parsed + reported in the boot line and
 *   otherwise changes nothing — ?post=0 boots exactly like ?post=1.
 * - reducedMotion collapses the timed intro hold, the autoplay advance and
 *   the dissolve legs to their settled ends (gated in driveHandoff). */
let postEnabled = true;
try {
  postEnabled = parsePostEnabled(typeof location !== 'undefined' ? location.search : '');
} catch { postEnabled = true; }
let reducedMotion = false;
try {
  reducedMotion = prefersReducedMotion();
} catch { reducedMotion = false; }
// Once-per-boot perf line guard (emitted after the first real GL paint so
// drawCalls/tris are renderer-measured, not estimated).
let perfBootLogged = false;
/* Task-31: the single boot log line — pixel cap + ?post flag reading +
 * reduced-motion reading + instance/draw-call totals + frame-budget
 * verdict. Runs once per boot, right after the first real GL paint.
 * Telemetry text only (never layout/DOM/network); never breaks boot. */
function logPerfBootOnce() {
  if (perfBootLogged) return;
  perfBootLogged = true;
  try {
    const census = countSceneInstances(twin?.scene);
    let drawCalls = null;
    let triangles = null;
    try {
      const info = twin?.renderer?.info?.render;
      if (info) {
        if (Number.isFinite(Number(info.calls))) drawCalls = Number(info.calls);
        if (Number.isFinite(Number(info.triangles))) triangles = Number(info.triangles);
      }
    } catch { /* renderer unreadable — fall back below */ }
    // No batching anywhere in the twin scene: 1 mesh ~= 1 draw call, so the
    // mesh census is the honest fallback before/without GL info.
    if (drawCalls === null) drawCalls = census.meshes;
    const verdict = perfBudgetVerdict({
      meshes: census.meshes,
      instancedItems: census.instancedItems,
      drawCalls,
      triangles,
    });
    // eslint-disable-next-line no-console
    console.info(buildRing2BootLog({
      pixelCap: PIXEL_RATIO_CAP,
      postEnabled,
      reducedMotion,
      meshes: census.meshes,
      instancedItems: census.instancedItems,
      drawCalls,
      triangles,
      verdict,
    }));
  } catch { /* the boot line never breaks boot */ }
}
// Shared GL-context + tile telemetry registry (see ctxmon.js: one
// real-Safari screenshot of the six tokens discriminates every hypothesis
// in the defect-hunt report).
const mon = createCtxMon();
try {
  window.__ring2ctx = mon;
} catch { /* diag ref only */ }
let map = null;
let twin = null;
let mixCtl = null;
let vexWarned = false;
let aspectWarned = false;
// Frame heartbeat (module scope so paintStatus can read it): counts twin
// frames, keeps the first frame error. -1 = loop not started yet.
let twinFrames = -1;
let twinErr = null;
// First-painted post (once per boot): the render loop has painted PREWARM
// frames — Lane A may reveal on this when ready-match cannot agree.
let paintedPosted = false;
let paintT0 = 0;
// Sticky map failure: the 500ms paintStatus interval rebuilds the status
// line, so a one-shot map FAILED write would be erased within a blink.
// Kept here, painted every tick until the map lands.
let mapFatal = null;
// Zero-canvas escalation state (see paintStatus heal): counts consecutive
// 500ms ticks where resize() can't unstick a 0x0 canvas.
let mapZeroTicks = 0;
let remounts = 0;
let remounting = false;
// Stuck-at-zero forensics: resize attempts, last resize() error, and whether
// the fresh-container last resort has fired — all surfaced in the status bar.
let mapResizes = 0;
let mapResizeErr = null;
let freshContainerTried = false;
// Bridge: remountMap lives in boot() closure (needs mapDiv/mixCtl);
// paintStatus is module scope, so boot hands it a callable here.
let requestRemount = null;
let requestFreshContainer = null;
// Per-adoption teardown handles from mountMapBase: dispose() stops the
// instance's heal timer + RO + window listeners (P9), isCtxLost reports a
// lost GL context (skip loseContext churn on teardown when already lost).
let mapTeardown = null;
// Slow-lane retry (P4 terminal-STUCK0 fix): after the 2+1 budget is spent,
// keep one retry per 30 s while the canvas is stuck or the context is lost
// in a sized container. Alternates remount / fresh-div; counted in-status.
let slowRemounts = 0;
let lastSlowRemount = 0;
const SLOW_RETRY_MS = 30000;
// Twin re-size tracker (P6): container dims at the last twin.onResize() —
// a changed box re-kicks the twin from the status tick (cheap, idempotent).
let lastTwinWH = '';
// Hidden->sized budget re-arm: a gallery iframe flickering hidden again
// burns the old budget on a 0x0-born instance. When the container comes
// back sized after having been hidden, the escalation counters reset so a
// fresh ladder is available for the fresh visibility.
let wasHidden = false;
let rearmed = 0;
// First-mount gate: true while boot waits for a non-zero container.
let waitingViewport = false;
// Post-remount verify tokens: each adopt bumps adoptSeq so a stale verify
// tick can't fire against a newer instance.
let adoptSeq = 0;

/* ---- Phase 02/03 live UI (lane-ui) --------------------------------------
 * Asset registry + picker + panel, and the 30-day time feed + bar. Every
 * init step is guarded: a missing fixture or a failed registry fetch leaves
 * the UI hidden/empty (honest labels) and only console.warns — boot, the
 * twin and the map never depend on any of it. Module scope so the
 * window.__ring2 getters below can hand the async results to probes.
 * [plan:2026-10-13_233337-ops3d-twin-work.md#phase-02|#phase-03] */
let assetRegistry = null;
let assetPicker = null;
let assetPanel = null;
let assetHighlight = null;
// Phase 05 ops layer: spatial markers/crews + the WO/crew HUD list.
let opsLayer = null;
/* Explicit OPS switch (hud-overlays.js broadcasts `ops3d:ops-toggle`). The
 * switch is the ONLY enable: markers are hidden by default, and true forces
 * them on at any zoom while the twin-mode predicate holds (mix >= 50). false
 * hides. The flag is kept even when the layer has not mounted yet (hidden
 * prewarm / late open), so the post-create call below can apply it. */
let opsForced = false;
try {
  if (typeof window !== 'undefined') {
    window.addEventListener('ops3d:ops-toggle', (event) => {
      opsForced = !!event?.detail?.on;
      try { opsLayer?.setActive?.(opsForced); } catch { /* layer is best-effort */ }
    });
  }
} catch { /* listener is best-effort */ }
let opsPanel = null;
let opsSelection = emptyOpsState();
let timeFeed = null;
let timeBar = null;
/* HUD handle (boot-scoped build) so the async UI mounts below can join the
 * HUD's bottom-right overlay stack instead of appending to the page root. */
let hudRef = null;
let lastTimeState = null;
let lastTimeLive = true;
let sceneTimeLayer = null;
let liveSource = null;
let registryPromise = null;
let assetPointerDown = null;
let assetTargetListeners = null;

/* ---- Phase 05 Tasks 29/30 live surfaces ----------------------------------
 * soundRef: the one audio bus (silent until a gesture arms it).
 * opsPipeline / actionsPanel: the approval-gated action list + audit panel.
 * Module scope so window.__ring2 can hand all three to probes.
 * [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05] */
let soundRef = null;
let opsPipeline = null;
let actionsPanel = null;
/* Set inside boot(): ends the boot handoff flight so a FOCUS pose is not
 * re-pinned to the ring hold on the next frame. */
let cancelAssetFlight = null;

/** Load the committed registry once; failure is a warn + null, never a throw. */
function ensureRegistry() {
  if (registryPromise) return registryPromise;
  registryPromise = loadRegistry()
    .then((registry) => {
      assetRegistry = registry;
      // Probe surface for other lanes (sim incident mapping): the array and
      // the registry itself. `assets` stays the registry getter on __ring2 —
      // never assign to it.
      try {
        if (typeof window !== 'undefined' && window.__ring2) {
          window.__ring2.assetList = registry?.list ?? [];
          window.__ring2.registry = registry;
        }
      } catch { /* probe write is best-effort */ }
      return registry;
    })
    .catch((err) => {
      // eslint-disable-next-line no-console
      console.warn('[ring2] asset registry unavailable — panel stays hidden:', err?.message ?? err);
      return null;
    });
  return registryPromise;
}

/** Ground height at a local twin x/z (metres, VEX-scaled), 0 when unknown. */
function assetGroundY(x, z) {
  try {
    return sampleH(x, z) * VEX;
  } catch {
    return 0;
  }
}

function clearAssetHighlight() {
  if (!assetHighlight) return;
  const parts = [assetHighlight.box, assetHighlight.ring].filter(Boolean);
  for (const obj of parts) {
    try {
      twin?.scene?.remove(obj);
      obj.geometry?.dispose?.();
      obj.material?.dispose?.();
    } catch { /* highlight teardown is best-effort */ }
  }
  assetHighlight = null;
}

/**
 * Selection highlight: a bright box frame (depth-test OFF so the far side is
 * never buried in the tank shell) plus a flat ground ring at the asset base
 * (RingGeometry, DoubleSide, depthWrite off) so the selection reads at 2.6 km
 * and at 700 m alike. Both exist only while a record is selected — idle adds
 * zero draw calls.
 */
function setAssetHighlight(record) {
  clearAssetHighlight();
  const b = record?.bounds;
  if (!b || !twin?.scene) return null;
  try {
    const y0 = Math.min(
      assetGroundY(b.minX, b.minZ), assetGroundY(b.maxX, b.maxZ),
      assetGroundY(b.minX, b.maxZ), assetGroundY(b.maxX, b.minZ),
    );
    const w = b.maxX - b.minX;
    const d = b.maxZ - b.minZ;
    const h = Number.isFinite(record.h) ? record.h : 6;
    const cx = (b.minX + b.maxX) / 2;
    const cz = (b.minZ + b.maxZ) / 2;

    const box = new THREE.Box3(
      new THREE.Vector3(b.minX, y0, b.minZ),
      new THREE.Vector3(b.maxX, y0 + h, b.maxZ),
    );
    const helper = new THREE.Box3Helper(box, 0x43a9ef);
    helper.name = 'asset-highlight';
    helper.material.depthTest = false;
    helper.material.depthWrite = false;
    helper.material.transparent = true;
    helper.material.opacity = 0.95;
    helper.renderOrder = 999;
    twin.scene.add(helper);

    const outer = Math.max(Math.max(w, d) / 2, 3) * 1.35;
    const inner = outer * 0.82;
    const ringGeo = new THREE.RingGeometry(inner, outer, 48);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x43a9ef,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.name = 'asset-ring';
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(cx, y0 + 0.35, cz);
    ring.renderOrder = 4;
    twin.scene.add(ring);

    assetHighlight = { box: helper, ring };
    return assetHighlight;
  } catch {
    return null;
  }
}

/**
 * FOCUS: park the orbit on a record's anchor at a range derived from the
 * record's own size via the pure ops/focus.js law — max(w,d,h) * 4 + 300 m,
 * clamped 450..2600 — so a 96 m tank lands ~690 m out and a shed ~580 m,
 * never the old fixed 2.4 km overview. OrbitControls.minDistance is lowered
 * to 250 m at asset mount so the rails cannot clamp the close pose back out.
 */
function focusAsset(record) {
  try {
    if (!record || !twin?.camera || !twin?.controls) return null;
    // The boot handoff pins the camera every frame while it owns the flight;
    // release it first or the focus pose is overwritten on the next frame.
    try {
      cancelAssetFlight?.();
    } catch { /* flight cancel is best-effort */ }
    const tx = Number(record.x);
    const tz = Number(record.z);
    if (!Number.isFinite(tx) || !Number.isFinite(tz)) return null;
    const ty = assetGroundY(tx, tz);
    const pose = focusPoseFor(record, {
      groundY: ty,
      minDistance: twin.controls.minDistance,
    });
    if (!pose) return null;
    twin.controls.target.set(pose.target.x, pose.target.y, pose.target.z);
    twin.camera.position.set(pose.position.x, pose.position.y, pose.position.z);
    twin.updateControls();
    const view = twin.getPose();
    return { target: pose.target, range: pose.range, span: pose.span, pose: view };
  } catch {
    return null;
  }
}

/** Focus an arbitrary world point (crew positions have no registry record). */
function focusPoint(x, z, range = 700) {
  try {
    if (!twin?.camera || !twin?.controls) return null;
    const tx = Number(x);
    const tz = Number(z);
    if (!Number.isFinite(tx) || !Number.isFinite(tz)) return null;
    try { cancelAssetFlight?.(); } catch { /* flight cancel is best-effort */ }
    const ty = assetGroundY(tx, tz);
    const r = Math.max(250, Math.min(2600, Number(range) || 700));
    const azim = (-45 * Math.PI) / 180;
    const polar = (58 * Math.PI) / 180;
    const sp = Math.sin(polar);
    const cp = Math.cos(polar);
    twin.controls.target.set(tx, ty, tz);
    twin.camera.position.set(
      tx + r * sp * Math.sin(azim),
      ty + r * cp,
      tz + r * sp * Math.cos(azim),
    );
    twin.updateControls();
    return { target: { x: tx, y: ty, z: tz }, range: r };
  } catch {
    return null;
  }
}

/**
 * THE selection path (Phase 05). A marker, a facility pick, a search result
 * and a WO row all land here: panel + selection ring + time-bar readout +
 * ops highlight + persisted map<->twin state. `focus` optionally runs the
 * FOCUS pose. Hover previews deliberately do NOT call this (no time-bar
 * churn, no persistence).
 */
function applySelection(record, { wo = undefined, source = 'marker', focus = false, persist = true } = {}) {
  if (!record) return null;
  try {
    const nextWo = wo === undefined ? (opsSelection.wo ?? null) : wo;
    opsSelection = mergeOpsState(opsSelection, { asset: record.key, wo: nextWo });
    assetPanel?.show?.(record);
    setAssetHighlight(record);
    timeBar?.selectAsset?.(record);
    opsLayer?.setSelected?.(record.key, opsSelection.wo);
    opsPanel?.setSelected?.(opsSelection);
    if (persist) writeOpsState(opsSelection);
    const out = {
      key: record.key,
      title: labelOf(record),
      cls: record.cls,
      tier: record.tier,
      source: record.source,
      selectionSource: source,
      wo: opsSelection.wo,
      coords: `${Number(record.lat).toFixed(6)}, ${Number(record.lon).toFixed(6)}`,
    };
    if (focus) out.focus = focusAsset(record);
    return out;
  } catch {
    return null;
  }
}

/** Show the panel (and highlight) for a registry key. Probe: __ring2.selectAsset. */
function selectAsset(key, opts = {}) {
  try {
    const record = assetRegistry?.byKey?.get?.(key);
    if (!record) return null;
    return applySelection(record, { ...opts, source: opts.source ?? 'api' });
  } catch {
    return null;
  }
}

/** Hover preview: panel + ring only, no time-bar write, no stored selection. */
function hoverAsset(record) {
  try {
    if (!record) {
      // Restore the committed selection when the pointer leaves the marker.
      const current = opsSelection.asset ? assetRegistry?.byKey?.get?.(opsSelection.asset) : null;
      if (current) {
        assetPanel?.show?.(current);
        setAssetHighlight(current);
      }
      return null;
    }
    assetPanel?.show?.(record);
    setAssetHighlight(record);
    return record.key;
  } catch {
    return null;
  }
}

/** Pick at a client (CSS-pixel) point, then show/hide the panel. */
function pickAt(clientX, clientY) {
  try {
    if (!assetPicker || !twin?.canvas) return null;
    const canvas = twin.canvas;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    assetPicker.setViewport?.(rect.width, rect.height);
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -(((clientY - rect.top) / rect.height) * 2 - 1);
    const hit = assetPicker.pick(ndcX, ndcY);
    if (!hit) {
      assetPanel?.hide?.();
      clearAssetHighlight();
      return null;
    }
    const out = applySelection(hit.record, { source: 'pick' });
    if (!out) return null;
    return { key: hit.key, title: out.title, distance: hit.distance };
  } catch {
    return null;
  }
}

/** WO row / marker: select the WO's asset (and the WO) then focus it. */
function selectWorkOrder(wo, record = null, { focus = false } = {}) {
  try {
    const fixture = wo?.id ? (workOrderById(wo.id) ?? wo) : wo;
    if (!fixture) return null;
    const asset = record ?? assetRegistry?.byKey?.get?.(fixture.assetKey) ?? null;
    if (!asset) return null;
    const out = applySelection(asset, {
      wo: fixture.id,
      source: 'work-order',
      focus,
    });
    if (out) out.workOrder = fixture.id;
    return out;
  } catch {
    return null;
  }
}

/** Crew row / marker: highlight and centre the modelled crew. */
function selectCrew(state) {
  try {
    if (!state || !Number.isFinite(Number(state.x))) return null;
    opsLayer?.setCrewFocus?.(state.id);
    const focus = focusPoint(state.x, state.z, 620);
    return { id: state.id, label: state.label, x: state.x, z: state.z, focus };
  } catch {
    return null;
  }
}

/** Scrubbed history instant (live clock off until LIVE is re-armed). */
function setTime(day) {
  try {
    if (!timeFeed) return null;
    const n = Number(day);
    const d = Number.isFinite(n) ? Math.max(0, Math.min(timeFeed.historyDays ?? 30, n)) : 0;
    const state = timeFeed.at(d);
    lastTimeState = state;
    lastTimeLive = false;
    applyTimeScene(state);
    opsPanel?.setDay?.(d);
    opsPanel?.setFeedState?.(state);
    opsLayer?.setDay?.(d);
    timeBar?.render?.(state, { live: false });
    return state;
  } catch {
    return null;
  }
}

/** Push one feed state into the 3D consumer. Never throws (scene optional). */
function applyTimeScene(state) {
  try {
    sceneTimeLayer?.apply?.(state);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[ring2] scene time layer skipped a state:', err?.message ?? err);
  }
}

function getTimeState() {
  return lastTimeState;
}

/** Pointer picking: primary-button click under 6 px (a drag is an orbit). */
function wireAssetPointer() {
  const canvas = twin?.canvas;
  if (!canvas || assetTargetListeners) return;
  const onDown = (e) => {
    if (!e || e.button !== 0) return;
    assetPointerDown = { x: e.clientX, y: e.clientY, id: e.pointerId };
  };
  const onUp = (e) => {
    if (!e || e.button !== 0 || !assetPointerDown) return;
    if (e.pointerId !== undefined && assetPointerDown.id !== undefined && e.pointerId !== assetPointerDown.id) return;
    const dx = e.clientX - assetPointerDown.x;
    const dy = e.clientY - assetPointerDown.y;
    assetPointerDown = null;
    if (Math.hypot(dx, dy) > 6) return; // orbit drag, not a pick
    pickAt(e.clientX, e.clientY);
  };
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointerup', onUp);
  assetTargetListeners = { canvas, onDown, onUp };
}

/**
 * Is the parent overlay actually painting this frame? Read-only, no layout.
 * The parked/prewarm shell (display:none) answers false: the twin is loaded
 * but not shown, so OPS work must not start yet.
 */
function twinOverlayPaints() {
  try {
    const fe = window.frameElement;
    const rootEl = fe && fe.parentElement;
    if (!rootEl) return true; // standalone page: always visible
    const parked = !!(rootEl.classList && rootEl.classList.contains('parked'));
    const raw = rootEl.style ? rootEl.style.opacity : '';
    return overlayPaintsNow({
      hidden: typeof rootEl.hasAttribute === 'function' ? rootEl.hasAttribute('hidden') : false,
      prewarm: parked || !!(rootEl.classList && rootEl.classList.contains('prewarm')),
      closing: !!(rootEl.classList && rootEl.classList.contains('closing')),
      opacity: raw === '' || raw == null ? null : raw,
    });
  } catch { return true; }
}

/** Wait (bounded, timer-based: rAF may be suspended while parked) until the
 * overlay paints. Resolves true when visible, false on timeout. */
function waitForTwinVisible(timeoutMs = 8000) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const tick = () => {
      if (twinOverlayPaints()) { resolve(true); return; }
      if (Date.now() - t0 >= timeoutMs) { resolve(false); return; }
      setTimeout(tick, 150);
    };
    tick();
  });
}

/**
 * Async Phase 02/03 UI boot. Runs after the twin/HUD exist and after
 * window.__ring2 is published; every await is wrapped so a failed registry or
 * fixture only console.warns (panel hidden, labels "—"), never a page error.
 */
async function initTwinUi() {
  const root = (el && el.querySelector('.ops-hud')) || el;
  /* Right drawer host (OPS, APPROVAL, SIMULATION). ONE absolute child of the
   * HUD so the three panels share the right edge above the SAT/TWIN mix
   * slider and only the selected one shows; fall back to the root element
   * when the HUD (or an older build of it) has no drawer. */
  const drawerHost = hudRef?.els?.drawer || root;
  const drawer = hudRef?.drawer ?? null;
  const registry = await ensureRegistry();

  /* Asset focus needs to get closer than the twin's 1.5 km orbit floor, so
   * lower the rail to 250 m for this page (PAGE-level side effect: free orbit
   * can now dive to 250 m as well; the twin's terrain dive clamp at 800 m is
   * no longer the binding limit). The ceiling is untouched. */
  try {
    if (twin?.controls) twin.controls.minDistance = 250;
  } catch { /* rails stay as-is if controls are missing */ }

  // ---- Phase 02: panel (always present, hidden) + zero-draw picker --------
  try {
    assetPanel = mountAssetPanel(root, {
      registry,
      onFocus: focusAsset,
      onSelect: (record) => applySelection(record, { source: 'search' }),
      onClose: clearAssetHighlight,
    });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[ring2] asset panel unavailable:', err?.message ?? err);
  }
  if (registry) {
    try {
      assetPicker = createAssetPicker({
        registry,
        camera: twin.camera,
        scene: twin.scene,
        width: twinDiv.clientWidth || 1440,
        height: twinDiv.clientHeight || 900,
      });
      wireAssetPointer();
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn('[ring2] asset picker unavailable:', err?.message ?? err);
    }
  }

  /* ---- Phase 05: spatial ops layer + WO/crew list -----------------------
   * Markers/crews project from the twin camera every frame; the list is the
   * text side of the same fixtures. Both are additive: a failure here leaves
   * the Phase 02/03 UI exactly as it was.
   * OPS ON VISIBLE ONLY (owner): a hidden prewarm (parked/opacity 0) must not
   * start the ops vectors, crew ticks or road graph — they belong to the
   * visible site view. Wait for the first painted frame, then mount. */
  if (registry) {
    /* Bounded long wait (300 s): a twin opened later (deep link, parked tab
     * restored) must still mount the layer. On timeout the gate marker below
     * records the honest skip and the layer stays unmounted. */
    try { await waitForTwinVisible(300000); } catch { /* visibility probe is best-effort */ }
    if (!twinOverlayPaints()) {
      try { (window.__ring2opsGate = { mounted: false, reason: 'hidden-prewarm' }); } catch { /* probe cosmetic */ }
      return;
    }
  }
  if (registry) {
    try {
      opsLayer = createTwinOpsLayer({
        container: twinDiv?.parentElement ?? el,
        camera: twin.camera,
        registry,
        yAt: (x, z) => assetGroundY(x, z),
        onSelect: (record) => applySelection(record, { source: 'marker' }),
        onHover: (record) => hoverAsset(record),
        onWorkOrder: (wo, record) => selectWorkOrder(wo, record, { focus: true }),
        onCrew: (state) => selectCrew(state),
        /* Twin mode only: mix 0 = satellite, 100 = twin. A forced-on layer
         * is evaluable at ANY parent-map zoom; the 50 floor just keeps ops
         * off the satellite photo. Absent/NaN mix counts as twin. */
        isActive: () => {
          const m = mixCtl?.getMix?.();
          return !Number.isFinite(m) || m >= 50;
        },
      });
      /* A switch press before the layer mounted (hidden prewarm, late open)
       * still wins: apply the kept force now. */
      if (opsForced) opsLayer.setActive(true);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn('[ring2] ops layer unavailable:', err?.message ?? err);
    }
    try {
      opsPanel = mountOpsPanel(drawerHost, {
        registry,
        onWorkOrder: (wo, record) => selectWorkOrder(wo, record, { focus: true }),
        onCrew: (state) => selectCrew(state),
        getCrewStates: () => opsLayer?.crewStates?.() ?? [],
      });
      drawer?.attach?.('ops', opsPanel?.els?.panel);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn('[ring2] ops panel unavailable:', err?.message ?? err);
    }
  }

  // ---- Phase 05 Task 29: approval-gated actions + audit -------------------
  try {
    opsPipeline = createActionPipeline({ workOrders: WORK_ORDERS, registry });
    actionsPanel = mountActionsPanel(drawerHost, {
      pipeline: opsPipeline,
      onEvent: ({ phase, ok }) => {
        if (!soundRef) return;
        if (!ok) {
          soundRef.play('pulse'); // refused gate: low thump, never a success chime
          soundRef.tactile(24);
        } else if (phase === 'execute') {
          soundRef.play('chime');
          soundRef.tactile(18);
        } else if (phase === 'approve') {
          soundRef.play('confirm');
          soundRef.tactile();
        } else {
          soundRef.play('pulse');
        }
      },
    });
    drawer?.attach?.('approval', actionsPanel?.els?.panel);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[ring2] action pipeline unavailable:', err?.message ?? err);
  }

  // ---- Phase 03: 30-day feed + bar ---------------------------------------
  let feed = null;
  let weatherFixture = null;
  let seismicFixture = null;
  try {
    const [weather, seismic] = await Promise.all([
      loadWeatherFixture().catch(() => null),
      loadSeismicFixture().catch(() => null),
    ]);
    weatherFixture = weather;
    seismicFixture = seismic;
    feed = createTimeFeed({
      assets: registry?.list ?? [],
      weather,
      quakes: seismic?.quakes ?? [],
      workOrders: WORK_ORDERS,
    });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[ring2] time feed unavailable — bar mounts empty:', err?.message ?? err);
  }
  if (!feed) {
    // Honest empty feed: no assets, no weather, no quakes, no WOs -> labels "—".
    try {
      feed = createTimeFeed({ assets: [], weather: null, quakes: [], workOrders: [] });
    } catch { feed = null; }
  }
  if (!feed) return;
  timeFeed = feed;

  /* Phase 03 scene consumer: the feed state now reaches the twin (degraded
   * asset rings, WO markers, wind streaks, temperature light, quake
   * epicentres with a gated pulse). Markers fade with the mix so satellite
   * mode keeps its photo. Guarded: a failed layer never breaks the bar. */
  try {
    if (twin?.scene) {
      sceneTimeLayer = createSceneTimeLayer({
        scene: twin.scene,
        registry,
        groundY: (x, z) => assetGroundY(x, z),
        getMix: () => (mixCtl?.getMix ? mixCtl.getMix() : 100),
      });
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[ring2] scene time layer unavailable:', err?.message ?? err);
  }

  try {
    timeBar = mountTimeBar(root, {
      feed,
      registry,
      onState: (state, meta) => {
        lastTimeState = state;
        lastTimeLive = !!meta?.live;
        applyTimeScene(state);
        if (meta?.live) {
          const liveDay = timeFeed?.historyDays ?? 30;
          opsLayer?.setDay?.(liveDay);
          opsPanel?.setDay?.(liveDay);
        }
      },
    });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[ring2] time bar unavailable:', err?.message ?? err);
  }

  /* Phase 03 live wiring: the bar's live tick asked the feed for "now";
   * nothing ever asked the network. Refresh both keyless endpoints on a slow
   * cadence and hand the results to the feed — the next 1 s tick paints them.
   * Offline/failed fetch falls back to the loaded fixtures (live.js labels
   * the source, never claims live). */
  try {
    liveSource = createLiveSource({
      fallbackWeather: weatherFixture,
      fallbackQuakes: seismicFixture?.quakes ?? [],
    });
    const refreshLive = () => {
      liveSource.refresh()
        .then((out) => {
          if (!out) return;
          if (out.weather) feed.supplyLiveWeather(out.weather);
          if (Array.isArray(out.quakes) && out.quakes.length) feed.setQuakes(out.quakes);
          // Repaint now so the first live reading does not wait for the tick.
          try {
            if (lastTimeLive && timeBar) timeBar.render(feed.liveAt(Date.now()), { live: true });
          } catch { /* a failed repaint retries on the next tick */ }
        })
        .catch(() => { /* live refresh is best-effort */ });
    };
    const firstTimer = setTimeout(refreshLive, 1500);
    firstTimer?.unref?.();
    const liveTimer = setInterval(refreshLive, LIVE_REFRESH_MS);
    liveTimer?.unref?.();
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[ring2] live feed wiring unavailable:', err?.message ?? err);
  }
  /* ---- Phase 05: restore the map<->twin selection -----------------------
   * URL wins (?asset=&wo= written by twinlink.twinUrl), then the shared
   * sessionStorage state (map marker click / prior twin selection). */
  try {
    const qAsset = parseAssetParam(location.search);
    const qWo = parseWoParam(location.search);
    const stored = readOpsState();
    const initial = qAsset
      ? { asset: qAsset, wo: qWo }
      : stored;
    if (initial.asset) {
      opsSelection = mergeOpsState(opsSelection, initial);
      selectAsset(initial.asset, { wo: initial.wo, source: 'restore' });
    } else if (initial.wo) {
      const fixture = workOrderById(initial.wo);
      if (fixture) selectWorkOrder(fixture);
    }
  } catch { /* restore is best-effort; the page stays usable */ }
}



function containerWH() {
  return [(mapDiv?.clientWidth | 0) || 0, (mapDiv?.clientHeight | 0) || 0];
}

// True while the map canvas exists but has zero pixels (stuck, not mounting:
// a mounting map has no canvas yet and reads map:-).
function isMapStuckZero() {
  try {
    const c = map?.getCanvas?.();
    return !!c && (((c.width | 0) === 0 || (c.height | 0) === 0));
  } catch {
    return false;
  }
}

function canvasDims() {
  let mapSize = 'map:-';
  try {
    const c = map?.getCanvas?.();
    if (c) {
      mapSize = `map:${c.width}x${c.height}`;
      if ((c.width | 0) === 0 || (c.height | 0) === 0) {
        // Zero-canvas diagnosis straight from any screenshot: container size
        // tells resize-vs-collapse apart (c:0x0 = layout collapse, no amount
        // of map.resize() can fix that; c:WxH = resize() misfiring).
        const w = mapDiv?.clientWidth | 0, h = mapDiv?.clientHeight | 0;
        mapSize += `(c:${w}x${h})`;
      }
    }
  } catch { /* pre-mount */ }
  let twinSize = 'twin:-';
  try {
    const c = twin?.canvas;
    if (c) twinSize = `twin:${c.width}x${c.height}`;
  } catch { /* pre-mount */ }
  return `${mapSize} ${twinSize}`;
}

/* Terrain state for the ld/terr token: off (no terrain), vex (live at the
 * shared VEX), mis (on but wrong exaggeration — sync would float/bury). */
function terrainState() {
  try {
    if (!map || typeof map.getTerrain !== 'function') return 'off';
    const t = map.getTerrain();
    if (!t) return 'off';
    return t.exaggeration === VEX ? 'vex' : 'mis';
  } catch {
    return 'off';
  }
}

function mapLoaded() {
  try {
    return !!map?.loaded?.();
  } catch {
    return false;
  }
}

function mapPixelRatio() {
  try {
    const pr = map?.getPixelRatio?.();
    return typeof pr === 'number' && Number.isFinite(pr) ? pr : null;
  } catch {
    return null;
  }
}

/* The six ship-first telemetry tokens (ctxmon.js): one screenshot
 * discriminates every defect-hunt hypothesis. All values already exist on
 * live handles — status text only, no layout/DOM/network changes. */
function telemetryTokens() {
  let cw = 0, ch = 0;
  try {
    const c = map?.getCanvas?.();
    if (c) {
      cw = c.width | 0;
      ch = c.height | 0;
    }
  } catch { /* pre-mount */ }
  const ew = mapDiv?.clientWidth | 0, eh = mapDiv?.clientHeight | 0;
  let dpr = 1;
  try {
    dpr = window.devicePixelRatio || 1;
  } catch { /* ssr-proof */ }
  const stored = mixCtl?.getMix?.() ?? loadMix(50);
  let eff = stored;
  try {
    eff = mixCtl?.getEffMix?.() ?? stored;
  } catch { /* pre-mount floor unknown */ }
  return (
    ` · ${pxToken({ cw, ch, ew, eh, dpr, pr: mapPixelRatio() })}` +
    ` · ${ctxToken(mon)}` +
    ` · ${cxlToken(mon)}` +
    ` · ${tileToken(mon)}` +
    ` · ${ldTerrToken({ loaded: mapLoaded(), terrain: terrainState() })}` +
    ` · mix:${stored} ${effToken(eff)}`
  );
}

function paintStatus() {
  if (!statusDiv) return;
  // Hidden->sized re-arm runs first: a container that was hidden and is
  // sized again gets a fresh escalation budget (the old one may have been
  // spent on a 0x0-born instance while hidden).
  try {
    const [rw, rh] = containerWH();
    if (!isSizedWH(rw, rh)) {
      wasHidden = true;
    } else if (wasHidden) {
      wasHidden = false;
      if (remounts > 0 || freshContainerTried || mapZeroTicks > 0) {
        remounts = 0;
        freshContainerTried = false;
        mapZeroTicks = 0;
        mapResizes = 0;
        mapResizeErr = null;
        rearmed++;
      }
    }
  } catch {
    /* re-arm is best-effort */
  }
  // Escalation ladder (shared by the zero-canvas and context-loss paths):
  // a wedged instance is torn down and rebuilt into the live container.
  // Budget: 2 remounts, then 1 fresh-div; past that the slow lane keeps
  // one retry per 30 s while stuck (P4 terminal-STUCK0 fix). A lost map
  // (P1/P2) escalates on restore or 5 s after loss — never via resize()
  // (that is the L3 brick). Twin size drift re-kicks twin.onResize.
  function escalate(reason) {
    if (remounting) return;
    const [vw, vh] = containerWH();
    if (!isSizedWH(vw, vh)) {
      mapZeroTicks = 0;
      return; // hidden again — wait for visibility
    }
    if (typeof requestRemount !== 'function') return;
    if (remounts < 2) {
      requestRemount(reason);
    } else if (typeof requestFreshContainer === 'function' && !freshContainerTried) {
      requestFreshContainer(reason);
    } else {
      const now = Date.now();
      if (now - lastSlowRemount < SLOW_RETRY_MS) return;
      lastSlowRemount = now;
      slowRemounts++;
      // Alternate: even slow ticks remount into the live div, odd slow
      // ticks swap a fresh div (the old div itself may hold stale layout).
      if (slowRemounts % 2 === 0) {
        remounts = 1;
        requestRemount(reason ? `${reason}+slow` : 'slow');
      } else {
        requestFreshContainer(reason ? `${reason}+slow` : 'slow', true);
      }
    }
  }
  // Self-heal: map canvas 0x0 while its container has size (hidden-at-mount
  // gallery iframe). Cheap, runs on the existing 500ms tick; twin path needs
  // no help. Without this, mix:0 (pure SAT) is a permanent black hole.
  // Escalation: if resize() fires for 10 straight ticks (5s) with a sized
  // container and the canvas is STILL zero (observed live on real Safari —
  // resize() a permanent no-op there, fresh mounts also 0x0), the map
  // instance itself is wedged — tear it down and construct a fresh one into
  // the now-sized container. A ratio-0 canvas (pr:0) or a context lost
  // without restore is condemned on sight: no resize can ever undo those.
  try {
    const lostPending = mapLostPending(mon);
    const c = map?.getCanvas?.();
    const pr = mapPixelRatio();
    if (lostPending && map) {
      // P1/P2: loss with healthy dims never tripped the zero ladder (the
      // canvas keeps its WxH while the style is dead). Remount now, or 5 s
      // after loss at the latest — restore fires a remount on its own tick.
      const ageMs = Date.now() - mon.mapLostAt;
      if (ageMs > 5000) escalate('ctxlost');
      else mapZeroTicks = 0;
    } else if (c && ((c.width | 0) === 0 || (c.height | 0) === 0)) {
      const w = mapDiv?.clientWidth | 0, h = mapDiv?.clientHeight | 0;
      if (w > 0 && h > 0 && typeof map.resize === 'function') {
        mapResizes++;
        try { map.resize(); } catch (err) {
          mapResizeErr = `${err?.message ?? err}`.slice(0, 80);
        }
        const c2 = map.getCanvas?.();
        if (c2 && ((c2.width | 0) === 0 || (c2.height | 0) === 0)) {
          mapZeroTicks++;
          if (mapZeroTicks >= 10) escalate('stuck0');
        } else mapZeroTicks = 0;
      }
    } else if (pr === 0 && map) {
      // Ratio-0 brick with non-zero canvas: _maxCanvasSize locked [0,0],
      // every resize recomputes ratio 0. Only a re-mount heals it.
      mapZeroTicks = 10;
      escalate('ratio0');
    } else mapZeroTicks = 0;
  } catch { /* heal is best-effort */ }
  // Twin re-size on drift (P6): gallery show / iframe settle / orientation
  // without a window resize leaves renderer.setSize stale (1x1 blur, wrong
  // aspect). Cheap + idempotent — fire only when the box actually changed.
  try {
    const tw = twinDiv?.clientWidth | 0, th = twinDiv?.clientHeight | 0;
    if (tw > 0 && th > 0 && twin && typeof twin.onResize === 'function') {
      const key = `${tw}x${th}`;
      if (lastTwinWH && lastTwinWH !== key) {
        try {
          twin.onResize();
        } catch { /* twin drives on without us */ }
      }
      lastTwinWH = key;
    }
  } catch { /* twin kick is best-effort */ }
  const s = getStatus();
  const info = twin?.getInfo?.();
  const mapErr = globalThis.__ring2mapErrors?.at(-1);
  statusDiv.textContent =
    `RING-2 [${BUILD_ID}] · dem:${s.stage}/${s.source} tiles:${s.tilesLoaded}/${s.tilesTotal}` +
    ` · ${canvasDims()}` +
    telemetryTokens() +
    (info && info.min !== undefined
      ? ` · relief:${(info.max - info.min).toFixed(0)}m idx:${info.indexCount ?? 0} src:${info.source ?? '?'}`
      : '') +
    (vexWarned ? ' · VEX-WARN' : '') +
    (mapErr ? ` · MAPERR:${String(mapErr).slice(0, 120)}` : '') +
    (mapFatal ? ` · MAPFAILED:${mapFatal}` : '') +
    (waitingViewport ? ' · map:waiting-viewport' : '') +
    (rearmed ? ` · rearm:${rearmed}` : '') +
    (slowRemounts ? ` · slow:${slowRemounts}` : '') +
    (isMapStuckZero() ? ` · STUCK0 rs:${mapResizes} rm:${remounts}${freshContainerTried ? ' newdiv:1' : ''}${mapResizeErr ? ` rserr:${mapResizeErr}` : ''}` : '') +
    (mapLostPending(mon) ? ' · CTXLOST' : '') +
    (twinFrames >= 0
      ? ` · frames:${twinFrames}${twinErr ? ` TWINERR:${String(twinErr).slice(0, 120)}` : ''}`
      : '');
  try {
    // frames: ticks every paint — strip it so the console only hears real
    // state changes (tiles, errors, remounts), not the heartbeat.
    const stable = statusDiv.textContent.replace(/ · frames:\d+/, '');
    if (stable !== lastConsoleStatus) {
      lastConsoleStatus = stable;
      console.debug(`[ring2] ${stable}`);
    }
  } catch { /* console never breaks paint */ }
}

async function boot() {
  /* Sector pin (world metres) — resolved with the sector/anchor block below
   * and shared by the anchor law (boot + retarget) and the refit range law.
   * Declared here so every reader precedes its assignment safely. */
  let sectorPin = null;
  // Chrome first, map second: the status chip + mix bar are plain DOM and
  // must paint even if the map/tiles hang — a black box with no message is
  // the failure mode we're eliminating. Every stage is visible in a
  // screenshot, so a user report always carries the diagnosis.
  statusDiv.textContent = 'RING-2 · boot: dom ✓ · map: loading…';
  // Tile cache (Phase 01): versioned Service Worker, CacheFirst, scoped to
  // tile hosts ONLY (see tilecache.js / public/ring2-tile-sw.js). Purely
  // best-effort — any failure, missing SW support, or non-secure context
  // silently skips; boot NEVER breaks on this.
  // [plan:2026-10-11_202541-ops3d-v3-realworld-iteration.md#phase-01]
  try {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.register('/ring2-tile-sw.js').catch(() => {});
    }
  } catch { /* tile cache never breaks boot */ }
  // Field loads in the background; overlays start on procedural and
  // re-drape live via the status bus (no await — first paint is fast).
  ensureField().catch(() => {}).finally(() => paintStatus());

  twin = createOverlayTwin(twinDiv, {
    fovDeg: FOV_DEG,
    startRange: 26000,
    /* Task-36 flight-idle gate: the DEM auto-redrape disposes + recreates
     * every overlay mesh (a multi-frame hitch), so while the twin owns the
     * camera — intro flight or scrub reverse — the rebuild waits for the
     * settled twin (phase done/idle, no scrub owning the walk). Bounded by
     * REDRAPE_MAX_DEFERS inside overlays, so a parked hold can never pin a
     * stale drape forever. */
    isFlightIdle: () => {
      try {
        return (handoff.phase === 'done' || handoff.phase === 'idle') && !handoff.scrub?.active;
      } catch {
        return true;
      }
    },
  });
  // Phase-01 OSM vectors: draped roads/tracks/paths/coastline/terminal (osm
  // provenance). Best-effort — a missing asset never breaks boot.
  // [plan:2026-10-11_202541-ops3d-v3-realworld-iteration.md#phase-01]
  try {
    mountVectorsFromData(twin.scene)
      .then((h) => {
        try {
          twin.addEmphasisMats?.(h?.materials ?? []);
        } catch { /* emphasis registration never breaks boot */ }
        // When solid massing mounted first, retire the 1-px building
        // outlines now (road centre lines stay as markings).
        hideBuildingHairlines(twin.scene);
      })
      .catch(() => {});
  } catch { /* vectors never break boot */ }
  // Phase-01 realism slice: the full solid plant from OSM — 968 building
  // prisms, 108 missing tanks, road ribbons, industrial paving — as one
  // merged tier-stamped group. Best-effort (missing sidecar = no-op), gated
  // at the pure-satellite endpoint, and deliberately NOT emphasis-registered:
  // like the facilities it stays solid at mix > 0.
  // [plan:2026-10-13_233337-ops3d-twin-work.md#phase-01]
  try {
    mountOsmMassing(twin.scene).catch(() => {});
  } catch { /* massing never breaks boot */ }
  // Phase-02 T0 structures: parametric tanks/trains/racks on board seeds
  // (board F1+S1–S6). Additive group — facilities never break boot.
  // [plan:2026-10-11_202541-ops3d-v3-realworld-iteration.md#phase-02]
  try {
    for (const build of [buildT0, buildT1, buildBackdrops]) {
      const g = build();
      if (!g) continue;
      // Grounding (parent-owned): each sited structure sits on the live DEM
      // at its world bbox-center x/z. Long corridors use midpoint height —
      // ends may deviate on slopes (plain site: small; stamped approximated).
      const bb = new THREE.Box3();
      const bc = new THREE.Vector3();
      for (const cat of g.children) {
        for (const s of cat.children) {
          try {
            bb.setFromObject(s);
            bb.getCenter(bc);
            s.position.y += sampleH(bc.x, bc.z) * VEX;
          } catch { /* one ungrounded structure never blocks the rest */ }
        }
      }
      twin.scene.add(g);
    }
  } catch { /* facilities never break boot */ }
  statusDiv.textContent = 'RING-2 · boot: twin ✓ · map: loading…';
  // Twin GL census + context wiring: the twin canvas is the second context
  // in the budget. Lost → stamp (cxl:twin:lost); restored → re-size into
  // the live box (three re-inits its own GL state on restore; the size may
  // have drifted while the canvas was dead). No twin re-mount: three
  // self-heals, and rebuilding would churn a third context for nothing.
  try {
    ctxLive(mon, +1);
  } catch { /* census never breaks boot */ }
  try {
    const twinCanvas = twin?.canvas;
    twinCanvas?.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      try {
        ctxLost(mon, 'twin');
      } catch { /* stamp is best-effort */ }
      window.__ring2mapErrors = [...(window.__ring2mapErrors ?? []), 'twin WebGL context LOST (GPU)'].slice(-5);
      paintStatus();
    });
    twinCanvas?.addEventListener('webglcontextrestored', () => {
      try {
        ctxRestored(mon, 'twin');
      } catch { /* stamp is best-effort */ }
      try {
        twin?.onResize?.();
      } catch { /* twin drives on without us */ }
      paintStatus();
    });
  } catch { /* twin wiring never breaks boot */ }

  mixCtl = mountMixBar(barDiv, {
    getTwinCanvas: () => twinDiv.querySelector('[data-ring2="twin"]'),
    getTwinContainer: () => twinDiv,
    getMap: () => map,
    applyEmphasis: (t) => twin.setEmphasis(t),
    setTakeover: (u) => twin.setTakeover(u),
    getPitchDeg: () => 0,
  });
  paintStatus();

  // Phase 00 Task 1 (P1) HUD chrome + P2 Lane C camera presets (TOP/ISO/
  // NEAR over the v1 LEVELS network/segment/asset). Guarded — HUD dressing
  // + preset wiring never break boot; live feed wiring lands in P3.
  //
  // Preset geometry (twin metres, origin = Sangachal terminal pin):
  //   network/TOP: high zenith ~0 over target (straight-down survey view)
  //   segment/ISO: mid oblique (45° polar) covering the segment reach
  //   asset/NEAR:  close low oblique (60° polar, 3 km) on the terminal
  // Ranges sit inside the twin orbit clamps (1500 m … TWIN_MAX_RANGE_M) and polars
  // inside the 65° tilt clamp, so a preset never fights OrbitControls.
  const VIEW_PRESETS = {
    network: { range: 28000, polarDeg: 0, azimDeg: 0 },
    segment: { range: 12000, polarDeg: 45, azimDeg: 35 },
    asset: { range: 3000, polarDeg: 60, azimDeg: 35 },
  };
  const LEVEL_ALIASES = {
    network: 'network', top: 'network', 1: 'network',
    segment: 'segment', iso: 'segment', 2: 'segment',
    asset: 'asset', near: 'asset', 3: 'asset',
  };
  function setViewPreset(name) {
    const level = LEVEL_ALIASES[String(name ?? '').toLowerCase()];
    if (!level) return null;
    const p = VIEW_PRESETS[level];
    try {
      if (!twin?.controls || !twin?.camera) return null;
      twin.controls.target.set(0, 0, 0);
      const pol = (p.polarDeg * Math.PI) / 180;
      const az = (p.azimDeg * Math.PI) / 180;
      const sp = Math.sin(pol), cp = Math.cos(pol);
      // TOP (polar 0) mirrors the boot camera: straight above + epsilon z
      // so the up-vector never degenerates.
      twin.camera.position.set(
        p.range * sp * Math.sin(az),
        p.range * cp,
        p.range * sp * Math.cos(az) + (p.polarDeg === 0 ? 0.01 : 0),
      );
      // Settle damping + snap the orbit target to terrain NOW so getPose()
      // (and the next frame's map sync) already report the preset pose.
      twin.updateControls();
      try {
        const lbl = hud?.els?.scaleLabel;
        if (lbl) lbl.textContent = `≈ ${scaleForLevel(level).label}`;
      } catch { /* scale fallback never breaks a preset */ }
      return level;
    } catch {
      return null;
    }
  }
  // REAL backend for Lane A's 1/2/3 keys + Lane B's VIEW buttons: both lanes
  // call onLevel(name); the per-frame loop feeds the resulting pitch+range
  // to mixCtl, so telemetry/status + mix bar follow untouched.
  function handleLevel(name) {
    try {
      return setViewPreset(name);
    } catch {
      return null;
    }
  }
  /* PHASE 05 TASK 30 — audio bus + gesture arm. The engine constructs no
   * AudioContext until the first real pointer/key gesture; `M` reaches it via
   * the HUD's onMute below. Kept deliberately tiny: no other block touches it. */
  try {
    soundRef = createSoundEngine();
    const armAudio = () => {
      try { soundRef?.arm(); } catch { /* audio never breaks input */ }
    };
    window.addEventListener('pointerdown', armAudio, { passive: true });
    window.addEventListener('keydown', armAudio);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[ring2] sound unavailable:', err?.message ?? err);
    soundRef = null;
  }
  let hud = null;
  try {
    hud = buildRingHud(el, {
      onLevel: handleLevel,
      // M / SOUND button: flip the real engine, then reflect the state it
      // reports (SOUND · ON only when the bus is actually live). Unmuting
      // confirms audibly; muting is silent by definition.
      onMute: (next) => {
        if (!soundRef) return next;
        const muted = soundRef.setMuted(next);
        if (!muted) {
          soundRef.play('confirm');
          soundRef.tactile();
        }
        return muted;
      },
      getMuted: () => (soundRef ? soundRef.isMuted() : false),
    });
  } catch { /* hud chrome never breaks boot */ }

  /* Shared handle: initTwinUi (async, fires after this) mounts the three
   * right-drawer overlays into hud.els.drawer. */
  hudRef = hud;

  /* Live chrome (Phase 02 Lane F): the compass needle + scale bar follow the
   * free camera every frame — needle rotates with the twin pose bearing,
   * scale label/bar follows the live map zoom. Cosmetic only: every read is
   * guarded (twin/map may be null) and the body + wiring are try/caught so
   * live chrome can never break boot or a frame. */
  let lastNeedleDeg = null;
  let lastScaleText = null;
  function tickChrome() {
    try {
      try {
        const needle = hud?.els?.needle;
        const pose = twin?.getPose ? twin.getPose() : null;
        if (needle && pose?.eye && pose?.target) {
          const b = bearingForPose(pose.eye, pose.target);
          if (Number.isFinite(b)) {
            const r = Math.round(b * 2) / 2;
            if (r !== lastNeedleDeg) {
              lastNeedleDeg = r;
              needle.style.transform = `rotate(${-r}deg)`;
            }
          }
        }
      } catch { /* needle is cosmetic — never breaks the frame */ }
      try {
        const scaleLabel = hud?.els?.scaleLabel;
        const scaleBar = hud?.els?.scaleBar;
        if (scaleLabel && map) {
          const z = typeof map.getZoom === 'function' ? map.getZoom() : null;
          const c = typeof map.getCenter === 'function' ? map.getCenter() : null;
          const lat = c && typeof c.lat === 'number' ? c.lat : (Array.isArray(c) ? c[1] : null);
          if (Number.isFinite(z) && Number.isFinite(lat)) {
            const { label, frac } = niceScale(groundResForZoom(z, lat), 120);
            const text = `≈ ${label}`;
            if (text !== lastScaleText) {
              lastScaleText = text;
              scaleLabel.textContent = text;
            }
            const segs = scaleBar?.children;
            if (segs && segs.length >= 2) {
              segs[0].style.flexGrow = String(frac);
              segs[1].style.flexGrow = String(1 - frac);
            }
          }
        }
      } catch { /* scale is cosmetic — never breaks the frame */ }
    } catch { /* live chrome never breaks a frame */ }
    requestAnimationFrame(tickChrome);
  }
  try {
    requestAnimationFrame(tickChrome);
  } catch { /* live chrome never breaks boot */ }

  /* LANE 3 twinlink handoff (twin-side inbound + reverse): the map overlay
   * opens this page as ?sector=<h3>&cx=<lng>&cy=<lat>&z=<zoom>[&bearing=],
   * where the frame is the RING bounds (wider than the terminal).
   * Forward flight is three stages: open at the ring frame top-down
   * satellite (pitch 0, bearing matching the map, slider at full
   * satellite), hold a beat, ease to iso at the attached angle (same
   * ring center/range, slider STAYS at 0), then a tiny push-in to the
   * terminal while the SAT->TWIN slider drives satellite->twin — the
   * push-in and the slider move together. Close plays the mirror back to the
   * ring-iso waypoint only (pull segment + slider->0, NO pitch-back leg):
   * the parent cuts to its tilted-satellite law pose there, so ending
   * top-down would snap the cut 45° (round-5 way-back lockstep — the twin
   * posts {recede:true} from ring-iso at mix 0).
   * so the parent fades sat->flat + zooms back out.
   * Pure math (parse/ease/message) lives in sector.js (node-checkable);
   * this block owns the camera/slider flight. Never breaks boot. */
  const handoff = {
    phase: 'idle', // idle|hold|swoop|push|reverse|done
    t0: 0,
    start: null, // pinned top-down ring footprint { tx, ty, tz, range, bearing }
    mid: null, // ring-frame iso { eye, target } (swoop end / push start)
    from: null, // flight segment start { eye, target, mix }
    to: null, // terminal iso { eye, target, mix }
    revMode: null, // reverse plan for THIS close: snap|pitch|full (sector.js reversePlanForPhase)
    walk: null, // generic reverse walk: { legs:[{name,eye,target,mix,ms,from,fromMix}], i, legT0 } or null
    scrub: null, // scroll-scrub reverse: { progress:0..1, accum, justEntered } or null (wheel owns the walk)
    fwd: null, // Task-36 intro scrub: { legs:[swoop,push], progress:0..1, t0, staged } or null (pose = pure fn of progress)
    fwdStagedS: null, // last parent-posted staged scroll S (px); null = no staged driver, autoplay advances the scalar
    fwdStagedAt: null, // handoffNow() ms of the last staged-S post (freshness stamp for the release seed cap)
    capExpired: false, // hold parked past HOLD+CAP with no ready post (shelved-cap observability for the probe)
    entryAccum: 0, // Task-37 gesture entry: accumulated outward wheel/pinch delta (px) at the zoom clamp toward scrub-reverse
    frame: null, // handed-off { cx, cy, z, bearing } (range refit source)
    anchor: null, // ring-frame center { x, z } (range refit source)
    azim: 0, // attached-angle azimuth rad (range refit source)
    readyPosted: false, // {type:'safepipe-twin-ready'} sent once per handoff
    readyHits: 0, // consecutive agreed hold frames (settle gate before post)
    arrived: true, // CONTENT-READY: fresh boot carries arrival semantics (today's behavior); a progressive (non-arrival) retarget clears it so the hold cannot mature an exit pre-arm, and the arrival retarget sets it back
    closePosted: false, // {recede:true} close sent (later closes re-post, never re-fly)
    entryPose: null, // GATE-3 native-zoom: live camera pose captured BEFORE the entry pin (continuity proof)
    entryFrames: -1, // twinFrames at entry (boot entry runs pre-first-paint, so no visible jump is possible)
    refits: 0, // viewport-settle range refits applied during hold (each restarts the settle count)
    precache: null, // GATE-3 predictive precache: { kicked, warmT0, lastErr, lastT, vel, poseOk, scene, pose, warm }
  };
  /* Hold cap: the inbound waits in hold for the matched sat frame (map up +
   * first painted frame at mix 0, twin + map poses both on the hold frame)
   * before the swoop may start — but never forever. Past HOLD + CAP the
   * flight proceeds unposted; Lane A's own reveal timeout (~4 s) owns the
   * fallback reveal. The cap sits just under the 30 s map-mount timeout so
   * cold-cache / throttled-CPU boots still post on agreement instead of
   * timing out into an unposted swoop. */
  const HANDOFF_READY_CAP_MS = 25000;
  const handoffNow = () => {
    try {
      return performance.now();
    } catch {
      return Date.now();
    }
  };
  /* Last basemap tone readback (ms, handoffNow clock) + per-handoff budget.
   * Throttles the seam tone sample in the hold branch — see SEAM TONE there.
   * A readback is a full-frame GPU copy, so a stalled hold must not sample
   * forever: 6 samples per handoff is plenty (boot, each arrival re-pin, the
   * grant) and a re-handoff re-arms the budget. */
  let lastToneSampleAt = -Infinity;
  let toneSamples = 0;
  const TONE_SAMPLE_MIN_MS = 900;
  const TONE_SAMPLE_BUDGET = 6;
  function viewportPxNow() {
    try {
      return Math.max(twinDiv.clientHeight || window.innerHeight, 1);
    } catch {
      return 600;
    }
  }
  function groundYNear(x, z) {
    try {
      return sampleH(x, z) * VEX;
    } catch {
      return 0;
    }
  }
  /* Analytic hold eye for a pinned start (matches pinHold exactly).
   * Polar-aware (LANE twin-pose-match): the hold registers onto the map end
   * frame, so deep handed frames hold at the iso pole (polar 45), shallow
   * ones top-down (polar 0) — same bearing convention as poseAt, so
   * bearingForPose still reports the map's bearing at any polar. */
  function startEye(s) {
    const b = ((s.bearing || 0) * Math.PI) / 180;
    const pol = ((Number(s.polar) || 0) * Math.PI) / 180;
    const h = Math.max(s.range * Math.sin(pol), s.range * 1e-4, 0.01);
    return { x: s.tx - h * Math.sin(b), y: s.ty + s.range * Math.cos(pol), z: s.tz + h * Math.cos(b) };
  }
  /* Hold pin at the exact handoff footprint: same center/range/bearing as
   * the handed map frame, pitched at the handed polar (iso for deep
   * frames, top-down for shallow) so the first revealed frame registers
   * onto the map end frame. The epsilon horizontal keeps the exact
   * top-down case bearing-readable. */
  function pinHold(tx, tz, range, bearingDeg, polarDeg = 0) {
    const ty = groundYNear(tx, tz);
    let polar = Number(polarDeg);
    if (!Number.isFinite(polar)) polar = 0;
    const s = { tx, ty, tz, range, bearing: (((Number(bearingDeg) || 0) % 360) + 360) % 360, polar };
    try {
      twin.controls.target.set(tx, ty, tz);
      const e = startEye(s);
      twin.camera.position.set(e.x, e.y, e.z);
      twin.updateControls();
    } catch { /* flight steps pin per-frame anyway */ }
    return s;
  }
  /* Reverse end pin (round-5 way-back lockstep): every close posts from the
   * RING-ISO waypoint (mid) at mix 0 — never the top-down hold frame. The
   * parent cuts to the map at its law pose (site center, handoff zoom, 45°
   * tilt, satellite), which IS ring-iso at mix 0 (same handed anchors, same
   * 45° HANDOFF_ISO_POLAR_DEG, same Esri imagery) — so the cut is seamless.
   * Posting from top-down used to snap the cut 45° (the way-back mismatch:
   * the twin walked an extra leg the map never follows). Falls back to the
   * hold pin when the mid anchor is unknown (for deep frames the hold IS
   * ring-iso at the handed range, so the cut stays seamless). */
  function pinReverseEnd() {
    try {
      const mid = handoff.mid;
      if (mid && mid.eye && mid.target) {
        applyFlightPose(
          { x: mid.eye.x, y: mid.eye.y, z: mid.eye.z },
          { x: mid.target.x, y: mid.target.y, z: mid.target.z },
        );
        driveMix(HANDOFF_START_MIX);
        return true;
      }
    } catch { /* top-down fallback below */ }
    try {
      const s = handoff.start;
      if (s) pinHold(s.tx, s.tz, s.range, s.bearing, s.polar ?? 0);
    } catch { /* pin is best-effort */ }
    driveMix(HANDOFF_START_MIX);
    return false;
  }
  function poseAt(tx, ty, tz, range, polarDeg, azimRad) {
    const pol = (polarDeg * Math.PI) / 180;
    const sp = Math.sin(pol), cp = Math.cos(pol);
    return {
      x: tx + range * sp * Math.sin(azimRad),
      y: ty + range * cp,
      z: tz + range * sp * Math.cos(azimRad),
    };
  }
  function driveMix(v) {
    try {
      mixCtl.setMix(Math.round(v), { silent: true });
    } catch { /* slider drive never breaks the frame */ }
  }
  /* Round-8 release-fresh ring iso: re-derive the swoop-end anchor from the
   * freshest posted zoom instead of the arrival-frozen handoff.mid. The
   * grant-time re-emit carries the live zoom, so the release pose matches
   * the map frame the dissolve actually opens over. Falls back to the handed
   * frame zoom, then to the frozen anchor (never a canned pose). */
  function releaseFreshMid(fallback) {
    try {
      // Scale-lock lane: Number(null) is 0, so a null staged-z used to be read
      // as zoom 0 — frameRange(0) = 71,738,833 m, clampHandoffRange then
      // pinned the ring-iso at the 42 km rail and the twin opened its dissolve
      // 1.7x WIDER than the map frame it fades over (measured dz -0.76 at
      // vp 800). A missing staged-z must fall through to the handed frame.
      const posted = handoff.fwdStagedZ;
      let z = posted === null || posted === undefined ? NaN : Number(posted);
      if (!Number.isFinite(z)) z = Number(handoff.frame && handoff.frame.z);
      const a = handoff.anchor;
      if (!Number.isFinite(z) || !a || !Number.isFinite(a.x) || !Number.isFinite(a.z)) return fallback;
      let range = null;
      try {
        range = frameRange(z, { viewportPx: viewportPxNow(), lat: handoff.frame?.cy });
      } catch { range = null; }
      if (!Number.isFinite(range) || range <= 0) return fallback;
      try {
        const cl = clampHandoffRange(range);
        if (Number.isFinite(cl) && cl > 0) range = cl;
        else return fallback;
      } catch { return fallback; }
      let azim = Number(handoff.azim);
      if (!Number.isFinite(azim)) {
        const b = Number(handoff.frame?.bearing) || 0;
        azim = -((b * Math.PI) / 180);
      }
      const aty = groundYNear(a.x, a.z);
      return {
        eye: poseAt(a.x, aty, a.z, range, HANDOFF_ISO_POLAR_DEG, azim),
        target: { x: a.x, y: aty, z: a.z },
      };
    } catch {
      return fallback;
    }
  }
  /* STAGED SCALE LOCK (lane eval-scale + twin-start-scale): the map side
   * HOLDS its gate pose for the whole staged band, so every frame the overlay
   * dissolves over is drawn at ONE ground scale. The twin has to sit on that
   * same scale or the dissolve is a double image — hence the HANDED frame's
   * zoom projected through THIS camera's own viewport/fov/lat
   * (handoffRangeForFrame -> frameRange, the exact inverse of the map's
   * metres-per-pixel), through the shared orbit rails. Viewport-derived and
   * frame-derived, never a metre literal and never Z_HANDOFF restated: a
   * parent that hands z 11.58 owns 11.58, and the twin's opening ring lands on
   * the mask instead of 5.5% inside it. Falls back to the handed frame when
   * the freshest staged zoom is missing, then to null (callers keep their
   * anchor — never a canned range). */
  function lockStagedRange(latDeg) {
    try {
      const f = handoff.frame;
      /* The HANDED frame is the contract (the parent re-hands its live gate
       * frame at grant — isTwinRetargetMessage refreshes handoff.frame), so
       * it owns the zoom; the freshest posted staged zoom is the fallback for
       * a shell whose frame lost the boot race. */
      let z = Number(f?.z);
      if (!Number.isFinite(z)) {
        const posted = handoff.fwdStagedZ;
        z = posted === null || posted === undefined ? NaN : Number(posted);
      }
      if (!Number.isFinite(z)) return null;
      const lat = Number.isFinite(Number(latDeg)) ? Number(latDeg) : Number(f?.cy);
      return handoffRangeForFrame({ z, cy: lat }, { viewportPx: viewportPxNow() });
    } catch {
      return null;
    }
  }
  /* The fixed-range pose law lives in sector.js (poseAtRangePure) and is
   * aliased here so every caller in this file — and the staged-release anchor
   * law, stagedReleaseAnchors — shares exactly ONE implementation. */
  const poseAtRange = poseAtRangePure;
  function capturePose() {
    let eye = null, tgt = null;
    try {
      const p = twin?.getPose?.();
      eye = p?.eye;
      tgt = p?.target;
    } catch { /* fall back to live objects below */ }
    try {
      return {
        eye: {
          x: eye?.x ?? twin.camera.position.x,
          y: eye?.y ?? twin.camera.position.y,
          z: eye?.z ?? twin.camera.position.z,
        },
        target: {
          x: tgt?.x ?? twin.controls.target.x,
          y: tgt?.y ?? twin.controls.target.y,
          z: tgt?.z ?? twin.controls.target.z,
        },
        mix: mixCtl?.getMix?.() ?? HANDOFF_END_MIX,
      };
    } catch {
      return null;
    }
  }
  function beginHandoffFlight(pinnedStart, ringIso, terminal) {
    handoff.start = pinnedStart;
    handoff.mid = ringIso;
    handoff.to = terminal;
    handoff.from = null;
    handoff.fwd = null;
    handoff.fwdStagedS = null;
    handoff.fwdStagedZ = null;
    handoff.fwdStagedAt = null;
    handoff.capExpired = false;
    handoff.revMode = null;
    handoff.walk = null;
    handoff.scrub = null;
    handoff.entryAccum = 0;
    handoff.readyPosted = false;
    handoff.readyHits = 0;
    handoff.closePosted = false;
    handoff.refits = 0;
    // SEAM TONE: a new handoff gets a fresh readback budget (see the hold
    // branch — the ground is graded to THIS arrival's photo).
    toneSamples = 0;
    lastToneSampleAt = -Infinity;
    // GATE-3 native-zoom entry continuity: record the staged entry pose
    // (probe: __ring2.entry()). Boot entry runs before the first frame
    // paints (twinFrames is still -1 — see entryFrames), so staging the
    // HANDED frame is jump-free by construction: the first painted pixel is
    // already the handed view, and the hold pin below re-asserts the same
    // pose every frame (painted hold steps measure 0 m).
    // The pin target is always the handed frame (never a canned pose): the
    // range came from frameRange(z) on the map's actual handed zoom and the
    // center from its handed cx/cy. Leg handoffs stay continuous downstream
    // (swoop starts from the live captured pose, push from the exact mid).
    try {
      handoff.entryPose = capturePose();
    } catch {
      handoff.entryPose = null;
    }
    try {
      handoff.entryFrames = twinFrames;
    } catch {
      handoff.entryFrames = -1;
    }
    handoff.precache = { kicked: true, warmT0: handoffNow(), lastErr: null, lastT: 0, vel: 0, poseOk: false, scene: false, pose: false, warm: false };
    // GATE-3 predictive precache (defect 6, twin side): promote the DEM fetch
    // the moment the inbound stages — the live drape + first warm frames land
    // before the ready post instead of after it. Boot already kicked this;
    // the re-kick is a deduped no-op when live (field.js inflight guard).
    try {
      ensureField().catch(() => {});
    } catch { /* boot already kicked it */ }
    handoff.phase = 'hold';
    handoff.t0 = handoffNow();
    try {
      twin.controls.enabled = false;
    } catch { /* flight still drives the camera */ }
    try {
      pinHold(pinnedStart.tx, pinnedStart.tz, pinnedStart.range, pinnedStart.bearing, pinnedStart.polar ?? 0);
      driveMix(HANDOFF_START_MIX);
    } catch { /* flight steps pin per-frame anyway */ }
    // User takeover: any orbit input cancels the intro flight (never the
    // reverse — a requested close always completes).
    try {
      const c = twin?.canvas;
      const cancel = () => {
        if (handoff.phase === 'hold' || handoff.phase === 'swoop' || handoff.phase === 'push') endHandoffFlight();
      };
      c?.addEventListener?.('pointerdown', cancel, { once: true });
      c?.addEventListener?.('wheel', cancel, { once: true });
    } catch { /* user-takeover is best-effort */ }
  }
  function endHandoffFlight() {
    handoff.phase = 'done';
    handoff.walk = null;
    try {
      twin.controls.enabled = true;
    } catch { /* input stays as-is */ }
  }
  const lerp = (a, b, k) => a + (b - a) * k;
  function applyFlightPose(eye, target) {
    twin.controls.target.set(target.x, target.y, target.z);
    twin.camera.position.set(eye.x, eye.y, eye.z);
  }
  /* BASE-APPLIED GATE (twin-start-scale; FWD-1 seam pop). Has the twin's own
   * satellite base actually APPLIED the handed frame — center, zoom, bearing
   * and the handed pitch law — or is it still sitting on its mount seed?
   * The base is the arbiter of "applied": the twin's clip is drawn from the
   * camera pose while the imagery under it comes from this instance, so a
   * base one tick behind reads as ~1.75x coarser ground inside the disc and
   * snaps a tick later (measured: base z 10.687 inside the z11.5 clip at the
   * first visible reveal tick). Tolerances are the reveal gate's own — one
   * law, no second set of numbers. False without a base or a frame (callers
   * treat that as "not asserted", never as an applied frame). */
  function baseFrameApplied(frame = null) {
    try {
      const f = frame || handoff.frame;
      if (!map || !f) return false;
      const c = map.getCenter?.();
      const z = map.getZoom?.();
      const clon = Array.isArray(c) ? c[0] : c?.lng;
      const clat = Array.isArray(c) ? c[1] : c?.lat;
      if (![clon, clat, z].every(Number.isFinite)) return false;
      if (Math.abs(clon - f.cx) > 2e-4) return false;
      if (Math.abs(clat - f.cy) > 2e-4) return false;
      if (Math.abs(z - f.z) > 0.05) return false;
      const b = map.getBearing?.();
      if (Number.isFinite(b)) {
        const want = ((Number(f.bearing) || 0) % 360 + 360) % 360;
        const d = Math.abs((((b - want + 540) % 360) + 360) % 360 - 180);
        if (d > 0.5) return false;
      }
      const p = map.getPitch?.();
      // Pose-match: the map end frame carries the handed polar (iso for deep
      // frames, top-down for shallow) — the twin hold pins the same law, so
      // agreement means registered images. Expected polar reads from the
      // pinned start (falls back to the handed frame law).
      if (Number.isFinite(p)) {
        let wantPitch = Number(handoff.start?.polar);
        if (!Number.isFinite(wantPitch)) {
          try {
            wantPitch = holdPolarForFrame(f);
          } catch {
            wantPitch = 0;
          }
        }
        if (!Number.isFinite(wantPitch)) wantPitch = 0;
        if (Math.abs(p - wantPitch) > 0.5) return false;
      }
      return true;
    } catch {
      return false;
    }
  }
  /* BASE SEED APPLY (twin-start-scale): land the handed frame on the base
   * instance directly. The per-frame twin->map sync is the normal writer, but
   * it asserts VEX and SKIPS while the DEM is still engaging — exactly the
   * window the reveal opens in — so a base that missed its mount seed (late
   * resize, remount, a retarget) would draw the wrong ground scale under a
   * correctly-clipped twin. jumpTo needs no terrain, so this closes that
   * window; it is a no-op once the base already agrees. Bounded to the hold
   * (callers decide), never a second camera owner. */
  function seedBaseToHandedFrame() {
    try {
      const f = handoff.frame;
      if (!map || !f) return false;
      if (![+f.cx, +f.cy, +f.z].every(Number.isFinite)) return false;
      if (baseFrameApplied(f)) return true;
      let polar = Number(handoff.start?.polar);
      if (!Number.isFinite(polar)) polar = holdPolarForFrame(f);
      map.jumpTo({
        center: [+f.cx, +f.cy],
        zoom: +f.z,
        bearing: Number.isFinite(+f.bearing) ? +f.bearing : 0,
        pitch: Number.isFinite(polar) ? polar : 0,
      });
      return baseFrameApplied(f);
    } catch {
      return false;
    }
  }
  /* FRAME-MATCH read (Lane B): true once the hold satellite frame
   * is actually on screen — map instance up, at least one twin frame
   * painted, flight still pinned at the hold pose, slider at full satellite.
   * Satellite purity at mix 0 is mapbase-owned (Esri World Imagery primary +
   * backup at raster-opacity 1, reference 0.85, hillshade at base
   * exaggeration) with the twin takeover gated to 0 at effective mix 0, so
   * mix 0 here means the bare Esri photo under a transparent twin. Zoom
   * parity is by construction: the pinned range came from frameRange(z) with
   * this camera's own viewport/fov/lat, and the per-frame applyTwinToMap
   * drives the map from the same pose with the same viewport/fov. */
  function readyMatch() {
    try {
      if (!handoff.start || !handoff.frame || handoff.phase !== 'hold') return false;
      if (!map) return false;
      // GATE-3 precache: the scene is warm only after PREWARM frames have
      // painted (damping converged, first live drape on screen) — not one.
      if (!(twinFrames >= HANDOFF_PREWARM_MIN_FRAMES)) return false;
      // Content gate: pose + cam agreement is not enough — the reveal must
      // never land on an unpainted frame. Map tile-idle + terrain draped;
      // a streaming scene withholds exactly like a mismatched pose.
      try {
        if (typeof mapLoaded === 'function' && !mapLoaded()) return false;
      } catch {
        return false;
      }
      try {
        if (typeof terrainState === 'function' && terrainState() !== 'vex') return false;
      } catch {
        return false;
      }
      const m = mixCtl?.getMix?.();
      if (m !== HANDOFF_START_MIX) return false;
      // The LIVE twin camera must itself sit on the requested hold frame —
      // not just the pin command having been issued. A pose still settling
      // (damping residue, a viewport refit that just rebuilt the start, a
      // user input mid-flight) withholds the post; the hold re-runs this
      // every frame until it agrees (settle gate in stepHandoff).
      try {
        if (!twinHoldPoseMatch(capturePose(), handoff.start)) return false;
      } catch {
        return false;
      }
      // The live map camera must actually SHOW the frame (not just the twin
      // pin): same center/zoom within tolerance. When terrain is still off
      // the per-frame twin->map sync skips (assertTerrainVex) and the map
      // sits at its mount camera — claiming a match then would be false, so
      // hold runs to the cap instead and Lane A's timeout owns the reveal.
      // ONE law for both the reveal gate and the first-paint gate
      // (baseFrameApplied) — the base is the arbiter of "applied".
      if (!baseFrameApplied(handoff.frame)) return false;
      return true;
    } catch {
      return false;
    }
  }
  /* Post {type:'safepipe-twin-ready'} ONCE per handoff (Lane A reveals the
   * pre-warmed overlay on this). Probe: window.__ring2.ready() +
   * window.__ring2readyOut[]. Never breaks the frame. */
  function postTwinReady() {
    if (handoff.readyPosted) return true;
    handoff.readyPosted = true;
    try {
      window.parent?.postMessage(buildTwinReadyMessage(), '*');
    } catch { /* parent notify is best-effort */ }
    try {
      (window.__ring2readyOut ?? (window.__ring2readyOut = [])).push(buildTwinReadyMessage());
    } catch { /* probe log is best-effort */ }
    return true;
  }
  /* Zoom-offset refit: the pinned range was computed at boot with the boot
   * viewport height, but the live loop drives the map from the LIVE height.
   * If the box settled differently (iframe show, orientation, gallery
   * display:none->block), the start range — and the ring-iso mid derived
   * from it — would hold a stale zoom. While still in hold (pre-swoop),
   * recompute from the stored frame z with the live viewport and rebuild
   * start + mid so the match is pixel-close at reveal time. */
  function refitHandoffRange() {
    try {
      if (!handoff.frame || !handoff.anchor || handoff.phase !== 'hold') return false;
      const vp = viewportPxNow();
      /* RANGE LAW (Phase-03 black twin): the handed frame's zoom may own the
       * hold range ONLY while that frame's center is still over the sector
       * (the same law the boot anchor follows). A country/wide frame (z1,
       * ~3.3 Mm out) would refit the pin to TWIN_MAX_RANGE_M and paint an
       * empty 42 km plate over a sector it cannot see. */
      if (sectorPin && !frameAnchorOnSite(frameTarget(handoff.frame), sectorPin)) return false;
      let r = frameRange(handoff.frame.z, { viewportPx: vp, lat: handoff.frame.cy });
      if (!Number.isFinite(r) || r <= 0) return false;
      // Handoff-5-close: clamp to the shared orbit rails (sync.js, via the
      // sector.js pure clampHandoffRange) — the ceiling fits the 10 km ring
      // + margin in short viewports. Counts the refit: each one restarts the
      // settle count below, so the post tracks the CURRENT pin.
      r = clampHandoffRange(r);
      if (!Number.isFinite(r) || r <= 0) return false;
      // Refit gate (sector.js handoffRefitDue): fires on a moved ANCHOR as
      // well as a moved range — a retarget onto a new frame must rebuild the
      // pin even at an identical (rail-clamped) range, or a reused shell
      // pins its boot anchor through the whole climb.
      if (!handoffRefitDue(handoff.start, handoff.anchor, r)) return false;
      // Pose-match: the refit rebuilds the pinned hold at the handed polar
      // (never a top-down snap) — the settle count restarts below so the
      // post tracks the CURRENT pin.
      const keepPolar = Number.isFinite(handoff.start?.polar)
        ? handoff.start.polar
        : holdPolarForFrame(handoff.frame);
      const s = pinHold(handoff.anchor.x, handoff.anchor.z, r, handoff.frame.bearing ?? 0, keepPolar);
      handoff.start = s;
      const aty = groundYNear(handoff.anchor.x, handoff.anchor.z);
      const eye = poseAt(handoff.anchor.x, aty, handoff.anchor.z, r, HANDOFF_ISO_POLAR_DEG, handoff.azim);
      handoff.mid = { eye, target: { x: handoff.anchor.x, y: aty, z: handoff.anchor.z } };
      // Terminal rebuild (sector.js terminalPoseForAnchor — the SAME derivation
      // the boot terminal uses, on the SAME handoff range `r` the refit just
      // pinned): without it the retargeted shell kept its boot terminal, so the
      // commit landed on the boot frame's content; with a different range it
      // also reintroduced a commit-time scale step.
      try {
        const term = terminalPoseForAnchor(handoff.anchor.x, aty, handoff.anchor.z, handoff.azim, r);
        if (term && term.eye && term.target) handoff.to = term;
      } catch { /* terminal rebuild is best-effort — keep the boot pose */ }
      driveMix(HANDOFF_START_MIX);
      handoff.refits = (handoff.refits | 0) + 1;
      return true;
    } catch {
      return false;
    }
  }
  /* Generic reverse-walk table (Handoff-6-closewalk): the inbound flight is
   * an ordered list of NAMED stages. The order is read from sector.js when
   * it names one (HANDOFF_STAGE_ORDER / INBOUND_STAGES / STAGE_ORDER),
   * else the canonical hold->swoop->push->done. Every value below comes
   * from the sector.js imports or the live handoff anchors — no pose
   * numbers live here, so Lane A moves apply with no further edits. */
  function inboundStageOrder() {
    try {
      const o = sectorNs.HANDOFF_STAGE_ORDER ?? sectorNs.INBOUND_STAGES ?? sectorNs.STAGE_ORDER;
      if (Array.isArray(o) && o.length) return o.map((s) => String(s).toLowerCase());
    } catch { /* canonical fallback below */ }
    return ['hold', 'swoop', 'push', 'done'];
  }
  /* Forward ms for undoing a stage (its own replay duration, sector-owned). */
  function stageUndoMs(name) {
    if (name === 'push' || name === 'done') return HANDOFF_PUSH_MS;
    if (name === 'hold') return HANDOFF_HOLD_MS;
    return HANDOFF_SWOOP_MS; // swoop + any future pitch-scale stage
  }
  /* Named stage pose at close time (null when its anchor is unknown — the
   * walker skips that leg and the final pin still guarantees top-down).
   * A Lane A resolver (sectorNs.stagePoseFor / *_STAGE_POSES) wins when
   * present; otherwise poses resolve from the live anchors. */
  function stagePose(name) {
    try {
      if (typeof sectorNs.stagePoseFor === 'function') {
        const p = sectorNs.stagePoseFor(name, { start: handoff.start, mid: handoff.mid, to: handoff.to });
        if (p && p.eye && p.target) {
          return {
            name,
            eye: { ...p.eye },
            target: { ...p.target },
            mix: Number.isFinite(p.mix) ? p.mix : HANDOFF_START_MIX,
          };
        }
      }
      const table = sectorNs.HANDOFF_STAGE_POSES ?? sectorNs.STAGE_POSES;
      if (table && typeof table === 'object' && table[name] && table[name].eye && table[name].target) {
        const p = table[name];
        return {
          name,
          eye: { ...p.eye },
          target: { ...p.target },
          mix: Number.isFinite(p.mix) ? p.mix : HANDOFF_START_MIX,
        };
      }
    } catch { /* live-anchor resolution below */ }
    try {
      if (name === 'hold') {
        const s = handoff.start;
        if (!s) return null;
        const se = startEye(s);
        return { name, eye: se, target: { x: s.tx, y: s.ty, z: s.tz }, mix: HANDOFF_START_MIX };
      }
      if (name === 'swoop') {
        const mid = handoff.mid;
        if (!mid) return null;
        return { name, eye: { ...mid.eye }, target: { ...mid.target }, mix: HANDOFF_START_MIX };
      }
      if (name === 'push' || name === 'done') {
        const to = handoff.to;
        if (!to) return null;
        return { name, eye: { ...to.eye }, target: { ...to.target }, mix: HANDOFF_END_MIX };
      }
    } catch { /* null below */ }
    return null;
  }
  /* Build the close-time walk: every inbound stage actually passed, newest
   * first, each leg undoing its stage over that stage's forward ms. Done
   * rests AT the push end pose, so it undoes push (no terminal leg — the
   * pull starts from wherever the camera is, never a canned start). An
   * unknown phase walks everything (terminal-side full walk). Zero legs =
   * still at the ring-frame hold pose: the engine pins + posts immediately. */
  function buildReverseWalk(closePhase) {
    const order = inboundStageOrder();
    const phase = String(closePhase ?? '').toLowerCase();
    let idx = order.indexOf(phase);
    if (phase === 'done') idx = order.indexOf('push');
    if (idx < 0) idx = order.length - 1;
    const cur = capturePose();
    const curMix = Number.isFinite(cur?.mix) ? cur.mix : HANDOFF_START_MIX;
    const legs = [];
    let from = cur;
    let fromMix = curMix;
    for (let i = idx - 1; i >= 0; i--) {
      const pose = stagePose(order[i]);
      if (!pose) continue;
      const undone = order[i + 1] ?? order[idx];
      legs.push({ ...pose, ms: stageUndoMs(undone), from, fromMix });
      from = { eye: { ...pose.eye }, target: { ...pose.target } };
      fromMix = pose.mix;
    }
    // Round-5 way-back lockstep: the reverse ENDS at the ring-iso waypoint
    // (legs through the first 'swoop' leg) — never the top-down hold frame.
    // The parent cuts to its tilted-satellite law pose there, so a top-down
    // end snaps the cut 45°. Closes that never reached ring-iso (hold, or
    // mid-swoop) complete FORWARD to it instead of undoing away from the map.
    try {
      const si = legs.findIndex((l) => String(l && l.name).toLowerCase() === 'swoop');
      if (si >= 0) {
        legs.length = si + 1;
      } else {
        const sw = stagePose('swoop');
        if (sw) {
          legs.length = 0;
          legs.push({ ...sw, ms: stageUndoMs('swoop'), from: cur, fromMix: curMix });
        }
      }
    } catch { /* keep the built legs */ }
    return { legs, order: order.slice(0, idx), from: cur };
  }
  /* GATE-3 ring-from-corners (defect 5, twin side): flight-phase -> ring
   * reveal progress 0..1, or null when no flight owns the ring (idle/done/
   * standalone — the normal mix law stands). Hold 0, swoop 0->1 on the same
   * smootherstep as the camera, push 1 (settled site ring), reverse mirrors
   * (walk progress or scrub progress back to 0). */
  function ringFlightP() {
    try {
      const ph = handoff.phase;
      if (ph === 'hold') return 0;
      if (ph === 'swoop' || ph === 'push') {
        // Task-36: the ring reads the SAME scrub progress as the camera
        // (sector.js forwardRingPForProgress over the fwd legs) — stroke
        // and pose agree exactly, no second clock.
        return forwardRingPForProgress(handoff.fwd?.legs, handoff.fwd?.progress ?? 0);
      }
      if (ph === 'reverse') {
        if (handoff.scrub?.active) return Math.min(1, Math.max(0, 1 - handoff.scrub.progress));
        const w = handoff.walk;
        if (w && Array.isArray(w.legs) && w.legs.length) {
          return Math.min(1, Math.max(0, 1 - scrubProgressForWalk(w.legs, w.i, w.legT0, handoffNow())));
        }
        return 0;
      }
    } catch { /* normal law below */ }
    return null;
  }
  // Change cache: setToneGrade/setRingReveal re-walk every emphasis mat, so
  // the per-frame drive only calls on value change (mix steps are integers;
  // the ring quantizes to 1e-3 — no visible step, no per-frame churn).
  let lastToneApplied = -1;
  let lastRingApplied = 'x';
  /* Per-frame flight step (runs at the top of the render loop, before the
   * damped controls settle — the flight IS the pose source while active).
   * Forward: hold (ring hold pose = handed center/range/polar, mix 0) ->
   * swoop (ring hold -> ring iso at the attached angle, mix STAYS 0) ->
   * push (ring iso -> terminal iso, mix 0->100 with the push-in). Reverse
   * mirrors exactly inside the single 'reverse' phase by stepping the
   * close-time leg list (see buildReverseWalk), then the {recede:true}
   * close posts. */
  function stepHandoff() {
    if (!handoff || handoff.phase === 'idle') return;
    /* GATE-3 SCROLL-SCRUB clamp rail (handoff12-B: the cap is an EXIT
     * trigger, never a parking spot): a range strictly PAST the cap clamps
     * back onto it and exits on the SAME frame (no parking past the rail,
     * not even for a frame). Resting AT the clamp never auto-enters — entry
     * is gesture-owned (first-notch outward wheel, or accumulated outward
     * pinch delta at the clamp, in onTwinScrubWheel) or explicit (Esc /
     * Gated on a flown handoff (start set) so standalone free orbit never
     * trips it; re-arms when range drops back. */
    if (handoff.phase === 'done') {
      if (handoff.start && !handoff.closePosted && !handoff.walk) {
        let r = null;
        try {
          r = twin?.camera?.position?.distanceTo?.(twin?.controls?.target);
        } catch { r = null; }
        if (Number.isFinite(r) && r > TWIN_MAX_RANGE_M * 1.001) {
          // Past the cap (damping overshoot or an external push): pull back
          // onto the rail along the current view ray, then exit NOW.
          try {
            const t = twin.controls.target;
            const e = twin.camera.position;
            const dx = e.x - t.x, dy = e.y - t.y, dz = e.z - t.z;
            const L = Math.hypot(dx, dy, dz);
            if (L > 0) {
              const k = TWIN_MAX_RANGE_M / L;
              e.set(t.x + dx * k, t.y + dy * k, t.z + dz * k);
              twin.updateControls();
            }
          } catch { /* clamp is best-effort; the exit below still runs */ }
          handoff.entryAccum = 0;
          enterScrubReverse();
          // No entering gesture owns this entry — an immediate inward wheel
          // must recover free orbit at once, not park at progress 0.
          try {
            if (handoff.scrub) handoff.scrub.justEntered = false;
          } catch { /* scrub flag is best-effort */ }
          return;
        }
        if (!Number.isFinite(r) || !isAtMaxZoom(r)) handoff.entryAccum = 0;
      } else {
        handoff.entryAccum = 0;
      }
      return;
    }
    try {
      const now = handoffNow();
      if (handoff.phase === 'hold') {
        const s = handoff.start;
        if (s) {
          try {
            pinHold(s.tx, s.tz, s.range, s.bearing, s.polar ?? 0);
          } catch { /* pin is best-effort */ }
        }
        driveMix(HANDOFF_START_MIX);
        // FRAME-MATCH + ready: keep the box honest (viewport settle refit),
        // then declare the matched sat frame the moment it is really on
        // screen. A refit rebuilds the pinned start, so the settle count
        // restarts — the post must track the CURRENT pin, never a stale one.
        // The swoop starts only after the ready signal — staged
        // inbound runs post-match — or past the hold cap (Lane A fallback).
        try {
          if (refitHandoffRange()) handoff.readyHits = 0;
        } catch { /* refit is best-effort */ }
        // BASE-APPLIED HOLD (twin-start-scale): keep the base instance on the
        // handed frame while the hold runs, so the reveal can never open over
        // imagery from a different ground scale. jumpTo (not the VEX-gated
        // sync) because the DEM may still be engaging; no-op once it agrees.
        try {
          seedBaseToHandedFrame();
        } catch { /* base seed is best-effort */ }
        // GATE-3 predictive precache (defect 6, twin side): from inbound hold
        // progress + pose-settle velocity, track scene-warm / pose-warm /
        // ready BEFORE the reveal lands (probe: __ring2.precache()). Never
        // gates the post itself — the settle counter below stays the post's
        // single owner — and never breaks the frame.
        try {
          const pc = handoff.precache;
          if (pc) {
            const perr = twinHoldPoseError(capturePose(), handoff.start);
            const nowMs = handoffNow();
            if (perr && pc.lastErr && Number.isFinite(pc.lastT) && nowMs > pc.lastT) {
              const dt = Math.max(1, nowMs - pc.lastT) / 1000;
              pc.vel = (pc.lastErr.posM - perr.posM) / dt; // +m/s = converging
            }
            pc.lastErr = perr;
            pc.lastT = nowMs;
            pc.poseOk = twinHoldPoseMatch(capturePose(), handoff.start);
            const st = precacheStatus({ poseOk: pc.poseOk, mapUp: !!map, frames: twinFrames });
            pc.scene = st.scene;
            pc.pose = st.pose;
            pc.warm = st.ready;
          }
        } catch { /* precache telemetry never breaks the frame */ }
        // Settle gate: a single agreeing frame withholds — post only after
        // READY_SETTLE_FRAMES consecutive agreements, so the signal lands
        // exactly when the live camera has settled on the hold frame. Any
        // mismatch resets the count; the check re-runs every hold frame
        // (slow boot simply takes more frames, never a false post).
        try {
          if (readyMatch()) {
            handoff.readyHits += 1;
            if (handoff.readyHits >= READY_SETTLE_FRAMES) postTwinReady();
          } else {
            handoff.readyHits = 0;
          }
        } catch { /* ready is best-effort */ }
        /* SEAM TONE sample (Phase-03 rev): the twin ground is graded to the
         * basemap ACTUALLY on screen, so take the readback while the hold is
         * parked on the very frame the dissolve will open over (and again
         * after a retarget re-pins to the arrival frame). Throttled — one
         * sample per settle window, never per frame: a full-frame readPixels
         * is milliseconds, not free. Failure is silent (the ground keeps the
         * palette it was built with — never a guessed dark). */
        try {
          const tNow = handoffNow();
          if (mapLoaded() && toneSamples < TONE_SAMPLE_BUDGET && tNow - lastToneSampleAt > TONE_SAMPLE_MIN_MS) {
            lastToneSampleAt = tNow;
            toneSamples += 1;
            sampleBasemapTone();
          }
        } catch { /* tone sample never breaks the hold */ }
        const heldMs = now - handoff.t0;
        // Task-36: the 25 s cap is SHELVED as an advance trigger — the hold
        // exits the hold on the ready post only, never blind. Past HOLD+CAP with no
        // post (fully-stalled loop, map down) the flight parks at the hold pose
        // (safe satellite frame) and raises capExpired for the probe; a
        // late post still releases normally, and Lane A's own reveal timeout
        // owns the fallback reveal either way.
        if (!handoff.readyPosted && !handoff.capExpired
          && heldMs >= HANDOFF_HOLD_MS + HANDOFF_READY_CAP_MS && twinFrames >= HANDOFF_PREWARM_MIN_FRAMES) {
          handoff.capExpired = true;
        }
        // Scroll-path painted release: the timed click path never posts
        // staged S, so its ready-gated exit below is untouched. A
        // painted-but-unready twin with fingers in the reveal band exits
        // the hold on paint — same leg-freezing path — so
        // fwdProgressForStagedS scrubs swoop then push+mix under the
        // fingers instead of parking at driveMix(0). The truly unpainted
        // case stays parked (pin + mix 0, no advance).
        const preStaged = handoff.fwdStagedS;
        const preStagedS = preStaged === null || preStaged === undefined ? null : Number(preStaged);
        const stagedInReveal = preStagedS !== null && Number.isFinite(preStagedS)
          && preStagedS >= TWIN_FWD_REVEAL_START_PX;
        // Deep-frame painted release (scroll path): a handed frame at/past
        // the map-side handoff gate (Z_HANDOFF) carries map pitch 45 — release
        // on paint like the staged band so the reveal dissolves off the iso
        // seed below, never a parked top-down hold whose ready-match an
        // off-site arrival can structurally never grant.
        const frameZ = Number(handoff.frame && handoff.frame.z);
        const frameDeep = Number.isFinite(frameZ) && frameZ >= Z_HANDOFF;
        // Round-9 junction fix: a STAGED release skips the 900ms hold floor —
        // the floor only bought tile-settle time before the twin became
        // visible, but the parent now gates overlay opacity on release
        // itself, so an early release is invisible until the fingers move it
        // (S is still parked at the gate). Waiting the floor with fingers
        // flowing only lengthens the dead park, then replays as a jump.
        // Unstaged (click/autoplay theatre) keeps the floor.
        // Task-31 reduced motion: the hold collapses to 0 (settled end).
        let holdFloor = reducedLegMs(HANDOFF_HOLD_MS, reducedMotion);
        try {
          if (fwdStagedOwnsIntro({ stagedS: preStagedS, deepFrame: frameDeep })) holdFloor = 0;
        } catch { /* floor removal is best-effort */ }
        const grantedRelease = heldMs >= holdFloor && handoff.readyPosted && handoff.arrived;
        const paintedStagedRelease = heldMs >= holdFloor && !handoff.readyPosted
          && paintedPosted && (stagedInReveal || frameDeep) && handoff.arrived;
        if (grantedRelease || paintedStagedRelease) {
          // Task-36 intro scrub: freeze the anchors into one forward leg
          // list — pose/mix/ring all read it as a pure function of progress
          // from here on. Staged scroll received during the hold only seeds
          // the release progress (the pin never moved, so the ready match
          // stayed honest). The legs start from the LIVE pose (no jump on
          // release), falling back to the pinned start when uncaptured.
          const st = handoff.start;
          const live = capturePose();
          let liveStart = live && live.eye && live.target
            ? { eye: live.eye, target: live.target }
            : null;
          // Lane eval-scale: a STAGED release dissolves over a map that is
          // HELD at the gate, so the twin's mid AND terminal both take the
          // gate's scale (lockStagedRange -> handoffRangeForFrame) instead of
          // the arrival/posted zoom — which can still be travelling under a
          // parked S. The retired constant-metre terminal (a second law:
          // viewport-scaled mid vs 18 km) is what made the delta swing from
          // -0.41x at the dissolve start to +0.38x at its end on an 800px
          // viewport, and it moved the ground scale again at the commit. The
          // push now rides stagedReleaseAnchors, i.e. a pure recentre at
          // constant range.
          const stagedRelease = fwdStagedOwnsIntro({ stagedS: handoff.fwdStagedS, deepFrame: frameDeep });
          let midPose = releaseFreshMid(handoff.mid);
          let toPose = handoff.to;
          if (stagedRelease) {
            const rLock = lockStagedRange(handoff.frame?.cy);
            /* NO VISIBLE SWOOP (Phase-03 rev, seam motion): the release pose,
             * the ring-iso mid and the push terminal all land on the SAME
             * locked range the map is held at, with the release pose also
             * lifted onto the iso pole — one law, in sector.js
             * (stagedReleaseAnchors), so node can pin it. Before this, a
             * boot/retarget pin that lagged the live frame left a real
             * 34.8 km -> 24.8 km (1.4x) convergence INSIDE the reveal: the
             * overlay was already 13-40% opaque while the twin's own camera
             * slid, which is exactly the "slow, noticeable slide from
             * terrain to twin" the owner reported. The twin must be on the
             * map's footprint from its FIRST visible frame; the only motion
             * the eye sees after that is the map's own, which has already
             * come to rest at the zoom ceiling. */
            if (Number.isFinite(rLock) && rLock > 0) {
              // Both anchors ride the held gate scale (poseAtRange === the
              // sector.js law, one implementation).
              midPose = poseAtRange(midPose, rLock);
              toPose = poseAtRange(toPose, rLock);
              // ... and the RELEASE pose joins them there (plus the iso pole),
              // so the swoop leg carries no scale travel at all.
              const rel = stagedReleaseAnchors({ startPose: liveStart, mid: midPose, to: toPose, range: rLock });
              if (rel?.start) liveStart = rel.start;
            }
          }
          const legs = buildForwardLegs({
            startPose: liveStart
              ?? (st ? { eye: startEye(st), target: { x: st.tx, y: st.ty, z: st.tz } } : null),
            // Round-8 release-fresh mid: the arrival-time anchor stale-dates
            // across the park ride (measured: arrival at z~10.8, grant at the
            // 11.5 ceiling — dissolving from a 10.8-scale iso over an 11.5
            // map reads as the unsynced seam). Re-derive the ring iso from
            // the freshest posted zoom (the grant-time re-emit proves the
            // listener and carries the live zoom), falling back to the handed
            // frame, then the frozen anchor. Same derivation as boot
            // (frameRange -> clamp rails -> poseAt at the attached angle).
            mid: midPose,
            to: toPose,
          });
          if (!legs) {
            endHandoffFlight();
            return;
          }
          handoff.from = live;
          // Release seed: scroll-path (deep handed frame) releases are
          // finger-owned even when no staged seed survived the iframe-boot
          // race (early S posts predate the twin listener and are lost —
          // the map re-emits the live S at grant, but the release may land
          // first). Park at the S-mapped progress and let scroll ticks drive
          // — never the autoplay clock behind the unrevealed overlay, which
          // played the push invisibly and read as a zoom-in cut while the
          // zoom-out reverse stayed scrubbed. Legs start from the live pose,
          // so the release is jump-free and scroll-up retraces it
          // symmetrically. Shallow click frames keep the autoplay intro.
          // Lane T: fwdStagedOwnsIntro is the single source for the
          // staged-vs-autoplay release decision (seed OR deep frame).
          const staged = stagedRelease; // one decision for legs + driver (see above)
          handoff.fwd = {
            legs,
            progress: fwdProgressForStagedS(handoff.fwdStagedS ?? 0),
            t0: now,
            staged,
          };
          handoff.phase = 'swoop';
          handoff.t0 = now;
        }
        return;
      }
      if (handoff.phase === 'swoop' || handoff.phase === 'push') {
        // Task-36 intro scrub: ONE 0..1 progress drives eye/target/mix
        // through the shared scrub pose law (poseForScrubProgress over the
        // legs frozen at hold exit) — no per-leg wall clocks. Autoplay
        // advances the scalar on a single clock until staged scroll takes
        // over (parent posts S; symmetric — scroll-up retreats the pose).
        // The phase label follows progress so probes + the close-time
        // reverse walker (buildReverseWalk) still see swoop vs push.
        const fwd = handoff.fwd;
        if (!fwd || !Array.isArray(fwd.legs) || !fwd.legs.length) {
          endHandoffFlight();
          return;
        }
        if (fwdAutoplayHeld({ staged: fwd.staged, stagedS: handoff.fwdStagedS })) {
          // Task-31 reduced motion: the staged driver jumps to the settled end.
          fwd.progress = progressForMotion(fwdProgressForStagedS(handoff.fwdStagedS ?? 0), reducedMotion);
        } else {
          const total = scrubTotalMs(fwd.legs);
          // Task-31 reduced motion: the autoplay clock jumps to the settled end.
          fwd.progress = progressForMotion(
            total > 0
              ? Math.min(1, Math.max(0, (now - fwd.t0) / total))
              : 1,
            reducedMotion,
          );
        }
        const fs = poseForScrubProgress(fwd.legs, fwd.progress);
        if (!fs) {
          endHandoffFlight();
          return;
        }
        try {
          applyFlightPose(fs.eye, fs.target);
        } catch { /* pose drive is best-effort */ }
        // Owner rev 2026-10-29: the staged melt follows the S reveal, not
        // the settle leg's last 1.3 ticks — the satellite->3D morph spreads
        // across the visible fade, so the switch is a crossfade, not a cut.
        // Autoplay intros keep the leg mix; staged scroll is the parent's S.
        // Task-31 reduced motion: the dissolve pins the settled end mix.
        const mixNow = reducedMotion
          ? HANDOFF_END_MIX
          : (fwd.staged
            ? mixForMotion(HANDOFF_END_MIX * fwdProgressForStagedS(handoff.fwdStagedS ?? 0), reducedMotion, HANDOFF_END_MIX)
            : mixForMotion(fs.mix, reducedMotion, HANDOFF_END_MIX));
        driveMix(mixNow);
        let swoopW = 0.5;
        try {
          const total = scrubTotalMs(fwd.legs);
          const m0 = Number(fwd.legs[0]?.ms);
          if (total > 0 && Number.isFinite(m0) && m0 > 0) swoopW = m0 / total;
        } catch { /* weight is best-effort; the pose above already applied */ }
        handoff.phase = fwd.progress < swoopW ? 'swoop' : 'push';
        if (fwd.progress >= 1) {
          /* Land on the pose the scrub law ENDS on (the last leg's), not on
           * handoff.to. A staged release re-derives both anchors onto the
           * map's locked gate range (lockStagedRange) while handoff.to is
           * still the boot terminal — snapping to it at progress 1 moved the
           * camera 24.8 km -> 18.0 km in ONE frame at the seam (a measured
           * 1.38x ground-scale pop, the last thing the eye sees before the
           * overlay goes fully opaque). fs IS the terminal at p=1 by
           * construction (poseForScrubProgress clamps to the last leg), so
           * the commit is now continuous with the dissolve it ends. */
          const to = (fs && fs.eye && fs.target) ? fs : handoff.to;
          try {
            if (to?.eye && to?.target) applyFlightPose(to.eye, to.target);
          } catch { /* snap is best-effort */ }
          driveMix(HANDOFF_END_MIX);
          endHandoffFlight();
        }
        return;
      }
      if (handoff.phase === 'reverse') {
        /* GATE-3 SCROLL-SCRUB: while scrub is active the wheel owns the walk
         * — pose comes from journey progress (same legs, same smootherstep,
         * same slider law as the timed engine, so scrub and timed renders
         * agree pose-for-pose) and the timed clock below is bypassed. At
         * progress 1 the final pin + {recede:true} post run the shared path. */
        if (handoff.scrub?.active) {
          const swalk = handoff.walk;
          const s = poseForScrubProgress(swalk?.legs, handoff.scrub.progress);
          if (!s) {
            const sd = handoff.start;
            if (sd) {
              try {
                pinHold(sd.tx, sd.tz, sd.range, sd.bearing, sd.polar ?? 0);
              } catch { /* pin is best-effort */ }
            }
            driveMix(HANDOFF_START_MIX);
            handoff.scrub = null;
            endHandoffFlight();
            postTwinClose();
            return;
          }
          try {
            applyFlightPose(s.eye, s.target);
          } catch { /* pose drive is best-effort */ }
          driveMix(s.mix);
          if (handoff.scrub.progress >= 1) {
            // Round-5: post from ring-iso (matches the parent cut) — never top-down.
            pinReverseEnd();
            handoff.scrub = null;
            endHandoffFlight();
            postTwinClose();
          }
          return;
        }
        // Generic reverse walk: step the leg list built at close time from
        // the named inbound stages actually passed. Each leg flies from the
        // previous waypoint to the next stage pose over that stage's own
        // forward ms with the slider riding down to full satellite; the
        // final pin restores the hold pose + slider 0 even if an anchor went
        // missing mid-walk — then the {recede:true} close posts.
        const walk = handoff.walk;
        if (!walk || !Array.isArray(walk.legs) || walk.i >= walk.legs.length) {
          // Round-5: post from ring-iso (matches the parent cut) — never top-down.
          pinReverseEnd();
          endHandoffFlight();
          postTwinClose();
          return;
        }
        const leg = walk.legs[walk.i];
        // Task-31 reduced motion: zero-ms legs snap to the settled end.
        const span = reducedLegMs(Number.isFinite(leg.ms) && leg.ms > 0 ? leg.ms : HANDOFF_SWOOP_MS, reducedMotion);
        const t = span > 0 ? Math.min(1, Math.max(0, (now - walk.legT0) / span)) : 1;
        const k = easeInOutSmoother(t); // GATE-3 REVISION tempo: mirror curve
        const fe = (leg.from && leg.from.eye) || leg.eye;
        const ft = (leg.from && leg.from.target) || leg.target;
        try {
          applyFlightPose(
            { x: lerp(fe.x, leg.eye.x, k), y: lerp(fe.y, leg.eye.y, k), z: lerp(fe.z, leg.eye.z, k) },
            { x: lerp(ft.x, leg.target.x, k), y: lerp(ft.y, leg.target.y, k), z: lerp(ft.z, leg.target.z, k) },
          );
        } catch { /* pose drive is best-effort */ }
        driveMix(lerp(Number.isFinite(leg.fromMix) ? leg.fromMix : HANDOFF_START_MIX, leg.mix, k));
        if (t >= 1) {
          walk.i += 1;
          walk.legT0 = now;
          if (walk.i >= walk.legs.length) {
            const s = handoff.start;
            if (s) {
              try {
                pinHold(s.tx, s.tz, s.range, s.bearing, s.polar ?? 0);
              } catch { /* pin is best-effort */ }
            }
            driveMix(HANDOFF_START_MIX);
            endHandoffFlight();
            postTwinClose();
          }
        }
      }
    } catch { /* flight never breaks the frame */ }
  }
  function postTwinClose() {
    // Extended payload first (parent recedes on {recede:true}), then the
    // legacy bare string — the current parent closes only on strict string
    // equality, so both fire until the parent learns the object form.
    handoff.closePosted = true;
    try {
      window.parent?.postMessage(buildTwinCloseMessage(true), '*');
    } catch { /* parent notify is best-effort */ }
    try {
      window.parent?.postMessage(TWIN_CLOSE_MSG, '*');
    } catch { /* parent notify is best-effort */ }
    try {
      (window.__ring2closeOut ?? (window.__ring2closeOut = [])).push(buildTwinCloseMessage(true));
    } catch { /* probe log is best-effort */ }
  }
  /* Close entry: REVERSE-FROM-ANYWHERE — captures the live pose + mix at
   * close time and walks back through the stages actually passed (never a
   * jump to a canned start), then signals the parent with {recede:true}.
   * X (parent chrome) + browser-back are parent-owned — the parent tears the
   * iframe down directly; Esc, the sister HUD lane, and parent close
   * messages call this. Safe standalone (no frame): notifies now.
   * Idempotent: a close after the post re-posts without re-flying.
   * Task 37: the reverse is ALWAYS scrub-owned — the walk is built from the
   * live pose, handed to handoff.scrub at the live progress, and an explicit
   * close drives that scrub to 1 through paintScrubPose (completeScrubReverse).
   * No wall clock ever restarts here; the wheel stays the analog path. */
  function requestTwinClose() {
    try {
      if (handoff.phase === 'reverse') {
        if (handoff.scrub?.active) completeScrubReverse();
        return true; // already running: drive it home, never re-fly
      }
      if (!handoff.start) {
        postTwinClose(); // standalone: no frame to reverse to
        return true;
      }
      if (handoff.closePosted && handoff.phase === 'done') {
        postTwinClose(); // repeat close: re-post, never re-fly
        return true;
      }
      const prevPhase = handoff.phase;
      // Generic reverse walk over the named inbound stages actually passed
      // (sector.js order + poses — never a jump to a canned start). The
      // sector-owned plan label stays on the probe for compat.
      handoff.revMode = reversePlanForPhase(prevPhase);
      const walk = buildReverseWalk(prevPhase);
      if (!walk.legs.length) {
        // Still at the ring-frame hold pose: no stage was entered, so
        // the mirror is a pin + mix 0 + immediate post.
        try {
          const s = handoff.start;
          pinHold(s.tx, s.tz, s.range, s.bearing, s.polar ?? 0);
          driveMix(HANDOFF_START_MIX);
        } catch { /* pin is best-effort */ }
        handoff.walk = null;
        endHandoffFlight();
        postTwinClose();
        return true;
      }
      const cur = walk.from;
      if (!cur || !cur.eye || !cur.target) {
        postTwinClose();
        return false;
      }
      // Hand the live-posed walk to the scrub at the live progress (0: the
      // walk starts where the camera is) and drive it home now — the same
      // legs, same smootherstep, same slider law as the wheel path, so Esc
      // and the wheel agree pose-for-pose.
      handoff.from = cur;
      handoff.walk = { legs: walk.legs, i: 0, legT0: handoffNow() };
      handoff.scrub = { active: true, progress: 0, accum: 0, justEntered: false };
      handoff.entryAccum = 0;
      handoff.phase = 'reverse';
      try {
        twin.controls.enabled = false;
      } catch { /* flight still drives the camera */ }
      completeScrubReverse();
      return true;
    } catch {
      try {
        postTwinClose();
      } catch { /* parent notify is best-effort */ }
      return false;
    }
  }

  /* GATE-3 SCROLL-SCRUB, twin side: zoom-out-at-max enters the staged
   * reverse and the wheel scrubs the whole way back, stage by stage,
   * symmetric with the way in (wheel-up = outward/reverse intent, the same
   * sign the map-side scroll trigger treats as close — see sector.js
   * TWIN_SCRUB_WHEEL_PX convention). Entry has two paths: a decisive
   * OUTWARD wheel AT the zoom clamp (onTwinScrubWheel — inward wheels pass
   * through to OrbitControls, which dollies back in natively), or
   * ACCUMULATED outward wheel/pinch delta at the clamp (same handler —
   * covers pinch-outs and trackpad dust, since pinch wheels stay native).
   * An unowned reverse takes outward non-pinch wheels over the same way
   * (takeover at the live progress, no pose jump). Scrubbing back to 0
   * hands free orbit back (symmetric exit); scrubbing to 1 pins the hold pose +
   * posts {recede:true} on the shared path. Never breaks boot/input. */
  function rangeNow() {
    try {
      const r = twin?.camera?.position?.distanceTo?.(twin?.controls?.target);
      return Number.isFinite(r) ? r : null;
    } catch {
      return null;
    }
  }
  /* Enter the wheel-owned staged reverse from twin mode (done). Same leg
   * list as the timed close-from-done — push, swoop, hold waypoints — so the
   * journey back walks the identical stages. Non-done phases defer to the
   * timed requestTwinClose path. */
  function enterScrubReverse() {
    try {
      if (handoff.phase === 'reverse') return true;
      if (!handoff.start || handoff.closePosted) return false;
      if (handoff.phase !== 'done') {
        requestTwinClose();
        return true;
      }
      handoff.revMode = reversePlanForPhase('done');
      const walk = buildReverseWalk('done');
      if (!walk.legs.length) {
        try {
          const s = handoff.start;
          pinHold(s.tx, s.tz, s.range, s.bearing, s.polar ?? 0);
          driveMix(HANDOFF_START_MIX);
        } catch { /* pin is best-effort */ }
        handoff.walk = null;
        handoff.scrub = null;
        endHandoffFlight();
        postTwinClose();
        return true;
      }
      const cur = walk.from;
      if (!cur || !cur.eye || !cur.target) return false;
      handoff.from = cur;
      handoff.walk = { legs: walk.legs, i: 0, legT0: handoffNow() };
      handoff.scrub = { active: true, progress: 0, accum: 0, justEntered: true };
      handoff.entryAccum = 0;
      handoff.phase = 'reverse';
      try {
        twin.controls.enabled = false;
      } catch { /* flight still drives the camera */ }
      return true;
    } catch {
      return false;
    }
  }
  /* Explicit-close completion (Task 37 — Esc / parent-X / close message):
   * drives the scrub-owned reverse to progress 1 through paintScrubPose,
   * then the shared pin + {recede:true} post. Same legs, same smootherstep,
   * same slider law as the wheel path — never a wall clock, never a pose
   * jump. False when no scrub owns the reverse. */
  function completeScrubReverse() {
    try {
      const sc = handoff.scrub;
      if (!sc?.active) return false;
      sc.progress = 1;
      sc.justEntered = false;
      paintScrubPose();
      finishScrubReverse();
      return true;
    } catch {
      return false;
    }
  }
  /* Paint the scrubbed pose immediately (called from the wheel handler so
   * high-frequency bursts read continuously instead of waiting a frame).
   * True when the journey completed (caller pins + posts). */
  function paintScrubPose() {
    try {
      const sc = handoff.scrub;
      if (!sc?.active) return false;
      const s = poseForScrubProgress(handoff.walk?.legs, sc.progress);
      if (!s) return false;
      try {
        applyFlightPose(s.eye, s.target);
      } catch { /* pose drive is best-effort */ }
      driveMix(s.mix);
      return sc.progress >= 1;
    } catch {
      return false;
    }
  }
  function finishScrubReverse() {
    // Round-5: post from ring-iso (matches the parent cut) — never top-down.
    pinReverseEnd();
    handoff.scrub = null;
    endHandoffFlight();
    postTwinClose();
  }
  /* Task-36 staged forward driver (parent -> twin): the map-side staged
   * scrub posts { type:'safepipe-twin-staged', s, z } as S accumulates past
   * the gate. Receiving the first one flips the intro scrub from autoplay
   * to staged (progress follows the S mapping; symmetric on scroll-up).
   * In hold the pin never moves — S only seeds the release progress, so
   * the ready match stays honest. z (round-8) is the map's live zoom at
   * post time — the release recomputes mid from the freshest z so the park
   * ride (zoom travelling under a parked S) can't stale-date the dissolve.
   * Never breaks boot/input. */
  function applyTwinStagedS(s, z) {
    try {
      const v = Number(s);
      if (!Number.isFinite(v)) return false;
      handoff.fwdStagedS = Math.max(0, v);
      try {
        const zz = Number(z);
        if (Number.isFinite(zz)) handoff.fwdStagedZ = zz;
      } catch { /* zoom stamp is best-effort */ }
      try {
        handoff.fwdStagedAt = handoffNow();
      } catch { /* freshness stamp is best-effort */ }
      /* ISO-POSE TRACK (staged band): while still in hold with the staged
       * driver owning the intro, converge the pinned hold onto the iso
       * pole — polar-only (same anchor/range/bearing; center/scale stay
       * with the lock/scale lanes). An early-booted shell pins its boot
       * polar (top-down for pre-grade boots) and the refit/retarget path
       * preserves it (keepPolar), so without this the staged release would
       * freeze legs from a top-down pose and replay the 0->45 terrain ramp
       * under a map held at 45. Pre-release the overlay reads 0
       * (release-gated), so the convergence is invisible; at release the
       * live pose is already iso and the frozen swoop holds the pole at
       * every S tick. One-shot (skips once on-pole — no per-tick pin
       * churn against damping). */
      try {
        if (handoff.phase === 'hold') {
          const fz = Number(handoff.frame?.z);
          const deep = Number.isFinite(fz) && fz >= Z_HANDOFF;
          if (fwdStagedOwnsIntro({ stagedS: handoff.fwdStagedS, deepFrame: deep })) {
            const s0 = handoff.start;
            if (s0 && Math.abs(Number(s0.polar) - HANDOFF_ISO_POLAR_DEG) > 1e-9) {
              handoff.start = pinHold(s0.tx, s0.tz, s0.range, s0.bearing, HANDOFF_ISO_POLAR_DEG);
            }
          }
        }
      } catch { /* iso convergence never breaks the staged drive */ }
      if (handoff.fwd && (handoff.phase === 'swoop' || handoff.phase === 'push')) {
        handoff.fwd.staged = true;
      }
      return true;
    } catch {
      return false;
    }
  }
  window.addEventListener('message', (e) => {
    try {
      if (!isTwinStagedMessage(e?.data)) return;
      applyTwinStagedS(e.data.s, e.data.z);
    } catch { /* staged drive never breaks input */ }
  });
  /* Boot-once retarget (parent -> twin): the arrival frame lands on the
   * live shell instead of reloading it. While still in hold (pre-release)
   * re-pin the hold pose onto the arrival frame — same derivation as boot
   * (frameTarget + refitHandoffRange, which restarts the settle count so
   * the ready-match settles on the arrival scale/center). Tiles/details
   * already streaming just re-aim: selective update, shell never reboots.
   * CONTENT-READY: a retarget re-arms the hold — a ready posted on an
   * earlier pin (the dive warms the shell onto near-arrival frames, so it
   * can settle pre-arm) resets here, or the seal would force a wasteful
   * fresh navigation at arrival on the warmest shell of the dive. The
   * settle gate below re-posts on the new pin within frames. Past hold
   * the staged stream owns the pose — ignore. Never breaks boot. */
  window.addEventListener('message', (e) => {
    try {
      if (!isTwinRetargetMessage(e?.data)) return;
      const f = parseTwinRetargetFrame(e?.data);
      if (!f) return;
      /* Phase 05: a reused warm shell receives the map's selection on the
       * retarget message (no navigation happened, so no ?asset= URL). */
      try {
        if (f.asset) selectAsset(f.asset, { wo: f.wo, source: 'retarget' });
      } catch { /* selection on a retarget is best-effort */ }
      if (!handoff || handoff.phase !== 'hold') return;
      /* ANCHOR LAW (see the boot anchor): a retarget may only MOVE the
       * anchor while the new frame's center is still over the sector. A
       * warm shell re-pinned to a wide/country frame keeps the sector pin
       * (and skips the refit, whose range law reads that frame's zoom) —
       * otherwise the flight boresights empty ground ~3 Mm away and the
       * twin paints nothing at all. */
      const ta = frameTarget(f);
      if (sectorPin && (!ta || !frameAnchorOnSite(ta, sectorPin))) {
        handoff.frame = { ...f };
        return;
      }
      // Arrival gate (see handoff.arrived): a progressive (non-arrival) pin
      // clears it — the shell is warming, not arriving — and the arrival pin
      // sets it back. Same-frame postMessage delivery is FIFO, so a stale
      // progressive pin can never land after the arrival pin.
      if (e?.data?.arrival === true) handoff.arrived = true;
      else handoff.arrived = false;
      handoff.readyPosted = false;
      handoff.readyHits = 0;
      // New pin = new hold: the floor + cap measure from the current pin, so
      // a warming shell that keeps getting re-pinned never matures an exit
      // pre-arm (a matched pin would otherwise release 900ms after posting
      // and autoplay the intro invisibly, stranding arrival on a done shell).
      try {
        handoff.t0 = handoffNow();
      } catch { /* floor restart is best-effort */ }
      handoff.frame = f;
      try {
        const a = frameTarget(f);
        if (a) handoff.anchor = { x: a.x, z: a.z };
      } catch { /* anchor is best-effort */ }
      try {
        handoff.azim = -(((Number(f.bearing) || 0) * Math.PI) / 180);
      } catch { /* azim is best-effort */ }
      try {
        if (window.__ring2 && window.__ring2.sector) window.__ring2.sector.frame = { ...f };
      } catch { /* probe is best-effort */ }
      try {
        refitHandoffRange();
      } catch { /* refit is best-effort */ }
    } catch { /* retarget never breaks the frame */ }
  });
  /* Capture-phase wheel over the twin container (runs before OrbitControls'
   * own canvas listener, so stopPropagation keeps a consumed gesture from
   * fighting the scrubbed pose). Consumes ONLY scrub gestures — every other
   * non-pinch wheel is sign-flipped and re-dispatched to the twin canvas so
   * OrbitControls dollies the OSM direction (drag-up = out, drag-down = in,
   * the map-side installWheelFlip convention; pinch stays native on both
   * sides): free orbit, intro flight, free orbit away from the clamp, and
   * the timed reverse except outward takeover. */
  function twinFlipToOrbit(e) {
    // Fail-open: no canvas, bad delta, or unclonable event => native runs.
    try {
      if (!e || e.__zoomFlipped) return;
      const dY = Number(e?.deltaY);
      if (!Number.isFinite(dY) || dY === 0) return;
      let canvas = null;
      try { canvas = twinDiv?.querySelector?.('canvas') ?? null; } catch { canvas = null; }
      if (!canvas) return;
      let clone = null;
      try {
        clone = new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          deltaX: -(Number(e.deltaX) || 0),
          deltaY: -dY,
          deltaZ: Number(e.deltaZ) || 0,
          deltaMode: e.deltaMode,
          clientX: e.clientX, clientY: e.clientY,
          screenX: e.screenX, screenY: e.screenY,
          ctrlKey: false, shiftKey: !!e.shiftKey,
          altKey: !!e.altKey, metaKey: !!e.metaKey,
        });
        clone.__zoomFlipped = true;
      } catch { return; }
      try { e.preventDefault(); } catch { /* consume is best-effort */ }
      try { e.stopPropagation(); } catch { /* consume is best-effort */ }
      canvas.dispatchEvent(clone);
    } catch { /* flip never breaks input */ }
  }
  function onTwinScrubWheel(e) {
    try {
      if (e?.__zoomFlipped) return;
      const pinch = !!(e?.ctrlKey || e?.metaKey);
      const dY = Number(e?.deltaY);
      if (!Number.isFinite(dY) || dY === 0) return;
      // Pinch is NOT dropped here: it stays native for zoom (never counts
      // toward scrub progress), but its outward delta feeds the done-phase
      // entry accumulator below — the dwell-counter's pinch exit, gestured.
      if (!handoff.start || handoff.closePosted) { if (!pinch) twinFlipToOrbit(e); return; }
      // Native pinch-zoom everywhere except the done-phase clamp entry:
      // flipping a pinch clone would convert it into a plain dolly.
      if (pinch && handoff.phase !== 'done') return;
      if (handoff.phase === 'done') {
        // Reverse-initiation (notch-1 alive): an outward wheel enters the
        // staged reverse on the FIRST notch at ANY range — never a dolly
        // budget through free orbit first. Inward wheels pass through to
        // OrbitControls, which dollies back in natively — entering on an
        // inward gesture would park controls-disabled at progress 0 for no
        // reason. Pinch stays native (its zoom belongs to OrbitControls);
        // only at the clamp does accumulated outward pinch delta cross in,
        // pose-native, so pinch-out arrivals still cross on gesture.
        if (dY >= 0) { handoff.entryAccum = 0; if (!pinch) twinFlipToOrbit(e); return; }
        if (pinch) {
          const r = rangeNow();
          if (!Number.isFinite(r) || !isAtMaxZoom(r)) { handoff.entryAccum = 0; return; }
          const upd = scrubEntryForDelta(handoff.entryAccum ?? 0, dY, { enterPx: TWIN_SCRUB_PINCH_ENTER_PX });
          handoff.entryAccum = upd.accum;
          if (!upd.enter) return;
          handoff.entryAccum = 0;
          if (!enterScrubReverse()) return;
          return; // entered on pinch: pose stays native, wheel owns it from here
        }
        handoff.entryAccum = 0;
        if (!enterScrubReverse()) { twinFlipToOrbit(e); return; }
        if (handoff.phase !== 'reverse' || !handoff.scrub?.active) { twinFlipToOrbit(e); return; }
      } else if (handoff.phase === 'reverse' && !handoff.scrub?.active) {
        // Unowned reverse (defensive — closes always hand a scrub now):
        // outward non-pinch wheels take over at the live progress.
        if (pinch) return;
        if (dY >= 0 || !handoff.walk) return;
        handoff.scrub = {
          active: true,
          progress: scrubProgressForWalk(handoff.walk.legs, handoff.walk.i, handoff.walk.legT0, handoffNow()),
          accum: 0,
          justEntered: false,
        };
      } else if (!(handoff.phase === 'reverse' && handoff.scrub?.active)) {
        twinFlipToOrbit(e); return;
      }
      const sc = handoff.scrub;
      if (!sc?.active) { twinFlipToOrbit(e); return; }
      if (pinch) return; // pinch stays native even while owned (progress law ignores it; never swallow it)
      try {
        e.preventDefault();
      } catch { /* consume is best-effort */ }
      try {
        e.stopPropagation();
      } catch { /* consume is best-effort */ }
      sc.accum = (Number(sc.accum) || 0) + Math.abs(dY);
      // Pinch never counts toward journey progress (sector.js convention —
      // pinch stays with OrbitControls); it still consumes while owned.
      sc.progress = scrubProgressForWheel(sc.progress, dY, { pinch });
      const wasEnter = !!sc.justEntered;
      sc.justEntered = false;
      if (sc.progress >= 1) {
        paintScrubPose();
        finishScrubReverse();
        return;
      }
      // Symmetric exit: scrubbed all the way back in (past the entering
      // gesture) hands free orbit back at the live scrubbed pose.
      if (sc.progress <= 0 && !wasEnter) {
        paintScrubPose();
        handoff.scrub = null;
        handoff.walk = null;
        endHandoffFlight();
        return;
      }
      paintScrubPose();
    } catch { /* wheel never breaks input */ }
  }
  try {
    twinDiv?.addEventListener?.('wheel', onTwinScrubWheel, { passive: false, capture: true });
  } catch { /* scrub entry is best-effort */ }

  /* Delegated fullscreen state (twin-side). Embedded (?embed=1): the HUD
   * FULLSCREEN button posts { type:'safepipe-twin-fullscreen', on } to the
   * parent and its label follows the parent's echoed state — the twin never
   * fullscreens its own document (that would hide the parent's CLOSE).
   * Standalone: native self-fullscreen stands, this stays inert. Probe:
   * window.__ring2.fs { delegated, on }, window.__ring2fsOut[] (posted). */
  let fsDelegated = false;
  let fsOn = false;
  function paintDelegatedFsLabel(btn, on) {
    try {
      btn.textContent = on ? 'EXIT FULL' : 'FULLSCREEN';
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    } catch { /* label sync never breaks boot */ }
  }
  /* Embed-mode HUD fullscreen (owner verdict 2026-10-29): fullscreen needs
   * transient user activation in the PARENT document, and a postMessage
   * handler has none — so the parent owns the real control (its overlay-bar
   * button, a true gesture). The iframe button therefore must not be the only
   * control: in embed mode it is DEMOTED out of the chrome (hidden, out of the
   * tab order, aria-hidden) while the delegated message path below stays wired
   * for a parent that echoes state or re-enables it. Standalone keeps the
   * native button exactly as before. */
  function demoteEmbeddedFsButton(btn) {
    try {
      if (!btn) return false;
      btn.hidden = true;
      btn.setAttribute('aria-hidden', 'true');
      btn.setAttribute('tabindex', '-1');
      btn.setAttribute('data-ring2-fs', 'demoted');
      try {
        btn.style.display = 'none';
      } catch { /* inline style is best-effort */ }
      return true;
    } catch {
      return false;
    }
  }
  function wireDelegatedFullscreen(embedded) {
    fsDelegated = !!embedded;
    let btn = null;
    try {
      btn = hud?.els?.fsBtn ?? document.querySelector('.ops-hud__fs') ?? null;
    } catch { /* probe ref is best-effort */ }
    try {
      window.__ring2.fs = { delegated: fsDelegated, on: fsOn };
    } catch { /* probe write is best-effort */ }
    if (!btn) return false;
    try {
      window.__ring2.fsBtn = btn;
    } catch { /* probe ref is best-effort */ }
    if (!embedded) return false; // standalone: native self-fullscreen stands
    // Demote, never remove: the delegated path below keeps working, the
    // parent's own bar button is the primary control.
    demoteEmbeddedFsButton(btn);
    // Ancestor capture runs before hud-overlays.js' bubble-phase native
    // handler on the button itself (a same-node capture listener would lose
    // the registration-order race at target). stopPropagation at this level
    // keeps requestFullscreen from ever firing while embedded.
    window.addEventListener('click', (e) => {
      try {
        const t = e?.target?.closest?.('.ops-hud__fs');
        if (!t) return;
        e.preventDefault();
        e.stopPropagation();
        let cur = false;
        try {
          cur = t.getAttribute('aria-pressed') === 'true';
        } catch { /* default to requesting on */ }
        const next = !cur;
        try {
          window.parent?.postMessage(buildTwinFullscreenMessage(next), '*');
        } catch { /* parent notify is best-effort */ }
        try {
          (window.__ring2fsOut ?? (window.__ring2fsOut = [])).push(
            buildTwinFullscreenMessage(next),
          );
        } catch { /* probe log is best-effort */ }
      } catch { /* delegation never breaks input */ }
    }, true);
    // The parent's echo is the label's single source of truth while
    // embedded (map-side Lane-1 owns the target + state).
    window.addEventListener('message', (e) => {
      try {
        if (!isTwinFullscreenMessage(e?.data)) return;
        fsOn = !!e.data.on;
        const b = hud?.els?.fsBtn ?? document.querySelector('.ops-hud__fs') ?? btn;
        if (b) paintDelegatedFsLabel(b, fsOn);
        try {
          window.__ring2.fs = { delegated: true, on: fsOn };
        } catch { /* probe write is best-effort */ }
      } catch { /* label sync never breaks the frame */ }
    });
    return true;
  }

  window.__ring2 = {
    map,
    twin,
    mix: mixCtl,
    // Task-31 probe surface: the boot flag readings + live perf census so a
    // headless harness verifies the boot line without scraping console text.
    postEnabled,
    reducedMotion,
    perf: () => {
      try {
        const census = countSceneInstances(twin?.scene);
        let drawCalls = census.meshes;
        let triangles = null;
        try {
          const info = twin?.renderer?.info?.render;
          if (info) {
            if (Number.isFinite(Number(info.calls))) drawCalls = Number(info.calls);
            if (Number.isFinite(Number(info.triangles))) triangles = Number(info.triangles);
          }
        } catch { /* census fallback stands */ }
        return {
          pixelCap: PIXEL_RATIO_CAP,
          postEnabled,
          reducedMotion,
          ...census,
          drawCalls,
          triangles,
          verdict: perfBudgetVerdict({ ...census, drawCalls, triangles }),
        };
      } catch {
        return null;
      }
    },
    hud,
    /* Phase 02/03 live UI (lane-ui). Getters because the registry/feed load
     * asynchronously after this object is published; probes poll them. */
    get assets() { return assetRegistry; },
    get assetPicker() { return assetPicker; },
    get assetPanel() { return assetPanel; },
    get opsLayer() { return opsLayer; },
    get opsPanel() { return opsPanel; },
    ops: {
      state: () => ({ ...opsSelection }),
      markers: () => markerSetStats(),
      select: (key, opts) => selectAsset(key, opts),
      hover: (key) => hoverAsset(key ? assetRegistry?.byKey?.get?.(key) : null),
      selectWorkOrder: (id, opts) => {
        const fixture = workOrderById(id);
        return fixture ? selectWorkOrder(fixture, null, opts) : null;
      },
      selectCrew: (id) => selectCrew(opsLayer?.crewStates?.().find((s) => s.id === id) ?? null),
      crews: () => opsLayer?.crewStates?.() ?? [],
      setDay: (day) => setTime(day),
      screenPositions: () => opsLayer?.screenPositions?.() ?? {},
      measureFocus: (key) => {
        const record = assetRegistry?.byKey?.get?.(key);
        return record ? opsLayer?.measureAnchor?.(record, 0) : null;
      },
      stats: () => opsLayer?.stats?.() ?? null,
      tolerancePx: FOCUS_TOLERANCE_PX,
    },
    get time() { return timeFeed; },
    get timeBar() { return timeBar; },
    get sceneTime() { return sceneTimeLayer; },
    sceneTimeStats: () => { try { return sceneTimeLayer?.stats?.() ?? null; } catch { return null; } },
    get liveSource() { return liveSource; },
    refreshLive: (force = true) => { try { return liveSource?.refresh?.({ force }); } catch { return null; } },
    /* Phase 05 probes: real audio bus + action pipeline/panel. */
    get sound() { return soundRef; },
    get actions() { return opsPipeline; },
    get actionsPanel() { return actionsPanel; },
    selectAsset: (key, opts) => selectAsset(key, opts),
    pickAt: (clientX, clientY) => pickAt(clientX, clientY),
    setTime: (day) => setTime(day),
    getTimeState: () => getTimeState(),
    build: BUILD_ID,
    zoomFlip: 'up-out',
    getPose: () => twin.getPose(),
    setMix: (v) => mixCtl.setMix(v),
    setViewPreset: (name) => setViewPreset(name),
    setLevel: handleLevel,
    onLevel: handleLevel,
    getStatus,
    // GATE-3 REVISION: the map's commit gate needs to know whether this twin
    // has a REAL frame, not merely a live listener. `ready`/`painted` prove
    // the listener is alive; a painted-but-black canvas is the exact failure
    // the gate must never commit on. Expose the same signals the first-paint
    // post already computes: painted frames, basemap tile-idle, terrain live.
    // Lane T: coverage/spread ride alongside (same synchronous frame the
    // twin sampled right after render — null until the first sample lands,
    // so the map side withholds instead of guessing). Shape stays a
    // superset: frames/mapIdle/sceneLive keep their names and meaning.
    content: () => {
      let mapIdle = false;
      try {
        mapIdle = map && typeof map.loaded === 'function' ? !!map.loaded() : false;
      } catch { mapIdle = false; }
      let sceneLive = false;
      try {
        sceneLive = typeof terrainState === 'function' ? terrainState() === 'vex' : false;
      } catch { sceneLive = false; }
      let coverage = null;
      let spread = null;
      try {
        const s = typeof twin.sampleContent === 'function' ? twin.sampleContent() : null;
        const cov = Number(s?.coverage);
        const spr = Number(s?.spread);
        coverage = Number.isFinite(cov) ? cov : null;
        spread = Number.isFinite(spr) ? spr : null;
      } catch { coverage = null; spread = null; }
      // CONTENT-OK: the pixel fold verdict (coverage/spread vs the twin's own
      // thresholds), computed HERE with the twin's single law so the map can
      // refuse a blank-but-idle canvas without duplicating it. null until the
      // first sample lands — the map withholds, never guesses.
      /* MIX-VISIBILITY (Phase-03 black twin): below TWIN_CONTENT_MIN_MIX the
       * twin canvas is transparent BY DESIGN (satellite owns the frame, the
       * twin's clear alpha is 0), so its readback is legitimately empty. A
       * hard `false` there tells the parent "blank canvas" and freezes the
       * scrub before the mix ever rises — a deadlock, not a diagnosis. The
       * verdict is null (withhold) while the twin is not painting.
       * [plan:2026-10-11_202541-ops3d-v3-realworld-iteration.md#phase-03] */
      let visible = true;
      try {
        const eff = Number(mixCtl?.getEffMix?.() ?? mixCtl?.getMix?.() ?? 100);
        visible = !Number.isFinite(eff) || eff >= TWIN_CONTENT_MIN_MIX;
      } catch { visible = true; }
      let contentOk = null;
      try {
        contentOk = twinContentVerdict({
          frames: twinFrames,
          mapIdle,
          sceneLive,
          coverage,
          spread,
          minFrames: HANDOFF_PREWARM_MIN_FRAMES,
          visible,
        });
      } catch { contentOk = null; }
      return { frames: twinFrames, mapIdle, sceneLive, coverage, spread, contentOk };
    },
    handoff,
    requestTwinClose,
    handoffPhase: () => handoff.phase,
    /* BASE-APPLIED probe (twin-start-scale): the base instance's own camera
     * against the handed frame — the arbiter the reveal/first-paint gates
     * read. `applied` null = no handed frame (not asserted). */
    base: () => {
      try {
        const f = handoff.frame;
        return {
          up: !!map,
          applied: f ? baseFrameApplied(f) : null,
          zoom: map && typeof map.getZoom === 'function' ? map.getZoom() : null,
          pitch: map && typeof map.getPitch === 'function' ? map.getPitch() : null,
          want: f ? { z: f.z, pitch: holdPolarForFrame(f) } : null,
          range: Number.isFinite(Number(handoff.start?.range)) ? Number(handoff.start.range) : null,
          ready: handoff.readyPosted === true,
          painted: paintedPosted === true,
        };
      } catch { return null; }
    },
    // Force a fresh basemap tone readback (probe/verification hook: the seam
    // is measured at the pose the dissolve opens over, so the harness needs
    // to re-sample after it parks the camera there).
    sampleTone: () => {
      try {
        return sampleBasemapTone({ force: true });
      } catch {
        return false;
      }
    },
    ready: () => handoff.readyPosted,
    readyDetail: () => ({
      posted: handoff.readyPosted,
      hits: handoff.readyHits,
      phase: handoff.phase,
      out: (window.__ring2readyOut ?? []).length,
    }),
    revMode: () => handoff.revMode,
    revWalk: () => (handoff.walk ? handoff.walk.legs.map((l) => l.name) : null),
    scrub: () => {
      let range = null;
      try {
        range = twin?.camera?.position?.distanceTo?.(twin?.controls?.target) ?? null;
      } catch { range = null; }
      return {
        phase: handoff.phase,
        active: !!handoff.scrub?.active,
        progress: handoff.scrub?.progress ?? null,
        accum: handoff.scrub?.accum ?? null,
        entryAccum: handoff.entryAccum ?? null,
        legs: handoff.walk ? handoff.walk.legs.map((l) => l.name) : null,
        range,
        atMax: Number.isFinite(range) ? isAtMaxZoom(range) : null,
        closeOut: (window.__ring2closeOut ?? []).length,
      };
    },
    scrubWheel: (dY) => {
      try {
        onTwinScrubWheel({ deltaY: dY, ctrlKey: false, metaKey: false, preventDefault() {}, stopPropagation() {} });
        return true;
      } catch {
        return false;
      }
    },
    // Task-36 intro-scrub probe: forward progress + staged driver state.
    // Lane T: held reports the autoplay-hold decision (same law the frame
    // advance reads), so the probe lane can assert parked-vs-clock.
    fwd: () => ({
      phase: handoff.phase,
      progress: handoff.fwd?.progress ?? null,
      staged: !!handoff.fwd?.staged,
      held: fwdAutoplayHeld({ staged: !!handoff.fwd?.staged, stagedS: handoff.fwdStagedS ?? null }),
      stagedS: handoff.fwdStagedS ?? null,
      capExpired: !!handoff.capExpired,
      legs: handoff.fwd ? handoff.fwd.legs.map((l) => l.name) : null,
    }),
    setStagedS: (s) => applyTwinStagedS(s),
    // GATE-3 native-zoom entry probe (handoff12-B): handed frame vs pinned
    // hold vs live camera — continuity proof for off-nominal entries.
    entry: () => {
      let live = null;
      try {
        live = capturePose();
      } catch { live = null; }
      let holdErrM = null;
      try {
        holdErrM = handoff.start ? twinHoldPoseError(live, handoff.start)?.posM ?? null : null;
      } catch { holdErrM = null; }
      return {
        frame: handoff.frame ? { ...handoff.frame } : null,
        anchor: handoff.anchor ? { ...handoff.anchor } : null,
        start: handoff.start ? { ...handoff.start } : null,
        entryPose: handoff.entryPose
          ? { eye: { ...handoff.entryPose.eye }, target: { ...handoff.entryPose.target } }
          : null,
        entryFrames: handoff.entryFrames,
        refits: handoff.refits,
        live,
        holdErrM,
        phase: handoff.phase,
        ready: handoff.readyPosted,
        out: (window.__ring2readyOut ?? []).length,
      };
    },
    // Live flight sample: pose + mix + range for continuity/stage probing.
    flight: () => {
      let p = null;
      try {
        p = capturePose();
      } catch { p = null; }
      let range = null;
      try {
        range = twin?.camera?.position?.distanceTo?.(twin?.controls?.target) ?? null;
      } catch { range = null; }
      let mix = null;
      try {
        mix = mixCtl?.getMix?.() ?? null;
      } catch { mix = null; }
      return { phase: handoff.phase, eye: p?.eye ?? null, target: p?.target ?? null, mix, range };
    },
    twinReadyMsg: TWIN_READY_MSG,
    tone: () => {
      let m = null;
      try {
        m = mixCtl?.getMix?.() ?? null;
      } catch { m = null; }
      let sun = null, amb = null;
      try {
        twin.scene?.traverse?.((o) => {
          if (o?.isDirectionalLight) sun = o.intensity;
          if (o?.isAmbientLight) amb = o.intensity;
        });
      } catch { /* lights read is best-effort */ }
      // SEAM TONE (Phase-03 rev): the ground's last palette derivation — the
      // photo sample it was solved against + the predicted lit tone. The seam
      // verification reads this next to the composite luma it measures.
      let ground = null;
      try {
        ground = twin?.getTone?.() ?? null;
      } catch { ground = null; }
      return { mix: m, grade: toneGradeForMix(m ?? 0), sun, amb, ground };
    },
    ring: () => {
      let scale = null, opacity = null;
      try {
        const r = twin.scene?.getObjectByName?.('ring2-ring');
        scale = r?.scale?.x ?? null;
        opacity = r?.material?.opacity ?? null;
      } catch { /* ring read is best-effort */ }
      return { phase: handoff.phase, scale, opacity };
    },
    precache: () => ({
      kicked: !!handoff.precache?.kicked,
      frames: twinFrames,
      phase: handoff.phase,
      poseOk: handoff.precache?.poseOk ?? null,
      errM: handoff.precache?.lastErr?.posM ?? null,
      rangeErrM: handoff.precache?.lastErr?.rangeM ?? null,
      vel: handoff.precache?.vel ?? null,
      scene: handoff.precache?.scene ?? null,
      pose: handoff.precache?.pose ?? null,
      warm: handoff.precache?.warm ?? null,
      ready: handoff.readyPosted,
      out: (window.__ring2readyOut ?? []).length,
    }),
    fs: { delegated: fsDelegated, on: fsOn },
    diag: () => ({
      build: BUILD_ID,
      canvases: canvasDims(),
      mapReady: !!map,
      frames: twinFrames,
      twinErr,
      status: statusDiv?.textContent ?? null,
      mapErrors: globalThis.__ring2mapErrors ?? [],
      dem: getStatus(),
    }),
  };

  /* Phase 03 Tasks 18+19 (?sector=<h3> preselect + embed close round-trip)
   * + LANE 3 twinlink handoff: ?sector=<h3>&cx=<lng>&cy=<lat>&z=<zoom>,
   * where the frame is the RING bounds (wider than the terminal).
   * Overlay open with frame params starts the camera at the ring-frame hold
   * pose (handed pitch law: iso for deep frames, top-down for shallow;
   * bearing matching the map, slider at full satellite), holds a beat, slow-eases to iso at the attached angle
   * (same ring center/range, slider stays 0), then slow-pushes into the
   * terminal while the slider drives satellite->twin. Sector-only (no
   * frame) flies a wide top-down survey -> iso -> terminal fallback.
   * Standalone loads boot normally — the preselect never breaks boot.
   * Probe: window.__ring2.sector. */
  try {
    const sectorQ = parseSectorQuery(location.search);
    const hit = resolveSector(sectorQ.sector);
    let sectorSel = null;
    // Anchor: the map's handed-off frame center, else the sector pin.
    /* ANCHOR LAW (Phase-03 black twin): a handed frame may OWN the twin
     * anchor only while its center still sits over the sector the twin
     * reconstructs (sector.js frameAnchorOnSite). The gallery path prewarms
     * the twin off the map's COUNTRY boot view (z1, cx 10.9), and
     * frameTarget() turns that into a world point ~3.3 Mm west of
     * Sangachal; the range law then clamps to TWIN_MAX_RANGE_M and the twin
     * paints 42 km of empty ground (measured: coverage 0, spread 0, mean
     * 0.0000, 30 draw calls of off-screen geometry) while the map reads idle
     * and the scene reads live. An off-site frame is a zoom hint only: the
     * sector pin owns the anchor and the iso range floor owns the range —
     * never the boot zoom.
     * [plan:2026-10-11_202541-ops3d-v3-realworld-iteration.md#phase-03] */
    const pin = hit ? { x: hit.sector.dx, z: hit.sector.dz } : null;
    let anchor = null;
    let frameOwnsAnchor = false;
    if (sectorQ.frame) {
      const fa = frameTarget(sectorQ.frame);
      if (fa && (!pin || frameAnchorOnSite(fa, pin))) {
        anchor = fa;
        frameOwnsAnchor = true;
      }
    }
    if (!anchor && pin) anchor = { x: pin.x, z: pin.z };
    sectorPin = pin;
    if (hit) {
      sectorSel = {
        h3: hit.h3, sectorId: hit.sector.id,
        assetId: hit.worstAsset, worst: hit.worst, embedded: sectorQ.embed,
        frame: sectorQ.frame,
      };
    } else if (sectorQ.sector) {
      sectorSel = {
        h3: sectorQ.sector, sectorId: null, assetId: null,
        worst: null, embedded: sectorQ.embed, frame: sectorQ.frame,
      };
    } else if (sectorQ.embed) {
      sectorSel = { h3: null, sectorId: null, assetId: null, worst: null, embedded: true, frame: sectorQ.frame };
    }
    try {
      window.__ring2.sector = sectorSel;
    } catch { /* probe write is best-effort */ }
    // Handoff flight: frame handoff, or sector-only fallback (wide top-down
    // survey -> ring iso -> terminal). Standalone (no frame, no sector): no
    // flight, the boot camera + persisted mix stand.
    try {
      if (anchor) {
        const vp = viewportPxNow();
        let startRange = null;
        // Range law: the handed zoom owns the range ONLY while the handed
        // frame owns the anchor (see the boot anchor law). An off-site frame
        // (country prewarm) would otherwise ask for TWIN_MAX_RANGE_M and
        // paint an empty 42 km plate.
        if (sectorQ.frame && frameOwnsAnchor) {
          startRange = handoffRangeForFrame(sectorQ.frame, { viewportPx: vp });
        }
        /* No handed frame (sector-only / standalone deep link): open at the
         * map's gate frame — the shared Z_HANDOFF constant projected through
         * this camera — instead of a metre literal. That is the frame the map
         * hands over on every path, so the twin's opening scale is the same
         * whether it was handed a frame or not. */
        if (!Number.isFinite(startRange) || startRange <= 0) {
          startRange = clampHandoffRange(frameRange(Z_HANDOFF, { viewportPx: vp, lat: SANGACHAL.lat }));
        }
        if (!Number.isFinite(startRange) || startRange <= 0) startRange = clampHandoffRange(12000) ?? 12000;
        // Shared orbit rails (sync.js single source, via the sector.js pure
        // clamp) — the handed zoom is accepted as-is inside the rails, never
        // replaced by a canned pose; only the rail breach clamps.
        startRange = clampHandoffRange(startRange) ?? 12000;
        const bearing = sectorQ.frame?.bearing ?? 0;
        const azim = -(((Number(bearing) || 0) * Math.PI) / 180);
        // Ring-frame iso: the swoop target — same ring center/range as the
        // pinned start, pitched to iso at the attached angle. Slider stays
        // at full satellite through the swoop.
        const aty = groundYNear(anchor.x, anchor.z);
        const ringIsoEye = poseAt(anchor.x, aty, anchor.z, startRange, HANDOFF_ISO_POLAR_DEG, azim);
        // Iso terminal (LANE xfade-bore): HOLD the handed frame center. The
        // push leg used to retarget to the sector pin (processing sits
        // +400 m E / -200 m N of the site), so the twin boresight sat a
        // rigid ~11 px off the handed map frame center through the dissolve.
        // The terminal is now the same center as the ring iso at the
        // terminal range: the push is a pure range change, boresight never
        // leaves the handed center, and the settle dissolves between
        // registered images. Intro feel unchanged (same legs, timing, mix
        // ride). Sector-only fallback is untouched: there anchor already
        // IS the sector pin.
        const etx = anchor.x;
        const etz = anchor.z;
        const ety = groundYNear(etx, etz);
        // Single derivation (sector.js terminalPoseForAnchor): the hold refit
        // rebuilds this exact terminal on every retarget, so a reused shell
        // commits on the arrival frame, never the boot frame. The range is the
        // SAME handoff range the hold/mid ride — one scale, no commit step.
        const terminal = terminalPoseForAnchor(etx, ety, etz, azim, startRange) ?? {
          eye: poseAt(etx, ety, etz, startRange, HANDOFF_ISO_POLAR_DEG, azim),
          target: { x: etx, y: ety, z: etz },
          mix: HANDOFF_END_MIX,
        };
        // Pose-match: the hold pins the handed pitch law (holdPolarForFrame —
        // iso for deep scroll-path frames, top-down for shallow click-path
        // ones) so the first revealed frame registers onto the map end
        // frame it dissolves from. Same derivation as the refit path.
        const holdPolar = holdPolarForFrame(sectorQ.frame);
        const pinned = pinHold(anchor.x, anchor.z, startRange, bearing, holdPolar);
        handoff.frame = sectorQ.frame;
        handoff.anchor = { x: anchor.x, z: anchor.z };
        handoff.azim = azim;
        beginHandoffFlight(pinned, {
          eye: ringIsoEye,
          target: { x: anchor.x, y: aty, z: anchor.z },
        }, {
          eye: terminal.eye,
          target: terminal.target,
          mix: terminal.mix ?? HANDOFF_END_MIX,
        });
      }
    } catch { /* flight never breaks boot; probe still reports the sector */ }
    if (sectorQ.embed) {
      // Esc: play the exact mirror reverse (pull back to the ring frame +
      // slider->0 + pitch->0) then notify the parent with {recede:true}.
      // Popover-first: the HUD popover manager owns Esc while a popover is
      // open (bubble-phase handler) and this capture listener runs first —
      // so when a popover is open, yield (no preventDefault/stopPropagation)
      // and let it close the popover. The next Esc then drives the reverse
      // close.
      window.addEventListener('keydown', (e) => {
        if (!e || e.key !== 'Escape') return;
        if (e.defaultPrevented) return;
        if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
        try {
          if (document.querySelector('.ops-hud [aria-expanded="true"]')) return;
        } catch { /* popover check is best-effort */ }
        try {
          e.preventDefault();
        } catch { /* key handling is best-effort */ }
        try {
          e.stopPropagation();
        } catch { /* key handling is best-effort */ }
        try {
          requestTwinClose();
        } catch {
          try {
            postTwinClose();
          } catch { /* parent notify is best-effort */ }
        }
      }, true);
      // Back/parent-teardown path: no frame budget for the reverse flight on
      // unload — the close (with recede) still fires synchronously, unless
      // the reverse already posted it (Handoff-6-retrace: no duplicate echo —
      // a stale echo landing in a fresh open's window could tear it down).
      window.addEventListener('pagehide', () => {
        try {
          if (handoff.closePosted) return;
          postTwinClose();
        } catch { /* parent notify is best-effort */ }
      });
      /* Delegated fullscreen (embedded only): the twin FULLSCREEN button
       * must NOT fullscreen its own document — that would hide the parent's
       * CLOSE chrome. Instead the click posts
       * { type:'safepipe-twin-fullscreen', on } to the parent (map-side
       * Lane-1 owns the target + state) and the label syncs from the
       * parent's echoed state. Standalone keeps native self-fullscreen, so
       * this whole block is embed-gated. hud-overlays.js is untouched: the
       * capture-phase interceptor runs before its bubble-phase native
       * handler and stopImmediatePropagation keeps requestFullscreen from
       * ever firing while embedded. Its fullscreenchange sync only fires on
       * own-document changes (never, while embedded), so it can't fight the
       * parent-driven label. */
      try {
        wireDelegatedFullscreen(true);
      } catch { /* native button stands when delegation can't wire */ }
    } else {
      try {
        wireDelegatedFullscreen(false);
      } catch { /* standalone label is native-owned */ }
    }
  } catch { /* preselect never breaks boot */ }
  /* Parent close-message path (Lane B, embed or standalone): the parent may
   * request the mirrored reverse via postMessage (legacy bare string or the
   * extended { type, recede } object) instead of tearing the iframe down.
   * Runs the same REVERSE-FROM-ANYWHERE as Esc — capture + walk back + post.
   * Own posts go to window.parent, never back here, so no self-loop. */
  try {
    window.addEventListener('message', (e) => {
      try {
        if (!isTwinCloseMessage(e?.data)) return;
      } catch {
        return;
      }
      // Self-echo guard: own close posts target window.parent, which IS this
      // window when running top-level (standalone/probe) — without this the
      // post would re-trigger this listener forever (post -> request ->
      // post...). Parent-sent requests arrive with e.source === the parent
      // window, never own window, so only the echo is dropped. Embedded
      // (real iframe) posts never echo back and are unaffected.
      try {
        if (e && e.source === window) return;
      } catch { /* source check is best-effort */ }
      try {
        requestTwinClose();
      } catch {
        try {
          postTwinClose();
        } catch { /* parent notify is best-effort */ }
      }
    });
  } catch { /* message close never breaks boot */ }

  // Rendering-first: the loop starts NOW, not after the map. A hung tile
  // host used to gate every painted frame behind mountMapBase (map:- +
  // black twin until the 30s timeout). The map resolves in the background
  // and sync engages when it lands (guarded per-frame).
  const MAP_TIMEOUT_MS = 30000;
  // Map-side context recovery (P1/P2): on loss the instance is condemned
  // (kicks already suppressed in mapbase); on restore do a FULL clean
  // re-mount — never a resize, never leave a ratio-0 canvas in place.
  function onMapCtxLost() {
    mapZeroTicks = 0;
    paintStatus();
  }
  function onMapCtxRestored() {
    try {
      // Stale-restore guard: a dead (remounted-away) canvas can fire restore
      // AFTER its replacement adopted. Only the current instance's restore
      // condemns — otherwise this would remount a healthy new map.
      let curLost = false;
      try {
        curLost = typeof mapTeardown?.isCtxLost === 'function' ? !!mapTeardown.isCtxLost() : !!map;
      } catch { /* assume current */ }
      if (!curLost) {
        paintStatus();
        return;
      }
      // The restored canvas keeps whatever ratio-0 state the loss left:
      // condemn it and rebuild into the live container.
      mapZeroTicks = 10;
      if (!remounting && typeof requestRemount === 'function') {
        const [vw, vh] = containerWH();
        if (isSizedWH(vw, vh)) {
          if (remounts < 2) requestRemount('ctx-restored');
          else if (!freshContainerTried && typeof requestFreshContainer === 'function') {
            requestFreshContainer('ctx-restored');
          }
        }
      }
    } catch { /* recovery is best-effort; the 5 s lost-timeout covers */ }
    paintStatus();
  }
  function mapRace() {
    /* BASE SEED PARITY (boresight ghost): the base instance must be BORN on
     * the handed hold frame, never on a static z11/top-down seed. The twin
     * camera is pinned to the handoff pose before its first painted frame
     * (see beginHandoffFlight: entryFrames is -1), but the per-frame
     * twin->map sync cannot pose the map until this instance exists — so a
     * static seed leaves a window in which the satellite under the twin is a
     * DIFFERENT frame, and the first-painted grant (pose-blind, see the
     * TWIN_PAINT_MAX_MS wall cap) can land inside it. Measured at the static
     * seed: 18 px mean / 28 px max misregistration of identical ground at
     * 2 km off-boresight, 126 px / 197 px at 10 km, zero AT the boresight —
     * the double image pivots on the camera axis point. Zoom (not range)
     * seeds the scale, so an unsettled viewport cannot stale-date it. */
    const seed = (() => {
      try {
        const f = handoff?.frame;
        if (!f || !Number.isFinite(+f.cx) || !Number.isFinite(+f.cy) || !Number.isFinite(+f.z)) return null;
        const polar = Number.isFinite(Number(handoff.start?.polar))
          ? Number(handoff.start.polar)
          : holdPolarForFrame(f);
        return {
          center: [+f.cx, +f.cy],
          zoom: +f.z,
          bearing: Number.isFinite(+f.bearing) ? +f.bearing : 0,
          pitch: Number.isFinite(polar) ? polar : 0,
        };
      } catch {
        return null;
      }
    })();
    return Promise.race([
      mountMapBase(mapDiv, {
        ...(seed || { zoom: 11, pitch: 0, bearing: 0 }),
        // Twin owns the camera at every mix: native map handlers stay off
        // so a map gesture can never fight the per-frame twin->map sync.
        // All orbit/zoom input goes to the twin canvas (pointer-interactive
        // at all mixes, mix 0 included).
        interactive: false,
        ctxmon: mon,
        onCtxLost: onMapCtxLost,
        onCtxRestored: onMapCtxRestored,
      }),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`map mount timed out after ${MAP_TIMEOUT_MS / 1000}s (tiles/worker blocked?)`)), MAP_TIMEOUT_MS)),
    ]);
  }
  function adoptMap(m, loadedClean, isRemount = false, teardown = null) {
    map = m;
    window.__ring2.map = m;
    mapTeardown = teardown;
    adoptSeq++;
    try {
      noteMapAdopted(mon);
    } catch { /* generation is best-effort */ }
    // A successful adopt clears the sticky failure: MAPFAILED lingering
    // past recovery (P4) made healthy screenshots read as dead.
    mapFatal = null;
    // A remount leaves the previous instance's death rattle (e.g. a headless
    // GPU 'context LOST' from the torn-down canvas) in the error ring — prune
    // entries that belong to the old instance so the bar doesn't cry MAPERR
    // over a healthy map.
    try {
      const errs = window.__ring2mapErrors ?? [];
      if (errs.length) {
        window.__ring2mapErrors = errs.filter((e) => !/context lost/i.test(String(e)));
      }
    } catch { /* bar keeps history */ }
    // Release the pre-map mix floor: reapply() floored the EFFECTIVE mix
    // at 50 while getMap() was null (dead-end guard). The map is here now —
    // re-apply so the stored mix (e.g. persisted 0) actually drives
    // emphasis. Without this, overlays render stuck at half-fade.
    try {
      mixCtl.reapply();
    } catch {
      /* mix bar drives on without us */
    }
    /* BASE APPLY at adopt (twin-start-scale): the mount seed is the handed
     * frame, but a remount/re-adopt that lands after the frame moved (retarget,
     * late viewport) must be corrected BEFORE the first visible frame — the
     * per-frame sync cannot (it asserts VEX) and the reveal is already
     * allowed once the twin has painted. */
    try {
      seedBaseToHandedFrame();
    } catch { /* adopt seed is best-effort */ }
    try {
      assertTerrainOn(map);
    } catch (err) {
      // Best-effort terrain: a slow style resolves 'hasty' before terrain
      // engages — satellite + twin run regardless, noted not fatal.
      // loadedClean false just means the 8 s soft resolve fired first.
      window.__ring2mapErrors = [...(window.__ring2mapErrors ?? []), `terrain pending${loadedClean ? '' : ' (hasty mount)'}: ${err?.message ?? err}`].slice(-5);
    }
    /* SEAM TONE at adopt (Phase-03 rev): grade the twin ground to the photo
     * this instance will paint, even on a standalone load with no handoff
     * (the mix slider is a first-class path). One readback after the first
     * tiles land; the hold branch re-samples on every arrival re-pin. */
    try {
      const tok = adoptSeq;
      const armTone = () => {
        try {
          if (tok !== adoptSeq) return; // a newer instance owns the tone
          if (typeof map?.loaded === 'function' && !map.loaded()) {
            map.once('idle', armTone);
            return;
          }
          sampleBasemapTone();
        } catch { /* tone sample is cosmetic */ }
      };
      setTimeout(armTone, 600);
    } catch { /* tone sample is cosmetic */ }
    // Post-remount verify (one shot per adopt): if the fresh instance is
    // STILL a zero canvas in a sized container 1.5 s later, force the
    // escalation tick so the ladder advances without waiting another 5 s.
    // Bounded by the existing budget (2 remounts + 1 fresh div), and the
    // adoptSeq token keeps a stale tick off a newer instance.
    if (isRemount) {
      const tok = adoptSeq;
      setTimeout(() => {
        try {
          if (tok !== adoptSeq || remounting) return;
          const [vw, vh] = containerWH();
          if (isMapStuckZero() && isSizedWH(vw, vh)) mapZeroTicks = 10;
        } catch {
          /* verify is best-effort */
        }
      }, 1500);
    }
    paintStatus();
  }
  function failMap(err) {
    vexWarned = true;
    mapFatal = `${err?.message ?? err}`.slice(0, 140);
    // Dead-end guard: map hard-failed with twin faded out = permanently
    // empty viewport. Pull mix to the live side (twin) so something
    // always paints; the failure stays sticky in status.
    try {
      if ((mixCtl?.getMix?.() ?? 50) < 50) mixCtl.setMix(50);
    } catch {
      /* mix bar drives on without us */
    }
    paintStatus();
  }
  // Wedged-instance recovery: the old map was constructed into a 0x0
  // container and resize() can't unstick it. Tear down and construct fresh
  // into the live-sized container; adoptMap re-engages mix + terrain.
  // Reuse-or-clean (D2 churn fix): exactly one loseContext on the condemned
  // canvas — skipped when it is already lost — then per-mount dispose()
  // (heal timer + RO + window listeners) and remove() BEFORE the new
  // construction starts, so two maps never hold live contexts at once.
  // The old double-getContext('webgl2' ?? 'webgl') pattern is gone: a
  // single killGL() owns teardown.
  function teardownMap(reason) {
    const td = mapTeardown;
    mapTeardown = null;
    try {
      td?.dispose?.();
    } catch { /* already disposed */ }
    try {
      const oldCanvas = map?.getCanvas?.();
      // Skip loseContext churn when the context is already lost — killing a
      // dead context still costs a (possibly new) GL context on some GPUs.
      let alreadyLost = false;
      try {
        alreadyLost = typeof td?.isCtxLost === 'function' ? !!td.isCtxLost() : false;
      } catch { /* assume live */ }
      killGL(oldCanvas, alreadyLost);
      map?.remove?.();
    } catch { /* already dead */ }
    try {
      releaseMap(map);
    } catch { /* singleton already clear */ }
    map = null;
    window.__ring2.map = null;
  }
  function remountMap(reason = '') {
    if (remounting) return; // audit: manual double-call (diag hook) interleaved two mounts
    const cw = mapDiv?.clientWidth | 0, ch = mapDiv?.clientHeight | 0;
    if (cw === 0 || ch === 0) { mapZeroTicks = 0; return; } // hidden again — wait for visibility
    remounting = true;
    remounts++;
    teardownMap(reason);
    mapRace().then(
      ({ map: m, loadedClean, dispose, isCtxLost }) => { adoptMap(m, loadedClean, true, { dispose, isCtxLost }); remounting = false; mapZeroTicks = 0; },
      (err) => { failMap(err); remounting = false; mapZeroTicks = 0; },
    );
  }
  try { window.__ring2remountMap = () => remountMap(); } catch { /* diag hook */ }
  requestRemount = (reason) => remountMap(reason);
  // Last resort (1 shot): the DIV itself may carry a stale layout object in
  // Safari after living through display:none — no remount into it will ever
  // size. Swap in a brand-new div (same id/class/style) and mount there.
  // force=true re-arms for the slow lane (one fresh div per 60 s while
  // stuck — the old one-shot-forever was the P4 terminal state).
  function freshContainer(reason = '', force = false) {
    if (remounting) return;
    if (freshContainerTried && !force) return;
    freshContainerTried = true;
    remounting = true;
    teardownMap(reason || 'freshdiv');
    try {
      const fresh = document.createElement('div');
      fresh.id = mapDiv.id || '';
      fresh.className = mapDiv.className || '';
      fresh.setAttribute('style', mapDiv.getAttribute('style') || '');
      fresh.setAttribute('data-ring2', 'map');
      mapDiv.replaceWith(fresh);
      mapDiv = fresh;
    } catch (err) {
      failMap(err);
      remounting = false;
      mapZeroTicks = 0;
      return;
    }
    mapRace().then(
      ({ map: m, loadedClean, dispose, isCtxLost }) => { adoptMap(m, loadedClean, true, { dispose, isCtxLost }); remounting = false; mapZeroTicks = 0; },
      (err) => { failMap(err); remounting = false; mapZeroTicks = 0; },
    );
  }
  try { window.__ring2freshContainer = () => freshContainer(); } catch { /* diag hook */ }
  requestFreshContainer = (reason, force) => freshContainer(reason, force);
  // First-mount gate (Safari-black birth defect): don't construct the map
  // into a 0x0 box. Defer until the container is visible with size; the
  // status line says waiting-viewport meanwhile and the twin loop below
  // still starts only after the mount kicks off (unchanged order when the
  // page loads visible — the wait resolves immediately).
  {
    const [gw, gh] = containerWH();
    if (!isSizedWH(gw, gh)) {
      waitingViewport = true;
      statusDiv.textContent += ' · map:waiting-viewport';
      paintStatus();
      await waitForSized(() => mapDiv, { timeoutMs: 0 });
      waitingViewport = false;
      paintStatus();
    }
  }
  mapRace().then(
    ({ map: m, loadedClean, dispose, isCtxLost }) => adoptMap(m, loadedClean, false, { dispose, isCtxLost }),
    (err) => failMap(err),
  );
  // External kick (gallery tab-show, same pattern as v1 resizeOps3d): the
  // gallery calls __ring2kick when the Ring-2 panel appears — twin re-size
  // + map kick + immediate status repaint. Covers the display:none→block
  // path where WebKit drops internal ResizeObserver notifications.
  try {
    window.__ring2kick = () => {
      try {
        twin?.onResize?.();
      } catch { /* twin drives on without us */ }
      try {
        window.__ring2resizeMap?.();
      } catch { /* pre-mount */ }
      try {
        paintStatus();
      } catch { /* status never breaks the kick */ }
    };
    window.__ring2twinResize = () => {
      try {
        twin?.onResize?.();
      } catch { /* pre-mount */ }
    };
  } catch { /* diag hooks only */ }

  // Frame heartbeat: a silently-throwing update() renders as an
  // unexplained black twin. Count frames, keep the first error, and paint
  // both into the status line — a screenshot then proves loop alive/dead.
  twinFrames = 0;
  try {
    paintT0 = Date.now();
  } catch { paintT0 = 0; }
  /* Sync-first frame order (zoom catch-up fix): the damped controls settle
   * FIRST, the fresh post-damping twin pose drives the map via jumpTo, and
   * only then does EITHER side paint. jumpTo applies synchronously with no
   * easing and the map runs fadeDuration 0, so the map side adds no
   * smoothing of its own — one twin delta reaches the map in the same
   * frame, before both GL paints, and photo + twin scale as one. The old
   * order (twin.update() painted, THEN jumpTo) left the map exactly one
   * frame behind every twin move: the satellite visibly chased the twin
   * through every zoom. */
  /* FRAME BUDGET (src/map/frame-pacing.js): the twin sits behind the map at
   * opacity 0 through prewarm/hold. Painting its full scene there at display
   * rate, plus two synchronous gl.readPixels per frame, measured as 69% of
   * the journey's main-thread script time and 240 readbacks/s. So: render at
   * display rate ONLY when the overlay can actually paint; keep it warm at
   * the hidden cadence otherwise; sample pixels on their own slower cadence
   * (the map's grant/commit gate answers "do I hold real pixels?" from the
   * last reading, never from a per-frame readback). */
  let lastTwinRenderMs = -Infinity;
  let lastContentSampleMs = -Infinity;
  const nowMs = () => {
    try {
      if (typeof performance !== 'undefined' && typeof performance.now === 'function') return performance.now();
    } catch { /* fall through to the wall clock */ }
    return Date.now();
  };
  /** Can this overlay paint this frame? Reads the parent's own overlay root
   * (the iframe's parent element) by attribute/class/inline opacity — no
   * getComputedStyle, no forced layout. Anything unreadable counts as
   * PAINTING so a visible twin can never be frozen. */
  const twinPaintsNow = () => {
    try {
      const fe = window.frameElement;
      const root = fe && fe.parentElement;
      if (!root) return true;
      let opacity = null;
      try {
        const raw = root.style ? root.style.opacity : '';
        opacity = raw === '' || raw === undefined || raw === null ? null : raw;
      } catch { opacity = null; }
      return overlayPaintsNow({
        hidden: typeof root.hasAttribute === 'function' ? root.hasAttribute('hidden') : false,
        prewarm: !!(root.classList && root.classList.contains('prewarm')),
        closing: !!(root.classList && root.classList.contains('closing')),
        opacity,
      });
    } catch {
      return true;
    }
  };
  const loop = () => {
    try {
      frameOnce();
    } catch (err) {
      /* a torn-down frame never kills the loop — but the first failure is
       * kept and surfaced so a dead twin names its cause. */
      if (!twinErr) {
        twinErr = err?.message ?? String(err);
        // eslint-disable-next-line no-console
        console.error('[ring2] twin frame failed:', twinErr);
      }
    }
    requestAnimationFrame(loop);
  };
  const frameOnce = () => {
    stepHandoff();
    // GATE-3 twin-tone (defect 4): grade the twin lights across the mix band
    // so the photo->twin base swap moves tone smoothly (sector.js
    // toneGradeForMix — sat-matched at 0, canonical full-twin at 100).
    try {
      const m = mixCtl?.getMix?.() ?? HANDOFF_START_MIX;
      const g = toneGradeForMix(m);
      if (g !== lastToneApplied) {
        twin.setToneGrade?.(g);
        lastToneApplied = g;
      }
    } catch { /* grade never breaks the frame */ }
    // GATE-3 ring-from-corners (defect 5): the flight owns the ring look
    // (corners->site ring in, site ring->corners out); free orbit and the
    // settled twin stay on the normal mix law (null clears the override).
    try {
      const rp = ringFlightP();
      const key = rp === null ? 'n' : rp.toFixed(3);
      if (key !== lastRingApplied) {
        twin.setRingReveal?.(rp);
        lastRingApplied = key;
      }
    } catch { /* ring never breaks the frame */ }
    twin.updateControls();
    /* Phase 05: project the ops markers/crews with the settled camera.
     * Additive and guarded — the layer is null until registry boot finishes. */
    try { opsLayer?.update?.(); } catch { /* ops layer never breaks the frame */ }
    twinFrames++;
    const pose = twin.getPose();
    const viewportPx = Math.max(twinDiv.clientHeight || window.innerHeight, 1);
    // Aspect parity (Phase 00): twin + map containers fill the same box,
    // but if layout ever splits them the equal-fov cameras still shear.
    // Warn once per session; the node suite pins the pure helper.
    if (!aspectWarned) {
      try {
        const m = aspectMismatch(
          twinDiv.clientWidth || 1, viewportPx,
          mapDiv.clientWidth || 1, Math.max(mapDiv.clientHeight || 0, 1),
        );
        if (m > 0.01) {
          aspectWarned = true;
          // eslint-disable-next-line no-console
          console.warn(`[ring2] twin/map aspect mismatch ${m} — mix fade will shear`);
        }
      } catch { /* telemetry never breaks the frame */ }
    }
    // Twin owns the camera at every mix — sync always runs, so orbit
    // input on the twin canvas moves the map with it (satellite mode
    // included). The map is non-interactive and can never fight this.
    if (map) {
      try {
        applyTwinToMap(map, pose, { viewportPx, fovDeg: FOV_DEG });
      } catch (err) {
        if (!vexWarned) {
          vexWarned = true;
          // eslint-disable-next-line no-console
          console.warn('[ring2] sync skipped:', err?.message ?? err);
        }
      }
    }
    /* First-painted signal (twin->parent, once): the canvas has PREWARM
     * frames AND the base is live (map tile-idle + terrain draped; wall-cap
     * backstop) — no pose/cam match, so off-site arrivals report too. Emitted
     * AFTER the pose push above (frame order, not just gating): the grant is
     * what the parent reveals on, so a grant that left before this frame's
     * jumpTo would advertise a frame the base is not showing yet. Never
     * breaks the frame; ready-match still owns the matched reveal. */
    try {
      let mapIdle = false;
      try {
        mapIdle = map && typeof map.loaded === 'function' ? !!map.loaded() : true;
      } catch { mapIdle = false; }
      let sceneLive = false;
      try {
        sceneLive = typeof terrainState === 'function' ? terrainState() === 'vex' : true;
      } catch { sceneLive = false; }
      let elapsed = 0;
      try {
        elapsed = paintT0 > 0 ? Date.now() - paintT0 : 0;
      } catch { elapsed = 0; }
      /* Base-present gate: the wall-cap backstop must never grant the reveal
       * against a base that does not exist yet (measured: painted posted at
       * frame 10 / +8 s with the map still unmounted, so the parent dissolved
       * onto a black iframe). Held here until the instance exists — it is
       * born on the handed frame (main.js seed parity), so the first base
       * frame is already registered. A map that never mounts leaves the
       * reveal to Lane A's own fallback (orbited, never stalled). */
      const baseUp = !!map;
      /* BOUNDED LOADING HOLD (twin-start-scale): the painted post arms the
       * parent's fallback reveal, so it must not advertise a frame whose base
       * has not applied the handed zoom — the overlay would open on ~1.75x
       * coarser imagery and snap a tick later (the measured stutter). Held at
       * opacity 0 until the base agrees; firstPaintDue keeps the wall cap as
       * the bounded escape so a slow/hung base still reveals (never stranded,
       * never a false "applied"). No handed frame = not asserted (standalone,
       * shallow click path). */
      let baseApplied = null;
      try {
        if (handoff.frame) baseApplied = baseFrameApplied(handoff.frame);
      } catch { baseApplied = null; }
      if (baseUp && !paintedPosted && firstPaintDue({ frames: twinFrames, mapIdle, sceneLive, baseApplied, elapsedMs: elapsed })) {
        paintedPosted = true;
        try {
          window.parent?.postMessage(buildTwinPaintedMessage(), '*');
        } catch { /* parent notify is best-effort */ }
        try {
          (window.__ring2paintOut ?? (window.__ring2paintOut = [])).push(buildTwinPaintedMessage());
        } catch { /* probe log is best-effort */ }
      }
    } catch { /* painted post never breaks the frame */ }
    const pitch = pitchForPose(pose.eye, pose.target, pose.target.y ?? 0);
    const rangeM = Math.hypot(
      pose.eye.x - pose.target.x,
      pose.eye.y - (pose.target.y ?? 0),
      pose.eye.z - pose.target.z,
    );
    mixCtl.updateForCamera(pitch, rangeM);
    // Tilt takeover (owner verdict 2026-10-12): the mix control merges
    // steep-tilt + close-range into the twin-takeover u above, so the
    // SATELLITE yields while the terrain-coupled lines stay fully lit.
    // setTiltFade stays driven per frame for API compat (no-op: lines are
    // mix-only at every pitch now).
    try {
      twin.setTiltFade?.(pitch);
    } catch { /* cosmetic — never breaks the frame */ }
    /* Phase 03 scene consumer animation (wind drift + gated quake pulse).
     * One try/guard: a broken layer can never stall the frame. */
    try {
      sceneTimeLayer?.tick?.(nowMs());
    } catch { /* markers are cosmetic — never break the frame */ }
    // Paint LAST: the map already holds this frame's pose (jumpTo above),
    // so both GL paints land in the same frame — no catch-up lag.
    // Frame-budget gated: full rate while the overlay can paint, keep-warm
    // cadence while it sits hidden behind the map, and the pixel readback on
    // its own (slower) cadence.
    const tNow = nowMs();
    const paints = twinPaintsNow();
    if (renderDue({ paints, nowMs: tNow, lastRenderMs: lastTwinRenderMs })) {
      const sample = sampleDue({ nowMs: tNow, lastSampleMs: lastContentSampleMs });
      twin.renderTwin({ sample });
      lastTwinRenderMs = tNow;
      if (sample) lastContentSampleMs = tNow;
      // Task-31: the ONE boot perf line — after the first real GL paint so
      // drawCalls/tris are renderer-measured. Single console.info per boot.
      logPerfBootOnce();
    }
  };
  requestAnimationFrame(loop);
  // Manual pump (diag hook, same pattern as __ring2kick/__ring2remountMap):
  // headless harnesses often stall rAF while timers run — one frameOnce()
  // per call drives the identical flight/sync/paint path deterministically.
  try {
    window.__ring2step = () => frameOnce();
  } catch { /* diag hook only */ }

  setInterval(paintStatus, 500);
  paintStatus();

  /* Phase 02/03 live UI (lane-ui): asset panel/picker + 30-day time bar.
   * Fire-and-forget after __ring2 + loop exist; initTwinUi swallows every
   * failure into a console.warn so boot can never break on a missing
   * registry/fixture. cancelAssetFlight releases the boot handoff so FOCUS
   * is not re-pinned to the ring hold by stepHandoff. */
  cancelAssetFlight = () => {
    if (handoff.phase === 'hold' || handoff.phase === 'swoop' || handoff.phase === 'push') {
      endHandoffFlight();
    }
  };
  try {
    const sim = mountSim(hudRef?.els?.drawer || el, { sampleBase: (x, z) => sampleH(x, z) * VEX, scene: twin.scene });
    hudRef?.drawer?.attach?.('sim', sim?.hud?.els?.panel);
  } catch { /* sim HUD never breaks boot */ }
  initTwinUi().catch((err) => {
    // eslint-disable-next-line no-console
    console.warn('[ring2] twin UI init skipped:', err?.message ?? err);
  });
}

boot().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('[ring2] boot failed:', err);
  // Overwrite unconditionally: the status line is never empty by the time a
  // twin/mix constructor throws, and the old if-empty guard turned that
  // into eternal "map: loading…" with no error (audit finding).
  if (statusDiv) statusDiv.textContent = `RING-2 boot failed: ${err?.message ?? err}`;
});
