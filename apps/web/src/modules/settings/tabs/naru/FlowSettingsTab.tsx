import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRight, X } from 'lucide-react';

import { getLocaleMeta } from '@shared/locales';
import { useSecretaryEnabled } from '@/modules/auth';
import { authenticatedFetch } from '@/shared/api';
import { PROJECTS_CHANGED_EVENT } from '@/shared/naruComputer';
import { Button } from '@/shared/ui';
import SettingsCard from '@/modules/settings/SettingsCard';
import ComputerOnlyBadge from '@/modules/settings/tabs/naru/ComputerOnlyBadge';
import SettingsRow from '@/modules/settings/SettingsRow';
import SettingsSection from '@/modules/settings/SettingsSection';
import SettingsToggle from '@/modules/settings/SettingsToggle';
import { flowApi, type Briefing, type BriefingSettings, type SummarizerSettings } from '@/modules/flow';

type FinishedRow = { sessionId: string };

/** naru (M10, specs/flow.md §6.6): how long a session stays quiet before it is summarized. */
const QUIET_MINUTE_OPTIONS = [1, 3, 5, 10, 15, 30] as const;

/** naru (M11, everyday-flow §5.9): times offered for the morning briefing, 05:00–12:00 every half hour. */
const BRIEFING_TIME_OPTIONS = Array.from({ length: 15 }, (_, index) => `${String(5 + Math.floor(index / 2)).padStart(2, '0')}:${index % 2 ? '30' : '00'}`);

/** naru (M11, everyday-flow §5.8): hosts that always make a result chip (server: DEFAULT_PREVIEW_DOMAINS). */
const BUILT_IN_PREVIEW_DOMAINS = ['pages.dev', 'vercel.app', 'netlify.app'];
const DOMAIN_SHAPE = /^(\*\.)?([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/i;

/** "https://Preview.Example.com/x" → "preview.example.com"; the server cleans it again. */
function cleanDomain(value: string): string {
  return value.trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '').split(/[/?#]/)[0].replace(/:\d+$/, '').replace(/^\*?\.+/, '');
}

/** The windows offered for the idle sweep, in days. `0` turns it off. */
const IDLE_ARCHIVE_DAY_OPTIONS = [0, 1, 2, 3, 7, 14, 30] as const;

/**
 * naru: Settings > Flow — how finished work is summarized, reported and put
 * away: the flow summary (and its preview chips), the morning briefing, the
 * sidebar's "Finished" group and the idle sweep. (Until 2026-11-13 this was the
 * "Work" tab, which also held the default model, quick ask and the always-on
 * list; those moved to Models & agents, Shortcuts and About.)
 */
export default function FlowSettingsTab() {
  const { t, i18n } = useTranslation('settings');
  const { t: tc } = useTranslation();
  const secretaryEnabled = useSecretaryEnabled();
  const locale = getLocaleMeta(i18n.language).bcp47;
  const [summarizer, setSummarizer] = useState<SummarizerSettings | null>(null);
  const [domainDraft, setDomainDraft] = useState('');
  const [domainInvalid, setDomainInvalid] = useState(false);
  const [briefing, setBriefing] = useState<BriefingSettings | null>(null);
  // undefined while loading, null when today's is not made.
  const [todayBriefing, setTodayBriefing] = useState<Briefing | null | undefined>(undefined);
  const [finished, setFinished] = useState<FinishedRow[] | null>(null);
  // null until the server answers, so the select never shows a window that is not the stored one.
  const [idleArchiveDays, setIdleArchiveDays] = useState<number | null>(null);

  const loadFinished = useCallback(async () => {
    const response = await authenticatedFetch('/api/computer/status').catch(() => null);
    const body = response?.ok ? ((await response.json()) as { sessionsFinishedUnread?: FinishedRow[] }) : {};
    setFinished(Array.isArray(body.sessionsFinishedUnread) ? body.sessionsFinishedUnread : []);
  }, []);

  useEffect(() => {
    void authenticatedFetch('/api/naru/idle-archive')
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { idleDays?: unknown } | null) => {
        setIdleArchiveDays(typeof body?.idleDays === 'number' ? body.idleDays : 0);
      })
      .catch(() => setIdleArchiveDays(0));
  }, []);

  useEffect(() => {
    void flowApi.settings().then((value) => setSummarizer(value));
  }, []);

  useEffect(() => {
    void flowApi.briefingSettings().then((value) => setBriefing(value));
    void flowApi.briefing().then((value) => setTodayBriefing(value));
  }, []);

  const saveBriefing = async (change: Partial<BriefingSettings>) => {
    if (!briefing) return;
    const previous = briefing;
    setBriefing({ ...briefing, ...change });
    const saved = await flowApi.saveBriefingSettings(change);
    setBriefing(saved ?? previous);
  };

  const briefingTimes = briefing && !BRIEFING_TIME_OPTIONS.includes(briefing.time) ? [...BRIEFING_TIME_OPTIONS, briefing.time].sort() : BRIEFING_TIME_OPTIONS;

  // The route row shows only where a model gateway is set up. A route saved for a gateway that is
  // no longer set up still shows (under its stored value), so it can be switched back.
  const savedRoute = summarizer?.route;
  const gateway = summarizer?.gateway
    ?? (savedRoute && savedRoute !== 'subscription' && savedRoute !== 'gemini' ? { name: savedRoute, route: savedRoute } : null);

  const saveSummarizer = async (change: Partial<SummarizerSettings>) => {
    if (!summarizer) return;
    const previous = summarizer;
    setSummarizer({ ...summarizer, ...change });
    const saved = await flowApi.saveSettings(change);
    setSummarizer(saved ?? previous);
  };

  const previewDomains = summarizer?.previewDomains ?? [];
  const addPreviewDomain = () => {
    const domain = cleanDomain(domainDraft);
    if (!domain || !DOMAIN_SHAPE.test(domain)) {
      setDomainInvalid(true);
      return;
    }
    setDomainInvalid(false);
    setDomainDraft('');
    if (previewDomains.includes(domain) || BUILT_IN_PREVIEW_DOMAINS.includes(domain)) return;
    void saveSummarizer({ previewDomains: [...previewDomains, domain] });
  };

  useEffect(() => {
    void loadFinished();
  }, [loadFinished]);

  const markAllRead = async () => {
    const rows = finished ?? [];
    setFinished([]);
    await Promise.all(rows.map((row) => authenticatedFetch(`/api/board/cards/${encodeURIComponent(row.sessionId)}/read`, { method: 'POST' }).catch(() => null)));
    await loadFinished();
  };

  const saveIdleArchiveDays = async (days: number) => {
    const previous = idleArchiveDays;
    setIdleArchiveDays(days);
    const response = await authenticatedFetch('/api/naru/idle-archive', {
      method: 'PUT',
      body: JSON.stringify({ idleDays: days }),
    }).catch(() => null);
    if (!response?.ok) {
      setIdleArchiveDays(previous);
      return;
    }

    // Saving also sweeps, so the sidebar the user is about to look at already
    // matches the window they just chose.
    const body = (await response.json().catch(() => null)) as { idleDays?: unknown } | null;
    if (typeof body?.idleDays === 'number') {
      setIdleArchiveDays(body.idleDays);
    }
    window.dispatchEvent(new Event(PROJECTS_CHANGED_EVENT));
  };

  return (
    <div className="space-y-8">
      <SettingsSection title={tc('flow.settings.title')} description={tc('flow.settings.description')} badge={<ComputerOnlyBadge group="flow-summary" />}>
        <SettingsCard divided>
          <SettingsRow label={tc('flow.settings.enabled')} description={tc('flow.settings.enabledHint')}>
            <SettingsToggle
              checked={Boolean(summarizer?.enabled)}
              onChange={(value) => void saveSummarizer({ enabled: value })}
              ariaLabel={tc('flow.settings.enabled')}
            />
          </SettingsRow>
          <SettingsRow label={tc('flow.settings.quiet')} description={tc('flow.settings.quietHint')}>
            <select
              value={summarizer?.quietMinutes ?? 5}
              disabled={!summarizer?.enabled}
              onChange={(event) => void saveSummarizer({ quietMinutes: Number(event.target.value) })}
              aria-label={tc('flow.settings.quiet')}
              className="w-full touch-manipulation rounded-lg border border-input bg-card p-2.5 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-60 sm:w-36"
            >
              {QUIET_MINUTE_OPTIONS.map((minutes) => <option key={minutes} value={minutes}>{tc('flow.settings.minutes', { count: minutes })}</option>)}
            </select>
          </SettingsRow>
          {gateway && (
            <SettingsRow label={tc('flow.settings.route')} description={tc('flow.settings.routeHint', { gateway: gateway.name })}>
              <select
                value={summarizer?.route === gateway.route ? gateway.route : 'subscription'}
                disabled={!summarizer?.enabled}
                onChange={(event) => void saveSummarizer({ route: event.target.value === gateway.route ? gateway.route : 'subscription' })}
                aria-label={tc('flow.settings.route')}
                className="w-full touch-manipulation rounded-lg border border-input bg-card p-2.5 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-60 sm:w-44"
              >
                <option value="subscription">{tc('flow.settings.subscription')}</option>
                <option value={gateway.route}>{tc('flow.settings.gateway', { gateway: gateway.name })}</option>
              </select>
            </SettingsRow>
          )}
          <div className="px-4 py-3" data-naru="preview-domains">
            <div className="text-sm font-medium text-foreground">{tc('flow.settings.previewDomains', { defaultValue: 'Preview addresses' })}</div>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {tc('flow.settings.previewDomainsHint', {
                defaults: BUILT_IN_PREVIEW_DOMAINS.join(' · '),
                defaultValue: 'When a reply names an address on one of these, an "Open preview" chip shows under its turn line. Built in: {{defaults}}. Add your own domains here.',
              })}
            </p>
            {previewDomains.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {previewDomains.map((domain) => (
                  <span key={domain} className="inline-flex items-center gap-1 rounded-full border border-border bg-card py-0.5 pl-2.5 pr-1 text-sm text-foreground">
                    {domain}
                    <button
                      type="button"
                      className="flex h-5 w-5 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
                      aria-label={tc('flow.settings.previewDomainsRemove', { domain, defaultValue: 'Remove {{domain}}' })}
                      title={tc('flow.settings.previewDomainsRemove', { domain, defaultValue: 'Remove {{domain}}' })}
                      onClick={() => void saveSummarizer({ previewDomains: previewDomains.filter((item) => item !== domain) })}
                    >
                      <X className="h-3.5 w-3.5" aria-hidden />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <form
              className="mt-2 flex flex-wrap items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                addPreviewDomain();
              }}
            >
              <input
                value={domainDraft}
                onChange={(event) => { setDomainDraft(event.target.value); setDomainInvalid(false); }}
                placeholder={tc('flow.settings.previewDomainsPlaceholder', { defaultValue: 'e.g. fly.dev' })}
                aria-label={tc('flow.settings.previewDomains', { defaultValue: 'Preview addresses' })}
                aria-invalid={domainInvalid || undefined}
                disabled={!summarizer}
                data-naru="preview-domain-input"
                className="w-full rounded-lg border border-input bg-card p-2.5 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-60 sm:w-56"
              />
              <Button type="submit" variant="outline" size="sm" disabled={!summarizer || !domainDraft.trim()}>
                {tc('flow.settings.previewDomainsAdd', { defaultValue: 'Add' })}
              </Button>
              {domainInvalid && <span className="text-sm text-red-600 dark:text-red-400">{tc('flow.settings.previewDomainsInvalid', { defaultValue: 'That is not a domain' })}</span>}
            </form>
          </div>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={tc('flow.briefing.title', { defaultValue: 'Morning briefing' })} description={tc('flow.briefing.description', { defaultValue: 'Every morning the hub puts yesterday, what is waiting for you and today\'s schedules into a short spoken summary.' })}>
        <SettingsCard divided>
          <SettingsRow
            label={tc('flow.briefing.enabled', { defaultValue: 'Make the morning briefing' })}
            description={
              briefing && briefing.isHub === false
                ? tc('flow.briefing.notHub', { defaultValue: 'This computer is not the hub, so it does not make the briefing.' })
                : secretaryEnabled
                  ? tc('flow.briefing.enabledHint', { defaultValue: 'Made on the hub with the voice replies\' voice.' })
                  : tc('flow.briefing.enabledHintDesktop', { defaultValue: 'When a voice engine is configured on the hub, you can listen to Yesterday\'s summary in the Flow tab.' })
            }
          >
            <SettingsToggle
              checked={Boolean(briefing?.enabled)}
              onChange={(value) => void saveBriefing({ enabled: value })}
              ariaLabel={tc('flow.briefing.enabled', { defaultValue: 'Make the morning briefing' })}
            />
          </SettingsRow>
          <SettingsRow label={tc('flow.briefing.time', { defaultValue: 'Time to make it' })} description={tc('flow.briefing.timeHint', { defaultValue: 'Yesterday is closed at 04:00.' })}>
            <select
              value={briefing?.time ?? '08:00'}
              disabled={!briefing?.enabled}
              onChange={(event) => void saveBriefing({ time: event.target.value })}
              aria-label={tc('flow.briefing.time', { defaultValue: 'Time to make it' })}
              data-naru="briefing-time"
              className="w-full touch-manipulation rounded-lg border border-input bg-card p-2.5 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-60 sm:w-36"
            >
              {briefingTimes.map((time) => <option key={time} value={time}>{time}</option>)}
            </select>
          </SettingsRow>
          {briefing?.isHub !== false && todayBriefing !== undefined && (
            // naru: a preview, not a setting — folded so the tab stays short.
            <details className="group px-4 py-3" data-naru="briefing-today">
              <summary className="flex cursor-pointer list-none items-baseline justify-between gap-3 [&::-webkit-details-marker]:hidden">
                <span className="flex items-center gap-1 text-sm font-medium text-foreground">
                  <ChevronRight className="h-4 w-4 text-muted-foreground transition-transform group-open:rotate-90" aria-hidden />
                  {tc('flow.briefing.today', { defaultValue: 'Today\'s briefing' })}
                </span>
                {todayBriefing && (
                  <span className="text-xs text-muted-foreground">
                    {tc('flow.briefing.madeAt', { time: new Date(todayBriefing.madeAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }), defaultValue: 'Made {{time}}' })}
                  </span>
                )}
              </summary>
              {todayBriefing ? (
                <>
                  <p className="mt-1.5 line-clamp-4 text-sm leading-6 text-muted-foreground">{todayBriefing.script}</p>
                  {todayBriefing.audioLink && <audio className="mt-2 h-9 w-full" controls preload="none" src={todayBriefing.audioLink} />}
                </>
              ) : (
                <p className="mt-1 text-sm text-muted-foreground">{tc('flow.briefing.none', { defaultValue: 'Not made yet today.' })}</p>
              )}
            </details>
          )}
        </SettingsCard>
      </SettingsSection>

      {/* naru: the two sidebar rules ("Finished" and the idle sweep) share one card. */}
      <SettingsSection title={t('naru.work.sidebarTitle', { defaultValue: 'Sidebar' })}>
        <SettingsCard divided>
          <SettingsRow
            label={`${t('naru.work.finishedTitle')} · ${t('naru.work.unreadCount', { count: finished?.length ?? 0 })}`}
            description={`${t('naru.work.finishedDescription')} ${t('naru.work.finishedRules')}`}
          >
            <Button variant="outline" size="sm" onClick={() => void markAllRead()} disabled={!finished?.length}>
              {t('naru.work.markAllRead')}
            </Button>
          </SettingsRow>
          <SettingsRow
            badge={<ComputerOnlyBadge group="auto-archive" />}
            label={t('naru.work.idleArchiveTitle')}
            description={`${t('naru.work.idleArchiveDescription')} ${t('naru.work.idleArchiveHint')}`}
          >
            <select
              value={idleArchiveDays ?? 0}
              disabled={idleArchiveDays === null}
              onChange={(event) => void saveIdleArchiveDays(Number(event.target.value))}
              aria-label={t('naru.work.idleArchiveLabel')}
              className="w-full touch-manipulation rounded-lg border border-input bg-card p-2.5 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-60 sm:w-36"
            >
              {IDLE_ARCHIVE_DAY_OPTIONS.map((days) => (
                <option key={days} value={days}>
                  {days === 0
                    ? t('naru.work.idleArchiveOff')
                    : t('naru.work.idleArchiveDays', { count: days })}
                </option>
              ))}
            </select>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}
