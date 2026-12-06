import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsRow from '@/modules/settings/SettingsRow';
import SettingsSection from '@/modules/settings/SettingsSection';
import SettingsToggle from '@/modules/settings/SettingsToggle';
import { SHARED_GROUP_IDS, useSharedSettings, type SharedGroupId } from '@/shared/sharedSettings';

/**
 * naru (one-settings §2): the settings this computer's own server runs on follow the
 * hub; each can be kept as this computer's own. Off is the default for all of them, so
 * a person never has to touch this unless one computer should behave differently.
 */
export default function ComputerOverridesSection() {
  const { t } = useTranslation('settings');
  const { status, setOverride } = useSharedSettings();
  const [busy, setBusy] = useState<SharedGroupId | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!status || status.where === 'none') return null;

  const toggle = async (group: SharedGroupId, on: boolean) => {
    setBusy(group);
    setError(null);
    try {
      await setOverride(group, on);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div data-settings-section="computer-only">
      <SettingsSection
        title={t('naru.computerOnly.title')}
        description={t(status.where === 'this' ? 'naru.computerOnly.hubDescription' : 'naru.computerOnly.description')}
      >
        {status.where === 'hub' && (
          <SettingsCard divided>
            {SHARED_GROUP_IDS.map((group) => (
              <SettingsRow
                key={group}
                label={t(`naru.computerOnly.groups.${group}.label`)}
                description={t(status.overrides[group] ? 'naru.computerOnly.onHint' : `naru.computerOnly.groups.${group}.where`)}
              >
                <SettingsToggle
                  checked={Boolean(status.overrides[group])}
                  onChange={(on) => void toggle(group, on)}
                  ariaLabel={t('naru.computerOnly.toggleFor', { name: t(`naru.computerOnly.groups.${group}.label`) })}
                  disabled={busy !== null || Boolean(status.offline)}
                />
              </SettingsRow>
            ))}
            {status.offline && <p className="px-4 py-3 text-sm text-amber-700 dark:text-amber-400">{t('naru.computerOnly.offline')}</p>}
            {error && <p className="px-4 py-3 text-sm text-destructive" role="alert">{error}</p>}
          </SettingsCard>
        )}
      </SettingsSection>
    </div>
  );
}
