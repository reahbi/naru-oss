import { formatClaudePlanLabel, isClaudePaidPlan } from '@/modules/plan-usage/claude-plan-meta.js';
import { probeGeminiPlanUsage } from '@/modules/plan-usage/gemini-plan-usage.js';
import type { PlanUsage } from '@/modules/plan-usage/plan-usage.service.js';
import { readObjectRecord, readOptionalString } from '@/shared/utils.js';

import { decodeKeyringJson } from './credential-adapters.js';
import type {
  ClaudeCredentialSnapshot,
  ProviderCredentialSnapshot,
} from './account-pool.types.js';

export type AccountPlanMeta = {
  planTier: string | null;
  planLabel: string | null;
  isPaid: boolean | null;
};

/**
 * Extracts Claude subscription tier (`Max 20x`, `Max 5x`, `Max`, `Pro`, `Team`, `Free`)
 * directly from a stored Claude credential snapshot without spawning a CLI.
 */
export function extractClaudePlanMetaFromSnapshot(snapshot: ClaudeCredentialSnapshot): AccountPlanMeta {
  for (const raw of [snapshot.credentialsFileRaw, snapshot.keychainSecret]) {
    const parsed = tryParseJson(raw);
    const oauth = readObjectRecord(parsed?.claudeAiOauth) ?? parsed;
    if (!oauth) continue;
    const subscriptionType = readOptionalString(oauth.subscriptionType) ?? null;
    const rateLimitTier = readOptionalString(oauth.rateLimitTier) ?? null;
    if (!subscriptionType && !rateLimitTier) continue;
    const rawTier = rateLimitTier || subscriptionType;
    return {
      planTier: rawTier ? rawTier.toLowerCase() : null,
      planLabel: formatClaudePlanLabel(rawTier, subscriptionType),
      isPaid: isClaudePaidPlan(subscriptionType, rawTier),
    };
  }
  return { planTier: null, planLabel: null, isPaid: null };
}

export type AccountProbeResult =
  | { ok: true; usage: PlanUsage }
  | { ok: false; authExpired?: boolean; reason: string };

function tryParseJson(raw: string | null | undefined): Record<string, unknown> | null {
  return decodeKeyringJson(raw);
}

export type AccountQuotaProberDeps = {
  probeActiveGemini?: () => Promise<PlanUsage | 'no-plan' | null>;
  probeActiveClaude?: () => Promise<PlanUsage | null>;
};

export function createAccountQuotaProber(deps: AccountQuotaProberDeps = {}) {
  const probeActiveGemini = deps.probeActiveGemini ?? (() => probeGeminiPlanUsage());

  function mergePlanMeta(usage: PlanUsage, meta: AccountPlanMeta): PlanUsage {
    return {
      ...usage,
      ...(usage.planLabel == null && meta.planLabel ? { planLabel: meta.planLabel } : {}),
      ...(usage.planTier == null && meta.planTier ? { planTier: meta.planTier } : {}),
      ...(usage.isPaid == null && meta.isPaid !== null ? { isPaid: meta.isPaid } : {}),
    };
  }

  return {
    async probeAccount(input: {
      provider: 'gemini' | 'claude';
      isActive: boolean;
      snapshot: ProviderCredentialSnapshot | null;
    }): Promise<AccountProbeResult> {
      if (input.provider === 'gemini') {
        // Only agy itself may use its own login (Antigravity terms): naru asks the
        // official `agy usage` command for the signed-in account and never sends a
        // stored Google token anywhere. Resting accounts keep their last reading,
        // whose reset times already tell when each window refills.
        if (!input.isActive) {
          return { ok: false, reason: 'inactive_keeps_last_reading' };
        }
        try {
          const activeUsage = await probeActiveGemini();
          if (activeUsage === 'no-plan') return { ok: false, reason: 'no_plan' };
          if (activeUsage) return { ok: true, usage: activeUsage };
        } catch {
          // agy busy or missing: keep the last reading and try again later.
        }
        return { ok: false, reason: 'agy_usage_unavailable' };
      }

      // Claude: same rule. The signed-in account is read through the official
      // Claude Code process (`probeActiveClaude`); a stored login is never sent
      // to Anthropic by naru, nor copied into a side Claude Code just to look.
      if (!input.isActive) {
        return { ok: false, reason: 'inactive_keeps_last_reading' };
      }
      const claudeSnapMeta = input.snapshot?.provider === 'claude'
        ? extractClaudePlanMetaFromSnapshot(input.snapshot)
        : { planTier: null, planLabel: null, isPaid: null };
      const activeUsage = deps.probeActiveClaude
        ? await deps.probeActiveClaude().catch(() => null)
        : null;
      if (activeUsage) return { ok: true, usage: mergePlanMeta(activeUsage, claudeSnapMeta) };
      return { ok: false, reason: 'claude_usage_unavailable' };
    },
  };
}
