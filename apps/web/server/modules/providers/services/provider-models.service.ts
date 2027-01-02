import { isCodexSpeed, type CodexSpeed } from '../../../../shared/codexSpeed.js';
import { appConfigDb, providerModelsDb, sessionsDb } from '@/modules/database/index.js';
import { claudeWarmHold } from '@/shared/claude-warm-hold.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import { providerCapabilitiesService } from '@/modules/providers/services/provider-capabilities.service.js';
import type { IProvider } from '@/shared/interfaces.js';
import type {
  CustomProviderModelInput,
  CustomProviderModelRecord,
  LLMProvider,
  ProviderCurrentActiveModel,
  ProviderModelOption,
  ProviderModelsDefinition,
  ProviderSessionModel,
} from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

/** Session-row access the service needs, narrowed so tests can stub it. */
type ProviderModelsSessionStore = {
  getSessionById(sessionId: string): { model: string | null; effort: string | null; codex_speed?: string | null; fast_mode?: number | null } | null;
  setSessionModel(sessionId: string, model: string, codexSpeed?: CodexSpeed, claudeFast?: boolean): void;
  setSessionEffort(sessionId: string, effort: string): void;
};

/** SQLite catalog operations used by the Providers service and its unit fakes. */
type ProviderModelsCatalogStore = Pick<
  typeof providerModelsDb,
  | 'listCustomProviderModels'
  | 'getCustomProviderModel'
  | 'findCustomProviderModelByModelId'
  | 'createCustomProviderModel'
  | 'updateCustomProviderModel'
  | 'deleteCustomProviderModel'
>;

/** App-wide key-value settings, narrowed to what the "custom models only" flag needs. */
type ProviderModelsSettingsStore = Pick<typeof appConfigDb, 'get' | 'set'>;

type ProviderModelsServiceDependencies = {
  resolveProvider?: (provider: LLMProvider) => Pick<IProvider, 'models'>;
  catalog?: ProviderModelsCatalogStore;
  sessions?: ProviderModelsSessionStore;
  settings?: ProviderModelsSettingsStore;
};

/**
 * `app_config` key of one provider's "use only my models" flag. It is app-wide
 * like the custom rows it filters, which carry no user id either.
 */
const customModelsOnlyConfigKey = (provider: LLMProvider): string => (
  `provider_models_custom_only:${provider}`
);

/**
 * `app_config` key of the model one provider's new sessions start on.
 *
 * Kept on the server rather than in a browser so every screen attached to this
 * computer — the phone, the desktop app, a browser tab — opens new work on the
 * same model. Empty means "whatever the catalog itself defaults to".
 */
const defaultModelConfigKey = (provider: LLMProvider): string => (
  `provider_default_model:${provider}`
);

/**
 * `app_config` key of the reasoning effort one model starts on when a turn asks
 * for "Default" (naru, 2026-12-11). Per model, because each model offers its own
 * levels; empty means the maker's own default.
 */
const defaultEffortConfigKey = (provider: LLMProvider, model: string): string => (
  `provider_default_effort:${provider}:${model}`
);

/**
 * `app_config` key of the Codex response speed one model starts on when a
 * session has not picked one explicitly. Empty means the CLI/account default.
 */
const defaultSpeedConfigKey = (provider: LLMProvider, model: string): string => (
  `provider_default_speed:${provider}:${model}`
);

/** The effort value a turn sends to mean "no choice made". */
const DEFAULT_EFFORT_REQUEST = 'default';

/**
 * Converts a stored custom row into a catalog option.
 *
 * `effort` is emitted in the same shape predefined models use, so the composer
 * and every runtime's effort validation treat declared levels identically.
 * Rows without declared levels omit `effort` on purpose: the composer then
 * hides Reasoning and runtimes send no effort, instead of guessing levels the
 * model might reject.
 */
const toCustomProviderModelOption = (
  record: CustomProviderModelRecord,
): ProviderModelOption => ({
  value: record.modelId,
  label: record.model,
  recordId: record.recordId,
  isCustom: true,
  ...(record.effort
    ? {
      effort: {
        ...(record.effort.default ? { default: record.effort.default } : {}),
        values: record.effort.values.map((value) => ({ value })),
      },
    }
    : {}),
});

/**
 * Effort levels a custom model of this provider may declare, weakest first:
 * the levels its runtime can pass on, from the capability matrix. Empty
 * (Cursor) means no effort support at all.
 *
 * Deliberately not derived from the predefined models: OpenCode narrows its
 * catalog to the upstream providers this machine has connected, and only its
 * OpenCode Go models declare effort, so a catalog-derived set would vanish for
 * Zen, Anthropic, or OpenAI users and change with unrelated credentials.
 */
const readCustomModelEffortLevels = (provider: LLMProvider): string[] => (
  providerCapabilitiesService.getProviderCapabilities(provider).effortLevels
);

/**
 * Builds the catalog every picker, command, and runtime reads.
 *
 * Built-in models come first, then custom ones. With `customModelsOnly` set the
 * built-ins are left out and the first custom model becomes the default, so a
 * provider pointed at a gateway lists only what that gateway serves. The flag
 * only applies while at least one custom model exists: an empty catalog would
 * leave the composer and the runtimes with no model at all.
 *
 * `chosenDefault` is the model picked in Settings. It wins over the catalog's
 * own default, but only while the catalog still lists it: a custom model can be
 * deleted, and a gateway's models disappear with the gateway.
 */
const mergeProviderModels = (
  provider: LLMProvider,
  predefined: ProviderModelsDefinition,
  custom: CustomProviderModelRecord[],
  customModelsOnly: boolean,
  chosenDefault: string | null,
  readChosenEffort: (model: string) => string | null = () => null,
  readChosenSpeed: (model: string) => string | null = () => null,
): ProviderModelsDefinition => {
  const customOptions = custom.map(toCustomProviderModelOption);
  const listOnlyCustomModels = customModelsOnly && customOptions.length > 0;
  const options = (listOnlyCustomModels
    ? customOptions
    : [
      ...predefined.OPTIONS.map((option) => ({ ...option, isCustom: false })),
      ...customOptions,
    ]).map((option) => withChosenClaudeFast(
    withChosenSpeed(
      withChosenEffort(option, readChosenEffort(option.value)),
      readChosenSpeed(option.value),
    ),
    readChosenSpeed(option.value),
  ));
  const catalogDefault = listOnlyCustomModels ? customOptions[0].value : predefined.DEFAULT;
  const chosen = chosenDefault?.trim();
  return {
    OPTIONS: options,
    DEFAULT: chosen && options.some((option) => option.value === chosen)
      ? chosen
      : catalogDefault,
    // Copied so no caller can mutate the shared capability matrix.
    EFFORT_LEVELS: [...readCustomModelEffortLevels(provider)],
    CUSTOM_MODELS_ONLY: customModelsOnly,
  };
};

/** Marks the Settings effort on an option, only while the model still offers that level. */
const withChosenEffort = (option: ProviderModelOption, chosen: string | null): ProviderModelOption => {
  const { chosen: _stale, ...effort } = option.effort ?? { values: [] };
  if (!option.effort) {
    return option;
  }
  return chosen && effort.values.some((level) => level.value === chosen)
    ? { ...option, effort: { ...effort, chosen } }
    : { ...option, effort };
};

/** Marks the Settings Codex speed on an option, only while the account/model still offers that tier. */
const withChosenSpeed = (option: ProviderModelOption, chosen: string | null): ProviderModelOption => {
  if (!option.codexSpeed) {
    return option;
  }
  const { chosen: _stale, ...speed } = option.codexSpeed;
  return chosen && isCodexSpeed(chosen) && speed.values.includes(chosen)
    ? { ...option, codexSpeed: { ...speed, chosen } }
    : { ...option, codexSpeed: speed };
};

/** Marks the Settings Claude Fast mode choice on an option while the model supports Fast mode. */
const withChosenClaudeFast = (option: ProviderModelOption, chosen: string | null): ProviderModelOption => {
  if (!option.claudeFast) {
    return option;
  }
  const { chosen: _stale, ...fast } = option.claudeFast;
  if (chosen === 'fast' || chosen === 'priority') {
    return { ...option, claudeFast: { ...fast, chosen: true } };
  }
  if (chosen === 'default') {
    return { ...option, claudeFast: { ...fast, chosen: false } };
  }
  return { ...option, claudeFast: fast };
};

const normalizeCustomModelInput = (input: CustomProviderModelInput): CustomProviderModelInput => ({
  id: input.id.trim(),
  model: input.model.trim(),
  ...(input.effort === undefined ? {} : { effort: input.effort }),
});

const assertEffortLevelsSupported = (
  provider: LLMProvider,
  input: CustomProviderModelInput,
): void => {
  const declaredLevels = input.effort?.values ?? [];
  if (declaredLevels.length === 0) {
    return;
  }

  const supportedLevels = readCustomModelEffortLevels(provider);
  if (supportedLevels.length === 0) {
    throw new AppError(`${provider} models do not support reasoning effort.`, {
      code: 'MODEL_EFFORT_NOT_SUPPORTED',
      statusCode: 400,
    });
  }

  const unsupportedLevel = declaredLevels.find((level) => !supportedLevels.includes(level));
  if (unsupportedLevel) {
    throw new AppError(
      `"${unsupportedLevel}" is not a ${provider} effort level. Use one of: ${supportedLevels.join(', ')}.`,
      {
        code: 'INVALID_MODEL_EFFORT',
        statusCode: 400,
      },
    );
  }
};

const isUniqueConstraintError = (error: unknown): boolean => (
  error !== null
  && error !== undefined
  && typeof error === 'object'
  && 'code' in error
  && String(error.code).startsWith('SQLITE_CONSTRAINT')
);

/**
 * Creates the provider model application service used by Providers routes,
 * Commands, and provider runtimes.
 *
 * Curated adapter definitions stay source-controlled and are merged at read
 * time with custom SQLite rows. This deliberately has no predefined-model
 * persistence, memory cache, disk cache, TTL, or provider-native discovery.
 * Tests inject a small custom-model store through the same boundary.
 */
export const createProviderModelsService = (dependencies: ProviderModelsServiceDependencies = {}) => {
  // Looked up on call: this module loads inside the provider import cycle, before the registry exists.
  const resolveProvider = dependencies.resolveProvider ?? ((provider: string) => providerRegistry.resolveProvider(provider));
  const catalog = dependencies.catalog ?? providerModelsDb;
  const sessions = dependencies.sessions ?? sessionsDb;
  const settings = dependencies.settings ?? appConfigDb;

  const isCustomModelsOnly = (provider: LLMProvider): boolean => (
    settings.get(customModelsOnlyConfigKey(provider)) === 'true'
  );

  const readChosenDefaultModel = (provider: LLMProvider): string | null => (
    settings.get(defaultModelConfigKey(provider)) ?? null
  );

  /** Merges the adapter catalog with the provider's stored custom rows, flag and chosen default. */
  const readMergedCatalog = (
    provider: LLMProvider,
    predefined: ProviderModelsDefinition,
  ): ProviderModelsDefinition => mergeProviderModels(
    provider,
    predefined,
    catalog.listCustomProviderModels(provider),
    isCustomModelsOnly(provider),
    readChosenDefaultModel(provider),
    (model) => settings.get(defaultEffortConfigKey(provider, model))?.trim() || null,
    (model) => settings.get(defaultSpeedConfigKey(provider, model))?.trim() || null,
  );

  const getProviderModels = async (provider: LLMProvider): Promise<ProviderModelsDefinition> => {
    const predefined = await resolveProvider(provider).models.getSupportedModels();
    return readMergedCatalog(provider, predefined);
  };

  /**
   * Turns "use only my models" on or off for one provider and returns the
   * catalog it produces. Turning it on with no custom models is allowed: the
   * built-ins stay listed until the first custom model is added.
   */
  const setCustomModelsOnly = async (
    provider: LLMProvider,
    enabled: boolean,
  ): Promise<ProviderModelsDefinition> => {
    const predefined = await resolveProvider(provider).models.getSupportedModels();
    settings.set(customModelsOnlyConfigKey(provider), enabled ? 'true' : 'false');
    return readMergedCatalog(provider, predefined);
  };

  /**
   * Records the model this provider's new sessions start on.
   *
   * Only a model the catalog lists can be chosen, so a typo or a gateway model
   * that is no longer served cannot leave new sessions pointing at nothing.
   */
  const setDefaultModel = async (
    provider: LLMProvider,
    model: string,
  ): Promise<ProviderModelsDefinition> => {
    const predefined = await resolveProvider(provider).models.getSupportedModels();
    const normalizedModel = model.trim();
    if (!readMergedCatalog(provider, predefined).OPTIONS.some((option) => option.value === normalizedModel)) {
      throw new AppError(`"${model}" is not a ${provider} model.`, {
        code: 'INVALID_DEFAULT_MODEL',
        statusCode: 400,
      });
    }

    settings.set(defaultModelConfigKey(provider), normalizedModel);
    return readMergedCatalog(provider, predefined);
  };

  /**
   * Records the effort one model starts on when a turn asks for "Default".
   * An empty value or "default" goes back to the maker's own default. Only a
   * level the model offers can be chosen.
   */
  const setDefaultEffort = async (
    provider: LLMProvider,
    model: string,
    effort: string | null,
  ): Promise<ProviderModelsDefinition> => {
    const predefined = await resolveProvider(provider).models.getSupportedModels();
    const normalizedModel = model.trim();
    const option = readMergedCatalog(provider, predefined).OPTIONS.find((entry) => entry.value === normalizedModel);
    if (!option) {
      throw new AppError(`"${model}" is not a ${provider} model.`, {
        code: 'INVALID_DEFAULT_MODEL',
        statusCode: 400,
      });
    }
    const normalizedEffort = effort?.trim() ?? '';
    const clears = !normalizedEffort || normalizedEffort === DEFAULT_EFFORT_REQUEST;
    if (!clears && !option.effort?.values.some((level) => level.value === normalizedEffort)) {
      throw new AppError(`"${normalizedEffort}" is not an effort level of ${normalizedModel}.`, {
        code: 'INVALID_MODEL_EFFORT',
        statusCode: 400,
      });
    }
    settings.set(defaultEffortConfigKey(provider, normalizedModel), clears ? '' : normalizedEffort);
    return readMergedCatalog(provider, predefined);
  };

  /**
   * Records the default response speed / Fast mode one model uses for new sessions.
   * - Codex: `'default' | 'priority' | 'ultrafast'` (or empty to reset to CLI/account default).
   * - Claude: `'default' | 'fast'` (or empty to reset to Claude CLI default).
   * Only a tier the current account and model support can be chosen.
   */
  const setDefaultSpeed = async (
    provider: LLMProvider,
    model: string,
    speed: string | null,
  ): Promise<ProviderModelsDefinition> => {
    if (provider !== 'codex' && provider !== 'claude') {
      throw new AppError(`${provider} models do not support response speed settings.`, {
        code: 'MODEL_SPEED_NOT_SUPPORTED',
        statusCode: 400,
      });
    }
    const predefined = await resolveProvider(provider).models.getSupportedModels();
    const normalizedModel = model.trim();
    const option = readMergedCatalog(provider, predefined).OPTIONS.find((entry) => entry.value === normalizedModel);
    if (!option) {
      throw new AppError(`"${model}" is not a ${provider} model.`, {
        code: 'INVALID_DEFAULT_MODEL',
        statusCode: 400,
      });
    }
    const normalizedSpeed = speed?.trim() ?? '';
    if (!normalizedSpeed) {
      settings.set(defaultSpeedConfigKey(provider, normalizedModel), '');
      if (provider === 'claude') claudeWarmHold.invalidateAll('claude_fast_changed');
      return readMergedCatalog(provider, predefined);
    }
    if (provider === 'claude') {
      if (!option.claudeFast) {
        throw new AppError(`"${normalizedModel}" does not support Fast mode.`, {
          code: 'INVALID_MODEL_SPEED',
          statusCode: 400,
        });
      }
      const canonical = normalizedSpeed === 'fast' || normalizedSpeed === 'priority'
        ? 'fast'
        : normalizedSpeed === 'default'
          ? 'default'
          : null;
      if (!canonical) {
        throw new AppError(`"${normalizedSpeed}" is not a supported response speed for ${normalizedModel}.`, {
          code: 'INVALID_MODEL_SPEED',
          statusCode: 400,
        });
      }
      settings.set(defaultSpeedConfigKey(provider, normalizedModel), canonical);
      claudeWarmHold.invalidateAll('claude_fast_changed');
      return readMergedCatalog(provider, predefined);
    }
    const allowed = option.codexSpeed?.values ?? ['default'];
    if (!isCodexSpeed(normalizedSpeed) || !allowed.includes(normalizedSpeed)) {
      throw new AppError(`"${normalizedSpeed}" is not a supported response speed for ${normalizedModel}.`, {
        code: 'INVALID_MODEL_SPEED',
        statusCode: 400,
      });
    }
    settings.set(defaultSpeedConfigKey(provider, normalizedModel), normalizedSpeed);
    return readMergedCatalog(provider, predefined);
  };

  /**
   * The effort a turn runs at: the one it asked for, or — when it asked for
   * "Default" or nothing — the level chosen in Settings for its model.
   * Undefined leaves the provider on its own default.
   */
  const resolveTurnEffort = async (
    provider: LLMProvider,
    model: string | null | undefined,
    requested: unknown,
  ): Promise<string | undefined> => {
    const asked = typeof requested === 'string' ? requested.trim() : '';
    if (asked && asked !== DEFAULT_EFFORT_REQUEST) {
      return asked;
    }
    const normalizedModel = typeof model === 'string' ? model.trim() : '';
    if (!normalizedModel) {
      return undefined;
    }
    const option = (await getProviderModels(provider)).OPTIONS.find((entry) => entry.value === normalizedModel);
    return option?.effort?.chosen;
  };

  const getCurrentActiveModel = async (
    provider: LLMProvider,
    sessionId?: string,
  ): Promise<ProviderCurrentActiveModel> => resolveProvider(provider).models.getCurrentActiveModel(sessionId);

  const readCustomModel = (
    provider: LLMProvider,
    recordId: number,
  ): CustomProviderModelRecord => {
    const existing = catalog.getCustomProviderModel(provider, recordId);
    if (!existing) {
      throw new AppError('Model not found.', {
        code: 'MODEL_NOT_FOUND',
        statusCode: 404,
      });
    }

    return existing;
  };

  const assertModelIdAvailable = (
    provider: LLMProvider,
    predefined: ProviderModelsDefinition,
    modelId: string,
    currentRecordId?: number,
  ): void => {
    if (predefined.OPTIONS.some((option) => option.value === modelId)) {
      throw new AppError(`A ${provider} model with this ID already exists.`, {
        code: 'MODEL_ID_ALREADY_EXISTS',
        statusCode: 409,
      });
    }

    const duplicate = catalog.findCustomProviderModelByModelId(provider, modelId);
    if (duplicate && duplicate.recordId !== currentRecordId) {
      throw new AppError(`A ${provider} model with this ID already exists.`, {
        code: 'MODEL_ID_ALREADY_EXISTS',
        statusCode: 409,
      });
    }
  };

  const createCustomModel = async (
    provider: LLMProvider,
    input: CustomProviderModelInput,
  ): Promise<{ model: ProviderModelOption; models: ProviderModelsDefinition }> => {
    const predefined = await resolveProvider(provider).models.getSupportedModels();
    const normalized = normalizeCustomModelInput(input);
    assertModelIdAvailable(provider, predefined, normalized.id);
    assertEffortLevelsSupported(provider, normalized);

    try {
      const created = catalog.createCustomProviderModel(provider, normalized);
      return {
        model: toCustomProviderModelOption(created),
        models: readMergedCatalog(provider, predefined),
      };
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new AppError(`A ${provider} model with this ID already exists.`, {
          code: 'MODEL_ID_ALREADY_EXISTS',
          statusCode: 409,
        });
      }
      throw error;
    }
  };

  const updateCustomModel = async (
    provider: LLMProvider,
    recordId: number,
    input: CustomProviderModelInput,
  ): Promise<{ model: ProviderModelOption; models: ProviderModelsDefinition }> => {
    const predefined = await resolveProvider(provider).models.getSupportedModels();
    readCustomModel(provider, recordId);
    const normalized = normalizeCustomModelInput(input);
    assertModelIdAvailable(provider, predefined, normalized.id, recordId);
    assertEffortLevelsSupported(provider, normalized);

    try {
      const updated = catalog.updateCustomProviderModel(provider, recordId, normalized);
      if (!updated) {
        throw new AppError('Model not found.', {
          code: 'MODEL_NOT_FOUND',
          statusCode: 404,
        });
      }

      return {
        model: toCustomProviderModelOption(updated),
        models: readMergedCatalog(provider, predefined),
      };
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new AppError(`A ${provider} model with this ID already exists.`, {
          code: 'MODEL_ID_ALREADY_EXISTS',
          statusCode: 409,
        });
      }
      throw error;
    }
  };

  const deleteCustomModel = async (
    provider: LLMProvider,
    recordId: number,
  ): Promise<{ model: ProviderModelOption; models: ProviderModelsDefinition }> => {
    const predefined = await resolveProvider(provider).models.getSupportedModels();
    readCustomModel(provider, recordId);
    // Sessions on the deleted model move to the default of the catalog left
    // behind: the first remaining custom model (the new DEFAULT) while only
    // custom models are listed, or the built-in default once none remain.
    const fallbackModelId = mergeProviderModels(
      provider,
      predefined,
      catalog.listCustomProviderModels(provider).filter((record) => record.recordId !== recordId),
      isCustomModelsOnly(provider),
      readChosenDefaultModel(provider),
    ).DEFAULT;
    const removed = catalog.deleteCustomProviderModel(provider, recordId, fallbackModelId);
    if (!removed) {
      throw new AppError('Model not found.', {
        code: 'MODEL_NOT_FOUND',
        statusCode: 404,
      });
    }

    return {
      model: toCustomProviderModelOption(removed),
      models: readMergedCatalog(provider, predefined),
    };
  };

  const readRecordedSessionSelection = (
    sessionId: string,
  ): { model: string | null; effort: string | null; codexSpeed?: CodexSpeed; claudeFast?: boolean } | null => {
    const session = sessions.getSessionById(sessionId);
    if (!session) {
      return null;
    }

    return {
      model: session.model?.trim() || null,
      effort: session.effort?.trim() || null,
      ...(isCodexSpeed(session.codex_speed) ? { codexSpeed: session.codex_speed } : {}),
      ...(session.fast_mode === 1 ? { claudeFast: true } : session.fast_mode === 0 ? { claudeFast: false } : {}),
    };
  };

  /**
   * Records the model one session runs with.
   *
   * Called from the active-model route when the user picks a model and from
   * `chat.send` on every turn, so the row always matches what the session last
   * ran with. Sessions the app has not created yet (no row) are ignored rather
   * than treated as an error: the client keeps its own pending selection and
   * the value lands on the row with the first send.
   */
  const setSessionModel = (
    provider: LLMProvider,
    sessionId: string,
    model: string,
    speed?: unknown,
    fast?: unknown,
  ): ProviderSessionModel | null => {
    const normalizedSessionId = sessionId.trim();
    const normalizedModel = model.trim();
    if (!normalizedSessionId || !normalizedModel) {
      return null;
    }

    const recordedSelection = readRecordedSessionSelection(normalizedSessionId);
    if (!recordedSelection) {
      return null;
    }

    const codexSpeed = provider === 'codex' && isCodexSpeed(speed) ? speed : undefined;
    const claudeFast = provider === 'claude' && typeof fast === 'boolean' ? fast : undefined;
    sessions.setSessionModel(normalizedSessionId, normalizedModel, codexSpeed, claudeFast);
    const selected = codexSpeed ?? (normalizedModel === recordedSelection.model ? recordedSelection.codexSpeed : undefined);
    const selectedFast = claudeFast ?? (normalizedModel === recordedSelection.model ? recordedSelection.claudeFast : undefined);
    return {
      provider,
      sessionId: normalizedSessionId,
      model: normalizedModel,
      effort: recordedSelection.effort,
      ...(selected ? { codexSpeed: selected } : {}),
      ...(typeof selectedFast === 'boolean' ? { claudeFast: selectedFast } : {}),
      source: 'session',
    };
  };

  /**
   * Records the reasoning effort one session runs with.
   *
   * Like `setSessionModel`, this ignores an id that has not been allocated by
   * the session gateway yet. The websocket send path records it once the row
   * exists, so a pre-session composer choice is not lost.
   */
  const setSessionEffort = (
    provider: LLMProvider,
    sessionId: string,
    effort: string,
  ): { provider: LLMProvider; sessionId: string; effort: string; source: 'session' } | null => {
    const normalizedSessionId = sessionId.trim();
    const normalizedEffort = effort.trim();
    if (!normalizedSessionId || !normalizedEffort) {
      return null;
    }

    if (!readRecordedSessionSelection(normalizedSessionId)) {
      return null;
    }

    sessions.setSessionEffort(normalizedSessionId, normalizedEffort);
    return {
      provider,
      sessionId: normalizedSessionId,
      effort: normalizedEffort,
      source: 'session',
    };
  };

  /**
   * Answers "which model is this session using?" for every display surface.
   *
   * Precedence, highest first:
   *   1. the model recorded on the session row;
   *   2. the provider's own session state for externally-created sessions;
   *   3. `requestedModel`, the client's current default;
   *   4. the source-controlled provider catalog default.
   */
  const resolveSessionModel = async (
    provider: LLMProvider,
    options: { sessionId?: string | null; requestedModel?: string | null } = {},
  ): Promise<ProviderSessionModel> => {
    const normalizedSessionId = typeof options.sessionId === 'string' ? options.sessionId.trim() : '';
    const normalizedRequestedModel = typeof options.requestedModel === 'string'
      ? options.requestedModel.trim()
      : '';

    if (normalizedSessionId) {
      const recordedSelection = readRecordedSessionSelection(normalizedSessionId);
      if (recordedSelection?.model) {
        return {
          provider,
          sessionId: normalizedSessionId,
          model: recordedSelection.model,
          effort: recordedSelection.effort,
          ...(recordedSelection.codexSpeed ? { codexSpeed: recordedSelection.codexSpeed } : {}),
          ...(typeof recordedSelection.claudeFast === 'boolean' ? { claudeFast: recordedSelection.claudeFast } : {}),
          source: 'session',
        };
      }

      const predefined = await resolveProvider(provider).models.getSupportedModels();
      const providerCatalog = readMergedCatalog(provider, predefined);
      const providerModel = await getCurrentActiveModel(provider, normalizedSessionId);
      const resolvedProviderModel = providerModel.model?.trim();
      // Adapters answer with their own built-in default when they know nothing
      // about the session. That value, not the merged default (a custom model
      // while only custom models are listed), is what means "no answer".
      if (resolvedProviderModel && resolvedProviderModel !== predefined.DEFAULT) {
        return {
          provider,
          sessionId: normalizedSessionId,
          model: resolvedProviderModel,
          effort: recordedSelection?.effort ?? null,
          source: 'provider',
        };
      }

      return {
        provider,
        sessionId: normalizedSessionId,
        model: normalizedRequestedModel || providerCatalog.DEFAULT,
        effort: recordedSelection?.effort ?? null,
        source: normalizedRequestedModel ? 'session' : 'default',
      };
    }

    if (normalizedRequestedModel) {
      return {
        provider,
        sessionId: null,
        model: normalizedRequestedModel,
        effort: null,
        source: 'session',
      };
    }

    const providerCatalog = await getProviderModels(provider);
    return {
      provider,
      sessionId: null,
      model: providerCatalog.DEFAULT,
      effort: null,
      source: 'default',
    };
  };

  /**
   * Picks the model one resumed provider run should use.
   *
   * Provider-global state is deliberately ignored because it must never
   * override the model explicitly selected in the composer.
   *
   * naru (2026-11-29): a run that names no model and has none recorded — a
   * handoff from another conversation, a screen that had not loaded its model
   * list yet — starts on the model chosen in Settings, as the composer would.
   * It used to fall through to the runtime's built-in default instead. With
   * nothing chosen in Settings the runtime still decides, as before.
   */
  const readSettingsDefaultModel = async (provider: LLMProvider): Promise<string | undefined> => {
    const chosen = readChosenDefaultModel(provider)?.trim();
    if (!chosen) {
      return undefined;
    }
    try {
      // Only while the catalog still lists it (a deleted custom model, a gone gateway).
      return (await getProviderModels(provider)).DEFAULT === chosen ? chosen : undefined;
    } catch {
      return undefined;
    }
  };

  const resolveResumeModel = async (
    provider: LLMProvider,
    sessionId: string | undefined,
    requestedModel?: string | null,
  ): Promise<string | undefined> => {
    const normalizedRequestedModel = typeof requestedModel === 'string' ? requestedModel.trim() : '';
    const normalizedSessionId = sessionId?.trim();
    const recordedModel = normalizedSessionId
      ? readRecordedSessionSelection(normalizedSessionId)?.model
      : null;
    return recordedModel || normalizedRequestedModel || await readSettingsDefaultModel(provider);
  };

  return {
    getProviderModels,
    setCustomModelsOnly,
    setDefaultModel,
    setDefaultEffort,
    setDefaultSpeed,
    resolveTurnEffort,
    createCustomModel,
    updateCustomModel,
    deleteCustomModel,
    setSessionModel,
    setSessionEffort,
    resolveSessionModel,
    resolveResumeModel,
  };
};

/** Shared Providers service used by routes, Commands, and provider runtimes. */
export const providerModelsService = createProviderModelsService();
