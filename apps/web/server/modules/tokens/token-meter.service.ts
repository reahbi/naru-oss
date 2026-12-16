import fs from 'node:fs';
import path from 'node:path';

import { getDatabasePath } from '@/modules/database/index.js';
import type { LLMProvider, NormalizedMessage } from '@/shared/types.js';

export type ProviderTokenMeterSnapshot = {
  todayTokens: number;
  tokensPerSec: number;
  activeSessions: number;
};

export type TokenMeterLiveSnapshot = {
  date: string;
  todayTotalTokens: number;
  tokensPerSec: number;
  activeSessions: number;
  byProvider: Record<string, ProviderTokenMeterSnapshot>;
};

type Sample = { at: number; tokens: number };

type SessionMeterState = {
  provider: string;
  samples: Sample[];
  lastBudgetUsed: number | null;
  streamedSinceLastBudget: number;
  lastActiveAt: number;
};

type PersistedDailyTotals = {
  date: string;
  total: number;
  byProvider: Record<string, number>;
};

export type RunningRunSummary = {
  sessionId: string;
  provider: LLMProvider | string;
};

export type TokenMeterOptions = {
  /** Override file path for daily total persistence (primarily for tests). Pass `null` to disable disk I/O. */
  storagePath?: string | null;
  /** Supplies the currently running sessions so active counts stay exact even between stream chunks. */
  getRunningRuns?: () => RunningRunSummary[];
  /** Debounce interval before flushing updated daily totals to disk. */
  persistDebounceMs?: number;
  /** Clock override for tests. */
  now?: () => number;
};

const WINDOW_MS = 3200;
const MAX_SINGLE_EVENT_TOKENS = 75;
const MAX_BUDGET_BURST_TOKENS = 180;
const MAX_SESSION_RATE = 180;
const MAX_GLOBAL_RATE = 999;
const MAX_SESSION_STATES = 200;
const SESSION_IDLE_EVICT_MS = 30 * 60 * 1000;
const DEFAULT_PERSIST_DEBOUNCE_MS = 20_000;

/** Local calendar date key (`YYYY-MM-DD`) so daily totals roll over cleanly at local midnight. */
export function localDateKey(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Rough real-time token estimate matching the client bus (Korean/CJK ~0.65 tok/char, Latin/code ~0.27 tok/char). */
export function estimateTokensFromText(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if ((code >= 0xac00 && code <= 0xd7a3) || (code >= 0x3130 && code <= 0x318f) || (code >= 0x4e00 && code <= 0x9fff)) {
      cjk++;
    } else {
      other++;
    }
  }
  return Math.max(1, Math.round(cjk * 0.65 + other * 0.27));
}

function readBudgetUsed(budget: unknown): number {
  if (!budget || typeof budget !== 'object') return 0;
  const obj = budget as Record<string, unknown>;
  const direct = Number(obj.used);
  if (Number.isFinite(direct) && direct > 0) return Math.round(direct);
  const breakdown = obj.breakdown && typeof obj.breakdown === 'object'
    ? (obj.breakdown as Record<string, unknown>)
    : null;
  const input = Number(obj.inputTokens ?? breakdown?.input ?? 0);
  const output = Number(obj.outputTokens ?? breakdown?.output ?? 0);
  const sum = (Number.isFinite(input) ? input : 0) + (Number.isFinite(output) ? output : 0);
  return sum > 0 ? Math.round(sum) : 0;
}

function pruneSamples(state: SessionMeterState, now: number): void {
  const cutoff = now - WINDOW_MS;
  let cut = 0;
  while (cut < state.samples.length && state.samples[cut].at < cutoff) cut++;
  if (cut > 0) state.samples.splice(0, cut);
}

function sessionRate(state: SessionMeterState, now: number): number {
  pruneSamples(state, now);
  if (state.samples.length === 0) return 0;
  let sum = 0;
  for (const s of state.samples) sum += s.tokens;
  const spanSec = Math.max(1.25, (now - state.samples[0].at) / 1000);
  return Math.min(MAX_SESSION_RATE, sum / spanSec);
}

export function createTokenMeterService(options: TokenMeterOptions = {}) {
  const nowFn = options.now ?? (() => Date.now());
  const persistDebounceMs = options.persistDebounceMs ?? DEFAULT_PERSIST_DEBOUNCE_MS;
  let getRunningRuns: () => RunningRunSummary[] = options.getRunningRuns ?? (() => []);

  let loadedFromDisk = false;
  let currentDate = localDateKey(nowFn());
  let todayTotalTokens = 0;
  const todayByProvider = new Map<string, number>();
  const sessions = new Map<string, SessionMeterState>();
  let persistTimer: ReturnType<typeof setTimeout> | null = null;
  let dirty = false;

  const resolveStoragePath = (): string | null => {
    if (options.storagePath === null) return null;
    if (typeof options.storagePath === 'string') return options.storagePath;
    try {
      return path.join(path.dirname(getDatabasePath()), 'token-meter-today.json');
    } catch {
      return null;
    }
  };

  const loadFromDiskOnce = (now: number): void => {
    if (loadedFromDisk) return;
    loadedFromDisk = true;
    const filePath = resolveStoragePath();
    if (!filePath) return;
    try {
      if (!fs.existsSync(filePath)) return;
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedDailyTotals>;
      const today = localDateKey(now);
      if (parsed.date !== today) return;
      currentDate = today;
      let sum = 0;
      if (parsed.byProvider && typeof parsed.byProvider === 'object') {
        for (const [provider, count] of Object.entries(parsed.byProvider)) {
          const safe = Math.max(0, Math.round(Number(count) || 0));
          if (safe > 0) {
            todayByProvider.set(provider, safe);
            sum += safe;
          }
        }
      }
      const parsedTotal = Math.max(0, Math.round(Number(parsed.total) || 0));
      todayTotalTokens = Math.max(parsedTotal, sum);
    } catch {
      // Ignore corrupt/unreadable cache file; fresh tracking continues cleanly.
    }
  };

  const flushToDisk = (): void => {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    if (!dirty) return;
    dirty = false;
    const filePath = resolveStoragePath();
    if (!filePath) return;
    try {
      const payload: PersistedDailyTotals = {
        date: currentDate,
        total: todayTotalTokens,
        byProvider: Object.fromEntries(todayByProvider.entries()),
      };
      const dir = path.dirname(filePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const tmp = `${filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8');
      fs.renameSync(tmp, filePath);
    } catch {
      // Non-fatal: in-memory totals remain accurate even if disk write fails.
    }
  };

  const schedulePersist = (): void => {
    dirty = true;
    if (persistTimer || options.storagePath === null) return;
    persistTimer = setTimeout(() => {
      persistTimer = null;
      flushToDisk();
    }, persistDebounceMs);
    persistTimer.unref?.();
  };

  const ensureToday = (now: number): void => {
    loadFromDiskOnce(now);
    const today = localDateKey(now);
    if (today !== currentDate) {
      currentDate = today;
      todayTotalTokens = 0;
      todayByProvider.clear();
      schedulePersist();
    }
  };

  const addDailyTokens = (provider: string, delta: number, now: number): void => {
    if (!Number.isFinite(delta) || delta <= 0) return;
    ensureToday(now);
    const rounded = Math.round(delta);
    if (rounded <= 0) return;
    todayTotalTokens += rounded;
    todayByProvider.set(provider, (todayByProvider.get(provider) ?? 0) + rounded);
    schedulePersist();
  };

  const getSessionState = (sessionId: string, provider: string, now: number): SessionMeterState => {
    let state = sessions.get(sessionId);
    if (!state) {
      if (sessions.size >= MAX_SESSION_STATES) {
        let oldestId: string | null = null;
        let oldestAt = Infinity;
        for (const [id, entry] of sessions.entries()) {
          if (entry.lastActiveAt < oldestAt) {
            oldestAt = entry.lastActiveAt;
            oldestId = id;
          }
        }
        if (oldestId) sessions.delete(oldestId);
      }
      state = {
        provider,
        samples: [],
        lastBudgetUsed: null,
        streamedSinceLastBudget: 0,
        lastActiveAt: now,
      };
      sessions.set(sessionId, state);
    } else {
      state.provider = provider;
    }
    return state;
  };

  const recordRunEvent = (sessionId: string, provider: string, message: NormalizedMessage, now = nowFn()): void => {
    if (!sessionId || !provider) return;
    ensureToday(now);
    const state = getSessionState(sessionId, provider, now);

    if (message.kind === 'stream_delta') {
      const text = typeof message.content === 'string' ? message.content : '';
      if (!text) return;
      const est = estimateTokensFromText(text);
      pruneSamples(state, now);
      state.samples.push({ at: now, tokens: Math.min(est, MAX_SINGLE_EVENT_TOKENS) });
      state.streamedSinceLastBudget += est;
      state.lastActiveAt = now;
      addDailyTokens(provider, est, now);
      return;
    }

    if (message.kind === 'thinking') {
      const text = typeof message.content === 'string' ? message.content : '';
      if (!text) return;
      const est = estimateTokensFromText(text);
      pruneSamples(state, now);
      state.samples.push({ at: now, tokens: Math.min(est, MAX_SINGLE_EVENT_TOKENS) });
      state.streamedSinceLastBudget += est;
      state.lastActiveAt = now;
      addDailyTokens(provider, est, now);
      return;
    }

    if (message.kind === 'tool_use' || message.kind === 'tool_result') {
      const est = 12;
      pruneSamples(state, now);
      state.samples.push({ at: now, tokens: est });
      state.streamedSinceLastBudget += est;
      state.lastActiveAt = now;
      addDailyTokens(provider, est, now);
      return;
    }

    if (message.kind === 'status' && message.text === 'token_budget' && message.tokenBudget) {
      const used = readBudgetUsed(message.tokenBudget);
      if (used <= 0) return;
      if (state.lastBudgetUsed !== null && used > state.lastBudgetUsed) {
        const delta = used - state.lastBudgetUsed;
        const uncounted = Math.max(0, delta - state.streamedSinceLastBudget);
        if (uncounted > 0) {
          addDailyTokens(provider, uncounted, now);
          pruneSamples(state, now);
          state.samples.push({ at: now, tokens: Math.min(uncounted, MAX_BUDGET_BURST_TOKENS) });
          state.lastActiveAt = now;
        }
        state.streamedSinceLastBudget = 0;
      } else if (state.lastBudgetUsed !== null && used < state.lastBudgetUsed) {
        // Context compacted: reset baseline so future increases are counted accurately.
        state.streamedSinceLastBudget = 0;
      }
      state.lastBudgetUsed = used;
      return;
    }

    if (message.kind === 'complete') {
      state.streamedSinceLastBudget = 0;
      state.lastActiveAt = now;
    }
  };

  const getLiveSnapshot = (now = nowFn()): TokenMeterLiveSnapshot => {
    ensureToday(now);

    const running = getRunningRuns();
    const activeByProvider = new Map<string, number>();
    for (const run of running) {
      activeByProvider.set(run.provider, (activeByProvider.get(run.provider) ?? 0) + 1);
    }

    const rateByProvider = new Map<string, number>();
    let totalRate = 0;

    for (const [sessionId, state] of sessions.entries()) {
      const rate = sessionRate(state, now);
      if (rate > 0) {
        rateByProvider.set(state.provider, (rateByProvider.get(state.provider) ?? 0) + rate);
        totalRate += rate;
      } else if (now - state.lastActiveAt > SESSION_IDLE_EVICT_MS) {
        sessions.delete(sessionId);
      }
    }

    const providerKeys = new Set<string>([
      ...todayByProvider.keys(),
      ...rateByProvider.keys(),
      ...activeByProvider.keys(),
    ]);

    const byProvider: Record<string, ProviderTokenMeterSnapshot> = {};
    for (const provider of providerKeys) {
      byProvider[provider] = {
        todayTokens: todayByProvider.get(provider) ?? 0,
        tokensPerSec: Math.min(MAX_GLOBAL_RATE, Math.round(rateByProvider.get(provider) ?? 0)),
        activeSessions: activeByProvider.get(provider) ?? 0,
      };
    }

    return {
      date: currentDate,
      todayTotalTokens,
      tokensPerSec: Math.min(MAX_GLOBAL_RATE, Math.round(totalRate)),
      activeSessions: running.length,
      byProvider,
    };
  };

  const setRunningRunsSource = (fn: () => RunningRunSummary[]): void => {
    getRunningRuns = fn;
  };

  const resetForTests = (): void => {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    loadedFromDisk = false;
    dirty = false;
    currentDate = localDateKey(nowFn());
    todayTotalTokens = 0;
    todayByProvider.clear();
    sessions.clear();
  };

  return {
    recordRunEvent,
    getLiveSnapshot,
    flushToDisk,
    setRunningRunsSource,
    resetForTests,
  };
}

export type TokenMeterService = ReturnType<typeof createTokenMeterService>;

export const tokenMeterService = createTokenMeterService();
