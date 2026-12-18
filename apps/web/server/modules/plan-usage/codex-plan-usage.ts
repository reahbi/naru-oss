import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  codexAppServer,
  type CodexAccountAndRateLimits,
} from '@/modules/providers/list/codex/codex-app-server.client.js';
import { codexHome } from '@/modules/providers/list/codex/codex-home.js';
import type { ProviderAuthStatus } from '@/shared/types.js';
import { readObjectRecord, readOptionalString } from '@/shared/utils.js';

import type { PlanUsage, PlanUsageModelWindow, PlanUsageWindow } from './plan-usage.service.js';

type CodexAuthStatusReader = () => Promise<ProviderAuthStatus>;
let defaultAuthStatusReader: CodexAuthStatusReader | null = null;

/**
 * Registers the Codex auth status reader from the providers module so
 * plan-usage stays decoupled and free of circular imports.
 */
export function setCodexPlanUsageAuthReader(reader: CodexAuthStatusReader): void {
  defaultAuthStatusReader = reader;
}

export async function getCodexPlanUsageAuthStatus(): Promise<ProviderAuthStatus | null> {
  if (!defaultAuthStatusReader) {
    return null;
  }
  try {
    return await defaultAuthStatusReader();
  } catch {
    return null;
  }
}

export type CodexLocalPlanMeta = {
  planTier: string | null;
  planLabel: string | null;
  isPaid: boolean | null;
  isApiKeyOnly: boolean;
};

const PAID_CODEX_PLANS = new Set([
  'plus',
  'pro',
  'team',
  'business',
  'enterprise',
  'edu',
  'go',
  // Codex 0.178 PlanType values the pattern below does not catch (work and
  // field-specific seats, all paid).
  'ent26',
  'hc_consumption',
  'law',
  'finserv',
  'sci',
]);

export function isCodexPaidPlan(planType: string | null | undefined): boolean | null {
  if (!planType) return null;
  const normalized = planType.trim().toLowerCase();
  if (!normalized) return null;
  if (normalized === 'free' || normalized === 'none') return false;
  if (PAID_CODEX_PLANS.has(normalized)) return true;
  if (/plus|pro|team|business|enterprise|edu|paid/i.test(normalized)) return true;
  return null;
}

export function formatCodexPlanLabel(planType: string | null | undefined): string | null {
  if (!planType) return null;
  const normalized = planType.trim().toLowerCase();
  if (!normalized) return null;
  const known: Record<string, string> = {
    free: 'Free',
    plus: 'Plus',
    pro: 'Pro',
    team: 'Team',
    business: 'Business',
    enterprise: 'Enterprise',
    edu: 'Edu',
    go: 'Go',
  };
  return known[normalized] ?? `${normalized[0].toUpperCase()}${normalized.slice(1)}`;
}

/**
 * Reads `$CODEX_HOME/auth.json` (default `~/.codex`) locally (offline, no subprocess) to extract the
 * ChatGPT subscription plan type from the OAuth ID token when available.
 */
export async function readCodexLocalPlanMeta(homedir: () => string = os.homedir): Promise<CodexLocalPlanMeta> {
  try {
    const authPath = path.join(codexHome(process.env, homedir()), 'auth.json');
    const content = await readFile(authPath, 'utf8');
    const auth = readObjectRecord(JSON.parse(content)) ?? {};
    const tokens = readObjectRecord(auth.tokens) ?? {};
    const idToken = readOptionalString(tokens.id_token);
    const accessToken = readOptionalString(tokens.access_token);

    if (!idToken && !accessToken) {
      return {
        planTier: null,
        planLabel: null,
        isPaid: false,
        isApiKeyOnly: Boolean(readOptionalString(auth.OPENAI_API_KEY)),
      };
    }

    for (const jwt of [idToken, accessToken]) {
      if (!jwt) continue;
      const parts = jwt.split('.');
      if (parts.length < 2) continue;
      try {
        const payload = readObjectRecord(JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')));
        const authClaim = readObjectRecord(payload?.['https://api.openai.com/auth']);
        const planType = readOptionalString(authClaim?.chatgpt_plan_type)?.toLowerCase() ?? null;
        if (planType) {
          return {
            planTier: planType,
            planLabel: formatCodexPlanLabel(planType),
            isPaid: isCodexPaidPlan(planType),
            isApiKeyOnly: false,
          };
        }
      } catch {
        // Try next JWT token if payload decoding fails.
      }
    }

    return { planTier: null, planLabel: null, isPaid: null, isApiKeyOnly: false };
  } catch {
    return { planTier: null, planLabel: null, isPaid: null, isApiKeyOnly: false };
  }
}

function clampPct(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, Math.round(value * 10) / 10));
}

function parseCodexResetAt(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    // Codex reports Unix timestamps in seconds (or ms if > 1e12).
    const ms = value > 1e12 ? value : value * 1000;
    return new Date(ms).toISOString();
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return null;
}

type RawCodexWindow = {
  usedPercent?: unknown;
  used_percent?: unknown;
  remainingPercent?: unknown;
  remaining_percent?: unknown;
  windowDurationMins?: unknown;
  window_minutes?: unknown;
  resetsAt?: unknown;
  resets_at?: unknown;
};

function readCodexWindow(
  raw: unknown,
  limitReachedHint = false,
): { window: PlanUsageWindow; durationMins: number | null } | null {
  const record = readObjectRecord(raw) as RawCodexWindow | null;
  if (!record) return null;
  const resetsAt = parseCodexResetAt(record.resetsAt ?? record.resets_at);
  let usedPct = clampPct(record.usedPercent ?? record.used_percent);
  if (usedPct === null) {
    const remainingPct = clampPct(record.remainingPercent ?? record.remaining_percent);
    if (remainingPct !== null) {
      usedPct = Math.max(0, Math.min(100, Math.round((100 - remainingPct) * 10) / 10));
    } else if (limitReachedHint && resetsAt !== null) {
      usedPct = 100;
    }
  }
  if (usedPct === null) return null;
  const rawDuration = record.windowDurationMins ?? record.window_minutes;
  const durationMins = typeof rawDuration === 'number' && Number.isFinite(rawDuration) ? rawDuration : null;
  return { window: { usedPct, resetsAt }, durationMins };
}

function formatExtraWindowName(limitName: string | null, durationMins: number | null): string {
  if (limitName) return limitName;
  if (durationMins !== null) {
    if (durationMins >= 40_000) return '30d';
    if (durationMins >= 1_440) {
      const days = Math.round(durationMins / 1_440);
      return `${days}d`;
    }
    if (durationMins >= 60) {
      const hours = Math.round(durationMins / 60);
      return `${hours}h`;
    }
    return `${durationMins}m`;
  }
  return 'Codex';
}

/**
 * Normalizes `codex app-server` (`account/read` + `account/rateLimits/read`)
 * output into naru's unified `PlanUsage` shape.
 */
export function normalizeCodexPlanUsage(
  response: CodexAccountAndRateLimits | null | undefined,
  now: Date = new Date(),
): PlanUsage | 'no-plan' | null {
  if (!response || typeof response !== 'object') {
    return null;
  }

  const account = readObjectRecord(response.account);
  const accountType = readOptionalString(account?.type)?.toLowerCase() ?? null;
  if (accountType === 'apikey' || accountType === 'api_key') {
    return 'no-plan';
  }

  const primaryLimit = readObjectRecord(response.rateLimits);
  const planType = (
    readOptionalString(primaryLimit?.planType)
    ?? readOptionalString(primaryLimit?.plan_type)
    ?? readOptionalString(account?.planType)
    ?? readOptionalString(account?.plan_type)
    ?? null
  )?.toLowerCase() ?? null;

  const isPaid = isCodexPaidPlan(planType);
  const planLabel = formatCodexPlanLabel(planType);

  let fiveHour: PlanUsageWindow | null = null;
  let weekly: PlanUsageWindow | null = null;
  const models: PlanUsageModelWindow[] = [];

  const assignBucket = (
    entry: { window: PlanUsageWindow; durationMins: number | null } | null,
    preferSecondaryWeekly = false,
  ) => {
    if (!entry) return;
    const { window, durationMins } = entry;
    if (durationMins !== null && durationMins <= 360 && !fiveHour) {
      fiveHour = window;
    } else if (durationMins !== null && durationMins >= 8_640 && durationMins <= 11_520 && !weekly) {
      weekly = window;
    } else if (preferSecondaryWeekly && durationMins === null && !weekly) {
      weekly = window;
    } else if (!fiveHour && durationMins === null) {
      fiveHour = window;
    } else {
      models.push({
        name: formatExtraWindowName(null, durationMins),
        ...window,
      });
    }
  };

  if (primaryLimit) {
    const reachedHint = /limit_reached|exhausted/i.test(
      readOptionalString(primaryLimit.rateLimitReachedType) ?? readOptionalString(primaryLimit.rate_limit_reached_type) ?? '',
    );
    assignBucket(readCodexWindow(primaryLimit.primary, reachedHint), false);
    assignBucket(readCodexWindow(primaryLimit.secondary, reachedHint), true);
  }

  const byId = readObjectRecord(response.rateLimitsByLimitId);
  const primaryLimitId = readOptionalString(primaryLimit?.limitId) ?? readOptionalString(primaryLimit?.limit_id) ?? 'codex';
  if (byId) {
    for (const [limitId, rawLimit] of Object.entries(byId)) {
      if (limitId === primaryLimitId) continue;
      const record = readObjectRecord(rawLimit);
      if (!record) continue;
      const limitName = readOptionalString(record.limitName) ?? readOptionalString(record.limit_name) ?? limitId;
      const primary = readCodexWindow(record.primary);
      const secondary = readCodexWindow(record.secondary);
      const chosen = secondary ?? primary;
      if (chosen) {
        models.push({
          name: limitName,
          ...chosen.window,
        });
      }
    }
  }

  if (!fiveHour && !weekly && models.length === 0) {
    return null;
  }

  return {
    fiveHour,
    weekly,
    models,
    modelWindow: 'weekly',
    fetchedAt: now.toISOString(),
    ...(planTierOrUndefined(planType)),
    ...(planLabel ? { planLabel } : {}),
    ...(isPaid !== null ? { isPaid } : {}),
  };
}

function planTierOrUndefined(planType: string | null): { planTier?: string } {
  return planType ? { planTier: planType } : {};
}

export type CodexPlanUsageProbeOptions = {
  getAuthStatus?: () => Promise<ProviderAuthStatus>;
  readAccountAndRateLimits?: () => Promise<CodexAccountAndRateLimits>;
  now?: () => Date;
};

/**
 * Probes Codex plan tier and remaining rate limits via `codex app-server`.
 * Skips spawning when Codex is uninstalled, unauthenticated, or using an API key.
 */
export async function probeCodexPlanUsage(
  options: CodexPlanUsageProbeOptions = {},
): Promise<PlanUsage | 'no-plan' | null> {
  const getAuthStatus = options.getAuthStatus ?? defaultAuthStatusReader;
  if (!getAuthStatus) {
    return null;
  }
  const status = await getAuthStatus();
  if (!status.installed || !status.authenticated) {
    return null;
  }
  if (status.method === 'api_key') {
    return 'no-plan';
  }

  const reader = options.readAccountAndRateLimits ?? (() => codexAppServer.readAccountAndRateLimits());
  const now = options.now ?? (() => new Date());
  const raw = await reader();
  return normalizeCodexPlanUsage(raw, now());
}
