import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { isAppleSilicon } from './voice-setup.js';

/**
 * naru (T2-2): OS-specific curated 3-model STT catalog ("Best quality · Light/fast · Cloud").
 * Keeps selection simple (always 3 Korean+English models suited to this machine's hardware)
 * and only deletes files stored inside naru's own managed folders.
 */

export type VoiceModelTier = 'quality' | 'light' | 'cloud';

export type VoiceModelSpec = {
  id: string;
  tier: VoiceModelTier;
  name: string;
  sizeMB: number;
  recommended: boolean;
  installed: boolean;
  deletable: boolean;
  engine: 'cohere' | 'sensevoice' | 'whisper' | 'cloud';
};

export type VoiceModelCatalogState = {
  osGroup: 'mac-apple-silicon' | 'windows' | 'other';
  activeId: string;
  models: VoiceModelSpec[];
};

const VALID_IDS_BY_OS: Record<VoiceModelCatalogState['osGroup'], string[]> = {
  'mac-apple-silicon': ['cohere', 'sensevoice', 'cloud'],
  windows: ['whisper-turbo', 'whisper-base', 'cloud'],
  other: ['sensevoice', 'whisper-base', 'cloud'],
};

function configFilePath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.NARU_VOICE_MODEL_FILE?.trim()) return env.NARU_VOICE_MODEL_FILE.trim();
  return path.join(os.homedir(), '.naru', 'voice-model.json');
}

function naruManagedModelDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.NARU_VOICE_MODELS_DIR?.trim()) return env.NARU_VOICE_MODELS_DIR.trim();
  if (process.platform === 'win32') {
    const local = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(local, 'naru', 'voice');
  }
  return path.join(os.homedir(), '.naru', 'voice-models');
}

function hfHubCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.HF_HUB_CACHE) return env.HF_HUB_CACHE;
  return path.join(env.HF_HOME || path.join(os.homedir(), '.cache', 'huggingface'), 'hub');
}

export function detectOsGroup(platform: NodeJS.Platform = process.platform, appleSilicon = isAppleSilicon()): VoiceModelCatalogState['osGroup'] {
  if (platform === 'darwin' && appleSilicon) return 'mac-apple-silicon';
  if (platform === 'win32') return 'windows';
  return 'other';
}

function managedPathFor(modelId: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const dir = naruManagedModelDir(env);
  if (modelId === 'sensevoice') return path.join(dir, 'sensevoice');
  if (modelId === 'whisper-turbo') return path.join(dir, 'ggml-large-v3-turbo-q5_0.bin');
  if (modelId === 'whisper-base') return path.join(dir, 'ggml-base.bin');
  return null;
}

function isModelInstalled(modelId: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (modelId === 'cloud') return true;
  if (modelId === 'cohere') {
    const model = env.NARU_STT_COHERE_MODEL || 'mlx-community/cohere-transcribe-2.0-8bit';
    const hfDir = path.join(hfHubCacheDir(env), `models--${model.replace('/', '--')}`);
    return fs.existsSync(hfDir);
  }
  const managed = managedPathFor(modelId, env);
  return Boolean(managed && fs.existsSync(managed));
}

export function readSelectedVoiceModel(
  osGroup: VoiceModelCatalogState['osGroup'] = detectOsGroup(),
  env: NodeJS.ProcessEnv = process.env,
): string {
  const allowed = VALID_IDS_BY_OS[osGroup];
  try {
    const raw = JSON.parse(fs.readFileSync(configFilePath(env), 'utf8')) as { activeId?: string };
    if (typeof raw?.activeId === 'string' && allowed.includes(raw.activeId)) {
      return raw.activeId;
    }
  } catch {
    // first run
  }
  return allowed[0];
}

export function getVoiceModelCatalog(options: {
  platform?: NodeJS.Platform;
  appleSilicon?: boolean;
  env?: NodeJS.ProcessEnv;
} = {}): VoiceModelCatalogState {
  const env = options.env ?? process.env;
  const osGroup = detectOsGroup(options.platform, options.appleSilicon);
  const activeId = readSelectedVoiceModel(osGroup, env);

  const specs: Omit<VoiceModelSpec, 'installed' | 'deletable'>[] =
    osGroup === 'mac-apple-silicon'
      ? [
        { id: 'cohere', tier: 'quality', name: 'Cohere Transcribe 2', sizeMB: 2600, recommended: true, engine: 'cohere' },
        { id: 'sensevoice', tier: 'light', name: 'SenseVoice (ONNX)', sizeMB: 253, recommended: false, engine: 'sensevoice' },
        { id: 'cloud', tier: 'cloud', name: 'Cloud API (OpenAI)', sizeMB: 0, recommended: false, engine: 'cloud' },
      ]
      : osGroup === 'windows'
        ? [
          { id: 'whisper-turbo', tier: 'quality', name: 'Whisper Large v3 Turbo', sizeMB: 574, recommended: true, engine: 'whisper' },
          { id: 'whisper-base', tier: 'light', name: 'Whisper Base (Fast)', sizeMB: 148, recommended: false, engine: 'whisper' },
          { id: 'cloud', tier: 'cloud', name: 'Cloud API (OpenAI)', sizeMB: 0, recommended: false, engine: 'cloud' },
        ]
        : [
          { id: 'sensevoice', tier: 'light', name: 'SenseVoice (ONNX)', sizeMB: 253, recommended: true, engine: 'sensevoice' },
          { id: 'whisper-base', tier: 'quality', name: 'Whisper Base', sizeMB: 148, recommended: false, engine: 'whisper' },
          { id: 'cloud', tier: 'cloud', name: 'Cloud API (OpenAI)', sizeMB: 0, recommended: false, engine: 'cloud' },
        ];

  const models: VoiceModelSpec[] = specs.map((spec) => {
    const installed = isModelInstalled(spec.id, env);
    // Only naru-managed downloads can be deleted (never touch shared Hugging Face cache).
    const deletable = installed && spec.id !== 'cloud' && spec.id !== 'cohere' && Boolean(managedPathFor(spec.id, env));
    return { ...spec, installed, deletable };
  });

  return { osGroup, activeId, models };
}

export function selectVoiceModel(
  modelId: string,
  options: { platform?: NodeJS.Platform; appleSilicon?: boolean; env?: NodeJS.ProcessEnv } = {},
): VoiceModelCatalogState {
  const env = options.env ?? process.env;
  const osGroup = detectOsGroup(options.platform, options.appleSilicon);
  const allowed = VALID_IDS_BY_OS[osGroup];
  if (!allowed.includes(modelId)) {
    throw new Error(`Unsupported voice model "${modelId}" for ${osGroup}. Allowed: ${allowed.join(', ')}`);
  }
  const file = configFilePath(env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ activeId: modelId, updatedAt: new Date().toISOString() }, null, 2)}\n`, 'utf8');
  return getVoiceModelCatalog(options);
}

/** Deletes a naru-managed local model download; never touches shared HuggingFace or user folders. */
export function deleteManagedVoiceModel(
  modelId: string,
  options: { platform?: NodeJS.Platform; appleSilicon?: boolean; env?: NodeJS.ProcessEnv } = {},
): { deleted: boolean; catalog: VoiceModelCatalogState } {
  const env = options.env ?? process.env;
  const target = managedPathFor(modelId, env);
  if (!target || !fs.existsSync(target)) {
    return { deleted: false, catalog: getVoiceModelCatalog(options) };
  }
  const baseDir = path.resolve(naruManagedModelDir(env));
  const resolvedTarget = path.resolve(target);
  if (!resolvedTarget.startsWith(baseDir + path.sep)) {
    throw new Error('Refused to delete path outside naru voice model directory.');
  }
  fs.rmSync(resolvedTarget, { recursive: true, force: true });
  return { deleted: true, catalog: getVoiceModelCatalog(options) };
}
