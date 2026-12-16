import { getGlobalImageAssetsDir } from '@/shared/image-attachments.js';
import { createNotificationEvent, notifyUserIfEnabled } from '@/modules/notifications/index.js';
import { resolveOwnerLanguage } from '@/modules/user/user-language.js';
import { isRealPhoneDeviceId, isTestSession } from '@/modules/devices/test-device.js';
import { clientDevices, connectedClients, WS_OPEN_STATE } from '@/modules/websocket/services/websocket-state.service.js';
import { getLocaleMeta, normalizeLocale } from '../../../shared/locales.js';

import { createVoiceReplyService, type VoiceReplyService } from './voice-reply.service.js';

const TTS_TIMEOUT_MS = 15 * 60 * 1000;
/**
 * voice-final: the time limit for making one, by text length (measured 2026-11-25: 1,004 characters 79 s, 1,107 characters 89 s, 1,683 characters 72
 * s; about 0.08 s per character).
 * With room for waiting behind other audio in the queue: 3 minutes + 0.25 s per character, never more than 15 minutes. A stuck one is noticed within
 * this limit, not after 15 minutes, and made again.
 */
export function ttsTimeoutFor(script: string): number {
  return Math.min(TTS_TIMEOUT_MS, 180_000 + 250 * script.length);
}

let ttsPrefSource: (() => { voice?: string; tone?: string } | null) | null = null;
export function setVoiceTtsPreference(source: (() => { voice?: string; tone?: string } | null) | null): void {
  ttsPrefSource = source;
}

/**
 * TTS through the same OpenAI-compatible backend as CloudCLI's voice module (VOICE_API_BASE_URL).
 * Also used by the morning briefing (flow, everyday-flow §5.9), so both speak with the same voice.
 */
export async function synthesizeWithBackend(script: string, language?: string, override?: { voice?: string; tone?: string; speed?: number }): Promise<Buffer> {
  const baseUrl = (process.env.VOICE_API_BASE_URL || '').replace(/\/$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ttsTimeoutFor(script));
  const resolvedLang = language
    ? normalizeLocale(language)
    : (/[가-힣]/.test(script) ? 'ko' : resolveOwnerLanguage());
  const meta = getLocaleMeta(resolvedLang);
  const pref = ttsPrefSource?.() ?? null;
  const voice = override?.voice || pref?.voice || process.env.VOICE_TTS_VOICE || meta.defaultTtsVoice;
  const tone = override?.tone || pref?.tone || undefined;
  try {
    const response = await fetch(`${baseUrl}/audio/speech`, {
      method: 'POST',
      redirect: 'manual',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', ...(process.env.VOICE_API_KEY ? { Authorization: `Bearer ${process.env.VOICE_API_KEY}` } : {}) },
      body: JSON.stringify({
        model: process.env.VOICE_TTS_MODEL || 'tts-1',
        voice,
        ...(tone ? { tone } : {}),
        ...(override?.speed ? { speed: override.speed } : {}),
        language: meta.ttsLangCode,
        input: script,
        response_format: 'mp3',
      }),
    });
    if (!response.ok) throw new Error(`TTS backend answered ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}

/**
 * `speech_ready` · `speech_failed` to the chat sockets. phone-isolation: a test session's voice reply skips the real
 * phones' sockets (a phone in real use must not play it); desktops, the web and sockets of unknown devices get it as before.
 */
export function broadcastSpeechEvent(event: { sessionId: string } & Record<string, unknown>): void {
  const payload = JSON.stringify({ ...event, timestamp: new Date().toISOString() });
  const testOnly = isTestSession(event.sessionId);
  connectedClients.forEach((client) => {
    if (client.readyState !== WS_OPEN_STATE) return;
    if (testOnly && isRealPhoneDeviceId(clientDevices.get(client) ?? null)) return;
    client.send(payload);
  });
}

/** The voice backend can read aloud: set, and not a dictation-only engine (VOICE_TTS=off, Windows whisper.cpp). */
export const speechBackendConfigured = Boolean(process.env.VOICE_API_BASE_URL) && process.env.VOICE_TTS !== 'off';

/** Null when no voice backend reads aloud: voice turns then get no speak tool. */
export const voiceReply: VoiceReplyService | null = speechBackendConfigured
  ? createVoiceReplyService({
    synthesize: synthesizeWithBackend,
    log: (line) => console.log(line),
    assetsDir: getGlobalImageAssetsDir(),
    broadcast: broadcastSpeechEvent,
    notifyReady: ({ userId, sessionId, speechId }) => {
      console.log('[naru] voice reply not played in a tab; sending push', { sessionId, speechId });
      if (!userId) return;
      notifyUserIfEnabled({
        userId,
        event: createNotificationEvent({ provider: 'claude', sessionId, kind: 'info', code: 'voice.ready', meta: { speechId }, dedupeKey: `voice:${speechId}` } as never),
      } as never);
    },
  })
  : null;
