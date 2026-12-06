import assert from 'node:assert/strict';
import test from 'node:test';

import type { IPty } from 'node-pty';

import {
  parseGeminiQuotaDurationMs,
  parseGeminiStatsOutput,
  parseGeminiUsageJsonOutput,
  probeGeminiPlanUsage,
} from '@/modules/plan-usage/gemini-plan-usage.js';
import { createPlanUsageRouter } from '@/modules/plan-usage/plan-usage.routes.js';
import { createPlanUsageService, type PlanUsage, type PlanUsageState } from '@/modules/plan-usage/plan-usage.service.js';

const NOW = new Date('2026-11-22T00:00:00.000Z');

test('parseGeminiQuotaDurationMs parses day, hour, minute and second combinations', () => {
  assert.equal(parseGeminiQuotaDurationMs('23h 22m'), (23 * 60 + 22) * 60_000);
  assert.equal(parseGeminiQuotaDurationMs('24h'), 24 * 60 * 60_000);
  assert.equal(parseGeminiQuotaDurationMs('45m'), 45 * 60_000);
  assert.equal(parseGeminiQuotaDurationMs('1d 2h 15m'), ((24 + 2) * 60 + 15) * 60_000);
  assert.equal(parseGeminiQuotaDurationMs('1m 30s'), 90_000);
  assert.equal(parseGeminiQuotaDurationMs('invalid'), null);
});

test('parseGeminiStatsOutput parses Antigravity CLI /usage Models & Quota panels', () => {
  const output = [
    '└ Models & Quota',
    '',
    '  Account: user@example.com',
    '',
    'GEMINI MODELS',
    '  Models within this group: Gemini 4 Neon, Gemini 4 Hydrogen, Orchestrator (Neon), Gemini 3.8 Flash',
    '',
    '  Weekly Limit Remaining',
    '    [███████████████████████████████████████░░░░░░░░░░░] 78.79%',
    'Refreshes in 165h 53m',
    '',
    '  Five Hour Limit Remaining',
    '[███████████████░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░] 30.07%',
    'Refreshes in 2h 53m',
    '',
    'CLAUDE AND GPT MODELS',
    '  Models within this group: Claude Opus 5.5, Claude Sonnet 5.5, GPT-OSS 120B',
    '',
    '  Weekly Limit Remaining',
    '[██████████████████████████████████████████████████] 100.00%',
    'Quota available',
    '',
    '  Five Hour Limit Remaining',
    '[██████████████████████████████████████████████████] 100.00%',
    'Quota available',
    '',
    'GEMINI 4 ARGON',
    '  For paid Pro plans, Argon quota is separate.',
    '',
    '  Gemini 4 Argon Weekly Limit',
    '[████████████████████████████████████████░░░░░░░░░░] 80.50%',
    'Refreshes in 48h 10m',
    '',
    '  ↑/↓ Scroll · pgup/pgdown Page · ctrl+end Bottom · ctrl+home Top · esc Close',
    '? for shortcutsauto · Gemini 4 Neon · high',
    '█░░░░░░░░░░] 79.58',
    '  83%',
    ' (Google AI Pro)',
  ].join('\r\n');

  const parsed = parseGeminiStatsOutput(output, NOW);
  assert.deepEqual(parsed, {
    fiveHour: {
      usedPct: 69.9,
      resetsAt: new Date(NOW.getTime() + (2 * 60 + 53) * 60_000).toISOString(),
    },
    weekly: {
      usedPct: 21.2,
      resetsAt: new Date(NOW.getTime() + (165 * 60 + 53) * 60_000).toISOString(),
    },
    modelWindow: 'weekly',
    fetchedAt: NOW.toISOString(),
    models: [
      {
        name: 'Claude & GPT',
        usedPct: 0,
        resetsAt: null,
      },
      {
        name: 'Gemini 4 Argon',
        usedPct: 19.5,
        resetsAt: new Date(NOW.getTime() + (48 * 60 + 10) * 60_000).toISOString(),
      },
    ],
  });
});

test('parseGeminiStatsOutput handles exhausted quotas and redraws in agy /usage output', () => {
  const output = [
    '└ Models & Quota',
    'GEMINI MODELS',
    '  Weekly Limit Remaining',
    '[████████████████████████████████████████░░░░░░░░░░] 80.00%',
    'Refreshes in 100h',
    '  Five Hour Limit Remaining',
    'Quota exhausted',
    'Refreshes in 45m',
    '└ Models & Quota',
    'GEMINI MODELS',
    '  Weekly Limit Remaining',
    '[███████████████████████████████████████░░░░░░░░░░░] 79.00%',
    'Refreshes in 99h 59m',
    '  Five Hour Limit Remaining',
    'Limit reached',
    'Refreshes in 44m',
  ].join('\n');

  const parsed = parseGeminiStatsOutput(output, NOW);
  assert.deepEqual(parsed, {
    fiveHour: {
      usedPct: 100,
      resetsAt: new Date(NOW.getTime() + 44 * 60_000).toISOString(),
    },
    weekly: {
      usedPct: 21,
      resetsAt: new Date(NOW.getTime() + (99 * 60 + 59) * 60_000).toISOString(),
    },
    modelWindow: 'weekly',
    fetchedAt: NOW.toISOString(),
    models: [],
  });
});

test('the retired Gemini CLI /stats table is no longer parsed', () => {
  // specs/gemini-agy.md E-2: agy has no `/stats model` screen, so that parser
  // was dead code; anything but the "Models & Quota" panel reads as nothing.
  const output = [
    '╭──────────────────────────────────────────────╮',
    '│ Model Usage              Reqs    Usage left  │',
    '│ gemini-2.5-pro           -      100.0%       │',
    '╰──────────────────────────────────────────────╯',
  ].join('\r\n');
  assert.equal(parseGeminiStatsOutput(output, NOW), null);
});

test('a redrawn Models & Quota panel keeps the latest frame', () => {
  // agy repaints the panel with cursor moves; the newest numbers win.
  const frame = (left: string, resets: string) => [
    '\x1b[1;1H── Models & Quota',
    '\x1b[2;1HGEMINI MODELS',
    '\x1b[3;1H  Weekly Limit Remaining',
    `\x1b[4;1H[████░░] ${left}`,
    `\x1b[5;1H${resets}`,
  ].join('');
  const output = `${frame('80.00%', 'Refreshes in 10h')}${frame('79.50%', 'Refreshes in 9h 59m')}`;

  const parsed = parseGeminiStatsOutput(output, NOW);
  assert.ok(parsed);
  assert.equal(parsed.weekly?.usedPct, 20.5);
  assert.equal(
    parsed.weekly?.resetsAt,
    new Date(NOW.getTime() + (9 * 60 + 59) * 60_000).toISOString(),
  );
});

test('parseGeminiStatsOutput ignores non-quota token/cache tables without reset or quota headers', () => {
  const output = [
    'Model              Reqs    Input    Output   Cache Hit',
    'gemini-2.5-pro        4     1200       300       45.2%',
  ].join('\n');

  assert.equal(parseGeminiStatsOutput(output, NOW), null);
});

function createFakePty() {
  let dataListener: ((chunk: string) => void) | null = null;
  let exitListener: ((event: { exitCode: number }) => void) | null = null;
  const writes: string[] = [];
  let killed = false;

  const fakePty = {
    write(data: string) {
      writes.push(data);
    },
    kill() {
      killed = true;
    },
    onData(callback: (chunk: string) => void) {
      dataListener = callback;
      return { dispose() {} };
    },
    onExit(callback: (event: { exitCode: number }) => void) {
      exitListener = callback;
      return { dispose() {} };
    },
  } as unknown as IPty;

  return {
    fakePty,
    writes,
    get killed() { return killed; },
    emitData(chunk: string) { dataListener?.(chunk); },
    emitExit(exitCode = 0) { exitListener?.({ exitCode }); },
  };
}

test('probeGeminiPlanUsage skips PTY spawn when uninstalled, unauthenticated, or on API key/Vertex auth', async () => {
  let spawned = 0;
  const spawnPty = (() => { spawned += 1; return createFakePty().fakePty; }) as unknown as typeof import('node-pty').spawn;

  assert.equal(await probeGeminiPlanUsage({
    getAuthStatus: async () => ({ installed: false, provider: 'gemini', authenticated: false, email: null, method: null }),
    spawnPty,
  }), null);

  assert.equal(await probeGeminiPlanUsage({
    getAuthStatus: async () => ({ installed: true, provider: 'gemini', authenticated: false, email: null, method: null }),
    spawnPty,
  }), null);

  assert.equal(await probeGeminiPlanUsage({
    getAuthStatus: async () => ({ installed: true, provider: 'gemini', authenticated: true, email: 'API Key Auth', method: 'api_key' }),
    spawnPty,
  }), 'no-plan');

  assert.equal(await probeGeminiPlanUsage({
    getAuthStatus: async () => ({ installed: true, provider: 'gemini', authenticated: true, email: 'Vertex AI Auth', method: 'vertex_ai' }),
    spawnPty,
  }), 'no-plan');

  assert.equal(spawned, 0);
});

test('probeGeminiPlanUsage spawns official agy PTY, sends /usage, parses Models & Quota and kills PTY', async () => {
  const fake = createFakePty();
  const spawnCalls: Array<{ file: string; args: string[]; rows?: number; env?: Record<string, string> }> = [];

  const spawnPty = ((file: string, args: string[], options: { rows?: number; env?: Record<string, string> }) => {
    spawnCalls.push({ file, args, rows: options.rows, env: options.env });
    setTimeout(() => {
      fake.emitData('Antigravity CLI 1.5.14\n>\n? for shortcuts\n');
    }, 5);
    setTimeout(() => {
      fake.emitData([
        '└ Models & Quota',
        'GEMINI MODELS',
        '  Weekly Limit Remaining',
        '[████████████████████████████████████████░░░░░░░░░░] 80.00%',
        'Refreshes in 120h 15m',
        '  Five Hour Limit Remaining',
        '[█████████████████████████░░░░░░░░░░░░░░░░░░░░░░░░░] 50.00%',
        'Refreshes in 2h 30m',
        'GEMINI 4 ARGON',
        '  Gemini 4 Argon Weekly Limit',
        '[██████████████████████████████████████████████████] 100.00%',
        'Quota available',
      ].join('\n'));
    }, 20);
    return fake.fakePty;
  }) as unknown as typeof import('node-pty').spawn;

  const result = await probeGeminiPlanUsage({
    getAuthStatus: async () => ({ installed: true, provider: 'gemini', authenticated: true, email: 'Antigravity Account', method: 'agy_cli' }),
    spawnPty,
    now: () => NOW,
    cliPath: '/Users/tester/.local/bin/agy',
    platform: 'darwin',
    settleMs: 15,
    timeoutMs: 1_000,
  });

  assert.ok(result && result !== 'no-plan');
  assert.equal(result.modelWindow, 'weekly');
  assert.equal(result.fiveHour?.usedPct, 50);
  assert.equal(result.weekly?.usedPct, 20);
  assert.equal(result.models.length, 1);
  assert.equal(result.models[0].name, 'Gemini 4 Argon');
  assert.equal(result.models[0].usedPct, 0);
  assert.equal(spawnCalls[0]?.file, '/Users/tester/.local/bin/agy');
  assert.deepEqual(spawnCalls[0]?.args, []);
  assert.equal(spawnCalls[0]?.rows, 80);
  // naru (specs/gemini-agy.md E-2): the old `GEMINI_CLI_*` variables are gone —
  // agy does not read them. What the probe still needs is agy's TUI, so `CI`
  // must be unset and colours off.
  assert.equal(spawnCalls[0]?.env?.CI, undefined);
  assert.equal(spawnCalls[0]?.env?.TERM, 'xterm-256color');
  assert.equal(spawnCalls[0]?.env?.NO_COLOR, '1');
  assert.ok(fake.writes.includes('/usage\r'));
  assert.ok(fake.writes.includes('/quit\r'));
  assert.equal(fake.killed, true);
});

test('probeGeminiPlanUsage sends a second Enter if autocomplete consumes the first one', async () => {
  const fake = createFakePty();

  const spawnPty = (() => {
    setTimeout(() => fake.emitData('> Type your message\n'), 5);
    // Emit table only after the retry Enter arrives
    const check = setInterval(() => {
      if (fake.writes.includes('\r')) {
        clearInterval(check);
        fake.emitData('── Models & Quota\nGEMINI MODELS\n  Weekly Limit Remaining\n[████] 88.00%\nRefreshes in 12h\n');
      }
    }, 5);
    return fake.fakePty;
  }) as unknown as typeof import('node-pty').spawn;

  const result = await probeGeminiPlanUsage({
    getAuthStatus: async () => ({ installed: true, provider: 'gemini', authenticated: true, email: 'user@example.com', method: 'credentials_file' }),
    spawnPty,
    now: () => NOW,
    autocompleteRetryMs: 20,
    settleMs: 15,
    timeoutMs: 1_000,
  });

  assert.ok(result && result !== 'no-plan');
  assert.equal(result.weekly?.usedPct, 12);
  assert.equal(fake.killed, true);
});

test('probeOnRead=false never spawns on get() and refreshes only via refreshInBackground() after a turn', async () => {
  let clock = NOW.getTime();
  let probes = 0;
  let finishProbe: () => void = () => {};
  const makeUsage = (usedPct: number): PlanUsage => ({
    fiveHour: null,
    weekly: null,
    modelWindow: 'daily',
    models: [{ name: 'gemini-2.5-pro', usedPct, resetsAt: null }],
    fetchedAt: new Date(clock).toISOString(),
  });
  let saved: PlanUsageState | null = null;
  const service = createPlanUsageService({
    store: { load: () => saved, save: (next) => { saved = next; } },
    now: () => new Date(clock),
    staleMs: 5 * 60_000,
    minProbeIntervalMs: 2 * 60_000,
    probeOnRead: false,
    normalize: (value) => (value && typeof value === 'object' ? value as PlanUsage : null),
    probe: () => {
      probes += 1;
      const count = probes;
      return new Promise((resolve) => {
        finishProbe = () => resolve(makeUsage(count * 10));
      });
    },
  });

  // Reading before any turn must not spawn a PTY probe.
  assert.deepEqual(await service.get(), { available: false, usage: null, reason: 'unknown' });
  assert.equal(probes, 0);

  // Turn completes -> starts background probe; afterTurn read awaits the in-flight probe.
  void service.refreshInBackground();
  assert.equal(probes, 1);
  const afterTurnRead = service.get({ waitForInFlight: true });
  finishProbe();
  const first = await afterTurnRead;
  assert.equal(first.available && first.usage.models[0].usedPct, 10);

  // Reading again even after staleMs must not trigger automatic polling.
  clock += 10 * 60_000;
  const cached = await service.get();
  assert.equal(cached.available && cached.usage.models[0].usedPct, 10);
  assert.equal(probes, 1);

  // Another turn after minProbeIntervalMs refreshes once.
  void service.refreshInBackground();
  assert.equal(probes, 2);
  const nextRead = service.get({ waitForInFlight: true });
  finishProbe();
  const updated = await nextRead;
  assert.equal(updated.available && updated.usage.models[0].usedPct, 20);
});

test('createPlanUsageRouter routes default/claude, gemini, unknown providers, and forwards afterTurn', async () => {
  const claudeUsage: PlanUsageState = {
    available: true,
    usage: { fiveHour: { usedPct: 15, resetsAt: null }, weekly: null, models: [], fetchedAt: NOW.toISOString() },
  };
  const geminiUsage: PlanUsageState = {
    available: true,
    usage: {
      fiveHour: null,
      weekly: null,
      modelWindow: 'daily',
      models: [{ name: 'gemini-2.5-pro', usedPct: 5, resetsAt: null }],
      fetchedAt: NOW.toISOString(),
    },
  };
  const receivedWaitFlags: Array<boolean | undefined> = [];

  const router = createPlanUsageRouter(
    { get: async () => claudeUsage } as ReturnType<typeof createPlanUsageService>,
    {
      gemini: {
        get: async (opts?: { waitForInFlight?: boolean }) => {
          receivedWaitFlags.push(opts?.waitForInFlight);
          return geminiUsage;
        },
      } as ReturnType<typeof createPlanUsageService>,
    },
  );

  const layer = router.stack.find((entry) => entry.route?.path === '/');
  assert.ok(layer?.route);
  const handler = layer.route.stack[0].handle;

  const invoke = async (query: Record<string, string>) => {
    let payload: unknown = null;
    await handler(
      { query } as never,
      { json: (body: unknown) => { payload = body; } } as never,
      (err?: unknown) => { if (err) throw err; },
    );
    return payload;
  };

  assert.deepEqual(await invoke({}), claudeUsage);
  assert.deepEqual(await invoke({ provider: 'claude' }), claudeUsage);
  assert.deepEqual(await invoke({ provider: 'gemini' }), geminiUsage);
  assert.deepEqual(await invoke({ provider: 'gemini', afterTurn: '1' }), geminiUsage);
  assert.deepEqual(receivedWaitFlags, [false, true]);
  assert.deepEqual(await invoke({ provider: 'codex' }), { available: false, usage: null, reason: 'unknown' });
});

test('parseGeminiUsageJsonOutput parses agy usage --json and drops epoch-zero reset times', () => {
  const payload = JSON.stringify({
    conversation_id: '',
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              {
                id: 'gemini-weekly',
                name: 'Weekly Limit Remaining',
                window: 'weekly',
                remaining_fraction: 0.985258,
                reset_time: '2026-12-10T12:10:02Z',
              },
              {
                id: 'gemini-5h',
                name: 'Five Hour Limit Remaining',
                window: '5h',
                remaining_fraction: 0.941998,
                reset_time: '2026-12-03T17:10:02Z',
              },
            ],
          },
          {
            name: 'Claude and GPT models',
            buckets: [
              {
                id: '3p-weekly',
                name: 'Weekly Limit Remaining',
                window: 'weekly',
                remaining_fraction: 1,
                reset_time: '1970-01-01T00:00:00Z',
              },
              {
                id: '3p-5h',
                name: 'Five Hour Limit Remaining',
                window: '5h',
                remaining_fraction: 1,
                reset_time: '1970-01-01T00:00:00Z',
              },
            ],
          },
        ],
      },
    },
  });

  assert.deepEqual(parseGeminiUsageJsonOutput(payload, NOW), {
    fiveHour: { usedPct: 5.8, resetsAt: '2026-12-03T17:10:02.000Z' },
    weekly: { usedPct: 1.5, resetsAt: '2026-12-10T12:10:02.000Z' },
    models: [{ name: 'Claude & GPT', usedPct: 0, resetsAt: null }],
    modelWindow: 'weekly',
    fetchedAt: NOW.toISOString(),
  });
});

test('probeGeminiPlanUsage prefers agy usage --json and falls back to PTY when unavailable', async () => {
  let ptySpawns = 0;
  const fake = createFakePty();
  const spawnPty = (() => {
    ptySpawns += 1;
    setTimeout(() => fake.emitData('> ? for shortcuts\n'), 5);
    setTimeout(() => fake.emitData('└ Models & Quota\nGEMINI MODELS\n  Five Hour Limit Remaining\n[████] 40.00%\nRefreshes in 1h\n'), 15);
    return fake.fakePty;
  }) as unknown as typeof import('node-pty').spawn;

  const auth = async () => ({
    installed: true,
    provider: 'gemini' as const,
    authenticated: true,
    email: 'user@example.com',
    method: 'agy_cli',
  });

  const jsonResult = await probeGeminiPlanUsage({
    getAuthStatus: auth,
    now: () => NOW,
    runUsageCommand: async () => JSON.stringify({
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                { id: 'gemini-5h', window: '5h', remaining_fraction: 0.75, reset_time: '2026-11-22T04:00:00Z' },
              ],
            },
          ],
        },
      },
    }),
    spawnPty,
  });

  assert.ok(jsonResult && jsonResult !== 'no-plan');
  assert.equal(jsonResult.fiveHour?.usedPct, 25);
  assert.equal(ptySpawns, 0, 'JSON subcommand avoids spawning a PTY');

  const fallbackResult = await probeGeminiPlanUsage({
    getAuthStatus: auth,
    now: () => NOW,
    runUsageCommand: async () => null,
    spawnPty,
    settleMs: 15,
    timeoutMs: 1_000,
  });

  assert.ok(fallbackResult && fallbackResult !== 'no-plan');
  assert.equal(fallbackResult.fiveHour?.usedPct, 60);
  assert.equal(ptySpawns, 1, 'falls back to PTY when JSON command fails');
});
