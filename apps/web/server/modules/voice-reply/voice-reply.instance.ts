import { getGlobalImageAssetsDir } from '@/shared/image-attachments.js';
import { createNotificationEvent, notifyUserIfEnabled } from '@/modules/notifications/index.js';
import { resolveOwnerLanguage } from '@/modules/user/user-language.js';
import { connectedClients, WS_OPEN_STATE } from '@/modules/websocket/services/websocket-state.service.js';
import { getLocaleMeta, normalizeLocale } from '../../../shared/locales.js';

import { createVoiceReplyService, type VoiceReplyService } from './voice-reply.service.js';

const TTS_TIMEOUT_MS = 15 * 60 * 1000;
/**
 * voice-final: 한 번 만들기의 시한 — 글 길이만큼(실측 2026-11-25: 1,004자 79초 · 1,107자 89초 · 1,683자 72초, 약 0.08초/자).
 * 앞에 선 다른 소리를 기다리는 몫까지 넉넉히 3분 + 0.25초/자, 15분을 넘지 않는다. 멈춘 것을 15분이 아니라 이 안에 알아채 다시 만든다.
 */
export function ttsTimeoutFor(script: string): number {
  return Math.min(TTS_TIMEOUT_MS, 180_000 + 250 * script.length);
}

/**
 * TTS through the same OpenAI-compatible backend as CloudCLI's voice module (VOICE_API_BASE_URL).
 * Also used by the morning briefing (flow, everyday-flow §5.9), so both speak with the same voice.
 */
export async function synthesizeWithBackend(script: string, language?: string): Promise<Buffer> {
  const baseUrl = (process.env.VOICE_API_BASE_URL || '').replace(/\/$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ttsTimeoutFor(script));
  const resolvedLang = language
    ? normalizeLocale(language)
    : (/[가-힣]/.test(script) ? 'ko' : resolveOwnerLanguage());
  const meta = getLocaleMeta(resolvedLang);
  const voice = process.env.VOICE_TTS_VOICE || meta.defaultTtsVoice;
  try {
    const response = await fetch(`${baseUrl}/audio/speech`, {
      method: 'POST',
      redirect: 'manual',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', ...(process.env.VOICE_API_KEY ? { Authorization: `Bearer ${process.env.VOICE_API_KEY}` } : {}) },
      body: JSON.stringify({ model: process.env.VOICE_TTS_MODEL || 'tts-1', voice, language: meta.ttsLangCode, input: script, response_format: 'mp3' }),
    });
    if (!response.ok) throw new Error(`TTS backend answered ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}

/** The voice backend can read aloud: set, and not a dictation-only engine (VOICE_TTS=off, Windows whisper.cpp). */
export const speechBackendConfigured = Boolean(process.env.VOICE_API_BASE_URL) && process.env.VOICE_TTS !== 'off';

/** Null when no voice backend reads aloud: voice turns then get no speak tool. */
export const voiceReply: VoiceReplyService | null = speechBackendConfigured
  ? createVoiceReplyService({
    synthesize: synthesizeWithBackend,
    log: (line) => console.log(line),
    assetsDir: getGlobalImageAssetsDir(),
    broadcast: (event) => {
      const payload = JSON.stringify({ ...event, timestamp: new Date().toISOString() });
      connectedClients.forEach((client) => {
        if (client.readyState === WS_OPEN_STATE) client.send(payload);
      });
    },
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
