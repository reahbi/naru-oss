import assert from 'node:assert/strict';

import { beforeEach, test } from 'vitest';

import { applyFontPick, fontSizeLabel, fontsFor, readFontPick } from '@/shared/fontChoice';
import { resetUserPreferences, writeUserPreference } from '@/shared/userSettings';
import { findFont } from '@shared/fontCatalog';

// naru (2026-12-01): picked fonts — only ones that suit the role, and "the theme's" clears the override.

beforeEach(() => { resetUserPreferences(); localStorage.clear(); document.documentElement.removeAttribute('style'); });

test('a stored pick keeps only fonts that suit their role', () => {
  writeUserPreference('fontChoice', { body: 'nanum-brush-script', heading: 'nanum-myeongjo', brush: 'nanum-brush-script', extra: 'jua' });
  assert.deepEqual(readFontPick(), { heading: 'nanum-myeongjo', brush: 'nanum-brush-script' }, 'a brush font is not a body font');
  writeUserPreference('fontChoice', 'nonsense');
  assert.deepEqual(readFontPick(), {});
});

test('body fonts stay readable: no handwriting in the body list', () => {
  const body = fontsFor('body').map((font) => font.id);
  assert.ok(body.includes('pretendard') && body.includes('nanum-gothic'));
  assert.ok(!body.some((id) => /script|dokdo|gaegu|dongle|yeon-sung/.test(id)), body.join(', '));
  assert.equal(fontSizeLabel(findFont('noto-sans-kr')!), '10 MB');
  assert.equal(fontSizeLabel(findFont('pretendard')!), '');
});

test('the app\'s own fonts go on without a download; "the theme\'s" clears the variable', async () => {
  await applyFontPick({ heading: 'gungseo' });
  assert.match(document.documentElement.style.getPropertyValue('--naru-font-heading'), /Chosun Gungseo/);
  await applyFontPick({});
  assert.equal(document.documentElement.style.getPropertyValue('--naru-font-heading'), '');
});
