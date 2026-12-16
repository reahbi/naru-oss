import { useTranslation } from 'react-i18next';

import type { ScheduleModelChoice } from '@/shared/types';
import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsRow from '@/modules/settings/SettingsRow';
import SettingsSection from '@/modules/settings/SettingsSection';
import ComputerOnlyBadge from '@/modules/settings/tabs/naru/ComputerOnlyBadge';
import { ScheduleModelSelect, useProviderCatalogs, useScheduleModelSettings } from '@/modules/schedules/scheduleModels';

const SELECT_CLASS = 'w-52 sm:w-64';

/**
 * naru (2026-12-10; requirement: the Schedules tab of Settings presets a 1st and a 2nd model; specs/everyday-flow.md
 * §5.4.1): what schedules run on when no model was named for them, and who takes over when that one cannot.
 * Two selects and a few plain lines; nothing else to decide here.
 */
export default function SchedulesSettingsTab() {
  const { t } = useTranslation('settings');
  const catalogs = useProviderCatalogs();
  const { settings, save, failed } = useScheduleModelSettings();
  const loading = settings === null;

  const pick = (slot: 'primary' | 'fallback') => (choice: ScheduleModelChoice | null) => {
    if (!settings) return;
    void save({ ...settings, [slot]: choice });
  };

  return (
    <div className="space-y-8" data-naru="schedules-settings">
      <SettingsSection
        badge={<ComputerOnlyBadge group="schedule-model" />}
        title={t('naru.schedules.modelsTitle')}
        description={t('naru.schedules.modelsDescription')}
      >
        <SettingsCard divided>
          <SettingsRow label={t('naru.schedules.primaryLabel')} description={t('naru.schedules.primaryDescription')} className="py-3">
            <ScheduleModelSelect
              value={settings?.primary ?? null}
              onChange={pick('primary')}
              catalogs={catalogs}
              emptyLabel={t('naru.schedules.primaryEmpty')}
              ariaLabel={t('naru.schedules.primaryLabel')}
              disabled={loading}
              className={SELECT_CLASS}
            />
          </SettingsRow>
          <SettingsRow label={t('naru.schedules.fallbackLabel')} description={t('naru.schedules.fallbackDescription')} className="py-3">
            <ScheduleModelSelect
              value={settings?.fallback ?? null}
              onChange={pick('fallback')}
              catalogs={catalogs}
              emptyLabel={t('naru.schedules.fallbackEmpty')}
              ariaLabel={t('naru.schedules.fallbackLabel')}
              disabled={loading}
              className={SELECT_CLASS}
            />
          </SettingsRow>
        </SettingsCard>
        {failed && <p className="mt-2 text-sm text-red-600 dark:text-red-400" role="alert">{t('naru.schedules.saveFailed')}</p>}
        <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-muted-foreground" data-naru="schedules-rules">
          <li>{t('naru.schedules.ruleNamed')}</li>
          <li>{t('naru.schedules.ruleOtherAi')}</li>
          <li>{t('naru.schedules.ruleOrder')}</li>
          <li>{t('naru.schedules.ruleNew')}</li>
        </ul>
      </SettingsSection>
    </div>
  );
}
