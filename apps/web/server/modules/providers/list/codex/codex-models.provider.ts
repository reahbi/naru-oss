import { readFile, stat } from 'node:fs/promises';

import TOML from '@iarna/toml';

import { codexHomePath } from '@/modules/providers/list/codex/codex-home.js';
import type { IProviderModels } from '@/shared/interfaces.js';
import type {
  ProviderCurrentActiveModel,
  ProviderModelOption,
  ProviderModelsDefinition,
} from '@/shared/types.js';
import {
  buildDefaultProviderCurrentActiveModel,
  readObjectRecord,
  readOptionalString,
} from '@/shared/utils.js';

/** Curated Codex catalog shipped as immutable CloudCLI defaults. */
export const CODEX_PREDEFINED_MODELS: ProviderModelsDefinition = {
  OPTIONS: [
    {
      value: 'gpt-6.3-astra',
      label: 'GPT-6.3 Astra',
      description: 'Latest frontier model for complex reasoning, multimodal, and long-horizon work.',
      effort: {
        default: 'medium',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          { value: 'ultra' },
        ],
      },
    },
    {
      value: 'gpt-6.2-sol',
      label: 'GPT-6.2 Sol',
      description: 'Latest workhorse model for coding and everyday work.',
      effort: {
        default: 'medium',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          { value: 'ultra' },
        ],
      },
    },
    {
      value: 'gpt-6.2-astra',
      label: 'GPT-6.2 Astra',
      description: 'Frontier model for complex, demanding work.',
      effort: {
        default: 'medium',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          { value: 'ultra' },
        ],
      },
    },
    {
      value: 'gpt-6.1-sol',
      label: 'GPT-6.1 Sol',
      description: 'Workhorse model for coding and everyday work.',
      effort: {
        default: 'medium',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          { value: 'ultra' },
        ],
      },
    },
    {
      value: 'gpt-6.1-terra',
      label: 'GPT-6.1 Terra',
      description: 'Multimodal and UI specialist model.',
      effort: {
        default: 'medium',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          { value: 'ultra' },
        ],
      },
    },
    {
      value: 'gpt-6-astra',
      label: 'GPT-6 Astra',
      description: 'Our most capable model for complex, demanding work.',
      effort: {
        default: 'low',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          { value: 'ultra' },
        ],
      },
    },
    {
      value: 'gpt-6-sol',
      label: 'GPT-6 Sol',
      description: 'Workhorse model for coding and everyday work.',
      effort: {
        default: 'medium',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          { value: 'ultra' },
        ],
      },
    },
    {
      value: 'gpt-6-luna',
      label: 'GPT-6 Luna',
      description: 'Fast and affordable model for easier tasks.',
      effort: {
        default: 'medium',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
        ],
      },
    },
    {
      value: 'gpt-5.6-sol',
      label: 'GPT-5.6 Sol',
      description: 'Latest frontier agentic coding model.',
      effort: {
        default: 'low',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          { value: 'ultra' },
        ],
      },
    },
    {
      value: 'gpt-5.6-terra',
      label: 'GPT-5.6 Terra',
      description: 'Balanced agentic coding model for everyday work.',
      effort: {
        default: 'medium',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          { value: 'ultra' },
        ],
      },
    },
    {
      value: 'gpt-5.6-luna',
      label: 'GPT-5.6 Luna',
      description: 'Fast and affordable agentic coding model.',
      effort: {
        default: 'medium',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
        ],
      },
    },
    {
      value: 'gpt-5.5',
      label: 'GPT-5.5',
      description: 'Frontier model for complex coding, research, and real-world work.',
      effort: {
        default: 'medium',
        values: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }, { value: 'xhigh' }],
      },
    },
    {
      value: 'gpt-5.4',
      label: 'GPT-5.4',
      description: 'Strong model for everyday coding.',
      effort: {
        default: 'medium',
        values: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }, { value: 'xhigh' }],
      },
    },
    {
      value: 'gpt-5.4-mini',
      label: 'GPT-5.4 Mini',
      description: 'Small, fast, and cost-efficient model for simpler coding tasks.',
      effort: {
        default: 'medium',
        values: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }, { value: 'xhigh' }],
      },
    },
  ],
  DEFAULT: 'gpt-6.2-sol',
};

/** Codex's own config and model list, inside `$CODEX_HOME` (default `~/.codex`), resolved per call. */
export const codexConfigPath = (): string => codexHomePath('config.toml');
export const codexModelsCachePath = (): string => codexHomePath('models_cache.json');

/** Effort levels naru can pass to Codex (the capability matrix's list). */
const CODEX_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);

/** One model this ChatGPT account may use, as the Codex CLI last fetched it. */
export type CodexAccountModel = {
  slug: string;
  displayName: string | null;
  efforts: string[];
  defaultEffort: string | null;
};

/**
 * naru (provider-parity step 0, 2026-11-30): the models this account may use.
 *
 * The Codex CLI keeps the list its account may pick from in
 * `~/.codex/models_cache.json` and refreshes it on every run. The fixed
 * catalog above offered nine models while one ChatGPT account could use three,
 * so a new Codex chat on the default model failed with a 400
 * `model_not_in_accessible_catalog`. Only `visibility: "list"` entries are
 * pickable (the CLI's own picker hides the rest). Null when the file is
 * missing, unreadable or lists nothing — the fixed catalog is used then.
 */
export function parseCodexAccountModels(raw: string): CodexAccountModel[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const models = (parsed as { models?: unknown } | null)?.models;
  if (!Array.isArray(models)) {
    return null;
  }
  const listed: CodexAccountModel[] = [];
  for (const entry of models) {
    const record = readObjectRecord(entry);
    const slug = readOptionalString(record?.slug);
    if (!record || !slug || record.visibility !== 'list') {
      continue;
    }
    const levels = Array.isArray(record.supported_reasoning_levels) ? record.supported_reasoning_levels : [];
    const efforts = levels
      .map((level) => (typeof level === 'string' ? level : readOptionalString(readObjectRecord(level)?.effort)))
      .filter((level): level is string => typeof level === 'string' && CODEX_EFFORTS.has(level));
    const defaultEffort = readOptionalString(record.default_reasoning_level);
    listed.push({
      slug,
      displayName: readOptionalString(record.display_name) ?? null,
      efforts,
      defaultEffort: defaultEffort && efforts.includes(defaultEffort) ? defaultEffort : null,
    });
  }
  return listed.length > 0 ? listed : null;
}

let accountModelsMemo: { path: string; mtimeMs: number; models: CodexAccountModel[] | null } | null = null;

export async function readCodexAccountModels(cachePath: string = codexModelsCachePath()): Promise<CodexAccountModel[] | null> {
  try {
    const { mtimeMs } = await stat(cachePath);
    if (accountModelsMemo?.path === cachePath && accountModelsMemo.mtimeMs === mtimeMs) {
      return accountModelsMemo.models;
    }
    const models = parseCodexAccountModels(await readFile(cachePath, 'utf8'));
    accountModelsMemo = { path: cachePath, mtimeMs, models };
    return models;
  } catch {
    return null;
  }
}

/** "GPT-6-Luna" → "GPT-6 Luna", the way the fixed catalog writes names. */
const readableModelName = (model: CodexAccountModel) => {
  const name = model.displayName || model.slug;
  return name.replace(/^(GPT-[0-9.]+)-/i, '$1 ');
};

/**
 * The fixed catalog narrowed to what the account may use. Known models keep
 * their curated label, description and efforts and their curated order; a
 * model the catalog does not know yet is added after them from the CLI's own
 * description. The default stays the curated one while the account has it,
 * otherwise it is the first usable model.
 */
export function catalogForAccount(
  predefined: ProviderModelsDefinition,
  account: CodexAccountModel[] | null,
): ProviderModelsDefinition {
  if (!account) {
    return predefined;
  }
  const allowed = new Set(account.map((model) => model.slug));
  const known = predefined.OPTIONS.filter((option) => allowed.has(option.value));
  const knownValues = new Set(known.map((option) => option.value));
  const added: ProviderModelOption[] = account
    .filter((model) => !knownValues.has(model.slug))
    .map((model) => ({
      value: model.slug,
      label: readableModelName(model),
      ...(model.efforts.length > 0
        ? { effort: { default: model.defaultEffort ?? model.efforts[0], values: model.efforts.map((value) => ({ value })) } }
        : {}),
    }));
  const options = [...known, ...added];
  if (options.length === 0) {
    return predefined;
  }
  return {
    ...predefined,
    OPTIONS: options,
    DEFAULT: options.some((option) => option.value === predefined.DEFAULT) ? predefined.DEFAULT : options[0].value,
  };
}

/** Provider registry model adapter for Codex predefined models and active config. */
export class CodexProviderModels implements IProviderModels {
  async getSupportedModels(): Promise<ProviderModelsDefinition> {
    return catalogForAccount(CODEX_PREDEFINED_MODELS, await readCodexAccountModels());
  }

  async getCurrentActiveModel(): Promise<ProviderCurrentActiveModel> {
    const account = await readCodexAccountModels();
    const supported = catalogForAccount(CODEX_PREDEFINED_MODELS, account);
    try {
      const raw = await readFile(codexConfigPath(), 'utf8');
      const parsed = readObjectRecord(TOML.parse(raw));
      const model = readOptionalString(parsed?.model);
      // naru: a config.toml model the account is known not to have (gpt-6.1-sol
      // on a ChatGPT plan without it) is no answer — the account's default is.
      if (!model || (account && !account.some((entry) => entry.slug === model))) {
        return buildDefaultProviderCurrentActiveModel(supported);
      }

      return {
        model,
      };
    } catch {
      return buildDefaultProviderCurrentActiveModel(supported);
    }
  }
}
