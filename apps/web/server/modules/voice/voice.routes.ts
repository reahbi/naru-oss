import { Readable } from 'node:stream';

import express from 'express';

import { resolveUserLanguage } from '@/modules/user/user-language.js';
import type { VoiceRequestOverrides, VoiceService, VoiceServiceResult } from '@/shared/types.js';
import { asyncHandler } from '@/shared/utils.js';

import type { VoiceSetup } from './voice-setup.js';
import {
  applyDictationPipeline,
  normalizeDictationSettings,
  readDictationSettings,
  writeDictationSettings,
} from './dictation-pipeline.js';
import {
  deleteManagedVoiceModel,
  getVoiceModelCatalog,
  selectVoiceModel,
} from './voice-models.js';

type VoiceRouterDependencies = {
  voiceService: VoiceService;
  parseAudioUpload: express.RequestHandler;
  /** "Speak to type" install from the screen (first-run step, Settings › Voice). */
  setup?: VoiceSetup;
};

function readHeaderValue(value: string | string[] | undefined): string | undefined {
  const normalizedValue = Array.isArray(value) ? value[0] : value;
  const trimmedValue = normalizedValue?.trim();
  return trimmedValue || undefined;
}

function readEncodedHeader(value: string | string[] | undefined): string | undefined {
  const raw = readHeaderValue(value);
  if (!raw) return undefined;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function parseVoiceOverrides(request: express.Request): VoiceRequestOverrides {
  const userId = (request as express.Request & { user?: { id?: number } }).user?.id ?? null;
  const bodyLang = typeof request.body?.language === 'string' ? request.body.language.trim() : undefined;
  const headerLang = readHeaderValue(request.headers['x-voice-language']);
  const language = headerLang || bodyLang || resolveUserLanguage(userId);
  const bodyVoice = typeof request.body?.voice === 'string' ? request.body.voice.trim() : undefined;
  const bodyTone = typeof request.body?.tone === 'string' ? request.body.tone.trim() : undefined;
  return {
    apiKey: readHeaderValue(request.headers['x-voice-api-key']),
    sttModel: readHeaderValue(request.headers['x-voice-stt-model']),
    ttsModel: readHeaderValue(request.headers['x-voice-tts-model']),
    ttsVoice: readHeaderValue(request.headers['x-voice-tts-voice']) || bodyVoice || undefined,
    ttsTone: readHeaderValue(request.headers['x-voice-tts-tone']) || bodyTone || undefined,
    ttsFormat: readHeaderValue(request.headers['x-voice-tts-format']),
    language,
    sttPrompt: readHeaderValue(request.headers['x-voice-stt-prompt']),
    source: readHeaderValue(request.headers['x-voice-source']),
    projectId: readHeaderValue(request.headers['x-voice-project-id']),
    projectName: readEncodedHeader(request.headers['x-voice-project-name']),
  };
}

function sendFailure<TValue>(
  response: express.Response,
  result: VoiceServiceResult<TValue>,
): result is Extract<VoiceServiceResult<TValue>, { ok: false }> {
  if (result.ok) {
    return false;
  }

  response.status(result.status).json({ error: result.error });
  return true;
}

/**
 * Creates the transport-only router used by the Voice composition root. It is
 * exported for Voice route tests; other modules consume only the composed
 * router exposed from the Voice barrel.
 */
export function createVoiceRouter(dependencies: VoiceRouterDependencies): express.Router {
  const router = express.Router();

  router.get('/health', (_request, response) => {
    response.json(dependencies.voiceService.getHealth());
  });

  // naru (T2-1): rule-based dictation cleanup & custom vocabulary settings.
  router.get('/dictation-settings', (_request, response) => {
    response.json(readDictationSettings());
  });

  router.put('/dictation-settings', (request, response) => {
    const saved = writeDictationSettings(request.body ?? {});
    response.json(saved);
  });

  router.post('/dictation-settings/preview', (request, response) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const text = typeof body.text === 'string' ? body.text : '';
    const settings = body.settings ? normalizeDictationSettings(body.settings) : readDictationSettings();
    const projectName = typeof body.projectName === 'string' ? body.projectName : null;
    const output = applyDictationPipeline(text, {
      source: 'composer',
      projectName,
      settings,
    });
    response.json({ text: output });
  });

  // naru (T2-2): OS-specific 3-model STT catalog, selection, and safe managed-file deletion.
  router.get('/models', (_request, response) => {
    response.json(getVoiceModelCatalog());
  });

  router.post('/models/select', (request, response) => {
    const id = typeof request.body?.id === 'string' ? request.body.id.trim() : '';
    try {
      const updated = selectVoiceModel(id);
      response.json(updated);
    } catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  router.delete('/models/:id', (request, response) => {
    try {
      const result = deleteManagedVoiceModel(String(request.params.id || '').trim());
      response.json(result);
    } catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  router.get('/setup', (_request, response) => {
    if (!dependencies.setup) {
      response.status(404).json({ error: 'not available' });
      return;
    }
    response.json(dependencies.setup.status());
  });

  router.post('/setup/install', (request, response) => {
    if (!dependencies.setup) {
      response.status(404).json({ error: 'not available' });
      return;
    }
    const userId = (request as express.Request & { user?: { id?: number } }).user?.id ?? null;
    // whisper.cpp takes a two-letter code (ko, en...); Cohere reads the language per request.
    const language = (resolveUserLanguage(userId) || 'ko').split(/[-_]/)[0].toLowerCase();
    const status = dependencies.setup.install(language);
    response.status(status.supported ? 202 : 400).json(status);
  });

  router.post('/transcribe', (request, response, next) => {
    dependencies.parseAudioUpload(request, response, (uploadError?: unknown) => {
      if (uploadError) {
        const message = uploadError instanceof Error ? uploadError.message : String(uploadError);
        response.status(400).json({ error: message });
        return;
      }

      // Multer uses a callback API, so bridge its parsed request into the async
      // service call and forward unexpected rejections to Express middleware.
      void (async () => {
        if (!request.file) {
          response.status(400).json({ error: 'No audio uploaded' });
          return;
        }

        const result = await dependencies.voiceService.transcribe({
          audio: {
            bytes: request.file.buffer,
            mimeType: request.file.mimetype || 'audio/webm',
            fileName: request.file.originalname || 'recording.webm',
          },
          overrides: parseVoiceOverrides(request),
        });

        if (sendFailure(response, result)) {
          return;
        }

        response.json(result.value);
      })().catch(next);
    });
  });

  router.post('/tts', asyncHandler(async (request, response) => {
    const text = request.body?.text;
    if (typeof text !== 'string' || !text.trim()) {
      response.status(400).json({ error: 'text required' });
      return;
    }

    const result = await dependencies.voiceService.synthesizeSpeech({
      text,
      overrides: parseVoiceOverrides(request),
    });
    if (sendFailure(response, result)) {
      return;
    }

    response.setHeader('Content-Type', result.value.contentType);
    response.setHeader('Cache-Control', 'no-store');
    if (!result.value.body) {
      response.end();
      return;
    }

    Readable.fromWeb(result.value.body).on('error', (error) => response.destroy(error)).pipe(response);
  }));

  return router;
}
