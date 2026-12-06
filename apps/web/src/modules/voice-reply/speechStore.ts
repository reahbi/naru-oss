import { useEffect, useSyncExternalStore } from 'react';

import { authenticatedFetch } from '@/shared/api';
import { useWebSocket } from '@/shared/context/WebSocketContext';
import { voicePlayer } from '@/modules/chat/utils/voicePlayer';

/**
 * naru (M5): spoken answers. The server says `speech_ready` when a voice reply's
 * audio is made; the tab showing that session plays it at once (and tells the
 * server, so no "voice reply ready" push goes out). A push tap opens the session
 * with ?play=<speechId>.
 */
export type SpeechStatus = 'waiting' | 'pending' | 'ready' | 'failed' | 'cancelled' | 'missing';
type SpeechState = { status: SpeechStatus; sessionId?: string; error?: string };

const TERMINAL_STATUSES = new Set<SpeechStatus>(['ready', 'failed', 'cancelled', 'missing']);
const LIVE_POLL_CAP_MS = 45 * 60 * 1000;
const LEGACY_POLL_CAP_MS = 20 * 60 * 1000;

const speeches = new Map<string, SpeechState>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());
const subscribeStore = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const speechPlayerId = (speechId: string) => `naru-speech:${speechId}`;

const fetchSpeech = (speechId: string) => (signal: AbortSignal) =>
  authenticatedFetch(`/api/assets/files/${encodeURIComponent(`naru-speech-${speechId}.mp3`)}`, { signal });

export function markSpeechPlayed(speechId: string) {
  void authenticatedFetch(`/api/voice-reply/${encodeURIComponent(speechId)}/played`, { method: 'POST', body: '{}' }).catch(() => {});
}

export function playSpeech(speechId: string): Promise<void> {
  markSpeechPlayed(speechId);
  return voicePlayer.playRemote(speechPlayerId(speechId), fetchSpeech(speechId));
}

export function toggleSpeech(speechId: string) {
  markSpeechPlayed(speechId);
  voicePlayer.toggleRemote(speechPlayerId(speechId), fetchSpeech(speechId));
}

const viewedSessionId = () => window.location.pathname.match(/\/session\/([^/?#]+)/)?.[1] ?? null;

/** Mounted once with the workspace. */
export function useSpeechSync(): void {
  const { subscribe } = useWebSocket();
  useEffect(() => {
    // Opened from a "voice reply ready" push.
    const params = new URLSearchParams(window.location.search);
    const fromPush = params.get('play');
    if (fromPush) {
      params.delete('play');
      const query = params.toString();
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
      speeches.set(fromPush, { status: 'ready' });
      emit();
      void playSpeech(fromPush);
    }
    return subscribe((event) => {
      const message = event as { kind?: string; sessionId?: string; speechId?: string; error?: string; reason?: string };
      if (!message.speechId) return;
      if (message.kind === 'speech_ready') {
        speeches.set(message.speechId, { status: 'ready', sessionId: message.sessionId });
        emit();
        if (message.sessionId && message.sessionId === viewedSessionId() && document.visibilityState === 'visible') {
          void playSpeech(message.speechId);
        }
      } else if (message.kind === 'speech_failed') {
        const status: SpeechStatus = message.reason === 'cancelled' ? 'cancelled' : 'failed';
        speeches.set(message.speechId, { status, sessionId: message.sessionId, error: message.error });
        emit();
      }
    });
  }, [subscribe]);
}

/** Status of one reply: undefined until probed or announced by WebSocket. */
export function useSpeechStatus(speechId: string | null): SpeechState | undefined {
  return useSyncExternalStore(subscribeStore, () => (speechId ? speeches.get(speechId) : undefined), () => undefined);
}

const isValidLookupStatus = (value: unknown): value is SpeechStatus =>
  value === 'waiting' || value === 'pending' || value === 'ready' || value === 'failed' || value === 'cancelled' || value === 'missing';

const setSpeechStatus = (speechId: string, status: SpeechStatus) => {
  const prev = speeches.get(speechId);
  if (prev?.status === status) return;
  speeches.set(speechId, { ...prev, status });
  emit();
};

/**
 * A reply the store has not heard about (history, or the event came before the
 * row): asks the server for its live status (`waiting` / `pending` / `ready` /
 * `failed` / `cancelled` / `missing`). Stops immediately once terminal so
 * dropped or expired replies never spin forever.
 */
const probing = new Set<string>();
export function probeSpeech(speechId: string) {
  const existing = speeches.get(speechId)?.status;
  if (probing.has(speechId) || (existing && TERMINAL_STATUSES.has(existing))) return;
  probing.add(speechId);
  const started = Date.now();
  const check = async () => {
    const known = speeches.get(speechId)?.status;
    if (known && TERMINAL_STATUSES.has(known)) {
      probing.delete(speechId);
      return;
    }

    const statusRes = await authenticatedFetch(`/api/voice-reply/${encodeURIComponent(speechId)}/status`).catch(() => null);
    if (statusRes?.ok) {
      const body = await statusRes.json().catch(() => null) as { status?: unknown } | null;
      const serverStatus = isValidLookupStatus(body?.status) ? body.status : null;
      if (serverStatus === 'ready' || serverStatus === 'failed' || serverStatus === 'cancelled') {
        setSpeechStatus(speechId, serverStatus);
        probing.delete(speechId);
        return;
      }
      if (serverStatus === 'missing') {
        // An asset could live on a remote computer behind hub fallback: verify once before marking missing.
        const head = await authenticatedFetch(`/api/assets/files/${encodeURIComponent(`naru-speech-${speechId}.mp3`)}`, { method: 'HEAD' }).catch(() => null);
        setSpeechStatus(speechId, head?.ok ? 'ready' : 'missing');
        probing.delete(speechId);
        return;
      }
      if (serverStatus === 'waiting' || serverStatus === 'pending') {
        setSpeechStatus(speechId, serverStatus);
        if (Date.now() - started < LIVE_POLL_CAP_MS) setTimeout(() => void check(), 4000);
        else {
          setSpeechStatus(speechId, 'missing');
          probing.delete(speechId);
        }
        return;
      }
    }

    // Legacy fallback when talking to an older server without /status.
    const response = await authenticatedFetch(`/api/assets/files/${encodeURIComponent(`naru-speech-${speechId}.mp3`)}`, { method: 'HEAD' }).catch(() => null);
    if (response?.ok) {
      setSpeechStatus(speechId, 'ready');
      probing.delete(speechId);
      return;
    }
    if (!speeches.has(speechId)) {
      setSpeechStatus(speechId, 'pending');
    }
    if (Date.now() - started < LEGACY_POLL_CAP_MS) setTimeout(() => void check(), 4000);
    else {
      setSpeechStatus(speechId, 'missing');
      probing.delete(speechId);
    }
  };
  void check();
}

/** Test-only helper to clear cached speech statuses between cases. */
export function resetSpeechStoreForTests() {
  speeches.clear();
  probing.clear();
  emit();
}
