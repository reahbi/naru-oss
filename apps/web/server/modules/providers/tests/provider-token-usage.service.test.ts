import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import Database from 'better-sqlite3';

import {
  agyAutoCompactField,
  createProviderTokenUsageService,
  rememberGeminiContextWindow,
  summarizeClaudeTokenUsage,
} from '@/modules/providers/services/provider-token-usage.service.js';
import {
  recordAutoCompactOverrideFromTurn,
  resetAutoCompactLimitCache,
} from '@/modules/providers/services/auto-compact-limit.js';
import { AppError } from '@/shared/utils.js';

function createSessionRow(overrides: Record<string, unknown> = {}) {
  return {
    session_id: 'app-session',
    provider: 'claude',
    provider_session_id: 'provider-session',
    project_path: null,
    jsonl_path: null,
    custom_name: null,
    name_source: null,
    model: null,
    effort: null,
    forked_from_session_id: null,
    isArchived: 0,
    is_draft: 0,
    subagent_parent_session_id: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

test('token usage lookup requires only the app-facing session id for Claude', async () => {
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'provider-token-usage-claude-'));
  const sessionFilePath = path.join(tempDirectory, 'provider-session.jsonl');

  try {
    await writeFile(sessionFilePath, [
      JSON.stringify({
        type: 'assistant',
        message: {
          usage: {
            input_tokens: 100,
            cache_read_input_tokens: 20,
            cache_creation_input_tokens: 5,
            output_tokens: 30,
          },
        },
      }),
      '{incomplete',
    ].join('\n'));

    const service = createProviderTokenUsageService({
      getSessionById: () => createSessionRow({ jsonl_path: sessionFilePath }),
      getClaudeContextWindow: () => '180000',
    });

    assert.deepEqual(await service.getSessionTokenUsage('app-session'), {
      used: 155,
      total: 180_000,
      // Claude Code keeps 33K free below the window before it compacts.
      autoCompactAt: 147_000,
      inputTokens: 125,
      outputTokens: 30,
      cacheReadTokens: 20,
      cacheCreationTokens: 5,
      cacheTokens: 25,
      breakdown: { input: 125, output: 30 },
    });
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
});

test('Codex token usage uses the latest token_count snapshot', async () => {
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'provider-token-usage-codex-'));
  const sessionFilePath = path.join(tempDirectory, 'rollout-provider-session.jsonl');

  try {
    await writeFile(sessionFilePath, [
      JSON.stringify({
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: { input_tokens: 10, output_tokens: 4, total_tokens: 14 },
            model_context_window: 100_000,
          },
        },
      }),
      JSON.stringify({
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: { input_tokens: 40, output_tokens: 9, total_tokens: 49 },
            model_context_window: 250_000,
          },
        },
      }),
    ].join('\n'));

    const service = createProviderTokenUsageService({
      getSessionById: () => createSessionRow({
        provider: 'codex',
        jsonl_path: sessionFilePath,
      }),
      getHomeDirectory: () => tempDirectory,
    });

    assert.deepEqual(await service.getSessionTokenUsage('app-session'), {
      used: 49,
      total: 250_000,
      // 250K is the window less Codex's 5% headroom (263,158); it compacts at 90% of that.
      autoCompactAt: 236_842,
      inputTokens: 40,
      outputTokens: 9,
      breakdown: { input: 40, output: 9 },
    });
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
});

test('OpenCode token usage resolves its provider-native id from the session row', async () => {
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'provider-token-usage-opencode-'));
  const databasePath = path.join(tempDirectory, 'opencode.db');
  const database = new Database(databasePath);

  try {
    database.exec(`
      CREATE TABLE session (
        id TEXT PRIMARY KEY,
        tokens_input INTEGER,
        tokens_output INTEGER,
        tokens_reasoning INTEGER,
        tokens_cache_read INTEGER,
        tokens_cache_write INTEGER
      )
    `);
    database.prepare(`
      INSERT INTO session (
        id,
        tokens_input,
        tokens_output,
        tokens_reasoning,
        tokens_cache_read,
        tokens_cache_write
      ) VALUES (?, ?, ?, ?, ?, ?)
    `).run('provider-session', 12, 7, 3, 5, 2);
  } finally {
    database.close();
  }

  try {
    const service = createProviderTokenUsageService({
      getSessionById: () => createSessionRow({ provider: 'opencode' }),
      getOpenCodeDatabasePath: () => databasePath,
    });

    assert.deepEqual(await service.getSessionTokenUsage('app-session'), {
      used: 29,
      inputTokens: 17,
      outputTokens: 7,
      breakdown: { input: 17, output: 7 },
    });
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
});

test('Cursor returns an explicit unsupported token usage result', async () => {
  const service = createProviderTokenUsageService({
    getSessionById: () => createSessionRow({ provider: 'cursor' }),
  });

  const result = await service.getSessionTokenUsage('app-session');

  assert.equal(result.unsupported, true);
  assert.equal(result.used, 0);
  assert.equal(result.total, 0);
});

test('token usage reports SESSION_NOT_FOUND for an unknown app session id', async () => {
  const service = createProviderTokenUsageService({ getSessionById: () => null });

  await assert.rejects(
    () => service.getSessionTokenUsage('missing-session'),
    (error: unknown) => (
      error instanceof AppError
      && error.code === 'SESSION_NOT_FOUND'
      && error.statusCode === 404
    ),
  );
});

test('the Claude summarizer reads the newest assistant turn, not the whole conversation', () => {
  const entries = [
    { type: 'assistant', message: { usage: { input_tokens: 5, cache_read_input_tokens: 1000, output_tokens: 50 } } },
    { type: 'user', message: { role: 'user', content: 'next' } },
    // The newest turn's prompt is the whole context, so its cache_read already
    // includes everything before it. Summing turns would double-count.
    { type: 'assistant', message: { usage: { input_tokens: 3, cache_read_input_tokens: 4000, cache_creation_input_tokens: 100, output_tokens: 80 } } },
  ];

  assert.deepEqual(summarizeClaudeTokenUsage(entries, '200000'), {
    used: 4183,
    total: 200_000,
    autoCompactAt: 167_000,
    inputTokens: 4103,
    outputTokens: 80,
    cacheReadTokens: 4000,
    cacheCreationTokens: 100,
    cacheTokens: 4100,
    breakdown: { input: 4103, output: 80 },
  });
});

test('the Claude summarizer skips synthetic rows that carry an all-zero usage block', () => {
  // Interrupts, API errors and "No response requested." are written as
  // assistant rows with a fully zeroed usage block. Reading one as the newest
  // turn dropped the composer counter to 0 until the next turn pushed it back.
  const entries = [
    { type: 'assistant', message: { usage: { input_tokens: 3, cache_read_input_tokens: 4000, output_tokens: 80 } } },
    {
      type: 'assistant',
      message: {
        model: '<synthetic>',
        usage: {
          input_tokens: 0,
          output_tokens: 0,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      },
    },
  ];

  assert.equal(summarizeClaudeTokenUsage(entries, '200000').used, 4083);
});

test('the Claude summarizer skips a subagent sidechain turn', () => {
  // A sidechain turn reports the subagent's own context window. Reading it
  // made the counter drop to the subagent's number mid-run.
  const entries = [
    { type: 'assistant', message: { usage: { input_tokens: 3, cache_read_input_tokens: 4000, output_tokens: 80 } } },
    {
      type: 'assistant',
      isSidechain: true,
      message: { usage: { input_tokens: 10, cache_read_input_tokens: 900, output_tokens: 5 } },
    },
  ];

  assert.equal(summarizeClaudeTokenUsage(entries, '200000').used, 4083);
});

test('the Claude summarizer reports zero for a transcript with no assistant turn yet', () => {
  const usage = summarizeClaudeTokenUsage([{ type: 'user', message: { role: 'user', content: 'hi' } }], '200000');

  assert.equal(usage.used, 0);
  assert.equal(usage.total, 200_000);
});

/** Padding rows large enough to push earlier rows out of the 4MB tail window. */
function paddingLines(totalBytes: number): string {
  const line = JSON.stringify({ type: 'attachment', filler: 'x'.repeat(4096) });
  return Array.from({ length: Math.ceil(totalBytes / line.length) }, () => line).join('\n');
}

test('Claude token usage reads only the tail of a large transcript', async () => {
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'provider-token-usage-claude-tail-'));
  const sessionFilePath = path.join(tempDirectory, 'provider-session.jsonl');

  try {
    await writeFile(sessionFilePath, [
      paddingLines(5 * 1024 * 1024),
      JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: 7, output_tokens: 2 } } }),
    ].join('\n'));

    const service = createProviderTokenUsageService({
      getSessionById: () => createSessionRow({ jsonl_path: sessionFilePath }),
      getClaudeContextWindow: () => '180000',
      // Reading the whole file here would defeat the tail read; fail loudly.
      readTextFile: () => { throw new Error('full read must not happen when the tail has usage'); },
    });

    const usage = await service.getSessionTokenUsage('app-session');
    assert.equal(usage.inputTokens, 7);
    assert.equal(usage.outputTokens, 2);
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
});

test('Claude token usage falls back to the whole file when the tail has no usage row', async () => {
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'provider-token-usage-claude-fallback-'));
  const sessionFilePath = path.join(tempDirectory, 'provider-session.jsonl');

  try {
    await writeFile(sessionFilePath, [
      JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: 11, output_tokens: 3 } } }),
      paddingLines(5 * 1024 * 1024),
    ].join('\n'));

    const service = createProviderTokenUsageService({
      getSessionById: () => createSessionRow({ jsonl_path: sessionFilePath }),
      getClaudeContextWindow: () => '180000',
    });

    const usage = await service.getSessionTokenUsage('app-session');
    assert.equal(usage.inputTokens, 11);
    assert.equal(usage.outputTokens, 3);
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
});

test('Codex token usage reads the context now, not the bill, and its configured compaction limit', async () => {
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'provider-token-usage-codex-last-'));
  const sessionFilePath = path.join(tempDirectory, 'rollout-provider-session.jsonl');

  try {
    await mkdir(path.join(tempDirectory, '.codex'), { recursive: true });
    await writeFile(path.join(tempDirectory, '.codex', 'config.toml'), 'model_auto_compact_token_limit = 800_000\n');
    await writeFile(path.join(tempDirectory, '.codex', 'models_cache.json'), JSON.stringify({
      models: [{ slug: 'gpt-test', context_window: 272_000, max_context_window: 872_000, effective_context_window_percent: 95 }],
    }));
    await writeFile(sessionFilePath, [
      JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-test' } }),
      JSON.stringify({
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            // A long session's bill dwarfs what the context holds now.
            total_token_usage: { input_tokens: 900_000, output_tokens: 9_000, total_tokens: 909_000 },
            last_token_usage: { input_tokens: 120_000, output_tokens: 500, total_tokens: 120_500 },
            model_context_window: 828_400,
          },
        },
      }),
    ].join('\n'));

    const service = createProviderTokenUsageService({
      getSessionById: () => createSessionRow({ provider: 'codex', jsonl_path: sessionFilePath }),
      getHomeDirectory: () => tempDirectory,
    });

    const usage = await service.getSessionTokenUsage('app-session');
    assert.equal(usage.used, 120_500);
    assert.equal(usage.total, 828_400);
    // 828,400 is 95% of 872,000; 90% of that (784,800) is below the configured 800K.
    assert.equal(usage.autoCompactAt, 784_800);
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
});

test('Codex token usage reads only the tail of a large rollout', async () => {
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'provider-token-usage-codex-tail-'));
  const sessionFilePath = path.join(tempDirectory, 'rollout-provider-session.jsonl');

  try {
    await writeFile(sessionFilePath, [
      paddingLines(5 * 1024 * 1024),
      JSON.stringify({
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: { input_tokens: 21, output_tokens: 8, total_tokens: 29 },
            model_context_window: 150_000,
          },
        },
      }),
    ].join('\n'));

    const service = createProviderTokenUsageService({
      getSessionById: () => createSessionRow({ provider: 'codex', jsonl_path: sessionFilePath }),
      readTextFile: () => { throw new Error('full read must not happen when the tail has usage'); },
      getHomeDirectory: () => tempDirectory,
    });

    assert.deepEqual(await service.getSessionTokenUsage('app-session'), {
      used: 29,
      total: 150_000,
      autoCompactAt: 142_105,
      inputTokens: 21,
      outputTokens: 8,
      breakdown: { input: 21, output: 8 },
    });
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
});

test('Codex token usage falls back to the whole file when the tail has no token_count row', async () => {
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'provider-token-usage-codex-fallback-'));
  const sessionFilePath = path.join(tempDirectory, 'rollout-provider-session.jsonl');

  try {
    await writeFile(sessionFilePath, [
      JSON.stringify({
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: { total_token_usage: { input_tokens: 5, output_tokens: 1, total_tokens: 6 } },
        },
      }),
      paddingLines(5 * 1024 * 1024),
    ].join('\n'));

    const service = createProviderTokenUsageService({
      getSessionById: () => createSessionRow({ provider: 'codex', jsonl_path: sessionFilePath }),
    });

    const usage = await service.getSessionTokenUsage('app-session');
    assert.equal(usage.used, 6);
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
});

test('Gemini token usage reads latest agy PLANNER_RESPONSE top-level tokens and skips zero/non-planner rows', async () => {
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'provider-token-usage-gemini-agy-'));
  const sessionFilePath = path.join(tempDirectory, 'transcript.jsonl');

  try {
    await writeFile(sessionFilePath, [
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        model: 'gemini-4-neon-high',
        input_tokens: 26_459,
        cache_read_tokens: 0,
        output_tokens: 672,
      }),
      JSON.stringify({
        step_index: 5,
        type: 'PLANNER_RESPONSE',
        model: 'gemini-4-neon-high',
        input_tokens: 5_139,
        cache_read_tokens: 487_935,
        output_tokens: 701,
      }),
      JSON.stringify({
        step_index: 6,
        type: 'GENERIC',
        source: 'MODEL',
        content: 'tool output',
      }),
      JSON.stringify({
        step_index: 7,
        type: 'PLANNER_RESPONSE',
        model: 'gemini-4-neon-high',
        input_tokens: 0,
        cache_read_tokens: 0,
        output_tokens: 0,
      }),
    ].join('\n'));

    const service = createProviderTokenUsageService({
      getSessionById: () => createSessionRow({
        provider: 'gemini',
        provider_session_id: 'agy-conv-1',
        model: 'gemini-4-neon',
        jsonl_path: sessionFilePath,
      }),
    });

    assert.deepEqual(await service.getSessionTokenUsage('app-session'), {
      used: 493_775,
      total: 1_000_000,
      autoCompactAt: 512_000,
      autoCompactEstimated: true,
      inputTokens: 493_074,
      outputTokens: 701,
      cacheReadTokens: 487_935,
      cacheTokens: 487_935,
      breakdown: { input: 493_074, output: 701 },
    });
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
});

test('Gemini token usage prefers remembered ACP context window and falls back to agy transcript path when jsonl_path is null', async () => {
  const tempHome = await mkdtemp(path.join(tmpdir(), 'provider-token-usage-gemini-home-'));
  const providerSessionId = 'agy-conv-remembered-window';
  const logsDir = path.join(tempHome, '.gemini', 'antigravity-cli', 'brain', providerSessionId, '.system_generated', 'logs');
  const sessionFilePath = path.join(logsDir, 'transcript.jsonl');

  try {
    const { mkdir } = await import('node:fs/promises');
    await mkdir(logsDir, { recursive: true });
    await writeFile(sessionFilePath, [
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        model: 'gemini-4-neon-high',
        input_tokens: 1_200,
        cache_read_tokens: 20_000,
        output_tokens: 300,
      }),
    ].join('\n'));

    rememberGeminiContextWindow(providerSessionId, 1_048_576);

    const service = createProviderTokenUsageService({
      getHomeDirectory: () => tempHome,
      getSessionById: () => createSessionRow({
        provider: 'gemini',
        provider_session_id: providerSessionId,
        model: 'gemini-4-neon',
        jsonl_path: null,
      }),
    });

    assert.deepEqual(await service.getSessionTokenUsage('app-session'), {
      used: 21_500,
      total: 1_048_576,
      autoCompactAt: 512_000,
      autoCompactEstimated: true,
      inputTokens: 21_200,
      outputTokens: 300,
      cacheReadTokens: 20_000,
      cacheTokens: 20_000,
      breakdown: { input: 21_200, output: 300 },
    });
  } finally {
    await rm(tempHome, { recursive: true, force: true });
  }
});

test('Gemini token usage keeps legacy tokens/stats compatibility and uses model fallback window', async () => {
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'provider-token-usage-gemini-legacy-'));
  const sessionFilePath = path.join(tempDirectory, 'transcript.jsonl');

  try {
    await writeFile(sessionFilePath, [
      JSON.stringify({
        model: 'claude-opus-5-5-high',
        tokens: { input: 10_000, output: 500 },
      }),
    ].join('\n'));

    const service = createProviderTokenUsageService({
      getSessionById: () => createSessionRow({
        provider: 'gemini',
        provider_session_id: 'agy-conv-legacy-claude',
        model: 'claude-opus-5-5',
        jsonl_path: sessionFilePath,
      }),
    });

    assert.deepEqual(await service.getSessionTokenUsage('app-session'), {
      used: 10_500,
      total: 200_000,
      autoCompactAt: 200_000,
      autoCompactEstimated: true,
      inputTokens: 10_000,
      outputTokens: 500,
      breakdown: { input: 10_000, output: 500 },
    });
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
});

test('Gemini token usage falls back to the whole file when the tail has no usage row', async () => {
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'provider-token-usage-gemini-fallback-'));
  const sessionFilePath = path.join(tempDirectory, 'transcript.jsonl');

  try {
    await writeFile(sessionFilePath, [
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        model: 'gemini-4-neon-high',
        input_tokens: 400,
        cache_read_tokens: 600,
        output_tokens: 50,
      }),
      paddingLines(5 * 1024 * 1024),
    ].join('\n'));

    const service = createProviderTokenUsageService({
      getSessionById: () => createSessionRow({
        provider: 'gemini',
        provider_session_id: 'agy-conv-fallback',
        jsonl_path: sessionFilePath,
      }),
    });

    const usage = await service.getSessionTokenUsage('app-session');
    assert.equal(usage.used, 1_050);
    assert.equal(usage.total, 1_000_000);
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
});

test('Gemini auto-compact field uses the user override (clamped at 75%) and falls back to the ~512K estimate when cleared', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'provider-token-usage-gemini-override-'));
  const previous = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  try {
    resetAutoCompactLimitCache();
    assert.deepEqual(agyAutoCompactField(1_048_576, 'gemini-4-neon', {}), {
      autoCompactAt: 512_000,
      autoCompactEstimated: true,
    });

    recordAutoCompactOverrideFromTurn('gemini', { model: 'gemini-4-neon', autoCompactAt: 300_000 });
    assert.deepEqual(agyAutoCompactField(1_048_576, 'gemini-4-neon', {}), { autoCompactAt: 300_000 });
    assert.deepEqual(agyAutoCompactField(1_048_576, 'gemini-4-neon-high', {}), { autoCompactAt: 300_000 });

    recordAutoCompactOverrideFromTurn('gemini', { model: 'gemini-4-neon', autoCompactAt: 950_000 });
    assert.deepEqual(agyAutoCompactField(1_048_576, 'gemini-4-neon', {}), { autoCompactAt: 786_432 });

    recordAutoCompactOverrideFromTurn('gemini', { model: 'gemini-4-neon', autoCompactAt: 0 });
    assert.deepEqual(agyAutoCompactField(1_048_576, 'gemini-4-neon', {}), {
      autoCompactAt: 512_000,
      autoCompactEstimated: true,
    });
  } finally {
    if (previous === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previous;
    resetAutoCompactLimitCache();
    await rm(dir, { recursive: true, force: true });
  }
});
