// src/ring2/ops/crews.js — modelled field crews (fixture, not real people).
//
// Task 28. Three clearly-labelled crews walk the modelled WO trails derived
// from the 16 deterministic fixtures. There is NO personal data here: ids are
// crew-a/b/c, names are "Crew A/B/C", and every row says FIXTURE / MODELED.
// Motion is a deterministic function of (seed, clock): the same seed and the
// same millisecond produce the same position, heading and ping age on the map
// and in the twin.
//
// Ping model: a crew posts a position ping every `pingEveryMs`. The age of
// that ping is `now - lastPing`, so it visibly ages between pings; a crew is
// STALE once the age passes `staleAfterMs`. Crew C deliberately pings on a
// long cadence, so its staleness is obvious at a glance.
//
// Pure: no DOM, no three.js.

export const CREW_SEED = 0x5a17e05;
export const CREW_DEFAULT_DWELL_MS = 45_000;
export const CREW_STALE_AFTER_MS = 120_000;

/** Fixture crews. Route = WO ids in scheduled order. */
export const CREWS = Object.freeze([
  {
    id: 'crew-a',
    label: 'Crew A',
    modeled: true,
    route: ['wo-03-001', 'wo-03-002', 'wo-03-005', 'wo-03-007', 'wo-03-009', 'wo-03-012'],
    speedMps: 3.4,
    pingEveryMs: 8_000,
    staleAfterMs: CREW_STALE_AFTER_MS,
  },
  {
    id: 'crew-b',
    label: 'Crew B',
    modeled: true,
    route: ['wo-03-003', 'wo-03-004', 'wo-03-006', 'wo-03-008', 'wo-03-011', 'wo-03-014'],
    speedMps: 2.7,
    pingEveryMs: 25_000,
    staleAfterMs: CREW_STALE_AFTER_MS,
  },
  {
    id: 'crew-c',
    label: 'Crew C',
    modeled: true,
    route: ['wo-03-010', 'wo-03-013', 'wo-03-015', 'wo-03-016'],
    speedMps: 1.6,
    pingEveryMs: 900_000,
    staleAfterMs: CREW_STALE_AFTER_MS,
  },
]);

/** Deterministic mulberry32 PRNG (same algorithm as the time feed). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Seeded per-crew phase/speed jitter, built once from CREW_SEED. */
export const CREW_JITTER = Object.freeze((() => {
  const next = mulberry32(CREW_SEED);
  const out = {};
  for (const crew of CREWS) {
    out[crew.id] = {
      phaseMs: Math.round(next() * 120_000),
      speedScale: 0.9 + next() * 0.2,
      pingPhaseMs: Math.round(next() * crew.pingEveryMs),
    };
  }
  return out;
})());

const D2R = Math.PI / 180;

/** Route geometry from registry-resolved anchors. */
export function routeGeometry(anchors) {
  if (!Array.isArray(anchors) || anchors.length < 2) {
    throw new Error('routeGeometry: at least two anchors required');
  }
  const segments = [];
  let total = 0;
  const legs = [];
  for (let i = 1; i < anchors.length; i++) {
    const a = anchors[i - 1];
    const b = anchors[i];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) continue;
    segments.push({ a, b, dx, dz, len, start: total });
    legs.push({ kind: 'move', len, index: i - 1 });
    total += len;
  }
  if (!segments.length) throw new Error('routeGeometry: zero-length route');
  return { anchors, segments, total, legs };
}

/**
 * Position at time t (epoch ms). Cycle = walking time + a dwell at each WO.
 * Returns { x, z, moving, headingDeg, legIndex, progress }.
 */
export function crewPositionAt(crew, geometry, tMs) {
  if (!crew || !geometry) throw new Error('crewPositionAt: crew + geometry required');
  const jitter = CREW_JITTER[crew.id] ?? { phaseMs: 0, speedScale: 1 };
  const speed = Math.max(0.2, crew.speedMps * jitter.speedScale);
  const walkMs = (geometry.total / speed) * 1000;
  const dwellMs = CREW_DEFAULT_DWELL_MS * geometry.anchors.length;
  const cycle = walkMs + dwellMs;
  const time = Number.isFinite(Number(tMs)) ? Number(tMs) : Date.now();
  let phase = ((time + jitter.phaseMs) % cycle + cycle) % cycle;

  // Walk first, then dwell at every waypoint including the last.
  if (phase < walkMs) {
    const dist = (phase / walkMs) * geometry.total;
    let seg = geometry.segments[0];
    for (const candidate of geometry.segments) {
      if (dist >= candidate.start && dist <= candidate.start + candidate.len) {
        seg = candidate;
        break;
      }
      seg = candidate;
    }
    const local = Math.max(0, Math.min(1, (dist - seg.start) / seg.len));
    const x = seg.a.x + seg.dx * local;
    const z = seg.a.z + seg.dz * local;
    return {
      x,
      z,
      moving: true,
      headingDeg: headingFor(seg.dx, seg.dz),
      legIndex: geometry.segments.indexOf(seg),
      progress: dist / geometry.total,
      prev: { x: seg.a.x, z: seg.a.z },
    };
  }

  // Dwell: stand at waypoint n (0..len-1), heading holds the arrival bearing.
  const dwell = phase - walkMs;
  const index = Math.min(
    geometry.anchors.length - 1,
    Math.floor(dwell / CREW_DEFAULT_DWELL_MS),
  );
  const anchor = geometry.anchors[index];
  const prev = geometry.anchors[Math.max(0, index - 1)];
  const dx = anchor.x - prev.x;
  const dz = anchor.z - prev.z;
  return {
    x: anchor.x,
    z: anchor.z,
    moving: false,
    headingDeg: headingFor(dx, dz),
    legIndex: Math.max(0, index - 1),
    progress: index / Math.max(1, geometry.anchors.length - 1),
    prev: { x: prev.x, z: prev.z },
  };
}

/** Compass bearing (0 = north/-z, clockwise). */
export function headingFor(dx, dz) {
  if (!Number.isFinite(dx) || !Number.isFinite(dz) || (dx === 0 && dz === 0)) return 0;
  return ((Math.atan2(dx, -dz) / D2R) + 360) % 360;
}

/** Ping clock: last ping at/before t on the crew's cadence. */
export function crewPingAt(crew, tMs) {
  const jitter = CREW_JITTER[crew.id] ?? { pingPhaseMs: 0 };
  const every = Math.max(1_000, crew.pingEveryMs);
  const time = Number.isFinite(Number(tMs)) ? Number(tMs) : Date.now();
  const lastPingAt = Math.floor((time - jitter.pingPhaseMs) / every) * every + jitter.pingPhaseMs;
  const ageMs = Math.max(0, time - lastPingAt);
  return {
    lastPingAt,
    ageMs,
    stale: ageMs > crew.staleAfterMs,
    cadenceMs: every,
  };
}

/** Full render state for one crew. */
export function crewStateAt(crew, geometry, tMs) {
  const pos = crewPositionAt(crew, geometry, tMs);
  const ping = crewPingAt(crew, tMs);
  return {
    id: crew.id,
    label: crew.label,
    modeled: true,
    fixture: true,
    x: pos.x,
    z: pos.z,
    moving: pos.moving,
    headingDeg: pos.headingDeg,
    legIndex: pos.legIndex,
    progress: pos.progress,
    pingAgeMs: ping.ageMs,
    lastPingAt: ping.lastPingAt,
    pingCadenceMs: ping.cadenceMs,
    stale: ping.stale,
    status: ping.stale ? 'stale' : (pos.moving ? 'moving' : 'on-site'),
  };
}

/** States for every crew; `geometries` is keyed by crew id. */
export function allCrewStates(geometries, tMs) {
  return CREWS.map((crew) => {
    const geometry = geometries?.[crew.id];
    if (!geometry) throw new Error(`allCrewStates: missing geometry for ${crew.id}`);
    return crewStateAt(crew, geometry, tMs);
  });
}

/** Age label: 12s / 4m 10s / 15m. */
export function formatPingAge(ageMs) {
  const s = Math.max(0, Math.round(Number(ageMs) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem ? `${m}m ${rem}s` : `${m}m`;
}
