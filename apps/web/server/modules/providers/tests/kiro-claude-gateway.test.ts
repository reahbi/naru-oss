import assert from 'node:assert/strict';
import test from 'node:test';

import { mapCliOptionsToSDK } from '@/modules/providers/list/claude/claude-runtime.provider.js';
import {
  buildKiroClaudeEnv,
  kiroClaudeContextWindow,
  isKiroClaudeModel,
  readKiroClaudeGatewayConfig,
  readKiroClaudeModelOptions,
  resetKiroClaudeModelCache,
  toUpstreamKiroClaudeModel,
} from '@/modules/providers/list/claude/kiro-claude-gateway.js';
import { ClaudeProviderModels } from '@/modules/providers/list/claude/claude-models.provider.js';

const GATEWAY = { baseUrl: 'http://127.0.0.1:8000', authToken: 'gw-key' };

/** Runs `body` with those variables removed, then restores them. */
const withoutEnv = (names: string[], body: () => void): void => {
  const saved = names.map((name) => [name, process.env[name]] as const);
  for (const [name] of saved) {
    delete process.env[name];
  }
  try {
    body();
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  }
};

/** Runs `body` with the gateway env vars set, then restores them. */
const withGatewayEnv = async (
  values: { url?: string; token?: string },
  body: () => void | Promise<void>,
): Promise<void> => {
  const previous = {
    url: process.env.KIRO_CLAUDE_BASE_URL,
    token: process.env.KIRO_CLAUDE_AUTH_TOKEN,
  };
  const apply = (key: 'KIRO_CLAUDE_BASE_URL' | 'KIRO_CLAUDE_AUTH_TOKEN', value?: string) => {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  };
  apply('KIRO_CLAUDE_BASE_URL', values.url);
  apply('KIRO_CLAUDE_AUTH_TOKEN', values.token);
  try {
    await body();
  } finally {
    apply('KIRO_CLAUDE_BASE_URL', previous.url);
    apply('KIRO_CLAUDE_AUTH_TOKEN', previous.token);
    resetKiroClaudeModelCache();
  }
};

test('the gateway is configured only when both the url and the token are set', () => {
  assert.equal(readKiroClaudeGatewayConfig({}), null);
  assert.equal(readKiroClaudeGatewayConfig({ KIRO_CLAUDE_BASE_URL: 'http://x:8000' }), null);
  assert.equal(readKiroClaudeGatewayConfig({ KIRO_CLAUDE_AUTH_TOKEN: 'k' }), null);
  assert.deepEqual(
    readKiroClaudeGatewayConfig({
      KIRO_CLAUDE_BASE_URL: 'http://127.0.0.1:8000/',
      KIRO_CLAUDE_AUTH_TOKEN: ' gw-key ',
    }),
    GATEWAY,
  );
});

test('quoted .env values are read without their quotes', () => {
  // naru's .env loader keeps the quote marks, and a quoted base url made every
  // model request fail to parse as a URL.
  assert.deepEqual(
    readKiroClaudeGatewayConfig({
      KIRO_CLAUDE_BASE_URL: '"http://127.0.0.1:8000"',
      KIRO_CLAUDE_AUTH_TOKEN: "'gw-key'",
    }),
    GATEWAY,
  );
  assert.equal(readKiroClaudeGatewayConfig({
    KIRO_CLAUDE_BASE_URL: '""',
    KIRO_CLAUDE_AUTH_TOKEN: 'gw-key',
  }), null);
});

test('only prefixed models route through the gateway', () => {
  assert.equal(isKiroClaudeModel('kiro-claude/claude-opus-5.5'), true);
  assert.equal(isKiroClaudeModel('claude-opus-5-5'), false);
  assert.equal(isKiroClaudeModel('default'), false);
  assert.equal(isKiroClaudeModel(null), false);
  assert.equal(toUpstreamKiroClaudeModel('kiro-claude/claude-opus-5.5'), 'claude-opus-5.5');
  assert.equal(toUpstreamKiroClaudeModel('claude-opus-5'), 'claude-opus-5');
});

test('the run env points Claude Code at the gateway and leaves one credential in play', () => {
  const env = buildKiroClaudeEnv({
    PATH: '/usr/bin',
    ANTHROPIC_API_KEY: 'host-key',
    ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
  }, GATEWAY);

  assert.equal(env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:8000');
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, 'gw-key');
  // A host API key would otherwise compete with the gateway token.
  assert.equal('ANTHROPIC_API_KEY' in env, false);
  assert.equal(env.PATH, '/usr/bin');
});

/** What a Kiro Power account's gateway actually serves (measured 2026-10-29). */
const SERVED_MODELS = [
  { id: 'auto-kiro', displayName: 'Auto' },
  { id: 'claude-haiku-4-5', displayName: 'Claude Haiku 4.5' },
  { id: 'claude-haiku-5-5', displayName: 'Claude Haiku 5.5' },
  { id: 'claude-opus-4-8', displayName: 'Claude Opus 4.8' },
  { id: 'claude-opus-5', displayName: 'Claude Opus 5' },
  { id: 'claude-opus-5-5', displayName: 'Claude Opus 5.5' },
  { id: 'claude-sonnet-5', displayName: 'Claude Sonnet 5' },
  { id: 'claude-sonnet-5-5', displayName: 'Claude Sonnet 5.5' },
  { id: 'glm-5', displayName: 'GLM 5' },
];

test('gateway runs are told to compact before the gateway refuses the payload', () => {
  // Kiro advertises 1M, but the gateway rejects a payload over its own ceiling
  // and a rejection ends the turn rather than compacting it.
  const env = buildKiroClaudeEnv({ PATH: '/usr/bin' }, GATEWAY);
  assert.equal(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, '700000');

  const tuned = buildKiroClaudeEnv({ KIRO_CLAUDE_COMPACT_WINDOW: '"450000"' }, GATEWAY);
  assert.equal(tuned.CLAUDE_CODE_AUTO_COMPACT_WINDOW, '450000');

  // A window the operator set by hand wins over both.
  const explicit = buildKiroClaudeEnv({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: '123456' }, GATEWAY);
  assert.equal(explicit.CLAUDE_CODE_AUTO_COMPACT_WINDOW, '123456');

  const nonsense = buildKiroClaudeEnv({ KIRO_CLAUDE_COMPACT_WINDOW: 'lots' }, GATEWAY);
  assert.equal(nonsense.CLAUDE_CODE_AUTO_COMPACT_WINDOW, '700000');
});

test('an ordinary Claude session gets neither the gateway nor its window', () => {
  // `buildClaudeSdkEnv` forwards the host environment, and a naru server
  // started from a shell that already had ANTHROPIC_* exported (a session
  // running through the gateway is such a shell) would hand them to every
  // Claude run. Clear them so this asserts what the server actually does
  // rather than inheriting whatever launched the test.
  withoutEnv(['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_AUTO_COMPACT_WINDOW'], () => {
    const sdkOptions = mapCliOptionsToSDK({ model: 'claude-opus-5', cwd: '/tmp' }) as {
      env: NodeJS.ProcessEnv;
    };
    assert.equal(sdkOptions.env.ANTHROPIC_BASE_URL, undefined);
    assert.equal(sdkOptions.env.ANTHROPIC_AUTH_TOKEN, undefined);
    assert.equal(sdkOptions.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, undefined);
  });
});

test('the context gauge reads a gateway session against the window it lives under', () => {
  // The gateway reports no window the SDK can read, so without this a Kiro
  // session fell back to CONTEXT_WINDOW (160k) and the gauge read full while
  // the session still had most of its room.
  assert.equal(kiroClaudeContextWindow('kiro-claude/claude-opus-5-5', {}), 700000);
  assert.equal(
    kiroClaudeContextWindow('kiro-claude/claude-opus-5-5', { KIRO_CLAUDE_COMPACT_WINDOW: '450000' }),
    450000,
  );
  // An ordinary Claude session keeps whatever the SDK or the setting says.
  assert.equal(kiroClaudeContextWindow('claude-opus-5', {}), undefined);
  assert.equal(kiroClaudeContextWindow(null, {}), undefined);
});

test('gateway models become prefixed catalog entries with their credit cost', async () => {
  resetKiroClaudeModelCache();
  const options = await readKiroClaudeModelOptions(GATEWAY, () => 0, async () => SERVED_MODELS);

  // Current Claude generation only, Opus first and newest first, so the model
  // this is for leads the picker instead of being buried among 22 entries.
  assert.deepEqual(options.map((option) => option.value), [
    'kiro-claude/claude-opus-5-5',
    'kiro-claude/claude-opus-5',
    'kiro-claude/claude-sonnet-5-5',
    'kiro-claude/claude-sonnet-5',
    'kiro-claude/claude-haiku-5-5',
  ]);
  assert.equal(options[0].label, 'Kiro · Claude Opus 5.5');
  assert.match(options[0].description ?? '', /2\.0x credits/);
  assert.match(options[1].description ?? '', /2\.2x credits/);
  assert.match(options.at(-1)?.description ?? '', /0\.06x credits/);
  assert.deepEqual(options[0].effort?.values.map((value) => value.value), [
    'low', 'medium', 'high', 'xhigh', 'max',
  ]);
  resetKiroClaudeModelCache();
});

test('KIRO_CLAUDE_MODELS=all lists everything the gateway serves', async () => {
  const previous = process.env.KIRO_CLAUDE_MODELS;
  process.env.KIRO_CLAUDE_MODELS = 'all';
  try {
    resetKiroClaudeModelCache();
    const options = await readKiroClaudeModelOptions(GATEWAY, () => 0, async () => SERVED_MODELS);
    assert.equal(options.length, SERVED_MODELS.length);
    assert.equal(options.some((option) => option.value.endsWith('/glm-5')), true);
  } finally {
    if (previous === undefined) {
      delete process.env.KIRO_CLAUDE_MODELS;
    } else {
      process.env.KIRO_CLAUDE_MODELS = previous;
    }
    resetKiroClaudeModelCache();
  }
});

test('an explicit KIRO_CLAUDE_MODELS list picks exactly those models', async () => {
  const previous = process.env.KIRO_CLAUDE_MODELS;
  process.env.KIRO_CLAUDE_MODELS = 'claude-opus-5-5, claude-haiku-5-5';
  try {
    resetKiroClaudeModelCache();
    const options = await readKiroClaudeModelOptions(GATEWAY, () => 0, async () => SERVED_MODELS);
    assert.deepEqual(options.map((option) => option.value), [
      'kiro-claude/claude-opus-5-5',
      'kiro-claude/claude-haiku-5-5',
    ]);
  } finally {
    if (previous === undefined) {
      delete process.env.KIRO_CLAUDE_MODELS;
    } else {
      process.env.KIRO_CLAUDE_MODELS = previous;
    }
    resetKiroClaudeModelCache();
  }
});

test('a filter that matches nothing still leaves a usable picker', async () => {
  const previous = process.env.KIRO_CLAUDE_MODELS;
  process.env.KIRO_CLAUDE_MODELS = 'typo-model-id';
  try {
    resetKiroClaudeModelCache();
    const options = await readKiroClaudeModelOptions(GATEWAY, () => 0, async () => SERVED_MODELS);
    assert.equal(options[0].value, 'kiro-claude/claude-opus-5-5');
  } finally {
    if (previous === undefined) {
      delete process.env.KIRO_CLAUDE_MODELS;
    } else {
      process.env.KIRO_CLAUDE_MODELS = previous;
    }
    resetKiroClaudeModelCache();
  }
});

test('no gateway configured means no gateway models and no request', async () => {
  resetKiroClaudeModelCache();
  let called = false;
  const options = await readKiroClaudeModelOptions(null, () => 0, async () => {
    called = true;
    return [];
  });
  assert.deepEqual(options, []);
  assert.equal(called, false);
});

test('an unreachable gateway leaves the Claude catalog as it was', async () => {
  resetKiroClaudeModelCache();
  const options = await readKiroClaudeModelOptions(GATEWAY, () => 0, async () => {
    throw new Error('connect ECONNREFUSED');
  });
  assert.deepEqual(options, []);
  resetKiroClaudeModelCache();
});

test('the Claude picker lists gateway models only while one is configured', async () => {
  const models = new ClaudeProviderModels();
  await withGatewayEnv({}, async () => {
    resetKiroClaudeModelCache();
    const catalog = await models.getSupportedModels();
    assert.equal(catalog.OPTIONS.some((option) => isKiroClaudeModel(option.value)), false);
    // The built-in default must stay the default: a gateway adds choices, it
    // does not take over the picker.
    assert.equal(catalog.DEFAULT, 'default');
  });
});

test('a kiro-claude model runs the Claude runtime against the gateway', async () => {
  await withGatewayEnv({ url: 'http://127.0.0.1:8000', token: 'gw-key' }, () => {
    const sdkOptions = mapCliOptionsToSDK({ model: 'kiro-claude/claude-opus-5.5', cwd: '/tmp' });

    // The gateway knows the model by its own id, without naru's routing prefix.
    assert.equal(sdkOptions.model, 'claude-opus-5.5');
    assert.equal(sdkOptions.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:8000');
    assert.equal(sdkOptions.env.ANTHROPIC_AUTH_TOKEN, 'gw-key');
  });
});

test('an ordinary Claude model is never pointed at the gateway', async () => {
  await withGatewayEnv({ url: 'http://127.0.0.1:8000', token: 'gw-key' }, () => {
    withoutEnv(['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN'], () => {
      const sdkOptions = mapCliOptionsToSDK({ model: 'claude-opus-5', cwd: '/tmp' });

      assert.equal(sdkOptions.model, 'claude-opus-5');
      assert.equal(sdkOptions.env.ANTHROPIC_AUTH_TOKEN, undefined);
      assert.equal(sdkOptions.env.ANTHROPIC_BASE_URL, undefined);
    });
  });
});

test('picking a gateway model with no gateway configured fails loudly', async () => {
  await withGatewayEnv({}, () => {
    assert.throws(
      () => mapCliOptionsToSDK({ model: 'kiro-claude/claude-opus-5.5', cwd: '/tmp' }),
      /Kiro gateway is not configured/,
    );
  });
});

test('a newer Claude generation on the gateway is listed without a code change', async () => {
  // Each family keeps its own newest major: Opus moves to 6, Sonnet and Haiku
  // stay on 5.x until Kiro serves something newer for them.
  resetKiroClaudeModelCache();
  const options = await readKiroClaudeModelOptions(GATEWAY, () => 0, async () => [
    ...SERVED_MODELS,
    { id: 'claude-opus-6', displayName: 'Claude Opus 6' },
  ]);
  assert.deepEqual(options.map((option) => option.value), [
    'kiro-claude/claude-opus-6',
    'kiro-claude/claude-sonnet-5-5',
    'kiro-claude/claude-sonnet-5',
    'kiro-claude/claude-haiku-5-5',
  ]);
  // A model whose cost is not known yet is still offered, just without a number.
  assert.equal(options[0].description, 'Billed to the Kiro subscription');
  resetKiroClaudeModelCache();
});

test('Haiku 5.5 shows its long-context rate', async () => {
  resetKiroClaudeModelCache();
  const options = await readKiroClaudeModelOptions(GATEWAY, () => 0, async () => SERVED_MODELS);
  assert.equal(
    options.at(-1)?.description,
    'Billed to the Kiro subscription · 0.06x credits (0.3x above 100K input)',
  );
  resetKiroClaudeModelCache();
});

test('a model with a smaller window compacts before its own limit', async () => {
  // kiro-lb reports each model's input limit; 700k would overrun a 200k model.
  resetKiroClaudeModelCache();
  await readKiroClaudeModelOptions(GATEWAY, () => 0, async () => [
    { id: 'claude-opus-5-5', maxInputTokens: 1_000_000 },
    { id: 'claude-sonnet-4-5', maxInputTokens: 200_000 },
  ]);
  assert.equal(kiroClaudeContextWindow('kiro-claude/claude-sonnet-4-5', {}), 140000);
  assert.equal(kiroClaudeContextWindow('kiro-claude/claude-opus-5-5', {}), 700000);
  assert.equal(
    buildKiroClaudeEnv({}, GATEWAY, 'kiro-claude/claude-sonnet-4-5').CLAUDE_CODE_AUTO_COMPACT_WINDOW,
    '140000',
  );
  // A model the gateway did not describe keeps the default.
  assert.equal(kiroClaudeContextWindow('kiro-claude/claude-unknown', {}), 700000);
  resetKiroClaudeModelCache();
});

test('subagent and background aliases are pinned to models the gateway serves', async () => {
  resetKiroClaudeModelCache();
  // Before any listing the aliases are left to Claude Code.
  const unknown = buildKiroClaudeEnv({}, GATEWAY);
  assert.equal(unknown.ANTHROPIC_DEFAULT_OPUS_MODEL, undefined);

  await readKiroClaudeModelOptions(GATEWAY, () => 0, async () => SERVED_MODELS);
  const env = buildKiroClaudeEnv({ ANTHROPIC_DEFAULT_SONNET_MODEL: 'claude-sonnet-5' }, GATEWAY);
  assert.equal(env.ANTHROPIC_DEFAULT_OPUS_MODEL, 'claude-opus-5-5');
  assert.equal(env.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'claude-haiku-5-5');
  // A value the operator set wins.
  assert.equal(env.ANTHROPIC_DEFAULT_SONNET_MODEL, 'claude-sonnet-5');
  resetKiroClaudeModelCache();
});

test('the gateway listing is read for its input limits', async () => {
  resetKiroClaudeModelCache();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({
    data: [{ id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5', max_input_tokens: 400000, max_tokens: 64000 }],
  }), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch;
  try {
    const options = await readKiroClaudeModelOptions(GATEWAY, () => 0);
    assert.equal(options[0].label, 'Kiro · Claude Opus 5.5');
    assert.equal(kiroClaudeContextWindow('kiro-claude/claude-opus-5-5', {}), 280000);
  } finally {
    globalThis.fetch = realFetch;
    resetKiroClaudeModelCache();
  }
});

test('a Kiro Free gateway gets readable names and costs for its 4.5 models', async () => {
  // Measured 2026-11-26 on kiro-lb 0.2.13 with a Free account: no Claude 5,
  // and the display name is the bare dotted id.
  resetKiroClaudeModelCache();
  const options = await readKiroClaudeModelOptions(GATEWAY, () => 0, async () => [
    { id: 'claude-haiku-4-5', displayName: 'claude-haiku-4.5', maxInputTokens: 200_000 },
    { id: 'claude-sonnet-4-5', displayName: 'claude-sonnet-4.5', maxInputTokens: 200_000 },
    { id: 'glm-5', displayName: 'glm-5' },
  ]);
  assert.deepEqual(options.map((option) => [option.label, option.description]), [
    ['Kiro · Claude Sonnet 4.5', 'Billed to the Kiro subscription · 1.3x credits'],
    ['Kiro · Claude Haiku 4.5', 'Billed to the Kiro subscription · 0.4x credits'],
  ]);
  // Claude Code's background Haiku calls must not ask for a Haiku 5.5 that
  // this account does not have.
  assert.equal(buildKiroClaudeEnv({}, GATEWAY).ANTHROPIC_DEFAULT_HAIKU_MODEL, 'claude-haiku-4-5');
  resetKiroClaudeModelCache();
});
