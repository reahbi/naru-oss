import { useTranslation } from 'react-i18next';

import { DictationSetupCard } from '@/modules/dictation-setup';
import { useScenes } from '@/shared/context/UiStyleContext';

/**
 * naru (2026-12-09): the optional "speak to type" step. Shown only when this computer can install
 * its engine and naru has none yet; the install keeps running after the user moves on.
 */
export default function VoiceSetupStep() {
  const { t } = useTranslation('auth');
  const isSumuk = useScenes().firstScreen === 'landscape';
  return (
    <div className="space-y-4" data-naru="onboarding-voice-step">
      <div className="text-center">
        <h2 className={isSumuk ? 'font-brush text-2xl font-normal leading-tight text-foreground' : 'font-serif text-xl font-bold tracking-tight text-foreground'}>
          {t('onboarding.voiceStepTitle')}
        </h2>
        <p className="mx-auto mt-1 max-w-sm break-keep text-sm leading-relaxed text-muted-foreground">
          {t('onboarding.voiceStepDescription')}
        </p>
      </div>
      <DictationSetupCard />
      <p className="text-center text-xs text-muted-foreground">{t('onboarding.voiceLaterHint')}</p>
    </div>
  );
}
