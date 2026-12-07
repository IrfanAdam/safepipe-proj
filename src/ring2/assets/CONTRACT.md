# Asset registry consumer contract (Phase 02)

`public/data/sangachal-assets.json` is the named inventory every later layer
(time, simulation, ops) operates on. Resolve an asset by its **stable key** and
read geometry through `contract.js`; never rebuild geometry ad hoc and never
re-derive positions from the massing sidecar.

```js
import { loadRegistry } from './registry.js';
import { resolveAsset, anchorOf, geometryOf, labelOf, listByClass } from './contract.js';

const registry = await loadRegistry();
const tank = resolveAsset(registry, 'osm:tank:551996655'); // null when absent
anchorOf(tank);                    // { x, z, lat, lon } world metres + geo
geometryOf(tank);                  // { type: 'circle', x, z, r }
labelOf(resolveAsset(registry, 'osm:building:178256665'));
// -> 'Unnamed building · OSM 178256665'
listByClass(registry, 'zone');     // all dims-derived zones
```

`requireAsset(registry, key)` throws when a required key is missing;
`resolveAssets(registry, keys)` preserves order and drops missing keys.

## Keys

| Prefix | Shape | Count | Source |
|---|---|---|---|
| `osm:` | `osm:<cls>:<osmId>` (`building`, `tank`, `road`, `paving`) | 2,266 | OSM massing sidecar |
| `t0:` | `t0:<slug>` | 42 | `src/ring2/facilities/dims.js` catalog |
| `zone:` | `zone:<slug>` | 9 | dims.js zones the twin already draws |

A way with several distinct footprint rings keeps the base key on its first
ring; later rings get a stable `#2`/`#3` suffix.

## Record fields

| Field | Meaning |
|---|---|
| `key` | stable lookup key (above) |
| `id` | OSM way id, or catalog/zone slug |
| `cls` | `building` / `tank` / `road` / `paving` / `structure` / `zone` |
| `kind` | finer class (`industrial`, `storage_tank`, `crumb_tank`, `containment_dyke`, …) |
| `name` | panel label — see naming rule below |
| `nameSource` | `osm` (surveyed tag), `catalog` (dims name/label), `generated` (placeholder) |
| `tier` | `derived` / `reconstructed` / `approximated` — evidence grade, never a verdict |
| `source` | `osm` (geometry from OSM) or `board` (dims.js catalog/zone) |
| `x`, `z`, `lat`, `lon` | anchor: world metres (+x east, +z south of pin) + WGS84 |
| `bounds` | `{ minX, minZ, maxX, maxZ }` world metres |
| `h`, `w`, `d`, `r` | optional dims (metres) |
| `rotY` | optional rotation (rack corridors) |
| `pts` | line assets only: road polyline / paving ring `[[x, z], …]` |
| `derivedFrom` | zones only: the dims constant + derivation behind the zone |
| `osmId` | OSM records only |

## Geometry (`geometryOf`)

- `{ type: 'circle', x, z, r }` — tanks, zones (containment dyke, flare
  clearance, tank bunds)
- `{ type: 'polyline', pts }` — roads
- `{ type: 'polygon', pts }` — paving rings
- `{ type: 'box', x, z, bounds, w, d, h }` — buildings, catalog structures

## Naming honesty

- Surveyed OSM tags (`name:en` > `name` > `ref`) → `nameSource: 'osm'`.
- `dims.js` names/labels → `nameSource: 'catalog'`.
- Unnamed OSM features → `nameSource: 'generated'`, label
  `Unnamed <class> · OSM <id>`. It never claims a survey, and `labelOf()`
  rebuilds the label from `cls` + `osmId` so a stale name string cannot
  fabricate a human name.

## Zones (never invented)

Every zone maps to geometry the twin draws, and each carries `tier`, `source`
and `derivedFrom`:

| Zone | Geometry | Source |
|---|---|---|
| `zone:containment-dyke` | circle, r = `PERIMETER.dykeR` 1480 m, centred on the site pin | `dims.js` PERIMETER (688 ha board footprint) |
| `zone:flare-clearance` | circle, r = `FLARE.clearanceR` 175 m at the flare anchor | `dims.js` FLARE safety-clearance ring |
| `zone:tank-bund-crude-1…3` | circle, r = `CRUDE_TANK.dia/2 + bundOffset` (60.3 m) | `dims.js` CRUDE_TANK |
| `zone:tank-bund-eop-1…4` | circle, r = `EOP_TANK.dia/2 + bundOffset` (21 m) | `dims.js` EOP_TANK |

`src/ops3d/zones.js` is **not** a source: its decals live in the retired
ops3d scene units, not Ring-2 world metres.

## Regeneration

`node scripts/build-assets.mjs` — deterministic (no wall-clock fields); run it,
commit the JSON, do not wire it into `npm run build`.
