import { Loader2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { VoiceInputState } from '@/shared/types';
import { cn } from '@/shared/utils';

export const COMPOSER_VOICE_TOGGLE_EVENT = 'naru:composer-voice-toggle';

type Props = {
  state: VoiceInputState;
  elapsedSec: number;
  onCancel: () => void;
  shortcutLabel?: string;
  canDirectSend?: boolean;
  compact?: boolean;
  className?: string;
};

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * naru: thin status strip shown while voice dictation is recording or transcribing.
 * Shared by ChatComposer and CommandPalette so both surfaces give the same cues.
 */
export default function VoiceRecordingBar({
  state,
  elapsedSec,
  onCancel,
  shortcutLabel,
  canDirectSend = true,
  compact = false,
  className,
}: Props) {
  const { t } = useTranslation('chat');
  if (state === 'idle') return null;

  const hints = [
    shortcutLabel
      ? t('voice.hintInsert', { key: shortcutLabel, defaultValue: '{{key}} insert' })
      : null,
    canDirectSend
      ? t('voice.hintSend', { defaultValue: 'Enter send' })
      : null,
    t('voice.hintCancel', { defaultValue: 'Esc cancel' }),
  ].filter(Boolean);

  return (
    <div
      data-naru="voice-recording-bar"
      data-voice-state={state}
      role="status"
      aria-live="polite"
      className={cn(
        'flex items-center justify-between gap-2 text-xs',
        compact
          ? 'border-b border-border bg-red-500/5 px-3 py-1.5'
          : 'rounded-xl border border-red-500/20 bg-red-500/5 px-3 py-1.5',
        state === 'transcribing' && 'border-border bg-muted/50',
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        {state === 'recording' ? (
          <>
            <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-red-500" aria-hidden />
            <span className="font-medium text-red-600 dark:text-red-400">
              {t('voice.recording', { defaultValue: 'Listening' })}
            </span>
            <span className="tabular-nums text-muted-foreground">{formatDuration(elapsedSec)}</span>
          </>
        ) : (
          <>
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-muted-foreground" aria-hidden />
            <span className="font-medium text-foreground">{t('voice.transcribing')}</span>
          </>
        )}
      </div>

      {state === 'recording' && (
        <div className="flex shrink-0 items-center gap-2">
          <span className="hidden text-muted-foreground sm:inline">{hints.join(' · ')}</span>
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              onCancel();
            }}
            data-naru="voice-recording-cancel"
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            aria-label={t('voice.cancelRecording', { defaultValue: 'Cancel recording' })}
          >
            <X className="h-3 w-3" />
            <span>{t('voice.cancel', { defaultValue: 'Cancel' })}</span>
          </button>
        </div>
      )}
    </div>
  );
}
