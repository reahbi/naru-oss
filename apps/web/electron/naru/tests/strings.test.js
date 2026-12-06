// node --test electron/naru/tests/*.test.js
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  STRINGS,
  normalizeLanguage,
  detectLanguage,
  tr,
  memoUiStrings,
  loadSavedLanguage,
  saveLanguage,
} from '../strings.js';

test('en and ko define identical keys and matching placeholders', () => {
  const enKeys = Object.keys(STRINGS.en).sort();
  const koKeys = Object.keys(STRINGS.ko).sort();
  assert.deepEqual(koKeys, enKeys);

  for (const key of enKeys) {
    assert.doesNotMatch(STRINGS.en[key], /[가-힣]/);
    const enVars = [...STRINGS.en[key].matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();
    const koVars = [...STRINGS.ko[key].matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();
    assert.deepEqual(koVars, enVars, `placeholder mismatch on ${key}`);
  }
});

test('normalizes and detects preferred locales with en fallback', () => {
  assert.equal(normalizeLanguage('ko-KR'), 'ko');
  assert.equal(normalizeLanguage('en_US'), 'en');
  assert.equal(normalizeLanguage('ja-JP'), 'en');
  assert.equal(detectLanguage(['fr-FR', 'ko-KR']), 'ko');
  assert.equal(detectLanguage(['ja-JP', 'de-DE']), 'en');
});

test('interpolates variables and builds memo UI strings per locale', () => {
  assert.match(tr('en', 'host.removeHubUnreachable', { hub: 'Mac Mini' }), /Mac Mini/);
  assert.match(tr('ko', 'host.removeHubUnreachable', { hub: '맥미니' }), /맥미니/);
  assert.equal(memoUiStrings('en').save, 'Save');
  assert.equal(memoUiStrings('ko').save, '저장');
});

test('saves and loads persisted language preference', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'naru-electron-lang-'));
  try {
    assert.equal(await loadSavedLanguage(tmp, ['en-US']), 'en');
    assert.equal(await loadSavedLanguage(tmp, ['ko-KR']), 'ko');
    await saveLanguage(tmp, 'ko');
    assert.equal(await loadSavedLanguage(tmp, ['en-US']), 'ko');
    await saveLanguage(tmp, 'en');
    assert.equal(await loadSavedLanguage(tmp, ['ko-KR']), 'en');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
