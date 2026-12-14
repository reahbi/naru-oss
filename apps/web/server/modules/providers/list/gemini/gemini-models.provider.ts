import spawn from 'cross-spawn';

import { resolveGeminiCliPath, withCliDirOnPath } from '@/shared/gemini-cli-path.js';
import type { IProviderModels } from '@/shared/interfaces.js';
import type {
  ProviderCurrentActiveModel,
  ProviderModelOption,
  ProviderModelsDefinition,
} from '@/shared/types.js';
import { buildDefaultProviderCurrentActiveModel, stripAnsiSequences } from '@/shared/utils.js';

const MODELS_CACHE_TTL_MS = 60_000;
const MODELS_FETCH_TIMEOUT_MS = 10_000;

/**
 * Effort levels agy bakes into a model name (`gemini-4-neon-high`).
 *
 * naru (2026-11-22, specs/gemini-agy.md A-1): `--model gemini-4-neon-high`
 * together with `--effort low` is rejected by agy (`invalid model selection …
 * conflicts with --effort=low`), so the catalog groups the suffixed names into
 * one model with a Reasoning menu and the runtime sends the base name plus
 * `--effort`. Measured: `--model gemini-4-neon` alone, with `--effort low`, and
 * `gemini-4-neon-low --effort low` all succeed; only a mismatch fails.
 */
export const AGY_EFFORT_SUFFIXES = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

export type AgyModelSplit = { base: string; effort: string };

/** Splits `gemini-4-neon-high` into `{ base: 'gemini-4-neon', effort: 'high' }`; null when the name carries no effort. */
export function splitAgyModelEffort(model: string): AgyModelSplit | null {
  const normalized = (model || '').trim();
  for (const effort of AGY_EFFORT_SUFFIXES) {
    const suffix = `-${effort}`;
    if (normalized.length > suffix.length && normalized.toLowerCase().endsWith(suffix)) {
      return { base: normalized.slice(0, -suffix.length), effort };
    }
  }
  return null;
}

/** Drops the trailing "(High)" from `agy models` labels so grouped rows read "Gemini 4 Neon". */
function stripEffortFromLabel(label: string, effort: string): string {
  const pattern = new RegExp(`\\s*\\(${effort}\\)\\s*$`, 'i');
  return label.replace(pattern, '').trim() || label;
}

/**
 * Groups `agy models` rows that differ only by their effort suffix into one
 * option whose Reasoning menu holds those levels. A name with no suffix, or the
 * only variant of its base, is kept verbatim so nothing disappears.
 */
export function groupAgyModelOptions(options: ProviderModelOption[]): ProviderModelOption[] {
  const order: string[] = [];
  const groups = new Map<string, { label: string; efforts: string[]; raw: ProviderModelOption[] }>();

  for (const option of options) {
    const split = splitAgyModelEffort(option.value);
    const key = split ? split.base : option.value;
    if (!groups.has(key)) {
      groups.set(key, { label: option.label, efforts: [], raw: [] });
      order.push(key);
    }
    const group = groups.get(key)!;
    group.raw.push(option);
    if (split) {
      group.label = stripEffortFromLabel(option.label, split.effort);
      if (!group.efforts.includes(split.effort)) {
        group.efforts.push(split.effort);
      }
    }
  }

  const grouped: ProviderModelOption[] = [];
  for (const key of order) {
    const group = groups.get(key)!;
    if (group.efforts.length < 2) {
      grouped.push(...group.raw);
      continue;
    }
    const values = AGY_EFFORT_SUFFIXES.filter((effort) => group.efforts.includes(effort));
    grouped.push({
      value: key,
      label: group.label,
      // naru (2026-12-11): no `default`. Sent without an effort, agy runs "the
      // server's default for that model, otherwise medium" (agy CHANGELOG) — a
      // level naru cannot read, so it is not guessed here.
      effort: {
        values: values.map((value) => ({ value })),
      },
    });
  }

  return grouped;
}

/**
 * Curated Antigravity CLI catalog used only when `agy models` cannot be reached
 * (offline, not signed in). Mirrors the real list measured on 2026-11-22 (agy
 * 1.5.14) after grouping, so an offline picker is not narrower than the live one.
 */
export const GEMINI_PREDEFINED_MODELS: ProviderModelsDefinition = {
  OPTIONS: [
    { value: 'auto', label: 'Auto', description: 'Use Antigravity CLI default model.' },
    ...groupAgyModelOptions([
      { value: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
      { value: 'gemini-4-neon-xhigh', label: 'Gemini 4 Neon (XHigh)' },
      { value: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)' },
      { value: 'gemini-4-neon-low', label: 'Gemini 4 Neon (Low)' },
      { value: 'gemini-4-carbon-medium', label: 'Gemini 4 Carbon (Medium)' },
      { value: 'gemini-4-carbon-high', label: 'Gemini 4 Carbon (High)' },
      { value: 'gemini-4-carbon-low', label: 'Gemini 4 Carbon (Low)' },
      { value: 'gemini-4-argon-medium', label: 'Gemini 4 Argon (Medium)' },
      { value: 'gemini-4-argon-high', label: 'Gemini 4 Argon (High)' },
      { value: 'gemini-4-argon-low', label: 'Gemini 4 Argon (Low)' },
      { value: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
      { value: 'gemini-4-hydrogen-xhigh', label: 'Gemini 4 Hydrogen (XHigh)' },
      { value: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen (Medium)' },
      { value: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (Low)' },
      { value: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)' },
      { value: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)' },
      { value: 'gemini-pro-orchestrator-argon', label: 'Orchestrator (Argon)' },
      { value: 'gemini-pro-orchestrator-g1-pro', label: 'Orchestrator (Argon)' },
      { value: 'gemini-3.8-flash-high', label: 'Gemini 3.8 Flash (High)' },
      { value: 'gemini-3.8-flash-medium', label: 'Gemini 3.8 Flash (Medium)' },
      { value: 'gemini-3.8-flash-low', label: 'Gemini 3.8 Flash (Low)' },
      { value: 'claude-opus-5-5-low', label: 'Claude Opus 5.5 (Low)' },
      { value: 'claude-opus-5-5-medium', label: 'Claude Opus 5.5 (Medium)' },
      { value: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High)' },
      { value: 'claude-sonnet-5-5-low', label: 'Claude Sonnet 5.5 (Low)' },
      { value: 'claude-sonnet-5-5-medium', label: 'Claude Sonnet 5.5 (Medium)' },
      { value: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5 (High)' },
      { value: 'gpt-oss-120b-medium', label: 'GPT-OSS 120B (Medium)' },
    ]),
  ],
  DEFAULT: 'auto',
};

/**
 * Parses `agy models` output lines such as:
 *   gemini-4-neon-high              Gemini 4 Neon (High)
 */
export function parseAgyModelsOutput(rawOutput: string): ProviderModelOption[] {
  if (!rawOutput) {
    return [];
  }

  const cleaned = stripAnsiSequences(rawOutput)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

  const options: ProviderModelOption[] = [];
  const seen = new Set<string>();

  for (const rawLine of cleaned.split('\n')) {
    const line = rawLine.trim();
    if (!line || /^fetching available models/i.test(line) || /^error:/i.test(line)) {
      continue;
    }

    const match = line.match(/^([a-z0-9][a-z0-9._-]{2,})(?:\t+|\s{2,})(.+)$/i);
    if (!match) {
      continue;
    }

    const value = match[1].trim();
    const label = match[2].trim();
    if (!value || !label || seen.has(value)) {
      continue;
    }

    seen.add(value);
    options.push({ value, label });
  }

  return options;
}

/** Runs `agy models` and returns raw stdout/stderr without throwing. */
export function queryAgyModelsOutput(
  cliPath: string = resolveGeminiCliPath(),
  timeoutMs: number = MODELS_FETCH_TIMEOUT_MS,
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;

    const done = (result: { ok: boolean; stdout: string; stderr: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(cliPath, ['models'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: withCliDirOnPath(process.env, cliPath),
        windowsHide: true,
      });
    } catch {
      resolve({ ok: false, stdout: '', stderr: '' });
      return;
    }

    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // Ignore already-exited process.
      }
      done({ ok: false, stdout, stderr });
    }, timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', () => done({ ok: false, stdout, stderr }));
    child.on('close', (code) => done({ ok: code === 0, stdout, stderr }));
  });
}

/** Provider registry model adapter for Antigravity CLI (`agy`) models. */
export class GeminiProviderModels implements IProviderModels {
  private cachedModels: { expiresAt: number; definition: ProviderModelsDefinition } | null = null;

  async getSupportedModels(): Promise<ProviderModelsDefinition> {
    const now = Date.now();
    if (this.cachedModels && this.cachedModels.expiresAt > now) {
      return this.cachedModels.definition;
    }

    const result = await queryAgyModelsOutput();
    const liveModels = groupAgyModelOptions(parseAgyModelsOutput(result.stdout));
    if (liveModels.length > 0) {
      const definition: ProviderModelsDefinition = {
        OPTIONS: [
          { value: 'auto', label: 'Auto', description: 'Use Antigravity CLI default model.' },
          ...liveModels,
        ],
        DEFAULT: 'auto',
      };
      this.cachedModels = {
        expiresAt: now + MODELS_CACHE_TTL_MS,
        definition,
      };
      return definition;
    }

    return GEMINI_PREDEFINED_MODELS;
  }

  async getCurrentActiveModel(): Promise<ProviderCurrentActiveModel> {
    return buildDefaultProviderCurrentActiveModel(GEMINI_PREDEFINED_MODELS);
  }
}
