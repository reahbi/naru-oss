import { ChevronRight, ExternalLink } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useTasksSettings } from '@/modules/task-master';
import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsRow from '@/modules/settings/SettingsRow';
import SettingsSection from '@/modules/settings/SettingsSection';
import SettingsToggle from '@/modules/settings/SettingsToggle';

/**
 * Rendered by Settings for Task Master (naru: a block of Settings > Add-ons).
 * naru: when the CLI is missing the stock tab showed a large orange notice;
 * here it is one row, with the install steps folded under it.
 */
export default function TasksSettingsTab() {
  const { t } = useTranslation('settings');
  const {
    tasksEnabled,
    setTasksEnabled,
    isTaskMasterInstalled,
    isCheckingInstallation,
  } = useTasksSettings();

  return (
    <SettingsSection title={t('mainTabs.tasks')}>
      <SettingsCard>
        {isCheckingInstallation ? (
          <div className="flex items-center gap-3 px-4 py-4">
            <div className="h-4 w-4 animate-spin rounded-full border-2 border-primary border-t-transparent" />
            <span className="text-sm text-muted-foreground">{t('tasks.checking')}</span>
          </div>
        ) : isTaskMasterInstalled ? (
          <SettingsRow
            label={t('tasks.settings.enableLabel')}
            description={t('tasks.settings.enableDescription')}
          >
            <SettingsToggle
              checked={tasksEnabled}
              onChange={setTasksEnabled}
              ariaLabel={t('tasks.settings.enableLabel')}
            />
          </SettingsRow>
        ) : (
          <details className="group px-4 py-4" data-naru="taskmaster-missing">
            <summary className="flex cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-foreground">{t('tasks.notInstalled.title')}</div>
                <div className="mt-0.5 text-sm text-muted-foreground">{t('tasks.notInstalled.howTo', { defaultValue: 'How to install' })}</div>
              </div>
              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" aria-hidden />
            </summary>
            <div className="mt-3 space-y-3 text-sm text-muted-foreground">
              <p>{t('tasks.notInstalled.description')}</p>
              <code className="block rounded-lg bg-muted px-3 py-2 font-mono text-sm text-foreground">{t('tasks.notInstalled.installCommand')}</code>
              <div>
                <p className="font-medium text-foreground">{t('tasks.notInstalled.afterInstallation')}</p>
                <ol className="mt-1 list-inside list-decimal space-y-0.5">
                  <li>{t('tasks.notInstalled.steps.restart')}</li>
                  <li>{t('tasks.notInstalled.steps.autoAvailable')}</li>
                  <li>{t('tasks.notInstalled.steps.initCommand')}</li>
                </ol>
              </div>
              <a
                href="https://github.com/eyaltoledano/claude-task-master"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
              >
                {t('tasks.notInstalled.viewOnGitHub')}
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>
          </details>
        )}
      </SettingsCard>
    </SettingsSection>
  );
}
