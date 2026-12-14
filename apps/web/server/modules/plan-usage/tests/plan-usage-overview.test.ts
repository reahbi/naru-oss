import assert from 'node:assert/strict';
import test from 'node:test';

import { parseClaudeCliPlanMeta } from '@/modules/plan-usage/claude-plan-meta.js';
import { normalizeCodexPlanUsage, probeCodexPlanUsage } from '@/modules/plan-usage/codex-plan-usage.js';
import { parseGeminiPlanMeta } from '@/modules/plan-usage/gemini-plan-usage.js';
import { buildPlanUsageOverview } from '@/modules/plan-usage/plan-usage.overview.js';
import { createPlanUsageRouter } from '@/modules/plan-usage/plan-usage.routes.js';
import { createPlanUsageService, type PlanUsage, type PlanUsageState } from '@/modules/plan-usage/plan-usage.service.js';

const NOW = new Date('2026-11-27T01:00:00.000Z');

test('parseClaudeCliPlanMeta extracts paid tier and excludes API key or free logins', () => {
  assert.deepEqual(
    parseClaudeCliPlanMeta(JSON.stringify({
      loggedIn: true,
      authMethod: 'claude.ai',
      subscriptionType: 'max',
      planTier: 'max_20x',
    })),
    { planTier: 'max_20x', planLabel: 'Max 20x', isPaid: true },
  );

  assert.deepEqual(
    parseClaudeCliPlanMeta(JSON.stringify({
      loggedIn: true,
      authMethod: 'claude.ai',
      subscriptionType: 'free',
      planTier: 'free',
    })),
    { planTier: 'free', planLabel: 'Free', isPaid: false },
  );

  assert.deepEqual(
    parseClaudeCliPlanMeta(JSON.stringify({
      loggedIn: true,
      authMethod: 'api_key',
    })),
    { planTier: null, planLabel: null, isPaid: false },
  );

  assert.equal(parseClaudeCliPlanMeta(JSON.stringify({ loggedIn: false })), null);
});

test('parseGeminiPlanMeta identifies Google AI Pro, Ultra, Free, and Argon-implied Pro plans', () => {
  assert.deepEqual(parseGeminiPlanMeta('Footer text (Google AI Pro)'), {
    planTier: 'ai_pro',
    planLabel: 'AI Pro',
    isPaid: true,
  });
  assert.deepEqual(parseGeminiPlanMeta('Footer text (Google AI Ultra)'), {
    planTier: 'ai_ultra',
    planLabel: 'AI Ultra',
    isPaid: true,
  });
  assert.deepEqual(parseGeminiPlanMeta('Footer text (Free)'), {
    planTier: 'free',
    planLabel: 'Free',
    isPaid: false,
  });
  assert.deepEqual(parseGeminiPlanMeta('GEMINI 4 ARGON\n  Weekly Limit'), {
    planTier: 'ai_pro',
    planLabel: 'AI Pro',
    isPaid: true,
  });
});

test('normalizeCodexPlanUsage maps 5h/weekly windows, extra limits, and paid status', () => {
  const normalized = normalizeCodexPlanUsage({
    account: { type: 'chatgpt', planType: 'plus' },
    rateLimits: {
      limitId: 'codex',
      planType: 'plus',
      primary: { usedPercent: 18.4, windowDurationMins: 300, resetsAt: 1_795_660_000 },
      secondary: { usedPercent: 42.0, windowDurationMins: 10_080, resetsAt: 1_796_000_000 },
    },
    rateLimitsByLimitId: {
      codex: {
        limitId: 'codex',
        primary: { usedPercent: 18.4, windowDurationMins: 300, resetsAt: 1_795_660_000 },
      },
      codex_pro: {
        limitId: 'codex_pro',
        limitName: 'Pro Reasoning',
        secondary: { usedPercent: 12, windowDurationMins: 10_080, resetsAt: 1_796_000_000 },
      },
    },
  }, NOW);

  assert.ok(normalized && normalized !== 'no-plan');
  assert.equal(normalized.planTier, 'plus');
  assert.equal(normalized.planLabel, 'Plus');
  assert.equal(normalized.isPaid, true);
  assert.deepEqual(normalized.fiveHour, {
    usedPct: 18.4,
    resetsAt: new Date(1_795_660_000 * 1000).toISOString(),
  });
  assert.deepEqual(normalized.weekly, {
    usedPct: 42,
    resetsAt: new Date(1_796_000_000 * 1000).toISOString(),
  });
  assert.deepEqual(normalized.models, [
    {
      name: 'Pro Reasoning',
      usedPct: 12,
      resetsAt: new Date(1_796_000_000 * 1000).toISOString(),
    },
  ]);

  assert.equal(
    normalizeCodexPlanUsage({ account: { type: 'apiKey' }, rateLimits: null, rateLimitsByLimitId: null }, NOW),
    'no-plan',
  );
});

test('probeCodexPlanUsage skips app-server when unauthenticated or API key only', async () => {
  let called = 0;
  const reader = async () => {
    called += 1;
    return { account: null, rateLimits: null, rateLimitsByLimitId: null };
  };

  assert.equal(
    await probeCodexPlanUsage({
      getAuthStatus: async () => ({ installed: true, provider: 'codex', authenticated: false, email: null, method: null }),
      readAccountAndRateLimits: reader,
    }),
    null,
  );
  assert.equal(
    await probeCodexPlanUsage({
      getAuthStatus: async () => ({ installed: true, provider: 'codex', authenticated: true, email: 'API Key', method: 'api_key' }),
      readAccountAndRateLimits: reader,
    }),
    'no-plan',
  );
  assert.equal(called, 0);
});

function makeMemoryService(initial: PlanUsageState | null, options: {
  probeOnRead?: boolean;
  onProbe?: () => Promise<PlanUsage | 'no-plan' | null>;
} = {}) {
  let saved = initial;
  return createPlanUsageService({
    store: { load: () => saved, save: (next) => { saved = next; } },
    now: () => NOW,
    probeOnRead: options.probeOnRead ?? true,
    manualRefreshMinIntervalMs: 0,
    normalize: (value) => (value === 'no-plan' ? 'no-plan' : (value && typeof value === 'object' ? value as PlanUsage : null)),
    probe: options.onProbe ?? (async () => null),
  });
}

test('buildPlanUsageOverview returns paid Claude/Gemini, filters out free Codex, and avoids idle Gemini PTY spawns', async () => {
  let geminiProbes = 0;
  let codexProbes = 0;

  const claudeUsage: PlanUsage = {
    fiveHour: { usedPct: 12, resetsAt: '2026-11-27T04:00:00.000Z' },
    weekly: { usedPct: 100, resetsAt: '2026-11-29T00:00:00.000Z' },
    models: [{ name: 'Fable', usedPct: 15, resetsAt: '2026-11-29T00:00:00.000Z' }],
    fetchedAt: NOW.toISOString(),
  };
  const geminiUsage: PlanUsage = {
    fiveHour: { usedPct: 70, resetsAt: '2026-11-27T03:30:00.000Z' },
    weekly: { usedPct: 21, resetsAt: '2026-12-03T00:00:00.000Z' },
    models: [{ name: 'Gemini 4 Argon', usedPct: 20, resetsAt: null }],
    modelWindow: 'weekly',
    planLabel: 'AI Pro',
    planTier: 'ai_pro',
    isPaid: true,
    fetchedAt: NOW.toISOString(),
  };

  const services = {
    claude: makeMemoryService({ available: true, usage: claudeUsage }),
    gemini: makeMemoryService(null, {
      probeOnRead: false,
      onProbe: async () => {
        geminiProbes += 1;
        return geminiUsage;
      },
    }),
    codex: makeMemoryService(null, {
      onProbe: async () => {
        codexProbes += 1;
        return null;
      },
    }),
  };

  const deps = {
    services,
    now: () => NOW,
    getAuthStatus: async (provider: 'claude' | 'gemini' | 'codex') => ({
      installed: true,
      provider,
      authenticated: true,
      email: 'user@example.com',
      method: provider === 'gemini' ? 'agy_cli' : 'credentials_file',
    }),
    getClaudeMeta: async () => ({ planTier: 'max_20x', planLabel: 'Max 20x', isPaid: true }),
    getCodexLocalMeta: async () => ({ planTier: 'free', planLabel: 'Free', isPaid: false, isApiKeyOnly: false }),
  };

  const initial = await buildPlanUsageOverview(deps);
  assert.equal(geminiProbes, 0, 'passive overview must not spawn Gemini PTY');
  assert.equal(codexProbes, 0, 'passive overview skips Codex app-server for known free tier');

  const [claude, gemini, codex] = initial.providers;
  assert.equal(claude.activePaid, true);
  assert.equal(claude.planLabel, 'Max 20x');
  assert.equal(claude.status, 'ready');

  assert.equal(gemini.activePaid, true);
  assert.equal(gemini.status, 'needs_refresh');

  assert.equal(codex.activePaid, false);
  assert.equal(codex.status, 'unavailable');

  // Explicit Gemini refresh fetches live numbers without touching other providers needlessly.
  const refreshed = await buildPlanUsageOverview(deps, { refresh: true, targetProvider: 'gemini' });
  assert.equal(geminiProbes, 1);
  assert.equal(refreshed.providers[1].status, 'ready');
  assert.equal(refreshed.providers[1].planLabel, 'AI Pro');
  assert.equal(refreshed.providers[1].usage?.weekly?.usedPct, 21);
});

test('createPlanUsageRouter serves /overview and forwards refresh/provider query flags', async () => {
  const claudeUsage: PlanUsage = {
    fiveHour: { usedPct: 20, resetsAt: null },
    weekly: { usedPct: 40, resetsAt: null },
    models: [],
    fetchedAt: NOW.toISOString(),
  };
  let geminiRefreshCalls = 0;

  const router = createPlanUsageRouter(
    makeMemoryService({ available: true, usage: claudeUsage }),
    {
      gemini: makeMemoryService(null, {
        probeOnRead: false,
        onProbe: async () => {
          geminiRefreshCalls += 1;
          return {
            fiveHour: { usedPct: 10, resetsAt: null },
            weekly: { usedPct: 5, resetsAt: null },
            models: [],
            planLabel: 'AI Pro',
            planTier: 'ai_pro',
            isPaid: true,
            fetchedAt: NOW.toISOString(),
          };
        },
      }),
      codex: makeMemoryService(null),
    },
    {
      now: () => NOW,
      getAuthStatus: async (provider) => ({
        installed: true,
        provider,
        authenticated: provider !== 'codex',
        email: null,
        method: provider === 'gemini' ? 'agy_cli' : 'credentials_file',
      }),
      getClaudeMeta: async () => ({ planTier: 'pro', planLabel: 'Pro', isPaid: true }),
      getCodexLocalMeta: async () => ({ planTier: null, planLabel: null, isPaid: null, isApiKeyOnly: false }),
    },
  );

  const layer = router.stack.find((entry) => entry.route?.path === '/overview');
  assert.ok(layer?.route);
  const handler = layer.route.stack[0].handle;

  let payload: unknown = null;
  await handler(
    { query: { refresh: '1', provider: 'gemini' } } as never,
    { json: (body: unknown) => { payload = body; } } as never,
    (err?: unknown) => { if (err) throw err; },
  );

  assert.equal(geminiRefreshCalls, 1);
  const overview = payload as { providers: Array<{ provider: string; activePaid: boolean; status: string }> };
  assert.equal(overview.providers.length, 3);
  assert.equal(overview.providers[0].activePaid, true);
  assert.equal(overview.providers[1].activePaid, true);
  assert.equal(overview.providers[1].status, 'ready');
  assert.equal(overview.providers[2].activePaid, false);
});

test('buildPlanUsageOverview waits for an in-flight Gemini afterTurn probe instead of returning stale cache', async () => {
  let finishProbe: () => void = () => {};
  const oldUsage: PlanUsage = {
    fiveHour: { usedPct: 10, resetsAt: '2026-11-27T04:00:00.000Z' },
    weekly: { usedPct: 5, resetsAt: '2026-12-03T00:00:00.000Z' },
    models: [],
    planLabel: 'AI Pro',
    planTier: 'ai_pro',
    isPaid: true,
    fetchedAt: NOW.toISOString(),
  };
  const freshUsage: PlanUsage = {
    ...oldUsage,
    fiveHour: { usedPct: 100, resetsAt: '2026-11-27T04:00:00.000Z' },
  };

  const geminiService = makeMemoryService({ available: true, usage: oldUsage }, {
    probeOnRead: true,
    onProbe: () => new Promise((resolve) => {
      finishProbe = () => resolve(freshUsage);
    }),
  });

  void geminiService.refreshInBackground({ force: true });
  const overviewPromise = buildPlanUsageOverview(
    {
      services: {
        claude: makeMemoryService(null, { probeOnRead: false }),
        gemini: geminiService,
        codex: makeMemoryService(null, { probeOnRead: false }),
      },
      now: () => NOW,
      getAuthStatus: async (provider) => ({
        installed: provider === 'gemini',
        provider,
        authenticated: provider === 'gemini',
        email: null,
        method: provider === 'gemini' ? 'agy_cli' : null,
      }),
      getClaudeMeta: async () => ({ planTier: null, planLabel: null, isPaid: false }),
      getCodexLocalMeta: async () => ({ planTier: null, planLabel: null, isPaid: false, isApiKeyOnly: false }),
    },
    { afterTurn: true },
  );

  setTimeout(() => finishProbe(), 25);
  const overview = await overviewPromise;
  assert.equal(overview.providers[1].usage?.fiveHour?.usedPct, 100);
});

test('normalizeCodexPlanUsage handles exhausted 0% omitted usedPercent, remainingPercent, and untyped secondary weekly window', () => {
  const exhausted = normalizeCodexPlanUsage(
    {
      account: { type: 'chatgpt', planType: 'pro' },
      rateLimits: {
        limitId: 'codex',
        planType: 'pro',
        rateLimitReachedType: 'rate_limit_reached',
        primary: { windowDurationMins: 300, resetsAt: 1798616658 },
        secondary: { remainingPercent: 0, resetsAt: 1799000000 },
      },
    } as never,
    NOW,
  );
  assert.ok(exhausted && exhausted !== 'no-plan');
  assert.equal(exhausted.planLabel, 'Pro');
  assert.equal(exhausted.fiveHour?.usedPct, 100);
  assert.equal(exhausted.fiveHour?.resetsAt, new Date(1798616658 * 1000).toISOString());
  assert.equal(exhausted.weekly?.usedPct, 100);
  assert.equal(exhausted.weekly?.resetsAt, new Date(1799000000 * 1000).toISOString());
});

test('buildPlanUsageOverview with waitForInFlight awaits switch probe and reads updated accountPool afterwards', async () => {
  let finishProbe: () => void = () => {};
  let poolUsagePct = 0;
  const geminiService = createPlanUsageService({
    store: { load: () => null, save: () => {} },
    probeOnRead: true,
    normalize: (value) => (value && typeof value === 'object' ? value as PlanUsage : null),
    probe: async () => {
      await new Promise<void>((resolve) => { finishProbe = resolve; });
      poolUsagePct = 58;
      return {
        fiveHour: { usedPct: 58, resetsAt: '2026-11-27T04:00:00.000Z' },
        weekly: { usedPct: 32, resetsAt: '2026-12-03T00:00:00.000Z' },
        models: [],
        planLabel: 'AI Pro',
        planTier: 'ai_pro',
        isPaid: true,
        fetchedAt: NOW.toISOString(),
      };
    },
  });

  void geminiService.refreshInBackground({ force: true });

  const overviewPromise = buildPlanUsageOverview(
    {
      services: {
        claude: makeMemoryService(null),
        gemini: geminiService,
        codex: makeMemoryService(null),
      },
      now: () => NOW,
      getAuthStatus: async (provider) => ({
        installed: true,
        provider,
        authenticated: provider === 'gemini',
        email: null,
        method: provider === 'gemini' ? 'agy_cli' : null,
      }),
      getClaudeMeta: async () => ({ planTier: null, planLabel: null, isPaid: false }),
      getCodexLocalMeta: async () => ({ planTier: null, planLabel: null, isPaid: false, isApiKeyOnly: false }),
      getAccountPool: (provider) => (provider === 'gemini'
        ? {
          provider: 'gemini',
          activeAccountId: 'acc-1',
          pendingSwitchAccountId: null,
          autoSwitchBlockedUntil: null,
          refreshCooldownUntil: null,
          policy: {
            autoRotate: true,
            strategy: 'sticky',
            priorityMode: 'most_remaining',
            thresholdPct: 0,
            multiSessionMode: 'shared_active',
            resumeShortestReset: true,
            minAutoSwitchIntervalMinutes: 10,
            refreshCooldownSeconds: 60,
          },
          accounts: [
            {
              id: 'acc-1',
              provider: 'gemini',
              alias: 'work_account',
              email: 'work@example.com',
              planTier: 'ai_pro',
              planLabel: 'AI Pro',
              priority: 0,
              enabled: true,
              active: true,
              pendingSwitch: false,
              status: 'ready',
              cooldowns: {},
              soonestResetAt: null,
              usage: {
                fiveHour: { usedPct: poolUsagePct, resetsAt: null },
                weekly: null,
                models: [],
                fetchedAt: NOW.toISOString(),
              },
              lastUsedAt: null,
            },
          ],
        }
        : null),
    },
    { waitForInFlight: true },
  );

  setTimeout(() => finishProbe(), 20);
  const overview = await overviewPromise;
  const gemini = overview.providers[1];
  assert.equal(gemini.usage?.fiveHour?.usedPct, 58);
  assert.equal(gemini.planLabel, 'AI Pro');
  assert.equal(gemini.accountPool?.accounts[0]?.usage?.fiveHour?.usedPct, 58);
});
