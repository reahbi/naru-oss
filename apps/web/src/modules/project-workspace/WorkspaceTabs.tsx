import { MessageSquare, Terminal, Folder, GitBranch, ClipboardCheck, Mailbox, MonitorPlay, type LucideIcon } from 'lucide-react';
import { Fragment } from 'react';
import type { Dispatch, KeyboardEvent, SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import { useUiPreferenceOr } from '@/shared/context/UiPreferencesContext';

import { Tooltip, PillBar, Pill } from '@/shared/ui';
import type { AppTab } from '@/shared/types';
import { useShortcut } from '@/shared/shortcuts';
import { usePlugins,PluginIcon } from '@/modules/plugins';
import { FlowRiverIcon } from '@/modules/flow';
import { useMailboxLive, useMailboxOpenCount } from '@/modules/mailbox';

type WorkspaceTabsProps = {
  activeTab: AppTab;
  setActiveTab: Dispatch<SetStateAction<AppTab>>;
  shouldShowTasksTab: boolean;
  shouldShowBrowserTab: boolean;
};

type BuiltInTab = {
  kind: 'builtin';
  id: AppTab;
  labelKey: string;
  icon: LucideIcon;
};

type PluginTab = {
  kind: 'plugin';
  id: AppTab;
  label: string;
  pluginName: string;
  iconFile: string;
};

type TabDefinition = BuiltInTab | PluginTab;

const BASE_TABS: BuiltInTab[] = [
  { kind: 'builtin', id: 'chat',  labelKey: 'tabs.chat',  icon: MessageSquare },
  { kind: 'builtin', id: 'shell', labelKey: 'tabs.shell', icon: Terminal },
  { kind: 'builtin', id: 'files', labelKey: 'tabs.files', icon: Folder },
  { kind: 'builtin', id: 'git',   labelKey: 'tabs.git',   icon: GitBranch },
  // naru (M10, specs/flow.md): the flow view replaces the work-card board.
  // 2026-11-10: its icon is a stream parting three ways, like the river map.
  { kind: 'builtin', id: 'flow', labelKey: 'tabs.flow', icon: FlowRiverIcon },
  // naru (M16, specs/channels.md): outside news from every project, right beside the flow.
  { kind: 'builtin', id: 'mailbox', labelKey: 'tabs.mailbox', icon: Mailbox },
];

/** Hidden in the simple look (Settings › 화면 › 개발자 기능 보기 brings them back). */
const DEVELOPER_TABS = new Set<string>(['shell', 'files', 'git']);

const BROWSER_TAB: BuiltInTab = {
  kind: 'builtin',
  id: 'browser',
  labelKey: 'tabs.browser',
  icon: MonitorPlay,
};

const TASKS_TAB: BuiltInTab = {
  kind: 'builtin',
  id: 'tasks',
  labelKey: 'tabs.tasks',
  icon: ClipboardCheck,
};

/** Rendered by WorkspaceHeader to show the built-in workspace tabs plus any enabled plugin tabs. */
export default function WorkspaceTabs({
  activeTab,
  setActiveTab,
  shouldShowTasksTab,
  shouldShowBrowserTab,
}: WorkspaceTabsProps) {
  const { t } = useTranslation();
  const { plugins } = usePlugins();

  // naru (landing review): the simple look leaves out the developer tabs.
  const simpleMode = useUiPreferenceOr('simpleMode', false);
  const builtInTabs: BuiltInTab[] = [
    ...(simpleMode ? BASE_TABS.filter((tab) => !DEVELOPER_TABS.has(tab.id)) : BASE_TABS),
    ...(shouldShowBrowserTab ? [BROWSER_TAB] : []),
    ...(shouldShowTasksTab ? [TASKS_TAB] : []),
  ];

  const pluginTabs: PluginTab[] = plugins
    .filter((p) => p.enabled)
    .map((p) => ({
      kind: 'plugin',
      id: `plugin:${p.name}` as AppTab,
      label: p.displayName,
      pluginName: p.name,
      iconFile: p.icon,
    }));

  const tabs: TabDefinition[] = [...builtInTabs, ...pluginTabs];

  // naru: Ctrl+Tab / Ctrl+Shift+Tab walk the tabs, round again at either end.
  const stepTab = (direction: 1 | -1) => {
    const index = tabs.findIndex((tab) => tab.id === activeTab);
    const next = tabs[(Math.max(index, 0) + direction + tabs.length) % tabs.length];
    if (next) setActiveTab(next.id);
  };
  useShortcut('nextTab', () => stepTab(1));
  useShortcut('previousTab', () => stepTab(-1));

  // naru (M16): the mailbox count lives on its tab, so the tab bar keeps the shared copy fresh.
  useMailboxLive();
  const mailboxCount = useMailboxOpenCount();

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const tabList = event.currentTarget.closest('[role="tablist"]');
    if (!tabList) return;

    const tabButtons = Array.from(tabList.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const currentIndex = tabButtons.indexOf(event.currentTarget);
    let nextIndex: number;

    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % tabButtons.length;
    else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + tabButtons.length) % tabButtons.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = tabButtons.length - 1;
    else return;

    event.preventDefault();
    tabButtons[nextIndex]?.focus();
    tabButtons[nextIndex]?.click();
  };

  return (
    <PillBar
      role="tablist"
      aria-label={t('tabs.views', { defaultValue: 'Workspace views' })}
      className="min-w-max border border-border/40 bg-muted/50 shadow-inner shadow-black/[0.025] dark:shadow-black/10"
    >
      {tabs.map((tab, index) => {
        const isActive = tab.id === activeTab;
        const displayLabel = tab.kind === 'builtin' ? t(tab.labelKey) : tab.label;

        return (
          <Fragment key={`${tab.id}-${index}`}>
            {index === builtInTabs.length && pluginTabs.length > 0 && (
              <span aria-hidden="true" className="mx-1 h-4 w-px shrink-0 bg-border" />
            )}
            <Tooltip content={displayLabel} position="bottom">
              <Pill
                role="tab"
                aria-label={displayLabel}
                aria-selected={isActive}
                tabIndex={isActive ? 0 : -1}
                isActive={isActive}
                onClick={() => setActiveTab(tab.id)}
                onKeyDown={handleTabKeyDown}
                className="h-8 max-w-44 px-2.5 py-[5px]"
              >
                {tab.kind === 'builtin' ? (
                  <tab.icon className="h-3.5 w-3.5 shrink-0" strokeWidth={isActive ? 2.2 : 1.8} />
                ) : (
                  <PluginIcon
                    pluginName={tab.pluginName}
                    iconFile={tab.iconFile}
                    className="flex h-3.5 w-3.5 shrink-0 items-center justify-center [&>svg]:h-full [&>svg]:w-full"
                  />
                )}
                <span className={`${isActive ? 'inline max-w-28' : 'hidden'} truncate sm:max-w-36 lg:inline`}>
                  {displayLabel}
                </span>
                {tab.id === 'mailbox' && mailboxCount > 0 && (
                  <span className="rounded-[3px] bg-red-700 px-1 text-[10px] font-semibold leading-[15px] text-white tabular-nums dark:bg-red-500" data-naru-mailbox-count={mailboxCount}>
                    {mailboxCount}
                  </span>
                )}
              </Pill>
            </Tooltip>
          </Fragment>
        );
      })}
    </PillBar>
  );
}
