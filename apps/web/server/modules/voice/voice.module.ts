import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import multer from 'multer';

import { findApplicationRoot, getModuleDirectory } from '@/shared/utils.js';

import { createVoiceSetup } from './voice-setup.js';
import { createVoiceRouter } from './voice.routes.js';
import { createVoiceService } from './voice.service.js';

const DEFAULT_VOICE_TIMEOUT_MS = 300_000;
const parsedTimeoutMs = Number(process.env.VOICE_TIMEOUT_MS);
const voiceTimeoutMs = Number.isFinite(parsedTimeoutMs) && parsedTimeoutMs > 0
  ? parsedTimeoutMs
  : DEFAULT_VOICE_TIMEOUT_MS;

let dynamicDefaults: (() => { ttsVoice?: string; ttsTone?: string } | null) | null = null;
export function setVoiceDefaults(source: (() => { ttsVoice?: string; ttsTone?: string } | null) | null): void {
  dynamicDefaults = source;
}

const voiceDependencies: Parameters<typeof createVoiceService>[0] = {
  defaults: {
    // The server-controlled URL is intentional: frontend-configured custom
    // backends are called directly by the browser and never become SSRF input.
    baseUrl: (process.env.VOICE_API_BASE_URL || '').replace(/\/$/, ''),
    apiKey: process.env.VOICE_API_KEY || '',
    sttModel: process.env.VOICE_STT_MODEL || 'whisper-1',
    ttsModel: process.env.VOICE_TTS_MODEL || 'tts-1',
    ttsVoice: process.env.VOICE_TTS_VOICE || 'alloy',
  },
  getDefaults: () => dynamicDefaults?.() ?? null,
  timeoutMs: voiceTimeoutMs,
  fitContext: process.env.VOICE_STT_FIT_CONTEXT === '1',
  speech: process.env.VOICE_TTS !== 'off',
  fetchBackend: async (url, options) => {
    const abortController = new AbortController();
    const timeoutHandle = setTimeout(() => abortController.abort(), voiceTimeoutMs);
    try {
      return await fetch(url, {
        redirect: 'manual',
        ...options,
        signal: abortController.signal,
      });
    } finally {
      clearTimeout(timeoutHandle);
    }
  },
};
const voiceService = createVoiceService(voiceDependencies);

const APP_ROOT = findApplicationRoot(getModuleDirectory(import.meta.url));
const VOICE_ENV_KEYS = ['VOICE_API_BASE_URL', 'VOICE_TTS', 'VOICE_STT_FIT_CONTEXT'] as const;

/**
 * Reads the voice lines an install just wrote to apps/web/.env into this running server
 * (load-env.ts only reads .env at start), so the mic appears without a restart.
 */
function readEnvValues(file: string): Record<string, string> {
  const values: Record<string, string> = {};
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return values;
  }
  // Same reading as load-env.ts: `KEY=value` lines, `#` comments, the first value of a key wins.
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const at = trimmed.indexOf('=');
    if (at <= 0) continue;
    const key = trimmed.slice(0, at).trim();
    if (!(key in values)) values[key] = trimmed.slice(at + 1).trim();
  }
  return values;
}

export function reloadVoiceBackendFromEnvFile(envFile = process.env.NARU_ENV_FILE || path.join(APP_ROOT, '.env')): void {
  const values = readEnvValues(envFile);
  for (const key of VOICE_ENV_KEYS) {
    if (values[key] !== undefined) process.env[key] = values[key];
  }
  voiceDependencies.defaults.baseUrl = (process.env.VOICE_API_BASE_URL || '').replace(/\/$/, '');
  voiceDependencies.fitContext = process.env.VOICE_STT_FIT_CONTEXT === '1';
  voiceDependencies.speech = process.env.VOICE_TTS !== 'off';
}

function installLogFile(): string {
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Logs', 'naru', 'dictation-install.log');
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(local, 'naru', 'logs', 'dictation-install.log');
  }
  return path.join(os.tmpdir(), 'naru-dictation-install.log');
}

const voiceSetup = createVoiceSetup({
  repoRoot: path.resolve(APP_ROOT, '..', '..'),
  backendUrl: () => voiceDependencies.defaults.baseUrl,
  onInstalled: () => reloadVoiceBackendFromEnvFile(),
  logFile: installLogFile(),
});

const audioUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
});

/** Voice router assembled for the server entrypoint. */
export const voiceRoutes = createVoiceRouter({
  voiceService,
  parseAudioUpload: audioUpload.single('audio'),
  setup: voiceSetup,
});
