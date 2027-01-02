/**
 * naru (2026-11-28): the short tour a new user sees once, right after the first
 * setup (account → git name → AI check). It says what naru is good at in plain
 * words, then points at the first step. It never shows on an install that was set
 * up before it existed: only finishing the onboarding marks it pending.
 * Settings › About can open it again.
 */
import { CalendarClock, FolderPlus, Globe, MonitorSmartphone, Sparkles, Waves } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button, Dialog, DialogContent, DialogTitle, SumukBoat } from '@/shared/ui';
import { isMacPlatform } from '@/shared/shortcuts';
import { readUserPreference, subscribeToUserPreferences, writeUserPreference } from '@/shared/userSettings';
import { cn } from '@/shared/utils';

/** Fired by Settings › About to show the tour again. */
export const OPEN_WELCOME_TOUR_EVENT = 'naru:open-welcome-tour';

/** `welcomeTour` preference: 'pending' after the first setup, 'seen' once closed. */
export const markWelcomeTourPending = (): void => writeUserPreference('welcomeTour', 'pending');

type Slide = { key: string; icon: LucideIcon | null };
const SLIDES: Slide[] = [
  { key: 'welcome', icon: null },
  { key: 'sideBrowser', icon: Globe },
  { key: 'schedule', icon: CalendarClock },
  { key: 'flow', icon: Waves },
  { key: 'voiceAndTheme', icon: Sparkles },
  // naru (2026-11-28): say plainly that naru stays on this computer until Tailscale is connected.
  { key: 'devices', icon: MonitorSmartphone },
  { key: 'firstStep', icon: FolderPlus },
];

type WelcomeTourProps = {
  /** True when naru's own install folder was pre-registered and opened as the first project. */
  hasInstallProject?: boolean;
};

export default function WelcomeTour({ hasInstallProject = false }: WelcomeTourProps) {
  const { t } = useTranslation('common');
  const [open, setOpen] = useState(() => readUserPreference<string>('welcomeTour', '') === 'pending');
  const [index, setIndex] = useState(0);

  useEffect(() => subscribeToUserPreferences(() => {
    if (readUserPreference<string>('welcomeTour', '') === 'pending') setOpen(true);
  }), []);

  useEffect(() => {
    const show = () => { setIndex(0); setOpen(true); };
    window.addEventListener(OPEN_WELCOME_TOUR_EVENT, show);
    return () => window.removeEventListener(OPEN_WELCOME_TOUR_EVENT, show);
  }, []);

  const close = useCallback(() => {
    setOpen(false);
    writeUserPreference('welcomeTour', 'seen');
  }, []);

  // Keyboard arrow navigation makes skimming the tour fast on desktop.
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        setIndex((current) => (current < SLIDES.length - 1 ? current + 1 : current));
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        setIndex((current) => (current > 0 ? current - 1 : current));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  if (!open) return null;
  const slide = SLIDES[index];
  const slideTranslationKey = slide.key === 'firstStep' && hasInstallProject ? 'firstStepReady' : slide.key;
  const last = index === SLIDES.length - 1;
  const Icon = slide.icon;
  const sideBrowserShortcut = isMacPlatform() ? '⌘\\' : 'Ctrl+\\';
  const voiceShortcut = isMacPlatform() ? '⌥M' : 'Alt+M';

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) close(); }}>
      <DialogContent
        aria-describedby="welcome-tour-body"
        className="w-[min(92vw,460px)] p-7"
        onEscapeKeyDown={close}
        data-naru="welcome-tour"
        data-slide={slide.key}
      >
        <div className="mb-5 flex h-14 items-end text-foreground">
          {Icon ? (
            <span className="flex h-12 w-12 items-center justify-center rounded-full border border-border bg-muted/40">
              <Icon className="h-6 w-6" />
            </span>
          ) : (
            <SumukBoat className="h-12 w-14" />
          )}
        </div>
        <DialogTitle className="not-sr-only font-brush text-[24px] leading-snug text-foreground">
          {t(`welcomeTour.${slideTranslationKey}.title`)}
        </DialogTitle>
        <p id="welcome-tour-body" className="mt-3 whitespace-pre-line text-[15px] leading-relaxed text-muted-foreground">
          {t(`welcomeTour.${slideTranslationKey}.body`, { shortcut: sideBrowserShortcut, voiceShortcut })}
        </p>

        <div className="mt-7 flex items-center justify-between">
          <div className="flex items-center gap-1.5" role="tablist" aria-label={t('welcomeTour.welcome.title')}>
            {SLIDES.map((item, i) => (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={i === index}
                aria-label={`${i + 1} / ${SLIDES.length}`}
                onClick={() => setIndex(i)}
                className={cn(
                  'h-1.5 cursor-pointer rounded-full transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60',
                  i === index ? 'w-5 bg-foreground' : 'w-1.5 bg-border hover:bg-muted-foreground/60',
                )}
              />
            ))}
            <span className="ml-1.5 text-[11px] tabular-nums text-muted-foreground">
              {index + 1}/{SLIDES.length}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {!last && (
              <Button variant="ghost" size="sm" onClick={close} data-naru="welcome-tour-skip">
                {t('welcomeTour.skip')}
              </Button>
            )}
            {index > 0 && (
              <Button variant="outline" size="sm" onClick={() => setIndex(index - 1)}>
                {t('welcomeTour.previous')}
              </Button>
            )}
            <Button size="sm" onClick={() => (last ? close() : setIndex(index + 1))} data-naru="welcome-tour-next">
              {last ? t('welcomeTour.start') : t('welcomeTour.next')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
