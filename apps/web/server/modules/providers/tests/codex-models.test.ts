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
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  catalogForAccount,
  parseCodexAccountModels,
  readCodexAccountModels,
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

test('explains a refused model in Korean with the models that work, and leaves other errors alone', async () => {
  const refused = '{"type":"error","status":400,"error":{"type":"invalid_request_error","message":"The \'gpt-5.6-sol\' model is not supported when using Codex with a ChatGPT account.","code":"model_not_found","subreason":"model_not_in_accessible_catalog"}}';
  const text = await explainCodexError(refused, async () => parseCodexAccountModels(ACCOUNT_CACHE));
  assert.equal(text, '이 ChatGPT 계정에서는 gpt-5.6-sol 모델을 쓸 수 없어요. 입력칸의 모델 고르기에서 GPT-6 Luna · GPT-5.6 Terra · GPT-7 Nova 중 하나로 바꿔 보내 주세요.');
  assert.equal(await explainCodexError('Codex Exec exited with code 1', async () => null), 'Codex Exec exited with code 1');
});
