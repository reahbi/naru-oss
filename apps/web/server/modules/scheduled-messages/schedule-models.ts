import { appConfigDb, sessionsDb } from '@/modules/database/index.js';
import { matchModel, namedModel, PROVIDER_SAY, type ModelProvider } from '@/modules/providers/services/model-names.js';
import type { LLMProvider } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

/**
 * naru (2026-12-10; requirement: a schedule runs on the model the user names for it, and the Schedules tab of Settings
 * presets a 1st and a 2nd model; specs/everyday-flow.md §5.4.1): which AI and model a schedule runs on.
 *
 *  1. The model the user named for it — in words to the AI (“내일 8시에 소넷으로 …”, the tool's `model`) or
 *     picked on a schedule screen.
 *  2. Otherwise Settings › Schedules › 1st model.
 *  3. Otherwise the conversation's own model at the time it runs (nothing is stored).
 *
 * The AI of a conversation never changes, so a model of another AI runs in a new conversation of the same
 * project, opened when the schedule is made. A model of the conversation's own AI is used for that run only
 * (`naruRunModelOnly`): the conversation keeps the model it was on.
 *
 * The 2nd model takes over a scheduled turn the usage limit stopped (after naru's own switch to another
 * account of the same AI), or one whose AI is not ready on this computer when it comes due
 * (schedule-fallback.ts).
 *
 * The heavy provider services are imported when used: the Claude runtime imports the schedule tool, and
 * these services reach the provider registry that loads that runtime.
 */

/** Kept in app_config; one key, so it follows the hub as one shared setting (`schedule-model`). */
export const SCHEDULE_MODELS_KEY = 'naru_schedule_models';

const PROVIDERS: ModelProvider[] = ['claude', 'codex', 'gemini', 'cursor', 'opencode'];
const MAX_MODEL_LENGTH = 200;

export type ModelChoice = { provider: LLMProvider; model: string };
export type ScheduleModels = { primary: ModelChoice | null; fallback: ModelChoice | null };

/** Row options for a model used on one run without becoming the conversation's model. */
export const RUN_MODEL_ONLY = 'naruRunModelOnly';

export function readModelChoice(value: unknown): ModelChoice | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { provider, model } = value as Record<string, unknown>;
  if (typeof provider !== 'string' || !PROVIDERS.includes(provider as ModelProvider)) return null;
  if (typeof model !== 'string' || !model.trim() || model.trim().length > MAX_MODEL_LENGTH) return null;
  return { provider: provider as LLMProvider, model: model.trim() };
}

export function readScheduleModels(): ScheduleModels {
  let parsed: Record<string, unknown> = {};
  try {
    const raw = appConfigDb.get(SCHEDULE_MODELS_KEY);
    const value: unknown = raw ? JSON.parse(raw) : null;
    if (value && typeof value === 'object' && !Array.isArray(value)) parsed = value as Record<string, unknown>;
  } catch {
    // a broken value reads as nothing set: schedules follow their conversation
  }
  return { primary: readModelChoice(parsed.primary), fallback: readModelChoice(parsed.fallback) };
}

function readSlot(value: unknown, slot: string): ModelChoice | null {
  if (value === null || value === undefined || value === '') return null;
  const choice = readModelChoice(value);
  if (!choice) {
    throw new AppError(`${slot} must be { provider, model } or null.`, { code: 'INVALID_SCHEDULE_MODEL', statusCode: 400 });
  }
  return choice;
}

export function writeScheduleModels(input: unknown): ScheduleModels {
  const body = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const next: ScheduleModels = { primary: readSlot(body.primary, 'primary'), fallback: readSlot(body.fallback, 'fallback') };
  if (!next.primary && !next.fallback) appConfigDb.delete(SCHEDULE_MODELS_KEY);
  else appConfigDb.set(SCHEDULE_MODELS_KEY, JSON.stringify(next));
  return next;
}

// ── catalogs and names ─────────────────────────────────────────────────────

type Option = { value: string; label?: string | null };
export type Catalog = { OPTIONS: Option[]; DEFAULT?: string | null };

export type ModelDependencies = {
  catalog(provider: LLMProvider): Promise<Catalog | null>;
  ready(provider: LLMProvider): Promise<boolean>;
  createSession(provider: LLMProvider, projectPath: string, firstMessage: string): Promise<string>;
};

export const defaultModelDependencies: ModelDependencies = {
  async catalog(provider) {
    try {
      const { providerModelsService } = await import('@/modules/providers/services/provider-models.service.js');
      return (await providerModelsService.getProviderModels(provider)) as Catalog;
    } catch {
      return null;
    }
  },
  async ready(provider) {
    const { isProviderReady } = await import('@/modules/providers/services/new-chat-provider.service.js');
    return isProviderReady(provider);
  },
  async createSession(provider, projectPath, firstMessage) {
    // The same row a new chat or a scheduled new chat makes.
    const { sessionsService } = await import('@/modules/providers/services/sessions.service.js');
    return sessionsService.createAppSession(provider, projectPath, firstMessage).sessionId;
  },
};

/** “Claude Sonnet”, “Gemini 4 Neon”: the AI's name unless the model's own name already starts with it. */
export function modelLabel(provider: LLMProvider, model: string, catalog?: Catalog | null): string {
  const option = catalog?.OPTIONS.find((candidate) => candidate.value === model);
  const name = option?.label?.trim() || model;
  const family = PROVIDER_SAY[provider as ModelProvider] ?? provider;
  return name.toLowerCase().startsWith(family.toLowerCase()) ? name : `${family} ${name}`;
}

export type ResolvedChoice = ModelChoice & { label: string };

const exactIn = (catalog: Catalog | null, text: string): Option | null => {
  const wanted = text.toLowerCase();
  return catalog?.OPTIONS.find((option) => option.value.toLowerCase() === wanted || (option.label ?? '').trim().toLowerCase() === wanted) ?? null;
};

/**
 * The AI and model a user's words name, against this computer's model lists: a model id or name as listed
 * (“gemini-4-neon”, “Opus (1M context)”), the conversation's AI first; else the words for AIs and models
 * (“소넷”, “제미나이 네온”, “codex” — an AI alone means its default model). Null when nothing matches.
 */
export async function resolveNamedModel(
  text: string,
  conversationProvider: LLMProvider | null,
  dependencies: Pick<ModelDependencies, 'catalog'> = defaultModelDependencies,
): Promise<ResolvedChoice | null> {
  const raw = text.trim().replace(/\s*(?:으로|로)$/, '').trim();
  if (!raw) return null;
  const catalogs = new Map<LLMProvider, Catalog | null>();
  const catalogOf = async (provider: LLMProvider) => {
    if (!catalogs.has(provider)) catalogs.set(provider, await dependencies.catalog(provider));
    return catalogs.get(provider) ?? null;
  };

  if (conversationProvider) {
    const hit = exactIn(await catalogOf(conversationProvider), raw);
    if (hit) return { provider: conversationProvider, model: hit.value, label: modelLabel(conversationProvider, hit.value, await catalogOf(conversationProvider)) };
  }

  const named = namedModel(raw);
  if (named) {
    const catalog = await catalogOf(named.provider);
    if (catalog && catalog.OPTIONS.length > 0) {
      const model = named.token
        ? matchModel(catalog.OPTIONS, named.token, catalog.DEFAULT)
        : (catalog.DEFAULT && catalog.OPTIONS.some((option) => option.value === catalog.DEFAULT) ? catalog.DEFAULT : catalog.OPTIONS[0]?.value ?? null);
      if (model) return { provider: named.provider, model, label: modelLabel(named.provider, model, catalog) };
    }
  }

  for (const provider of PROVIDERS) {
    if (provider === conversationProvider) continue;
    const catalog = await catalogOf(provider);
    const hit = exactIn(catalog, raw);
    if (hit) return { provider, model: hit.value, label: modelLabel(provider, hit.value, catalog) };
  }
  return null;
}

// ── where a new schedule goes ──────────────────────────────────────────────

export type Placement = {
  /** The conversation the schedule is stored in: this one, or a new one of the chosen AI. */
  sessionId: string;
  provider: LLMProvider;
  /** Merged into the row's options. */
  options: Record<string, unknown>;
  conversation: 'this' | 'new';
  source: 'named' | 'primary' | 'conversation';
  /** The model's name for the user (“Claude Sonnet”); null: the conversation's model when it runs. */
  runsOn: string | null;
  /** The 1st model could not be used (its AI is not ready here), so the conversation's model is. */
  primarySkipped?: string;
};

const notReady = (provider: LLMProvider) => new AppError(
  `${PROVIDER_SAY[provider as ModelProvider] ?? provider} is not ready on this computer (not installed or not signed in).`,
  { code: 'SCHEDULE_PROVIDER_NOT_READY', statusCode: 409 },
);

/**
 * Where a schedule made in a conversation goes and what it runs on (the order is in the note at the top).
 * A named model whose AI is not ready here is refused; a 1st model whose AI is not ready is skipped.
 */
export async function placeSchedule(
  input: { sessionId: string; named?: ModelChoice | null; firstMessage: string },
  dependencies: ModelDependencies = defaultModelDependencies,
): Promise<Placement> {
  const session = sessionsDb.getSessionById(input.sessionId);
  if (!session) {
    throw new AppError(`Session "${input.sessionId}" was not found.`, { code: 'SESSION_NOT_FOUND', statusCode: 404 });
  }
  const provider = session.provider as LLMProvider;
  const here = (extra: Partial<Placement> = {}): Placement => ({
    sessionId: input.sessionId, provider, options: {}, conversation: 'this', source: 'conversation', runsOn: null, ...extra,
  });

  const primary = input.named ? null : readScheduleModels().primary;
  const choice = input.named ?? primary;
  if (!choice) return here();
  const source = input.named ? 'named' : 'primary';
  const label = modelLabel(choice.provider, choice.model, await dependencies.catalog(choice.provider));

  if (choice.provider === provider) {
    return here({ options: { model: choice.model, [RUN_MODEL_ONLY]: true }, source, runsOn: label });
  }
  const projectPath = session.project_path?.trim();
  if (!projectPath || !(await dependencies.ready(choice.provider))) {
    if (source === 'named') throw notReady(choice.provider);
    return here({ primarySkipped: label });
  }
  const sessionId = await dependencies.createSession(choice.provider, projectPath, input.firstMessage);
  return {
    sessionId,
    provider: choice.provider,
    // A new conversation of that AI: the model is its own from the first turn.
    options: { model: choice.model },
    conversation: 'new',
    source,
    runsOn: label,
  };
}

/**
 * The AI and model a schedule in a new conversation of a project starts on (Settings' schedule screen): the
 * named one, else the 1st model, else Settings › "새 대화 기본 AI" and that AI's default model.
 */
export async function newChatScheduleTarget(
  userId: number,
  named: ModelChoice | null,
  dependencies: Pick<ModelDependencies, 'ready'> & { newChatProvider(userId: number): Promise<LLMProvider> },
): Promise<{ provider: LLMProvider; options: Record<string, unknown> }> {
  if (named) {
    if (!(await dependencies.ready(named.provider))) throw notReady(named.provider);
    return { provider: named.provider, options: { model: named.model } };
  }
  const primary = readScheduleModels().primary;
  if (primary && await dependencies.ready(primary.provider)) {
    return { provider: primary.provider, options: { model: primary.model } };
  }
  return { provider: await dependencies.newChatProvider(userId), options: {} };
}
