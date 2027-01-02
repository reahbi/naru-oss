import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

import { CODEX_PREDEFINED_MODELS } from '@/modules/providers/list/codex/codex-models.provider.js';

const require = createRequire(import.meta.url);

const findCodexModel = (value: string) =>
  CODEX_PREDEFINED_MODELS.OPTIONS.find((option) => option.value === value);

test('lists GPT-6.3 Astra, GPT-6.2 Sol, GPT-6 Sol and GPT-6 Luna with the effort levels the Codex CLI accepts', () => {
  const astra = findCodexModel('gpt-6.3-astra');
  assert.equal(astra?.label, 'GPT-6.3 Astra');
  assert.equal(astra?.effort?.default, 'medium');
  assert.deepEqual(
    astra?.effort?.values.map((effort) => effort.value),
    ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  );

  const sol62 = findCodexModel('gpt-6.2-sol');
  assert.equal(sol62?.label, 'GPT-6.2 Sol');
  assert.equal(sol62?.effort?.default, 'medium');

  const sol = findCodexModel('gpt-6-sol');
  assert.equal(sol?.label, 'GPT-6 Sol');
  assert.equal(sol?.effort?.default, 'medium');
  assert.deepEqual(
    sol?.effort?.values.map((effort) => effort.value),
    ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  );

  const luna = findCodexModel('gpt-6-luna');
  assert.equal(luna?.label, 'GPT-6 Luna');
  assert.equal(luna?.effort?.default, 'medium');
  assert.deepEqual(
    luna?.effort?.values.map((effort) => effort.value),
    ['low', 'medium', 'high', 'xhigh', 'max'],
  );
});

test('bundles a Codex CLI new enough to know the GPT-6 Sol and Luna models', () => {
  // Codex only ships metadata for gpt-6-sol / gpt-6-luna from 0.155.0 on. An
  // older CLI still sends the request, but on fallback metadata: it warns
  // "Model metadata ... not found" and quietly drops `ultra` to `medium`.
  const { version } = require('@openai/codex/package.json') as { version: string };
  const [major, minor] = version.split('.').map(Number);
  assert.ok(major > 0 || minor >= 155, `bundled @openai/codex ${version} predates 0.155.0`);
});

// naru (provider-parity 단계 0): the catalog follows what the ChatGPT account may use.
import { mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  catalogForAccount,
  parseCodexAccountModels,
  parseCodexAppServerModels,
  readCodexAccountModels,
  resetCodexAccountModelsMemo,
} from '@/modules/providers/list/codex/codex-models.provider.js';
import { explainCodexError } from '@/modules/providers/list/codex/codex-runtime.provider.js';

const ACCOUNT_CACHE = JSON.stringify({
  fetched_at: '2026-11-30T09:31:47Z',
  models: [
    { slug: 'gpt-reserve', display_name: 'GPT-Reserve', visibility: 'hide', supported_reasoning_levels: [{ effort: 'low' }] },
    { slug: 'gpt-6-luna', display_name: 'GPT-6-Luna', visibility: 'list', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }], default_reasoning_level: 'medium' },
    { slug: 'gpt-5.6-terra', display_name: 'GPT-5.6-Terra', visibility: 'list', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'ultra' }] },
    { slug: 'gpt-7-nova', display_name: 'GPT-7-Nova', visibility: 'list', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'warp' }, { effort: 'high' }], default_reasoning_level: 'high' },
  ],
});

test('reads only the models the account may pick (visibility list)', () => {
  const models = parseCodexAccountModels(ACCOUNT_CACHE);
  assert.deepEqual(models?.map((model) => model.slug), ['gpt-6-luna', 'gpt-5.6-terra', 'gpt-7-nova']);
  // An effort naru cannot pass on is dropped, and the default must be one it kept.
  assert.deepEqual(models?.[2].efforts, ['low', 'high']);
  assert.equal(models?.[2].defaultEffort, 'high');
  assert.equal(parseCodexAccountModels('not json'), null);
  assert.equal(parseCodexAccountModels(JSON.stringify({ models: [{ slug: 'x', visibility: 'hide' }] })), null);
});

test('narrows the fixed catalog to the account, keeps curated entries, adds unknown ones, moves the default', () => {
  const catalog = catalogForAccount(CODEX_PREDEFINED_MODELS, parseCodexAccountModels(ACCOUNT_CACHE));
  assert.deepEqual(catalog.OPTIONS.map((option) => option.value), ['gpt-6-luna', 'gpt-5.6-terra', 'gpt-7-nova']);
  // Curated label and efforts are kept for a known model.
  assert.equal(catalog.OPTIONS[0], findCodexModel('gpt-6-luna'));
  assert.deepEqual(catalog.OPTIONS[2], {
    value: 'gpt-7-nova',
    label: 'GPT-7 Nova',
    effort: { default: 'high', values: [{ value: 'low' }, { value: 'high' }] },
  });
  // The curated default gpt-6.1-sol is not on this account.
  assert.equal(catalog.DEFAULT, 'gpt-6-luna');
});

test('keeps the fixed catalog when the account list is unknown or shares nothing usable', () => {
  assert.equal(catalogForAccount(CODEX_PREDEFINED_MODELS, null), CODEX_PREDEFINED_MODELS);
  const withSol = catalogForAccount(CODEX_PREDEFINED_MODELS, [{ slug: 'gpt-6.1-sol', displayName: null, efforts: [], defaultEffort: null }]);
  assert.equal(withSol.DEFAULT, 'gpt-6.1-sol');
});

test('reads the account list from a cache file, and null without one', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'naru-codex-cache-'));
  const file = path.join(dir, 'models_cache.json');
  writeFileSync(file, ACCOUNT_CACHE);
  assert.equal((await readCodexAccountModels(file))?.length, 3);
  assert.equal(await readCodexAccountModels(path.join(dir, 'missing.json')), null);
});

test('parses live codex app-server model/list entries and drops hidden models and unknown efforts', () => {
  const models = parseCodexAppServerModels({
    data: [
      {
        id: 'gpt-6.3-astra',
        model: 'gpt-6.3-astra',
        displayName: 'GPT-6.3-Astra',
        hidden: false,
        supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'ultra' }, { reasoningEffort: 'persistent' }],
        defaultReasoningEffort: 'ultra',
      },
      {
        id: 'gpt-reserve',
        model: 'gpt-reserve',
        displayName: 'GPT-Reserve',
        hidden: true,
        supportedReasoningEfforts: [{ reasoningEffort: 'low' }],
      },
    ],
  });
  assert.deepEqual(models, [
    { slug: 'gpt-6.3-astra', displayName: 'GPT-6.3-Astra', efforts: ['low', 'ultra'], defaultEffort: 'ultra' },
  ]);
});

test('refreshes Codex account models live when auth.json is newer than models_cache.json (e.g. Free -> Pro login)', async () => {
  resetCodexAccountModelsMemo();
  const dir = mkdtempSync(path.join(os.tmpdir(), 'naru-codex-refresh-'));
  const cacheFile = path.join(dir, 'models_cache.json');
  const authFile = path.join(dir, 'auth.json');
  writeFileSync(cacheFile, ACCOUNT_CACHE);
  writeFileSync(authFile, JSON.stringify({ auth_mode: 'chatgpt' }));

  // Make auth.json newer than models_cache.json (simulating a fresh `codex login`).
  const older = new Date(Date.now() - 60_000);
  const newer = new Date(Date.now());
  utimesSync(cacheFile, older, older);
  utimesSync(authFile, newer, newer);

  let fetchCalls = 0;
  const proModels = [
    { slug: 'gpt-6.3-astra', displayName: 'GPT-6.3-Astra', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
    { slug: 'gpt-6.2-sol', displayName: 'GPT-6.2-Sol', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
  ];
  const fetchLiveModels = async () => {
    fetchCalls += 1;
    return proModels;
  };

  const first = await readCodexAccountModels(cacheFile, { authPath: authFile, fetchLiveModels });
  assert.deepEqual(first?.map((m) => m.slug), ['gpt-6.3-astra', 'gpt-6.2-sol']);
  assert.equal(fetchCalls, 1);

  // Subsequent reads for the same auth.json mtime reuse the memo without spawning app-server again.
  const second = await readCodexAccountModels(cacheFile, { authPath: authFile, fetchLiveModels });
  assert.deepEqual(second?.map((m) => m.slug), ['gpt-6.3-astra', 'gpt-6.2-sol']);
  assert.equal(fetchCalls, 1);
});

test('falls back to models_cache.json when live refresh fails and skips refresh when cache is already newer', async () => {
  resetCodexAccountModelsMemo();
  const dir = mkdtempSync(path.join(os.tmpdir(), 'naru-codex-fallback-'));
  const cacheFile = path.join(dir, 'models_cache.json');
  const authFile = path.join(dir, 'auth.json');
  writeFileSync(cacheFile, ACCOUNT_CACHE);
  writeFileSync(authFile, JSON.stringify({ auth_mode: 'chatgpt' }));

  const older = new Date(Date.now() - 60_000);
  const newer = new Date(Date.now());
  utimesSync(cacheFile, older, older);
  utimesSync(authFile, newer, newer);

  let fetchCalls = 0;
  const fallback = await readCodexAccountModels(cacheFile, {
    authPath: authFile,
    fetchLiveModels: async () => {
      fetchCalls += 1;
      throw new Error('offline');
    },
  });
  assert.equal(fetchCalls, 1);
  assert.deepEqual(fallback?.map((m) => m.slug), ['gpt-6-luna', 'gpt-5.6-terra', 'gpt-7-nova']);

  // Once models_cache.json is newer than auth.json, live refresh is skipped completely.
  const newest = new Date(Date.now() + 10_000);
  utimesSync(cacheFile, newest, newest);
  const fresh = await readCodexAccountModels(cacheFile, {
    authPath: authFile,
    fetchLiveModels: async () => {
      fetchCalls += 1;
      return null;
    },
  });
  assert.equal(fetchCalls, 1);
  assert.deepEqual(fresh?.map((m) => m.slug), ['gpt-6-luna', 'gpt-5.6-terra', 'gpt-7-nova']);
});

test('explains a refused model in Korean with the models that work, and leaves other errors alone', async () => {
  const refused = '{"type":"error","status":400,"error":{"type":"invalid_request_error","message":"The \'gpt-5.6-sol\' model is not supported when using Codex with a ChatGPT account.","code":"model_not_found","subreason":"model_not_in_accessible_catalog"}}';
  const text = await explainCodexError(refused, async () => parseCodexAccountModels(ACCOUNT_CACHE));
  assert.equal(text, '이 ChatGPT 계정에서는 gpt-5.6-sol 모델을 쓸 수 없어요. 입력칸의 모델 고르기에서 GPT-6 Luna · GPT-5.6 Terra · GPT-7 Nova 중 하나로 바꿔 보내 주세요.');
  assert.equal(await explainCodexError('Codex Exec exited with code 1', async () => null), 'Codex Exec exited with code 1');
});

test('speeds follow the signed-in model catalog, for both known and new models', () => {
  const account = parseCodexAccountModels(JSON.stringify({ models: [
    { slug: 'gpt-6.2-sol', visibility: 'list', service_tiers: [{ id: 'ultrafast' }, { id: 'priority' }, { id: 'unknown' }] },
    { slug: 'gpt-6.3-astra', visibility: 'list', service_tiers: [{ id: 'priority' }], additional_speed_tiers: ['ultrafast'] },
    { slug: 'future', visibility: 'list', service_tiers: [], additional_speed_tiers: ['fast'] },
  ] }));
  const config = { tier: 'priority', fast: true, ultrafast: true };
  const catalog = catalogForAccount(CODEX_PREDEFINED_MODELS, account, config);
  const speeds = (model: string) => catalog.OPTIONS.find((o) => o.value === model)?.codexSpeed;
  assert.deepEqual(speeds('gpt-6.2-sol'), { values: ['default', 'priority', 'ultrafast'], default: 'priority' });
  assert.deepEqual(speeds('gpt-6.3-astra'), { values: ['default', 'priority'], default: 'priority' });
  assert.deepEqual(speeds('future'), { values: ['default'], default: 'default' });
  assert.equal(findCodexModel('gpt-6.2-sol')?.codexSpeed, undefined);
  const restricted = catalogForAccount(CODEX_PREDEFINED_MODELS, account, { ...config, fast: false, ultrafast: false });
  assert.deepEqual(restricted.OPTIONS[0].codexSpeed, { values: ['default'], default: 'default' });
});

test('live tiers, legacy fast alias, catalog default and account changes are respected', () => {
  const models = parseCodexAppServerModels({ data: [
    { id: 'new', serviceTiers: [{ id: 'ultrafast' }], defaultServiceTier: 'ultrafast' },
    { id: 'old', additionalSpeedTiers: ['fast', 'fast', 'other'] },
    { id: 'empty', serviceTiers: [] },
    { id: 'unknown' },
  ] });
  assert.deepEqual(models?.map((model) => model.codexSpeed), [
    { values: ['default', 'ultrafast'], default: 'ultrafast' },
    { values: ['default', 'priority'], default: 'default' },
    { values: ['default'], default: 'default' }, undefined,
  ]);
});

test('a failed refresh never advertises the previous account’s accelerators', async () => {
  resetCodexAccountModelsMemo();
  const dir = mkdtempSync(path.join(os.tmpdir(), 'naru-speed-refresh-'));
  const file = path.join(dir, 'models_cache.json');
  const authPath = path.join(dir, 'auth.json');
  writeFileSync(file, JSON.stringify({ models: [{ slug: 'test', visibility: 'list', service_tiers: [{ id: 'ultrafast' }] }] }));
  writeFileSync(authPath, '{}');
  utimesSync(file, 1, 1);
  const models = await readCodexAccountModels(file, { authPath, fetchLiveModels: async () => null });
  assert.equal(models?.[0]?.slug, 'test');
  assert.equal(models?.[0]?.codexSpeed, undefined);
});
