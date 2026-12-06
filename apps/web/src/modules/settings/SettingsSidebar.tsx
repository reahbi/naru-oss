import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/shared/utils';
import { PillBar, Pill } from '@/shared/ui';
import { SETTINGS_MAIN_TABS, SETTINGS_TAB_GROUPS } from '@/shared/constants';
import type { SettingsMainTab } from '@/shared/types';

type SettingsSidebarProps = {
  activeTab: SettingsMainTab;
  onChange: (tab: SettingsMainTab) => void;
};

/**
 * Rendered by Settings to switch between the settings dialog's main sections.
 * naru: the tabs sit under four small headings (computers, work, screen &
 * input, more), from the same list the command palette uses.
 */
export default function SettingsSidebar({ activeTab, onChange }: SettingsSidebarProps) {
  const { t } = useTranslation('settings');

  return (
    <>
      {/* Desktop sidebar */}
      <aside className="hidden w-56 flex-shrink-0 overflow-y-auto border-r border-border bg-muted/30 md:flex md:flex-col">
        <nav className="flex flex-col gap-0.5 p-3">
          {SETTINGS_TAB_GROUPS.map((group, index) => (
            <Fragment key={group}>
              <div
                className={cn('px-3 pb-1 text-xs font-medium text-muted-foreground/80', index === 0 ? 'pt-1' : 'pt-4')}
                data-naru-settings-group={group}
              >
                {t(`tabGroups.${group}`)}
              </div>
              {SETTINGS_MAIN_TABS.filter((item) => item.group === group).map((item) => {
                const Icon = item.icon;
                const isActive = activeTab === item.id;

                return (
                  <button
                    key={item.id}
                    data-naru-settings-tab={item.id}
                    onClick={() => onChange(item.id)}
                    aria-current={isActive ? 'page' : undefined}
                    className={cn(
                      'flex items-center gap-3 rounded-lg px-3 py-2 text-left text-sm font-medium transition-colors duration-150',
                      isActive
                        ? 'bg-accent text-accent-foreground'
                        : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground active:bg-accent/50',
                    )}
                  >
                    <Icon className="h-4 w-4 flex-shrink-0" />
                    {t(item.labelKey)}
                  </button>
                );
              })}
            </Fragment>
          ))}
        </nav>
      </aside>

      {/* Mobile horizontal nav — pill bar */}
      <div className="flex-shrink-0 border-b border-border px-3 py-2 md:hidden">
        <PillBar className="scrollbar-hide w-full overflow-x-auto">
          {SETTINGS_MAIN_TABS.map((item) => {
            const Icon = item.icon;

            return (
              <Pill
                key={item.id}
                data-naru-settings-tab={item.id}
                isActive={activeTab === item.id}
                onClick={() => onChange(item.id)}
                className="flex-shrink-0"
              >
                <Icon className="h-3.5 w-3.5" />
                {t(item.labelKey)}
              </Pill>
            );
          })}
        </PillBar>
      </div>
    </>
  );
}
