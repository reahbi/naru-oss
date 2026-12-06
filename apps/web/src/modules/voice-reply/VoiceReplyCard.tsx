import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AudioLines, Clock, Loader2, Pause, Play } from 'lucide-react';

import { Button } from '@/shared/ui';
import { voicePlayer } from '@/modules/chat/utils/voicePlayer';
import type { VoiceSnapshot } from '@/shared/types';

import { probeSpeech, speechPlayerId, toggleSpeech, useSpeechStatus } from './speechStore';

const textOf = (value: unknown): string => (typeof value === 'string'
  ? value
  : Array.isArray(value) ? value.map((part) => (part as { text?: string })?.text ?? '').join('') : '');

function parseToolResultPayload(toolResult: unknown): Record<string, unknown> | null {
  let value: unknown = textOf((toolResult as { content?: unknown } | null)?.content);
  for (let depth = 0; depth < 3 && typeof value === 'string'; depth += 1) {
    try {
      const parsed = JSON.parse(value);
      value = Array.isArray(parsed) ? textOf(parsed) : parsed;
    } catch {
      return null;
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** The speechId and initial wait flag the server's speak tool returned. */
export function parseSpeechMeta(toolResult: unknown): { speechId: string | null; waitingForBackgroundWork: boolean } {
  const payload = parseToolResultPayload(toolResult);
  const rawId = payload?.speechId;
  const speechId = typeof rawId === 'string' && /^[\w-]+$/.test(rawId) ? rawId : null;
  return { speechId, waitingForBackgroundWork: payload?.waitingForBackgroundWork === true };
}

/** The speechId the server's speak tool returned (plain, content blocks, or blocks as a string). */
export function parseSpeechId(toolResult: unknown): string | null {
  return parseSpeechMeta(toolResult).speechId;
}

/**
 * naru (2026-11-27): a speak call that came back without a speechId (the tool was not
 * offered on that turn, or "not a voice turn") made no voice, so there is no card.
 * Before, it read as "preparing" forever.
 */
export function madeNoVoice(toolResult: unknown): boolean {
  return Boolean(toolResult) && parseSpeechId(toolResult) === null;
}

/**
 * naru (M5): the spoken answer of a voice turn — a play button, never the script
 * (the narration is for the ear; the screen already has the written answer).
 */
export default function VoiceReplyCard({ toolResult }: { toolResult: unknown }) {
  const { t } = useTranslation('chat');
  const { speechId, waitingForBackgroundWork } = parseSpeechMeta(toolResult);
  const status = useSpeechStatus(speechId);
  useEffect(() => {
    if (speechId) probeSpeech(speechId);
  }, [speechId]);
  // Same adapter as chat's useTts: getSnapshot builds a new object while playing,
  // so it is copied into state only when it changes.
  const playerId = speechId ? speechPlayerId(speechId) : '';
  const [player, setPlayer] = useState<VoiceSnapshot>(() => voicePlayer.getSnapshot(playerId));
  useEffect(() => {
    const update = () => setPlayer((prev) => {
      const next = voicePlayer.getSnapshot(playerId);
      return prev.state === next.state && prev.error === next.error ? prev : next;
    });
    update();
    return voicePlayer.subscribe(update);
  }, [playerId]);
  if (madeNoVoice(toolResult) || status?.status === 'cancelled') return null;
  const failed = status?.status === 'failed';
  const missing = status?.status === 'missing';
  const waiting = status?.status === 'waiting' || (!status && waitingForBackgroundWork);
  const preparing = !failed && !missing && !waiting && (!toolResult || !speechId || !status || status.status === 'pending');
  const playing = player.state === 'playing';
  const loading = player.state === 'loading';
  const dataStatus = failed ? 'failed' : missing ? 'missing' : waiting ? 'waiting' : preparing ? 'pending' : 'ready';

  return (
    <div className="my-1 inline-flex max-w-full items-center gap-2 rounded-full border border-border bg-card py-1 pl-1 pr-3 shadow-sm" data-naru="voice-reply" data-status={dataStatus}>
      <Button
        type="button"
        size="sm"
        variant={playing ? 'default' : 'outline'}
        className="h-8 w-8 rounded-full p-0"
        disabled={preparing || waiting || failed || missing || !speechId}
        onClick={() => {
          voicePlayer.unlock();
          if (speechId) toggleSpeech(speechId);
        }}
        aria-label={playing ? t('naruVoice.stop', { defaultValue: 'Stop' }) : t('naruVoice.play', { defaultValue: 'Play voice reply' })}
        data-naru="voice-reply-play"
      >
        {preparing || loading
          ? <Loader2 className="h-4 w-4 animate-spin" />
          : waiting
            ? <Clock className="h-4 w-4" />
            : playing
              ? <Pause className="h-4 w-4" />
              : <Play className="h-4 w-4" />}
      </Button>
      <AudioLines className="h-4 w-4 shrink-0 text-muted-foreground" />
      <span className="truncate text-xs text-muted-foreground">
        {failed
          ? t('naruVoice.failed', { defaultValue: 'Voice reply failed' })
          : missing
            ? t('naruVoice.missing', { defaultValue: 'Voice reply unavailable' })
            : waiting
              ? t('naruVoice.waiting', { defaultValue: 'Voice reply will be ready when work finishes' })
              : preparing
                ? t('naruVoice.preparing', { defaultValue: 'Preparing voice reply…' })
                : player.error ?? t('naruVoice.ready', { defaultValue: 'Voice reply' })}
      </span>
    </div>
  );
}
