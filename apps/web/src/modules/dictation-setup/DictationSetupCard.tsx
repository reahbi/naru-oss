/**
 * naru (2026-12-09): "speak to type" on this computer — one card for the first-run step and
 * Settings › Voice. One engine per kind of computer (Mac: Cohere Transcribe 2, Windows:
 * whisper), one button, and the install keeps going when the screen moves on.
 */
import { AlertCircle, Check, Loader2, Mic } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { DictationSetupStatus } from '@/modules/dictation-setup/dictationSetupStore';
import { startDictationInstall, useDictationSetup } from '@/modules/dictation-setup/dictationSetupStore';
import { useOptionalSetUiPreference, useUiPreferenceOr } from '@/shared/context/UiPreferencesContext';
import { Button } from '@/shared/ui';

function engineName(engine: DictationSetupStatus['engine']) {
  return engine === 'cohere' ? 'Cohere Transcribe 2' : 'Whisper large-v3-turbo';
}

function sizeText(sizeMB: number) {
  return sizeMB >= 1000 ? `${(sizeMB / 1000).toFixed(1)}GB` : `${sizeMB}MB`;
}

export default function DictationSetupCard() {
  const { t } = useTranslation('settings');
  const { status, loaded } = useDictationSetup();
  const [starting, setStarting] = useState(false);
  const setPreference = useOptionalSetUiPreference();
  const voiceEnabled = useUiPreferenceOr('voiceEnabled', true);

  if (!loaded) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-border p-4 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        {t('dictationSetup.checking', { defaultValue: 'Checking this computer…' })}
      </div>
    );
  }
  if (!status) return null;

  const install = async () => {
    // Choosing to install is choosing to speak: turn the mic on too (it starts off for a new user).
    setPreference?.('voiceEnabled', true);
    setStarting(true);
    try {
      await startDictationInstall();
    } finally {
      setStarting(false);
    }
  };

  const shell = 'rounded-xl border border-border bg-card/60 p-4';

  // An engine is there but voice is switched off (Settings › Voice, above this card).
  if (status.configured && status.state !== 'ready' && status.state !== 'installing' && !voiceEnabled) {
    return (
      <div className={shell} data-naru="dictation-setup" data-state="off">
        <p className="text-sm text-muted-foreground">
          {t('dictationSetup.voiceOff', { defaultValue: 'The speech engine is ready. Turn on voice above to show the mic button.' })}
        </p>
      </div>
    );
  }

  if (status.state === 'ready' || (status.configured && status.state !== 'installing')) {
    const justInstalled = status.state === 'ready';
    return (
      <div className={shell} data-naru="dictation-setup" data-state="ready">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary">
            <Check className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground">
              {justInstalled
                ? t('dictationSetup.readyTitle', { defaultValue: 'Ready to speak' })
                : t('dictationSetup.configuredTitle', { defaultValue: 'Speak to type is on' })}
            </p>
            <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
              {justInstalled
                ? t('dictationSetup.readyBody', { defaultValue: 'Press the mic button next to the message box and speak.' })
                : status.local
                  ? t('dictationSetup.configuredLocal', { defaultValue: 'This computer turns what you say into text.' })
                  : t('dictationSetup.configuredRemote', { defaultValue: 'Another of your computers turns what you say into text.' })}
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (!status.supported) {
    return (
      <div className={shell} data-naru="dictation-setup" data-state="unsupported">
        <p className="text-sm text-muted-foreground">
          {t('dictationSetup.unsupported', { defaultValue: 'A speech engine cannot be installed on this computer yet. It works on Macs with Apple chips and on Windows.' })}
        </p>
      </div>
    );
  }

  if (status.state === 'installing') {
    const stepText = status.step === 'download'
      ? t('dictationSetup.stepDownload', { defaultValue: 'Downloading the speech model' })
      : status.step === 'start'
        ? t('dictationSetup.stepStart', { defaultValue: 'Starting it' })
        : t('dictationSetup.stepPrepare', { defaultValue: 'Getting things ready' });
    const percent = status.step === 'download' ? status.percent : null;
    return (
      <div className={shell} data-naru="dictation-setup" data-state="installing">
        <div className="flex items-center justify-between gap-3 text-sm">
          <span className="flex items-center gap-2 font-medium text-foreground">
            <Loader2 className="h-4 w-4 animate-spin text-primary" />
            {stepText}
          </span>
          {percent !== null && <span className="tabular-nums text-muted-foreground">{percent}%</span>}
        </div>
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-muted">
          <div
            className={`h-full rounded-full bg-primary transition-all duration-500 ${percent === null ? 'w-1/3 animate-pulse' : ''}`}
            style={percent === null ? undefined : { width: `${Math.max(3, percent)}%` }}
          />
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          {t('dictationSetup.keepsGoing', { defaultValue: 'It keeps going in the background — you can move on.' })}
        </p>
      </div>
    );
  }

  const failed = status.state === 'failed';
  const gb = Math.ceil((status.sizeMB * 1.2) / 1000);
  return (
    <div className={shell} data-naru="dictation-setup" data-state={failed ? 'failed' : 'idle'}>
      <div className="flex items-start gap-3">
        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-secondary text-foreground">
          <Mic className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-foreground">{engineName(status.engine)}</p>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
            {status.engine === 'cohere'
              ? t('dictationSetup.aboutCohere', { defaultValue: 'Runs on this Mac\'s Apple chip. Fast and good in noise. About {{size}} download.', size: sizeText(status.sizeMB) })
              : t('dictationSetup.aboutWhisper', { defaultValue: 'Runs on the processor, no graphics card needed. About {{size}} download.', size: sizeText(status.sizeMB) })}
          </p>
        </div>
      </div>

      {failed && (
        <div role="alert" className="mt-3 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
          <p className="flex items-start gap-1.5">
            <AlertCircle className="mt-px h-3.5 w-3.5 shrink-0" />
            <span>{t(`dictationSetup.error.${status.error ?? 'unknown'}`, { gb, defaultValue: 'It could not be installed. Try again, or ask Claude in a conversation to set up speak to type.' })}</span>
          </p>
          {status.detail && (
            <details className="mt-1.5 text-destructive/80">
              <summary className="cursor-pointer select-none">{t('dictationSetup.details', { defaultValue: 'Details' })}</summary>
              <p className="mt-1 break-words font-mono text-[11px]">{status.detail}</p>
            </details>
          )}
        </div>
      )}

      <div className="mt-3 flex items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          {t('dictationSetup.private', { defaultValue: 'Your voice stays on this computer.' })}
        </p>
        <Button size="sm" onClick={install} disabled={starting} data-naru="dictation-install">
          {starting && <Loader2 className="animate-spin" />}
          {failed
            ? t('dictationSetup.retry', { defaultValue: 'Try again' })
            : t('dictationSetup.install', { defaultValue: 'Install on this computer' })}
        </Button>
      </div>
    </div>
  );
}
