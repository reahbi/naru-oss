import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  agyAcpAutoCompactAt,
  agyAutoCompactLimit,
  applyClaudeAutoCompactOverride,
  claudeAutoCompactThreshold,
  claudeAutoCompactWindowFor,
  getAutoCompactOverride,
  recordAutoCompactOverrideFromTurn,
  withAgyAutoCompactOverride,
  claudeContextWindowFromModel,
  codexAutoCompactLimit,
  resetAutoCompactLimitCache,
} from '@/modules/providers/services/auto-compact-limit.js';

test('Claude compacts 33K below its window, as get_context_usage reported for a 1M window', () => {
  assert.equal(claudeAutoCompactThreshold(1_000_000, {}), 967_000);
  assert.equal(claudeAutoCompactThreshold(200_000, {}), 167_000);
});

test('Claude honours the compaction env the CLI reads', () => {
  assert.equal(claudeAutoCompactThreshold(1_000_000, { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '700000' }), 667_000);
  assert.equal(claudeAutoCompactThreshold(200_000, { CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: '50' }), 90_000);
  assert.equal(claudeAutoCompactThreshold(200_000, { DISABLE_AUTO_COMPACT: '1' }), 200_000);
});

test('agy states a compaction point only through its override, clamped at 75% of the window', () => {
  assert.deepEqual(agyAutoCompactLimit(1_048_576, {}), { limit: 1_048_576, known: false });
  assert.deepEqual(agyAutoCompactLimit(1_048_576, { AGY_CLI_AUTO_COMPACT_OVERRIDE: '700000' }), { limit: 700_000, known: true });
  // Clamped at 75% of 1,048,576 (786,432), matching agy 1.6.1.
  assert.deepEqual(agyAutoCompactLimit(1_048_576, { AGY_CLI_AUTO_COMPACT_OVERRIDE: '800K' }), { limit: 786_432, known: true });
  assert.deepEqual(agyAutoCompactLimit(1_000_000, { AGY_CLI_AUTO_COMPACT_OVERRIDE: '0.5M' }), { limit: 500_000, known: true });
  assert.deepEqual(agyAutoCompactLimit(1_000_000, { AGY_CLI_AUTO_COMPACT_OVERRIDE: '80%' }), { limit: 750_000, known: true });
  assert.deepEqual(agyAutoCompactLimit(200_000, { AGY_CLI_AUTO_COMPACT_OVERRIDE: '800K' }), { limit: 150_000, known: true });
  assert.deepEqual(agyAutoCompactLimit(200_000, { AGY_CLI_AUTO_COMPACT_OVERRIDE: 'soon' }), { limit: 200_000, known: false });
});

test('Codex compacts at the lower of its configured limit and 90% of the resolved window', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'auto-compact-codex-'));
  try {
    resetAutoCompactLimitCache();
    const env = { CODEX_HOME: home };
    // No config, no catalog: 90% of the window worked back from the reported one.
    assert.equal(codexAutoCompactLimit('gpt-x', 258_400, env), 244_800);

    await writeFile(path.join(home, 'models_cache.json'), JSON.stringify({
      models: [{ slug: 'gpt-x', context_window: 272_000, max_context_window: 872_000, auto_compact_token_limit: 200_000, effective_context_window_percent: 95 }],
    }));
    resetAutoCompactLimitCache();
    // The catalog's own limit is lower than 90%.
    assert.equal(codexAutoCompactLimit('gpt-x', 258_400, env), 200_000);
    // Before any turn reported a window, the catalog's window stands in.
    assert.equal(codexAutoCompactLimit('gpt-x', null, env), 200_000);

    await mkdir(home, { recursive: true });
    await writeFile(path.join(home, 'config.toml'), [
      'profile = "big"',
      'model_auto_compact_token_limit = 100_000',
      '[profiles.big]',
      'model_context_window = 1_050_000',
      'model_auto_compact_token_limit = 800_000',
    ].join('\n'));
    resetAutoCompactLimitCache();
    // The active profile wins; the window is clamped to the catalog max (872K) and 90% of it is 784,800.
    assert.equal(codexAutoCompactLimit('gpt-x', null, env), 784_800);
    assert.equal(codexAutoCompactLimit('gpt-x', 828_400, env), 784_800);
  } finally {
    resetAutoCompactLimitCache();
    await rm(home, { recursive: true, force: true });
  }
});

test('a Claude session window is guessed from its model id until a turn reports one', () => {
  assert.equal(claudeContextWindowFromModel('opus[1m]'), 1_000_000);
  assert.equal(claudeContextWindowFromModel('claude-sonnet-4-5[1m]'), 1_000_000);
  assert.equal(claudeContextWindowFromModel('haiku'), 1_000_000);
  assert.equal(claudeContextWindowFromModel('claude-opus-5-5'), 1_000_000);
  assert.equal(claudeContextWindowFromModel('claude-sonnet-4-5'), undefined);
  assert.equal(claudeContextWindowFromModel('default'), undefined);
  assert.equal(claudeContextWindowFromModel(null), undefined);
});

test('the compaction point picked on screen is kept per AI and model, and reaches each AI its own way', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'auto-compact-override-'));
  const previous = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  try {
    resetAutoCompactLimitCache();
    // A turn carries the pick with its model; other AIs and models are untouched.
    recordAutoCompactOverrideFromTurn('claude', { model: 'opus[1m]', autoCompactAt: 600_000 });
    recordAutoCompactOverrideFromTurn('codex', { model: 'gpt-5.6-terra', autoCompactAt: 300_000 });
    recordAutoCompactOverrideFromTurn('gemini', { model: 'gemini-3.5-pro', autoCompactAt: 500_000 });
    recordAutoCompactOverrideFromTurn('cursor', { model: 'auto', autoCompactAt: 100_000 });
    assert.equal(getAutoCompactOverride('claude', 'opus[1m]'), 600_000);
    assert.equal(getAutoCompactOverride('claude', 'sonnet'), undefined);
    assert.equal(getAutoCompactOverride('cursor', 'auto'), undefined);

    // Kept on disk: a restart (fresh load) still has it.
    resetAutoCompactLimitCache();
    assert.equal(getAutoCompactOverride('codex', 'gpt-5.6-terra'), 300_000);

    // A turn without the field (the phone) leaves it; 0 goes back to the AI's default.
    recordAutoCompactOverrideFromTurn('claude', { model: 'opus[1m]' });
    assert.equal(getAutoCompactOverride('claude', 'opus[1m]'), 600_000);
    recordAutoCompactOverrideFromTurn('claude', { model: 'opus[1m]', autoCompactAt: 0 });
    assert.equal(getAutoCompactOverride('claude', 'opus[1m]'), undefined);

    // Claude: a window 33K above the point, kept within 100K–1M; a gateway run is only lowered.
    assert.equal(claudeAutoCompactWindowFor(600_000), 633_000);
    assert.equal(claudeAutoCompactWindowFor(20_000), 100_000);
    assert.equal(claudeAutoCompactWindowFor(990_000), 1_000_000);
    recordAutoCompactOverrideFromTurn('claude', { model: 'opus[1m]', autoCompactAt: 500_000 });
    const env: Record<string, string | undefined> = {};
    applyClaudeAutoCompactOverride('opus[1m]', env);
    assert.equal(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, '533000');
    const gatewayRun: Record<string, string | undefined> = { ANTHROPIC_BASE_URL: 'http://gw', CLAUDE_CODE_AUTO_COMPACT_WINDOW: '400000' };
    applyClaudeAutoCompactOverride('opus[1m]', gatewayRun);
    assert.equal(gatewayRun.CLAUDE_CODE_AUTO_COMPACT_WINDOW, '400000');
    const untouched: Record<string, string | undefined> = {};
    applyClaudeAutoCompactOverride('sonnet', untouched);
    assert.equal(untouched.CLAUDE_CODE_AUTO_COMPACT_WINDOW, undefined);

    // Codex: the pick stands in for model_auto_compact_token_limit, still under 90% of the window.
    assert.equal(codexAutoCompactLimit('gpt-5.6-terra', 950_000, { CODEX_HOME: dir }), 300_000);
    assert.equal(codexAutoCompactLimit('gpt-5.6-terra', 190_000, { CODEX_HOME: dir }), 180_000);

    // agy: the pick goes out as AGY_CLI_AUTO_COMPACT_OVERRIDE (and matches effort-suffixed transcript model ids).
    assert.equal(withAgyAutoCompactOverride('gemini-3.5-pro', {}).AGY_CLI_AUTO_COMPACT_OVERRIDE, '500000');
    assert.equal(withAgyAutoCompactOverride('gemini-3.5-pro-high', {}).AGY_CLI_AUTO_COMPACT_OVERRIDE, '500000');
    assert.deepEqual(agyAutoCompactLimit(1_048_576, withAgyAutoCompactOverride('gemini-3.5-pro', {})), { limit: 500_000, known: true });
    assert.equal(withAgyAutoCompactOverride('gemini-3.5-flash', {}).AGY_CLI_AUTO_COMPACT_OVERRIDE, undefined);
  } finally {
    if (previous === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previous;
    resetAutoCompactLimitCache();
    await rm(dir, { recursive: true, force: true });
  }
});

test('agy acp is measured against its ~512K server default, never above the window', () => {
  assert.equal(agyAcpAutoCompactAt(1_048_576), 512_000);
  assert.equal(agyAcpAutoCompactAt(200_000), 200_000);
  assert.equal(agyAcpAutoCompactAt(0), 0);
});
