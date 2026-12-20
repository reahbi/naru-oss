import type { ProviderAuthStatus } from '@/shared/types.js';
import type { ManagedProviderId, ProviderAccountPoolView } from '@/modules/provider-accounts/account-pool.types.js';

import {
  getClaudePlanUsageAuthStatus,
  readClaudePlanMeta,
  type ClaudePlanMeta,
} from './claude-plan-meta.js';
import {
  getCodexPlanUsageAuthStatus,
  readCodexLocalPlanMeta,
  type CodexLocalPlanMeta,
} from './codex-plan-usage.js';
import { getGeminiPlanUsageAuthStatus } from './gemini-plan-usage.js';
import type { PlanUsage, PlanUsageService, PlanUsageState } from './plan-usage.service.js';

export type OverviewProviderId = 'claude' | 'gemini' | 'codex';
export type OverviewRefreshTarget = OverviewProviderId | 'gateway';

export type GatewayPlanUsageAccount = {
  id: string;
  email: string | null;
  plan: string | null;
  used: number;
  /** Null when the plan uses a shared credit pool with no per-user limit. */
  limit: number | null;
  remaining: number | null;
  leftPct: number | null;
  resetsAt: string | null;
  state: 'ok' | 'resting';
  detail: string | null;
};

/** Neutral credit summary for an optional model gateway (supplied only when configured). */
export type GatewayPlanUsage = {
  name: string;
  modelPrefix: string;
  planLabel: string | null;
  used: number;
  limit: number | null;
  remaining: number | null;
  leftPct: number | null;
  resetsAt: string | null;
  accounts: GatewayPlanUsageAccount[];
  fetchedAt: string;
};

export type ProviderPlanOverviewItem = {
  provider: OverviewProviderId;
  displayName: string;
  installed: boolean;
  authenticated: boolean;
  /** True when the provider is installed, authenticated via subscription, and on a paid tier. */
  activePaid: boolean;
  planTier: string | null;
  planLabel: string | null;
  available: boolean;
  usage: PlanUsage | null;
  status: 'ready' | 'needs_refresh' | 'unavailable';
  /** Multi-account pool summary for providers with saved accounts (Gemini / Claude). */
  accountPool?: ProviderAccountPoolView | null;
};

export type PlanUsageOverviewResponse = {
  providers: ProviderPlanOverviewItem[];
  gateway?: GatewayPlanUsage | null;
  fetchedAt: string;
};

export type PlanUsageOverviewDeps = {
  services: Record<OverviewProviderId, PlanUsageService>;
  getAuthStatus?: (provider: OverviewProviderId) => Promise<ProviderAuthStatus | null>;
  getClaudeMeta?: (opts?: { forceRefresh?: boolean }) => Promise<ClaudePlanMeta>;
  getCodexLocalMeta?: () => Promise<CodexLocalPlanMeta>;
  getAccountPool?: (provider: ManagedProviderId) => ProviderAccountPoolView | null;
  getGatewayUsage?: (opts?: { refresh?: boolean; afterTurn?: boolean }) => Promise<GatewayPlanUsage | null>;
  now?: () => Date;
};

const DISPLAY_NAMES: Record<OverviewProviderId, string> = {
  claude: 'Claude',
  gemini: 'Gemini',
  codex: 'Codex',
};

const PROVIDER_ORDER: OverviewProviderId[] = ['claude', 'gemini', 'codex'];

function defaultAuthReader(provider: OverviewProviderId): Promise<ProviderAuthStatus | null> {
  if (provider === 'claude') return getClaudePlanUsageAuthStatus();
  if (provider === 'gemini') return getGeminiPlanUsageAuthStatus();
  return getCodexPlanUsageAuthStatus();
}

function hasUsageWindows(usage: PlanUsage | null | undefined): usage is PlanUsage {
  return Boolean(usage && (usage.fiveHour || usage.weekly || usage.models.length > 0));
}

function isSubscriptionAuth(provider: OverviewProviderId, auth: ProviderAuthStatus | null): boolean {
  if (!auth) return true;
  if (!auth.installed || !auth.authenticated) return false;
  if (auth.method === 'api_key' || auth.method === 'vertex_ai' || auth.method === 'adc') {
    return false;
  }
  if (provider === 'gemini' && auth.method && auth.method !== 'agy_cli' && auth.method !== 'credentials_file') {
    return false;
  }
  return true;
}

export async function buildPlanUsageOverview(
  deps: PlanUsageOverviewDeps,
  options: {
    refresh?: boolean;
    targetProvider?: OverviewRefreshTarget | null;
    afterTurn?: boolean;
    waitForInFlight?: boolean;
  } = {},
): Promise<PlanUsageOverviewResponse> {
  const now = deps.now ?? (() => new Date());
  const getAuthStatus = deps.getAuthStatus ?? defaultAuthReader;
  const getClaudeMeta = deps.getClaudeMeta ?? ((opts) => readClaudePlanMeta(opts));
  const getCodexLocalMeta = deps.getCodexLocalMeta ?? (() => readCodexLocalPlanMeta());

  const shouldRefresh = (provider: OverviewProviderId) =>
    Boolean(options.refresh && (!options.targetProvider || options.targetProvider === provider));
  const shouldRefreshGateway = Boolean(
    options.refresh && (!options.targetProvider || options.targetProvider === 'gateway' || options.targetProvider === 'claude'),
  );
  const shouldWaitForInFlight = Boolean(options.afterTurn || options.waitForInFlight);
  const readPoolField = (provider: OverviewProviderId) => {
    const accountPool = (provider === 'gemini' || provider === 'claude') && deps.getAccountPool
      ? deps.getAccountPool(provider)
      : null;
    return accountPool && accountPool.accounts.length > 0 ? { accountPool } : {};
  };

  const gatewayPromise = deps.getGatewayUsage
    ? deps.getGatewayUsage({ refresh: shouldRefreshGateway, afterTurn: Boolean(options.afterTurn) }).catch(() => null)
    : Promise.resolve(null);

  const items = await Promise.all(
    PROVIDER_ORDER.map(async (provider): Promise<ProviderPlanOverviewItem> => {
      const service = deps.services[provider];
      const auth = await getAuthStatus(provider).catch(() => null);
      const installed = auth ? auth.installed : true;
      const authenticated = auth ? auth.authenticated : false;
      const subscriptionOk = isSubscriptionAuth(provider, auth);

      if (!subscriptionOk) {
        return {
          provider,
          displayName: DISPLAY_NAMES[provider],
          installed,
          authenticated,
          activePaid: false,
          planTier: null,
          planLabel: null,
          available: false,
          usage: null,
          status: 'unavailable',
        };
      }

      if (provider === 'claude') {
        const [meta, state] = await Promise.all([
          getClaudeMeta({ forceRefresh: shouldRefresh('claude') }).catch((): ClaudePlanMeta => ({
            planTier: null,
            planLabel: null,
            isPaid: null,
          })),
          shouldRefresh('claude')
            ? service.refreshNow({ waitMs: 12_000 })
            : service.get({ waitMs: shouldWaitForInFlight ? 12_000 : 4_000, waitForInFlight: shouldWaitForInFlight }),
        ]);

        const usage = state.available && hasUsageWindows(state.usage)
          ? {
            ...state.usage,
            planLabel: state.usage.planLabel ?? meta.planLabel,
            planTier: state.usage.planTier ?? meta.planTier,
            isPaid: state.usage.isPaid ?? meta.isPaid,
          }
          : null;

        const isPaid = meta.isPaid ?? usage?.isPaid ?? (usage ? true : null);
        const activePaid = Boolean(installed && (auth ? authenticated : Boolean(usage)) && isPaid === true);

        return {
          provider,
          displayName: DISPLAY_NAMES[provider],
          installed,
          authenticated: auth ? authenticated : Boolean(usage),
          activePaid,
          planTier: usage?.planTier ?? meta.planTier,
          planLabel: usage?.planLabel ?? meta.planLabel,
          available: Boolean(usage),
          usage,
          status: usage ? 'ready' : activePaid ? 'needs_refresh' : 'unavailable',
          ...readPoolField('claude'),
        };
      }

      if (provider === 'gemini') {
        const state: PlanUsageState = shouldRefresh('gemini')
          ? await service.refreshNow({ waitMs: 25_000 })
          : await service.get({
            waitMs: shouldWaitForInFlight ? 15_000 : 4_000,
            waitForInFlight: shouldWaitForInFlight,
          });

        const usage = state.available && hasUsageWindows(state.usage) ? state.usage : null;
        const poolField = readPoolField('gemini');
        const activePoolAcc = poolField.accountPool?.accounts.find((acc) => acc.active) ?? null;
        const planTier = usage?.planTier ?? activePoolAcc?.planTier ?? null;
        const planLabel = usage?.planLabel ?? activePoolAcc?.planLabel ?? null;
        const explicitPaid = usage?.isPaid ?? null;

        // Antigravity CLI (`agy`) keeps `probeOnRead: false` so opening the screen
        // never spawns a ~300MB PTY idly. When signed in with no cached probe yet,
        // surface it as `needs_refresh` so the user can fetch it with one click;
        // once probed, an explicit `Free` tier hides it from paid-only views.
        const isSignedIn = auth ? authenticated : Boolean(usage);
        const activePaid = Boolean(installed && isSignedIn && explicitPaid !== false);

        return {
          provider,
          displayName: DISPLAY_NAMES[provider],
          installed,
          authenticated: isSignedIn,
          activePaid,
          planTier,
          planLabel,
          available: Boolean(usage),
          usage,
          status: usage ? 'ready' : activePaid ? 'needs_refresh' : 'unavailable',
          ...poolField,
        };
      }

      // Codex
      const localMeta = await getCodexLocalMeta().catch((): CodexLocalPlanMeta => ({
        planTier: null,
        planLabel: null,
        isPaid: null,
        isApiKeyOnly: false,
      }));

      if (localMeta.isApiKeyOnly) {
        return {
          provider,
          displayName: DISPLAY_NAMES[provider],
          installed,
          authenticated,
          activePaid: false,
          planTier: null,
          planLabel: null,
          available: false,
          usage: null,
          status: 'unavailable',
        };
      }

      // Avoid spawning `codex app-server` on passive page loads when the local
      // JWT already confirms the account is on the free tier; explicit refresh
      // still re-checks in case the user upgraded recently.
      let state: PlanUsageState;
      if (shouldRefresh('codex')) {
        state = await service.refreshNow({ waitMs: 10_000 });
      } else if (localMeta.isPaid === false) {
        state = service.getCached() ?? { available: false, usage: null, reason: 'no-plan' };
      } else {
        state = await service.get({ waitMs: 4_000, waitForInFlight: shouldWaitForInFlight });
      }

      const usage = state.available && hasUsageWindows(state.usage)
        ? {
          ...state.usage,
          planLabel: state.usage.planLabel ?? localMeta.planLabel,
          planTier: state.usage.planTier ?? localMeta.planTier,
          isPaid: state.usage.isPaid ?? localMeta.isPaid,
        }
        : null;

      const isPaid = usage?.isPaid ?? localMeta.isPaid;
      const isSignedIn = auth ? authenticated : Boolean(usage);
      const activePaid = Boolean(installed && isSignedIn && isPaid === true);

      return {
        provider,
        displayName: DISPLAY_NAMES[provider],
        installed,
        authenticated: isSignedIn,
        activePaid,
        planTier: usage?.planTier ?? localMeta.planTier,
        planLabel: usage?.planLabel ?? localMeta.planLabel,
        available: Boolean(usage),
        usage,
        status: usage ? 'ready' : activePaid ? 'needs_refresh' : 'unavailable',
      };
    }),
  );

  const gateway = await gatewayPromise;

  return {
    providers: items,
    ...(gateway ? { gateway } : {}),
    fetchedAt: now().toISOString(),
  };
}
