import { SETTINGS_MAIN_TABS } from '@/shared/constants';
import type { SettingsMainTab } from '@/shared/types';

/**
 * naru (2026-11-13): where a request to open Settings lands.
 *
 * The 15 tabs were regrouped into 12, so an id that no longer names a tab
 * (a caller, a palette entry or an old link) opens the tab its settings moved
 * to and scrolls to that block (`data-settings-section`). A request without a
 * tab — the gear, ⌘, — opens the tab the user last looked at.
 */
export type SettingsTarget = { tab: SettingsMainTab; section?: string };

const LEGACY_TARGETS: Record<string, SettingsTarget> = {
  tools: { tab: 'agents' },
  connections: { tab: 'computer', section: 'connections' },
  work: { tab: 'flow' },
  api: { tab: 'git', section: 'api-keys' },
  tasks: { tab: 'plugins', section: 'tasks' },
  browser: { tab: 'plugins', section: 'browser' },
};

const LAST_TAB_KEY = 'naru-settings-last-tab';
const FIRST_TAB: SettingsMainTab = 'computer';

const isMainTab = (value: unknown): value is SettingsMainTab => (
  typeof value === 'string' && SETTINGS_MAIN_TABS.some((tab) => tab.id === value)
);

export function readLastSettingsTab(): SettingsMainTab {
  try {
    const stored = window.localStorage.getItem(LAST_TAB_KEY);
    return isMainTab(stored) ? stored : FIRST_TAB;
  } catch {
    return FIRST_TAB;
  }
}

export function writeLastSettingsTab(tab: SettingsMainTab): void {
  try {
    window.localStorage.setItem(LAST_TAB_KEY, tab);
  } catch {
    // A blocked storage only loses the convenience.
  }
}

export function resolveSettingsTarget(request: string | undefined): SettingsTarget {
  if (isMainTab(request)) {
    return { tab: request };
  }
  if (request && LEGACY_TARGETS[request]) {
    return LEGACY_TARGETS[request];
  }
  return { tab: readLastSettingsTab() };
}
