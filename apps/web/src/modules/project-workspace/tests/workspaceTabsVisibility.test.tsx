import assert from 'node:assert/strict';

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, test, vi } from 'vitest';

import '@/modules/i18n';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesContext';
import { writeUserPreference } from '@/shared/userSettings';
import WorkspaceTabs from '@/modules/project-workspace/WorkspaceTabs';

vi.mock('@/modules/plugins', () => ({
  usePlugins: () => ({ plugins: [] }),
  PluginIcon: () => null,
}));
vi.mock('@/modules/flow', () => ({ FlowRiverIcon: () => null }));
vi.mock('@/modules/mailbox', () => ({ useMailboxLive: () => undefined, useMailboxOpenCount: () => 0 }));

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const shownTabs = (hideTerminalAndGit: boolean): number => {
  writeUserPreference('uiPreferences', { simpleMode: hideTerminalAndGit });
  render(
    <UiPreferencesProvider>
      <WorkspaceTabs activeTab="chat" setActiveTab={() => undefined} />
    </UiPreferencesProvider>,
  );
  return screen.getAllByRole('tab').length;
};

test('every tab shows by default', () => {
  assert.equal(shownTabs(false), 6);
});

test('the switch hides only the Shell and Git tabs; Files stays', () => {
  assert.equal(shownTabs(true), 4);
  assert.ok(screen.getByRole('tab', { name: /^(Files|파일)$/ }));
  assert.equal(screen.queryByRole('tab', { name: /^(Shell|셸)$/ }), null);
  assert.equal(screen.queryByRole('tab', { name: /^(Source Control|소스 관리)$/ }), null);
});
