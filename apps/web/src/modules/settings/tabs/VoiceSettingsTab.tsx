import type { InputHTMLAttributes } from 'react';
import { ExternalLink } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useSecretaryEnabled } from '@/modules/auth';
import SettingsSection from '@/modules/settings/SettingsSection';
import SettingsToggle from '@/modules/settings/SettingsToggle';
import { useUiPreferences, useSetUiPreference } from '@/shared/context/UiPreferencesContext';
import { useVoiceConfig } from '@/modules/settings/hooks/useVoiceConfig';
import { Badge } from '@/shared/ui';
import { DictationSetupCard } from '@/modules/dictation-setup';
import DictationWordsSection from '@/modules/settings/tabs/DictationWordsSection';
import VoiceModelPickerSection from '@/modules/settings/tabs/VoiceModelPickerSection';

const inputClass =
  'w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring';

function Field({ label, ...props }: { label: string } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="block space-y-1">
      <span className="text-sm font-medium text-foreground">{label}</span>
      <input className={inputClass} {...props} />
    </label>
  );
}

/**
 * naru (win-voice, 2026-12-02): voices that read answers aloud. The desktop only dictates;
 * answers are heard on the phone app and through the voice secretary. Guidance only —
 * naru installs Qwen3-TTS on Apple-silicon Macs (scripts/naru-voice-launchd.sh) and
 * dictation alone on Windows (scripts/naru-voice-windows.ps1).
 */
const SPEECH_MODELS = [
  { id: 'qwen3', name: 'Qwen3-TTS · Sohee', url: 'https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice', gpu: true },
  { id: 'supertonic', name: 'Supertonic 3', url: 'https://huggingface.co/Supertone/supertonic-3', gpu: false },
  { id: 'melo', name: 'MeloTTS Korean', url: 'https://huggingface.co/myshell-ai/MeloTTS-Korean', gpu: false },
] as const;

function SpeechModelGuide() {
  const { t } = useTranslation('settings');
  const secretaryEnabled = useSecretaryEnabled();
  const description = secretaryEnabled
    ? t('voiceSettings.speechGuide.description', { defaultValue: 'On the desktop you only speak to type. Answers are read aloud in the phone app and by the voice secretary. To make a voice on this computer, these models work — two of them without a graphics card.' })
    : t('voiceSettings.speechGuide.descriptionDesktop', { defaultValue: 'On the desktop you mostly speak to type (dictation). To hear answers read aloud on this computer, these voice models work — two of them without a graphics card.' });
  return (
    <SettingsSection title={t('voiceSettings.speechGuide.title', { defaultValue: 'Voices for listening to answers' })} description={description}>
      <div className="space-y-2">
        {SPEECH_MODELS.map((model) => (
          <div key={model.id} className="rounded-lg border border-border p-3">
            <div className="flex flex-wrap items-center gap-2">
              <a href={model.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm font-medium text-foreground hover:underline">
                {model.name}
                <ExternalLink className="h-3 w-3 text-muted-foreground" />
              </a>
              <Badge variant={model.gpu ? 'outline' : 'secondary'}>
                {model.gpu
                  ? t('voiceSettings.speechGuide.macDefault', { defaultValue: 'naru default on Mac' })
                  : t('voiceSettings.speechGuide.noGpu', { defaultValue: 'No graphics card needed' })}
              </Badge>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">{t(`voiceSettings.speechGuide.${model.id}`)}</p>
          </div>
        ))}
        <p className="text-xs text-muted-foreground">{t('voiceSettings.speechGuide.hub', { defaultValue: 'With several computers joined, the others borrow the hub Mac\'s voice.' })}</p>
      </div>
    </SettingsSection>
  );
}

/** Rendered by Settings for the "voice" tab, covering speech-to-text provider credentials. */
export default function VoiceSettingsTab() {
  const { t } = useTranslation('settings');
  const preferences = useUiPreferences();
  const setPreference = useSetUiPreference();
  const { config, update } = useVoiceConfig();
  const voiceEnabled = preferences.voiceEnabled;

  return (
    <div className="space-y-8">
      <SettingsSection title={t('voiceSettings.title')} description={t('voiceSettings.description')}>
        <div className="flex items-center justify-between rounded-lg border border-border p-3">
          <div className="pr-3">
            <div className="text-sm font-medium text-foreground">{t('voiceSettings.enable')}</div>
            <div className="text-xs text-muted-foreground">{t('voiceSettings.enableDescription')}</div>
          </div>
          <SettingsToggle
            checked={voiceEnabled}
            onChange={(v) => setPreference('voiceEnabled', v)}
            ariaLabel={t('voiceSettings.enable')}
          />
        </div>
      </SettingsSection>

      {/* naru (2026-12-09): offered even while voice is off — installing turns it on. */}
      <SettingsSection title={t('dictationSetup.title')} description={t('dictationSetup.description')}>
        <DictationSetupCard />
      </SettingsSection>

      {/* naru (T2-2): concise OS-specific 3-model speech recognition picker. */}
      <VoiceModelPickerSection />

      {/* naru (T2-1): rule-based filler removal & custom vocabulary for composer dictation. */}
      <DictationWordsSection />

      {voiceEnabled && (
        <SettingsSection title={t('voiceSettings.backendTitle')} description={t('voiceSettings.backendDescription')}>
          <div className="space-y-4">
            <Field
              label={t('voiceSettings.baseUrl')}
              placeholder="https://api.openai.com/v1"
              value={config.baseUrl}
              onChange={(e) => update({ baseUrl: e.target.value })}
            />
            <Field
              label={t('voiceSettings.apiKey')}
              type="password"
              autoComplete="off"
              placeholder="sk-…"
              value={config.apiKey}
              onChange={(e) => update({ apiKey: e.target.value })}
            />
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
              <Field
                label={t('voiceSettings.sttModel')}
                placeholder="whisper-1"
                value={config.sttModel}
                onChange={(e) => update({ sttModel: e.target.value })}
              />
              <Field
                label={t('voiceSettings.ttsModel')}
                placeholder="tts-1"
                value={config.ttsModel}
                onChange={(e) => update({ ttsModel: e.target.value })}
              />
              <Field
                label={t('voiceSettings.voice')}
                placeholder="alloy"
                value={config.ttsVoice}
                onChange={(e) => update({ ttsVoice: e.target.value })}
              />
              <Field
                label={t('voiceSettings.format')}
                placeholder="mp3"
                value={config.ttsFormat}
                onChange={(e) => update({ ttsFormat: e.target.value })}
              />
            </div>
            <p className="text-xs text-muted-foreground">{t('voiceSettings.note')}</p>
          </div>
        </SettingsSection>
      )}

      <SpeechModelGuide />
    </div>
  );
}
