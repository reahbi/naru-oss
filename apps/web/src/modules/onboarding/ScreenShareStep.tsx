import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { authenticatedFetch } from '@/shared/api';
import { useScenes } from '@/shared/context/UiStyleContext';
import { ScreenShareRow, canTurnOnScreen, readScreenStatus } from '@/modules/side-view';

/**
 * naru (docs/specs/computer-screen.md §9): whether the first-run screen offers "share this
 * computer's screen". Only when it can be turned on right now with one press: a supported
 * computer without the program, and Tailscale already signed in (the screen opens only
 * inside it). Anything else is left to Settings › 연결.
 */
export function useScreenShareOffer(): boolean {
  const [offer, setOffer] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      authenticatedFetch('/api/side-view/screen/status').then((response) => (response.ok ? response.json() : null)),
      authenticatedFetch('/api/device-connect/status').then((response) => (response.ok ? response.json() : null)),
    ])
      .then(([screen, devices]: [unknown, { tailscale?: { backendState?: string | null } } | null]) => {
        if (!cancelled && canTurnOnScreen(readScreenStatus(screen)) && devices?.tailscale?.backendState === 'Running') setOffer(true);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  return offer;
}

/** The optional step: one row with [켜기]; the setup keeps running after the person moves on. */
export default function ScreenShareStep() {
  const { t } = useTranslation('auth');
  const isSumuk = useScenes().firstScreen === 'landscape';
  return (
    <div className="space-y-4" data-naru="onboarding-screen-step">
      <div className="text-center">
        <h2 className={isSumuk ? 'font-brush text-2xl font-normal leading-tight text-foreground' : 'font-serif text-xl font-bold tracking-tight text-foreground'}>
          {t('onboarding.screenStepTitle')}
        </h2>
        <p className="mx-auto mt-1 max-w-sm break-keep text-sm leading-relaxed text-muted-foreground">
          {t('onboarding.screenStepDescription')}
        </p>
      </div>
      <div className="rounded-lg border border-border bg-card">
        <ScreenShareRow computerId={null} name={t('onboarding.screenStepThisComputer')} />
      </div>
      <p className="break-keep text-center text-xs text-muted-foreground">{t('onboarding.screenStepCaution')}</p>
      <p className="text-center text-xs text-muted-foreground">{t('onboarding.screenLaterHint')}</p>
    </div>
  );
}
