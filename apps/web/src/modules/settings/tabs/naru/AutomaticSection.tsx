import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import SettingsCard from '@/modules/settings/SettingsCard';
import ComputerOnlyBadge from '@/modules/settings/tabs/naru/ComputerOnlyBadge';
import SettingsRow from '@/modules/settings/SettingsRow';
import SettingsSection from '@/modules/settings/SettingsSection';
import SettingsToggle from '@/modules/settings/SettingsToggle';
import { authenticatedFetch } from '@/shared/api';

/**
 * naru: what naru does on its own (Settings > About). All of it is always on,
 * except resuming after the weekly plan limit (2026-11-29), which is off until
 * the user turns it on: the weekly reset can be days away.
 */
export default function AutomaticSection() {
  const { t } = useTranslation('settings');
  const [resumeAfterWeekly, setResumeAfterWeekly] = useState<boolean | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);

  useEffect(() => {
    void authenticatedFetch('/api/naru/limit-resume')
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { resumeAfterWeekly?: unknown } | null) => setResumeAfterWeekly(body?.resumeAfterWeekly === true))
      .catch(() => setResumeAfterWeekly(false));
  }, []);

  const saveResumeAfterWeekly = async (value: boolean) => {
    const previous = resumeAfterWeekly;
    setResumeAfterWeekly(value);
    setSaveFailed(false);
    const response = await authenticatedFetch('/api/naru/limit-resume', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resumeAfterWeekly: value }),
    }).catch(() => null);
    if (!response?.ok) {
      setResumeAfterWeekly(previous);
      setSaveFailed(true);
    }
  };

  const alwaysOn = (
    <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-xs text-emerald-700 dark:text-emerald-300">{t('naru.work.alwaysOn')}</span>
  );

  return (
    <SettingsSection title={t('naru.work.automaticTitle')} description={t('naru.work.automaticDescription')}>
      <SettingsCard divided>
        <SettingsRow label={t('naru.work.automatic.limitResume.label')} description={t('naru.work.automatic.limitResume.description')}>
          {alwaysOn}
        </SettingsRow>
        <SettingsRow
          badge={<ComputerOnlyBadge group="limit-resume" />}
          label={t('naru.work.automatic.weeklyResume.label')}
          description={saveFailed
            ? `${t('naru.work.automatic.weeklyResume.description')} ${t('naru.work.automatic.weeklyResume.failed')}`
            : t('naru.work.automatic.weeklyResume.description')}
        >
          <SettingsToggle
            checked={resumeAfterWeekly === true}
            onChange={(value) => void saveResumeAfterWeekly(value)}
            ariaLabel={t('naru.work.automatic.weeklyResume.label')}
            disabled={resumeAfterWeekly === null}
          />
        </SettingsRow>
        {(['turnRecovery', 'sessionLock'] as const).map((key) => (
          <SettingsRow key={key} label={t(`naru.work.automatic.${key}.label`)} description={t(`naru.work.automatic.${key}.description`)}>
            {alwaysOn}
          </SettingsRow>
        ))}
      </SettingsCard>
    </SettingsSection>
  );
}
