import assert from 'node:assert/strict';

import { afterEach, beforeEach, expect, test, vi } from 'vitest';

/**
 * The store that replaced a dozen hand-rolled localStorage readers with one
 * server-backed copy. What matters here is the two behaviours the move must not
 * get wrong: an existing install's settings survive the migration, and a read
 * stays synchronous so the first paint is not a flash of defaults.
 *
 * Each test loads a fresh module copy because the store reads its localStorage
 * mirror once at module scope.
 */

type SavedPayload = Record<string, unknown>;

const saved: SavedPayload[] = [];
let serverPreferences: Record<string, unknown> = {};
let preferencesRequestFailed = false;
let serverSync: unknown = undefined;
const separateCalls: boolean[] = [];

vi.mock('@/shared/api', () => ({
  api: {
    user: {
      preferences: async () => {
        if (preferencesRequestFailed) {
          throw new Error('offline');
        }
        return new Response(JSON.stringify({ success: true, preferences: serverPreferences, sync: serverSync }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
      savePreferences: async (updates: SavedPayload) => {
        saved.push(updates);
        return new Response('{}', { status: 200 });
      },
      separatePreferences: async (separate: boolean) => {
        separateCalls.push(separate);
        const sync = { mode: separate ? 'app' : 'shared', app: { id: 'naru-desktop-x', name: 'RM', separate }, where: 'hub' };
        return new Response(JSON.stringify({ success: true, preferences: { theme: separate ? 'light' : 'dark' }, sync }), { status: 200 });
      },
    },
  },
}));

const loadStore = async () => {
  vi.resetModules();
  return import('@/shared/userSettings');
};

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('auth-token', 'signed-in');
  saved.length = 0;
  serverPreferences = {};
  preferencesRequestFailed = false;
  serverSync = undefined;
  separateCalls.length = 0;
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

test('a write is readable synchronously and reaches the server after the debounce', async () => {
  const store = await loadStore();

  store.writeUserPreference('theme', 'dark');

  assert.equal(store.readUserPreference('theme', 'light'), 'dark');
  assert.deepEqual(saved, [], 'the request must not fire on every keystroke');

  await vi.advanceTimersByTimeAsync(500);
  assert.deepEqual(saved, [{ theme: 'dark' }]);
});

test('a burst of writes collapses into one request carrying every change', async () => {
  const store = await loadStore();

  store.writeUserPreference('theme', 'dark');
  store.writeUserPreference('userLanguage', 'de');
  store.writeUserPreference('tasksEnabled', true);

  await vi.advanceTimersByTimeAsync(500);
  assert.deepEqual(saved, [{ theme: 'dark', userLanguage: 'de', tasksEnabled: true }]);
});

test('writing the value a preference already has sends nothing and notifies nobody', async () => {
  const store = await loadStore();
  store.writeUserPreference('theme', 'dark');
  await vi.advanceTimersByTimeAsync(500);
  saved.length = 0;

  const listener = vi.fn();
  store.subscribeToUserPreferences(listener);
  store.writeUserPreference('theme', 'dark');

  await vi.advanceTimersByTimeAsync(500);
  assert.deepEqual(saved, []);
  expect(listener).not.toHaveBeenCalled();
});

test('a value written in one page load is readable synchronously in the next', async () => {
  const first = await loadStore();
  first.writeUserPreference('theme', 'dark');

  // No hydrate: this is the very first paint of the next load, before any
  // network request could have resolved.
  const second = await loadStore();
  assert.equal(second.readUserPreference('theme', 'light'), 'dark');
});

test('hydrate adopts the server copy over the local mirror', async () => {
  const store = await loadStore();
  store.writeUserPreference('theme', 'dark');
  await vi.advanceTimersByTimeAsync(500);

  serverPreferences = { theme: 'light' };
  await store.hydrateUserPreferences();

  assert.equal(store.readUserPreference('theme', 'light'), 'light');
  assert.equal(store.hasHydratedUserPreferences(), true);
});

test('hydrate seeds a preference the server has never seen from its legacy key', async () => {
  localStorage.setItem('theme', 'dark');
  localStorage.setItem('tasks-enabled', 'true');
  localStorage.setItem('selected-provider', 'codex');
  localStorage.setItem('uiPreferences', JSON.stringify({ showThinking: false }));

  const store = await loadStore();
  await store.hydrateUserPreferences();

  assert.equal(store.readUserPreference('theme', 'light'), 'dark');
  assert.equal(store.readUserPreference('tasksEnabled', false), true);
  assert.equal(store.readUserPreference('selectedProvider', 'claude'), 'codex');
  assert.deepEqual(store.readUserPreference('uiPreferences', {}), { showThinking: false });

  await vi.advanceTimersByTimeAsync(500);
  assert.equal(saved.length, 1, 'the migrated values are pushed up in one request');
  assert.equal((saved[0] as Record<string, unknown>).theme, 'dark');
});

test('hydrate splits the legacy claude-settings blob into permissions and sort order', async () => {
  localStorage.setItem('claude-settings', JSON.stringify({
    allowedTools: ['Read'],
    disallowedTools: ['Bash'],
    skipPermissions: true,
    projectSortOrder: 'date',
    lastUpdated: '2026-01-01T00:00:00.000Z',
  }));

  const store = await loadStore();
  await store.hydrateUserPreferences();

  assert.deepEqual(store.readUserPreference('claudePermissions', null), {
    allowedTools: ['Read'],
    disallowedTools: ['Bash'],
    skipPermissions: true,
  });
  assert.equal(store.readUserPreference('projectSortOrder', 'name'), 'date');
});

test('hydrate reassembles the four separate code-editor keys into one preference', async () => {
  localStorage.setItem('codeEditorWordWrap', 'true');
  localStorage.setItem('codeEditorShowMinimap', 'false');
  localStorage.setItem('codeEditorFontSize', '16');

  const store = await loadStore();
  await store.hydrateUserPreferences();

  assert.deepEqual(store.readUserPreference('codeEditorSettings', null), {
    wordWrap: true,
    showMinimap: false,
    fontSize: '16',
  });
});

test('a legacy value is never allowed to overwrite what the server already holds', async () => {
  localStorage.setItem('theme', 'dark');
  serverPreferences = { theme: 'light' };

  const store = await loadStore();
  await store.hydrateUserPreferences();

  assert.equal(store.readUserPreference('theme', 'light'), 'light');
  await vi.advanceTimersByTimeAsync(500);
  assert.deepEqual(saved, [], 'nothing was migrated, so nothing is pushed up');
});

test('a failed hydrate keeps the mirrored values instead of snapping back to defaults', async () => {
  const store = await loadStore();
  store.writeUserPreference('theme', 'dark');
  await vi.advanceTimersByTimeAsync(500);

  preferencesRequestFailed = true;
  await store.hydrateUserPreferences();

  assert.equal(store.readUserPreference('theme', 'light'), 'dark');
  assert.equal(store.hasHydratedUserPreferences(), false);
});

test('hydrate cancels a write queued before it, so a second device cannot clobber the server', async () => {
  // The failure this pins, observed end to end: on a device with an empty
  // mirror, ThemeProvider started on the system default and queued
  // `theme: light`; hydrate then delivered the stored `dark` and the component
  // stopped writing because the in-memory value already matched — so the stale
  // `light` flushed a moment later and reset the user's theme for every device.
  serverPreferences = { theme: 'dark' };
  const store = await loadStore();

  store.writeUserPreference('theme', 'light');
  await store.hydrateUserPreferences();
  await vi.advanceTimersByTimeAsync(500);

  assert.deepEqual(saved, [], 'the pre-hydrate write must not reach the server');
  assert.equal(store.readUserPreference('theme', null), 'dark');
});

test('hydrate leaves a queued write for a key the server has no answer for', async () => {
  serverPreferences = { theme: 'dark' };
  const store = await loadStore();

  store.writeUserPreference('userLanguage', 'de');
  await store.hydrateUserPreferences();
  await vi.advanceTimersByTimeAsync(500);

  assert.deepEqual(saved, [{ userLanguage: 'de' }]);
});

test('reset clears the copy so the next user does not inherit the previous one', async () => {
  const store = await loadStore();
  store.writeUserPreference('theme', 'dark');

  store.resetUserPreferences();

  assert.equal(store.readUserPreference('theme', 'light'), 'light');
  assert.equal(localStorage.getItem('user-preferences'), null);
});

// naru (one-settings): the copy lives on the hub and other computers' screens change it.

test('coming back to the window picks up a change made on another computer', async () => {
  const store = await loadStore();
  serverPreferences = { composerSendMode: 'queue' };
  serverSync = { mode: 'shared', app: null, where: 'hub' };
  await store.hydrateUserPreferences();
  assert.equal(store.readUserPreference('composerSendMode', 'queue'), 'queue');
  assert.deepEqual(store.readPreferenceSync(), serverSync);

  serverPreferences = { composerSendMode: 'steer' };
  await vi.advanceTimersByTimeAsync(6000);
  window.dispatchEvent(new Event('focus'));
  await vi.advanceTimersByTimeAsync(0);
  assert.equal(store.readUserPreference('composerSendMode', 'queue'), 'steer');
});

test('a refresh never drops a change this screen has not sent yet', async () => {
  const store = await loadStore();
  serverPreferences = { theme: 'light' };
  await store.hydrateUserPreferences();

  store.writeUserPreference('theme', 'dark');
  await store.hydrateUserPreferences({ refresh: true });
  assert.equal(store.readUserPreference('theme', 'light'), 'dark');
  await vi.advanceTimersByTimeAsync(500);
  assert.deepEqual(saved.at(-1), { theme: 'dark' });
});

test('a refresh does not seed old localStorage values over the hub copy', async () => {
  const store = await loadStore();
  await store.hydrateUserPreferences();
  await vi.advanceTimersByTimeAsync(500);
  saved.length = 0;

  localStorage.setItem('chat.composerSendMode', 'steer');
  await store.hydrateUserPreferences({ refresh: true });
  await vi.advanceTimersByTimeAsync(500);
  assert.deepEqual(saved, []);
});

test('only a steer/interrupt send mode is carried over from the old key', async () => {
  localStorage.setItem('chat.composerSendMode', 'queue');
  let store = await loadStore();
  await store.hydrateUserPreferences();
  assert.equal(store.readUserPreference('composerSendMode', null), null);

  localStorage.clear();
  localStorage.setItem('chat.composerSendMode', 'steer');
  store = await loadStore();
  await store.hydrateUserPreferences();
  assert.equal(store.readUserPreference('composerSendMode', null), 'steer');
});

test('the old per-provider effort and permission keys become one record each', async () => {
  localStorage.setItem('claude-effort', 'max');
  localStorage.setItem('permissionMode-last-claude', 'bypassPermissions');
  localStorage.setItem('naru-shrink-image-uploads', 'off');
  const store = await loadStore();
  await store.hydrateUserPreferences();
  assert.deepEqual(store.readUserPreference('effortDefaults', null), { claude: 'max' });
  assert.deepEqual(store.readUserPreference('permissionModeDefaults', null), { claude: 'bypassPermissions' });
  assert.equal(store.readUserPreference('shrinkImageUploads', true), false);
});

test('splitting this app off adopts the copy the hub hands back', async () => {
  const store = await loadStore();
  serverPreferences = { theme: 'dark' };
  serverSync = { mode: 'shared', app: { id: 'naru-desktop-x', name: 'RM', separate: false }, where: 'hub' };
  await store.hydrateUserPreferences();

  await store.setPreferencesSeparate(true);
  assert.deepEqual(separateCalls, [true]);
  assert.equal(store.readPreferenceSync()?.mode, 'app');
  assert.equal(store.readUserPreference('theme', 'dark'), 'light');
});

test('a language picked on the sign-in screen is kept once the account exists', async () => {
  // naru (2026-11-28, landing journey): the picker on the welcome screen runs before
  // there is a token, so its save fails; the first hydrate must carry it up.
  localStorage.removeItem('auth-token');
  const store = await loadStore();
  store.writeUserPreference('userLanguage', 'en');
  await vi.advanceTimersByTimeAsync(500);
  assert.deepEqual(saved, [], 'nothing is sent while there is no account to save to');
  assert.equal(store.readUserPreference('userLanguage', 'ko'), 'en');

  localStorage.setItem('auth-token', 'signed-in');
  serverPreferences = {};
  await store.hydrateUserPreferences();
  assert.equal(store.readUserPreference('userLanguage', 'ko'), 'en');
  await vi.advanceTimersByTimeAsync(500);
  expect(saved.at(-1)).toMatchObject({ userLanguage: 'en' });
});

test('a language the account already has wins over the sign-in screen pick', async () => {
  const store = await loadStore();
  store.writeUserPreference('userLanguage', 'en');
  serverPreferences = { userLanguage: 'ko' };
  await store.hydrateUserPreferences();
  assert.equal(store.readUserPreference('userLanguage', 'en'), 'ko');
});
