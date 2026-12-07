// src/ring2/ops/crews.js — modelled field crews (fixture, not real people).
//
// Task 28. Three clearly-labelled crews check in at the 16 deterministic WO
// fixtures. There is NO personal data here: ids are crew-a/b/c, names are
// "Crew A/B/C", and every row says FIXTURE / MODELED. A crew dot sits at the
// work order of its last reported ping — never on a drawn route: the ops layer
// draws no station-to-station line, because people do not walk perfect
// diagonals. The same seed and the same millisecond produce the same station,
// heading and ping age on the map and in the twin.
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

/**
 * Station at time t (epoch ms). A crew holds the WO station of its last
 * check-in and moves to the next station only on the dwell boundary; there is
 * no interpolated path between stations, so no diagonal is ever implied.
 * Returns { x, z, moving, headingDeg, legIndex, progress, stationId }.
 */
export function crewPositionAt(crew, stations, tMs) {
  if (!crew || !Array.isArray(stations) || stations.length === 0) {
    throw new Error('crewPositionAt: crew + stations required');
  }
  const jitter = CREW_JITTER[crew.id] ?? { phaseMs: 0 };
  const time = Number.isFinite(Number(tMs)) ? Number(tMs) : Date.now();
  const count = stations.length;
  const cycle = CREW_DEFAULT_DWELL_MS * count;
  const phase = ((time + jitter.phaseMs) % cycle + cycle) % cycle;
  const index = Math.min(count - 1, Math.floor(phase / CREW_DEFAULT_DWELL_MS));
  const station = stations[index];
  // Arrival course for the heading chevron: from the previous station on the
  // rotation to this one (index 0 wraps to the last). A bearing, not a path.
  const prev = stations[(index - 1 + count) % count];
  return {
    x: station.x,
    z: station.z,
    moving: false,
    headingDeg: headingFor(station.x - prev.x, station.z - prev.z),
    legIndex: index,
    progress: count > 1 ? index / (count - 1) : 0,
    stationId: station.id ?? null,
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
export function crewStateAt(crew, stations, tMs) {
  const pos = crewPositionAt(crew, stations, tMs);
  const ping = crewPingAt(crew, tMs);
  return {
    id: crew.id,
    label: crew.label,
    modeled: true,
    fixture: true,
    x: pos.x,
    z: pos.z,
    stationId: pos.stationId,
    moving: pos.moving,
    headingDeg: pos.headingDeg,
    legIndex: pos.legIndex,
    progress: pos.progress,
    pingAgeMs: ping.ageMs,
    lastPingAt: ping.lastPingAt,
    pingCadenceMs: ping.cadenceMs,
    stale: ping.stale,
    status: ping.stale ? 'stale' : 'on-site',
  };
}

/** States for every crew; `stationsByCrew` maps crew id -> WO stations. */
export function allCrewStates(stationsByCrew, tMs) {
  return CREWS.map((crew) => {
    const stations = stationsByCrew?.[crew.id];
    if (!Array.isArray(stations) || stations.length === 0) {
      throw new Error(`allCrewStates: missing stations for ${crew.id}`);
    }
    return crewStateAt(crew, stations, tMs);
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
