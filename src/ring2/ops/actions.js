// src/ring2/ops/actions.js — approval-gated action pipeline (Phase 05, Task 29).
//
// PURE state machine, no DOM, no three, no map. Every action is derived from a
// shipped WORK_ORDERS fixture entry (src/ring2/time/work-orders.js) and carries
// that fixture's asset registry key — the pipeline never invents an approval,
// an actor history or an asset. A fresh pipeline starts every action in DRAFT
// with no requestedBy/approvedBy/executedBy fields set.
//
// Flow: DRAFT --request--> REQUESTED --approve--> APPROVED --execute--> EXECUTED
// Transitions outside that line are refused with { ok:false, reason } and leave
// the action untouched. Execution is the ONLY thing that appends to the audit,
// so the audit holds exactly one entry per executed action, and a second
// execute is refused (double-execute guard).
//
// createActionPipeline({ workOrders, registry, now })
//   -> { list, get, request, approve, execute, audit, auditCount, counts }
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]

export const ACTION_STATUS = Object.freeze({
  DRAFT: 'draft',
  REQUESTED: 'requested',
  APPROVED: 'approved',
  EXECUTED: 'executed',
});

export const ACTOR = Object.freeze({
  request: 'demo-operator',
  approve: 'demo-supervisor',
  execute: 'demo-operator',
});

const STATUS_LABEL = Object.freeze({
  draft: 'DRAFT',
  requested: 'REQUESTED',
  approved: 'APPROVED',
  executed: 'EXECUTED',
});

const TRANSITION = Object.freeze({
  request: { from: ACTION_STATUS.DRAFT, to: ACTION_STATUS.REQUESTED },
  approve: { from: ACTION_STATUS.REQUESTED, to: ACTION_STATUS.APPROVED },
  execute: { from: ACTION_STATUS.APPROVED, to: ACTION_STATUS.EXECUTED },
});

/** UI label for a pipeline status. Unknown values stay visibly unknown. */
export function statusLabel(status) {
  return STATUS_LABEL[status] ?? String(status ?? '—').toUpperCase();
}

/** One action per WO fixture, draft state, no history. */
export function actionsFromWorkOrders(workOrders) {
  return (Array.isArray(workOrders) ? workOrders : []).map((wo) => Object.freeze({
    id: `act-${wo.id}`,
    woId: wo.id,
    assetKey: wo.assetKey,
    title: wo.title,
    kind: wo.kind,
    priority: wo.priority,
    status: ACTION_STATUS.DRAFT,
    requestedBy: null,
    requestedAt: null,
    approvedBy: null,
    approvedAt: null,
    executedBy: null,
    executedAt: null,
  }));
}

const registryHas = (registry, key) => {
  if (!registry) return null; // no registry supplied: honest "unknown", not false
  try {
    const byKey = registry?.byKey;
    if (byKey && typeof byKey.get === 'function') return byKey.has ? byKey.has(key) : !!byKey.get(key);
    const list = Array.isArray(registry) ? registry : registry?.list;
    if (!Array.isArray(list)) return null;
    return list.some((record) => record?.key === key);
  } catch {
    return null;
  }
};

/**
 * @param {object} opts
 * @param {Array} opts.workOrders fixture list (WORK_ORDERS)
 * @param {object|Array} [opts.registry] asset registry for key resolution
 * @param {() => number} [opts.now] clock injection for deterministic tests
 */
export function createActionPipeline({ workOrders = [], registry = null, now = () => Date.now() } = {}) {
  const actions = actionsFromWorkOrders(workOrders);
  const byId = new Map(actions.map((action) => [action.id, action]));
  const mutable = new Map(actions.map((action) => [action.id, { ...action }]));
  const audit = [];
  let seq = 0;

  const stamp = () => {
    const t = Number(now());
    return Number.isFinite(t) ? new Date(t).toISOString() : new Date().toISOString();
  };

  const snapshot = (action) => Object.freeze({
    ...action,
    statusLabel: statusLabel(action.status),
    assetResolved: registryHas(registry, action.assetKey),
  });

  function transition(kind, id, actor) {
    const action = mutable.get(id);
    if (!action) return { ok: false, reason: 'unknown-action', id };
    const rule = TRANSITION[kind];
    if (!rule) return { ok: false, reason: 'unknown-phase', id };
    if (action.status === ACTION_STATUS.EXECUTED) {
      return { ok: false, reason: 'already-executed', id, status: action.status };
    }
    if (action.status !== rule.from) {
      return { ok: false, reason: 'approval-required', id, status: action.status, expected: rule.from };
    }
    const at = stamp();
    action.status = rule.to;
    if (kind === 'request') {
      action.requestedBy = actor;
      action.requestedAt = at;
    } else if (kind === 'approve') {
      action.approvedBy = actor;
      action.approvedAt = at;
    } else {
      action.executedBy = actor;
      action.executedAt = at;
      seq += 1;
      audit.push(Object.freeze({
        seq,
        actionId: action.id,
        woId: action.woId,
        assetKey: action.assetKey,
        title: action.title,
        kind: action.kind,
        priority: action.priority,
        requestedBy: action.requestedBy,
        requestedAt: action.requestedAt,
        approvedBy: action.approvedBy,
        approvedAt: action.approvedAt,
        executedBy: action.executedBy,
        executedAt: action.executedAt,
        assetResolved: registryHas(registry, action.assetKey),
      }));
    }
    return { ok: true, action: snapshot(action) };
  }

  return {
    list: () => actions.map((action) => snapshot(mutable.get(action.id))),
    get: (id) => {
      const action = mutable.get(id);
      return action ? snapshot(action) : null;
    },
    request: (id, actor = ACTOR.request) => transition('request', id, actor),
    approve: (id, actor = ACTOR.approve) => transition('approve', id, actor),
    execute: (id, actor = ACTOR.execute) => transition('execute', id, actor),
    audit: () => audit.slice(),
    auditCount: () => audit.length,
    counts: () => {
      const out = { draft: 0, requested: 0, approved: 0, executed: 0 };
      for (const action of mutable.values()) out[action.status] += 1;
      return out;
    },
  };
}
