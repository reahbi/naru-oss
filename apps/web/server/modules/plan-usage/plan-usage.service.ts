/**
 * naru: how much of the Claude plan is left on this computer's account — the
 * 5-hour and weekly windows (plus per-model weekly windows when the plan has
 * them), shown in the composer.
 *
 * The numbers come from the SDK's `/usage` control request, which only a
 * running Claude process can answer. They are read at the end of every turn
 * (the turn's own process) and, when the screen asks and the last reading is
 * old, from a short probe process that sends no prompt (no tokens, no session
 * file). The last reading is kept across restarts.
 */

export type PlanUsageWindow = { usedPct: number; resetsAt: string | null };
export type PlanUsageModelWindow = PlanUsageWindow & { name: string };

export type PlanUsage = {
  fiveHour: PlanUsageWindow | null;
  weekly: PlanUsageWindow | null;
  models: PlanUsageModelWindow[];
  fetchedAt: string;
  modelWindow?: 'weekly' | 'daily';
  /** Human-readable subscription tier label (e.g. "Max 20x", "AI Pro", "Plus"). */
  planLabel?: string | null;
  /** Normalized subscription tier identifier (e.g. "max_20x", "ai_pro", "plus", "free"). */
  planTier?: string | null;
  /** Whether the account is on a paid subscription tier (null when unknown). */
  isPaid?: boolean | null;
};

export type PlanUsageState =
  | { available: true; usage: PlanUsage }
  | { available: false; usage: null; reason: 'no-plan' | 'unknown' };

/** The `/usage` response, or what a process answers before it has read the usage endpoint. */
export type RawUsageResponse = {
  rate_limits_available?: boolean;
  rate_limits?: Record<string, unknown> | null;
} | null | undefined;

export type UsageReader = () => Promise<RawUsageResponse>;

const USAGE_METHOD = 'usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET';

/** The SDK query's experimental `/usage` method, or null when this SDK version has none. */
export function usageReaderOf(queryInstance: unknown): UsageReader | null {
  const method = (queryInstance as Record<string, unknown> | null)?.[USAGE_METHOD];
  return typeof method === 'function' ? () => method.call(queryInstance) as Promise<RawUsageResponse> : null;
}

/** 0–100 with one decimal, so a barely used window does not read as untouched. */
function readPct(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, Math.round(value * 10) / 10));
}

function readResetIso(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) {
    return value;
  }
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const ms = value > 1e12 ? value : value * 1000;
    return new Date(ms).toISOString();
  }
  return null;
}

function readWindow(value: unknown): PlanUsageWindow | null {
  if (!value || typeof value !== 'object') return null;
  const window = value as Record<string, unknown>;
  const usedPct = readPct(window.utilization);
  if (usedPct === null) return null;
  return { usedPct, resetsAt: readResetIso(window.resets_at ?? window.resetsAt) };
}

/**
 * The per-model weekly rows of the usage endpoint's own `limits[]`, which the
 * response carries next to the named windows. The CLI fills `model_scoped`
 * only for models on a feature-flag allowlist it may not have loaded yet, so
 * a reading without `model_scoped` falls back to these.
 */
function scopedRowsOf(rows: unknown): PlanUsageModelWindow[] {
  if (!Array.isArray(rows)) return [];
  return rows
    .map((row) => {
      if (!row || typeof row !== 'object') return null;
      const entry = row as Record<string, unknown>;
      if (entry.kind !== 'weekly_scoped') return null;
      const name = ((entry.scope as Record<string, unknown> | null)?.model as Record<string, unknown> | null)?.display_name;
      const window = readWindow({ utilization: entry.percent, resets_at: entry.resets_at });
      return window && typeof name === 'string' && name ? { name, ...window } : null;
    })
    .filter((entry): entry is PlanUsageModelWindow => entry !== null);
}

/** The label the CLI gives the weekly window of the models outside the shared week (Fable). */
const OVERAGE_INCLUDED_MODEL_NAME = 'Fable';

/**
 * The Fable weekly window from a turn's `rate_limit_event`. Only a turn on
 * Fable gets it (`unifiedWindows.seven_day_overage_included`, utilization
 * 0–1, reset in epoch seconds), and when the usage endpoint is rate limited
 * it is the only place the number shows up at all.
 */
export function modelWindowFromRateLimitEvent(message: unknown): PlanUsageModelWindow | null {
  const record = message as Record<string, unknown> | null;
  if (!record || record.type !== 'rate_limit_event') return null;
  const windows = (record.rate_limit_info as Record<string, unknown> | undefined)?.unifiedWindows as Record<string, unknown> | undefined;
  const window = windows?.seven_day_overage_included as Record<string, unknown> | undefined;
  if (!window || typeof window.utilization !== 'number') return null;
  const usedPct = readPct(window.utilization * 100);
  if (usedPct === null) return null;
  const resetsAt = typeof window.resetsAt === 'number' && Number.isFinite(window.resetsAt)
    ? new Date(window.resetsAt * 1000).toISOString()
    : null;
  return { name: OVERAGE_INCLUDED_MODEL_NAME, usedPct, resetsAt };
}

/**
 * The windows naru shows, from a `/usage` response. `null` while the process
 * has not read the usage endpoint yet (`rate_limits: null`); `'no-plan'` for
 * API-key, Bedrock and Vertex logins, which have no plan limits.
 */
export function normalizePlanUsage(response: RawUsageResponse, now: Date = new Date()): PlanUsage | 'no-plan' | null {
  if (!response || typeof response !== 'object') return null;
  if (response.rate_limits_available === false) return 'no-plan';
  const limits = response.rate_limits;
  if (!limits || typeof limits !== 'object') return null;
  const fiveHour = readWindow(limits.five_hour);
  const weekly = readWindow(limits.seven_day);
  const models = Array.isArray(limits.model_scoped)
    ? limits.model_scoped
      .map((entry) => {
        const window = readWindow(entry);
        const name = (entry as Record<string, unknown> | null)?.display_name;
        return window && typeof name === 'string' && name ? { name, ...window } : null;
      })
      .filter((entry): entry is PlanUsageModelWindow => entry !== null)
    : scopedRowsOf(limits.limits);
  if (!fiveHour && !weekly && models.length === 0) return null;
  return { fiveHour, weekly, models, fetchedAt: now.toISOString() };
}

type Store = { load(): PlanUsageState | null; save(state: PlanUsageState): void; clear?: () => void };

export type PlanUsageServiceOptions = {
  store: Store;
  /** Starts a promptless CLI process and reads usage from it. */
  probe: () => Promise<unknown>;
  /** Custom normalizer for non-Claude providers; defaults to Claude's normalizePlanUsage. */
  normalize?: (response: unknown, now: Date) => PlanUsage | 'no-plan' | null;
  now?: () => Date;
  /** A reading older than this is refreshed when the screen asks. */
  staleMs?: number;
  /** At most one probe process per this long, whatever the screen asks. */
  minProbeIntervalMs?: number;
  /** How long a turn's process gets to answer `/usage`. */
  readTimeoutMs?: number;
  /** Default wait duration when no cached reading exists yet. */
  defaultWaitMs?: number;
  /** Whether `get()` may spawn a probe when cached data is missing/stale. Defaults to true. */
  probeOnRead?: boolean;
  /** Minimum interval between explicit user-triggered refreshes. Defaults to 5s. */
  manualRefreshMinIntervalMs?: number;
  /**
   * A reading with no per-model windows keeps the last ones until they reset.
   * Claude's readings often carry none (the usage endpoint is rate limited and
   * the CLI falls back to response headers, which name Fable only on a Fable
   * turn), so without this the next Opus turn would wipe the Fable window.
   */
  keepModelsUntilReset?: boolean;
  /** Optional listener invoked whenever a fresh usage reading is recorded. */
  onRecorded?: (usage: PlanUsage) => void;
};

const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T> => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('usage read timed out')), ms);
  promise.then(
    (value) => { clearTimeout(timer); resolve(value); },
    (error) => { clearTimeout(timer); reject(error); },
  );
});

export function createPlanUsageService(options: PlanUsageServiceOptions) {
  const now = options.now ?? (() => new Date());
  const normalize = options.normalize ?? ((response: unknown, date: Date) => normalizePlanUsage(response as RawUsageResponse, date));
  const staleMs = options.staleMs ?? 5 * 60_000;
  const minProbeIntervalMs = options.minProbeIntervalMs ?? 2 * 60_000;
  const readTimeoutMs = options.readTimeoutMs ?? 5_000;
  const defaultWaitMs = options.defaultWaitMs ?? 12_000;
  const probeOnRead = options.probeOnRead ?? true;
  const manualRefreshMinIntervalMs = options.manualRefreshMinIntervalMs ?? 5_000;
  let state: PlanUsageState | null = null;
  let loaded = false;
  let probing: Promise<void> | null = null;
  let lastProbeAt = 0;
  let forceStale = false;

  const current = (): PlanUsageState | null => {
    if (!loaded) {
      loaded = true;
      try {
        state = options.store.load();
      } catch {
        state = null;
      }
    }
    return state;
  };

  /** Keeps a reading; a process that has not fetched the numbers yet changes nothing. */
  const save = () => {
    try {
      if (state) options.store.save(state);
    } catch {
      // a failed write only loses the reading across a restart
    }
  };

  const unexpired = (models: PlanUsageModelWindow[]) => models.filter((model) => (
    model.resetsAt !== null && Date.parse(model.resetsAt) > now().getTime()
  ));

  const record = (response: unknown): boolean => {
    const usage = normalize(response, now());
    if (!usage) return false;
    const previous = current();
    if (usage !== 'no-plan' && previous?.available) {
      if (options.keepModelsUntilReset && usage.models.length === 0) {
        usage.models = unexpired(previous.usage.models);
      }
      if (usage.planLabel == null && previous.usage.planLabel != null) {
        usage.planLabel = previous.usage.planLabel;
      }
      if (usage.planTier == null && previous.usage.planTier != null) {
        usage.planTier = previous.usage.planTier;
      }
      if (usage.isPaid == null && previous.usage.isPaid != null) {
        usage.isPaid = previous.usage.isPaid;
      }
    }
    state = usage === 'no-plan'
      ? { available: false, usage: null, reason: 'no-plan' }
      : { available: true, usage };
    loaded = true;
    forceStale = false;
    save();
    if (usage !== 'no-plan' && options.onRecorded) {
      try {
        options.onRecorded(usage);
      } catch {
        // Listener errors must never break usage recording.
      }
    }
    return true;
  };

  /** Puts one per-model window into the reading (a turn's rate-limit event); the rest stays as it was. */
  const recordModelWindow = (window: PlanUsageModelWindow): boolean => {
    const previous = current();
    if (previous && !previous.available && previous.reason === 'no-plan') return false;
    const usage: PlanUsage = previous?.available
      ? { ...previous.usage, models: [...previous.usage.models.filter((model) => model.name !== window.name), window] }
      : { fiveHour: null, weekly: null, models: [window], fetchedAt: now().toISOString() };
    state = { available: true, usage };
    loaded = true;
    save();
    return true;
  };

  const hasPassedReset = (usage: PlanUsage, nowMs: number): boolean => {
    const fetchedMs = Date.parse(usage.fetchedAt);
    const windows = [usage.fiveHour, usage.weekly, ...usage.models];
    return windows.some((window) => {
      if (!window?.resetsAt) return false;
      const resetMs = Date.parse(window.resetsAt);
      return Number.isFinite(resetMs) && resetMs <= nowMs && (!Number.isFinite(fetchedMs) || fetchedMs < resetMs);
    });
  };

  const isStale = (value: PlanUsageState | null) => {
    if (forceStale) return true;
    if (!value) return true;
    const nowMs = now().getTime();
    if (!value.available) return nowMs - lastProbeAt > 60 * 60_000;
    if (hasPassedReset(value.usage, nowMs)) return true;
    return nowMs - Date.parse(value.usage.fetchedAt) > staleMs;
  };

  const refresh = (minIntervalMs = minProbeIntervalMs): Promise<void> => {
    if (probing) return probing;
    if (now().getTime() - lastProbeAt < minIntervalMs) return Promise.resolve();
    lastProbeAt = now().getTime();
    forceStale = false;
    probing = options.probe()
      .then((response) => { record(response); })
      .catch((error: unknown) => {
        console.warn('[naru] plan usage probe failed:', error instanceof Error ? error.message : error);
      })
      .finally(() => { probing = null; });
    return probing;
  };

  return {
    record,
    recordModelWindow,

    /** Returns the cached state without starting any probe. */
    getCached(): PlanUsageState | null {
      return current();
    },

    /** Marks the cached reading stale so the next poll triggers a throttled background probe. */
    markStale(): void {
      forceStale = true;
    },

    /**
     * Clears the cached reading and stored metadata (used when switching accounts
     * so the previous account's quota or plan tier never leaks onto the next one).
     */
    reset(): void {
      state = null;
      loaded = true;
      forceStale = true;
      lastProbeAt = 0;
      try {
        if (options.store.clear) {
          options.store.clear();
        } else {
          options.store.save({ available: false, usage: null, reason: 'unknown' });
        }
      } catch {
        // Best-effort clear; memory state is already reset.
      }
    },

    /**
     * Starts a background probe (used after a turn finishes). Pass `{ force: true }`
     * to bypass `minProbeIntervalMs` so every completed or quota-stopped turn
     * refreshes immediately while still deduplicating an already in-flight probe.
     */
    refreshInBackground({ force = false }: { force?: boolean } = {}): Promise<void> {
      return refresh(force ? 0 : minProbeIntervalMs);
    },

    /**
     * Explicit user-triggered refresh: bypasses `probeOnRead: false` and `staleMs`,
     * honoring only a short anti-spam interval and in-flight deduplication.
     */
    async refreshNow({ waitMs = defaultWaitMs }: { waitMs?: number } = {}): Promise<PlanUsageState> {
      const pending = refresh(manualRefreshMinIntervalMs);
      await withTimeout(pending, waitMs).catch(() => {});
      return current() ?? { available: false, usage: null, reason: 'unknown' };
    },

    /** Reads `/usage` from a turn's own process (still alive at its `result`); never throws. */
    async recordFromQuery(queryInstance: unknown): Promise<boolean> {
      const read = usageReaderOf(queryInstance);
      if (!read) return false;
      try {
        return record(await withTimeout(read(), readTimeoutMs));
      } catch {
        return false;
      }
    },

    /**
     * The last reading. When `probeOnRead` is enabled and the reading is old,
     * a probe refreshes it (waiting up to `waitMs` when there is no cached
     * reading yet). When `probeOnRead` is disabled, `get()` never spawns a
     * probe on its own and only awaits an already-running turn probe when
     * `waitForInFlight` is requested.
     */
    async get({
      waitMs = defaultWaitMs,
      waitForInFlight = false,
    }: { waitMs?: number; waitForInFlight?: boolean } = {}): Promise<PlanUsageState> {
      const value = current();
      if (probeOnRead && isStale(value)) {
        const pending = refresh();
        if (!value || waitForInFlight) {
          await withTimeout(pending, waitMs).catch(() => {});
        }
      } else if (waitForInFlight && probing) {
        await withTimeout(probing, waitMs).catch(() => {});
      }
      return current() ?? { available: false, usage: null, reason: 'unknown' };
    },
  };
}

export type PlanUsageService = ReturnType<typeof createPlanUsageService>;
