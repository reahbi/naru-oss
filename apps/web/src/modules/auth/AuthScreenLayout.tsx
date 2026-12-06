import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { useScenes } from '@/shared/context/UiStyleContext';
import AuthLanguagePicker from '@/modules/auth/AuthLanguagePicker';
import { NaruLogo, SumukBoat, SumukLandscape, useThemeVerse } from '@/shared/ui';

type AuthScreenLayoutProps = {
  title: string;
  description: string;
  children: ReactNode;
  footerText: string;
  logo?: ReactNode;
};

/**
 * Wraps the auth module's LoginForm and SetupForm (and the onboarding steps) so the
 * full-screen pages before the app share one layout.
 *
 * 수묵 (the default look since 2026-11-28): the first screen's ink landscape and
 * inscription behind, the boat and "나루" in brush lettering, and the form on hanji
 * to the left, so the very first thing a new user sees is naru, not a generic
 * sign-in card. The other looks keep the centred card.
 */
export default function AuthScreenLayout({
  title,
  description,
  children,
  footerText,
  logo,
}: AuthScreenLayoutProps) {
  // The landscape first-screen scene (docs/specs/theming.md §2.6) lays the sign-in out the same way.
  const { i18n } = useTranslation();
  const isSumuk = useScenes().firstScreen === 'landscape';
  const verse = useThemeVerse();
  const ko = (i18n?.resolvedLanguage ?? i18n?.language ?? 'en').startsWith('ko');

  if (isSumuk) {
    return (
      <div className="relative h-screen overflow-y-auto bg-background" data-naru="auth-sumuk">
        <SumukLandscape verse={verse} />
        <div className="fixed right-4 top-4 z-20"><AuthLanguagePicker /></div>
        <div className="relative flex min-h-full w-full items-start justify-start">
          <div className="ml-0 w-full max-w-[460px] px-6 pb-10 pt-[clamp(40px,11vh,130px)] sm:ml-6">
            <div className="mb-7 flex items-end gap-3 text-foreground" data-naru="auth-wordmark">
              <SumukBoat className="h-10 w-12" />
              <span className={`font-brush text-[34px] leading-none ${ko ? 'tracking-[4px]' : 'tracking-normal'}`}>{ko ? '나루' : 'Naru'}</span>
            </div>
            <h1 className="font-brush text-[28px] leading-tight text-foreground">{title}</h1>
            <p className="mt-3 max-w-sm text-[15px] leading-relaxed text-muted-foreground">{description}</p>

            <div className="mt-8 rounded-xl border border-border/80 bg-card/85 p-6 shadow-[0_18px_40px_-24px_hsl(var(--foreground)/0.35)] backdrop-blur-sm">
              {children}
            </div>

            <p className="mt-5 max-w-sm text-xs leading-relaxed text-muted-foreground">{footerText}</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="relative h-screen overflow-y-auto bg-background">
      {/* Ambient, on-brand backdrop that gives the screen depth without
          competing with the card content. Fixed so it stays put while the
          form scrolls on short viewports. */}
      <div aria-hidden className="pointer-events-none fixed inset-0">
        <div className="absolute -top-40 left-1/2 h-[36rem] w-[36rem] -translate-x-1/2 rounded-full bg-primary/10 blur-3xl" />
        <div className="absolute -bottom-32 -left-24 h-[26rem] w-[26rem] rounded-full bg-primary/5 blur-3xl" />
        <div className="absolute inset-0 bg-[radial-gradient(hsl(var(--foreground)/0.04)_1px,transparent_1px)] opacity-60 [background-size:22px_22px]" />
      </div>

      <div className="fixed right-4 top-4 z-20"><AuthLanguagePicker /></div>
      <div className="relative mx-auto flex min-h-full w-full max-w-md items-center justify-center p-4 py-8">
        <div className="w-full rounded-2xl border border-border/70 bg-card/90 p-8 shadow-[0_24px_60px_-20px_hsl(var(--foreground)/0.18)] ring-1 ring-foreground/5 backdrop-blur-xl sm:p-10">
          <div className="text-center">
            <div className="mb-5 flex justify-center">
              {logo ?? (
                <NaruLogo className="h-16 w-16 rounded-[14px] shadow-lg" />
              )}
            </div>
            <h1 className="font-serif text-3xl font-bold tracking-tight text-foreground">{title}</h1>
            <p className="mx-auto mt-2 max-w-xs text-sm leading-relaxed text-muted-foreground">{description}</p>
          </div>

          <div className="mt-8">{children}</div>

          <div className="mt-6 border-t border-border/60 pt-5 text-center">
            <p className="text-xs leading-relaxed text-muted-foreground">{footerText}</p>
          </div>
        </div>
      </div>
    </div>
  );
}
