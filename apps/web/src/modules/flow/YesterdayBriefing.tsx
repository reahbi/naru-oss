import { useEffect, useRef, useState } from 'react';
import { ArrowRight, ChevronDown, Pause, Play, Sunrise } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/shared/ui';
import { cn } from '@/shared/utils';
import ComputerChip from '@/modules/hub/ComputerChip';
import { flowApi } from '@/modules/flow/api';
import { clockTime } from '@/modules/flow/status';
import { useBriefingView } from '@/modules/flow/useFlowData';

/**
 * naru (2026-12-02: without the Android app the morning briefing had no effect, so the flow shows the
 * day before's briefing beside that day's work): the morning briefing on the screen, at the top
 * of "오늘 한눈에". What each computer wrote about yesterday, the projects worked on most,
 * what ended overnight and today's schedules — read from the same material the spoken
 * briefing uses (no model call). [듣기] plays the spoken one once the hub made it;
 * [어제 흐름 보기] opens yesterday on the map. What waits on you is left to the live list
 * below it.
 *
 * It opens short — the first sentence (three lines at most) and the names of the projects
 * worked on most — so what waits on you stays in view; [자세히] opens every sentence,
 * each project's line, the computers that were off and today's schedules.
 */

const SHORT_PROJECTS = 3;

/** The digest was written on that day, so it says "오늘"/"Today"; under "Yesterday" that prefix goes. */
const withoutToday = (text: string) =>
  text
    .replace(/^(.{0,24}?에서는\s+)?오늘(?:은|는)?\s+/, (_match, where: string | undefined) => where ?? '')
    .replace(/^Today[,:]?\s+/i, '')
    .trim();

function dayLabel(date: string, language: string): string {
  const [year, month, day] = date.split('-').map(Number);
  return new Intl.DateTimeFormat(language, { month: 'long', day: 'numeric', weekday: 'long' }).format(new Date(year, month - 1, day, 12));
}

export default function YesterdayBriefing({ onOpenDay }: { onOpenDay?: (date: string) => void }) {
  const { t, i18n } = useTranslation();
  const { view, loaded } = useBriefingView(true);
  const [open, setOpen] = useState(false);
  const [playing, setPlaying] = useState(false);
  const audio = useRef<HTMLAudioElement | null>(null);

  useEffect(() => () => { audio.current?.pause(); }, []);

  if (!view) {
    // The first read can wait on a computer that is off (seconds); a quiet line holds the place.
    return loaded ? null : (
      <div className="mb-1 mt-5 flex items-center gap-2 rounded-lg border border-border/60 px-4 py-3 text-[13.5px] text-muted-foreground" data-naru="flow-briefing-loading">
        <Sunrise className="h-4 w-4 shrink-0" />{t('flow.briefing.loading', { defaultValue: 'Gathering yesterday…' })}
      </div>
    );
  }

  const play = async () => {
    if (playing && audio.current) {
      audio.current.pause();
      setPlaying(false);
      return;
    }
    // The signed link is good for a few minutes: ask for a fresh one each time.
    const fresh = await flowApi.briefing(view.date);
    const link = fresh?.audioLink ?? view.briefing?.audioLink;
    if (!link) return;
    audio.current?.pause();
    const element = new Audio(link);
    element.onended = () => setPlaying(false);
    element.onerror = () => setPlaying(false);
    audio.current = element;
    setPlaying(true);
    await element.play().catch(() => setPlaying(false));
  };

  const sentences = view.yesterdaySentences.map(withoutToday).filter(Boolean);
  const empty = sentences.length === 0 && view.projects.length === 0;
  const names = view.projects.slice(0, SHORT_PROJECTS).map((project) => project.name);
  const restCount = Math.max(0, view.projects.length - SHORT_PROJECTS);
  const summary = [
    names.length ? names.join(' · ') + (restCount ? ` ${t('flow.briefing.andMore', { count: restCount, defaultValue: '+{{count}} more' })}` : '') : null,
    view.finishedOvernight > 0 ? t('flow.briefing.overnight', { count: view.finishedOvernight, defaultValue: '{{count}} finished overnight' }) : null,
    view.schedules.length ? t('flow.briefing.schedulesToday', { count: view.schedules.length, defaultValue: 'Scheduled today: {{count}}' }) : null,
  ].filter(Boolean);
  const hasAudio = Boolean(view.briefing?.audioLink);

  return (
    <section className="mb-1 mt-5 rounded-lg border border-border/80 bg-muted/35 px-4 pb-2 pt-3" data-naru="flow-briefing" data-open={open ? 'true' : undefined}>
      <div className="flex items-center gap-2">
        <Sunrise className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300" />
        <span className="text-[14.5px] font-bold text-foreground">{t('flow.briefing.cardTitle', { defaultValue: 'Yesterday, in short' })}</span>
        <span className="min-w-0 truncate text-[12.5px] text-muted-foreground">{dayLabel(view.yesterday, i18n.language)}</span>
        {hasAudio && (
          <Button variant="ghost" size="sm" className="-mr-2 ml-auto h-7 shrink-0 gap-1 px-2 text-[12.5px] [&_svg]:size-3.5" onClick={() => void play()} data-naru="flow-briefing-play" aria-pressed={playing}>
            {playing ? <Pause /> : <Play />}
            {playing ? t('flow.briefing.stop', { defaultValue: 'Stop' }) : t('flow.briefing.listen', { defaultValue: 'Listen' })}
          </Button>
        )}
      </div>

      {empty ? (
        <p className="mt-1.5 pb-1 text-[14.5px] leading-[1.7] text-muted-foreground">{t('flow.briefing.emptyDay', { defaultValue: 'Nothing was recorded yesterday.' })}</p>
      ) : open ? (
        <div className="mt-1.5">
          {sentences.map((text) => (
            <p key={text} className="mt-1 text-[15px] leading-[1.7] text-foreground/90 first:mt-0" data-naru="flow-briefing-sentence">{text}</p>
          ))}
          {view.projects.length > 0 && (
            <ul className="mt-2.5 space-y-2 border-l-2 border-border/70 pl-3" data-naru="flow-briefing-projects">
              {view.projects.map((project) => (
                <li key={`${project.computerName ?? ''}|${project.name}`} className="text-[14px] leading-[1.6] text-foreground/75">
                  {project.computerName && <ComputerChip name={project.computerName} className="mr-1.5 align-[1px]" />}
                  <span className="mr-1.5 font-semibold text-foreground">{project.name}</span>
                  {project.line}
                </li>
              ))}
            </ul>
          )}
          {(view.finishedOvernight > 0 || view.offline.length > 0) && (
            <p className="mt-2 text-[13px] text-muted-foreground" data-naru="flow-briefing-notes">
              {[
                view.finishedOvernight > 0 ? t('flow.briefing.overnight', { count: view.finishedOvernight, defaultValue: '{{count}} finished overnight' }) : null,
                view.offline.length ? t('flow.briefing.offline', { names: view.offline.join(', '), defaultValue: '{{names}} was off, so it is left out' }) : null,
              ].filter(Boolean).join(' · ')}
            </p>
          )}
          {view.schedules.length > 0 && (
            <div className="mt-2.5 border-t border-border/60 pt-2" data-naru="flow-briefing-schedules">
              <div className="text-[13px] font-semibold text-foreground/80">{t('flow.briefing.schedulesToday', { count: view.schedules.length, defaultValue: 'Scheduled today: {{count}}' })}</div>
              {view.schedules.map((item) => (
                <div key={`${item.at}|${item.content}`} className="mt-0.5 flex items-baseline gap-2 text-[13.5px] text-foreground/80">
                  <span className="shrink-0 tabular-nums text-muted-foreground">{clockTime(item.at)}</span>
                  {item.computerName && <ComputerChip name={item.computerName} />}
                  <span className="min-w-0 truncate">{item.content}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="mt-1.5">
          {sentences[0] && <p className="line-clamp-3 text-[15px] leading-[1.7] text-foreground/90" data-naru="flow-briefing-sentence">{sentences[0]}</p>}
          {summary.length > 0 && <p className="mt-1 line-clamp-2 text-[13px] text-muted-foreground" data-naru="flow-briefing-summary">{summary.join(' · ')}</p>}
        </div>
      )}

      {!empty && (
        <div className="-mx-2 mt-1 flex items-center justify-between">
          <Button variant="ghost" size="sm" className="h-7 gap-1 px-2 text-[12.5px] text-muted-foreground [&_svg]:size-3.5" onClick={() => setOpen((value) => !value)} aria-expanded={open} data-naru="flow-briefing-more">
            <ChevronDown className={cn('transition-transform', open && 'rotate-180')} />
            {open ? t('flow.briefing.less', { defaultValue: 'Less' }) : t('flow.briefing.more', { defaultValue: 'More' })}
          </Button>
          {onOpenDay && (
            <Button variant="ghost" size="sm" className="h-7 gap-1 px-2 text-[12.5px] text-muted-foreground [&_svg]:size-3.5" onClick={() => onOpenDay(view.yesterday)} data-naru="flow-briefing-open-day">
              {t('flow.briefing.openYesterday', { defaultValue: "Yesterday's flow" })}<ArrowRight />
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
