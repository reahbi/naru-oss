// naru (docs/specs/memory.md §4.6): the one memory switch, in Settings › 모델·에이전트.
// Off: new conversations carry no memory and get no memory tools. Nothing is deleted, and each
// AI's own memory stays off in naru conversations either way.
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsRow from '@/modules/settings/SettingsRow';
import SettingsToggle from '@/modules/settings/SettingsToggle';
import { announceMemoryChanged, memoryApi } from '@/modules/memory/api';

export default function MemorySettingRow() {
  const { t } = useTranslation('settings');
  const [enabled, setEnabled] = useState<boolean | null>(null);

  useEffect(() => {
    memoryApi.settings().then((s) => setEnabled(s.enabled)).catch(() => setEnabled(null));
  }, []);

  if (enabled === null) return null;
  const label = t('memory.label', { defaultValue: 'Share memory between conversations' });
  return (
    <div className="mx-4 mb-3 mt-2 md:mx-6" data-naru="memory-setting">
    <SettingsCard>
      <SettingsRow label={label} description={t('memory.description', { defaultValue: 'Claude, Gemini and Codex see the same memory in each project, and memories nobody needs are tidied away every day. Off: new conversations carry no memory (nothing is deleted). Each AI\'s own memory stays off in naru conversations either way.' })}>
        <SettingsToggle
          checked={enabled}
          ariaLabel={label}
          onChange={async (value) => {
            setEnabled(value);
            try {
              const saved = await memoryApi.setEnabled(value);
              setEnabled(saved.enabled);
              announceMemoryChanged();
            } catch {
              setEnabled(!value);
            }
          }}
        />
      </SettingsRow>
    </SettingsCard>
    </div>
  );
}
