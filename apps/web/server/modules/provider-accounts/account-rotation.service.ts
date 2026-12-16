import { randomUUID } from 'node:crypto';

import type { PlanUsage, PlanUsageWindow } from '@/modules/plan-usage/plan-usage.service.js';
import type { LimitWindow } from '@/modules/rate-limit-resume/index.js';
import { WEEKLY_RESET_AFTER_MS } from '@/modules/rate-limit-resume/rate-limit-resume.service.js';
import { resolveOwnerLanguage } from '@/modules/user/user-language.js';
import { tr } from '@/shared/i18n/index.js';

import {
  DEFAULT_ROTATION_POLICY,
  MANAGED_ACCOUNT_PROVIDERS,
  type AllProviderAccountsState,
  type ManagedAccount,
  type ManagedAccountSummary,
  type ManagedProviderId,
  type ProviderAccountPoolState,
  type ProviderAccountPoolView,
  type RotationPolicy,
} from './account-pool.types.js';
import {
  createAppConfigMetadataStore,
  createEmptyAccountsState,
  createFileSecretVault,
  normalizePolicy,
  type MetadataStore,
  type SecretVault,
} from './account-vault.js';
import {
  createDefaultCredentialAdapters,
  type CredentialAdapter,
} from './credential-adapters.js';
import {
  createAccountQuotaProber,
  extractClaudePlanMetaFromSnapshot,
  type AccountProbeResult,
} from './account-quota.prober.js';

const FALLBACK_COOLDOWN_MS = 10 * 60_000;

export type BucketKey =
  | 'gemini_5h'
  | 'gemini_weekly'
  | 'claude_gpt_weekly'
  | 'argon_weekly'
  | 'claude_5h'
  | 'claude_weekly';

/** Maps provider + requested model id to the primary quota bucket that gates it. */
export function resolveBucketForModel(provider: ManagedProviderId, model?: string | null): BucketKey {
  if (provider === 'claude') return 'claude_5h';
  const normalized = (model ?? '').trim().toLowerCase();
  if (/\b(?:claude|gpt|opus|sonnet|haiku)\b/.test(normalized)) {
    return 'claude_gpt_weekly';
  }
  if (/\bargon\b/.test(normalized)) {
    return 'argon_weekly';
  }
  return 'gemini_5h';
}

function companionWeeklyBucket(provider: ManagedProviderId, bucket: BucketKey): BucketKey | null {
  if (provider === 'gemini' && bucket === 'gemini_5h') return 'gemini_weekly';
  if (provider === 'claude' && bucket === 'claude_5h') return 'claude_weekly';
  return null;
}

function defaultAliasFromEmail(email: string | null, index: number): string {
  if (email) {
    const local = email.split('@')[0]?.trim();
    if (local) return local.slice(0, 24);
  }
  return tr(resolveOwnerLanguage(), 'accounts.defaultName', { n: index + 1 });
}

function windowRemainingPct(window: PlanUsageWindow | null | undefined, nowMs: number): number | null {
  if (!window) return null;
  if (window.resetsAt) {
    const resetMs = Date.parse(window.resetsAt);
    if (Number.isFinite(resetMs) && resetMs <= nowMs) return 100;
  }
  return Math.max(0, Math.min(100, Math.round((100 - window.usedPct) * 10) / 10));
}

function readBucketWindow(usage: PlanUsage | null | undefined, bucket: BucketKey): PlanUsageWindow | null {
  if (!usage) return null;
  if (bucket === 'gemini_5h' || bucket === 'claude_5h') return usage.fiveHour;
  if (bucket === 'gemini_weekly' || bucket === 'claude_weekly') return usage.weekly;
  if (bucket === 'claude_gpt_weekly') {
    return usage.models.find((m) => /claude|gpt/i.test(m.name)) ?? null;
  }
  if (bucket === 'argon_weekly') {
    return usage.models.find((m) => /argon/i.test(m.name)) ?? null;
  }
  return null;
}

export function extractCooldownsFromUsage(
  provider: ManagedProviderId,
  usage: PlanUsage,
  nowMs: number,
): Record<string, string> {
  const walls: Record<string, string> = {};
  const check = (key: BucketKey, win: PlanUsageWindow | null | undefined) => {
    if (!win) return;
    const left = windowRemainingPct(win, nowMs);
    if (left !== null && left <= 0 && win.resetsAt) {
      const resetMs = Date.parse(win.resetsAt);
      if (Number.isFinite(resetMs) && resetMs > nowMs) {
        walls[key] = new Date(resetMs).toISOString();
      }
    }
  };
  if (provider === 'gemini') {
    check('gemini_5h', usage.fiveHour);
    check('gemini_weekly', usage.weekly);
    check('claude_gpt_weekly', readBucketWindow(usage, 'claude_gpt_weekly'));
    check('argon_weekly', readBucketWindow(usage, 'argon_weekly'));
  } else {
    check('claude_5h', usage.fiveHour);
    check('claude_weekly', usage.weekly);
  }
  return walls;
}

function pruneAccountCooldowns(account: ManagedAccount, nowMs: number): boolean {
  let changed = false;
  for (const [key, iso] of Object.entries(account.cooldowns)) {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms) || ms <= nowMs) {
      delete account.cooldowns[key];
      changed = true;
    }
  }
  if (account.status !== 'auth_expired') {
    const nextStatus = Object.keys(account.cooldowns).length > 0 ? 'cooldown' : 'ready';
    if (account.status !== nextStatus) {
      account.status = nextStatus;
      changed = true;
    }
  }
  return changed;
}

export function isAccountWalledForBucket(account: ManagedAccount, bucket: BucketKey, nowMs: number): boolean {
  const checkKey = (key: BucketKey | null) => {
    if (!key) return false;
    const iso = account.cooldowns[key];
    if (!iso) return false;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) && ms > nowMs;
  };
  if (checkKey(bucket)) return true;
  if (checkKey(companionWeeklyBucket(account.provider, bucket))) return true;
  return false;
}

function remainingPctForBucket(account: ManagedAccount, bucket: BucketKey, nowMs: number): number {
  if (isAccountWalledForBucket(account, bucket, nowMs)) return 0;
  const primary = windowRemainingPct(readBucketWindow(account.usage, bucket), nowMs);
  const weeklyKey = companionWeeklyBucket(account.provider, bucket);
  const weekly = weeklyKey ? windowRemainingPct(readBucketWindow(account.usage, weeklyKey), nowMs) : null;
  if (primary !== null && weekly !== null) return Math.min(primary, weekly);
  if (primary !== null) return primary;
  if (weekly !== null) return weekly;
  // Untested fresh account defaults to optimistic 100% so it can be tried.
  return 100;
}

function soonestFutureResetMsOfAccount(account: ManagedAccount, nowMs: number): number | null {
  const candidates: number[] = [];
  for (const iso of Object.values(account.cooldowns)) {
    const ms = Date.parse(iso);
    if (Number.isFinite(ms) && ms > nowMs) candidates.push(ms);
  }
  if (account.usage) {
    const wins = [account.usage.fiveHour, account.usage.weekly, ...account.usage.models];
    for (const win of wins) {
      if (!win?.resetsAt) continue;
      const ms = Date.parse(win.resetsAt);
      if (Number.isFinite(ms) && ms > nowMs) candidates.push(ms);
    }
  }
  return candidates.length > 0 ? Math.min(...candidates) : null;
}

export type SwitchAccountResult = {
  switched: boolean;
  queued: boolean;
  accountId: string;
  previousAccountId: string | null;
  alias: string;
};

export type RotateDecisionResult =
  | {
    rotated: true;
    fromAccountId: string | null;
    fromAlias: string | null;
    toAccountId: string;
    toAlias: string;
    cooldownUntil: string | null;
  }
  | {
    rotated: false;
    reason: 'disabled' | 'single_account' | 'all_exhausted' | 'max_swaps_reached' | 'switch_cooldown_guard';
    soonestReset: {
      accountId: string;
      alias: string;
      resetsAtMs: number;
      window: LimitWindow;
    } | null;
  };

export type RefreshAccountsResult = {
  pool: ProviderAccountPoolView;
  throttled: boolean;
  retryAfterSec: number;
};

export type ProviderAccountsServiceDeps = {
  metadataStore?: MetadataStore;
  vault?: SecretVault;
  adapters?: Record<ManagedProviderId, CredentialAdapter>;
  prober?: ReturnType<typeof createAccountQuotaProber>;
  now?: () => Date;
  onAccountSwitched?: (event: {
    provider: ManagedProviderId;
    fromAccountId: string | null;
    toAccountId: string;
    account: ManagedAccount;
  }) => void | Promise<void>;
};

export function createProviderAccountsService(deps: ProviderAccountsServiceDeps = {}) {
  const metadataStore = deps.metadataStore ?? createAppConfigMetadataStore();
  const vault = deps.vault ?? createFileSecretVault();
  const adapters = deps.adapters ?? createDefaultCredentialAdapters();
  const prober = deps.prober ?? createAccountQuotaProber();
  const now = deps.now ?? (() => new Date());
  const switchListeners = new Set<NonNullable<ProviderAccountsServiceDeps['onAccountSwitched']>>();
  if (deps.onAccountSwitched) switchListeners.add(deps.onAccountSwitched);

  let state: AllProviderAccountsState | null = null;
  const activeTurns: Record<ManagedProviderId, number> = { gemini: 0, claude: 0 };
  const mutexChain: Record<ManagedProviderId, Promise<void>> = {
    gemini: Promise.resolve(),
    claude: Promise.resolve(),
  };

  function withProviderLock<T>(provider: ManagedProviderId, fn: () => Promise<T>): Promise<T> {
    const previous = mutexChain[provider];
    let release: () => void = () => {};
    mutexChain[provider] = new Promise<void>((resolve) => { release = resolve; });
    return previous.then(fn).finally(() => release());
  }

  function loadState(): AllProviderAccountsState {
    if (!state) {
      state = metadataStore.load() ?? createEmptyAccountsState();
    }
    const nowMs = now().getTime();
    let dirty = false;
    for (const provider of MANAGED_ACCOUNT_PROVIDERS) {
      for (const account of state.providers[provider].accounts) {
        if (pruneAccountCooldowns(account, nowMs)) dirty = true;
      }
    }
    if (dirty) persistState();
    return state;
  }

  function persistState(): void {
    if (!state) return;
    metadataStore.save(state);
  }

  function poolOf(provider: ManagedProviderId): ProviderAccountPoolState {
    return loadState().providers[provider];
  }

  function toSummary(pool: ProviderAccountPoolState, account: ManagedAccount, nowMs: number): ManagedAccountSummary {
    const soonestMs = soonestFutureResetMsOfAccount(account, nowMs);
    return {
      id: account.id,
      provider: account.provider,
      alias: account.alias,
      email: account.email,
      planTier: account.planTier ?? account.usage?.planTier ?? null,
      planLabel: account.planLabel ?? account.usage?.planLabel ?? null,
      priority: account.priority,
      enabled: account.enabled,
      active: pool.activeAccountId === account.id,
      pendingSwitch: pool.pendingSwitchAccountId === account.id,
      status: account.status,
      cooldowns: { ...account.cooldowns },
      soonestResetAt: soonestMs ? new Date(soonestMs).toISOString() : null,
      usage: account.usage,
      lastUsedAt: account.lastUsedAt,
    };
  }

  function getAutoSwitchBlockedUntilMs(pool: ProviderAccountPoolState, nowMs: number): number | null {
    const mins = pool.policy.minAutoSwitchIntervalMinutes;
    if (!mins || mins <= 0 || !pool.lastAutoSwitchAt) return null;
    const lastMs = Date.parse(pool.lastAutoSwitchAt);
    if (!Number.isFinite(lastMs)) return null;
    const until = lastMs + mins * 60_000;
    return until > nowMs ? until : null;
  }

  function getRefreshCooldownUntilMs(pool: ProviderAccountPoolState, nowMs: number): number | null {
    const secs = pool.policy.refreshCooldownSeconds;
    if (!secs || secs <= 0 || !pool.lastRefreshAllAt) return null;
    const lastMs = Date.parse(pool.lastRefreshAllAt);
    if (!Number.isFinite(lastMs)) return null;
    const until = lastMs + secs * 1_000;
    return until > nowMs ? until : null;
  }

  function getPoolView(provider: ManagedProviderId): ProviderAccountPoolView {
    const pool = poolOf(provider);
    const nowMs = now().getTime();
    const sorted = [...pool.accounts].sort((a, b) => a.priority - b.priority);
    const autoSwitchUntil = getAutoSwitchBlockedUntilMs(pool, nowMs);
    const refreshUntil = getRefreshCooldownUntilMs(pool, nowMs);
    return {
      provider,
      activeAccountId: pool.activeAccountId,
      pendingSwitchAccountId: pool.pendingSwitchAccountId,
      autoSwitchBlockedUntil: autoSwitchUntil ? new Date(autoSwitchUntil).toISOString() : null,
      refreshCooldownUntil: refreshUntil ? new Date(refreshUntil).toISOString() : null,
      policy: { ...pool.policy },
      accounts: sorted.map((acc) => toSummary(pool, acc, nowMs)),
    };
  }

  function pickNextCandidate(
    pool: ProviderAccountPoolState,
    bucket: BucketKey,
    options: { excludeIds?: Set<string>; requireAboveThreshold?: boolean } = {},
  ): ManagedAccount | null {
    const nowMs = now().getTime();
    const exclude = options.excludeIds ?? new Set<string>();
    const threshold = options.requireAboveThreshold ? pool.policy.thresholdPct : 0;

    const eligible = pool.accounts.filter((acc) => {
      if (!acc.enabled) return false;
      if (acc.status === 'auth_expired') return false;
      if (exclude.has(acc.id)) return false;
      if (!vault.has(acc.id)) return false;
      if (isAccountWalledForBucket(acc, bucket, nowMs)) return false;
      if (threshold > 0 && remainingPctForBucket(acc, bucket, nowMs) <= threshold) return false;
      return true;
    });

    if (eligible.length === 0) return null;

    const ordered = [...eligible].sort((a, b) => a.priority - b.priority);
    if (pool.policy.strategy === 'round_robin') {
      const cursor = pool.roundRobinCursor ?? pool.activeAccountId;
      if (cursor) {
        const idx = ordered.findIndex((acc) => acc.id === cursor);
        if (idx >= 0) {
          return ordered[(idx + 1) % ordered.length];
        }
      }
      return ordered[0];
    }

    if (pool.policy.priorityMode === 'order') {
      return ordered[0];
    }

    if (pool.policy.priorityMode === 'soonest_reset') {
      return [...ordered].sort((a, b) => {
        const aReset = soonestFutureResetMsOfAccount(a, nowMs) ?? Number.MAX_SAFE_INTEGER;
        const bReset = soonestFutureResetMsOfAccount(b, nowMs) ?? Number.MAX_SAFE_INTEGER;
        if (aReset !== bReset) return aReset - bReset;
        return a.priority - b.priority;
      })[0];
    }

    // Default: `most_remaining`
    return [...ordered].sort((a, b) => {
      const diff = remainingPctForBucket(b, bucket, nowMs) - remainingPctForBucket(a, bucket, nowMs);
      if (Math.abs(diff) > 0.01) return diff;
      return a.priority - b.priority;
    })[0];
  }

  function findSoonestResetAccount(
    provider: ManagedProviderId,
    bucket: BucketKey,
  ): { accountId: string; alias: string; resetsAtMs: number; window: LimitWindow } | null {
    const pool = poolOf(provider);
    const nowMs = now().getTime();
    let best: { accountId: string; alias: string; resetsAtMs: number; window: LimitWindow } | null = null;

    for (const acc of pool.accounts) {
      if (!acc.enabled || acc.status === 'auth_expired') continue;
      const weeklyBucket = companionWeeklyBucket(provider, bucket);
      const candidates: number[] = [];

      for (const key of [bucket, weeklyBucket]) {
        if (!key) continue;
        const wallIso = acc.cooldowns[key];
        if (wallIso) {
          const ms = Date.parse(wallIso);
          if (Number.isFinite(ms) && ms > nowMs) candidates.push(ms);
        }
        const win = readBucketWindow(acc.usage, key);
        if (win?.resetsAt) {
          const ms = Date.parse(win.resetsAt);
          if (Number.isFinite(ms) && ms > nowMs) candidates.push(ms);
        }
      }

      if (candidates.length === 0) continue;
      // If both 5h and weekly are walled on the same account, the account unlocks when BOTH clear;
      // if only one is walled, take that wall.
      const primaryWall = acc.cooldowns[bucket] ? Date.parse(acc.cooldowns[bucket]) : null;
      const weeklyWall = weeklyBucket && acc.cooldowns[weeklyBucket] ? Date.parse(acc.cooldowns[weeklyBucket]) : null;
      let unlockMs: number;
      if (primaryWall && primaryWall > nowMs && weeklyWall && weeklyWall > nowMs) {
        unlockMs = Math.max(primaryWall, weeklyWall);
      } else if (weeklyWall && weeklyWall > nowMs) {
        unlockMs = weeklyWall;
      } else if (primaryWall && primaryWall > nowMs) {
        unlockMs = primaryWall;
      } else {
        unlockMs = Math.min(...candidates);
      }

      const windowKind: LimitWindow = unlockMs - nowMs > WEEKLY_RESET_AFTER_MS ? 'weekly' : 'five_hour';
      if (!best || unlockMs < best.resetsAtMs) {
        best = { accountId: acc.id, alias: acc.alias, resetsAtMs: unlockMs, window: windowKind };
      }
    }

    return best;
  }

  /** Syncs current live OS token back into the currently active vault slot before switching away. */
  async function syncBackActive(provider: ManagedProviderId): Promise<void> {
    const pool = poolOf(provider);
    if (!pool.activeAccountId) return;
    const active = pool.accounts.find((a) => a.id === pool.activeAccountId);
    if (!active) return;
    try {
      const live = await adapters[provider].captureCurrent();
      if (!live) return;
      // Only overwrite the active slot if the OS login still matches (or has no email mismatch).
      if (active.email && live.email && active.email.toLowerCase() !== live.email.toLowerCase()) {
        return;
      }
      vault.write(active.id, live);
    } catch {
      // Never block switching if sync-back fails.
    }
  }

  async function applySwitchUnlocked(
    provider: ManagedProviderId,
    targetAccountId: string,
  ): Promise<SwitchAccountResult> {
    const pool = poolOf(provider);
    const target = pool.accounts.find((a) => a.id === targetAccountId);
    if (!target) {
      throw new Error(`Account not found: ${targetAccountId}`);
    }
    const previousAccountId = pool.activeAccountId;
    if (previousAccountId === target.id) {
      pool.pendingSwitchAccountId = null;
      persistState();
      return { switched: false, queued: false, accountId: target.id, previousAccountId, alias: target.alias };
    }

    const snapshot = vault.read(target.id);
    if (!snapshot) {
      target.status = 'auth_expired';
      persistState();
      throw new Error(`Stored credentials missing for account "${target.alias}". Please sign in again.`);
    }

    await syncBackActive(provider);
    await adapters[provider].applySnapshot(snapshot);

    pool.activeAccountId = target.id;
    pool.pendingSwitchAccountId = null;
    pool.roundRobinCursor = target.id;
    target.lastUsedAt = now().toISOString();
    target.updatedAt = target.lastUsedAt;
    persistState();

    for (const listener of switchListeners) {
      try {
        await listener({ provider, fromAccountId: previousAccountId, toAccountId: target.id, account: target });
      } catch (error) {
        console.warn('[provider-accounts] switch listener failed:', error instanceof Error ? error.message : error);
      }
    }

    return { switched: true, queued: false, accountId: target.id, previousAccountId, alias: target.alias };
  }

  return {
    onAccountSwitched(listener: NonNullable<ProviderAccountsServiceDeps['onAccountSwitched']>): () => void {
      switchListeners.add(listener);
      return () => switchListeners.delete(listener);
    },

    getPoolView,

    getAllPoolViews(): Record<ManagedProviderId, ProviderAccountPoolView> {
      return {
        gemini: getPoolView('gemini'),
        claude: getPoolView('claude'),
      };
    },

    getActiveAccount(provider: ManagedProviderId): ManagedAccount | null {
      const pool = poolOf(provider);
      if (!pool.activeAccountId) return null;
      return pool.accounts.find((a) => a.id === pool.activeAccountId) ?? null;
    },

    getPolicy(provider: ManagedProviderId): RotationPolicy {
      return { ...poolOf(provider).policy };
    },

    updatePolicy(provider: ManagedProviderId, patch: Partial<RotationPolicy>): RotationPolicy {
      const pool = poolOf(provider);
      pool.policy = normalizePolicy({ ...pool.policy, ...patch });
      persistState();
      return { ...pool.policy };
    },

    /**
     * Snapshots the currently signed-in OS account into the encrypted vault.
     * If an account with the same email already exists, updates its credentials in place.
     */
    async captureCurrentAccount(
      provider: ManagedProviderId,
      options: { alias?: string; usage?: PlanUsage | null } = {},
    ): Promise<{ account: ManagedAccountSummary; isNew: boolean }> {
      return withProviderLock(provider, async () => {
        const snapshot = await adapters[provider].captureCurrent();
        if (!snapshot) {
          throw new Error(`No active ${provider} login found on this computer.`);
        }
        const pool = poolOf(provider);
        const nowDate = now();
        const nowIso = nowDate.toISOString();

        const normalizedEmail = snapshot.email?.trim().toLowerCase() ?? null;
        let existing = normalizedEmail
          ? pool.accounts.find((a) => a.email?.trim().toLowerCase() === normalizedEmail)
          : undefined;

        const initialPlanMeta = snapshot.provider === 'claude'
          ? extractClaudePlanMetaFromSnapshot(snapshot)
          : { planTier: null, planLabel: null };
        let isNew = false;
        if (!existing) {
          isNew = true;
          const nextPriority = pool.accounts.length > 0
            ? Math.max(...pool.accounts.map((a) => a.priority)) + 1
            : 0;
          existing = {
            id: `${provider}_${randomUUID().slice(0, 8)}`,
            provider,
            alias: options.alias?.trim() || defaultAliasFromEmail(snapshot.email, pool.accounts.length),
            email: snapshot.email,
            planTier: options.usage?.planTier ?? initialPlanMeta.planTier,
            planLabel: options.usage?.planLabel ?? initialPlanMeta.planLabel,
            priority: nextPriority,
            enabled: true,
            status: 'ready',
            cooldowns: {},
            usage: options.usage ?? null,
            lastUsedAt: nowIso,
            createdAt: nowIso,
            updatedAt: nowIso,
          };
          pool.accounts.push(existing);
        } else {
          if (options.alias?.trim()) existing.alias = options.alias.trim();
          if (snapshot.email) existing.email = snapshot.email;
          existing.status = Object.keys(existing.cooldowns).length > 0 ? 'cooldown' : 'ready';
          existing.lastUsedAt = nowIso;
          existing.updatedAt = nowIso;
          if (options.usage) {
            existing.usage = options.usage;
            existing.planTier = options.usage.planTier ?? existing.planTier;
            existing.planLabel = options.usage.planLabel ?? existing.planLabel;
          } else {
            existing.planTier = initialPlanMeta.planTier ?? existing.planTier;
            existing.planLabel = initialPlanMeta.planLabel ?? existing.planLabel;
          }
        }

        vault.write(existing.id, snapshot);
        if (options.usage) {
          existing.cooldowns = {
            ...existing.cooldowns,
            ...extractCooldownsFromUsage(provider, options.usage, nowDate.getTime()),
          };
          pruneAccountCooldowns(existing, nowDate.getTime());
        }
        pool.activeAccountId = existing.id;
        pool.pendingSwitchAccountId = null;
        persistState();

        // Probe live quota & reset time with a short timeout so the capture button
        // responds snappily; if probing takes longer, it completes in the background.
        if (!options.usage) {
          const capturedId = existing.id;
          const probePromise = prober.probeAccount({ provider, isActive: true, snapshot })
            .then((probeRes) => {
              if (!probeRes?.ok) return;
              const target = poolOf(provider).accounts.find((a) => a.id === capturedId);
              if (!target) return;
              target.usage = probeRes.usage;
              target.planTier = probeRes.usage.planTier ?? target.planTier;
              target.planLabel = probeRes.usage.planLabel ?? target.planLabel;
              target.cooldowns = {
                ...target.cooldowns,
                ...extractCooldownsFromUsage(provider, probeRes.usage, now().getTime()),
              };
              pruneAccountCooldowns(target, now().getTime());
              target.updatedAt = now().toISOString();
              persistState();
            })
            .catch(() => {});

          await Promise.race([
            probePromise,
            new Promise<void>((resolve) => setTimeout(resolve, 4_000).unref?.()),
          ]);
        }

        return { account: toSummary(pool, existing, now().getTime()), isNew };
      });
    },

    /**
     * Safely prepares for signing into a second account:
     *  1) Captures/syncs the currently signed-in account into the encrypted vault
     *  2) Detaches ONLY local credentials (without calling server-side `/logout`
     *     so the backed-up account's refresh token is never revoked)
     */
    async prepareAddAnotherAccount(
      provider: ManagedProviderId,
    ): Promise<{
      backedUpAccountId: string | null;
      backedUpEmail: string | null;
      backedUpAlias: string | null;
      hadActiveTurn: boolean;
      pool: ProviderAccountPoolView;
    }> {
      return withProviderLock(provider, async () => {
        const hadActiveTurn = activeTurns[provider] > 0;
        const pool = poolOf(provider);
        let backedUpAccountId: string | null = pool.activeAccountId;
        let backedUpEmail: string | null = null;
        let backedUpAlias: string | null = null;

        const live = await adapters[provider].captureCurrent();
        if (live) {
          const nowIso = now().toISOString();
          const normalizedEmail = live.email?.trim().toLowerCase() ?? null;
          let existing = normalizedEmail
            ? pool.accounts.find((a) => a.email?.trim().toLowerCase() === normalizedEmail)
            : (pool.activeAccountId ? pool.accounts.find((a) => a.id === pool.activeAccountId) : undefined);

          if (!existing) {
            const nextPriority = pool.accounts.length > 0
              ? Math.max(...pool.accounts.map((a) => a.priority)) + 1
              : 0;
            existing = {
              id: `${provider}_${randomUUID().slice(0, 8)}`,
              provider,
              alias: defaultAliasFromEmail(live.email, pool.accounts.length),
              email: live.email,
              planTier: null,
              planLabel: null,
              priority: nextPriority,
              enabled: true,
              status: 'ready',
              cooldowns: {},
              usage: null,
              lastUsedAt: nowIso,
              createdAt: nowIso,
              updatedAt: nowIso,
            };
            pool.accounts.push(existing);
          } else {
            if (live.email) existing.email = live.email;
            existing.updatedAt = nowIso;
          }

          vault.write(existing.id, live);
          pool.activeAccountId = existing.id;
          backedUpAccountId = existing.id;
          backedUpEmail = existing.email;
          backedUpAlias = existing.alias;
          persistState();
        }

        await adapters[provider].clearActiveLocal();
        return {
          backedUpAccountId,
          backedUpEmail,
          backedUpAlias,
          hadActiveTurn,
          pool: getPoolView(provider),
        };
      });
    },

    /**
     * Completes an "add another account" login flow:
     *  - If a fresh login was completed, captures & saves it as the active account.
     *  - If the user cancelled without logging in, restores `previousAccountId`
     *    from the vault so the user is never left signed out.
     */
    async finishAddAnotherAccount(
      provider: ManagedProviderId,
      options: { previousAccountId?: string | null; alias?: string } = {},
    ): Promise<{
      outcome: 'added' | 'updated' | 'restored' | 'none';
      account: ManagedAccountSummary | null;
      pool: ProviderAccountPoolView;
    }> {
      return withProviderLock(provider, async () => {
        const live = await adapters[provider].captureCurrent();
        const pool = poolOf(provider);

        if (!live) {
          const restoreId = options.previousAccountId || pool.activeAccountId;
          if (restoreId) {
            const restoreAcc = pool.accounts.find((a) => a.id === restoreId);
            const snap = restoreAcc ? vault.read(restoreAcc.id) : null;
            if (restoreAcc && snap) {
              await adapters[provider].applySnapshot(snap);
              pool.activeAccountId = restoreAcc.id;
              persistState();
              return {
                outcome: 'restored',
                account: toSummary(pool, restoreAcc, now().getTime()),
                pool: getPoolView(provider),
              };
            }
          }
          return { outcome: 'none', account: null, pool: getPoolView(provider) };
        }

        const nowDate = now();
        const nowIso = nowDate.toISOString();
        const normalizedEmail = live.email?.trim().toLowerCase() ?? null;
        let existing = normalizedEmail
          ? pool.accounts.find((a) => a.email?.trim().toLowerCase() === normalizedEmail)
          : undefined;

        const initialPlanMeta = live.provider === 'claude'
          ? extractClaudePlanMetaFromSnapshot(live)
          : { planTier: null, planLabel: null };
        let isNew = false;
        if (!existing) {
          isNew = true;
          const nextPriority = pool.accounts.length > 0
            ? Math.max(...pool.accounts.map((a) => a.priority)) + 1
            : 0;
          existing = {
            id: `${provider}_${randomUUID().slice(0, 8)}`,
            provider,
            alias: options.alias?.trim() || defaultAliasFromEmail(live.email, pool.accounts.length),
            email: live.email,
            planTier: initialPlanMeta.planTier,
            planLabel: initialPlanMeta.planLabel,
            priority: nextPriority,
            enabled: true,
            status: 'ready',
            cooldowns: {},
            usage: null,
            lastUsedAt: nowIso,
            createdAt: nowIso,
            updatedAt: nowIso,
          };
          pool.accounts.push(existing);
        } else {
          if (options.alias?.trim()) existing.alias = options.alias.trim();
          if (live.email) existing.email = live.email;
          existing.planTier = initialPlanMeta.planTier ?? existing.planTier;
          existing.planLabel = initialPlanMeta.planLabel ?? existing.planLabel;
          existing.status = Object.keys(existing.cooldowns).length > 0 ? 'cooldown' : 'ready';
          existing.lastUsedAt = nowIso;
          existing.updatedAt = nowIso;
        }

        vault.write(existing.id, live);
        const previousId = options.previousAccountId || pool.activeAccountId;
        const keepPreviousActive = activeTurns[provider] > 0 && previousId && previousId !== existing.id;

        if (keepPreviousActive) {
          // A turn is currently running on the previous account: probe the newly added account's
          // quota directly (without needing it to stay active), then restore the previous OS login
          // so concurrent/subsequent turns stay consistent.
          const prevSnap = vault.read(previousId);
          if (prevSnap) {
            await adapters[provider].applySnapshot(prevSnap);
            pool.activeAccountId = previousId;
          } else {
            pool.activeAccountId = existing.id;
          }
          persistState();
        } else {
          pool.activeAccountId = existing.id;
          pool.pendingSwitchAccountId = null;
          persistState();

          for (const listener of switchListeners) {
            try {
              await listener({ provider, fromAccountId: previousId, toAccountId: existing.id, account: existing });
            } catch {
              // Listener failures never block account capture.
            }
          }
        }

        const capturedId = existing.id;
        const probePromise = prober.probeAccount({ provider, isActive: !keepPreviousActive, snapshot: live })
          .then((probeRes) => {
            if (!probeRes?.ok) return;
            const target = poolOf(provider).accounts.find((a) => a.id === capturedId);
            if (!target) return;
            target.usage = probeRes.usage;
            target.planTier = probeRes.usage.planTier ?? target.planTier;
            target.planLabel = probeRes.usage.planLabel ?? target.planLabel;
            target.cooldowns = {
              ...target.cooldowns,
              ...extractCooldownsFromUsage(provider, probeRes.usage, now().getTime()),
            };
            pruneAccountCooldowns(target, now().getTime());
            target.updatedAt = now().toISOString();
            persistState();
          })
          .catch(() => {});

        await Promise.race([
          probePromise,
          new Promise<void>((resolve) => setTimeout(resolve, 4_000).unref?.()),
        ]);

        return {
          outcome: isNew ? 'added' : 'updated',
          account: toSummary(pool, existing, now().getTime()),
          pool: getPoolView(provider),
        };
      });
    },

    async switchAccount(
      provider: ManagedProviderId,
      targetAccountId: string,
      options: { forceImmediate?: boolean } = {},
    ): Promise<SwitchAccountResult> {
      return withProviderLock(provider, async () => {
        const pool = poolOf(provider);
        const target = pool.accounts.find((a) => a.id === targetAccountId);
        if (!target) {
          throw new Error(`Account not found: ${targetAccountId}`);
        }
        if (!options.forceImmediate && activeTurns[provider] > 0 && pool.activeAccountId !== target.id) {
          pool.pendingSwitchAccountId = target.id;
          persistState();
          return {
            switched: false,
            queued: true,
            accountId: target.id,
            previousAccountId: pool.activeAccountId,
            alias: target.alias,
          };
        }
        return applySwitchUnlocked(provider, targetAccountId);
      });
    },

    updateAccount(
      provider: ManagedProviderId,
      accountId: string,
      patch: { alias?: string; enabled?: boolean; priority?: number },
    ): ManagedAccountSummary {
      const pool = poolOf(provider);
      const account = pool.accounts.find((a) => a.id === accountId);
      if (!account) throw new Error(`Account not found: ${accountId}`);
      if (typeof patch.alias === 'string' && patch.alias.trim()) {
        account.alias = patch.alias.trim().slice(0, 32);
      }
      if (typeof patch.enabled === 'boolean') {
        account.enabled = patch.enabled;
      }
      if (typeof patch.priority === 'number' && Number.isFinite(patch.priority)) {
        account.priority = Math.max(0, Math.round(patch.priority));
      }
      account.updatedAt = now().toISOString();
      persistState();
      return toSummary(pool, account, now().getTime());
    },

    removeAccount(provider: ManagedProviderId, accountId: string): boolean {
      const pool = poolOf(provider);
      const index = pool.accounts.findIndex((a) => a.id === accountId);
      if (index < 0) return false;
      pool.accounts.splice(index, 1);
      vault.remove(accountId);
      if (pool.activeAccountId === accountId) {
        pool.activeAccountId = pool.accounts[0]?.id ?? null;
      }
      if (pool.pendingSwitchAccountId === accountId) {
        pool.pendingSwitchAccountId = null;
      }
      if (pool.roundRobinCursor === accountId) {
        pool.roundRobinCursor = null;
      }
      persistState();
      return true;
    },

    /** Records a fresh usage snapshot from a normal turn or plan-usage refresh onto the active account. */
    recordActiveAccountUsage(provider: ManagedProviderId, usage: PlanUsage): void {
      const pool = poolOf(provider);
      if (!pool.activeAccountId) return;
      const active = pool.accounts.find((a) => a.id === pool.activeAccountId);
      if (!active) return;
      const nowMs = now().getTime();
      active.usage = usage;
      active.planTier = usage.planTier ?? active.planTier;
      active.planLabel = usage.planLabel ?? active.planLabel;
      const derivedWalls = extractCooldownsFromUsage(provider, usage, nowMs);
      // Merge newly detected exhausted buckets and clear walls for buckets that now have > 0% remaining.
      for (const [k, v] of Object.entries(derivedWalls)) {
        active.cooldowns[k] = v;
      }
      for (const bucketKey of Object.keys(active.cooldowns) as BucketKey[]) {
        const win = readBucketWindow(usage, bucketKey);
        const left = windowRemainingPct(win, nowMs);
        if (left !== null && left > 0) {
          delete active.cooldowns[bucketKey];
        }
      }
      pruneAccountCooldowns(active, nowMs);
      active.updatedAt = new Date(nowMs).toISOString();
      persistState();
    },

    /**
     * Refreshes quota & reset times across all accounts (or one specific account)
     * in parallel without disturbing the active OS credentials.
     * Enforces the `refreshCooldownSeconds` safety guard on full-pool refreshes.
     */
    async refreshAccountsUsage(
      provider: ManagedProviderId,
      options: { accountId?: string; bypassCooldown?: boolean } = {},
    ): Promise<RefreshAccountsResult> {
      const pool = poolOf(provider);
      const nowMs = now().getTime();

      if (!options.accountId && !options.bypassCooldown) {
        const untilMs = getRefreshCooldownUntilMs(pool, nowMs);
        if (untilMs !== null) {
          return {
            pool: getPoolView(provider),
            throttled: true,
            retryAfterSec: Math.max(1, Math.ceil((untilMs - nowMs) / 1_000)),
          };
        }
        pool.lastRefreshAllAt = new Date(nowMs).toISOString();
        persistState();
      }

      const targets = options.accountId
        ? pool.accounts.filter((a) => a.id === options.accountId)
        : [...pool.accounts];

      await Promise.all(
        targets.map(async (account) => {
          const isActive = pool.activeAccountId === account.id;
          let snapshot = vault.read(account.id);
          if (isActive) {
            try {
              const liveSnap = await adapters[provider].captureCurrent();
              if (
                liveSnap
                && (!account.email || !liveSnap.email || liveSnap.email.trim().toLowerCase() === account.email.trim().toLowerCase())
              ) {
                vault.write(account.id, liveSnap);
                snapshot = liveSnap;
              }
            } catch {
              // Keep existing snapshot if OS credential read fails.
            }
          }
          const result: AccountProbeResult = await prober.probeAccount({ provider, isActive, snapshot });
          const tsMs = now().getTime();
          if (result.ok) {
            account.usage = result.usage;
            account.planTier = result.usage.planTier ?? account.planTier;
            account.planLabel = result.usage.planLabel ?? account.planLabel;
            if (account.status === 'auth_expired') account.status = 'ready';
            const derivedWalls = extractCooldownsFromUsage(provider, result.usage, tsMs);
            for (const [k, v] of Object.entries(derivedWalls)) {
              account.cooldowns[k] = v;
            }
            for (const bucketKey of Object.keys(account.cooldowns) as BucketKey[]) {
              const win = readBucketWindow(result.usage, bucketKey);
              const left = windowRemainingPct(win, tsMs);
              if (left !== null && left > 0) {
                delete account.cooldowns[bucketKey];
              }
            }
            pruneAccountCooldowns(account, tsMs);
            account.updatedAt = new Date(tsMs).toISOString();
          } else if (result.authExpired) {
            account.status = 'auth_expired';
            account.updatedAt = new Date(tsMs).toISOString();
          }
        }),
      );

      persistState();
      return {
        pool: getPoolView(provider),
        throttled: false,
        retryAfterSec: 0,
      };
    },

    /**
     * Runs right before a turn starts:
     *  - Honors explicit `requestedAccountId` (new session account choice or scheduled resume target)
     *  - Applies `per_new_session_rotate` for brand-new sessions
     *  - Applies `round_robin` or proactive threshold/cooldown switching when `autoRotate` is enabled
     */
    async prepareAccountForTurn(input: {
      provider: ManagedProviderId;
      model?: string | null;
      isNewSession: boolean;
      requestedAccountId?: string | null;
    }): Promise<{ switched: boolean; fromAlias: string | null; toAlias: string | null; accountId: string | null; reason: string | null }> {
      return withProviderLock(input.provider, async () => {
        const pool = poolOf(input.provider);
        if (pool.accounts.length === 0) {
          return { switched: false, fromAlias: null, toAlias: null, accountId: null, reason: null };
        }
        const nowMs = now().getTime();
        const bucket = resolveBucketForModel(input.provider, input.model);
        const current = pool.accounts.find((a) => a.id === pool.activeAccountId) ?? null;

        // 1. Explicit account requested (new session selection or scheduled shortest-reset resume)
        if (input.requestedAccountId) {
          const requested = pool.accounts.find((a) => a.id === input.requestedAccountId);
          if (requested && requested.id !== pool.activeAccountId && vault.has(requested.id)) {
            await applySwitchUnlocked(input.provider, requested.id);
            return {
              switched: true,
              fromAlias: current?.alias ?? null,
              toAlias: requested.alias,
              accountId: requested.id,
              reason: 'requested',
            };
          }
          return { switched: false, fromAlias: null, toAlias: current?.alias ?? null, accountId: pool.activeAccountId, reason: null };
        }

        if (pool.accounts.length < 2) {
          return { switched: false, fromAlias: null, toAlias: current?.alias ?? null, accountId: pool.activeAccountId, reason: null };
        }

        // Safety guard: block rapid *optional* automatic switches within `minAutoSwitchIntervalMinutes`.
        // naru (2026-12-11, user's call): leaving an account that hit its limit is never held back —
        // the guard kept a turn on a walled account (or waited hours) while another one had room.
        const guarded = getAutoSwitchBlockedUntilMs(pool, nowMs) !== null;

        // 2. Multi-session rotation on brand-new session
        if (!guarded && input.isNewSession && pool.policy.multiSessionMode === 'per_new_session_rotate') {
          const exclude = current && pool.policy.strategy === 'round_robin' ? new Set([current.id]) : undefined;
          const next = pickNextCandidate(pool, bucket, { excludeIds: exclude, requireAboveThreshold: true })
            ?? pickNextCandidate(pool, bucket);
          if (next && next.id !== pool.activeAccountId) {
            await applySwitchUnlocked(input.provider, next.id);
            pool.lastAutoSwitchAt = new Date(nowMs).toISOString();
            persistState();
            return {
              switched: true,
              fromAlias: current?.alias ?? null,
              toAlias: next.alias,
              accountId: next.id,
              reason: 'new_session_rotate',
            };
          }
        }

        // 3. Round-robin strategy per turn
        if (!guarded && pool.policy.autoRotate && pool.policy.strategy === 'round_robin') {
          const exclude = current ? new Set([current.id]) : undefined;
          const next = pickNextCandidate(pool, bucket, { excludeIds: exclude, requireAboveThreshold: true });
          if (next && next.id !== pool.activeAccountId) {
            await applySwitchUnlocked(input.provider, next.id);
            pool.lastAutoSwitchAt = new Date(nowMs).toISOString();
            persistState();
            return {
              switched: true,
              fromAlias: current?.alias ?? null,
              toAlias: next.alias,
              accountId: next.id,
              reason: 'round_robin',
            };
          }
        }

        // 4. Proactive switch when current account is walled or below configured threshold
        if (pool.policy.autoRotate && current) {
          const currentWalled = isAccountWalledForBucket(current, bucket, nowMs) || current.status === 'auth_expired';
          const currentLow = pool.policy.thresholdPct > 0
            && remainingPctForBucket(current, bucket, nowMs) <= pool.policy.thresholdPct;
          if (currentWalled || (currentLow && !guarded)) {
            const next = pickNextCandidate(pool, bucket, {
              excludeIds: new Set([current.id]),
              requireAboveThreshold: currentLow,
            });
            if (next) {
              await applySwitchUnlocked(input.provider, next.id);
              pool.lastAutoSwitchAt = new Date(nowMs).toISOString();
              persistState();
              return {
                switched: true,
                fromAlias: current.alias,
                toAlias: next.alias,
                accountId: next.id,
                reason: currentWalled ? 'cooldown_wall' : 'threshold',
              };
            }
          }
        }

        return { switched: false, fromAlias: null, toAlias: current?.alias ?? null, accountId: pool.activeAccountId, reason: guarded ? 'switch_cooldown_guard' : null };
      });
    },

    beginTurn(provider: ManagedProviderId): void {
      activeTurns[provider] += 1;
    },

    async endTurn(provider: ManagedProviderId): Promise<SwitchAccountResult | null> {
      activeTurns[provider] = Math.max(0, activeTurns[provider] - 1);
      if (activeTurns[provider] > 0) return null;
      const pool = poolOf(provider);
      if (!pool.pendingSwitchAccountId) return null;
      const pendingId = pool.pendingSwitchAccountId;
      return withProviderLock(provider, async () => {
        if (activeTurns[provider] > 0) return null;
        if (poolOf(provider).pendingSwitchAccountId !== pendingId) return null;
        return applySwitchUnlocked(provider, pendingId).catch(() => null);
      });
    },

    /**
     * Called when a running turn stops due to quota/rate limit.
     * Sets a cooldown wall on the active account's target bucket, selects the best
     * eligible backup account, and switches immediately if available; otherwise
     * returns the soonest reset account across the entire pool for auto-resume.
     */
    async rotateAfterLimit(input: {
      provider: ManagedProviderId;
      model?: string | null;
      resetsAtMs?: number | null;
      limitWindow?: LimitWindow | null;
      swapsSoFar: number;
      triedAccountIds?: Set<string>;
      /**
       * The account the stopped turn actually ran on. naru (2026-12-11): several
       * conversations hit the wall together; the first one moves the active account,
       * so the active account is no longer the exhausted one for the others.
       */
      fromAccountId?: string | null;
    }): Promise<RotateDecisionResult> {
      return withProviderLock(input.provider, async () => {
        const pool = poolOf(input.provider);
        const nowMs = now().getTime();
        const bucket = resolveBucketForModel(input.provider, input.model);
        const wallBucket: BucketKey = input.limitWindow === 'weekly'
          ? (companionWeeklyBucket(input.provider, bucket) ?? bucket)
          : bucket;
        const current = pool.accounts.find((a) => a.id === pool.activeAccountId) ?? null;
        const exhausted = (input.fromAccountId
          ? pool.accounts.find((a) => a.id === input.fromAccountId)
          : null) ?? current;

        // Record cooldown wall on the exhausted account.
        let cooldownUntil: string | null = null;
        if (exhausted) {
          const wallMs = input.resetsAtMs && input.resetsAtMs > nowMs
            ? input.resetsAtMs
            : (soonestFutureResetMsOfAccount(exhausted, nowMs) ?? nowMs + FALLBACK_COOLDOWN_MS);
          cooldownUntil = new Date(wallMs).toISOString();
          exhausted.cooldowns[wallBucket] = cooldownUntil;
          if (exhausted.status !== 'auth_expired') exhausted.status = 'cooldown';
          exhausted.updatedAt = new Date(nowMs).toISOString();
          persistState();
        }

        const soonestReset = pool.policy.resumeShortestReset
          ? findSoonestResetAccount(input.provider, bucket)
          : null;

        if (pool.accounts.length < 2) {
          return { rotated: false, reason: 'single_account', soonestReset };
        }
        if (!pool.policy.autoRotate) {
          return { rotated: false, reason: 'disabled', soonestReset };
        }
        // Another turn already moved off the exhausted account: follow the active one
        // (no second switch, so neither the switch guard nor the wall applies to it).
        if (exhausted && current && exhausted.id !== current.id && !input.triedAccountIds?.has(current.id)) {
          const others = new Set(pool.accounts.filter((a) => a.id !== current.id).map((a) => a.id));
          if (pickNextCandidate(pool, bucket, { excludeIds: others })) {
            return {
              rotated: true,
              fromAccountId: exhausted.id,
              fromAlias: exhausted.alias,
              toAccountId: current.id,
              toAlias: current.alias,
              cooldownUntil,
            };
          }
        }
        const maxSwaps = Math.max(1, pool.accounts.length - 1);
        if (input.swapsSoFar >= maxSwaps) {
          return { rotated: false, reason: 'max_swaps_reached', soonestReset };
        }

        const excludeIds = new Set<string>(input.triedAccountIds ?? []);
        if (current) excludeIds.add(current.id);
        if (exhausted) excludeIds.add(exhausted.id);

        const next = pickNextCandidate(pool, bucket, { excludeIds });
        if (!next) {
          return { rotated: false, reason: 'all_exhausted', soonestReset };
        }

        await applySwitchUnlocked(input.provider, next.id);
        pool.lastAutoSwitchAt = new Date(nowMs).toISOString();
        persistState();
        return {
          rotated: true,
          fromAccountId: exhausted?.id ?? null,
          fromAlias: exhausted?.alias ?? null,
          toAccountId: next.id,
          toAlias: next.alias,
          cooldownUntil,
        };
      });
    },

    findSoonestResetAccount,
  };
}

export type ProviderAccountsService = ReturnType<typeof createProviderAccountsService>;
