import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { getLocaleMeta } from '@shared/locales';
import { authenticatedFetch } from '@/shared/api';
import { Button, Input } from '@/shared/ui';
import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsRow from '@/modules/settings/SettingsRow';
import SettingsSection from '@/modules/settings/SettingsSection';

import DeckSection from './DeckSection';

type ComputerInfo = { id: string; name: string; icon: string; platform: string; version: string; tsHost: string | null };
type NaruVersion = { commit: string; date: string; subject: string; restartNeeded: boolean };

const PLATFORM_LABELS: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };

/** naru (M3): the naru server this screen talks to — its name (shown on the other computers and in the desktop app) and identity. */
export default function ComputerSettingsTab() {
  const { t, i18n } = useTranslation('settings');
  const locale = getLocaleMeta(i18n.language).bcp47;
  const [info, setInfo] = useState<ComputerInfo | null>(null);
  const [name, setName] = useState('');
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [naru, setNaru] = useState<NaruVersion | null>(null);

  useEffect(() => {
    let cancelled = false;
    void authenticatedFetch('/api/computer')
      .then((response) => (response.ok ? response.json() : null))
      .then((body: ComputerInfo | null) => {
        if (cancelled || !body) return;
        setInfo(body);
        setName(body.name);
      })
      .catch(() => {});
    // naru's own version is the git commit of this computer's clone (Settings > Update).
    void authenticatedFetch('/api/naru-update/version')
      .then((response) => (response.ok ? response.json() : null))
      .then((body: NaruVersion | null) => {
        if (!cancelled && body?.commit) setNaru(body);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const save = async () => {
    setStatus('saving');
    const response = await authenticatedFetch('/api/computer', { method: 'PATCH', body: JSON.stringify({ name }) }).catch(() => null);
    if (!response?.ok) {
      setStatus('error');
      return;
    }
    const body = (await response.json()) as ComputerInfo;
    setInfo(body);
    setName(body.name);
    setStatus('saved');
  };

  const trimmed = name.trim();

  return (
    <div className="space-y-8">
      <SettingsSection title={t('naru.computer.title')} description={t('naru.computer.description')}>
        <SettingsCard divided>
          <div className="space-y-2 px-4 py-4">
            <label htmlFor="naru-computer-name" className="text-sm font-medium text-foreground">{t('naru.computer.name')}</label>
            <div className="flex gap-2">
              <Input
                id="naru-computer-name"
                value={name}
                maxLength={60}
                onChange={(event) => {
                  setName(event.target.value);
                  setStatus('idle');
                }}
                disabled={!info}
              />
              <Button onClick={() => void save()} disabled={!info || !trimmed || trimmed === info.name || status === 'saving'}>
                {t('naru.save')}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {status === 'saved' ? t('naru.computer.saved') : status === 'error' ? t('naru.computer.saveFailed') : t('naru.computer.nameHint')}
            </p>
          </div>
          <SettingsRow label={t('naru.computer.platform')}>
            <span className="text-sm text-muted-foreground">{info ? PLATFORM_LABELS[info.platform] ?? info.platform : '…'}</span>
          </SettingsRow>
          <SettingsRow label={t('naru.computer.version')} description={naru ? naru.subject : undefined}>
            <span className="text-sm tabular-nums text-muted-foreground">
              {naru ? `${naru.commit.slice(0, 7)} · ${new Date(naru.date).toLocaleDateString(locale)}` : '…'}
            </span>
          </SettingsRow>
          <SettingsRow label={t('naru.computer.baseVersion')}>
            <span className="text-sm tabular-nums text-muted-foreground">{info?.version ?? '…'}</span>
          </SettingsRow>
          <SettingsRow label={t('naru.computer.address')} description={t('naru.computer.addressHint')}>
            <span className="break-all text-sm text-muted-foreground">{info ? info.tsHost ?? t('naru.computer.noAddress') : '…'}</span>
          </SettingsRow>
          <SettingsRow label={t('naru.computer.id')}>
            <code className="text-xs text-muted-foreground">{info?.id ?? '…'}</code>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
      <DeckSection />
    </div>
  );
}
