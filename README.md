# Safepipe — Sangachal Ops-3D Digital Twin (Ring-2)

Web-first operations twin of the real **Sangachal Terminal, Caspian coast
(40.201262°N 49.481270°E, R = 10 km disc)**. Satellite ground (Esri) +
live-DEM 3D terrain (AWS Terrarium) owned by the map; the twin renders
overlays only — OSM vector drape, procedural facility reconstructions,
pipelines, beacons, labels — on a SAT↔TWIN blend slider.

Procedural reconstructions throughout: no third-party imagery is committed
to this repo. Shipped 3D models are rebuilt from references, never copied.

## Setup

```sh
npm install
npm run dev      # http://127.0.0.1:5175/  (owner's port)
npm run build    # plan-track + vite build; must stay green
npm run preview  # http://127.0.0.1:4175/
```

Agent dev servers use `:5198`/`:5199` only — never `:5173`/`:5175`.
Entry pages: `ops3d-ring2.html` (the twin), `ops3d-map.html`,
`ops3d-verify.html`; root `index.html` is the launcher.

## Processing — reproduce the data pipeline from docs alone

**OSM vectors** (one rerunnable chain: fetch → clip → validate → wire;
full stage table in `docs/data-pipeline.md`):

```sh
# Live: fetch Overpass, build, validate, dry-run wire diff
node scripts/data-pipe/run.mjs
# Offline: reuse a cached sweep (no network)
node scripts/data-pipe/run.mjs --input public/data/osm-sangachal.json \
  --with-coastline-from scripts/data-pipe/out/osm-sangachal.raw.json
# Install the fresh asset to the boot path (default is dry-run diff only)
node scripts/data-pipe/run.mjs --input public/data/osm-sangachal.json \
  --with-coastline-from scripts/data-pipe/out/osm-sangachal.raw.json --apply
```

Boot reads `/data/sangachal-vectors.json`
(`public/data/sangachal-vectors.json`: **2877 elements / 27662 vertices
across 13 layers**, AOI `S40.111431 N40.291093 W49.363656 E49.598884`,
disc-clipped at `DISC_R = 9850 m`, 0.1 m rounding). Query bbox, tag
→ layer rules, clip math and the failure contract (unreachable source →
exit 2, nothing invented) are in `docs/data-pipeline.md`.

**Elevation triangulation** (Lane B, comparison only — no DEM swap):
`scripts/data-pipe/elev-common.mjs + elev-fetch.mjs + elev-compare.mjs`.
Live Terrarium z12 field vs SRTM 1-arcsec (AWS Skadi mirror) vs
Copernicus GLO-90 (Open-Meteo API) on a 41×41 grid + 72 rim points:
srtm–terrarium RMSE **2.45 m** (r = 0.9995), GLO-90–terrarium RMSE
**6.36 m**. Report + per-source licenses in `docs/source-manifest.json`
(DEM-terms entry) and `scripts/data-pipe/elev-*.mjs` headers.

## Architecture

Layer map (binding — see `ARCHITECTURE.md`):

| Layer | Owns | Never imports |
| --- | --- | --- |
| mounts (`*.html`) | stylesheet/script links + `#app` mounts | styling, logic |
| `src/patterns/` | app screens, vanilla, no device knowledge | device/os |
| `src/logic/` | pure ontology + state machines, zero DOM | DOM, always |
| `src/components/` + `design-system/` | DS single source (cards, pills, tables) | prototype screens |
| `design-system/tokens.css` | tokens; every colour/size via `var(--token)`, no raw hex elsewhere | — |
| `docs/` | ontology, digital-twin contract, source manifest | code |

Ring-2 module roles (`src/ring2/`): `mapbase.js` — MapLibre owns ALL
ground (Esri imagery + Terrarium raster-dem 3D terrain + hillshade +
Esri reference labels, shared `VEX = 1.0`); the twin renders overlays
only, never ground. `field.js` — one elevation function `sampleH(x,z)`
for every overlay (source ladder: live Terrarium → Open-Meteo grid →
analytic procedural; `isLive()` true only for decoded Terrarium).
`drape.js` — superimpose lifts (ground +1 m … rim +5 m, no depth writes)
plus the 2026-10-12 LOD-gap measurement. `vectors.js` — OSM overlay
drape at `sampleH·VEX + lift`. `facilities/` — tiered structures
(`derived` / `reconstructed` / `approximated`, never silent upgrades).
Reference board: `docs/reference/board-sangachal.md`; owner outline:
`docs/reference/sangachal-spec.md`.

Plans are the source of truth: `.hermes/plans/` (tracked). Commits that
execute a plan carry `[plan:<file>#<anchor>]`. A phase is done only at
its REF GATE with evidence; mark each `### Task N` heading `✓ done` +
sha in place.

## Accuracy limits (read before quoting this twin)

1. **Terrain is agreement, not truth.** Live Terrarium z12 field checked
   against SRTM (RMSE 2.45 m) and GLO-90 (RMSE 6.36 m) — sources agree,
   no independent survey. Twin-z12 (29 m cells) vs map-z15 (3.6 m
   cells) LOD gap measured 2026-10-12: max 16.7 m, mean 1.19 m over
   286 m relief at R = 10 km.
2. **Shore datum is rendered, not measured.** Overlays use
   `CASPIAN_SHORE_H = −24 m`; true Caspian datum ≈ −28 m. Shore
   crossing agrees across sources to ~50 m (terrarium 3365 m vs
   srtm 3318 m transect).
3. **Terminal layout is OSM tags, not a verified facility plan.**
   Buildings/tanks/fences come from OpenStreetMap geometry; internal
   plant arrangement is not surveyed (binding spec §1A: ESIA layout is
   historical). Every structure carries a provenance tier —
   `derived` / `reconstructed` / `approximated` — and inferred dims or
   routes are never presented as verified.
4. **Known gaps, nothing invented.** M1 Baku-Quba motorway (~20 km NW)
   has no OSM geometry in-bbox — flagged, not drawn. Copernicus GLO-30
   tile `N40/E049` is absent from the AWS mirror (E043–E050 404);
   original gated behind Copernicus Dataspace OAuth (see manifest).
5. **Imagery is a live stream with unknown capture date.**
   Esri World Imagery drapes at runtime, never vendored; vintage varies
   by tile. Offline/blocked tiles degrade to the styled fallback —
   the twin then runs custom-only and says so.
6. **Vertical exaggeration is 1.0** (true scale). Drape lifts (+1…+5 m)
   are visualisation offsets, not elevation.

## Licensing / attribution

| Source | License / terms | Attribution |
| --- | --- | --- |
| OSM vectors (Overpass sweeps) | Open Database License (ODbL) 1.0 | © OpenStreetMap contributors |
| Esri World Imagery + Reference overlay (streamed, never vendored) | Esri terms of use — https://www.esri.com/en-us/legal/terms/full-master-agreement | Imagery © Esri, Maxar, Earthstar Geographics; Reference © Esri, HERE, Garmin, © OpenStreetMap contributors |
| AWS Terrain Tiles / Terrarium (streamed DEM + hillshade, never vendored) | Mapzen/Tilezen Terrarium tile set, mixed SRTM/ETOPO/GMTED sources; stream-only | Terrain © AWS Terrain Tiles (Terrarium; SRTM/ETOPO/GMTED sources) |
| SRTM 1-arcsec HGT via AWS Skadi mirror (comparison only) | USGS public domain; cite source | USGS / NASA SRTM via AWS open-data mirror |
| Copernicus GLO-90 via Open-Meteo elevation API (comparison only) | Free for non-commercial; attribute Copernicus programme + Open-Meteo | Copernicus DEM © ESA, via Open-Meteo (DOI 10.5270/ESA-c5d3d65) |
| Copernicus GLO-30 originals (not fetched — gated) | Free/open Copernicus terms, Dataspace OAuth required | Not used; see manifest for official pages |
| MapLibre GL JS (CDN, no npm dep, no key) | BSD-3-Clause | MapLibre contributors |

Full per-dataset provenance (queries, timestamps, counts, gaps) lives in
`docs/source-manifest.json` — every external file is covered there.
Reference-board photos (Granger/Getty/Suau) are view-only refs, never
reproduced; no third-party pixels in-repo.

## Evidence — Phase 06 captures (Task 32)

Headless TOP / ISO / NEAR on `ops3d-ring2.html`, chromium + webkit
(1122×700, capture script asserts console/pageerror listeners; run
reported 0 page errors), banked 2026-12-06 from `/tmp`:

- `/Users/irfan/.hermes/cache/scratch/phase06-captures/phase06-chromium-top.png`
- `/Users/irfan/.hermes/cache/scratch/phase06-captures/phase06-chromium-iso.png`
- `/Users/irfan/.hermes/cache/scratch/phase06-captures/phase06-chromium-near.png`
- `/Users/irfan/.hermes/cache/scratch/phase06-captures/phase06-webkit-top.png`
- `/Users/irfan/.hermes/cache/scratch/phase06-captures/phase06-webkit-iso.png`
- `/Users/irfan/.hermes/cache/scratch/phase06-captures/phase06-webkit-near.png`
- `/Users/irfan/.hermes/cache/scratch/phase06-captures/phase06-capture.mjs` (runner)

REF GATE 6 stays OPEN: full owner walkthrough sign-off owed
(map→twin→time→ops; bar = recognisably the real Sangachal landscape).
No separate map-page capture banked — map ground is visible inside the
twin frames above (SAT/TWIN blend); a standalone map capture is a
Task-33-era addition if the owner wants it.
