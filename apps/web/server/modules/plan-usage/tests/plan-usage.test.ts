import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createPlanUsageService,
  modelWindowFromRateLimitEvent,
  normalizePlanUsage,
  type PlanUsageState,
} from '@/modules/plan-usage/plan-usage.service.js';

// Shape measured from SDK 0.3.258 on a Max account (2026-10-27), trimmed.
const response = {
  rate_limits_available: true,
  rate_limits: {
    five_hour: { utilization: 10, resets_at: '2026-10-27T06:49:59.606932+00:00' },
    seven_day: { utilization: 42.04, resets_at: '2026-10-31T23:59:59.606950+00:00' },
    seven_day_opus: null,
    model_scoped: [
      { display_name: 'Fable', utilization: 0, resets_at: '2026-11-01T00:00:00+00:00' },
      { display_name: '', utilization: 3, resets_at: null },
    ],
  },
};
const NOW = new Date('2026-10-27T03:00:00Z');

test('normalizePlanUsage keeps the 5-hour, weekly and named per-model windows', () => {
  assert.deepEqual(normalizePlanUsage(response, NOW), {
    fiveHour: { usedPct: 10, resetsAt: '2026-10-27T06:49:59.606932+00:00' },
    weekly: { usedPct: 42, resetsAt: '2026-10-31T23:59:59.606950+00:00' },
    models: [{ name: 'Fable', usedPct: 0, resetsAt: '2026-11-01T00:00:00+00:00' }],
    fetchedAt: NOW.toISOString(),
  });
});

test('normalizePlanUsage: no reading yet, no plan, out-of-range numbers', () => {
  assert.equal(normalizePlanUsage({ rate_limits_available: true, rate_limits: null }), null, 'process still starting');
  assert.equal(normalizePlanUsage(null), null);
  assert.equal(normalizePlanUsage({ rate_limits_available: false, rate_limits: null }), 'no-plan');
  const clamped = normalizePlanUsage({ rate_limits: { five_hour: { utilization: 130 }, seven_day: { utilization: -4 } } }, NOW);
  assert.ok(clamped && clamped !== 'no-plan');
  assert.equal(clamped.fiveHour?.usedPct, 100);
  assert.equal(clamped.weekly?.usedPct, 0);
  assert.equal(clamped.fiveHour?.resetsAt, null);
});

const memoryStore = (initial: PlanUsageState | null = null) => {
  let saved = initial;
  return { load: () => saved, save: (state: PlanUsageState) => { saved = state; }, get saved() { return saved; } };
};

test('a turn reading is kept and saved; a process without numbers changes nothing', async () => {
  const store = memoryStore();
  let probes = 0;
  const service = createPlanUsageService({ store, probe: async () => { probes += 1; return response; }, now: () => NOW });
  const turn = { usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => response };
  assert.equal(await service.recordFromQuery(turn), true);
  assert.equal(store.saved?.available, true);
  const starting = { usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => ({ rate_limits_available: true, rate_limits: null }) };
  assert.equal(await service.recordFromQuery(starting), false);
  assert.equal(await service.recordFromQuery({}), false, 'an SDK without the method');
  const failing = { usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => { throw new Error('closed'); } };
  assert.equal(await service.recordFromQuery(failing), false);
  const state = await service.get();
  assert.equal(state.available && state.usage.weekly?.usedPct, 42);
  assert.equal(probes, 0, 'a fresh turn reading needs no probe');
});

test('get: waits for a probe with no reading, answers old readings at once and refreshes them once', async () => {
  let clock = NOW.getTime();
  let probes = 0;
  let finishProbe: () => void = () => {};
  const service = createPlanUsageService({
    store: memoryStore(),
    now: () => new Date(clock),
    staleMs: 5 * 60_000,
    minProbeIntervalMs: 2 * 60_000,
    probe: () => {
      probes += 1;
      return new Promise((resolve) => { finishProbe = () => resolve(response); });
    },
  });
  const first = service.get();
  finishProbe();
  assert.equal((await first).available, true);
  assert.equal(probes, 1);

  clock += 10 * 60_000; // stale
  const old = await service.get();
  assert.equal(old.available && old.usage.fetchedAt, NOW.toISOString(), 'the old reading comes back without waiting');
  assert.equal(probes, 2);
  await service.get();
  assert.equal(probes, 2, 'one probe at a time');
  finishProbe();
  await new Promise((resolve) => setImmediate(resolve));
  const fresh = await service.get();
  assert.equal(fresh.available && fresh.usage.fetchedAt, new Date(clock).toISOString());
});

test('get: a failing probe answers "unknown" and is not retried within the interval', async () => {
  let probes = 0;
  const service = createPlanUsageService({
    store: memoryStore(),
    now: () => NOW,
    probe: async () => { probes += 1; throw new Error('not logged in'); },
  });
  assert.deepEqual(await service.get(), { available: false, usage: null, reason: 'unknown' });
  await service.get();
  assert.equal(probes, 1);
});

test('a login without plan limits is remembered as "no-plan"', async () => {
  const store = memoryStore();
  const service = createPlanUsageService({ store, now: () => NOW, probe: async () => ({ rate_limits_available: false, rate_limits: null }) });
  assert.deepEqual(await service.get(), { available: false, usage: null, reason: 'no-plan' });
  assert.equal(store.saved?.available, false);
});

test('normalizePlanUsage falls back to the endpoint\'s own weekly_scoped rows when model_scoped is missing', () => {
  const usage = normalizePlanUsage({
    rate_limits_available: true,
    rate_limits: {
      seven_day: { utilization: 88, resets_at: '2026-11-29T00:00:00.000Z' },
      limits: [
        { kind: 'weekly_all', group: 'weekly', percent: 88, resets_at: '2026-11-29T00:00:00.000Z' },
        { kind: 'weekly_scoped', group: 'weekly', percent: 101, resets_at: '2026-11-29T00:00:00.000Z', scope: { model: { display_name: 'Fable' } } },
      ],
    },
  }, NOW);
  assert.ok(usage && usage !== 'no-plan');
  assert.deepEqual(usage.models, [{ name: 'Fable', usedPct: 100, resetsAt: '2026-11-29T00:00:00.000Z' }]);
});

// Shape measured from a Fable turn on CLI 2.1.321 (2026-11-28), with the usage endpoint answering 429.
const fableEvent = {
  type: 'rate_limit_event',
  rate_limit_info: {
    status: 'rejected',
    resetsAt: 1795910400,
    rateLimitType: 'seven_day_overage_included',
    unifiedWindows: {
      seven_day: { utilization: 0.89, resetsAt: 1795910400, status: 'allowed_warning' },
      seven_day_overage_included: { utilization: 0.4, resetsAt: 1795910400, status: 'allowed' },
    },
  },
};

test('modelWindowFromRateLimitEvent reads the Fable week from a Fable turn only', () => {
  assert.deepEqual(modelWindowFromRateLimitEvent(fableEvent), { name: 'Fable', usedPct: 40, resetsAt: '2026-11-29T00:00:00.000Z' });
  const opusEvent = { type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { seven_day: { utilization: 0.9, resetsAt: 1795910400 } } } };
  assert.equal(modelWindowFromRateLimitEvent(opusEvent), null);
  assert.equal(modelWindowFromRateLimitEvent({ type: 'assistant' }), null);
});

test('keepModelsUntilReset: a Fable window survives later readings without one, until it resets', async () => {
  let clock = NOW.getTime();
  const store = memoryStore();
  const headersOnly = { rate_limits_available: true, rate_limits: { seven_day: { utilization: 88, resets_at: '2026-10-28T00:00:00Z' } } };
  const service = createPlanUsageService({ store, keepModelsUntilReset: true, now: () => new Date(clock), probe: async () => headersOnly });
  service.record(headersOnly);
  assert.equal(service.recordModelWindow({ name: 'Fable', usedPct: 40, resetsAt: '2026-10-28T00:00:00Z' }), true);
  service.record(headersOnly);
  const kept = service.getCached();
  assert.ok(kept?.available);
  assert.deepEqual(kept.usage.models, [{ name: 'Fable', usedPct: 40, resetsAt: '2026-10-28T00:00:00Z' }]);
  assert.equal(kept.usage.weekly?.usedPct, 88);
  assert.equal(store.saved?.available && store.saved.usage.models.length, 1, 'saved for a restart');

  clock = Date.parse('2026-10-28T00:00:01Z');
  service.record(headersOnly);
  const after = service.getCached();
  assert.deepEqual(after?.available && after.usage.models, [], 'gone once the week reset');
});

test('recordModelWindow with no reading yet starts one; a no-plan login ignores it', () => {
  const service = createPlanUsageService({ store: memoryStore(), now: () => NOW, probe: async () => null });
  service.recordModelWindow({ name: 'Fable', usedPct: 10, resetsAt: null });
  const state = service.getCached();
  assert.deepEqual(state?.available && state.usage.models, [{ name: 'Fable', usedPct: 10, resetsAt: null }]);
  const noPlan = createPlanUsageService({ store: memoryStore({ available: false, usage: null, reason: 'no-plan' }), now: () => NOW, probe: async () => null });
  assert.equal(noPlan.recordModelWindow({ name: 'Fable', usedPct: 10, resetsAt: null }), false);
});

test('refreshInBackground({ force: true }) bypasses minProbeIntervalMs and afterTurn awaits even when cached data is stale', async () => {
  let clock = NOW.getTime();
  let probes = 0;
  let finishProbe: () => void = () => {};
  const service = createPlanUsageService({
    store: memoryStore(),
    now: () => new Date(clock),
    staleMs: 5 * 60_000,
    minProbeIntervalMs: 3 * 60_000,
    probeOnRead: true,
    normalize: (value) => (value && typeof value === 'object' ? value as import('@/modules/plan-usage/plan-usage.service.js').PlanUsage : null),
    probe: () => {
      probes += 1;
      const pct = probes * 10;
      return new Promise((resolve) => {
        finishProbe = () => resolve({
          fiveHour: { usedPct: pct, resetsAt: new Date(clock + 60 * 60_000).toISOString() },
          weekly: null,
          models: [],
          fetchedAt: new Date(clock).toISOString(),
          ...(probes === 1 ? { planLabel: 'AI Pro', planTier: 'ai_pro', isPaid: true } : {}),
        });
      });
    },
  });

  // First forced refresh populates cache with plan metadata.
  const firstRun = service.refreshInBackground({ force: true });
  finishProbe();
  await firstRun;
  assert.equal(probes, 1);

  // Another turn 10s later (inside minProbeIntervalMs) still probes immediately and preserves planLabel.
  clock += 10_000;
  void service.refreshInBackground({ force: true });
  assert.equal(probes, 2);
  const afterTurnRead = service.get({ waitForInFlight: true, waitMs: 5_000 });
  finishProbe();
  const second = await afterTurnRead;
  assert.equal(second.available && second.usage.fiveHour?.usedPct, 20);
  assert.equal(second.available && second.usage.planLabel, 'AI Pro');

  // Even when the cached reading is stale (> 5m), waitForInFlight still waits for the active turn probe.
  clock += 10 * 60_000;
  void service.refreshInBackground({ force: true });
  assert.equal(probes, 3);
  const staleAfterTurn = service.get({ waitForInFlight: true, waitMs: 5_000 });
  finishProbe();
  const third = await staleAfterTurn;
  assert.equal(third.available && third.usage.fiveHour?.usedPct, 30);
});

test('get refreshes early once a window reset time has passed', async () => {
  let clock = NOW.getTime();
  let probes = 0;
  const service = createPlanUsageService({
    store: memoryStore({
      available: true,
      usage: {
        fiveHour: { usedPct: 90, resetsAt: new Date(clock + 60_000).toISOString() },
        weekly: null,
        models: [],
        fetchedAt: new Date(clock).toISOString(),
      },
    }),
    now: () => new Date(clock),
    staleMs: 5 * 60_000,
    minProbeIntervalMs: 30_000,
    probeOnRead: true,
    normalize: (value) => (value && typeof value === 'object' ? value as import('@/modules/plan-usage/plan-usage.service.js').PlanUsage : null),
    probe: async () => {
      probes += 1;
      return {
        fiveHour: { usedPct: 0, resetsAt: null },
        weekly: null,
        models: [],
        fetchedAt: new Date(clock).toISOString(),
      };
    },
  });

  // Before reset time (30s < 60s reset, < 5m stale): no probe.
  clock += 30_000;
  await service.get();
  assert.equal(probes, 0);

  // Just past reset time (90s > 60s reset, still < 5m stale): triggers probe.
  clock += 60_000;
  await service.get();
  assert.equal(probes, 1);
});

test('reset clears cached usage and prevents previous account plan metadata from leaking', () => {
  let cleared = false;
  let saved: PlanUsageState | null = null;
  const service = createPlanUsageService({
    store: {
      load: () => saved,
      save: (next) => { saved = next; },
      clear: () => { cleared = true; saved = null; },
    },
    normalize: (value) => (value && typeof value === 'object' ? value as import('@/modules/plan-usage/plan-usage.service.js').PlanUsage : null),
    probe: async () => null,
  });

  service.record({
    fiveHour: { usedPct: 0, resetsAt: null },
    weekly: { usedPct: 0, resetsAt: null },
    models: [],
    planLabel: 'AI Ultra',
    planTier: 'ai_ultra',
    isPaid: true,
    fetchedAt: '2026-12-11T00:00:00.000Z',
  });
  assert.equal(service.getCached()?.available, true);

  service.reset();
  assert.equal(cleared, true);
  assert.equal(service.getCached(), null);

  service.record({
    fiveHour: { usedPct: 60, resetsAt: null },
    weekly: { usedPct: 30, resetsAt: null },
    models: [],
    fetchedAt: '2026-12-11T00:01:00.000Z',
  });
  const next = service.getCached();
  assert.equal(next?.available, true);
  assert.equal(next?.available ? next.usage.planLabel : undefined, undefined);
  assert.equal(next?.available ? next.usage.fiveHour?.usedPct : undefined, 60);
});
