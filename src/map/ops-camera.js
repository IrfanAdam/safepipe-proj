// src/map/ops-camera.js — pure ops-site camera / fit (Phase 05 Task 24).
//
// The country map owns the whole-world boot and the zoom->twin handoff. The
// ops layer adds site markers, but they collapse to a single blip at country
// zoom and are unreachable at the site once the journey hands off at
// Z_HANDOFF — so the map-side ops view needs an explicit camera that frames
// Sangachal at a marker-legible zoom without pretending the journey ran.
//
// This module is the whole law: one site anchor, one fit function, one
// mode predicate. It is pure (no DOM, no maplibre) and node-testable. The
// map only jumps here when the caller asked for it (`?ops=1` and no explicit
// sector/URL camera); normal boot, sector restore and the twin handoff are
// untouched.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]

/** Sangachal site anchor — the same point feed.js calls SITE. */
export const OPS_SITE = Object.freeze({ lat: 40.201262, lon: 49.48127 });

/** Screen margin kept clear around the fitted marker bounds. */
export const OPS_SITE_FIT_PADDING_PX = 72;

/** Site view never opens shallower than this (markers stay on the facility). */
export const OPS_SITE_MIN_ZOOM = 12;

/** `?ops=1` boot frame: a deep constant site zoom used to REACH the ops gate
 * (OPS_MIN_ZOOM) before the registry is fetched. The layer's own fit then
 * refines it to the exact site frame (z13.17 at 1440, z12.97 at 1280). */
export const OPS_SITE_BOOT_ZOOM = 13.1;

/** Fit never asks for more than the map's own ceiling (Z_MAX = 14). */
export const OPS_SITE_MAX_ZOOM = 14;

const DEG2RAD = Math.PI / 180;

/** Web-Mercator world point in unit [0,1] coordinates. */
function worldPoint(lat, lon) {
  const sin = Math.sin(lat * DEG2RAD);
  return {
    x: (lon + 180) / 360,
    y: 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI),
  };
}

/**
 * Should the map take the ops site camera for this URL?
 *
 * `?ops=1` is the explicit request. A sector restore or an explicit URL
 * camera (cx/cy/z) is a caller override — the ops layer must never fight it.
 * Absent the flag, normal map boot/journey behaviour is unchanged.
 *
 * @param {{ops?:*, sector?:*, cx?:*, cy?:*, z?:*}} params
 * @returns {boolean}
 */
export function resolveOpsSiteMode({ ops, sector, cx, cy, z } = {}) {
  if (String(ops ?? '') !== '1') return false;
  if (sector != null && String(sector).trim() !== '') return false;
  if (cx != null && String(cx).trim() !== '') return false;
  if (cy != null && String(cy).trim() !== '') return false;
  if (z != null && String(z).trim() !== '') return false;
  return true;
}

/**
 * Fit the site anchor + its marker points into the viewport at the deepest
 * honest zoom, centered on the site anchor (never the point centroid — the
 * site is the contract).
 *
 * @param {object} [opts]
 * @param {Array<{lat:number,lon:number}>} [opts.points] marker anchors
 * @param {number} [opts.width] viewport px
 * @param {number} [opts.height] viewport px
 * @param {number} [opts.padding] clear margin px
 * @param {{lat:number,lon:number}} [opts.center]
 * @param {number} [opts.minZoom]
 * @param {number} [opts.maxZoom]
 * @returns {{center:{lat:number,lon:number},zoom:number,points:number,padding:number}}
 */
export function opsSiteCamera({
  points = [],
  width = 1440,
  height = 900,
  padding = OPS_SITE_FIT_PADDING_PX,
  center = OPS_SITE,
  minZoom = OPS_SITE_MIN_ZOOM,
  maxZoom = OPS_SITE_MAX_ZOOM,
} = {}) {
  const w = Number.isFinite(+width) && +width > 0 ? +width : 1440;
  const h = Number.isFinite(+height) && +height > 0 ? +height : 900;
  const pad = Number.isFinite(+padding) && +padding >= 0 ? +padding : OPS_SITE_FIT_PADDING_PX;
  const c = worldPoint(center.lat, center.lon);

  let maxDx = 0;
  let maxDy = 0;
  let count = 0;
  for (const point of points ?? []) {
    if (!point || !Number.isFinite(+point.lat) || !Number.isFinite(+point.lon)) continue;
    const p = worldPoint(+point.lat, +point.lon);
    maxDx = Math.max(maxDx, Math.abs(p.x - c.x));
    maxDy = Math.max(maxDy, Math.abs(p.y - c.y));
    count += 1;
  }

  // A nearly-square screen at the site: the vertical margin is the binding
  // constraint (the facility row is wider than it is tall).
  const halfW = Math.max(1, w / 2 - pad);
  const halfH = Math.max(1, h / 2 - pad);
  const zoomX = maxDx > 0 ? Math.log2(halfW / (512 * maxDx)) : Infinity;
  const zoomY = maxDy > 0 ? Math.log2(halfH / (512 * maxDy)) : Infinity;
  let zoom = Math.min(zoomX, zoomY);
  if (!Number.isFinite(zoom)) zoom = +maxZoom;
  zoom = Math.max(+minZoom, Math.min(+maxZoom, zoom));

  return {
    center: { lat: +center.lat, lon: +center.lon },
    zoom: +zoom.toFixed(2),
    points: count,
    padding: pad,
  };
}

/**
 * The camera a twin close must restore in ops site mode.
 *
 * Closing the twin in ops mode used to run the journey's reverse: the close
 * chain auto-reversed to `autoReverseTargetFrame()` — the country close band
 * (Z_CENTER) — so the site frame collapsed from z13.17 to z6.85 while the
 * selection/readout stayed. In ops mode there IS no journey to retrace: the
 * map never dove, so the honest close target is the fitted site camera the
 * trip started from. Center + zoom come from the layer's fit (the site
 * contract, never the point centroid); pitch/bearing are the pre-open pose so
 * an inspection tilt survives the round trip.
 *
 * Returns null when the caller is NOT in ops mode — the normal close chain
 * (gesture reverse / auto reverse / dive-frame restore) must stay exactly as
 * shipped.
 *
 * @param {object} [opts]
 * @param {boolean} [opts.opsMode] `?ops=1` site view active
 * @param {{center?:{lat:number,lon:number},zoom:number}} [opts.site] fitted site camera
 * @param {{pitch?:number,bearing?:number,center?:{lat:number,lng:number},zoom?:number}} [opts.pose] pre-open frame
 * @returns {{center:{lat:number,lon:number},zoom:number,pitch:number,bearing:number}|null}
 */
export function opsSiteCloseCamera({ opsMode = false, site = null, pose = null } = {}) {
  if (!opsMode) return null;
  const siteCenter = site && site.center;
  const poseCenter = pose && (pose.center || null);
  const center = siteCenter && Number.isFinite(+siteCenter.lat) && Number.isFinite(+siteCenter.lon)
    ? { lat: +siteCenter.lat, lon: +siteCenter.lon }
    : poseCenter && Number.isFinite(+poseCenter.lat) && Number.isFinite(+poseCenter.lng)
      ? { lat: +poseCenter.lat, lon: +poseCenter.lng }
      : { lat: OPS_SITE.lat, lon: OPS_SITE.lon };
  let zoom = +((site && site.zoom) ?? (pose && pose.zoom));
  if (!Number.isFinite(zoom) || zoom <= 0) zoom = OPS_SITE_MAX_ZOOM;
  zoom = Math.max(OPS_SITE_MIN_ZOOM, Math.min(OPS_SITE_MAX_ZOOM, zoom));
  const pitch = Number.isFinite(+(pose && pose.pitch)) ? +(pose && pose.pitch) : 0;
  const bearing = Number.isFinite(+(pose && pose.bearing)) ? +(pose && pose.bearing) : 0;
  return { center, zoom: +zoom.toFixed(2), pitch, bearing };
}
