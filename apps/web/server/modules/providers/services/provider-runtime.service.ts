import { naruKitBridge } from '@/modules/naru-kit/naru-kit.bridge.js';
import { naruTurns } from '@/modules/naru-turn/index.js';
import { isManagedProviderId, providerAccountsService } from '@/modules/provider-accounts/index.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import { providerModelsService } from '@/modules/providers/services/provider-models.service.js';
import { sessionsService } from '@/modules/providers/services/sessions.service.js';
import type { IProvider } from '@/shared/interfaces.js';
import { createNormalizedMessage } from '@/shared/utils.js';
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
  turns: naruTurns,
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
    rotationState?: { swaps: number; tried: Set<string> },
  ): ProviderRuntimeContext => ({
    resolveProviderSessionId: dependencies.resolveProviderSessionId,
    resolveResumeModel: (sessionId, requestedModel) =>
      dependencies.resolveResumeModel(provider.id, sessionId, requestedModel),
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
          });
          if (decision.rotated) {
            rotationState.swaps += 1;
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

  const run = async (
    providerName: LLMProvider,
    command: string,
    options: AnyRecord,
    writer: ProviderRuntimeWriter,
  ): Promise<unknown> => {
    const provider = dependencies.resolveProvider(providerName);
    const managed = isManagedProviderId(providerName);
    const rotationState = managed ? { swaps: 0, tried: new Set<string>() } : undefined;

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
        }
        if (prep.switched && prep.toAlias && prep.reason && prep.reason !== 'requested') {
          const reasonLabel = prep.reason === 'cooldown_wall'
            ? '이전 계정 한도 쿨다운 중'
            : prep.reason === 'threshold'
              ? '이전 계정 잔여 한도 임계치 도달'
              : prep.reason === 'new_session_rotate'
                ? '새 세션 로테이션'
                : '계정 로테이션';
          writer?.send(createNormalizedMessage({
            kind: 'status',
            text: `${reasonLabel} → ${prep.toAlias} 계정으로 전환해 실행합니다.`,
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
        context: createRuntimeContext(provider, rotationState),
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
      return (await runtime.continueHeld?.(sessionId, command, options)) ?? null;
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
          if (entry.tasks.length > 0) ids.add(entry.sessionId);
        }
      }
      return [...ids];
    },

    hasBackgroundWork(sessionId: string): boolean {
      return dependencies.listProviders().some((provider) =>
        (provider.runtime.listBackgroundWork?.() ?? []).some((entry) => entry.sessionId === sessionId));
    },

    resolveToolApproval(requestId: string, decision: ProviderPermissionDecision): void {
      for (const provider of dependencies.listProviders()) {
        provider.runtime.permissions?.resolve(requestId, decision);
      }
      // naru-kit: a naru tool a Codex or Gemini run called is waiting on the same card.
      naruKitBridge.permissions.resolve(requestId, decision);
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
