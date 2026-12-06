import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { authenticatedFetch } from '@/shared/api';
import { Button, Pill, PillBar } from '@/shared/ui';
import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsRow from '@/modules/settings/SettingsRow';
import SettingsSection from '@/modules/settings/SettingsSection';
import SettingsToggle from '@/modules/settings/SettingsToggle';

/** Server: modules/deck/deck.service.ts DeckSettings. */
type DeckSettings = {
  style: 'sumuk' | 'plain';
  ground: 'hanji' | 'ink';
  titleFont: 'sans' | 'gungseo';
  nightInk: boolean;
  idleStrip: 'landscape' | 'count' | 'clock';
  scope: 'all' | 'local';
  keepSeats: boolean;
  seenHours: 1 | 3 | 24;
  finishBanner: boolean;
  noteStay: boolean;
  sideBottom: 'usage' | 'clock' | 'running' | 'blank';
  finishSummary: boolean;
  stripJoined: boolean;
  hidden: Array<{ key: string; at: string }>;
};
type DeckStatus = { pluginInstalled: boolean; connected: boolean; seenAt: string | null };

/** The four looks of §6.1 as one choice: 일반, 한지, 한지 궁서, 먹. */
const LOOKS = [
  { id: 'plain', value: { style: 'plain' } },
  { id: 'hanji', value: { style: 'sumuk', ground: 'hanji', titleFont: 'sans' } },
  { id: 'gungseo', value: { style: 'sumuk', ground: 'hanji', titleFont: 'gungseo' } },
  { id: 'ink', value: { style: 'sumuk', ground: 'ink', titleFont: 'sans' } },
] as const satisfies ReadonlyArray<{ id: string; value: Partial<DeckSettings> }>;

const lookOf = (s: DeckSettings) => (s.style === 'plain' ? 'plain' : s.ground === 'ink' ? 'ink' : s.titleFont === 'gungseo' ? 'gungseo' : 'hanji');

const SELECT = 'w-full touch-manipulation rounded-lg border border-input bg-card p-2.5 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-60 sm:w-44';

/**
 * naru (M15, docs/specs/deck.md §10): Settings > Computer > Deck — shown on the computer
 * the Mirabox deck is plugged into (the naru deck plugin is installed, or a deck read
 * the settings in the last minute). Saved on this computer; the deck plugin follows.
 */
export default function DeckSection() {
  const { t } = useTranslation('settings');
  const [status, setStatus] = useState<DeckStatus | null>(null);
  const [settings, setSettings] = useState<DeckSettings | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const response = await authenticatedFetch('/api/deck/status').catch(() => null);
      const body = response?.ok ? ((await response.json()) as DeckStatus) : null;
      if (cancelled) return;
      setStatus(body);
      if (body && (body.pluginInstalled || body.seenAt) && !settings) {
        const saved = await authenticatedFetch('/api/deck/settings').catch(() => null);
        if (!cancelled && saved?.ok) setSettings((await saved.json()) as DeckSettings);
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
    // Loaded once; the status line refreshes on its own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!status || !(status.pluginInstalled || status.seenAt)) return null;

  const save = async (change: Partial<DeckSettings>) => {
    if (!settings) return;
    const previous = settings;
    setSettings({ ...settings, ...change });
    const response = await authenticatedFetch('/api/deck/settings', { method: 'PUT', body: JSON.stringify(change) }).catch(() => null);
    setSettings(response?.ok ? ((await response.json()) as DeckSettings) : previous);
  };

  const look = settings ? lookOf(settings) : 'hanji';
  const plain = look === 'plain';

  return (
    <SettingsSection title={t('naru.deck.title')} description={t('naru.deck.description')}>
      <div data-naru="deck-settings" className="space-y-4">
        <SettingsCard divided>
          <SettingsRow label={t('naru.deck.status')}>
            <span className="flex items-center gap-2 text-sm text-muted-foreground">
              <span className={status.connected ? 'h-2 w-2 rounded-full bg-emerald-500' : 'h-2 w-2 rounded-full bg-muted-foreground/40'} />
              {status.connected ? t('naru.deck.connected') : status.pluginInstalled ? t('naru.deck.notConnected') : t('naru.deck.notConnectedNoPlugin')}
            </span>
          </SettingsRow>
          <div className="space-y-2 px-4 py-4">
            <div className="text-sm font-medium text-foreground">{t('naru.deck.look')}</div>
            <PillBar role="radiogroup" aria-label={t('naru.deck.look')}>
              {LOOKS.map((option) => (
                <Pill key={option.id} role="radio" aria-checked={look === option.id} isActive={look === option.id} onClick={() => void save(option.value)} disabled={!settings}>
                  {t(`naru.deck.looks.${option.id}`)}
                </Pill>
              ))}
            </PillBar>
            <p className="text-sm text-muted-foreground">{t(`naru.deck.lookHints.${look}`)}</p>
          </div>
          {(look === 'hanji' || look === 'gungseo') && (
            <SettingsRow label={t('naru.deck.nightInk')} description={t('naru.deck.nightInkHint')}>
              <SettingsToggle checked={Boolean(settings?.nightInk)} onChange={(value) => void save({ nightInk: value })} ariaLabel={t('naru.deck.nightInk')} disabled={!settings} />
            </SettingsRow>
          )}
          <SettingsRow label={t('naru.deck.stripJoined')} description={t('naru.deck.stripJoinedHint')}>
            <SettingsToggle checked={settings?.stripJoined !== false} onChange={(value) => void save({ stripJoined: value })} ariaLabel={t('naru.deck.stripJoined')} disabled={!settings} />
          </SettingsRow>
          <SettingsRow label={t('naru.deck.idleStrip')} description={t('naru.deck.idleStripHint')}>
            <select
              value={plain && settings?.idleStrip === 'landscape' ? 'count' : settings?.idleStrip ?? 'landscape'}
              disabled={!settings}
              onChange={(event) => void save({ idleStrip: event.target.value as DeckSettings['idleStrip'] })}
              aria-label={t('naru.deck.idleStrip')}
              className={SELECT}
            >
              {!plain && <option value="landscape">{t('naru.deck.idle.landscape')}</option>}
              <option value="count">{t('naru.deck.idle.count')}</option>
              <option value="clock">{t('naru.deck.idle.clock')}</option>
            </select>
          </SettingsRow>
        </SettingsCard>

        <SettingsCard divided>
          <SettingsRow label={t('naru.deck.finishSummary')} description={t('naru.deck.finishSummaryHint')}>
            <SettingsToggle checked={settings?.finishSummary !== false} onChange={(value) => void save({ finishSummary: value })} ariaLabel={t('naru.deck.finishSummary')} disabled={!settings} />
          </SettingsRow>
          <SettingsRow label={t('naru.deck.finishBanner')} description={t('naru.deck.finishBannerHint')}>
            <SettingsToggle checked={settings?.finishBanner !== false} onChange={(value) => void save({ finishBanner: value })} ariaLabel={t('naru.deck.finishBanner')} disabled={!settings} />
          </SettingsRow>
          <SettingsRow label={t('naru.deck.noteStay')} description={t('naru.deck.noteStayHint')}>
            <SettingsToggle checked={settings?.noteStay !== false} onChange={(value) => void save({ noteStay: value })} ariaLabel={t('naru.deck.noteStay')} disabled={!settings || settings.finishBanner === false} />
          </SettingsRow>
          <SettingsRow label={t('naru.deck.hidden')} description={t('naru.deck.hiddenHint')}>
            <div className="flex items-center gap-3">
              <span className="text-sm tabular-nums text-muted-foreground">{t('naru.deck.hiddenCount', { count: settings?.hidden?.length ?? 0 })}</span>
              <Button variant="outline" size="sm" onClick={() => void save({ hidden: [] })} disabled={!settings?.hidden?.length}>
                {t('naru.deck.unhideAll')}
              </Button>
            </div>
          </SettingsRow>
          <SettingsRow label={t('naru.deck.keepSeats')} description={t('naru.deck.keepSeatsHint')}>
            <SettingsToggle checked={settings?.keepSeats !== false} onChange={(value) => void save({ keepSeats: value })} ariaLabel={t('naru.deck.keepSeats')} disabled={!settings} />
          </SettingsRow>
          <SettingsRow label={t('naru.deck.scope')}>
            <select value={settings?.scope ?? 'all'} disabled={!settings} onChange={(event) => void save({ scope: event.target.value === 'local' ? 'local' : 'all' })} aria-label={t('naru.deck.scope')} className={SELECT}>
              <option value="all">{t('naru.deck.scopes.all')}</option>
              <option value="local">{t('naru.deck.scopes.local')}</option>
            </select>
          </SettingsRow>
          <SettingsRow label={t('naru.deck.seenHours')} description={t('naru.deck.seenHoursHint')}>
            <select value={settings?.seenHours ?? 3} disabled={!settings} onChange={(event) => void save({ seenHours: Number(event.target.value) as DeckSettings['seenHours'] })} aria-label={t('naru.deck.seenHours')} className={SELECT}>
              {[1, 3, 24].map((hours) => <option key={hours} value={hours}>{t('naru.deck.hours', { count: hours })}</option>)}
            </select>
          </SettingsRow>
          <SettingsRow label={t('naru.deck.sideBottom')} description={t('naru.deck.sideBottomHint')}>
            <select value={settings?.sideBottom ?? 'usage'} disabled={!settings} onChange={(event) => void save({ sideBottom: event.target.value as DeckSettings['sideBottom'] })} aria-label={t('naru.deck.sideBottom')} className={SELECT}>
              <option value="usage">{t('naru.deck.side.usage')}</option>
              <option value="clock">{t('naru.deck.side.clock')}</option>
              <option value="running">{t('naru.deck.side.running')}</option>
              <option value="blank">{t('naru.deck.side.blank')}</option>
            </select>
          </SettingsRow>
        </SettingsCard>
      </div>
    </SettingsSection>
  );
}
