// src/ring2/time/work-orders.js — deterministic work-order fixtures.
//
// FIXTURE, NOT REAL WORK ORDERS. Every entry is tied to an OSM asset key that
// exists in the Phase 02 massing sweep (public/data/sangachal-massing.json).
// `openDay`/`doneDay` are days after the 30-day window start (day 0); status is
// derived from them by the feed, so scrubbing the timeline moves WOs with the
// scene. No claim is made that these WOs exist in any real system.

export const WORK_ORDER_META = Object.freeze({
  source: 'fixture',
  label: 'FIXTURE — deterministic demo work orders, not real maintenance records',
  windowDays: 30,
  assetKeySource: 'OSM ids present in public/data/sangachal-massing.json',
  count: 16,
});

export const WORK_ORDERS = Object.freeze([
  {
    id: 'wo-03-001', assetKey: 'osm:tank:552000931',
    title: 'Crude tank roof seal inspection', kind: 'inspection', priority: 'high',
    openDay: 1, dueDay: 6, doneDay: 5,
  },
  {
    id: 'wo-03-002', assetKey: 'osm:tank:552000917',
    title: 'Tank gauge transmitter recalibration', kind: 'instrument', priority: 'med',
    openDay: 2, dueDay: 9, doneDay: 8,
  },
  {
    id: 'wo-03-003', assetKey: 'osm:building:457143358',
    title: 'Pump house lube-oil top-up', kind: 'pump', priority: 'low',
    openDay: 3, dueDay: 11, doneDay: 10,
  },
  {
    id: 'wo-03-004', assetKey: 'osm:tank:552000918',
    title: 'Foam pourer nozzle check', kind: 'safety', priority: 'high',
    openDay: 4, dueDay: 10, doneDay: 9,
  },
  {
    id: 'wo-03-005', assetKey: 'osm:building:458446610',
    title: 'Compressor hall ventilation filter swap', kind: 'mechanical', priority: 'med',
    openDay: 5, dueDay: 13, doneDay: 12,
  },
  {
    id: 'wo-03-006', assetKey: 'osm:tank:552001572',
    title: 'Bund drain valve exercise', kind: 'valve', priority: 'med',
    openDay: 6, dueDay: 14, doneDay: 13,
  },
  {
    id: 'wo-03-007', assetKey: 'osm:building:458445070',
    title: 'Substation relay test', kind: 'electrical', priority: 'high',
    openDay: 7, dueDay: 16, doneDay: 15,
  },
  {
    id: 'wo-03-008', assetKey: 'osm:tank:552000928',
    title: 'Tank shell UT thickness survey', kind: 'inspection', priority: 'med',
    openDay: 8, dueDay: 18, doneDay: 17,
  },
  {
    id: 'wo-03-009', assetKey: 'osm:building:457143359',
    title: 'Firewater hydrant flow test', kind: 'safety', priority: 'high',
    openDay: 10, dueDay: 17, doneDay: 22,
  },
  {
    id: 'wo-03-010', assetKey: 'osm:tank:551996655',
    title: 'Metering skid orifice plate change', kind: 'instrument', priority: 'med',
    openDay: 12, dueDay: 19, doneDay: 26,
  },
  {
    id: 'wo-03-011', assetKey: 'osm:building:457143361',
    title: 'HVAC actuator replacement', kind: 'mechanical', priority: 'low',
    openDay: 13, dueDay: 21, doneDay: 28,
  },
  {
    id: 'wo-03-012', assetKey: 'osm:tank:551996656',
    title: 'Roof drain blockage clearing', kind: 'civil', priority: 'med',
    openDay: 15, dueDay: 22, doneDay: 29,
  },
  {
    id: 'wo-03-013', assetKey: 'osm:building:458446608',
    title: 'Emergency lighting battery test', kind: 'electrical', priority: 'low',
    openDay: 17, dueDay: 24, doneDay: 34,
  },
  {
    id: 'wo-03-014', assetKey: 'osm:tank:551996657',
    title: 'Sample point purge line leak check', kind: 'valve', priority: 'med',
    openDay: 20, dueDay: 27, doneDay: 38,
  },
  {
    id: 'wo-03-015', assetKey: 'osm:building:457143360',
    title: 'Pipe rack support bolt torque check', kind: 'civil', priority: 'low',
    openDay: 26, dueDay: 33, doneDay: 42,
  },
  {
    id: 'wo-03-016', assetKey: 'osm:building:458445069',
    title: 'Control room UPS load bank test', kind: 'electrical', priority: 'high',
    openDay: 34, dueDay: 41, doneDay: 48,
  },
]);
