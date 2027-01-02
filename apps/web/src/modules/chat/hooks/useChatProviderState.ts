import { resolveClaudeFast } from '@shared/claudeFast';
import { resolveCodexSpeed, type CodexSpeed } from '@shared/codexSpeed';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { api } from '@/shared/api';
import type { PendingPermissionRequest, PermissionMode,
  ProjectSession,
  LLMProvider,
  Project,
  CustomProviderModelInput,
  ProviderModelActions,
  ProviderModelOption,
  ProviderModelsDefinition } from '@/shared/types';
import {
  DEFAULT_EFFORT_VALUE,
  PROVIDER_DEFAULT_MODEL_CHANGED_EVENT,
  PROVIDER_MODELS_CHANGED_EVENT,
} from '@/shared/constants';
import { PROVIDER_ACCOUNTS_CHANGED_EVENT, type ProviderAccountsChangedDetail } from '@/modules/provider-auth/hooks/useProviderAccounts';
import { readNewChatProvider, readSelectedProvider, writeSelectedProvider } from '@/shared/selectedProvider';
import { readEffortDefault, readPermissionModeDefault, writeEffortDefault, writePermissionModeDefault } from '@/shared/composerDefaults';
import { subscribeToUserPreferences } from '@/shared/userSettings';

const FALLBACK_PROVIDER_EFFORT_VALUES: Partial<Record<LLMProvider, readonly string[]>> = {
  // Superset used only before the model catalog loads; `ultracode` belongs to the
  // xhigh-capable models alone, but listing it here keeps a stored ultracode
  // selection from being reset during catalog hydration.
  claude: ['low', 'medium', 'high', 'xhigh', 'max', 'ultracode'],
  // Superset used only before the model catalog loads. Per-model metadata
  // narrows this once available; including the GPT-5.6 tiers here prevents a
  // valid Max/Ultra selection from being reset during catalog hydration.
  codex: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  opencode: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
};

const toProviderEffortOptions = (
  values: readonly string[],
): NonNullable<ProviderModelOption['effort']>['values'] => values.map((value) => ({ value }));

const FALLBACK_DEFAULT_MODEL: Record<LLMProvider, string> = {
  claude: 'default',
  cursor: 'gpt-5.3-codex',
  codex: 'gpt-6-luna',
  opencode: 'anthropic/claude-sonnet-4-5',
  gemini: 'auto',
};

const PROVIDERS: LLMProvider[] = ['claude', 'cursor', 'codex', 'opencode', 'gemini'];

/**
 * Fallback permission-mode matrix used only until the backend capability
 * matrix (`GET /api/providers/capabilities`) has loaded. The backend is the
 * source of truth; this mirror exists so the composer renders sensibly on
 * first paint and when the capabilities request fails.
 */
const FALLBACK_PERMISSION_MODES: Record<LLMProvider, PermissionMode[]> = {
  claude: ['default', 'auto', 'acceptEdits', 'bypassPermissions', 'plan'],
  cursor: ['default', 'acceptEdits', 'bypassPermissions', 'plan'],
  codex: ['default', 'auto', 'acceptEdits', 'bypassPermissions', 'plan'],
  opencode: ['default', 'acceptEdits', 'bypassPermissions', 'plan'],
  gemini: ['default', 'auto', 'acceptEdits', 'bypassPermissions', 'plan'],
};

type ProviderCapabilities = {
  provider: LLMProvider;
  permissionModes: string[];
  defaultPermissionMode: string;
  supportsImages: boolean;
  supportsFiles: boolean;
  supportsAbort: boolean;
  supportsPermissionRequests: boolean;
  supportsTokenUsage: boolean;
  supportsEffort?: boolean;
  supportsMessageEditing?: boolean;
  supportsSessionForking?: boolean;
};

type ProviderCapabilitiesApiResponse = {
  success?: boolean;
  data?: {
    providers?: ProviderCapabilities[];
  };
};

type UseChatProviderStateArgs = {
  newSessionTrigger?: number;
  selectedSession: ProjectSession | null;
  selectedProject: Project | null;
};

type ProviderModelsApiResponse = {
  success?: boolean;
  data?: {
    models?: ProviderModelsDefinition;
  };
};

type ProviderModelMutationApiResponse = {
  success?: boolean;
  data?: {
    model?: ProviderModelOption;
    models?: ProviderModelsDefinition;
  };
  error?: {
    message?: string;
  };
};

type SessionSelectionApiResponse = {
  success?: boolean;
  data?: {
    provider?: LLMProvider;
    sessionId?: string | null;
    model?: string | null;
    effort?: string | null;
    codexSpeed?: CodexSpeed;
    claudeFast?: boolean;
    /**
     * `session` and `provider` are real answers for this session; `default`
     * means the backend had nothing recorded and returned the catalog default,
     * which the composer replaces with the user's per-provider selection.
     */
    source?: 'session' | 'provider' | 'default';
  };
};

type SessionProviderSelection = {
  provider: LLMProvider;
  sessionId: string;
  model: string | null;
  effort: string | null;
  codexSpeed?: CodexSpeed;
  claudeFast?: boolean;
};

const getSessionSelectionKey = (provider: LLMProvider, sessionId: string): string => (
  `${provider}:${sessionId}`
);

export function useChatProviderState({ selectedSession, selectedProject, newSessionTrigger }: UseChatProviderStateArgs) {
  const [permissionMode, setPermissionMode] = useState<PermissionMode>('default');
  const [pendingPermissionRequests, setPendingPermissionRequests] = useState<PendingPermissionRequest[]>([]);
  // The provider the composer sends under. Held here rather than read from
  // storage per render because switching it has to reset the model menu, the
  // permission mode and the session in one commit.
  const [provider, setProviderState] = useState<LLMProvider>(readSelectedProvider);
  /**
   * naru: whether the AI was picked on this new chat's screen. Until it is, the
   * new chat follows the AI chosen in Settings (also when that preference
   * arrives from the server after first paint).
   */
  const providerPickedRef = useRef(false);
  const setProvider = useCallback((nextProvider: LLMProvider) => {
    providerPickedRef.current = true;
    setProviderState(nextProvider);
  }, []);
  // Every provider's model, not just the active one: switching provider must
  // restore the model that provider was last used with, and the catalogue that
  // validates them arrives asynchronously per provider.
  //
  // naru: what a new chat starts on comes from Settings, which stores it on this
  // computer's naru server and serves it as the catalog's `DEFAULT` — so the
  // phone, the desktop app and a browser tab all open new work on the same
  // model. A pick made inside a chat belongs to that chat (recorded on its
  // session row, or held here until the chat has an id) and never becomes the
  // next default, which is why nothing here is written to localStorage.
  const [providerModels, setProviderModels] = useState<Record<LLMProvider, string>>(() => {
    return PROVIDERS.reduce<Record<LLMProvider, string>>((acc, targetProvider) => {
      acc[targetProvider] = FALLBACK_DEFAULT_MODEL[targetProvider];
      return acc;
    }, {} as Record<LLMProvider, string>);
  });
  const [providerEfforts, setProviderEfforts] = useState<Partial<Record<LLMProvider, string>>>(() => {
    return PROVIDERS.reduce<Partial<Record<LLMProvider, string>>>((acc, targetProvider) => {
      acc[targetProvider] = readEffortDefault(targetProvider) || DEFAULT_EFFORT_VALUE;
      return acc;
    }, {});
  });

  /**
   * Backend-owned capability matrix keyed by provider. Drives the permission
   * mode picker (and is the extension point for future per-provider UI
   * differences) so the frontend stays free of hardcoded provider branching.
   * Null until `/api/providers/capabilities` resolves; the static fallback
   * map covers that window.
   */
  const [providerCapabilities, setProviderCapabilities] = useState<
    Partial<Record<LLMProvider, ProviderCapabilities>> | null
  >(null);

  const [providerModelCatalog, setProviderModelCatalog] = useState<
    Partial<Record<LLMProvider, ProviderModelsDefinition>>
  >({});
  const [providerModelsLoading, setProviderModelsLoading] = useState(true);

  const providerModelsRequestIdRef = useRef(0);
  const sessionSelectionLoadRequestIdRef = useRef(0);
  const sessionModelMutationIdRef = useRef(0);
  const sessionEffortMutationIdRef = useRef(0);

  /**
   * Providers whose model was picked inside this chat. The reconciliation pass
   * leaves those alone; every other provider follows the catalog default, so
   * changing it in Settings reaches an open screen.
   */
  const pickedInChatRef = useRef<Set<LLMProvider>>(new Set());

  const setStoredProviderModel = useCallback((targetProvider: LLMProvider, model: string) => {
    pickedInChatRef.current.add(targetProvider);
    setProviderModels((previous) => (
      previous[targetProvider] === model
        ? previous
        : { ...previous, [targetProvider]: model }
    ));
  }, []);

  const setStoredProviderEffort = useCallback((targetProvider: LLMProvider, effort: string) => {
    setProviderEfforts((previous) => (
      previous[targetProvider] === effort
        ? previous
        : { ...previous, [targetProvider]: effort }
    ));
    writeEffortDefault(targetProvider, effort);
  }, []);

  // naru (one-settings): follows an effort picked on another computer's screen.
  useEffect(() => subscribeToUserPreferences(() => {
    setProviderEfforts((previous) => {
      let changed = false;
      const next = { ...previous };
      for (const targetProvider of PROVIDERS) {
        const stored = readEffortDefault(targetProvider) || DEFAULT_EFFORT_VALUE;
        if (next[targetProvider] !== stored) {
          next[targetProvider] = stored;
          changed = true;
        }
      }
      return changed ? next : previous;
    });
  }), []);

  const loadProviderModels = useCallback(async () => {
    const requestId = providerModelsRequestIdRef.current + 1;
    providerModelsRequestIdRef.current = requestId;
    setProviderModelsLoading(true);

    try {
      // Each provider lands in the catalog as soon as it answers, so a slow
      // one (OpenCode shells out to its CLI) cannot hold back the others.
      await Promise.all(
        PROVIDERS.map(async (p) => {
          try {
            const response = await api.providers.models(p);
            const body = (await response.json()) as ProviderModelsApiResponse;
            const models = body.success ? body.data?.models : undefined;
            if (!models || providerModelsRequestIdRef.current !== requestId) {
              return;
            }

            setProviderModelCatalog((previous) => ({ ...previous, [p]: models }));
          } catch (error) {
            console.error(`Error loading ${p} models:`, error);
          }
        }),
      );
    } finally {
      if (providerModelsRequestIdRef.current === requestId) {
        setProviderModelsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadProviderModels();
  }, [loadProviderModels]);

  // Settings stores the default on the server, so the open screen has to read
  // it again; a default just chosen there also outranks a pick made in a chat.
  // A fresh provider login or account switch can also unlock a different set
  // of models (e.g. ChatGPT Free -> Pro), so reload the catalog immediately
  // without requiring a manual page refresh.
  useEffect(() => {
    const reloadDefault = () => {
      pickedInChatRef.current.clear();
      void loadProviderModels();
    };
    const reloadModels = (event: Event) => {
      const target = (event as CustomEvent<{ provider?: LLMProvider }>).detail?.provider;
      if (target) {
        pickedInChatRef.current.delete(target);
      } else {
        pickedInChatRef.current.clear();
      }
      void loadProviderModels();
    };
    const reloadOnAccountChange = (event: Event) => {
      const detail = (event as CustomEvent<ProviderAccountsChangedDetail>).detail;
      if (detail?.queued) {
        return;
      }
      if (detail?.provider) {
        pickedInChatRef.current.delete(detail.provider);
      }
      void loadProviderModels();
    };
    window.addEventListener(PROVIDER_DEFAULT_MODEL_CHANGED_EVENT, reloadDefault);
    window.addEventListener(PROVIDER_MODELS_CHANGED_EVENT, reloadModels);
    window.addEventListener(PROVIDER_ACCOUNTS_CHANGED_EVENT, reloadOnAccountChange);
    return () => {
      window.removeEventListener(PROVIDER_DEFAULT_MODEL_CHANGED_EVENT, reloadDefault);
      window.removeEventListener(PROVIDER_MODELS_CHANGED_EVENT, reloadModels);
      window.removeEventListener(PROVIDER_ACCOUNTS_CHANGED_EVENT, reloadOnAccountChange);
    };
  }, [loadProviderModels]);

  useEffect(() => {
    let cancelled = false;

    const loadCapabilities = async () => {
      try {
        const response = await api.providers.capabilities();
        const body = (await response.json()) as ProviderCapabilitiesApiResponse;
        if (cancelled || !body.success || !Array.isArray(body.data?.providers)) {
          return;
        }

        const byProvider: Partial<Record<LLMProvider, ProviderCapabilities>> = {};
        for (const capabilities of body.data.providers) {
          byProvider[capabilities.provider] = capabilities;
        }
        setProviderCapabilities(byProvider);
      } catch (error) {
        console.error('Error loading provider capabilities:', error);
      }
    };

    void loadCapabilities();
    return () => {
      cancelled = true;
    };
  }, []);

  const getPermissionModesForProvider = useCallback((targetProvider: LLMProvider): PermissionMode[] => {
    const capabilityModes = providerCapabilities?.[targetProvider]?.permissionModes;
    if (capabilityModes && capabilityModes.length > 0) {
      return capabilityModes as PermissionMode[];
    }
    return FALLBACK_PERMISSION_MODES[targetProvider] ?? ['default'];
  }, [providerCapabilities]);

  const getDefaultPermissionModeForProvider = useCallback((targetProvider: LLMProvider): PermissionMode => {
    const modes = getPermissionModesForProvider(targetProvider);
    const capabilityDefault = providerCapabilities?.[targetProvider]?.defaultPermissionMode as PermissionMode | undefined;
    if (capabilityDefault && modes.includes(capabilityDefault)) {
      return capabilityDefault;
    }
    return modes[0] ?? 'default';
  }, [getPermissionModesForProvider, providerCapabilities]);

  const getSupportsEffortForProvider = useCallback((targetProvider: LLMProvider): boolean => {
    const capabilitySupport = providerCapabilities?.[targetProvider]?.supportsEffort;
    if (typeof capabilitySupport === 'boolean') {
      return capabilitySupport;
    }
    return Boolean(FALLBACK_PROVIDER_EFFORT_VALUES[targetProvider]?.length);
  }, [providerCapabilities]);

  const pickChatOrDefault = (
    pickedInChat: boolean,
    current: string,
    def: ProviderModelsDefinition,
  ): string => {
    if (pickedInChat && current && def.OPTIONS.some((o) => o.value === current)) {
      return current;
    }
    return def.DEFAULT;
  };

  const getModelOption = useCallback((
    targetProvider: LLMProvider,
    model: string,
  ): ProviderModelOption | null => {
    const definition = providerModelCatalog[targetProvider];
    if (!definition) {
      return null;
    }

    return definition.OPTIONS.find((option) => option.value === model) ?? null;
  }, [providerModelCatalog]);

  const getEffortOptionsForModel = useCallback((
    targetProvider: LLMProvider,
    model: string,
  ): NonNullable<ProviderModelOption['effort']>['values'] => {
    if (!getSupportsEffortForProvider(targetProvider)) {
      return [];
    }

    const option = getModelOption(targetProvider, model);
    if (option) {
      return option.effort?.values ?? [];
    }

    return toProviderEffortOptions(FALLBACK_PROVIDER_EFFORT_VALUES[targetProvider] ?? []);
  }, [getModelOption, getSupportsEffortForProvider]);

  const getAllowedEffortValues = useCallback((
    targetProvider: LLMProvider,
    model: string,
  ): string[] => (
    getEffortOptionsForModel(targetProvider, model).map((value) => value.value)
  ), [getEffortOptionsForModel]);

  const reconcileStoredEffort = useCallback((
    targetProvider: LLMProvider,
    model: string,
    currentEffort: string,
  ): string => {
    const allowedValues = getAllowedEffortValues(targetProvider, model);
    if (allowedValues.length === 0) {
      return DEFAULT_EFFORT_VALUE;
    }

    if (currentEffort === DEFAULT_EFFORT_VALUE || !currentEffort) {
      return DEFAULT_EFFORT_VALUE;
    }

    if (allowedValues.includes(currentEffort)) {
      return currentEffort;
    }

    return DEFAULT_EFFORT_VALUE;
  }, [getAllowedEffortValues]);

  // One reconciliation pass over every provider, mirroring the effort effect
  // below. This was four copy-pasted eleven-line effects, one per provider.
  useEffect(() => {
    const reconciledModels: Partial<Record<LLMProvider, string>> = {};

    for (const targetProvider of PROVIDERS) {
      const catalog = providerModelCatalog[targetProvider];
      if (!catalog) {
        continue;
      }

      const currentModel = providerModels[targetProvider];
      const nextModel = pickChatOrDefault(
        pickedInChatRef.current.has(targetProvider),
        currentModel,
        catalog,
      );

      if (nextModel !== currentModel) {
        reconciledModels[targetProvider] = nextModel;
      }
    }

    if (Object.keys(reconciledModels).length > 0) {
      setProviderModels((previous) => ({ ...previous, ...reconciledModels }));
    }
  }, [providerModelCatalog, providerModels]);

  useEffect(() => {
    const nextEfforts: Partial<Record<LLMProvider, string>> = {};
    let hasUpdates = false;

    for (const targetProvider of PROVIDERS) {
      const currentEffort = providerEfforts[targetProvider] ?? DEFAULT_EFFORT_VALUE;
      const nextEffort = reconcileStoredEffort(targetProvider, providerModels[targetProvider], currentEffort);
      if (nextEffort === currentEffort) {
        continue;
      }

      nextEfforts[targetProvider] = nextEffort;
      writeEffortDefault(targetProvider, nextEffort);
      hasUpdates = true;
    }

    if (hasUpdates) {
      setProviderEfforts((previous) => ({ ...previous, ...nextEfforts }));
    }
  }, [providerEfforts, providerModels, reconcileStoredEffort]);

  useEffect(() => {
    const validModes = getPermissionModesForProvider(provider);
    const sessionSavedMode = selectedSession?.id
      ? (localStorage.getItem(`permissionMode-${selectedSession.id}`) as PermissionMode | null)
      : null;
    // Fall back to the last mode picked for this provider: a brand-new chat
    // only receives its session id after the first send, so without this the
    // mode chosen beforehand would snap back to the default as soon as the
    // session id appears.
    const providerSavedMode = readPermissionModeDefault(provider) as PermissionMode | null;
    const savedMode = [sessionSavedMode, providerSavedMode].find(
      (mode): mode is PermissionMode => Boolean(mode && validModes.includes(mode)),
    );
    setPermissionMode(savedMode ?? getDefaultPermissionModeForProvider(provider));
  }, [selectedSession?.id, provider, getDefaultPermissionModeForProvider, getPermissionModesForProvider]);

  useEffect(() => {
    if (!selectedSession?.__provider || selectedSession.__provider === provider) {
      return;
    }

    setProviderState(selectedSession.__provider);
    writeSelectedProvider(selectedSession.__provider);
  }, [provider, selectedSession]);

  // Permission prompts belong to a session, not to the transient provider
  // selection that is synchronized after navigation.
  useEffect(() => {
    setPendingPermissionRequests((previous) =>
      previous.filter((request) => !request.sessionId || request.sessionId === selectedSession?.id),
    );
  }, [selectedSession?.id]);

  const selectPermissionMode = useCallback((nextMode: PermissionMode) => {
    setPermissionMode(nextMode);

    // Persist per provider as well as per session (`writePermissionModeDefault`
    // skips `'plan'` so plan mode remains scoped to this conversation only).
    writePermissionModeDefault(provider, nextMode);
    if (selectedSession?.id) {
      localStorage.setItem(`permissionMode-${selectedSession.id}`, nextMode);
    }
  }, [provider, selectedSession?.id]);

  const cyclePermissionMode = useCallback(() => {
    const modes = getPermissionModesForProvider(provider);

    const currentIndex = modes.indexOf(permissionMode);
    const nextIndex = (currentIndex + 1) % modes.length;
    selectPermissionMode(modes[nextIndex]);
  }, [permissionMode, provider, getPermissionModesForProvider, selectPermissionMode]);

  const availablePermissionModes = useMemo(
    () => getPermissionModesForProvider(provider),
    [getPermissionModesForProvider, provider],
  );

  /**
   * Both default to false until the matrix loads, so an affordance is never
   * offered and then withdrawn — and never offered at all for a provider whose
   * runtime would reject it.
   */
  const supportsMessageEditing = Boolean(providerCapabilities?.[provider]?.supportsMessageEditing);
  const supportsSessionForking = Boolean(providerCapabilities?.[provider]?.supportsSessionForking);

  const resolvePermissionModeForProvider = useCallback((
    targetProvider: LLMProvider,
    requestedMode: PermissionMode | string,
  ): PermissionMode => {
    const validModes = getPermissionModesForProvider(targetProvider);
    return validModes.includes(requestedMode as PermissionMode)
      ? requestedMode as PermissionMode
      : getDefaultPermissionModeForProvider(targetProvider);
  }, [getDefaultPermissionModeForProvider, getPermissionModesForProvider]);

  /** A new chat holds the speed / Fast mode choice until its first send creates the session row. */
  const [draftSpeed, setDraftSpeed] = useState<{ model: string; speed: CodexSpeed }>();
  const [draftClaudeFast, setDraftClaudeFast] = useState<{ model: string; fast: boolean }>();
  const [sessionSelection, setSessionSelection] = useState<SessionProviderSelection | null>(null);
  const selectedSessionId = selectedSession?.id?.trim() || null;
  const selectedSessionProvider = selectedSession?.__provider ?? provider;
  const selectedSessionKey = selectedSessionId
    ? getSessionSelectionKey(selectedSessionProvider, selectedSessionId)
    : null;
  const selectedSessionKeyRef = useRef<string | null>(selectedSessionKey);
  selectedSessionKeyRef.current = selectedSessionKey;

  // Opening a new chat goes back to the default from Settings: a model picked
  // before the chat had an id applied to that chat, and is recorded on its
  // session row as soon as the first message creates one.
  useEffect(() => {
    if (selectedSessionId) {
      return;
    }

    pickedInChatRef.current.clear();
    setProviderModels((previous) => {
      const next = { ...previous };
      let changed = false;
      for (const targetProvider of PROVIDERS) {
        const catalogDefault = providerModelCatalog[targetProvider]?.DEFAULT;
        if (catalogDefault && next[targetProvider] !== catalogDefault) {
          next[targetProvider] = catalogDefault;
          changed = true;
        }
      }
      return changed ? next : previous;
    });
    // providerModels is read through the updater so a pick made in this chat
    // does not re-run the reset.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSessionId, providerModelCatalog]);

  // naru (2026-11-29): a new chat starts on the AI chosen in Settings, not on
  // whichever chat was open last. Opening a Gemini chat used to leave every
  // later new chat on Gemini, because both read one "last provider" value.
  useEffect(() => {
    if (selectedSessionId) {
      return undefined;
    }

    providerPickedRef.current = false;
    let applied: LLMProvider | null = null;
    const applyNewChatProvider = () => {
      const next = readNewChatProvider();
      // Reacts only to the setting itself, not to every other preference change.
      if (providerPickedRef.current || next === applied) {
        return;
      }
      applied = next;
      setProviderState(next);
      writeSelectedProvider(next);
    };
    applyNewChatProvider();
    return subscribeToUserPreferences(applyNewChatProvider);
  }, [selectedSessionId]);

  const activeSessionSelection = sessionSelection
    && selectedSessionId
    && sessionSelection.sessionId === selectedSessionId
    && sessionSelection.provider === selectedSessionProvider
    ? sessionSelection
    : null;
  const sessionModel = activeSessionSelection?.model ?? null;

  useEffect(() => {
    const requestId = sessionSelectionLoadRequestIdRef.current + 1;
    sessionSelectionLoadRequestIdRef.current = requestId;

    if (!selectedSessionId) {
      setSessionSelection(null);
      return;
    }

    let cancelled = false;
    const targetProvider = selectedSessionProvider;
    const targetSessionKey = getSessionSelectionKey(targetProvider, selectedSessionId);

    const loadSessionSelection = async () => {
      try {
        const response = await api.providers.sessionActiveModel(targetProvider, selectedSessionId);
        const body = (await response.json()) as SessionSelectionApiResponse;
        if (
          cancelled
          || sessionSelectionLoadRequestIdRef.current !== requestId
          || selectedSessionKeyRef.current !== targetSessionKey
        ) {
          return;
        }

        const resolvedModel = body.data?.model?.trim();
        const resolvedEffort = body.data?.effort?.trim() || null;
        setSessionSelection({
          provider: targetProvider,
          sessionId: selectedSessionId,
          model: body.success && resolvedModel && body.data?.source !== 'default' ? resolvedModel : null,
          effort: body.success ? resolvedEffort : null,
          codexSpeed: body.success ? body.data?.codexSpeed : undefined,
          claudeFast: body.success ? body.data?.claudeFast : undefined,
        });
      } catch (error) {
        if (
          !cancelled
          && sessionSelectionLoadRequestIdRef.current === requestId
          && selectedSessionKeyRef.current === targetSessionKey
        ) {
          console.error('Error loading the session model and reasoning effort:', error);
          setSessionSelection({
            provider: targetProvider,
            sessionId: selectedSessionId,
            model: null,
            effort: null,
          });
        }
      }
    };

    void loadSessionSelection();
    return () => {
      cancelled = true;
    };
  }, [selectedSessionId, selectedSessionProvider]);

  /**
   * Applies a model choice.
   *
   * The pick always becomes the per-provider default so the next new chat
   * inherits it, and — when a session is open — is also recorded against that
   * session so reopening it later restores this model.
   */
  const selectProviderModel = useCallback(async (
    targetProvider: LLMProvider,
    model: string,
    sessionId?: string | null,
    speed?: CodexSpeed,
    claudeFast?: boolean,
  ) => {
    const isSpeedOnlyChange = Boolean(speed) || typeof claudeFast === 'boolean';
    if (!isSpeedOnlyChange) setStoredProviderModel(targetProvider, model);

    const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (!normalizedSessionId) {
      if (speed) setDraftSpeed({ model, speed });
      if (typeof claudeFast === 'boolean') setDraftClaudeFast({ model, fast: claudeFast });
      return { scope: 'default' as const, model };
    }

    // A pending GET represents the state before this click and must not win
    // if it resolves after the mutation.
    sessionSelectionLoadRequestIdRef.current += 1;
    const mutationId = sessionModelMutationIdRef.current + 1;
    sessionModelMutationIdRef.current = mutationId;
    const targetSessionKey = getSessionSelectionKey(targetProvider, normalizedSessionId);

    // If the user sends immediately after choosing a speed, use the new speed even
    // while the computer running the session is still acknowledging this request.
    const previousSpeed = activeSessionSelection?.codexSpeed;
    const previousClaudeFast = activeSessionSelection?.claudeFast;
    if (speed) {
      setSessionSelection((current) => current?.sessionId === normalizedSessionId
        ? { ...current, codexSpeed: speed } : current);
    }
    if (typeof claudeFast === 'boolean') {
      setSessionSelection((current) => current?.sessionId === normalizedSessionId
        ? { ...current, claudeFast } : current);
    }
    let body: SessionSelectionApiResponse;
    try {
      const response = await api.providers.setSessionActiveModel(targetProvider, normalizedSessionId, model, speed, claudeFast);
      body = (await response.json()) as SessionSelectionApiResponse;
      if (!response.ok || !body.success) {
        throw new Error('Unable to change the active model for this session.');
      }
    } catch (error) {
      if (isSpeedOnlyChange && sessionModelMutationIdRef.current === mutationId && selectedSessionKeyRef.current === targetSessionKey) {
        setSessionSelection((current) => current?.sessionId === normalizedSessionId
          ? {
            ...current,
            ...(speed ? { codexSpeed: previousSpeed } : {}),
            ...(typeof claudeFast === 'boolean' ? { claudeFast: previousClaudeFast } : {}),
          }
          : current);
      }
      throw error;
    }

    const storedModel = body.data?.model?.trim() || model;
    if (
      sessionModelMutationIdRef.current === mutationId
      && selectedSessionKeyRef.current === targetSessionKey
    ) {
      setSessionSelection((current) => ({
        provider: targetProvider,
        sessionId: normalizedSessionId,
        model: storedModel,
        codexSpeed: body.data?.codexSpeed ?? speed,
        claudeFast: typeof body.data?.claudeFast === 'boolean' ? body.data.claudeFast : claudeFast,
        effort: current?.provider === targetProvider && current.sessionId === normalizedSessionId
          ? current.effort
          : body.data?.effort?.trim() || null,
      }));
    }
    return { scope: 'session' as const, model: storedModel };
  }, [activeSessionSelection?.claudeFast, activeSessionSelection?.codexSpeed, setStoredProviderModel]);

  /**
   * Applies an effort choice optimistically and persists it for the open
   * session. Mutation counters keep slower earlier requests from overwriting
   * the latest click.
   */
  const selectProviderEffort = useCallback(async (
    targetProvider: LLMProvider,
    effort: string,
    sessionId?: string | null,
  ) => {
    setStoredProviderEffort(targetProvider, effort);

    const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (!normalizedSessionId) {
      return { scope: 'default' as const, effort };
    }

    sessionSelectionLoadRequestIdRef.current += 1;
    const mutationId = sessionEffortMutationIdRef.current + 1;
    sessionEffortMutationIdRef.current = mutationId;
    const targetSessionKey = getSessionSelectionKey(targetProvider, normalizedSessionId);
    const previousSelection = sessionSelection?.provider === targetProvider
      && sessionSelection.sessionId === normalizedSessionId
      ? sessionSelection
      : null;

    setSessionSelection({
      provider: targetProvider,
      sessionId: normalizedSessionId,
      model: previousSelection?.model ?? null,
      codexSpeed: previousSelection?.codexSpeed,
      claudeFast: previousSelection?.claudeFast,
      effort,
    });

    try {
      const response = await api.providers.setSessionActiveEffort(
        targetProvider,
        normalizedSessionId,
        effort,
      );
      const body = (await response.json()) as SessionSelectionApiResponse;
      if (!response.ok || !body.success) {
        throw new Error('Unable to change the reasoning effort for this session.');
      }

      const storedEffort = body.data?.effort?.trim() || effort;
      if (
        sessionEffortMutationIdRef.current === mutationId
        && selectedSessionKeyRef.current === targetSessionKey
      ) {
        setSessionSelection((current) => ({
          provider: targetProvider,
          sessionId: normalizedSessionId,
          model: current?.provider === targetProvider && current.sessionId === normalizedSessionId
            ? current.model
            : previousSelection?.model ?? null,
          codexSpeed: current?.sessionId === normalizedSessionId ? current.codexSpeed : previousSelection?.codexSpeed,
          claudeFast: current?.sessionId === normalizedSessionId ? current.claudeFast : previousSelection?.claudeFast,
          effort: storedEffort,
        }));
      }

      return { scope: 'session' as const, effort: storedEffort };
    } catch (error) {
      if (
        sessionEffortMutationIdRef.current === mutationId
        && selectedSessionKeyRef.current === targetSessionKey
      ) {
        setSessionSelection((current) => (
          current?.provider === targetProvider
          && current.sessionId === normalizedSessionId
          && current.effort === effort
            ? previousSelection
            : current
        ));
      }
      throw error;
    }
  }, [sessionSelection, setStoredProviderEffort]);

  // The open session's model wins over the per-provider default, so switching
  // sessions shows (and sends) what each session actually runs with.
  const currentProviderModel = sessionModel ?? providerModels[provider];
  useEffect(() => {
    setDraftSpeed(undefined);
    setDraftClaudeFast(undefined);
  }, [selectedSessionId, selectedProject?.fullPath, newSessionTrigger, provider, currentProviderModel]);
  /**
   * naru: the model a send carries, or undefined while the screen does not know
   * it yet — before the catalog (which holds the Settings default) has loaded,
   * or before the open chat's recorded model has been read. Sending the
   * placeholder then recorded `default` on new chats (the quick ask sends the
   * moment it opens) and could overwrite an open chat's own model; without a
   * model the server uses the chat's recorded model or the Settings default.
   */
  const sendProviderModel = (() => {
    if (selectedSessionId) {
      return activeSessionSelection ? currentProviderModel : undefined;
    }
    return pickedInChatRef.current.has(provider) || providerModelCatalog[provider]
      ? currentProviderModel
      : undefined;
  })();
  const currentProviderEffortOptions = useMemo(() => {
    return getEffortOptionsForModel(provider, currentProviderModel);
  }, [currentProviderModel, getEffortOptionsForModel, provider]);
  const currentProviderEffort = useMemo(() => {
    return reconcileStoredEffort(
      provider,
      currentProviderModel,
      activeSessionSelection?.effort
        ?? providerEfforts[provider]
        ?? DEFAULT_EFFORT_VALUE,
    );
  }, [activeSessionSelection?.effort, currentProviderModel, provider, providerEfforts, reconcileStoredEffort]);
  const currentProviderModelOptions = useMemo(
    () => providerModelCatalog[provider]?.OPTIONS ?? [],
    [provider, providerModelCatalog],
  );

  const speedOptions = provider === 'codex'
    ? currentProviderModelOptions.find((option) => option.value === currentProviderModel)?.codexSpeed
    : undefined;
  const requestedSpeed = selectedSessionId ? activeSessionSelection?.codexSpeed
    : draftSpeed?.model === currentProviderModel ? draftSpeed.speed : undefined;
  const currentCodexSpeed = provider === 'codex' && sendProviderModel
    ? resolveCodexSpeed(requestedSpeed, speedOptions) : undefined;

  const claudeFastOptions = provider === 'claude'
    ? currentProviderModelOptions.find((option) => option.value === currentProviderModel)?.claudeFast
    : undefined;
  const requestedClaudeFast = selectedSessionId ? activeSessionSelection?.claudeFast
    : draftClaudeFast?.model === currentProviderModel ? draftClaudeFast.fast : undefined;
  const currentClaudeFast = provider === 'claude' && sendProviderModel
    ? resolveClaudeFast(requestedClaudeFast, claudeFastOptions) : undefined;

  const applyProviderCatalog = useCallback((
    targetProvider: LLMProvider,
    models: ProviderModelsDefinition,
  ) => {
    setProviderModelCatalog((previous) => ({
      ...previous,
      [targetProvider]: models,
    }));
  }, []);

  const readModelMutationResponse = useCallback(async (
    response: Response,
  ): Promise<Required<Pick<NonNullable<ProviderModelMutationApiResponse['data']>, 'model' | 'models'>>> => {
    const body = (await response.json()) as ProviderModelMutationApiResponse;
    if (!response.ok || !body.success || !body.data?.model || !body.data.models) {
      throw new Error(body.error?.message || 'Unable to save this model.');
    }

    return {
      model: body.data.model,
      models: body.data.models,
    };
  }, []);

  const createCustomModel = useCallback(async (
    targetProvider: LLMProvider,
    input: CustomProviderModelInput,
  ) => {
    const response = await api.providers.createModel(targetProvider, input);
    const result = await readModelMutationResponse(response);
    applyProviderCatalog(targetProvider, result.models);
  }, [applyProviderCatalog, readModelMutationResponse]);

  const updateCustomModel = useCallback(async (
    targetProvider: LLMProvider,
    existing: ProviderModelOption,
    input: CustomProviderModelInput,
  ) => {
    if (!existing.recordId) {
      throw new Error('This model cannot be edited.');
    }

    const response = await api.providers.updateModel(targetProvider, existing.recordId, input);
    const result = await readModelMutationResponse(response);
    applyProviderCatalog(targetProvider, result.models);

    if (providerModels[targetProvider] === existing.value) {
      setStoredProviderModel(targetProvider, result.model.value);
    }
    if (provider === targetProvider && sessionModel === existing.value) {
      setSessionSelection((current) => current ? {
        ...current,
        model: result.model.value,
      } : current);
    }
  }, [
    applyProviderCatalog,
    provider,
    providerModels,
    readModelMutationResponse,
    sessionModel,
    setStoredProviderModel,
  ]);

  const removeCustomModel = useCallback(async (
    targetProvider: LLMProvider,
    existing: ProviderModelOption,
  ) => {
    if (!existing.recordId) {
      throw new Error('This model cannot be deleted.');
    }

    const response = await api.providers.deleteModel(targetProvider, existing.recordId);
    const result = await readModelMutationResponse(response);
    applyProviderCatalog(targetProvider, result.models);

    if (providerModels[targetProvider] === existing.value) {
      setStoredProviderModel(targetProvider, result.models.DEFAULT);
    }
    if (provider === targetProvider && sessionModel === existing.value) {
      setSessionSelection((current) => current ? {
        ...current,
        model: result.models.DEFAULT,
      } : current);
    }
  }, [
    applyProviderCatalog,
    provider,
    providerModels,
    readModelMutationResponse,
    sessionModel,
    setStoredProviderModel,
  ]);

  /**
   * Applies the server's catalog for the new flag. A remembered per-provider
   * model that the catalog no longer lists is moved to its `DEFAULT` by the
   * reconciliation effect above; an open session keeps its recorded model.
   */
  const setCustomModelsOnly = useCallback(async (
    targetProvider: LLMProvider,
    enabled: boolean,
  ) => {
    const response = await api.providers.setCustomModelsOnly(targetProvider, enabled);
    const body = (await response.json()) as ProviderModelMutationApiResponse;
    if (!response.ok || !body.success || !body.data?.models) {
      throw new Error(body.error?.message || 'Unable to change this setting.');
    }

    applyProviderCatalog(targetProvider, body.data.models);
  }, [applyProviderCatalog]);

  const providerModelActions = useMemo<ProviderModelActions>(() => ({
    create: createCustomModel,
    update: updateCustomModel,
    remove: removeCustomModel,
    setCustomModelsOnly,
  }), [createCustomModel, removeCustomModel, setCustomModelsOnly, updateCustomModel]);

  return {
    provider,
    setProvider,
    providerModels,
    setStoredProviderModel,
    currentProviderEffort,
    currentCodexSpeed,
    currentClaudeFast,
    currentProviderEffortOptions,
    currentProviderModel,
    sendProviderModel,
    currentProviderModelOptions,
    permissionMode,
    pendingPermissionRequests,
    setPendingPermissionRequests,
    availablePermissionModes,
    selectPermissionMode,
    cyclePermissionMode,
    providerModelCatalog,
    providerModelsLoading,
    providerModelActions,
    selectProviderModel,
    selectProviderEffort,
    resolvePermissionModeForProvider,
    supportsMessageEditing,
    supportsSessionForking,
  };
}
