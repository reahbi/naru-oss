import { scheduledMessagesDb, sessionsDb } from '@/modules/database/index.js';
import { notifyResumeFailed, RESUME_FAILURE_TEXT } from '@/modules/naru-notify/index.js';
import { codexPlanUsage, geminiPlanUsage } from '@/modules/plan-usage/index.js';
import { isManagedProviderId, providerAccountsService } from '@/modules/provider-accounts/index.js';
import {
  buildResumeOptions,
  decideResume,
  readResumeAfterWeekly,
  readResumeAttempt,
  resumeContentFor,
} from '@/modules/rate-limit-resume/index.js';
import { runScheduleFallback } from '@/modules/scheduled-messages/schedule-fallback.js';
import { resolveUserLanguage } from '@/modules/user/user-language.js';
import type { LLMProvider } from '@/shared/types.js';

import type { TurnFeature } from '../naru-turn.types.js';

type UsageWindow = { resetsAt?: string | null; [key: string]: unknown } | null;
type UsageState = {
  available?: boolean;
  usage?: {
    fiveHour?: UsageWindow;
    weekly?: UsageWindow;
    models?: UsageWindow[];
    [key: string]: unknown;
  } | null;
  [key: string]: unknown;
} | null | undefined;

/**
 * The earliest reset still ahead in a plan-usage reading (naru, specs/gemini-agy.md
 * C-3: agy never says when its quota reopens, but naru reads it from `/usage`;
 * Codex's reading has the same shape). Null when nothing is known.
 */
export function nextQuotaResetMs(usageState: UsageState, now: number = Date.now()): number | null {
  if (!usageState?.available || !usageState.usage) {
    return null;
  }
  const windows = [
    usageState.usage.fiveHour,
    usageState.usage.weekly,
    ...(Array.isArray(usageState.usage.models) ? usageState.usage.models : []),
  ];
  const times = windows
    .map((window) => (window?.resetsAt ? Date.parse(window.resetsAt) : Number.NaN))
    .filter((value) => Number.isFinite(value) && value > now);
  return times.length > 0 ? Math.min(...times) : null;
}

/** Where a runtime whose limit stop names no time learns when its window reopens. */
export type LimitResetResolvers = Partial<Record<LLMProvider, () => Promise<number | null>>>;

const defaultResolvers: LimitResetResolvers = {
  gemini: async () => nextQuotaResetMs(await geminiPlanUsage.get({ waitMs: 12_000, waitForInFlight: true }).catch(() => null) as UsageState),
  codex: async () => nextQuotaResetMs(await codexPlanUsage.get({ waitMs: 4_000, waitForInFlight: true }).catch(() => null) as UsageState),
};

type ScheduleStore = Pick<typeof scheduledMessagesDb, 'create'>;

/**
 * naru (M2, docs/specs/naru-turn.md §4): a turn stopped by the plan limit is
 * resumed with "이어서" when the window reopens. One copy of the rule Claude and
 * Gemini each had: the weekly window only when Settings > About allows it, at
 * most two resumes in a row, and a notice when it cannot schedule.
 */
export function createLimitResumeFeature(
  providers: Iterable<LLMProvider>,
  dependencies: {
    resolvers?: LimitResetResolvers;
    schedules?: ScheduleStore;
    sessionExists?: (sessionId: string) => boolean;
    notifyFailed?: typeof notifyResumeFailed;
    resumeAfterWeekly?: () => boolean;
    scheduleFallback?: typeof runScheduleFallback;
  } = {},
): TurnFeature {
  const resolvers = dependencies.resolvers ?? defaultResolvers;
  const schedules = dependencies.schedules ?? scheduledMessagesDb;
  const sessionExists = dependencies.sessionExists ?? ((sessionId: string) => Boolean(sessionsDb.getSessionById(sessionId)));
  const notifyFailed = dependencies.notifyFailed ?? notifyResumeFailed;
  const resumeAfterWeekly = dependencies.resumeAfterWeekly ?? readResumeAfterWeekly;
  const scheduleFallback = dependencies.scheduleFallback ?? runScheduleFallback;
  return {
    id: 'limitResume',
    providers: new Set(providers),
    async onTurnSettled(ctx, _turn, info) {
      if (!info.limit?.stopped) return;
      let resetsAtMs = info.limit.resetsAtMs ?? await (resolvers[ctx.provider]?.() ?? Promise.resolve(null)).catch(() => null);
      let limitWindow = info.limit.window ?? null;
      let targetAccount: { id: string; alias?: string | null } | null = info.limit.targetAccountId
        ? { id: info.limit.targetAccountId, alias: info.limit.targetAccountAlias ?? null }
        : null;

      // Multi-account rotation / shortest-reset resolution for managed providers (Gemini & Claude).
      if (isManagedProviderId(ctx.provider)) {
        const poolView = providerAccountsService.getPoolView(ctx.provider);
        if (poolView.accounts.length >= 2) {
          const model = typeof ctx.runOptions.model === 'string' ? ctx.runOptions.model : null;
          // Claude holds its SDK child process with the old token in memory, so rotate now and
          // schedule an immediate 2s "이어서" turn which spawns a fresh SDK process on the new account.
          if (ctx.provider === 'claude' && !targetAccount) {
            const rotation = await providerAccountsService.rotateAfterLimit({
              provider: 'claude',
              model,
              resetsAtMs: resetsAtMs ?? null,
              limitWindow,
              swapsSoFar: readResumeAttempt(ctx.runOptions),
            }).catch(() => null);
            if (rotation?.rotated && ctx.userId !== null && sessionExists(ctx.appSessionId)) {
              const attempt = readResumeAttempt(ctx.runOptions) + 1;
              schedules.create({
                userId: ctx.userId,
                sessionId: ctx.appSessionId,
                // naru (2026-12-10): was the undefined `RESUME_CONTENT` (a ReferenceError: no resume after a rotation).
                content: resumeContentFor(resolveUserLanguage(ctx.userId)),
                options: buildResumeOptions(ctx.runOptions, attempt, undefined, limitWindow ?? 'five_hour', {
                  id: rotation.toAccountId,
                  alias: rotation.toAlias,
                }),
                scheduledFor: new Date(Date.now() + 2_000),
              });
              console.log('[naru-turn] claude plan limit hit; rotated account and scheduled immediate resume', {
                sessionId: ctx.appSessionId,
                from: rotation.fromAlias,
                to: rotation.toAlias,
                attempt,
              });
              return;
            }
            if (rotation && !rotation.rotated && rotation.soonestReset) {
              resetsAtMs = rotation.soonestReset.resetsAtMs;
              limitWindow = rotation.soonestReset.window;
              targetAccount = { id: rotation.soonestReset.accountId, alias: rotation.soonestReset.alias };
            }
          } else if (!targetAccount && poolView.policy.resumeShortestReset) {
            const bucket = ctx.provider === 'gemini' ? 'gemini_5h' : 'claude_5h';
            const soonest = providerAccountsService.findSoonestResetAccount(ctx.provider, bucket);
            if (soonest && (!resetsAtMs || soonest.resetsAtMs < resetsAtMs)) {
              resetsAtMs = soonest.resetsAtMs;
              limitWindow = soonest.window;
              targetAccount = { id: soonest.accountId, alias: soonest.alias };
            }
          }
        }
      }

      // naru (2026-12-10, specs/everyday-flow.md §5.4.1): a scheduled turn goes to Settings › Schedules ›
      // 2nd model now rather than waiting for the window — after the account switch above, before the wait.
      const fallback = await scheduleFallback({
        provider: ctx.provider,
        sessionId: ctx.appSessionId,
        userId: ctx.userId,
        runOptions: ctx.runOptions,
        reason: 'limit',
      }).catch((error: unknown) => ({ handled: false as const, reason: error instanceof Error ? error.message : String(error) }));
      if (fallback.handled) {
        console.log(`[naru-turn] ${ctx.provider} plan limit hit on a scheduled turn; handed to the 2nd model`, {
          sessionId: ctx.appSessionId,
          to: `${fallback.to.provider}/${fallback.to.model}`,
          conversation: fallback.conversation === 'new' ? fallback.sessionId : 'same',
        });
        return;
      }

      const decision = decideResume({
        limitStopped: true,
        resetsAtMs: resetsAtMs ?? null,
        previousAttempt: readResumeAttempt(ctx.runOptions),
        limitWindow,
        resumeAfterWeekly: resumeAfterWeekly(),
      });
      if (!decision.schedule) {
        console.warn(`[naru-turn] ${ctx.provider} plan limit hit; no automatic resume:`, decision.reason, ctx.appSessionId);
        notifyFailed({ sessionId: ctx.appSessionId, userId: ctx.userId, reason: RESUME_FAILURE_TEXT[decision.reason] || decision.reason });
        return;
      }
      if (ctx.userId === null || !sessionExists(ctx.appSessionId)) {
        console.warn(`[naru-turn] ${ctx.provider} plan limit hit; cannot schedule a resume for`, ctx.appSessionId);
        notifyFailed({ sessionId: ctx.appSessionId, userId: ctx.userId, reason: 'the session could not be found' });
        return;
      }
      const row = schedules.create({
        userId: ctx.userId,
        sessionId: ctx.appSessionId,
        content: resumeContentFor(resolveUserLanguage(ctx.userId)),
        options: buildResumeOptions(ctx.runOptions, decision.attempt, undefined, decision.window, targetAccount),
        scheduledFor: decision.scheduledFor,
      });
      console.log(`[naru-turn] ${ctx.provider} plan limit hit; resume scheduled`, {
        sessionId: ctx.appSessionId,
        at: row?.scheduled_for,
        attempt: decision.attempt,
        window: decision.window,
        ...(targetAccount ? { targetAccount: targetAccount.alias ?? targetAccount.id } : {}),
      });
    },
  };
}
