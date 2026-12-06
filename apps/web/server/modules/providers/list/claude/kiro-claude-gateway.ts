import type { ProviderModelOption } from '@/shared/types.js';
import { readObjectRecord, readOptionalString } from '@/shared/utils.js';

/**
 * "kiro-claude" models: Claude, reached through a local Kiro gateway.
 *
 * A Kiro subscription can serve Claude models over an Anthropic-compatible
 * endpoint (kiro-lb and the kiro-gateway family). Pointing Claude Code at one
 * is a matter of two environment variables, so these models are not a second
 * provider in naru — they are extra entries in the Claude model catalog,
 * prefixed `kiro-claude/`. Picking one keeps the whole Claude runtime
 * (approvals, steering, forking, attachments, session resume) and only changes
 * where the turn is billed.
 *
 * The env vars are applied per run, never to the server process, so an
 * ordinary Claude session in the same app still uses the Claude subscription —
 * and a global `~/.claude/settings.json` edit (what the gateway's own client
 * setup does) would instead redirect every Claude session on this machine,
 * including the terminal and the Slack bridge.
 *
 * Nothing is offered unless both `KIRO_CLAUDE_BASE_URL` and
 * `KIRO_CLAUDE_AUTH_TOKEN` are set, so an install without a gateway behaves
 * exactly as before.
 *
 * Note: routing a Kiro subscription through a third-party proxy is against
 * Kiro's terms, and accounts have been suspended for it. This is here because
 * the user asked for it knowing that (docs/research/2026-10-29-kiro-provider.md §6).
 */
export const KIRO_CLAUDE_MODEL_PREFIX = 'kiro-claude/';

/** How long a successful model listing stays fresh. */
const MODELS_CACHE_TTL_MS = 5 * 60 * 1000;

/** Shorter TTL after a failed read so a gateway that just came up is picked up. */
const MODELS_EMPTY_CACHE_TTL_MS = 30 * 1000;

const MODELS_REQUEST_TIMEOUT_MS = 5000;

/**
 * Reasoning effort the gateway understands.
 *
 * kiro-lb translates Claude Code's thinking parameters into Kiro's native
 * reasoning fields for the models that support them, and attaches nothing for
 * the ones that do not (`src/native_thinking.rs`), so offering the levels is
 * safe for every gateway model. `default` is left to the composer, which sends
 * no effort at all.
 */
const KIRO_CLAUDE_EFFORT: ProviderModelOption['effort'] = {
  default: 'high',
  values: [
    { value: 'low' },
    { value: 'medium' },
    { value: 'high' },
    { value: 'xhigh' },
    { value: 'max' },
  ],
};

export type KiroClaudeGatewayConfig = {
  baseUrl: string;
  authToken: string;
};

/**
 * Kiro's per-model credit multipliers, measured from
 * `kiro-cli chat --list-models -f json` on 2.35.1 and checked against
 * kiro-lb 0.2.13's cost table (`src/model_costs.rs`), which adds Haiku 5.5's
 * long-context rate.
 *
 * The gateway does not report what a model costs, and the multiplier is what
 * decides a model here: one plan's monthly credits are shared by the IDE, the
 * CLI and every gateway client. Matched on the id so a gateway that renames
 * or versions its ids still gets a hint where it can.
 */
const CREDIT_MULTIPLIERS: Array<{ match: RegExp; multiplier: string; note?: string }> = [
  { match: /opus-?5[.-]5/i, multiplier: '2.0x' },
  { match: /sonnet-?5[.-]5/i, multiplier: '1.3x' },
  { match: /haiku-?5[.-]5/i, multiplier: '0.06x', note: '0.3x above 100K input' },
  { match: /opus-?5/i, multiplier: '2.2x' },
  { match: /sonnet-?5/i, multiplier: '1.3x' },
  { match: /opus-?4[.-]8/i, multiplier: '2.2x' },
  // What a Kiro Free account serves (no Claude 5 there).
  { match: /opus-?4[.-]5/i, multiplier: '2.2x' },
  { match: /sonnet-?4[.-]5/i, multiplier: '1.3x' },
  { match: /haiku-?4[.-]5/i, multiplier: '0.4x' },
];

/**
 * Reads the gateway configuration, or null when it is not fully set.
 *
 * Both values are required: a base URL without a token would send naru's
 * Claude subscription requests to the gateway unauthenticated.
 */
export function readKiroClaudeGatewayConfig(
  env: NodeJS.ProcessEnv = process.env,
): KiroClaudeGatewayConfig | null {
  const baseUrl = readEnvValue(env.KIRO_CLAUDE_BASE_URL);
  const authToken = readEnvValue(env.KIRO_CLAUDE_AUTH_TOKEN);
  if (!baseUrl || !authToken) {
    return null;
  }
  return { baseUrl: baseUrl.replace(/\/+$/, ''), authToken };
}

/**
 * Reads one .env value, with surrounding quotes removed.
 *
 * The server's own .env loader assigns the raw text after `=`, quotes and all,
 * so a value written as KIRO_CLAUDE_BASE_URL="http://..." reaches us with the
 * quote marks still on it and every request to it fails to parse as a URL
 * (measured 2026-10-29 on the hub, where the lines had been written quoted and
 * the Windows machines' unquoted ones worked).
 */
function readEnvValue(raw: string | undefined): string | undefined {
  const value = raw?.trim();
  if (!value) {
    return undefined;
  }
  const unquoted = /^(["'])(.*)\1$/.exec(value);
  return (unquoted ? unquoted[2].trim() : value) || undefined;
}

/** True for a catalog value that routes through the Kiro gateway. */
export function isKiroClaudeModel(model: string | null | undefined): boolean {
  return typeof model === 'string' && model.startsWith(KIRO_CLAUDE_MODEL_PREFIX);
}

/** The model id the gateway knows, without naru's routing prefix. */
export function toUpstreamKiroClaudeModel(model: string): string {
  return model.startsWith(KIRO_CLAUDE_MODEL_PREFIX)
    ? model.slice(KIRO_CLAUDE_MODEL_PREFIX.length)
    : model;
}

/**
 * Run environment for a turn that goes through the gateway.
 *
 * Claude Code prefers `ANTHROPIC_AUTH_TOKEN`/`ANTHROPIC_API_KEY` over a
 * subscription login, so setting the token is what moves the turn off the
 * Claude account. A host `ANTHROPIC_API_KEY` is dropped from the run so the
 * credential in play is unambiguous, and `ANTHROPIC_BASE_URL` is overridden
 * last so a host value cannot point the turn somewhere else.
 */
export function buildKiroClaudeEnv(
  hostEnv: NodeJS.ProcessEnv,
  config: KiroClaudeGatewayConfig,
  model?: string | null,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...hostEnv };
  delete env.ANTHROPIC_API_KEY;
  env.ANTHROPIC_BASE_URL = config.baseUrl;
  env.ANTHROPIC_AUTH_TOKEN = config.authToken;
  // Compact before the gateway's own ceiling, not Kiro's advertised one.
  if (!env.CLAUDE_CODE_AUTO_COMPACT_WINDOW) {
    env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = String(resolveAutoCompactWindow(hostEnv, model));
  }
  // Pin Claude Code's family aliases to models this gateway serves.
  for (const [family, name] of FAMILY_ALIAS_ENV) {
    const served = newestServedModel(family);
    if (served && !env[name]) {
      env[name] = served;
    }
  }
  return env;
}

/**
 * Claude Code reaches for a model by family alias, not by the id the turn
 * runs on: subagents ask for `opus`/`sonnet`/`haiku`, and background work
 * (titles, summaries) uses the Haiku alias. Claude Code resolves those to its
 * own idea of the newest model, which can be one Kiro does not serve yet
 * after a Claude Code update — and then that request fails mid-turn while the
 * main model works. These variables pin each alias to the newest model of
 * that family the gateway listed. Unset when the listing is unknown, so the
 * aliases fall back to Claude Code's own defaults.
 */
const FAMILY_ALIAS_ENV: Array<[ClaudeFamily, string]> = [
  ['opus', 'ANTHROPIC_DEFAULT_OPUS_MODEL'],
  ['sonnet', 'ANTHROPIC_DEFAULT_SONNET_MODEL'],
  ['haiku', 'ANTHROPIC_DEFAULT_HAIKU_MODEL'],
];

/**
 * Default window handed to Claude Code's auto-compaction for gateway runs.
 *
 * Kiro advertises a 1M window and Claude Code would keep a session growing
 * until it nears that, but the gateway refuses a request whose payload passes
 * its own cl100k-measured ceiling (`KIRO_MAX_PAYLOAD_TOKENS`, 800k by default),
 * and a refusal ends the turn instead of compacting it. So the session has to
 * be compacted before that ceiling, which means telling Claude Code the window
 * is smaller than Kiro claims.
 *
 * The two counts are close but not equal: measured on 17,000 Hangul characters
 * (2026-10-29), the gateway's cl100k measure was 17,174 tokens while Claude
 * counted 19,481 — Claude counts about 13% more for Korean, so the 800k
 * gateway ceiling is roughly 900k Claude tokens. 700k leaves room for that
 * difference plus the system prompt, tool definitions and the turn that
 * triggers the compaction.
 */
const KIRO_CLAUDE_AUTO_COMPACT_WINDOW = 700_000;

/**
 * The window a gateway session actually lives under, or undefined for an
 * ordinary Claude session.
 *
 * The context gauge needs this because the gateway does not report a window
 * the SDK can read, so a Kiro session fell back to the `CONTEXT_WINDOW`
 * setting (160k by default) and the gauge read full while the session still
 * had most of its room. The honest number is the window compaction keys on.
 */
export function kiroClaudeContextWindow(
  model: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): number | undefined {
  return isKiroClaudeModel(model) ? resolveAutoCompactWindow(env, model) : undefined;
}

/**
 * The compaction window, capped at the model's own input limit when the
 * gateway reported one. The 700k default suits the 1M models; a model with a
 * 200k window (Opus 4.5, Sonnet 4.5, listed with `KIRO_CLAUDE_MODELS=all`)
 * would otherwise be grown past what Kiro accepts and fail instead of
 * compacting.
 */
function resolveAutoCompactWindow(env: NodeJS.ProcessEnv, model?: string | null): number {
  const configured = Number.parseInt(readEnvValue(env.KIRO_CLAUDE_COMPACT_WINDOW) ?? '', 10);
  const window = Number.isFinite(configured) && configured > 0
    ? configured
    : KIRO_CLAUDE_AUTO_COMPACT_WINDOW;
  const limit = model ? servedModels.get(toUpstreamKiroClaudeModel(model))?.maxInputTokens : undefined;
  // Leave the same ~30% headroom the 700k-of-1M default leaves.
  return limit ? Math.min(window, Math.floor(limit * 0.7)) : window;
}

/**
 * Which of the gateway's models the picker offers.
 *
 * A gateway serves everything the account can reach — 22 models on a Kiro
 * Power plan, including other vendors and three superseded Claude
 * generations. Listing them all buries the one model this is for, so the
 * default is the current Claude generation only. `KIRO_CLAUDE_MODELS=all`
 * lists everything the gateway serves, and a comma-separated list of ids
 * picks exactly those.
 */
type ClaudeFamily = 'opus' | 'sonnet' | 'haiku';

type ClaudeVersion = { family: ClaudeFamily; major: number; version: number };

/**
 * Reads `claude-<family>-<major>[-<minor>]`, the ids the gateway lists
 * (dotted `5.5` is accepted too), or null for any other model.
 */
function parseClaudeModelId(id: string): ClaudeVersion | null {
  const match = /^claude-(opus|sonnet|haiku)-(\d+)(?:[.-](\d+))?$/.exec(id);
  if (!match) {
    return null;
  }
  const [, family, major, minor] = match;
  return {
    family: family as ClaudeFamily,
    major: Number(major),
    version: Number.parseFloat(`${major}.${minor ?? '0'}`),
  };
}

/**
 * The current generation, worked out from what the gateway serves rather than
 * written down: for each family, every model of that family's newest major
 * version. Kiro serving `claude-opus-6` then lists it (and drops Opus 5.x)
 * without a code change, while Sonnet and Haiku keep their own newest.
 */
function currentClaudeGeneration<T extends { id: string }>(models: T[]): T[] {
  const newestMajor = new Map<ClaudeFamily, number>();
  for (const model of models) {
    const parsed = parseClaudeModelId(model.id);
    if (parsed && parsed.major > (newestMajor.get(parsed.family) ?? -1)) {
      newestMajor.set(parsed.family, parsed.major);
    }
  }
  return models.filter((model) => {
    const parsed = parseClaudeModelId(model.id);
    return parsed !== null && parsed.major === newestMajor.get(parsed.family);
  });
}

/** Orders the picker: Opus first, newest first, so the newest Opus leads. */
function gatewayModelSortKey(id: string): [number, number] {
  const FAMILY_RANK: Record<ClaudeFamily, number> = { opus: 0, sonnet: 1, haiku: 2 };
  const parsed = parseClaudeModelId(id);
  if (!parsed) {
    return [3, 0];
  }
  // Negate the version so the newest comes first within a family.
  return [FAMILY_RANK[parsed.family], -parsed.version];
}

function curateGatewayModels<T extends { id: string }>(
  models: T[],
  env: NodeJS.ProcessEnv = process.env,
): T[] {
  const requested = env.KIRO_CLAUDE_MODELS?.trim();
  let kept = models;
  if (requested && requested.toLowerCase() !== 'all') {
    const wanted = new Set(requested.split(',').map((id) => id.trim()).filter(Boolean));
    kept = models.filter((model) => wanted.has(model.id));
  } else if (!requested) {
    kept = currentClaudeGeneration(models);
  }
  // An unrecognised filter must not empty the picker.
  if (kept.length === 0) {
    kept = currentClaudeGeneration(models);
  }
  return [...kept].sort((left, right) => {
    const [leftFamily, leftVersion] = gatewayModelSortKey(left.id);
    const [rightFamily, rightVersion] = gatewayModelSortKey(right.id);
    return leftFamily - rightFamily || leftVersion - rightVersion
      || left.id.localeCompare(right.id);
  });
}

/** Builds the label shown in the picker from a gateway model id. */
function formatModelLabel(id: string, displayName?: string): string {
  // kiro-lb 0.2.13 reports the bare id (`claude-sonnet-4.5`) as the display
  // name when Kiro gives no friendly one; only a real name is used as is.
  if (displayName?.trim() && /\s/.test(displayName.trim())) {
    return `Kiro · ${displayName.trim()}`;
  }
  const claude = parseClaudeModelId(id);
  if (claude) {
    const family = claude.family.charAt(0).toUpperCase() + claude.family.slice(1);
    return `Kiro · Claude ${family} ${claude.version % 1 === 0 ? claude.major : claude.version}`;
  }
  const words = id.split(/[-_]/).filter(Boolean).map((word) => {
    if (/^\d/.test(word)) {
      return word;
    }
    if (word.toLowerCase() === 'gpt') {
      return 'GPT';
    }
    return word.charAt(0).toUpperCase() + word.slice(1);
  });
  return `Kiro · ${words.join(' ')}`;
}

/** Describes where the turn is billed, and what it costs when that is known. */
function formatModelDescription(id: string): string {
  const cost = CREDIT_MULTIPLIERS.find((entry) => entry.match.test(id));
  if (!cost) {
    return 'Billed to the Kiro subscription';
  }
  return `Billed to the Kiro subscription · ${cost.multiplier} credits${cost.note ? ` (${cost.note})` : ''}`;
}

/**
 * Reads the models the gateway serves.
 *
 * Both response shapes in the wild are accepted: Anthropic's
 * `{data: [{id, display_name}]}` and the OpenAI-style `{data: [{id}]}` the
 * same gateways expose on `/v1/models`.
 */
type GatewayModel = { id: string; displayName?: string; maxInputTokens?: number };

/**
 * What the gateway last said it serves, by upstream id. Read when a turn
 * starts (window cap, alias pinning), so it never waits on the network.
 */
let servedModels = new Map<string, GatewayModel>();

/** The newest model of `family` the gateway serves, by its upstream id. */
function newestServedModel(family: ClaudeFamily): string | undefined {
  let best: { id: string; version: number } | undefined;
  for (const id of servedModels.keys()) {
    const parsed = parseClaudeModelId(id);
    if (parsed?.family === family && (!best || parsed.version > best.version)) {
      best = { id, version: parsed.version };
    }
  }
  return best?.id;
}

function readPositiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

async function fetchGatewayModelIds(config: KiroClaudeGatewayConfig): Promise<GatewayModel[]> {
  const response = await fetch(`${config.baseUrl}/v1/models`, {
    headers: {
      Authorization: `Bearer ${config.authToken}`,
      // Anthropic clients authenticate with this header; gateways accept either.
      'x-api-key': config.authToken,
      'anthropic-version': '2023-06-01',
    },
    signal: AbortSignal.timeout(MODELS_REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`gateway returned ${response.status}`);
  }

  const payload = readObjectRecord(await response.json());
  const rows = Array.isArray(payload?.data) ? payload!.data : [];
  const models: GatewayModel[] = [];
  for (const row of rows) {
    const record = readObjectRecord(row);
    const id = readOptionalString(record?.id);
    if (!id) {
      continue;
    }
    models.push({
      id,
      displayName: readOptionalString(record?.display_name)
        ?? readOptionalString(record?.name)
        ?? undefined,
      // kiro-lb 0.2.11+ reports each model's input limit from Kiro's own
      // listing; older gateways leave it out and the default window applies.
      maxInputTokens: readPositiveInteger(record?.max_input_tokens)
        ?? readPositiveInteger(record?.context_window),
    });
  }
  return models;
}

type ModelCache = { options: ProviderModelOption[]; expiresAt: number };

let cache: ModelCache | null = null;
let pending: Promise<ProviderModelOption[]> | null = null;

/** Clears the cached listing. Used by tests and after a configuration change. */
export function resetKiroClaudeModelCache(): void {
  cache = null;
  pending = null;
  servedModels = new Map();
}

function refreshModelOptions(
  config: KiroClaudeGatewayConfig,
  now: () => number,
  fetchModels: typeof fetchGatewayModelIds,
): Promise<ProviderModelOption[]> {
  pending ??= fetchModels(config)
    .then((models) => {
      servedModels = new Map(models.map((model) => [model.id, model]));
      return models;
    })
    .then((models) => curateGatewayModels(models).map<ProviderModelOption>((model) => ({
      value: `${KIRO_CLAUDE_MODEL_PREFIX}${model.id}`,
      label: formatModelLabel(model.id, model.displayName),
      description: formatModelDescription(model.id),
      effort: KIRO_CLAUDE_EFFORT,
    })))
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      // The base URL is safe to log; the token never is.
      console.warn(`[KiroClaude] Could not read models from ${config.baseUrl}: ${message}`);
      return [] as ProviderModelOption[];
    })
    .then((options) => {
      cache = {
        options,
        expiresAt: now() + (options.length > 0 ? MODELS_CACHE_TTL_MS : MODELS_EMPTY_CACHE_TTL_MS),
      };
      return options;
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}

/**
 * The gateway's models as catalog entries, or an empty list when no gateway is
 * configured or it cannot be read.
 *
 * Serves the cached listing and refreshes it in the background once stale, so
 * only the first picker load after startup waits on the gateway.
 */
export async function readKiroClaudeModelOptions(
  config = readKiroClaudeGatewayConfig(),
  now: () => number = Date.now,
  fetchModels = fetchGatewayModelIds,
): Promise<ProviderModelOption[]> {
  if (!config) {
    return [];
  }
  if (!cache) {
    return refreshModelOptions(config, now, fetchModels);
  }
  if (now() >= cache.expiresAt) {
    void refreshModelOptions(config, now, fetchModels);
  }
  return cache.options;
}
