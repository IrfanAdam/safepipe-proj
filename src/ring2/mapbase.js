/* Safepipe Ops3D Ring-2 — src/ring2/mapbase.js (Phase 2, Task 4).
 * MapLibre owns ALL ground: Esri World Imagery + Terrarium raster-dem 3D
 * terrain + neutral hillshade + Esri reference labels, one shared VEX.
 * The twin (Phase 3) renders overlays ONLY — never ground.
 *
 * Phase-3 seam hooks (mix slider lane drives these, no edits here):
 *   getMap()          -> live maplibre Map instance (or null pre-mount)
 *   setGroundOwns(b)  -> true: satellite ground visible (map look);
 *                        false: ground layers hidden (twin takeover look)
 *   getGroundOwns()   -> current flag
 * [plan:2026-10-10_191500-ops3d-ring2-seamless-redo.md#phase-2]
 */
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { SANGACHAL, VEX, RING_RADIUS_M, worldToGeo } from './site.js';
import { MAP_MAX_PITCH_DEG, MAP_INPUT_HANDLERS, assertMapNonInteractive, SAT_IMAGERY_MAXZOOM, TERRAIN_DEM_MAXZOOM } from './sync.js';
/* Re-exported for callers that already reach the map through mapbase. */
export { MAP_INPUT_HANDLERS, assertMapNonInteractive };
import { waitForSized } from './sizeGate.js';
import { ctxLive, ctxLost, ctxRestored, noteTileErr, noteTileOk } from './ctxmon.js';
import { photoStats, setPhotoTone, getPhotoTone } from './tone.js';
import { PIXEL_RATIO_CAP, resolvePixelRatio } from './perf-budgets.js';

/* Keyless tile endpoints. Imagery has TWO hosts for the same Esri
 * service: some Safari setups (content blockers) kill tile subresources on
 * one hostname while the address-bar page loads fine. The backup layer sits
 * UNDER the primary — failed primary tiles are transparent, so the backup
 * shows through the gaps with zero runtime swapping logic. */
export const ESRI_IMAGERY_TILES = [
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
];
export const ESRI_IMAGERY_TILES_BACKUP = [
  'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
];
export const ESRI_REFERENCE_TILES = [
  'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
];
export const TERRARIUM_TILES = [
  'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png',
];
export const TERRAIN_SOURCE_ID = 'terrarium';
export const HILL_SOURCE_ID = 'terrarium-hill'; // same tiles, separate source id (maplibre warns if hillshade shares the terrain source)
export const IMAGERY_LAYER_ID = 'esri-imagery';
export const IMAGERY_BACKUP_LAYER_ID = 'esri-imagery-backup';
export const HILLSHADE_LAYER_ID = 'ring2-hillshade';
export const REFERENCE_LAYER_ID = 'esri-reference';
export const MASK_FILL_COL = '#0b0c0c'; // page bg: clipped ground reads as vignette, not void
/* Base-crossfade paint anchors (mix.js fades these across the takeover
 * band via setGroundFade; mapStyle below is the satV=1 endpoint).
 * [plan:2026-10-11_202541-ops3d-v3-realworld-iteration.md#phase-01] */
export const REFERENCE_BASE_OPACITY = 0.85;
export const HILLSHADE_BASE_EXAG = 0.25;
/* Every layer the satellite ground owns (visibility endpoint). */
export const GROUND_LAYER_IDS = [IMAGERY_LAYER_ID, IMAGERY_BACKUP_LAYER_ID, HILLSHADE_LAYER_ID, REFERENCE_LAYER_ID];

/* Map-side ring clip (world-space, projection-proof). The twin-side mask
 * (overlays.js) is drawn through the twin perspective camera, which
 * misregisters against the MapLibre mercator camera by tens of px at
 * oblique pitch — map photo leaked past it with square tile corners. A
 * fill layer conforms to map terrain in map space BY CONSTRUCTION, so its
 * edge is always a world circle under every projection: ONE hard-edged
 * band, photo full inside R, opaque cover outside R. No stepped feather
 * (0.75/0.85/0.95 dropped per the owner no-feather call — a single edge
 * shared with the twin-side hard clip, so both sides agree at exactly R).
 * Topmost layer, so labels clip to the disc too. */
function circleRing(rM, seg = 72) {
  const ring = [];
  for (let i = 0; i < seg; i++) {
    const a = (i / seg) * Math.PI * 2;
    const g = worldToGeo(Math.cos(a) * rM, Math.sin(a) * rM);
    ring.push([g.lon, g.lat]);
  }
  ring.push(ring[0].slice());
  return ring;
}
function maskGeoJSON() {
  // Task-36 radius unification: the hard mask shares RING_RADIUS_M
  // (site.js single source) with the twin-side overlay clip shader and rim
  // vignette — one radius, no second source to drift.
  const R = RING_RADIUS_M;
  // Outer shell = the whole world (mercator limits): zoomed-out oblique
  // views otherwise show photo past a fixed-degree box. The lens hole is
  // the only imagery window at any zoom or pitch.
  const world = [
    [-180, -85],
    [180, -85],
    [180, 85],
    [-180, 85],
    [-180, -85],
  ];
  const band = (outer, hole, id, op) => ({
    type: 'Feature',
    properties: { band: id, 'fill-opacity': op },
    geometry: { type: 'Polygon', coordinates: hole ? [outer, hole] : [outer] },
  });
  return {
    type: 'FeatureCollection',
    features: [
      band(world, circleRing(R), 1),
    ],
  };
}
export const MASK_BAND_LAYER_IDS = ['ring2-mask-1'];
const MASK_BAND_OPACITY = [1];

const ESRI_ATTRIB =
  'Imagery &copy; Esri, Maxar, Earthstar Geographics | Terrain: AWS Terrarium (Mapzen)';

/** Style JSON: satellite ground, Terrarium DEM, neutral hillshade, labels. */
export function mapStyle() {
  return {
    version: 8,
    glyphs: 'https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf',
    sources: {
      [TERRAIN_SOURCE_ID]: {
        type: 'raster-dem',
        tiles: TERRARIUM_TILES,
        tileSize: 256,
        maxzoom: TERRAIN_DEM_MAXZOOM,
        encoding: 'terrarium',
        attribution: 'Terrain: AWS Terrarium (Mapzen Joerd)',
      },
      [HILL_SOURCE_ID]: {
        type: 'raster-dem',
        tiles: TERRARIUM_TILES,
        tileSize: 256,
        maxzoom: TERRAIN_DEM_MAXZOOM,
        encoding: 'terrarium',
      },
      'esri-imagery-src': {
        type: 'raster',
        tiles: ESRI_IMAGERY_TILES,
        tileSize: 256,
        maxzoom: SAT_IMAGERY_MAXZOOM,
        attribution: ESRI_ATTRIB,
      },
      'esri-imagery-backup-src': {
        type: 'raster',
        tiles: ESRI_IMAGERY_TILES_BACKUP,
        tileSize: 256,
        maxzoom: SAT_IMAGERY_MAXZOOM,
        attribution: ESRI_ATTRIB,
      },
      'esri-reference-src': {
        type: 'raster',
        tiles: ESRI_REFERENCE_TILES,
        tileSize: 256,
        maxzoom: SAT_IMAGERY_MAXZOOM,
        attribution: 'Reference &copy; Esri',
      },
      'ring2-mask-src': {
        type: 'geojson',
        data: maskGeoJSON(),
      },
    },
    layers: [
      // Backup FIRST (bottom): identical pixels when both hosts live; failed
      // primary tiles are transparent, so the backup shows through the gaps.
      { id: IMAGERY_BACKUP_LAYER_ID, type: 'raster', source: 'esri-imagery-backup-src', paint: { 'raster-opacity': 1 } },
      { id: IMAGERY_LAYER_ID, type: 'raster', source: 'esri-imagery-src', paint: { 'raster-opacity': 1 } },
      {
        id: HILLSHADE_LAYER_ID,
        type: 'hillshade',
        source: HILL_SOURCE_ID,
        paint: {
          /* Neutral relief shading: low exaggeration, mid-gray ramp so it
           * reads as shade, not tint, under the satellite imagery. Anchored
           * at HILLSHADE_BASE_EXAG (setGroundFade scales it across the
           * takeover band). */
          'hillshade-exaggeration': HILLSHADE_BASE_EXAG,
          'hillshade-highlight-color': '#ffffff',
          'hillshade-shadow-color': '#8a8a8a',
          'hillshade-accent-color': '#6e6e6e',
        },
      },
      {
        id: REFERENCE_LAYER_ID,
        type: 'raster',
        source: 'esri-reference-src',
        paint: { 'raster-opacity': REFERENCE_BASE_OPACITY },
      },
      // Map-side ring clip, topmost: single hard world-circular edge at R (see above).
      ...MASK_BAND_LAYER_IDS.map((id, i) => ({
        id,
        type: 'fill',
        source: 'ring2-mask-src',
        filter: ['==', ['get', 'band'], i + 1],
        paint: { 'fill-color': MASK_FILL_COL, 'fill-opacity': MASK_BAND_OPACITY[i] },
      })),
    ],
  };
}

/* Throws unless setTerrain ran against the live Terrarium source with
 * exaggeration exactly VEX. Called post-mount AND by the probe harness so
 * a flat-looking map can never pass as "3D terrain on". */
export function assertTerrainOn(map) {
  if (!map || typeof map.getTerrain !== 'function') throw new Error('assertTerrainOn: no live map');
  const t = map.getTerrain();
  if (!t) throw new Error('assertTerrainOn: setTerrain was never called (terrain OFF)');
  if (t.source !== TERRAIN_SOURCE_ID) {
    throw new Error(`assertTerrainOn: terrain source "${t.source}" !== live "${TERRAIN_SOURCE_ID}"`);
  }
  if (t.exaggeration !== VEX) {
    throw new Error(`assertTerrainOn: exaggeration ${t.exaggeration} !== VEX ${VEX}`);
  }
  return true;
}

let _map = null;
let _groundOwns = true;
/* Last satellite-base fade factor (1 = full photo, 0 = gone). Re-applied
 * to every fresh mount so a remount inside the takeover band never flashes
 * full satellite for a frame.
 * [plan:2026-10-11_202541-ops3d-v3-realworld-iteration.md#phase-01] */
let _groundFade = 1;

/* Paint dedupe (slide smoothing): setGroundFade/setGroundOwns fire per slider
 * input AND per frame via mix.updateForCamera — at rest every call repeats
 * the current values, and each redundant setPaint/setLayoutProperty dirties
 * the style and forces another map render (perpetual 60fps repaint of the
 * hillshade among it). The records below track what actually reached the
 * live instance so repeats are skipped; changed values still apply
 * immediately and every mount force-applies, so endpoints stay bit-identical.
 * [plan:2026-10-10_191500-ops3d-ring2-seamless-redo.md#phase-3] */
let _fadeApplied = null;
let _fadeMap = null;
let _ownsApplied = null;
let _ownsMap = null;
/** Fade values closer than this skip the paint round-trip (invisible step). */
export const GROUND_FADE_EPS = 1e-4;
/** Pure compare for the fade dedupe (node-testable, no map needed). */
export function fadeEqual(a, b, eps = GROUND_FADE_EPS) {
  const x = Number(a), y = Number(b);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  return Math.abs(x - y) < eps;
}

/** Live MapLibre instance (null before mount resolves). */
export function getMap() {
  return _map;
}

/** Drop a dead instance from the singleton (called on remove). Stale refs
 * made ground-flag writes hit a removed map (silently caught) while the
 * status line blamed the live one. */
export function releaseMap(m) {
  if (m && _map === m) _map = null;
}

/** Current ground-ownership flag. */
export function getGroundOwns() {
  return _groundOwns;
}

/* Phase-3 mix-slider hook. true = satellite ground visible; false = ground
 * layers hidden so the twin canvas takes over (map keeps camera/terrain
 * state, just stops drawing ground — no remount, no camera jump).
 * Endpoint API only: the smooth mid-band dissolve is setGroundFade (mix.js
 * drives BOTH every reapply — visibility endpoint here, paint fade there).
 * Applies directly to the live layers (no loaded() gate: the per-frame
 * jumpTo sync can hold loaded() false while the map still paints). */
export function setGroundOwns(on) {
  _groundOwns = !!on;
  const m = _map;
  // Dedupe: repeats (per-frame reapply at rest) skip the style round-trip.
  // A failed layer write leaves the record untouched so the next call
  // retries — same eventual behavior as the unguarded version.
  if (m && (_ownsApplied !== _groundOwns || _ownsMap !== m)) {
    const vis = _groundOwns ? 'visible' : 'none';
    let ok = true;
    for (const id of GROUND_LAYER_IDS) {
      try {
        m.setLayoutProperty(id, 'visibility', vis);
      } catch {
        ok = false;
        /* layer not yet added — flag still applies on next mount */
      }
    }
    if (ok) {
      _ownsApplied = _groundOwns;
      _ownsMap = m;
    }
  }
  return _groundOwns;
}

/* Smooth satellite-base fade across the takeover band. satV 1 = full
 * photo (the style defaults), 0 = fully dissolved. Imagery + backup fade
 * raster-opacity 1->0, reference labels 0.85->0, and the hillshade
 * (which has no opacity paint) flattens exaggeration 0.25->0 so its
 * relief dissolves with the photo instead of popping. Visibility is left
 * to setGroundOwns — mid-band layers stay layout-visible at fading paint;
 * only the mix-100 endpoint hides them. Remembered for the next mount. */
export function setGroundFade(satV) {
  const n = Number(satV);
  const s = !Number.isFinite(n) ? 1 : Math.min(1, Math.max(0, n));
  _groundFade = s;
  const m = _map;
  // Dedupe: sub-epsilon repeats (per-frame reapply at rest) skip the paint
  // round-trip. Changed values flush immediately — no lag, same endpoints.
  if (m && (_fadeMap !== m || !fadeEqual(_fadeApplied, s))) {
    const paint = [
      [IMAGERY_LAYER_ID, 'raster-opacity', s],
      [IMAGERY_BACKUP_LAYER_ID, 'raster-opacity', s],
      [REFERENCE_LAYER_ID, 'raster-opacity', s * REFERENCE_BASE_OPACITY],
      [HILLSHADE_LAYER_ID, 'hillshade-exaggeration', s * HILLSHADE_BASE_EXAG],
    ];
    let ok = true;
    for (const [id, prop, val] of paint) {
      try {
        m.setPaintProperty(id, prop, val);
      } catch {
        ok = false;
        /* layer not yet added — fade still applies on next mount */
      }
    }
    if (ok) {
      _fadeApplied = s;
      _fadeMap = m;
    }
  }
  return s;
}

/* Current satellite-base fade factor (1 = full photo, 0 = dissolved). */
export function getGroundFade() {
  return _groundFade;
}

/* ── SEAM TONE SAMPLE (Phase-03 rev) ─────────────────────────────────────
 * The twin ground is graded to the photo it replaces, so something has to
 * MEASURE that photo. The map is already painting it: read the live
 * MapLibre canvas and hand the pixels to tone.js (photoStats -> the ground
 * palette derivation in overlays.js). Measured, never assumed — a brighter
 * acquisition or a different time of day re-derives the same way.
 *
 * Readback constraint: preserveDrawingBuffer is off, so the drawing buffer
 * is only readable inside the frame that drew it. The sample therefore runs
 * from a one-shot 'render' listener (triggerRepaint forces that frame), and
 * the result is delivered to subscribers asynchronously. Never throws: no
 * map / no GL / a blank read all leave the previous tone in place (callers
 * keep the authored palette rather than guessing a dark one). */
let _tonePending = false;
/* Re-exported so the probe/verification can read the sample through the map
 * module (the registry itself lives in tone.js — see the note there). */
export { getPhotoTone };

function _readBasemapTone(m) {
  try {
    const c = m.getCanvas();
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    if (!gl) return null;
    const w = gl.drawingBufferWidth | 0;
    const h = gl.drawingBufferHeight | 0;
    if (!(w > 0 && h > 0)) return null;
    const buf = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    // Coarse grid: the tone of a 20 km disc does not need every pixel, and
    // the walk stays a few thousand samples (one-off, not per frame).
    return photoStats(buf, w, h, { stride: Math.max(2, Math.round(w / 300)) });
  } catch {
    return null;
  }
}

/** Sample the basemap's on-screen tone (async, via subscribers). Safe to
 * call repeatedly: a pending sample is not queued twice unless forced. */
export function sampleBasemapTone({ force = false } = {}) {
  const m = _map;
  if (!m) return false;
  if (_tonePending && !force) return false;
  _tonePending = true;
  let done = false;
  const finish = (stats) => {
    if (done) return;
    done = true;
    _tonePending = false;
    if (!stats) return;
    setPhotoTone(stats); // registry + subscribers (tone.js)
  };
  try {
    m.once('render', () => finish(_readBasemapTone(m)));
    m.triggerRepaint();
    // Hidden tab / stalled map: release the latch so a later call can try.
    setTimeout(() => {
      if (!done) {
        done = true;
        _tonePending = false;
      }
    }, 4000);
  } catch {
    _tonePending = false;
    return false;
  }
  return true;
}

function applyGroundFlag(m) {
  // Mount path: force-apply memory state and sync the dedupe records, so a
  // remount inside the takeover band never flashes full satellite for a
  // frame and later repeats are still skipped.
  let paintOk = true;
  for (const [id, prop, val] of [
    [IMAGERY_LAYER_ID, 'raster-opacity', _groundFade],
    [IMAGERY_BACKUP_LAYER_ID, 'raster-opacity', _groundFade],
    [REFERENCE_LAYER_ID, 'raster-opacity', _groundFade * REFERENCE_BASE_OPACITY],
    [HILLSHADE_LAYER_ID, 'hillshade-exaggeration', _groundFade * HILLSHADE_BASE_EXAG],
  ]) {
    try {
      m.setPaintProperty(id, prop, val);
    } catch {
      paintOk = false;
      /* ignore pre-style race */
    }
  }
  if (paintOk) {
    _fadeApplied = _groundFade;
    _fadeMap = m;
  }
  const vis = _groundOwns ? 'visible' : 'none';
  let visOk = true;
  for (const id of GROUND_LAYER_IDS) {
    try {
      m.setLayoutProperty(id, 'visibility', vis);
    } catch {
      visOk = false;
      /* ignore pre-style race */
    }
  }
  if (visOk) {
    _ownsApplied = _groundOwns;
    _ownsMap = m;
  }
}

/* Mount the 3D map into el. Resolves { map, loadedClean, dispose, isCtxLost }
 * once the soft load race settles. Rejects (never half-mounts) when the
 * container never sizes (a 0x0-born instance can never heal on real
 * Safari) or when terrain cannot be engaged.
 * opts.ctxmon: shared ctxmon registry (live-count + loss stamps + tile
 * counters). opts.onCtxLost('map') / opts.onCtxRestored('map'): recovery
 * callbacks owned by main.js (full clean re-mount on restore — a resize
 * through a lost context bricks the instance to ratio 0 permanently). */
export async function mountMapBase(el, opts = {}) {
  const {
    center = null, // [lng, lat] — BORN on the caller's frame (handoff seed parity)
    zoom = 11,
    pitch = 0,
    bearing = 0,
    exaggeration = VEX,
    interactive = true,
    ctxmon = null,
    onCtxLost = null,
    onCtxRestored = null,
  } = opts;
  if (!el) throw new Error('mountMapBase: container element required');

  // Birth-defect guard (Safari-black): MapLibre snapshots container size
  // AT CONSTRUCTION — a map born into a hidden (0x0) gallery iframe can
  // keep a zero canvas past every resize() on real Safari. Wait briefly
  // for a sized box before building; REFUSE to construct into 0x0 (the
  // old code ignored this result and built the wedged instance anyway).
  // The caller (main.js) additionally defers the mount call itself until
  // visible, so this is the inner net.
  const sizedOk = await waitForSized(() => el, { timeoutMs: 8000 });
  if (!sizedOk) throw new Error('mountMapBase: container never sized (0x0) — refusing 0x0-born instance');

  /* Seed parity (boresight ghost): the caller may hand the frame the map
   * must be BORN on (the twin's handed hold pose). The twin camera is pinned
   * to that frame before its first painted frame, and the per-frame
   * twin->map sync cannot run until this instance exists — so a static seed
   * leaves a window where the satellite under the twin is a DIFFERENT frame
   * (measured at the z11/top-down seed: 18 px mean / 28 px max
   * misregistration of identical ground at 2 km off-boresight, 126 px / 197 px
   * at 10 km — zero at the boresight: a double image pivoting on the axis
   * point). Falls back to the historic static seed without a handed frame. */
  const seedCenter =
    Array.isArray(center) && Number.isFinite(+center[0]) && Number.isFinite(+center[1])
      ? [+center[0], +center[1]]
      : [SANGACHAL.lon, SANGACHAL.lat];

  const map = new maplibregl.Map({
    container: el,
    style: mapStyle(),
    center: seedCenter,
    zoom,
    pitch,
    bearing,
    // Tilt ceiling === twin maxPolarAngle (sync.js MAP_MAX_PITCH_DEG, Phase
    // 00): both sides clamp at the same pitch so the mix fade never shears.
    maxPitch: MAP_MAX_PITCH_DEG,
    interactive,
    attributionControl: { compact: true },
    // Soft per-tile dissolve (~250ms): satellite tiles arriving mid-pan pop
    // in tile-by-tile at fadeDuration 0. The dissolve is per-TILE paint —
    // the camera still applies via synchronous jumpTo + forced redraw
    // (sync.js), so camera parity is untouched: redraw forces the paint,
    // fade only softens each new tile's first frames. raster-opacity set by
    // setGroundFade composes on top (independent paint property).
    // [plan:2026-10-11_202541-ops3d-v3-realworld-iteration.md#phase-01]
    fadeDuration: 250,
  });
  map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');
  // Defense-in-depth input ownership: the constructor arg above
  // (interactive:false at the main.js call site) is the first net; every
  // native handler is ALSO disabled explicitly here, then the probe below
  // fails the mount closed if any handler still owns input. A live map
  // gesture fighting the per-frame twin->map sync is what sheared
  // pan/tilt alignment — belt, suspenders, and an alarm.
  // [plan:2026-10-11_202541-ops3d-v3-realworld-iteration.md#phase-01]
  for (const name of MAP_INPUT_HANDLERS) {
    try {
      map[name]?.disable?.();
    } catch { /* a missing handler owns no input */ }
  }
  assertMapNonInteractive(map);

  // Flat-earth pin: projection stays mercator — any globe/perspective flavor
  // renders the ground as a convex sphere at oblique pitch, which the twin
  // overlays then can't superimpose on. Sky melts the horizon into the page
  // background so distant terrain can't read as a planet limb; the
  // twin-side mask (overlays.js) does the actual ring clip.
  try {
    map.setProjection({ type: 'mercator' });
  } catch { /* maplibre without projections — already flat */ }
  const applySky = () => {
    try {
      map.setSky({
        'sky-color': '#0b0c0c',
        'horizon-color': '#0b0c0c',
        'fog-color': '#0b0c0c',
        'fog-ground-blend': 0.55,
        'horizon-fog-blend': 1,
        'sky-horizon-blend': 0.5,
      });
    } catch { /* style not ready — the load handler below retries */ }
  };
  applySky();

  // Live-context census: up at construction, down exactly once at remove
  // (see the remove wrap below). Rising `live` across screenshots proves
  // remount churn is exhausting the GPU (P1/P4 family).
  let counted = false;
  try {
    if (ctxmon) {
      ctxLive(ctxmon, +1);
      counted = true;
    }
  } catch { /* census never breaks the mount */ }
  // Capture every source/tile error from the start (surfaced in status).
  map.on('error', (e) => {
    const msg = e?.error?.message ?? e?.error ?? e;
    try {
      if (ctxmon) noteTileErr(ctxmon, String(msg));
    } catch { /* census never breaks the handler */ }
    window.__ring2mapErrors = [...(window.__ring2mapErrors ?? []), String(msg)].slice(-5);
  });
  // Tile-success census: raster/vector tile data events carrying a tile and
  // no error. Telemetry-grade (extends the error ring into tile:err/ok).
  try {
    map.on('data', (e) => {
      try {
        if (ctxmon && e && e.tile && !e.error) noteTileOk(ctxmon);
      } catch { /* census never breaks the handler */ }
    });
  } catch { /* older maplibre without data tiles — error ring still covers */ }
  // Per-instance context-loss flag. A resize() issued between loss and
  // restore runs the L3 brick (_maxCanvasSize=[0,0] -> pixel-ratio 0) and
  // permanently condemns the instance, so ALL resize kicks for a lost
  // instance are suppressed (needsKick/kickResize below) and main.js does
  // a FULL clean re-mount on restore instead of a resize.
  let ctxLostFlag = false;
  const mapCanvas = map.getCanvas?.();
  mapCanvas?.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    ctxLostFlag = true;
    try {
      if (ctxmon) ctxLost(ctxmon, 'map');
    } catch { /* stamp is best-effort */ }
    window.__ring2mapErrors = [...(window.__ring2mapErrors ?? []), 'map WebGL context LOST (GPU)'].slice(-5);
    try {
      onCtxLost?.('map');
    } catch { /* recovery is main.js-owned */ }
  });
  mapCanvas?.addEventListener('webglcontextrestored', () => {
    try {
      if (ctxmon) ctxRestored(ctxmon, 'map');
    } catch { /* stamp is best-effort */ }
    // The instance stays condemned (a resize already ran or ratio is 0):
    // recovery is a full clean re-mount, never a resize of this canvas.
    try {
      onCtxRestored?.('map');
    } catch { /* recovery is main.js-owned */ }
  });
  // Resolve on load ONLY. Tile/source errors are per-tile and must never
  // abort the mount: reject-on-first-error used to kill the whole map on a
  // single 404, leaving the SAT side permanently empty with the twin fading
  // over nothing. A hung style is still caught by the caller's timeout.
  // (No await on 'load' here — the soft race below is the only gate.)
  // NOTE: webglcontextlost/restored are wired once above (with the loss
  // flag + census + recovery callbacks) — no second listener here.
  // Resolve on load — but NEVER gate the mount on it. A hung tile host
  // holds 'load' forever (proven by fault injection: one hanging host =
  // permanent map:- with the twin fading over nothing). Soft 8 s resolve
  // hands the live map to the loop; terrain engages best-effort now and
  // again on load. The outer 30 s timeout stays for worker catastrophe.
  let loadedClean = false;
  map.once('load', () => {
    loadedClean = true;
    applySky();
    try {
      map.setTerrain({ source: TERRAIN_SOURCE_ID, exaggeration });
    } catch {
      /* style still settling — retry below is harmless */
    }
    applyGroundFlag(map);
  });
  await Promise.race([
    new Promise((res) => map.once('load', res)),
    new Promise((res) => setTimeout(res, 8000)),
  ]);
  try {
    map.setTerrain({ source: TERRAIN_SOURCE_ID, exaggeration });
  } catch {
    /* style pending — the load handler above applies it when ready */
  }
  applyGroundFlag(map);
  // 0x0 fix: Safari/gallery-iframe mounts while hidden (container 0x0 at
  // construction). Twin self-corrects via renderer.setSize but MapLibre
  // keeps its construction size until resize(). Event-timing races (tab
  // shown before listeners attach) beat one-shot kicks, so self-heal:
  // poll until the canvas is non-zero, plus every visibility/window signal.
  // A LOST instance never kicks: resize() through a lost context is the L3
  // brick (ratio 0, permanent) — recovery is a full re-mount via main.js.
  // A DISPOSED (remounted-away) instance never kicks either (P9 leak: dead
  // maps kept healTimers, ROs and window listeners calling resize() on a
  // dead map while the status blamed the live one).
  let disposed = false;
  const kickResize = () => {
    if (disposed || ctxLostFlag) return;
    try {
      map.resize();
    } catch {}
  };
  const needsKick = () => {
    if (disposed || ctxLostFlag) return false;
    try {
      const c = map.getCanvas?.();
      if (!c) return true;
      if ((c.width | 0) === 0 || (c.height | 0) === 0) return true;
      // Stale-size guard: container grew after mount (hidden -> shown).
      const elW = el?.clientWidth | 0, elH = el?.clientHeight | 0;
      if (elW > 0 && elH > 0 && (Math.abs(c.width - elW) > 2 || Math.abs(c.height - elH) > 2)) {
        // devicePixelRatio scaling means width != clientWidth; only kick
        // when the canvas is clearly stale (half size or less of container
        // times dpr) to avoid resize loops on hidpi.
        const dpr = resolvePixelRatio(window.devicePixelRatio || 1, PIXEL_RATIO_CAP);
        if (c.width < (elW * dpr) / 2 || c.height < (elH * dpr) / 2) return true;
      }
      return false;
    } catch { return false; }
  };
  requestAnimationFrame(() => requestAnimationFrame(kickResize));
  setTimeout(kickResize, 400);
  setTimeout(kickResize, 1200);
  let healTicks = 0;
  let sawNonZero = false; // heal runs until the first non-zero canvas, not just 30 s
  const healTimer = setInterval(() => {
    healTicks++;
    try {
      const c = map.getCanvas?.();
      if (c && (c.width | 0) > 0 && (c.height | 0) > 0) sawNonZero = true;
      if (needsKick()) kickResize();
    } catch {}
    if ((healTicks > 60 && sawNonZero) || healTicks >= 240) clearInterval(healTimer);
  }, 500);
  // Per-mount listeners with named refs so dispose() below can remove
  // every one of them (P9: anonymous window listeners used to outlive the
  // instance and resize() dead maps).
  let ro = null;
  const onRO = () => {
    try {
      if (needsKick()) kickResize();
    } catch {}
  };
  try {
    ro = new ResizeObserver(onRO);
    ro.observe(el);
  } catch {
    ro = null;
    window.addEventListener('resize', kickResize);
  }
  window.addEventListener('resize', kickResize);
  window.addEventListener('orientationchange', kickResize);
  const onVis = () => {
    if (!document.hidden) kickResize();
  };
  document.addEventListener('visibilitychange', onVis);
  try {
    window.__ring2resizeMap = kickResize;
  } catch {}
  // Per-mount dispose: stops the heal timer, disconnects the RO, removes
  // every window/document listener owned by THIS instance. Called from
  // remount/fresh-container BEFORE remove() so a dead map never kicks
  // again. The live census drops in the remove wrap (remove is the true
  // end of the GL context).
  function disposeInst() {
    if (disposed) return;
    disposed = true;
    try {
      clearInterval(healTimer);
    } catch {}
    try {
      ro?.disconnect?.();
    } catch {}
    try {
      window.removeEventListener('resize', kickResize);
    } catch {}
    try {
      window.removeEventListener('orientationchange', kickResize);
    } catch {}
    try {
      document.removeEventListener('visibilitychange', onVis);
    } catch {}
  }
  // Stale-ref clear: main.js tears instances down via remove() on remount.
  // Null the singleton when THIS instance is removed so ground-flag writes
  // can't hit a dead map while the status line blames the live one.
  try {
    const origRemove = map.remove.bind(map);
    map.remove = () => {
      try {
        origRemove();
      } finally {
        disposeInst();
        if (counted) {
          counted = false;
          try {
            if (ctxmon) ctxLive(ctxmon, -1);
          } catch { /* census never breaks teardown */ }
        }
        releaseMap(map);
        try {
          if (window.__ring2map === map) window.__ring2map = null;
        } catch {
          /* diag ref only */
        }
      }
    };
  } catch {
    /* remove stays stock — main.js nulls its own ref */
  }
  _map = map;
  window.__ring2map = map;
  return { map, loadedClean, dispose: disposeInst, isCtxLost: () => ctxLostFlag };
}
