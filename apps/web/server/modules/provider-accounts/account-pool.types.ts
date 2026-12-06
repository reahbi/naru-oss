import type { PlanUsage } from '@/modules/plan-usage/plan-usage.service.js';

/** Providers that support naru's multi-account vault and rotation pool. */
export type ManagedProviderId = 'gemini' | 'claude';

export const MANAGED_ACCOUNT_PROVIDERS: readonly ManagedProviderId[] = ['gemini', 'claude'] as const;

export function isManagedProviderId(value: unknown): value is ManagedProviderId {
  return value === 'gemini' || value === 'claude';
}

export type RotationStrategy = 'sticky' | 'round_robin';
export type RotationPriorityMode = 'most_remaining' | 'order' | 'soonest_reset';
export type MultiSessionRotationMode = 'shared_active' | 'per_new_session_rotate';
export type AccountHealthStatus = 'ready' | 'cooldown' | 'auth_expired';

export type RotationPolicy = {
  /** Automatically rotate to the next eligible account when the active account hits a quota limit. */
  autoRotate: boolean;
  /** `sticky` keeps the active account until limited (best for prompt cache); `round_robin` spreads turns across accounts. */
  strategy: RotationStrategy;
  /** How to rank eligible backup accounts. */
  priorityMode: RotationPriorityMode;
  /** Rotate proactively when 5h remaining pct <= thresholdPct (0 = rotate only on actual limit hit). */
  thresholdPct: number;
  /** How multiple sessions share or rotate accounts (`shared_active` vs `per_new_session_rotate`). */
  multiSessionMode: MultiSessionRotationMode;
  /** When all accounts are exhausted, schedule limit-resume on the account with the soonest reset time. */
  resumeShortestReset: boolean;
  /** Safety guard: minimum minutes between automatic account switches (0 = disabled, default 10). */
  minAutoSwitchIntervalMinutes: number;
  /** Safety guard: minimum seconds between "refresh all accounts" API probes (0 = disabled, default 60). */
  refreshCooldownSeconds: number;
};

export const DEFAULT_ROTATION_POLICY: RotationPolicy = {
  autoRotate: true,
  strategy: 'sticky',
  priorityMode: 'most_remaining',
  thresholdPct: 0,
  multiSessionMode: 'shared_active',
  resumeShortestReset: true,
  minAutoSwitchIntervalMinutes: 10,
  refreshCooldownSeconds: 60,
};

export type ManagedAccount = {
  id: string;
  provider: ManagedProviderId;
  alias: string;
  email: string | null;
  planTier: string | null;
  planLabel: string | null;
  priority: number;
  enabled: boolean;
  status: AccountHealthStatus;
  /** Bucket key (e.g. `gemini_5h`, `claude_gpt_weekly`, `claude_5h`) -> ISO reset timestamp. */
  cooldowns: Record<string, string>;
  /** Last known usage reading for this account (5h, weekly, per-model windows + resetsAt). */
  usage: PlanUsage | null;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ProviderAccountPoolState = {
  provider: ManagedProviderId;
  activeAccountId: string | null;
  /** Queued manual switch requested while a turn was running; applied right when the turn finishes. */
  pendingSwitchAccountId: string | null;
  /** Round-robin cursor (last rotated account id). */
  roundRobinCursor: string | null;
  /** Timestamp of the last automatic account switch (ISO), for safety-guard throttling. */
  lastAutoSwitchAt: string | null;
  /** Timestamp of the last batch "refresh all accounts" probe (ISO), for safety-guard throttling. */
  lastRefreshAllAt: string | null;
  policy: RotationPolicy;
  accounts: ManagedAccount[];
};

export type AllProviderAccountsState = {
  version: 1;
  providers: Record<ManagedProviderId, ProviderAccountPoolState>;
};

/**
 * Secret credential snapshot stored ONLY inside the encrypted vault file,
 * never in SQLite, API responses, or logs.
 */
export type GeminiCredentialSnapshot = {
  provider: 'gemini';
  email: string | null;
  keychainSecret: string | null;
  oauthCredsRaw: string | null;
  antigravityTokenRaw: string | null;
  googleAccountsRaw: string | null;
  settingsAuthType: string | null;
  capturedAt: string;
};

export type ClaudeCredentialSnapshot = {
  provider: 'claude';
  email: string | null;
  keychainSecret: string | null;
  credentialsFileRaw: string | null;
  oauthAccountRaw: string | null;
  capturedAt: string;
};

export type ProviderCredentialSnapshot = GeminiCredentialSnapshot | ClaudeCredentialSnapshot;

/** Public summary returned to the UI (both Settings and PlanUsageOverview). */
export type ManagedAccountSummary = {
  id: string;
  provider: ManagedProviderId;
  alias: string;
  email: string | null;
  planTier: string | null;
  planLabel: string | null;
  priority: number;
  enabled: boolean;
  active: boolean;
  pendingSwitch: boolean;
  status: AccountHealthStatus;
  cooldowns: Record<string, string>;
  /** Earliest future cooldown reset across active walls (ISO), if any. */
  soonestResetAt: string | null;
  usage: PlanUsage | null;
  lastUsedAt: string | null;
};

export type ProviderAccountPoolView = {
  provider: ManagedProviderId;
  activeAccountId: string | null;
  pendingSwitchAccountId: string | null;
  /** ISO timestamp until which automatic switching is paused by the safety guard, if active. */
  autoSwitchBlockedUntil: string | null;
  /** ISO timestamp until which batch refresh-all is cooled down by the safety guard, if active. */
  refreshCooldownUntil: string | null;
  policy: RotationPolicy;
  accounts: ManagedAccountSummary[];
};
