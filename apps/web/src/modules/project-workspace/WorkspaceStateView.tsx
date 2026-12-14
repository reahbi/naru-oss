import { useEffect, useMemo, useState } from 'react';
import { ChevronRight, Folder, MessageCircle, Settings } from 'lucide-react';
import { QuickSettingsToggleButton } from '@/modules/quick-settings-panel';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import MobileMenuButton from '@/modules/project-workspace/MobileMenuButton';
import FirstStepsCard, { useFirstSteps } from '@/modules/project-workspace/FirstStepsCard';
import { COLUMN_ICONS, COLUMN_LABELS, LIVE_STATES, cardTitle, useBoardCards, type BoardCard, type BoardState } from '@/modules/kanban';
import ComputerChip from '@/modules/hub/ComputerChip';
import { useRecentActiveSessions, type RecentActiveSession } from '@/modules/project-workspace/hooks/useRecentActiveSessions';
import SessionFlowLineText from '@/modules/sidebar/SessionFlowLineText';
import { useScenes, useThemeWords } from '@/shared/context/UiStyleContext';
import { SumukLandscape, useThemeVerse } from '@/shared/ui';
import { cn } from '@/shared/utils';

/**
 * naru: what the first screen offers when no project is picked yet.
 *
 * Stock CloudCLI showed only "Choose Your Project" and a tip, so the one thing
 * the user opens naru to find out — which sessions want something from them —
 * took a sidebar trip first. It lists every session worked on in the last day
 * that is not archived (the recent feed, across computers through the hub), with
 * the ones waiting on the user and still running first, each opening its session.
 * The tip shows only when the day had nothing.
 */
// A session waiting on the user comes first, then one still working, then the
// rest of the day's sessions newest first.
const STATE_ORDER: BoardState[] = ['approval_wait', 'limit_wait', 'running'];
const VISIBLE_ROWS = 8;

type HomeRow = { session: RecentActiveSession; card: BoardCard | undefined };

type WorkspaceStateViewProps = {
  mode: 'loading' | 'empty';
  isMobile: boolean;
  onMenuClick: () => void;
  /** naru: settings open from here too when no project is selected. */
  onShowSettings: () => void;
};

/** Rendered by WorkspaceMain instead of the workspace while projects load or when none is selected. */
export default function WorkspaceStateView({ mode, isMobile, onMenuClick, onShowSettings }: WorkspaceStateViewProps) {
  const { t } = useTranslation();
  // The flow line under each title speaks the sidebar's words ("하는 중", "정할 것").
  const { t: tSidebar } = useTranslation('sidebar');
  // Layout from the first-screen scene, words from the look (docs/specs/theming.md §2.4, §2.6).
  const isSumuk = useScenes().firstScreen === 'landscape';
  const words = useThemeWords();
  const sumukVoice = words.voice === 'sumuk';
  const firstSteps = useFirstSteps();
  const verse = useThemeVerse();
  const navigate = useNavigate();
  const cards = useBoardCards();

  const { rows: recent } = useRecentActiveSessions(mode === 'empty');
  const [showAll, setShowAll] = useState(false);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60 * 1000);
    return () => window.clearInterval(timer);
  }, []);

  // Every session worked on in the last day that is not archived; the live
  // board state (waiting on you, limit, running) only orders them and marks them.
  const rows = useMemo<HomeRow[]>(() => {
    const bySession = new Map(cards.map((card) => [card.sessionId, card]));
    const rank = (row: HomeRow) => {
      const state = row.card?.state;
      const index = state && LIVE_STATES.has(state) ? STATE_ORDER.indexOf(state) : -1;
      return index === -1 ? STATE_ORDER.length : index;
    };
    return recent
      .map((session) => ({ session, card: bySession.get(session.sessionId) }))
      .sort((a, b) => rank(a) - rank(b));
  }, [recent, cards]);
  const visible = showAll ? rows : rows.slice(0, VISIBLE_ROWS);

  const isLoading = mode === 'loading';
  const settingsButton = (
    <button
      type="button"
      onClick={onShowSettings}
      aria-label={t('navigation.settings')}
      title={t('navigation.settings')}
      data-naru="open-settings"
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
    >
      <Settings className="h-4 w-4" />
    </button>
  );

  return (
    <div className="relative flex h-full flex-col">
      {isMobile ? (
        <div className="pwa-header-safe flex flex-shrink-0 items-center justify-between border-b border-border/50 bg-background/80 p-2 backdrop-blur-sm sm:p-3">
          <MobileMenuButton onMenuClick={onMenuClick} compact />
          {settingsButton}
        </div>
      ) : (
        <div className="absolute right-3 top-2 z-10 flex items-center gap-1">{settingsButton}<QuickSettingsToggleButton /></div>
      )}

      {isLoading ? (
        <div className="flex flex-1 items-center justify-center">
          <div className="text-center text-muted-foreground">
            <div className="mx-auto mb-4 h-10 w-10">
              <div
                className="h-full w-full rounded-full border-[3px] border-muted border-t-primary"
                style={{
                  animation: 'spin 1s linear infinite',
                  WebkitAnimation: 'spin 1s linear infinite',
                  MozAnimation: 'spin 1s linear infinite',
                }}
              />
            </div>
            <h2 className="mb-1 text-lg font-semibold text-foreground">{t('mainContent.loading')}</h2>
            <p className="text-sm">{t('mainContent.settingUpWorkspace')}</p>
          </div>
        </div>
      ) : (
        <div className={cn('relative flex flex-1 overflow-y-auto', isSumuk ? 'items-start justify-start' : 'items-center justify-center')}>
          {isSumuk && <SumukLandscape verse={verse} />}
          <div className={cn('relative w-full px-6', isSumuk ? 'ml-6 max-w-[460px] pb-8 pt-[clamp(64px,13vh,150px)] text-left' : 'mx-auto max-w-md py-8 text-center')}>
            {!isSumuk && (
              <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-muted/50">
                <Folder className="h-7 w-7 text-muted-foreground" />
              </div>
            )}
            {/* 수묵: the saying stands in the sky on the right; the heading writes it only where that inscription is hidden (under 1300px). */}
            <h2 className={cn('mb-2 font-heading font-semibold text-foreground', isSumuk ? cn('whitespace-nowrap text-[28px] font-normal leading-[40px]', verse && 'min-[1300px]:hidden') : 'text-xl')}>{isSumuk && verse ? (verse.builtin ? t(`mainContent.sumukVerse.${verse.key}`, { defaultValue: verse.lines.join(' ') }) : verse.lines.join(' ')) : t('mainContent.chooseProject')}</h2>
            {/* 수묵: 조선궁서체 has one weight (index.css stops a fake bold), so a hairline stroke in the text colour thickens the line — kept smaller, thinner and paler than the inscription on the right (21px, /75), which it must not outweigh. */}
            {!firstSteps.showing && <p className={cn('text-muted-foreground', isSumuk ? 'mb-9 font-brush-sentence text-[19px] leading-8 text-foreground/70 [-webkit-text-stroke:0.15px_currentColor]' : 'mb-5 text-sm leading-relaxed')}>
              {words.word('emptyDescription') ?? (sumukVoice
                ? t('mainContent.sumukDescription', { defaultValue: 'Pick up what is under way, or open a new crossing from the left.' })
                : t('mainContent.selectProjectDescription'))}
            </p>}
            {/* naru (landing review): a first action for a new install; hides itself once a folder and a first chat exist. */}
            <FirstStepsCard className="mb-6" />
            {rows.length > 0 && (
              <h3 className={cn('mb-2 flex items-baseline justify-between text-foreground/80', isSumuk ? 'font-heading text-[15px]' : 'text-xs font-semibold uppercase tracking-wide text-muted-foreground')}>
                {words.word('listLabel') ?? (sumukVoice
                  ? t('mainContent.sumukListLabel', { defaultValue: 'On the river now' })
                  : t('mainContent.recentLabel', { defaultValue: 'Last 24 hours' }))}
                <span className="font-sans text-xs font-normal text-muted-foreground">{rows.length}</span>
              </h3>
            )}
            {rows.length > 0 ? (
              <div className={cn('overflow-hidden text-left', isSumuk ? 'divide-y divide-border border-y border-border bg-background/75' : 'divide-y divide-border/60 rounded-xl border border-border/70 bg-card')}>
                {visible.map(({ session, card }) => {
                  const live = card && LIVE_STATES.has(card.state) ? card.state : null;
                  const { icon: StateIcon, tone } = live ? COLUMN_ICONS[live] : { icon: MessageCircle, tone: 'text-muted-foreground' };
                  // The sidebar's title for the same session; the card's prompt line only when the session has none yet.
                  const named = session.sessionTitle && session.sessionTitle !== session.sessionId;
                  const title = named ? session.sessionTitle : card ? cardTitle(card) : session.sessionId.slice(0, 8);
                  return (
                    <button
                      key={session.sessionId}
                      type="button"
                      onClick={() => navigate(`/session/${session.sessionId}`)}
                      data-naru-home-card={session.sessionId}
                      className="flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-accent/50"
                    >
                      <StateIcon className={cn('h-4 w-4 shrink-0', tone)} />
                      <span className="min-w-0 flex-1">
                        <span className="flex min-w-0 items-center gap-1.5">
                          {session.projectDisplayName && (
                            <span className="truncate text-xs font-semibold text-foreground">{session.projectDisplayName}</span>
                          )}
                          <ComputerChip name={session.computerName} />
                          {live && (
                            <span className={cn('shrink-0 text-[11px]', tone)}>
                              {t(`kanban.columns.${live}`, { defaultValue: COLUMN_LABELS[live] })}
                            </span>
                          )}
                        </span>
                        <span className="mt-0.5 block truncate text-sm text-foreground">{title}</span>
                        <SessionFlowLineText flow={session.flow} currentTime={now} t={tSidebar} className="line-clamp-1" />
                      </span>
                      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                    </button>
                  );
                })}
                {rows.length > VISIBLE_ROWS && (
                  <button
                    type="button"
                    onClick={() => setShowAll((value) => !value)}
                    data-naru="home-show-all"
                    className="w-full px-3 py-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
                  >
                    {showAll
                      ? t('mainContent.recentFewer', { defaultValue: 'Show fewer' })
                      : t('mainContent.recentMore', { count: rows.length - VISIBLE_ROWS, defaultValue: '{{count}} more' })}
                  </button>
                )}
              </div>
            ) : firstSteps.showing ? null : (
              isSumuk ? (
                <p className="font-heading text-[17px] leading-8 text-foreground/75">{words.word('quiet') ?? (sumukVoice ? t('mainContent.sumukQuiet', { defaultValue: 'The river is quiet.' }) : (isMobile ? t('mainContent.createProjectMobile') : t('mainContent.createProjectDesktop')))}</p>
              ) : <div className="rounded-xl border border-primary/10 bg-primary/5 p-3.5">
                <p className="text-sm text-primary">
                  <strong>{t('mainContent.tip')}:</strong> {isMobile ? t('mainContent.createProjectMobile') : t('mainContent.createProjectDesktop')}
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
