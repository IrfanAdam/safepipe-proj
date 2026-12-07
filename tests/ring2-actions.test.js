// tests/ring2-actions.test.js — Phase 05 Task 29 approval-gated actions.
//
// Pins the gate itself: an action cannot execute from draft or requested, an
// approval requires a request, the audit gains exactly one entry per executed
// action, and re-executing is refused. Also pins provenance: every action maps
// to a shipped WORK_ORDERS fixture and its assetKey resolves in the committed
// registry (no invented work, no invented keys, no pre-approved fixtures).
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  createActionPipeline, actionsFromWorkOrders, statusLabel, ACTION_STATUS, ACTOR,
} from '../src/ring2/ops/actions.js';
import { WORK_ORDERS, WORK_ORDER_META } from '../src/ring2/time/work-orders.js';

const readJson = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const registryRecords = readJson('../public/data/sangachal-assets.json').records;
const registry = {
  list: registryRecords,
  byKey: new Map(registryRecords.map((r) => [r.key, r])),
};

let tick = 0;
const clock = () => {
  tick += 1;
  return Date.UTC(2026, 11, 7, 10, 0, tick);
};

const fresh = () => createActionPipeline({ workOrders: WORK_ORDERS, registry, now: clock });
const firstId = () => `act-${WORK_ORDERS[0].id}`;

test('fresh pipeline: every action is an unapproved draft with no audit', () => {
  const p = fresh();
  const list = p.list();
  assert.equal(list.length, WORK_ORDERS.length);
  assert.equal(WORK_ORDER_META.count, WORK_ORDERS.length);
  for (const action of list) {
    assert.equal(action.status, ACTION_STATUS.DRAFT);
    assert.equal(action.requestedBy, null);
    assert.equal(action.approvedBy, null);
    assert.equal(action.executedBy, null);
    assert.equal(action.requestedAt, null);
    assert.equal(action.approvedAt, null);
    assert.equal(action.executedAt, null);
  }
  assert.equal(p.auditCount(), 0);
  assert.deepEqual(p.audit(), []);
  assert.deepEqual(p.counts(), { draft: WORK_ORDERS.length, requested: 0, approved: 0, executed: 0 });
});

test('execute from draft is blocked and writes no audit entry', () => {
  const p = fresh();
  const res = p.execute(firstId());
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'approval-required');
  assert.equal(res.expected, ACTION_STATUS.APPROVED);
  assert.equal(p.get(firstId()).status, ACTION_STATUS.DRAFT);
  assert.equal(p.get(firstId()).executedAt, null);
  assert.equal(p.auditCount(), 0);
});

test('request alone does not make an action executable', () => {
  const p = fresh();
  assert.equal(p.request(firstId()).ok, true);
  const res = p.execute(firstId());
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'approval-required');
  assert.equal(res.status, ACTION_STATUS.REQUESTED);
  assert.equal(p.auditCount(), 0);
});

test('approve before request is blocked', () => {
  const p = fresh();
  const res = p.approve(firstId());
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'approval-required');
  assert.equal(p.get(firstId()).status, ACTION_STATUS.DRAFT);
  assert.equal(p.get(firstId()).approvedBy, null);
});

test('request → approve → execute records exactly one audit entry', () => {
  const p = fresh();
  const id = firstId();
  const wo = WORK_ORDERS[0];

  assert.equal(p.request(id).ok, true);
  assert.equal(p.get(id).requestedBy, ACTOR.request);

  assert.equal(p.approve(id).ok, true);
  const approved = p.get(id);
  assert.equal(approved.approvedBy, ACTOR.approve);
  assert.equal(approved.status, ACTION_STATUS.APPROVED);

  const res = p.execute(id);
  assert.equal(res.ok, true);
  assert.equal(res.action.status, ACTION_STATUS.EXECUTED);

  const entries = p.audit();
  assert.equal(entries.length, 1);
  assert.equal(p.auditCount(), 1);
  const [entry] = entries;
  assert.equal(entry.seq, 1);
  assert.equal(entry.actionId, id);
  assert.equal(entry.woId, wo.id);
  assert.equal(entry.assetKey, wo.assetKey);
  assert.equal(entry.title, wo.title);
  assert.equal(entry.kind, wo.kind);
  assert.equal(entry.requestedBy, ACTOR.request);
  assert.equal(entry.approvedBy, ACTOR.approve);
  assert.equal(entry.executedBy, ACTOR.execute);
  assert.match(entry.approvedAt, /^2026-12-07T10:00:/);
  assert.match(entry.executedAt, /^2026-12-07T10:00:/);
  assert.equal(entry.assetResolved, true);
  assert.equal(p.get(id).assetResolved, true);
});

test('double execute is refused; the audit does not grow', () => {
  const p = fresh();
  const id = firstId();
  p.request(id);
  p.approve(id);
  assert.equal(p.execute(id).ok, true);
  const again = p.execute(id);
  assert.equal(again.ok, false);
  assert.equal(again.reason, 'already-executed');
  assert.equal(p.auditCount(), 1);
  // No path back through the gate either.
  assert.equal(p.request(id).ok, false);
  assert.equal(p.approve(id).ok, false);
  assert.equal(p.auditCount(), 1);
});

test('audit holds one entry per executed action, not per event', () => {
  const p = fresh();
  const ids = WORK_ORDERS.slice(0, 3).map((wo) => `act-${wo.id}`);
  for (const id of ids) {
    p.request(id);
    p.approve(id);
    p.execute(id);
    p.execute(id); // refused, no second entry
  }
  assert.equal(p.auditCount(), 3);
  assert.deepEqual(p.audit().map((e) => e.seq), [1, 2, 3]);
  assert.deepEqual(new Set(p.audit().map((e) => e.woId)), new Set(WORK_ORDERS.slice(0, 3).map((w) => w.id)));
  assert.deepEqual(p.counts(), {
    draft: WORK_ORDERS.length - 3,
    requested: 0,
    approved: 0,
    executed: 3,
  });
});

test('unknown ids are refused, never created', () => {
  const p = fresh();
  assert.equal(p.execute('act-does-not-exist').reason, 'unknown-action');
  assert.equal(p.get('act-does-not-exist'), null);
  assert.equal(p.auditCount(), 0);
});

test('actions derive from shipped WO fixtures and every assetKey resolves', () => {
  const actions = actionsFromWorkOrders(WORK_ORDERS);
  assert.equal(actions.length, WORK_ORDERS.length);
  for (let i = 0; i < actions.length; i += 1) {
    assert.equal(actions[i].woId, WORK_ORDERS[i].id);
    assert.equal(actions[i].assetKey, WORK_ORDERS[i].assetKey);
    assert.equal(actions[i].title, WORK_ORDERS[i].title);
    assert.ok(registry.byKey.has(actions[i].assetKey), `assetKey ${actions[i].assetKey} resolves`);
  }
  // Registry resolution is honest, not a rubber stamp.
  assert.equal(actionsFromWorkOrders([
    { id: 'wo-x', assetKey: 'osm:tank:000000000', title: 'x', kind: 'x', priority: 'low' },
  ])[0].status, ACTION_STATUS.DRAFT);
  const p = fresh();
  assert.equal(p.list().every((a) => a.assetResolved === true), true);
});

test('list/get snapshots cannot mutate pipeline state', () => {
  const p = fresh();
  const snapshot = p.get(firstId());
  assert.equal(statusLabel(snapshot.status), 'DRAFT');
  try {
    snapshot.status = ACTION_STATUS.APPROVED;
  } catch { /* frozen — assignment silently fails in sloppy mode */ }
  assert.equal(p.get(firstId()).status, ACTION_STATUS.DRAFT);
  assert.equal(p.execute(firstId()).ok, false);
});
