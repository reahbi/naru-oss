import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { SUPPORTED_LOCALES } from '../../../shared/locales.js';
import { SERVER_MESSAGES, tr } from './index.js';

describe('server/shared/i18n', () => {
  it('en and every registered locale have identical keys and matching placeholders', () => {
    const enKeys = Object.keys(SERVER_MESSAGES.en).sort();

    for (const key of enKeys) {
      assert.doesNotMatch(SERVER_MESSAGES.en[key], /[가-힣]/, `Hangul found in en:${key}`);
    }

    for (const locale of SUPPORTED_LOCALES) {
      if (locale.code === 'en') continue;
      const target = SERVER_MESSAGES[locale.code];
      assert.ok(target, `missing SERVER_MESSAGES for ${locale.code}`);
      assert.deepEqual(Object.keys(target).sort(), enKeys, `key mismatch for ${locale.code}`);

      for (const key of enKeys) {
        const enVars = [...SERVER_MESSAGES.en[key].matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();
        const targetVars = [...target[key].matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();
        assert.deepEqual(targetVars, enVars, `placeholder mismatch on ${locale.code}:${key}`);
      }
    }
  });

  it('translates with interpolation and falls back to en for unknown locales', () => {
    assert.equal(tr('en', 'notify.mailboxTitle', { source: 'bookshop' }), 'Mailbox · bookshop');
    assert.equal(tr('ko', 'notify.mailboxTitle', { source: 'bookshop' }), '우체통 · bookshop');
    assert.equal(tr('ja-JP', 'resume.continue'), 'Continue');
    assert.equal(tr('ko-KR', 'resume.continue'), '이어서');
  });
});
