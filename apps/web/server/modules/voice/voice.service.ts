import type {
  VoiceAudioUpload,
  VoiceRequestOverrides,
  VoiceService,
  VoiceServiceResult,
  VoiceSpeechPayload,
} from '@/shared/types.js';
import { getLocaleMeta, matchSupportedLocale } from '../../../shared/locales.js';
import { applySttCorrections } from '@/shared/stt-corrections.js';
import { applyDictationPipeline } from './dictation-pipeline.js';

type VoiceServiceDependencies = {
  defaults: {
    baseUrl: string;
    apiKey: string;
    sttModel: string;
    ttsModel: string;
    ttsVoice: string;
    ttsTone?: string;
  };
  /** Dynamic TTS defaults (e.g. from secretary voice settings) when the request sends no override. */
  getDefaults?: () => { ttsVoice?: string; ttsTone?: string } | null;
  timeoutMs: number;
  fetchBackend(url: string, options: RequestInit): Promise<Response>;
  /**
   * The backend is whisper.cpp's own server (Windows, scripts/naru-voice-windows.ps1,
   * VOICE_STT_FIT_CONTEXT=1): short WAV clips get an `audio_ctx` sized to their length.
   */
  fitContext?: boolean;
  /** False when the backend only transcribes (VOICE_TTS=off): the screen then hides read-aloud. */
  speech?: boolean;
};

type ResolvedVoiceConfig = VoiceServiceDependencies['defaults'] & {
  ttsFormat: string;
  language?: string;
  sttPrompt?: string;
};

function resolveVoiceConfig(
  defaults: VoiceServiceDependencies['defaults'],
  overrides: VoiceRequestOverrides,
  dynamic?: { ttsVoice?: string; ttsTone?: string } | null,
): ResolvedVoiceConfig {
  return {
    baseUrl: defaults.baseUrl,
    apiKey: overrides.apiKey || defaults.apiKey,
    sttModel: overrides.sttModel || defaults.sttModel,
    ttsModel: overrides.ttsModel || defaults.ttsModel,
    ttsVoice: overrides.ttsVoice || dynamic?.ttsVoice || defaults.ttsVoice,
    ttsTone: overrides.ttsTone || dynamic?.ttsTone || defaults.ttsTone || undefined,
    ttsFormat: overrides.ttsFormat?.trim() ?? '',
    language: overrides.language?.trim() || undefined,
    sttPrompt: overrides.sttPrompt?.trim() || undefined,
  };
}

function validateBackendBaseUrl(baseUrl: string): boolean {
  try {
    const parsedUrl = new URL(baseUrl);
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return false;
    }

    // Local and private backends are supported intentionally. Only link-local
    // metadata addresses remain blocked as a defense in depth measure.
    return parsedUrl.hostname !== '169.254.169.254'
      && !parsedUrl.hostname.startsWith('169.254.');
  } catch {
    return false;
  }
}

function authorizationHeader(apiKey: string): Record<string, string> {
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}

function backendFailure(status: number, responseText?: string): VoiceServiceResult<never> {
  if (status === 401 || status === 403) {
    return {
      ok: false,
      status: 502,
      error: 'Voice backend rejected the request (check the API key).',
    };
  }

  return {
    ok: false,
    status,
    error: responseText || 'voice backend error',
  };
}

function unreachableBackendFailure(error: unknown, timeoutMs: number): VoiceServiceResult<never> {
  if (error instanceof Error && error.name === 'AbortError') {
    return {
      ok: false,
      status: 504,
      error: `Voice backend timed out after ${Math.round(timeoutMs / 1000)}s. Check your voice backend.`,
    };
  }

  const message = error instanceof Error ? error.message : String(error);
  return {
    ok: false,
    status: 502,
    error: `Voice backend unreachable: ${message}`,
  };
}

function validateConfiguredBackend(config: ResolvedVoiceConfig): VoiceServiceResult<never> | null {
  if (!config.baseUrl) {
    return { ok: false, status: 503, error: 'No voice backend configured' };
  }

  if (!validateBackendBaseUrl(config.baseUrl)) {
    return { ok: false, status: 400, error: 'Invalid voice backend URL.' };
  }

  return null;
}

/** Seconds of audio in a PCM WAV file, from its header; null for anything else. */
export function wavSeconds(bytes: Uint8Array): number | null {
  if (bytes.length < 44) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (offset: number) => String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
  let byteRate = 0;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const id = tag(offset);
    const size = view.getUint32(offset + 4, true);
    if (id === 'fmt ' && offset + 16 <= bytes.length) byteRate = view.getUint32(offset + 16, true);
    if (id === 'data') {
      if (!byteRate) return null;
      return Math.min(size, bytes.length - offset - 8) / byteRate;
    }
    offset += 8 + size + (size % 2);
  }
  return null;
}

/** Clips longer than this keep whisper's full 30 s context (a cut one repeated sentences, measured). */
export const FIT_CONTEXT_MAX_SECONDS = 10;

/**
 * whisper's encoder always works on 30 s (1500 frames, 50 a second), which on a CPU
 * costs ~10 s even for a 3-second sentence. `audio_ctx` shrinks that window. Measured on
 * a Ryzen 7 5700X (2026-12-02, Korean clips of 1-8 s): ~3.5 s each instead of ~11 s,
 * same text. Only short clips: with a cut context a 19 s clip repeated its last
 * sentence, and so did a 2 s clip at 384 frames — hence the 512 floor.
 */
export function fitAudioContext(seconds: number | null): number | null {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0 || seconds > FIT_CONTEXT_MAX_SECONDS) return null;
  const frames = Math.ceil(((seconds + 2) * 50) / 64) * 64;
  return Math.min(1500, Math.max(512, frames));
}

/**
 * A cut context sometimes makes whisper write the same segment twice in a row
 * (one per line). Drops such exact repeats; used only when `audio_ctx` was sent.
 */
export function dropRepeatedSegments(text: string): string {
  const lines = text.split('\n');
  const kept: string[] = [];
  for (const line of lines) {
    const previous = kept.length ? kept[kept.length - 1].trim() : '';
    if (line.trim() && line.trim() === previous) continue;
    kept.push(line);
  }
  return kept.join('\n');
}

function createTranscriptionFormData(
  audio: VoiceAudioUpload,
  sttModel: string,
  audioCtx: number | null,
  language?: string,
  sttPrompt?: string,
): FormData {
  const formData = new FormData();
  formData.append('file', new Blob([audio.bytes], { type: audio.mimeType }), audio.fileName);
  formData.append('model', sttModel);
  if (audioCtx) formData.append('audio_ctx', String(audioCtx));
  if (language) {
    const matched = matchSupportedLocale(language);
    formData.append('language', matched ? getLocaleMeta(matched).sttLanguage : language);
  }
  if (sttPrompt) formData.append('prompt', sttPrompt);
  return formData;
}

/**
 * Creates the Voice application service used by the Voice composition root and
 * its unit tests. The outbound request function and server configuration are
 * required so the service never reads globals or creates production defaults.
 */
export function createVoiceService(dependencies: VoiceServiceDependencies): VoiceService {
  return {
    getHealth: () => {
      const configured = Boolean(dependencies.defaults.baseUrl);
      return { configured, speech: configured && dependencies.speech !== false };
    },

    async transcribe(input) {
      const config = resolveVoiceConfig(dependencies.defaults, input.overrides);
      const configurationFailure = validateConfiguredBackend(config);
      if (configurationFailure) {
        return configurationFailure;
      }

      const audioCtx = dependencies.fitContext === true ? fitAudioContext(wavSeconds(input.audio.bytes)) : null;
      const clean = (text: string) => {
        const deduped = audioCtx ? dropRepeatedSegments(text) : text;
        const pipelined = applyDictationPipeline(deduped, {
          source: input.overrides.source,
          projectId: input.overrides.projectId,
          projectName: input.overrides.projectName,
        });
        return applySttCorrections(pipelined);
      };
      try {
        const response = await dependencies.fetchBackend(
          `${config.baseUrl}/audio/transcriptions`,
          {
            method: 'POST',
            headers: authorizationHeader(config.apiKey),
            body: createTranscriptionFormData(input.audio, config.sttModel, audioCtx, config.language, config.sttPrompt),
          },
        );
        const responseText = await response.text();
        if (!response.ok) {
          return backendFailure(response.status, responseText);
        }

        try {
          const parsed = JSON.parse(responseText) as { text?: unknown };
          return {
            ok: true,
            value: { text: typeof parsed.text === 'string' ? clean(parsed.text) : '' },
          };
        } catch {
          return { ok: true, value: { text: clean(responseText) } };
        }
      } catch (error) {
        return unreachableBackendFailure(error, dependencies.timeoutMs);
      }
    },

    async synthesizeSpeech(input) {
      const config = resolveVoiceConfig(dependencies.defaults, input.overrides, dependencies.getDefaults?.());
      const configurationFailure = validateConfiguredBackend(config);
      if (configurationFailure) {
        return configurationFailure;
      }

      try {
        const response = await dependencies.fetchBackend(`${config.baseUrl}/audio/speech`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...authorizationHeader(config.apiKey),
          },
          body: JSON.stringify({
            model: config.ttsModel,
            voice: config.ttsVoice,
            input: input.text,
            ...(config.ttsTone ? { tone: config.ttsTone } : {}),
            ...(config.ttsFormat ? { response_format: config.ttsFormat } : {}),
            ...(config.language
              ? {
                language: (() => {
                  const matched = matchSupportedLocale(config.language);
                  return matched ? getLocaleMeta(matched).ttsLangCode : config.language;
                })(),
              }
              : {}),
          }),
        });

        if (!response.ok) {
          const responseText = await response.text().catch(() => 'tts failed');
          return backendFailure(response.status, responseText);
        }

        const value: VoiceSpeechPayload = {
          contentType: response.headers.get('content-type') || 'audio/mpeg',
          body: response.body,
        };
        return { ok: true, value };
      } catch (error) {
        return unreachableBackendFailure(error, dependencies.timeoutMs);
      }
    },
  };
}
