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
  style: 'theme' | 'sumuk' | 'plain';
  ground: 'hanji' | 'ink';
  titleFont: 'sans' | 'gungseo';
  nightInk: boolean;
  idleStrip: 'landscape' | 'count' | 'clock';
  scope: 'all' | 'local';
  order: 'recent' | 'urgent';
  keepSeats: boolean;
  seenHours: 1 | 3 | 24;
  finishBanner: boolean;
  noteStay: boolean;
  sideBottom: 'usage' | 'clock' | 'running' | 'blank';
  finishSummary: boolean;
  stripJoined: boolean;
  hidden: Array<{ key: string; at: string }>;
};
type SummaryMode = 'physical-strip' | 'virtual-strip' | 'infobar-overlay' | 'full-overlay';
type DeckLocalSettings = {
  deviceId: string;
  profileOverride: string | null;
  summaryMode: SummaryMode | null;
  pcToastOnPick: boolean;
};
type DeckStatus = { pluginInstalled: boolean; connected: boolean; seenAt: string | null };
type PreviewDeviceId = 'mirabox-n4pro' | 'elgato-mk2' | 'elgato-mini' | 'elgato-neo' | 'elgato-xl';
type DeckPreview = {
  device: PreviewDeviceId;
  cols: number;
  rows: number;
  keys: string[];
  home?: string;
  strip: string[];
  infobar?: string | null;
};

/** The looks of §6.1 as one choice: naru's theme (§21), 일반, 한지, 한지 궁서, 먹. */
const LOOKS = [
  { id: 'theme', value: { style: 'theme' } },
  { id: 'plain', value: { style: 'plain' } },
  { id: 'hanji', value: { style: 'sumuk', ground: 'hanji', titleFont: 'sans' } },
  { id: 'gungseo', value: { style: 'sumuk', ground: 'hanji', titleFont: 'gungseo' } },
  { id: 'ink', value: { style: 'sumuk', ground: 'ink', titleFont: 'sans' } },
] as const satisfies ReadonlyArray<{ id: string; value: Partial<DeckSettings> }>;

const PREVIEW_DEVICES: ReadonlyArray<{ id: PreviewDeviceId; tier: 1 | 2 }> = [
  { id: 'mirabox-n4pro', tier: 1 },
  { id: 'elgato-mk2', tier: 2 },
  { id: 'elgato-mini', tier: 2 },
  { id: 'elgato-neo', tier: 2 },
  { id: 'elgato-xl', tier: 2 },
];

const lookOf = (s: DeckSettings) => (s.style === 'theme' ? 'theme' : s.style === 'plain' ? 'plain' : s.ground === 'ink' ? 'ink' : s.titleFont === 'gungseo' ? 'gungseo' : 'hanji');

const SELECT = 'w-full touch-manipulation rounded-lg border border-input bg-card p-2.5 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-60 sm:w-44';

/**
 * naru (M15 · D4 deck-universal §6.4): Settings > Computer > Deck.
 * Always gently visible as an optional capability ("no deck needed, great if you have one"):
 *  - When no deck/plugin is installed: shows a compact optional intro card with 1-click plugin install & AI setup hint.
 *  - When installed/connected: shows live device preview, tier badge, per-device summary mode, and shared deck settings.
 */
export default function DeckSection() {
  const { t, i18n } = useTranslation('settings');
  const [status, setStatus] = useState<DeckStatus | null>(null);
  const [settings, setSettings] = useState<DeckSettings | null>(null);
  const [localSettings, setLocalSettings] = useState<DeckLocalSettings | null>(null);
  const [previewDevice, setPreviewDevice] = useState<PreviewDeviceId>('mirabox-n4pro');
  const [preview, setPreview] = useState<DeckPreview | null>(null);
  const [installing, setInstalling] = useState(false);
  const [installNote, setInstallNote] = useState<string | null>(null);

  const hasDeck = Boolean(status && (status.pluginInstalled || status.seenAt));

  useEffect(() => {
    let cancelled = false;
    const loadStatus = async () => {
      const response = await authenticatedFetch('/api/deck/status').catch(() => null);
      const body = response?.ok ? ((await response.json()) as DeckStatus) : null;
      if (!cancelled) setStatus(body);
    };
    void loadStatus();
    const timer = window.setInterval(() => void loadStatus(), 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (!hasDeck) return undefined;
    let cancelled = false;
    const loadSettings = async () => {
      const [saved, localRes] = await Promise.all([
        authenticatedFetch('/api/deck/settings').catch(() => null),
        authenticatedFetch('/api/deck/local/default').catch(() => null),
      ]);
      if (cancelled) return;
      if (saved?.ok) setSettings((await saved.json()) as DeckSettings);
      if (localRes?.ok) setLocalSettings((await localRes.json()) as DeckLocalSettings);
    };
    void loadSettings();
    return () => { cancelled = true; };
  }, [hasDeck]);

  useEffect(() => {
    if (!hasDeck) return undefined;
    let cancelled = false;
    const lang = i18n.language?.startsWith('en') ? 'en' : 'ko';
    authenticatedFetch(`/api/deck/preview?device=${encodeURIComponent(previewDevice)}&lang=${lang}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => { if (!cancelled && data) setPreview(data as DeckPreview); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [hasDeck, previewDevice, settings?.style, settings?.ground, settings?.titleFont, i18n.language]);

  if (!status) return null;

  const installPlugin = async () => {
    setInstalling(true);
    setInstallNote(null);
    try {
      const res = await authenticatedFetch('/api/deck/setup', { method: 'POST' });
      const body = (await res.json().catch(() => ({}))) as { installed?: boolean; version?: string; error?: string };
      if (!res.ok) {
        setInstallNote(body.error || t('naru.deck.installFailed'));
      } else {
        setInstallNote(t('naru.deck.installDone', { version: body.version || '' }));
        const nextStatus = await authenticatedFetch('/api/deck/status').catch(() => null);
        if (nextStatus?.ok) setStatus((await nextStatus.json()) as DeckStatus);
      }
    } catch {
      setInstallNote(t('naru.deck.installFailed'));
    } finally {
      setInstalling(false);
    }
  };

  // Optional onboarding card for users who do not have a deck connected yet.
  if (!hasDeck) {
    return (
      <SettingsSection title={t('naru.deck.optionalTitle')} description={t('naru.deck.optionalDescription')}>
        <div data-naru="deck-onboarding" className="space-y-3">
          <SettingsCard divided>
            <div className="space-y-3 px-4 py-4">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="rounded-full bg-emerald-500/10 px-2.5 py-0.5 font-medium text-emerald-700 dark:text-emerald-300">
                  {t('naru.deck.tier1Badge')}
                </span>
                <span className="rounded-full bg-muted px-2.5 py-0.5 font-medium text-muted-foreground">
                  {t('naru.deck.tier2Badge')}
                </span>
              </div>
              <p className="text-sm text-muted-foreground">{t('naru.deck.optionalBody')}</p>
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <Button variant="outline" size="sm" onClick={() => void installPlugin()} disabled={installing}>
                  {installing ? t('naru.deck.installing') : t('naru.deck.installPlugin')}
                </Button>
                <span className="text-xs text-muted-foreground">{t('naru.deck.aiSetupHint')}</span>
              </div>
              {installNote && <p className="text-xs text-foreground">{installNote}</p>}
            </div>
          </SettingsCard>
        </div>
      </SettingsSection>
    );
  }

  const save = async (change: Partial<DeckSettings>) => {
    if (!settings) return;
    const previous = settings;
    setSettings({ ...settings, ...change });
    const response = await authenticatedFetch('/api/deck/settings', { method: 'PUT', body: JSON.stringify(change) }).catch(() => null);
    setSettings(response?.ok ? ((await response.json()) as DeckSettings) : previous);
  };

  const saveLocal = async (change: Partial<DeckLocalSettings>) => {
    const previous = localSettings ?? { deviceId: 'default', profileOverride: null, summaryMode: null, pcToastOnPick: false };
    setLocalSettings({ ...previous, ...change });
    const response = await authenticatedFetch('/api/deck/local/default', { method: 'PUT', body: JSON.stringify(change) }).catch(() => null);
    setLocalSettings(response?.ok ? ((await response.json()) as DeckLocalSettings) : previous);
  };

  const look = settings ? lookOf(settings) : 'hanji';
  const plain = look === 'plain';
  const activeTier = PREVIEW_DEVICES.find((d) => d.id === previewDevice)?.tier ?? 1;

  return (
    <SettingsSection title={t('naru.deck.title')} description={t('naru.deck.description')}>
      <div data-naru="deck-settings" className="space-y-4">
        {installNote && (
          <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs text-foreground">
            {installNote}
          </div>
        )}
        {/* Live device preview + tier badge */}
        {preview && (
          <SettingsCard>
            <div className="space-y-3 px-4 py-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  {PREVIEW_DEVICES.map((item) => (
                    <button key={item.id} type="button" onClick={() => setPreviewDevice(item.id)}
                      className={previewDevice === item.id
                        ? 'rounded-md bg-primary px-2 py-0.5 text-xs text-primary-foreground'
                        : 'rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground hover:bg-accent'}>
                      {t(`themeBoard.preview.deckDevice.${item.id}`)}
                    </button>
                  ))}
                </div>
                <span className={activeTier === 1
                  ? 'rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300'
                  : 'rounded-full bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300'}>
                  {activeTier === 1 ? t('naru.deck.verifiedLabel') : t('naru.deck.experimentalLabel')}
                </span>
              </div>
              <div className="flex items-center justify-center gap-3 rounded-xl bg-muted/60 p-3">
                {preview.home && (
                  <div className="w-16 flex-shrink-0 rounded-xl bg-[#121110] p-1.5 shadow">
                    <img src={preview.home} alt="" className="aspect-square w-full rounded-[12%]" />
                  </div>
                )}
                <div className="min-w-0 flex-1 max-w-[420px] rounded-2xl bg-[#121110] p-2.5 shadow">
                  <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${preview.cols}, minmax(0, 1fr))` }}>
                    {preview.keys.map((src, idx) => (
                      <img key={idx} src={src} alt="" className="aspect-square w-full rounded-[12%]" />
                    ))}
                  </div>
                  {preview.strip.length > 0 && (
                    <div className="mt-1.5 flex overflow-hidden rounded" style={{ aspectRatio: '8 / 1' }}>
                      {preview.strip.map((src, idx) => <img key={idx} src={src} alt="" className="h-full w-1/4" />)}
                    </div>
                  )}
                  {preview.infobar && (
                    <div className="mx-auto mt-2 w-[56%] overflow-hidden rounded" style={{ aspectRatio: '232 / 50' }}>
                      <img src={preview.infobar} alt="" className="h-full w-full" />
                    </div>
                  )}
                </div>
              </div>
            </div>
          </SettingsCard>
        )}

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
          {(look === 'theme' || look === 'hanji' || look === 'gungseo') && (
            <SettingsRow label={t(look === 'theme' ? 'naru.deck.nightDark' : 'naru.deck.nightInk')} description={t(look === 'theme' ? 'naru.deck.nightDarkHint' : 'naru.deck.nightInkHint')}>
              <SettingsToggle checked={Boolean(settings?.nightInk)} onChange={(value) => void save({ nightInk: value })} ariaLabel={t(look === 'theme' ? 'naru.deck.nightDark' : 'naru.deck.nightInk')} disabled={!settings} />
            </SettingsRow>
          )}
          <SettingsRow label={t('naru.deck.summaryMode')} description={t('naru.deck.summaryModeHint')}>
            <select
              value={localSettings?.summaryMode ?? ''}
              disabled={!localSettings}
              onChange={(event) => void saveLocal({ summaryMode: (event.target.value || null) as SummaryMode | null })}
              aria-label={t('naru.deck.summaryMode')}
              className={SELECT}
            >
              <option value="">{t('naru.deck.summaryModes.auto')}</option>
              <option value="physical-strip">{t('naru.deck.summaryModes.physicalStrip')}</option>
              <option value="virtual-strip">{t('naru.deck.summaryModes.virtualStrip')}</option>
              <option value="infobar-overlay">{t('naru.deck.summaryModes.infobarOverlay')}</option>
              <option value="full-overlay">{t('naru.deck.summaryModes.fullOverlay')}</option>
            </select>
          </SettingsRow>
          <SettingsRow label={t('naru.deck.pcToastOnPick')} description={t('naru.deck.pcToastOnPickHint')}>
            <SettingsToggle checked={Boolean(localSettings?.pcToastOnPick)} onChange={(value) => void saveLocal({ pcToastOnPick: value })} ariaLabel={t('naru.deck.pcToastOnPick')} disabled={!localSettings} />
          </SettingsRow>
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
          <SettingsRow label={t('naru.deck.order')} description={t(settings?.order === 'urgent' ? 'naru.deck.orders.urgentHint' : 'naru.deck.orders.recentHint')}>
            <select value={settings?.order ?? 'recent'} disabled={!settings} onChange={(event) => void save({ order: event.target.value === 'urgent' ? 'urgent' : 'recent' })} aria-label={t('naru.deck.order')} className={SELECT}>
              <option value="recent">{t('naru.deck.orders.recent')}</option>
              <option value="urgent">{t('naru.deck.orders.urgent')}</option>
            </select>
          </SettingsRow>
          {settings?.order === 'urgent' && (
            <SettingsRow label={t('naru.deck.keepSeats')} description={t('naru.deck.keepSeatsHint')}>
              <SettingsToggle checked={settings?.keepSeats !== false} onChange={(value) => void save({ keepSeats: value })} ariaLabel={t('naru.deck.keepSeats')} disabled={!settings} />
            </SettingsRow>
          )}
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
