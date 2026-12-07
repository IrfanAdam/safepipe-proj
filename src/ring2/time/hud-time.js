// src/ring2/time/hud-time.js — 30-day history bar (Phase 03 UI lane).
//
// The feed (src/ring2/time/feed.js) already answers "what was the plant doing
// at t"; this module is the one place a human can ask it. Pure formatting
// lives in formatTimeState so node pins every label without a DOM; the mount
// owns the slider, the LIVE toggle, the readout rows and the rain tint.
//
// Honesty rules (binding):
//  - The quake line reports the CATALOG size plus the gate verdict. The live
//    USGS catalogue holds one M4.2 at ~75 km — below the M4.5/150 km gate — so
//    the feed's `quakes` array is empty. The bar says `catalog 1 · below gate`
//    and never paints a pulse the gate did not fire.
//  - A missing fixture prints an explicit "—" / "feed offline", never a
//    fabricated temperature, count or date.
//
// mountTimeBar(root, { feed, registry, onState, onSelectAsset })
//   -> { render(state, { live }), selectAsset(record), els, dispose }
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-03]

import './hud-time.css';
import { DAY_MS, HISTORY_DAYS } from './feed.js';

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

/** 8-point compass for a wind bearing in degrees. */
export function compassPoint(deg) {
  const d = Number(deg);
  if (!Number.isFinite(d)) return '—';
  const idx = Math.round((((d % 360) + 360) % 360) / 45) % 8;
  return COMPASS[idx];
}

const pad = (n) => String(n).padStart(2, '0');

/** ISO instant -> `YYYY-MM-DD HH:00 UTC` (minute precision is meaningless here). */
function utcLabel(iso) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:00 UTC`;
}

function infraCounts(infra) {
  const counts = { nominal: 0, watch: 0, degraded: 0 };
  if (Array.isArray(infra)) {
    for (const row of infra) {
      if (row && counts[row.status] !== undefined) counts[row.status] += 1;
    }
  }
  return counts;
}

function woCounts(workOrders) {
  const counts = { open: 0, in_progress: 0, done: 0 };
  if (Array.isArray(workOrders)) {
    for (const wo of workOrders) {
      if (wo && counts[wo.status] !== undefined) counts[wo.status] += 1;
    }
  }
  return counts;
}

/**
 * Readout labels for one feed state.
 *
 * @param {object} state feed.at(t) / feed.liveAt(now) result
 * @param {object} [opts]
 * @param {boolean} [opts.live=false] live-clock vs scrubbed history
 * @param {number|null} [opts.catalog] raw catalogue size (before the quake
 *        gate filters `state.quakes`); null = feed unavailable
 * @returns {{dateLabel,modeLabel,weatherLabel,windLabel,infraLabel,woLabel,quakeLabel}}
 */
export function formatTimeState(state, { live = false, catalog = null } = {}) {
  const s = state ?? {};
  const weather = s.weather ?? null;

  const weatherLabel = weather && Number.isFinite(Number(weather.tempC))
    ? `TEMP ${Number(weather.tempC).toFixed(1)}°C · RAIN ${Number(weather.rainMm ?? 0).toFixed(1)} mm`
    : 'TEMP — · RAIN —';
  const windLabel = weather && Number.isFinite(Number(weather.windMs))
    ? `WIND ${Number(weather.windMs).toFixed(1)} m/s ${compassPoint(weather.windDeg)}`
    : 'WIND —';

  const infra = Array.isArray(s.infra) ? s.infra : [];
  const ic = infraCounts(infra);
  const infraLabel = infra.length
    ? `INFRA ${ic.nominal} nom / ${ic.watch} watch / ${ic.degraded} deg`
    : 'INFRA —';

  const wos = Array.isArray(s.workOrders) ? s.workOrders : [];
  const wc = woCounts(wos);
  const woLabel = wos.length
    ? `WO ${wc.open} open / ${wc.in_progress} wip / ${wc.done} done`
    : 'WO —';

  const quakes = Array.isArray(s.quakes) ? s.quakes : [];
  const pulse = quakes.find((q) => q && q.pulse);
  let quakeLabel;
  if (pulse && Number.isFinite(Number(pulse.mag))) {
    quakeLabel = `SEISMIC M${Number(pulse.mag).toFixed(1)} PULSE`;
  } else if (Number.isFinite(catalog)) {
    quakeLabel = `SEISMIC catalog ${catalog} · below gate`;
  } else if (quakes.length) {
    quakeLabel = `SEISMIC catalog ${quakes.length} · below gate`;
  } else {
    // No fixture reached the feed: say so instead of claiming an empty sky.
    quakeLabel = 'SEISMIC — · feed offline';
  }

  return {
    dateLabel: utcLabel(s.t),
    modeLabel: live ? 'LIVE' : 'HISTORY',
    weatherLabel,
    windLabel,
    infraLabel,
    woLabel,
    quakeLabel,
  };
}

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const RAIN_MAX_OPACITY = 0.22;
const RAIN_MM_FOR_MAX = 8;

/** Tint opacity for a rain reading: dry = 0, 8 mm/h = the 0.22 cap. */
export function rainOpacity(rainMm) {
  const mm = Number(rainMm);
  if (!Number.isFinite(mm) || mm <= 0) return 0;
  return Math.round(Math.min(RAIN_MAX_OPACITY, (mm / RAIN_MM_FOR_MAX) * RAIN_MAX_OPACITY) * 1000) / 1000;
}

/**
 * Mount the time bar. Defaults to LIVE (1 s tick); scrubbing shows HISTORY and
 * only returns to the live clock if the LIVE toggle is armed — the slider is
 * a history instrument, not a second clock owner.
 */
export function mountTimeBar(root, { feed = null, registry = null, onState = null, onSelectAsset = null } = {}) {
  if (!root) throw new Error('mountTimeBar: root element required');
  if (!feed || typeof feed.at !== 'function') throw new Error('mountTimeBar: feed.at required');

  const startMs = Date.parse(feed.stats?.window?.start);
  const catalogSize = Number.isFinite(Number(feed.stats?.quakes)) ? Number(feed.stats.quakes) : null;

  const bar = el('div', 'ops-hud__time');
  bar.setAttribute('data-testid', 'time-bar');

  const head = el('div', 'ops-hud__time-head');
  const mode = el('span', 'ops-hud__time-mode', 'LIVE');
  mode.setAttribute('data-testid', 'time-mode');
  const date = el('span', 'ops-hud__time-date', '—');
  date.setAttribute('data-testid', 'time-date');
  const liveBtn = el('button', 'ops-hud__time-live', 'LIVE');
  liveBtn.type = 'button';
  liveBtn.setAttribute('data-testid', 'time-live');
  liveBtn.setAttribute('aria-label', 'Toggle live clock');
  head.appendChild(mode);
  head.appendChild(date);
  head.appendChild(liveBtn);

  const slider = el('input', 'ops-hud__time-slider');
  slider.type = 'range';
  slider.min = '0';
  slider.max = String(HISTORY_DAYS);
  slider.step = '0.01';
  slider.value = String(HISTORY_DAYS);
  slider.setAttribute('data-testid', 'time-slider');
  slider.setAttribute('aria-label', 'History scrubber, days before now');

  const rows = el('div', 'ops-hud__time-rows');
  const row = (testid, initial) => {
    const node = el('span', 'ops-hud__time-row', initial);
    node.setAttribute('data-testid', testid);
    rows.appendChild(node);
    return node;
  };
  const weather = row('time-weather', 'TEMP — · RAIN —');
  const wind = row('time-wind', 'WIND —');
  const infra = row('time-infra', 'INFRA —');
  const wo = row('time-wo', 'WO —');
  const quake = row('time-quake', 'SEISMIC — · feed offline');

  const assetRow = el('div', 'ops-hud__time-asset', '');
  assetRow.setAttribute('data-testid', 'time-asset');
  assetRow.setAttribute('hidden', '');

  bar.appendChild(head);
  bar.appendChild(slider);
  bar.appendChild(rows);
  bar.appendChild(assetRow);
  root.appendChild(bar);

  // Rain tint: fixed, pointer-events none, BELOW the HUD stack (--ops-z-hud is
  // 10) so it tints the scene without ever eating a click.
  const rain = el('div', 'ops-hud__rain');
  rain.setAttribute('data-testid', 'rain-tint');
  document.body.appendChild(rain);

  let live = true;
  let dragging = false;
  let state = null;
  let selected = null;
  let lastDay = HISTORY_DAYS;

  const dayOf = (s) => {
    const ms = Date.parse(s?.t);
    if (!Number.isFinite(ms) || !Number.isFinite(startMs)) return lastDay;
    return Math.min(HISTORY_DAYS, Math.max(0, (ms - startMs) / DAY_MS));
  };

  function paintAssetRow() {
    if (!selected) {
      assetRow.setAttribute('hidden', '');
      assetRow.textContent = '';
      return;
    }
    const key = selected.key;
    const entry = Array.isArray(state?.infra) ? state.infra.find((a) => a.assetKey === key) : null;
    assetRow.removeAttribute('hidden');
    assetRow.textContent = entry
      ? `${entry.name ?? key} · ${entry.status} · ${Math.round(entry.state * 100)}%`
      : `${selected.name ?? key} · no infra sample`;
    assetRow.dataset.key = key;
  }

  function paint(next, opts = {}) {
    state = next;
    const isLive = opts.live === undefined ? live : !!opts.live;
    const f = formatTimeState(state, { live: isLive, catalog: catalogSize });
    date.textContent = f.dateLabel;
    mode.textContent = f.modeLabel;
    mode.dataset.mode = f.modeLabel.toLowerCase();
    weather.textContent = f.weatherLabel;
    wind.textContent = f.windLabel;
    infra.textContent = f.infraLabel;
    wo.textContent = f.woLabel;
    quake.textContent = f.quakeLabel;
    // The gate verdict is a claim about the catalogue: keep the evidence in a
    // tooltip (magnitude / distance) so a screenshot can be audited.
    const below = Array.isArray(state?.quakes) ? state.quakes[0] : null;
    quake.title = below
      ? `M${below.mag} · ${Number(below.distanceKm ?? NaN).toFixed(1)} km · gate M4.5/150 km`
      : catalogSize
        ? `${catalogSize} catalogue event(s) below the M4.5/150 km pulse gate`
        : 'seismic fixture unavailable';

    const day = dayOf(state);
    lastDay = day;
    if (!dragging) slider.value = String(day);
    liveBtn.dataset.live = isLive ? 'on' : 'off';
    liveBtn.textContent = isLive ? 'LIVE' : 'GO LIVE';
    liveBtn.classList.toggle('ops-hud__time-live--active', isLive);

    const rainMm = Number(state?.weather?.rainMm);
    rain.style.opacity = String(rainOpacity(rainMm));
    rain.dataset.rain = Number.isFinite(rainMm) ? String(rainMm) : '';

    paintAssetRow();
    try {
      onState?.(state, { live: isLive, day });
    } catch { /* a render callback never breaks the bar */ }
    return f;
  }

  function setLive(next) {
    live = !!next;
    if (live) {
      paint(feed.liveAt(Date.now()), { live: true });
    } else {
      paint(feed.at(lastDay), { live: false });
    }
  }

  liveBtn.addEventListener('click', () => setLive(!live));

  slider.addEventListener('input', () => {
    dragging = true;
    const day = Number(slider.value);
    paint(feed.at(day), { live: false });
  });

  slider.addEventListener('change', () => {
    dragging = false;
    // Resume the live clock ONLY when the LIVE toggle is armed; a paused bar
    // stays on the scrubbed instant so the reading can be inspected.
    if (live) paint(feed.liveAt(Date.now()), { live: true });
    else paint(feed.at(Number(slider.value)), { live: false });
  });

  const tick = () => {
    if (!live || dragging) return;
    try {
      paint(feed.liveAt(Date.now()), { live: true });
    } catch { /* a bad tick never kills the interval */ }
  };
  const timer = setInterval(tick, 1000);
  if (timer && typeof timer.unref === 'function') timer.unref();

  // First paint: the live instant when the fixture can answer it.
  paint(feed.liveAt(Date.now()), { live: true });

  return {
    render(next, opts = {}) {
      if (opts.live !== undefined) live = !!opts.live;
      return paint(next, { live });
    },
    /** Show one asset's infra state in the readout (called by the panel). */
    selectAsset(record) {
      selected = record ?? null;
      paintAssetRow();
      try {
        if (selected) onSelectAsset?.(selected);
      } catch { /* selection is best-effort */ }
      return selected?.key ?? null;
    },
    els: { bar, mode, date, liveBtn, slider, weather, wind, infra, wo, quake, asset: assetRow, rain, rows },
    dispose() {
      clearInterval(timer);
      bar.remove();
      rain.remove();
    },
  };
}
