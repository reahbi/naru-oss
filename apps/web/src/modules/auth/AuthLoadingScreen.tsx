import { useTranslation } from 'react-i18next';

import { NARU_WORDMARK_FONT_FAMILY } from '@/shared/constants';
import { useScenes } from '@/shared/context/UiStyleContext';
import { NaruLogo, SumukBoat } from '@/shared/ui';

const loadingDotAnimationDelays = ['0s', '0.15s', '0.3s'];

/** Rendered by the auth module's ProtectedRoute while the initial auth status check is in flight. */
export default function AuthLoadingScreen() {
  const { t, i18n } = useTranslation('auth');
  const isSumuk = useScenes().firstScreen === 'landscape';
  const ko = (i18n?.resolvedLanguage ?? i18n?.language ?? 'ko').startsWith('ko');
  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-background p-4">
      {!isSumuk && (
        <div aria-hidden className="pointer-events-none absolute inset-0">
          <div className="absolute -top-40 left-1/2 h-[36rem] w-[36rem] -translate-x-1/2 rounded-full bg-primary/10 blur-3xl" />
        </div>
      )}

      <div className="relative text-center" role="status" aria-live="polite">
        <div className="mb-5 flex justify-center text-foreground">
          {isSumuk ? (
            <SumukBoat className="h-12 w-14" />
          ) : (
            <NaruLogo className="h-16 w-16 rounded-[14px] shadow-lg" />
          )}
        </div>

        <h1
          className={isSumuk
            ? `mb-4 font-brush text-[32px] font-normal leading-none text-foreground ${ko ? 'tracking-[4px]' : 'tracking-normal'}`
            : 'mb-4 text-2xl font-bold tracking-tight text-foreground'}
          style={isSumuk ? undefined : { fontFamily: NARU_WORDMARK_FONT_FAMILY }}
        >
          {isSumuk ? t('misc.brandSumuk') : 'naru'}
        </h1>
        <p className="sr-only">{t('misc.loadingState')}</p>
        <div aria-hidden className="flex items-center justify-center gap-2">
          {loadingDotAnimationDelays.map((delay) => (
            <div
              key={delay}
              className="h-2 w-2 animate-bounce rounded-full bg-primary"
              style={{ animationDelay: delay }}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
