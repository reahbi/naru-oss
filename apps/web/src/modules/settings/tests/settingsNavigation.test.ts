import assert from 'node:assert/strict';

import { beforeEach, test } from 'vitest';

import { readLastSettingsTab, resolveSettingsTarget, writeLastSettingsTab } from '@/modules/settings/settingsNavigation';
import { SETTINGS_MAIN_TABS, SETTINGS_TAB_GROUPS } from '@/shared/constants';

beforeEach(() => {
  localStorage.clear();
});

test('every tab sits under one of the four headings, fifteen in all (Security joined on 2026-12-04, Schedules on 2026-12-10)', () => {
  assert.equal(SETTINGS_MAIN_TABS.length, 15);
  assert.ok(SETTINGS_MAIN_TABS.every((tab) => SETTINGS_TAB_GROUPS.includes(tab.group)));
  assert.equal(new Set(SETTINGS_MAIN_TABS.map((tab) => tab.id)).size, 15);
});

test('a current tab id opens that tab', () => {
  assert.deepEqual(resolveSettingsTarget('flow'), { tab: 'flow' });
  assert.deepEqual(resolveSettingsTarget('schedules'), { tab: 'schedules' });
  assert.deepEqual(resolveSettingsTarget('chat'), { tab: 'chat' });
});

test('the old tab ids open where their settings moved', () => {
  assert.deepEqual(resolveSettingsTarget('connections'), { tab: 'computer', section: 'connections' });
  assert.deepEqual(resolveSettingsTarget('work'), { tab: 'flow' });
  assert.deepEqual(resolveSettingsTarget('api'), { tab: 'git', section: 'api-keys' });
  assert.deepEqual(resolveSettingsTarget('browser'), { tab: 'plugins', section: 'browser' });
  assert.deepEqual(resolveSettingsTarget('tasks'), { tab: 'plugins', section: 'tasks' });
  assert.deepEqual(resolveSettingsTarget('tools'), { tab: 'agents' });
});

test('opening without a tab returns to the last one looked at, else the first', () => {
  assert.deepEqual(resolveSettingsTarget(''), { tab: 'computer' });
  writeLastSettingsTab('notifications');
  assert.equal(readLastSettingsTab(), 'notifications');
  assert.deepEqual(resolveSettingsTarget(undefined), { tab: 'notifications' });
  localStorage.setItem('naru-settings-last-tab', 'work');
  assert.deepEqual(resolveSettingsTarget(''), { tab: 'computer' });
});
