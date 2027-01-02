import { readFile, stat } from 'node:fs/promises';

import { CODEX_SPEEDS, type CodexSpeedOptions } from '../../../../../shared/codexSpeed.js';
import TOML from '@iarna/toml';

import { codexAppServer } from '@/modules/providers/list/codex/codex-app-server.client.js';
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

/** Codex's own config, credentials and model list, inside `$CODEX_HOME` (default `~/.codex`), resolved per call. */
export const codexConfigPath = (): string => codexHomePath('config.toml');
export const codexModelsCachePath = (): string => codexHomePath('models_cache.json');
export const codexAuthPath = (): string => codexHomePath('auth.json');

/** Effort levels naru can pass to Codex (the capability matrix's list). */
const CODEX_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);

/** One model this ChatGPT account may use, as the Codex CLI last fetched it. */
export type CodexAccountModel = {
  slug: string;
  displayName: string | null;
  efforts: string[];
  defaultEffort: string | null;
  codexSpeed?: CodexSpeedOptions;
};

function tierId(raw: unknown): unknown {
  return raw === 'fast' ? 'priority' : raw;
}

/** Prefer the account catalog over plan names. An explicit empty tier list is authoritative. */
function accountSpeed(record: Record<string, unknown>): { codexSpeed?: CodexSpeedOptions } {
  const tiers = record.serviceTiers ?? record.service_tiers ?? record.additionalSpeedTiers ?? record.additional_speed_tiers;
  if (!Array.isArray(tiers)) return {};
  const ids = tiers.map((tier) => tierId(typeof tier === 'string' ? tier : readObjectRecord(tier)?.id));
  const values = CODEX_SPEEDS.filter((speed) => speed === 'default' || ids.includes(speed));
  const preferred = tierId(record.defaultServiceTier ?? record.default_service_tier);
  return { codexSpeed: { values, default: values.find((speed) => speed === preferred) ?? 'default' } };
}

async function readSpeedConfig() {
  try {
    const config = TOML.parse(await readFile(codexConfigPath(), 'utf8'));
    const flags = readObjectRecord(config.features);
    return {
      tier: tierId(config.service_tier),
      fast: flags?.fast_mode !== false,
      ultrafast: flags?.ultrafast_mode !== false,
    };
  } catch {
    return undefined;
  }
}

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
      ...accountSpeed(record),
      slug,
      displayName: readOptionalString(record.display_name) ?? null,
      efforts,
      defaultEffort: defaultEffort && efforts.includes(defaultEffort) ? defaultEffort : null,
    });
  }
  return listed.length > 0 ? listed : null;
}

/**
 * Parses a live `codex app-server` `model/list` RPC result into the same
 * account model shape read from `models_cache.json`. Hidden models are skipped
 * just like `visibility !== "list"` entries in the cache file.
 */
export function parseCodexAppServerModels(raw: unknown): CodexAccountModel[] | null {
  const data = (readObjectRecord(raw)?.data);
  if (!Array.isArray(data)) {
    return null;
  }
  const listed: CodexAccountModel[] = [];
  for (const entry of data) {
    const record = readObjectRecord(entry);
    const slug = readOptionalString(record?.model) ?? readOptionalString(record?.id);
    if (!record || !slug || record.hidden === true) {
      continue;
    }
    const levels = Array.isArray(record.supportedReasoningEfforts)
      ? record.supportedReasoningEfforts
      : Array.isArray(record.supported_reasoning_levels)
        ? record.supported_reasoning_levels
        : [];
    const efforts = levels
      .map((level) => {
        if (typeof level === 'string') return level;
        const levelRecord = readObjectRecord(level);
        return readOptionalString(levelRecord?.reasoningEffort) ?? readOptionalString(levelRecord?.effort);
      })
      .filter((level): level is string => typeof level === 'string' && CODEX_EFFORTS.has(level));
    const defaultEffort = readOptionalString(record.defaultReasoningEffort)
      ?? readOptionalString(record.default_reasoning_level);
    listed.push({
      ...accountSpeed(record),
      slug,
      displayName: readOptionalString(record.displayName) ?? readOptionalString(record.display_name) ?? null,
      efforts,
      defaultEffort: defaultEffort && efforts.includes(defaultEffort) ? defaultEffort : null,
    });
  }
  return listed.length > 0 ? listed : null;
}

export type ReadCodexAccountModelsOptions = {
  /** Override path to `auth.json` when testing stale-cache detection. */
  authPath?: string | null;
  /** Override live `model/list` fetcher (defaults to `codexAppServer.listModels`). */
  fetchLiveModels?: () => Promise<CodexAccountModel[] | null>;
};

const REFRESH_FAILURE_COOLDOWN_MS = 15_000;

type AccountModelsMemo = {
  path: string;
  mtimeMs: number | null;
  authPath: string | null;
  authMtimeMs: number | null;
  models: CodexAccountModel[] | null;
};

let accountModelsMemo: AccountModelsMemo | null = null;
let inFlightRefresh: { key: string; promise: Promise<CodexAccountModel[] | null> } | null = null;
let lastFailedRefresh: { key: string; at: number } | null = null;

/** Clears the in-process model memo and refresh backoff (for tests). */
export function resetCodexAccountModelsMemo(): void {
  accountModelsMemo = null;
  inFlightRefresh = null;
  lastFailedRefresh = null;
}

const statMtimeMs = async (filePath: string | null): Promise<number | null> => {
  if (!filePath) return null;
  try {
    return (await stat(filePath)).mtimeMs;
  } catch {
    return null;
  }
};

const defaultFetchLiveCodexModels = async (): Promise<CodexAccountModel[] | null> => {
  try {
    return parseCodexAppServerModels(await codexAppServer.listModels());
  } catch {
    return null;
  }
};

/**
 * Reads the models available to the signed-in ChatGPT account.
 *
 * `codex login` writes `auth.json` without refreshing `models_cache.json`, so
 * right after switching accounts or upgrading a plan the cache file still
 * holds the previous account's models until Codex runs once. When `auth.json`
 * is newer than `models_cache.json` (or the cache file is missing while
 * `auth.json` exists), we ask `codex app-server` (`model/list`) once so the
 * newly signed-in account's models appear immediately.
 */
export async function readCodexAccountModels(
  cachePath: string = codexModelsCachePath(),
  options: ReadCodexAccountModelsOptions = {},
): Promise<CodexAccountModel[] | null> {
  const authPath = options.authPath !== undefined
    ? options.authPath
    : (cachePath === codexModelsCachePath() ? codexAuthPath() : null);
  const [cacheMtimeMs, authMtimeMs] = await Promise.all([
    statMtimeMs(cachePath),
    statMtimeMs(authPath),
  ]);

  if (
    accountModelsMemo
    && accountModelsMemo.path === cachePath
    && accountModelsMemo.mtimeMs === cacheMtimeMs
    && accountModelsMemo.authPath === authPath
    && accountModelsMemo.authMtimeMs === authMtimeMs
  ) {
    return accountModelsMemo.models;
  }

  const needsLiveRefresh = authMtimeMs !== null && (cacheMtimeMs === null || authMtimeMs > cacheMtimeMs);
  if (needsLiveRefresh) {
    const refreshKey = `${cachePath}|${authPath}|${authMtimeMs}`;
    const coolingDown = lastFailedRefresh?.key === refreshKey
      && Date.now() - lastFailedRefresh.at < REFRESH_FAILURE_COOLDOWN_MS;
    if (!coolingDown) {
      let pending = inFlightRefresh?.key === refreshKey ? inFlightRefresh.promise : null;
      if (!pending) {
        const fetcher = options.fetchLiveModels ?? defaultFetchLiveCodexModels;
        pending = Promise.resolve()
          .then(() => fetcher())
          .catch(() => null)
          .finally(() => {
            if (inFlightRefresh?.key === refreshKey) {
              inFlightRefresh = null;
            }
          });
        inFlightRefresh = { key: refreshKey, promise: pending };
      }
      const liveModels = await pending;
      if (liveModels && liveModels.length > 0) {
        lastFailedRefresh = null;
        const latestCacheMtimeMs = await statMtimeMs(cachePath);
        accountModelsMemo = {
          path: cachePath,
          mtimeMs: latestCacheMtimeMs,
          authPath,
          authMtimeMs,
          models: liveModels,
        };
        return liveModels;
      }
      lastFailedRefresh = { key: refreshKey, at: Date.now() };
    }
  }

  if (cacheMtimeMs === null) {
    return null;
  }

  try {
    const models = parseCodexAccountModels(await readFile(cachePath, 'utf8'));
    // A failed refresh following a login can leave the previous account's models on disk.
    // Keep the existing model fallback but never borrow that account's paid options or memoize the failure.
    if (needsLiveRefresh || (authPath && authMtimeMs === null)) {
      return models?.map(({ codexSpeed: _old, ...model }) => model) ?? null;
    }
    accountModelsMemo = {
      path: cachePath,
      mtimeMs: cacheMtimeMs,
      authPath,
      authMtimeMs,
      models,
    };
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
  config?: Awaited<ReturnType<typeof readSpeedConfig>>,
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
  const bySlug = new Map(account.map((model) => [model.slug, model.codexSpeed]));
  const options = [...known, ...added].map((option) => {
    const speed = bySlug.get(option.value);
    if (!speed) return option;
    const values = speed.values.filter((id) =>
      (id !== 'priority' || config?.fast !== false) && (id !== 'ultrafast' || config?.ultrafast !== false));
    const preferred = config?.tier ?? speed.default;
    const selected = values.find((id) => id === preferred) ?? 'default';
    return { ...option, codexSpeed: { values, default: selected } };
  });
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
    const [models, config] = await Promise.all([readCodexAccountModels(), readSpeedConfig()]);
    return catalogForAccount(CODEX_PREDEFINED_MODELS, models, config);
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
