import { beforeEach, expect, test, vi } from 'vitest';

/**
 * "자주 찾는 모델": the starred models live in the shared preference store, so
 * starring one on any screen shows it at the top of every model picker.
 */

const saved: Array<Record<string, unknown>> = [];

vi.mock('@/shared/api', () => ({
  api: {
    user: {
      preferences: async () => new Response(JSON.stringify({ success: true, preferences: {} }), { status: 200 }),
      savePreferences: async (updates: Record<string, unknown>) => {
        saved.push(updates);
        return new Response('{}', { status: 200 });
      },
    },
  },
}));

const load = async () => {
  vi.resetModules();
  return import('@/shared/favoriteModels');
};

beforeEach(() => {
  localStorage.clear();
  saved.length = 0;
});

test('starring keeps the order picked, per provider, and starring again removes it', async () => {
  const { readFavoriteModels, toggleFavoriteModel } = await load();
  expect(readFavoriteModels()).toEqual({});

  toggleFavoriteModel('claude', 'opus[1m]');
  toggleFavoriteModel('claude', 'sonnet');
  toggleFavoriteModel('codex', 'gpt-5.5');
  expect(readFavoriteModels()).toEqual({ claude: ['opus[1m]', 'sonnet'], codex: ['gpt-5.5'] });

  toggleFavoriteModel('claude', 'opus[1m]');
  toggleFavoriteModel('codex', 'gpt-5.5');
  expect(readFavoriteModels()).toEqual({ claude: ['sonnet'] });
});

test('the read is stable until the list changes, and junk from storage is dropped', async () => {
  localStorage.setItem('user-preferences', JSON.stringify({
    favoriteModels: { claude: ['opus', 'opus', 3, ''], gemini: 'not-a-list' },
  }));
  const { readFavoriteModels } = await load();
  const first = readFavoriteModels();
  expect(first).toEqual({ claude: ['opus'] });
  expect(readFavoriteModels()).toBe(first);
});
