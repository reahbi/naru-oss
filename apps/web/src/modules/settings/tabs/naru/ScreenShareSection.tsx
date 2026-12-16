import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { authenticatedFetch } from '@/shared/api';
import { ScreenShareRow } from '@/modules/side-view';
import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsSection from '@/modules/settings/SettingsSection';

/**
 * naru (docs/specs/computer-screen.md §9): "컴퓨터 화면 공유" in Settings › 연결 — this
 * computer and every connected working computer, each with its state and one [켜기].
 * A computer added below shows up here, so "add it, then decide to share its screen" is
 * one screen.
 */
export default function ScreenShareSection({ computers }: { computers: Array<{ id: string; name: string }> }) {
  const { t } = useTranslation('settings');
  const [ownName, setOwnName] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void authenticatedFetch('/api/computer')
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { name?: string } | null) => {
        if (!cancelled) setOwnName(body?.name || t('naru.screenShare.thisComputer'));
      })
      .catch(() => {
        if (!cancelled) setOwnName(t('naru.screenShare.thisComputer'));
      });
    return () => {
      cancelled = true;
    };
  }, [t]);

  return (
    <SettingsSection title={t('naru.screenShare.title')} description={t('naru.screenShare.description')}>
      <SettingsCard divided>
        {ownName ? <ScreenShareRow computerId={null} name={ownName} /> : <div className="px-4 py-4 text-sm text-muted-foreground">…</div>}
        {computers.map((computer) => <ScreenShareRow key={computer.id} computerId={computer.id} name={computer.name} />)}
      </SettingsCard>
      <p className="mt-2 text-xs text-muted-foreground" data-naru="screen-share-caution">{t('naru.screenShare.caution')}</p>
    </SettingsSection>
  );
}
