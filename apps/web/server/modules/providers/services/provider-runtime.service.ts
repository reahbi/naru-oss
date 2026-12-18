import { naruKitBridge } from '@/modules/naru-kit/naru-kit.bridge.js';
import { naruTurns } from '@/modules/naru-turn/index.js';
import { isManagedProviderId, providerAccountsService } from '@/modules/provider-accounts/index.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import { providerModelsService } from '@/modules/providers/services/provider-models.service.js';
import { sessionsService } from '@/modules/providers/services/sessions.service.js';
import { resolveOwnerLanguage } from '@/modules/user/user-language.js';
import { tr } from '@/shared/i18n/index.js';
import type { IProvider } from '@/shared/interfaces.js';
import { createNormalizedMessage } from '@/shared/utils.js';
import { workTasks } from '@/shared/watch-tasks.js';
import type {
  AnyRecord,
  BackgroundTaskSummary,
  LLMProvider,
  ProviderPermissionDecision,
  ProviderRunFunction,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
} from '@/shared/types.js';

type ProviderRuntimeServiceDependencies = {
  listProviders(): IProvider[];
  resolveProvider(provider: string): IProvider;
  resolveProviderSessionId(sessionId: string | null | undefined): string | null;
  resolveResumeModel(
    provider: LLMProvider,
    sessionId: string | undefined,
    requestedModel?: string | null,
  ): Promise<string | undefined>;
  getProviderModels: typeof providerModelsService.getProviderModels;
  resolveTurnEffort: typeof providerModelsService.resolveTurnEffort;
  /** naru (docs/specs/naru-turn.md): the turn skeleton every run passes. */
  turns: Pick<typeof naruTurns, 'run' | 'markAborted' | 'freeze'>;
};

const defaultDependencies: ProviderRuntimeServiceDependencies = {
  listProviders: () => providerRegistry.listProviders(),
  resolveProvider: (provider) => providerRegistry.resolveProvider(provider),
  resolveProviderSessionId: (sessionId) => sessionsService.resolveProviderSessionId(sessionId),
  resolveResumeModel: (provider, sessionId, requestedModel) =>
    providerModelsService.resolveResumeModel(provider, sessionId, requestedModel),
  getProviderModels: (provider) => providerModelsService.getProviderModels(provider),
  resolveTurnEffort: (provider, model, requested) => providerModelsService.resolveTurnEffort(provider, model, requested),
  turns: naruTurns,
};

/** The model a run uses without it becoming the conversation's (`naruRunModelOnly` with `model`), else null. */
export function readRunModelOnly(options: AnyRecord | null | undefined): string | null {
  if (options?.naruRunModelOnly !== true || typeof options.model !== 'string') return null;
  const model = options.model.trim();
  return model || null;
}

/** True when a turn left the effort to its default (none sent, or the picker's "Default"). */
const asksForDefaultEffort = (options: AnyRecord | null | undefined): boolean => {
  const effort = typeof options?.effort === 'string' ? options.effort.trim() : '';
  return !effort || effort === 'default';
};

/**
 * Creates the application-facing provider runtime dispatcher.
 *
 * The provider registry owns each concrete runtime. This service supplies the
 * registry-backed model/session lookups at execution time so runtime adapters
 * never import services that resolve back through the registry.
 */
export function createProviderRuntimeService(
  dependencyOverrides: Partial<ProviderRuntimeServiceDependencies> = {},
) {
  const dependencies = { ...defaultDependencies, ...dependencyOverrides };

  const createRuntimeContext = (
    provider: IProvider,
    rotationState?: { swaps: number; tried: Set<string>; ranOn: string | null },
    runModelOnly: string | null = null,
  ): ProviderRuntimeContext => ({
    resolveProviderSessionId: dependencies.resolveProviderSessionId,
    // naru (2026-12-10, scheduled-messages/schedule-models.ts): a schedule's model for this run only wins over
    // the model the conversation is on, which stays recorded as it was.
    resolveResumeModel: (sessionId, requestedModel) => (runModelOnly
      ? Promise.resolve(runModelOnly)
      : dependencies.resolveResumeModel(provider.id, sessionId, requestedModel)),
    getProviderModels: async () => dependencies.getProviderModels(provider.id),
    normalizeMessage: (raw, sessionId) => provider.sessions.normalizeMessage(raw, sessionId),
    async isProviderInstalled() {
      try {
        return (await provider.auth.getStatus()).installed;
      } catch {
        // Preserve the runtime's original error when installation probing fails.
        return true;
      }
    },
    ...(isManagedProviderId(provider.id) && rotationState
      ? {
        tryRotateOnLimit: async ({ model, resetsAtMs, limitWindow }) => {
          const decision = await providerAccountsService.rotateAfterLimit({
            provider: provider.id as 'gemini' | 'claude',
            model: model ?? null,
            resetsAtMs: resetsAtMs ?? null,
            limitWindow: limitWindow ?? null,
            swapsSoFar: rotationState.swaps,
            triedAccountIds: rotationState.tried,
            fromAccountId: rotationState.ranOn,
          });
          if (decision.rotated) {
            rotationState.swaps += 1;
            rotationState.ranOn = decision.toAccountId;
            if (decision.fromAccountId) rotationState.tried.add(decision.fromAccountId);
            rotationState.tried.add(decision.toAccountId);
            return {
              rotated: true,
              fromAlias: decision.fromAlias,
              toAlias: decision.toAlias,
              toAccountId: decision.toAccountId,
              cooldownUntil: decision.cooldownUntil,
            };
          }
          return {
            rotated: false,
            soonestReset: decision.soonestReset,
          };
        },
      }
      : {}),
  });

  const resolveDefaultEffortIfNeeded = async (
    providerName: LLMProvider,
    requestedOptions: AnyRecord,
  ): Promise<AnyRecord> => {
    if (!asksForDefaultEffort(requestedOptions)) {
      return requestedOptions;
    }
    try {
      const sessionId = typeof requestedOptions?.sessionId === 'string' ? requestedOptions.sessionId : undefined;
      const requestedModel = typeof requestedOptions?.model === 'string' ? requestedOptions.model : null;
      const model = readRunModelOnly(requestedOptions)
        ?? await dependencies.resolveResumeModel(providerName, sessionId, requestedModel)
        ?? (await dependencies.getProviderModels(providerName)).DEFAULT;
      const chosen = await dependencies.resolveTurnEffort(providerName, model, requestedOptions?.effort);
      if (chosen) {
        return { ...requestedOptions, effort: chosen };
      }
    } catch (error) {
      console.warn(`[provider-runtime] default effort lookup failed for ${providerName}:`, error instanceof Error ? error.message : error);
    }
    return requestedOptions;
  };

  const run = async (
    providerName: LLMProvider,
    command: string,
    requestedOptions: AnyRecord,
    writer: ProviderRuntimeWriter,
  ): Promise<unknown> => {
    const provider = dependencies.resolveProvider(providerName);
    const managed = isManagedProviderId(providerName);

    // naru (2026-12-11): a turn on "Default" effort runs at the level picked in
    // Settings for its model, so chats, schedules and hand-offs all follow it.
    // The conversation's own record stays "Default".
    const options = await resolveDefaultEffortIfNeeded(providerName, requestedOptions);
    const rotationState = managed ? { swaps: 0, tried: new Set<string>(), ranOn: null as string | null } : undefined;

    if (managed) {
      const requestedAccountId = typeof options?.naruTargetAccountId === 'string' && options.naruTargetAccountId.trim()
        ? options.naruTargetAccountId.trim()
        : (typeof options?.accountId === 'string' && options.accountId.trim() ? options.accountId.trim() : null);
      const existingProviderSessionId = dependencies.resolveProviderSessionId(
        typeof options?.sessionId === 'string' ? options.sessionId : null,
      );
      const isNewSession = !existingProviderSessionId;
      const model = typeof options?.model === 'string' ? options.model : null;

      try {
        const prep = await providerAccountsService.prepareAccountForTurn({
          provider: providerName,
          model,
          isNewSession,
          requestedAccountId,
        });
        if (prep.accountId && rotationState) {
          rotationState.tried.add(prep.accountId);
          rotationState.ranOn = prep.accountId;
        }
        if (prep.switched && prep.toAlias && prep.reason && prep.reason !== 'requested') {
          const reasonKey = prep.reason === 'cooldown_wall'
            ? 'accounts.switched.cooldown'
            : prep.reason === 'threshold'
              ? 'accounts.switched.threshold'
              : prep.reason === 'new_session_rotate'
                ? 'accounts.switched.newSession'
                : 'accounts.switched.rotate';
          writer?.send(createNormalizedMessage({
            kind: 'status',
            text: tr(resolveOwnerLanguage(), reasonKey, { to: prep.toAlias }),
            sessionId: typeof options?.sessionId === 'string' ? options.sessionId : null,
            provider: providerName,
          }));
        }
      } catch (error) {
        console.warn(`[provider-accounts] pre-turn preparation failed for ${providerName}:`, error instanceof Error ? error.message : error);
      }

      providerAccountsService.beginTurn(providerName);
    }

    try {
      return await dependencies.turns.run({
        provider: providerName,
        command,
        options,
        writer,
        context: createRuntimeContext(provider, rotationState, readRunModelOnly(options)),
        invoke: (turnWriter, turnContext) => provider.runtime.run(command, options, turnWriter, turnContext),
      });
    } finally {
      if (managed) {
        await providerAccountsService.endTurn(providerName).catch(() => null);
      }
    }
  };

  return {
    run,

    hasRuntime(providerName: string): boolean {
      try {
        return Boolean(dependencies.resolveProvider(providerName).runtime);
      } catch {
        return false;
      }
    },

    getRunner(provider: LLMProvider): ProviderRunFunction {
      return (command, options, writer) => run(provider, command, options, writer);
    },

    async abort(
      providerName: LLMProvider,
      sessionId: string,
      options?: { keepBackgroundWork?: boolean },
    ): Promise<boolean> {
      // The aborted `complete` goes straight to the run's writer, past the skeleton.
      dependencies.turns.markAborted(sessionId);
      return Boolean(await dependencies.resolveProvider(providerName).runtime.abort(sessionId, options));
    },

    async stopBackgroundTask(providerName: LLMProvider, sessionId: string, taskId: string): Promise<boolean> {
      // A runtime that never holds background work has no task to stop.
      const { runtime } = dependencies.resolveProvider(providerName);
      return Boolean(await runtime.stopBackgroundTask?.(sessionId, taskId));
    },

    async stopBackgroundWork(providerName: LLMProvider, sessionId: string): Promise<boolean> {
      const { runtime } = dependencies.resolveProvider(providerName);
      return Boolean(await runtime.stopBackgroundWork?.(sessionId));
    },

    /**
     * naru (naru-turn T2): the server is stopping. The skeleton stops recording
     * turn ends first (so the in-flight rows survive for the "이어서" after the
     * restart), then each runtime ends the processes it started.
     */
    shutdownRuns(): void {
      dependencies.turns.freeze();
      for (const provider of dependencies.listProviders()) {
        try {
          provider.runtime.stopAllForShutdown?.();
        } catch (error) {
          console.warn(`[naru-turn] ${provider.id} could not stop its runs:`, (error as Error)?.message || error);
        }
      }
    },

    canSteer(providerName: string): boolean {
      try {
        return typeof dependencies.resolveProvider(providerName).runtime.steer === 'function';
      } catch {
        return false;
      }
    },

    async steer(
      providerName: LLMProvider,
      sessionId: string,
      command: string,
      options: AnyRecord,
    ): Promise<{ uuid: string } | null> {
      const { runtime } = dependencies.resolveProvider(providerName);
      return (await runtime.steer?.(sessionId, command, options)) ?? null;
    },

    async continueHeld(
      providerName: LLMProvider,
      sessionId: string,
      command: string,
      options: AnyRecord,
    ): Promise<{ uuid: string } | null> {
      const { runtime } = dependencies.resolveProvider(providerName);
      if (!runtime.continueHeld) return null;
      const resolvedOptions = await resolveDefaultEffortIfNeeded(providerName, { ...options, sessionId });
      return (await runtime.continueHeld(sessionId, command, resolvedOptions)) ?? null;
    },

    async replaceTurn(
      providerName: LLMProvider,
      sessionId: string,
      command: string,
      options: AnyRecord,
    ): Promise<{ uuid: string } | null> {
      const { runtime } = dependencies.resolveProvider(providerName);
      return (await runtime.replaceTurn?.(sessionId, command, options)) ?? null;
    },

    listBackgroundTasks(sessionId: string): BackgroundTaskSummary[] {
      // Providers can share one runtime (and so one tracker); list each task once.
      const tasks = new Map<string, BackgroundTaskSummary>();
      for (const provider of dependencies.listProviders()) {
        for (const entry of provider.runtime.listBackgroundWork?.() ?? []) {
          if (entry.sessionId !== sessionId) continue;
          for (const task of entry.tasks) tasks.set(task.taskId, task);
        }
      }
      return [...tasks.values()];
    },

    /** naru (M14): app session ids whose turn ended but whose agents, workflows or commands still run. */
    listSessionsWithBackgroundWork(): string[] {
      const ids = new Set<string>();
      for (const provider of dependencies.listProviders()) {
        for (const entry of provider.runtime.listBackgroundWork?.() ?? []) {
          // naru (2026-12-16): a session only keeping a watch is finished.
          if (workTasks(entry.tasks).length > 0) ids.add(entry.sessionId);
        }
      }
      return [...ids];
    },

    hasBackgroundWork(sessionId: string): boolean {
      return dependencies.listProviders().some((provider) =>
        (provider.runtime.listBackgroundWork?.() ?? []).some((entry) => entry.sessionId === sessionId));
    },

    hasWarmHold(sessionId: string): boolean {
      return dependencies.listProviders().some((provider) => provider.runtime.hasWarmHold?.(sessionId) === true);
    },

    resolveToolApproval(requestId: string, decision: ProviderPermissionDecision): void {
      for (const provider of dependencies.listProviders()) {
        provider.runtime.permissions?.resolve(requestId, decision);
      }
      // naru-kit: a naru tool a Codex or Gemini run called is waiting on the same card.
      naruKitBridge.permissions.resolve(requestId, decision);
    },

    /**
     * codex-parity G4: every conversation waiting on the user — any AI's own approval or
     * question card, and a naru tool's. "내 차례", the secretary and the morning brief read this.
     */
    listSessionsAwaitingApproval(): string[] {
      return [...new Set([
        ...dependencies.listProviders().flatMap((provider) => provider.runtime.permissions?.listSessions?.() ?? []),
        ...naruKitBridge.permissions.listSessions(),
      ])];
    },

    getPendingApprovalsForSession(sessionId: string): unknown[] {
      return [
        ...dependencies.listProviders().flatMap((provider) => provider.runtime.permissions?.listPending(sessionId) ?? []),
        ...naruKitBridge.permissions.listPending(sessionId),
      ];
    },
  };
}

export const providerRuntimeService = createProviderRuntimeService();
