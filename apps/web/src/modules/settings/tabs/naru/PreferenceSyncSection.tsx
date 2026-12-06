import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsRow from '@/modules/settings/SettingsRow';
import SettingsSection from '@/modules/settings/SettingsSection';
import SettingsToggle from '@/modules/settings/SettingsToggle';
import { readPreferenceSync, setPreferencesSeparate, subscribeToUserPreferences, type PreferenceSync } from '@/shared/userSettings';

/**
 * naru (one-settings): every computer's screen uses one set of settings kept
 * on the hub; a desktop app can opt out and keep its own ("이 앱만 따로").
 */
export default function PreferenceSyncSection() {
  const { t } = useTranslation('settings');
  const [sync, setSync] = useState<PreferenceSync | null>(() => readPreferenceSync());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => subscribeToUserPreferences(() => setSync(readPreferenceSync())), []);

  const toggle = async (separate: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await setPreferencesSeparate(separate);
      setSync(readPreferenceSync());
    } catch (cause) {
      setError(t('naru.prefSync.failed', { message: (cause as Error).message }));
    } finally {
      setBusy(false);
    }
  };

  const app = sync?.app ?? null;

  return (
    <div data-settings-section="shared-settings">
      <SettingsSection title={t('naru.prefSync.title')} description={t('naru.prefSync.sharedDescription')}>
        <SettingsCard divided>
          {!sync && (
            <p className="px-4 py-4 text-sm text-muted-foreground">{t('naru.prefSync.oldServer')}</p>
          )}
          {sync && app && (
            <SettingsRow
              label={t('naru.prefSync.separateLabel')}
              description={t(app.separate ? 'naru.prefSync.separateOnHint' : 'naru.prefSync.separateOffHint', { name: app.name })}
            >
              <SettingsToggle
                checked={app.separate}
                onChange={(value) => void toggle(value)}
                ariaLabel={t('naru.prefSync.separateLabel')}
                disabled={busy || Boolean(sync.offline)}
              />
            </SettingsRow>
          )}
          {sync && !app && (
            <p className="px-4 py-4 text-sm text-muted-foreground">{t('naru.prefSync.browserHint')}</p>
          )}
          {sync?.offline && (
            <p className="px-4 py-3 text-sm text-amber-700 dark:text-amber-400">{t('naru.prefSync.offline')}</p>
          )}
          {error && <p className="px-4 py-3 text-sm text-destructive">{error}</p>}
          <p className="px-4 py-3 text-xs text-muted-foreground">{t('naru.prefSync.notHere')}</p>
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}
