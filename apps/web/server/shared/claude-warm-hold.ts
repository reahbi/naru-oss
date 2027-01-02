/**
 * naru (perf-lightweight stage 3): bounded, strictly-fingerprinted warm process hold
 * for idle Claude SDK sessions.
 *
 * Keeps at most ONE recently-finished Claude CLI process alive for a short idle window
 * (default 120 s) so back-and-forth turns skip CLI spawn + MCP startup (~1.5-3.5 s).
 *
 * Safety invariants:
 * - Kill switch: `NARU_CLAUDE_WARM_HOLD=0|false` disables immediately.
 * - RAM bound: strictly MAX 1 warm idle session across the server; a newer warm hold
 *   evicts any previous idle warm hold before registering itself.
 * - Strict fingerprint: model, effort, permissionMode, cwd, autoCompactAt, toolsSettings,
 *   gateway config, ~/.claude.json mtime+size, and an invalidation epoch (bumped on
 *   Claude account switch or project memory changes). Any mismatch immediately releases
 *   the warm process and falls back to a normal cold spawn.
 * - Special runs (one-shot scheduled model overrides, untrusted mailbox runs, errored,
 *   aborted or rate-limited turns) never enter or reuse a warm hold.
 * - Full observability: hit/miss/eviction/release counters + warm vs cold first-token
 *   latency averages for live monitoring (`GET /api/system/warm-hold`).
 */

export const MAX_WARM_HOLD_SESSIONS = 1;
const DEFAULT_WARM_HOLD_TTL_MS = 120_000;
const MIN_WARM_HOLD_TTL_MS = 5_000;
const MAX_WARM_HOLD_TTL_MS = 10 * 60_000;

export function isClaudeWarmHoldEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.NARU_CLAUDE_WARM_HOLD?.trim().toLowerCase();
  if (raw === '0' || raw === 'false' || raw === 'off') return false;
  return true;
}

export function claudeWarmHoldTtlMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.NARU_CLAUDE_WARM_HOLD_MS);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_WARM_HOLD_TTL_MS;
  return Math.max(MIN_WARM_HOLD_TTL_MS, Math.min(MAX_WARM_HOLD_TTL_MS, Math.floor(raw)));
}

export type WarmFingerprint = {
  model: string;
  effort: string;
  claudeFast: boolean | null;
  permissionMode: string;
  cwd: string;
  autoCompactAt: number | null;
  toolsSettings: string;
  gateway: string;
  mcpStamp: string;
  epoch: number;
};

export type WarmFingerprintInput = {
  model?: unknown;
  effort?: unknown;
  claudeFast?: unknown;
  permissionMode?: unknown;
  cwd?: unknown;
  projectPath?: unknown;
  autoCompactAt?: unknown;
  toolsSettings?: unknown;
  gateway?: unknown;
  mcpStamp?: unknown;
};

export function isWarmHoldEligible(options: Record<string, unknown> | null | undefined): boolean {
  if (!options) return true;
  if (options.naruSubagent === true) return false;
  if (options.naruRunModelOnly) return false;
  if (options.naruMailboxItemId || options.mailbox) return false;
  if (options.naruTargetAccountId || options.accountId) return false;
  return true;
}

function canonicalToolsSettings(raw: unknown): string {
  if (!raw || typeof raw !== 'object') return '';
  const obj = raw as Record<string, unknown>;
  const sorted = (value: unknown) => (Array.isArray(value) ? [...value].map(String).sort() : []);
  return JSON.stringify({
    skipPermissions: obj.skipPermissions === true,
    allowedTools: sorted(obj.allowedTools),
    disallowedTools: sorted(obj.disallowedTools),
  });
}

export function buildWarmFingerprint(input: WarmFingerprintInput, epoch: number): WarmFingerprint {
  const compactNum = typeof input.autoCompactAt === 'number' && Number.isFinite(input.autoCompactAt)
    ? input.autoCompactAt
    : null;
  return {
    model: typeof input.model === 'string' ? input.model.trim() : '',
    effort: typeof input.effort === 'string' ? input.effort.trim() : '',
    claudeFast: typeof input.claudeFast === 'boolean' ? input.claudeFast : null,
    permissionMode: typeof input.permissionMode === 'string' ? input.permissionMode.trim() : '',
    cwd: typeof input.cwd === 'string' && input.cwd.trim()
      ? input.cwd.trim()
      : (typeof input.projectPath === 'string' ? input.projectPath.trim() : ''),
    autoCompactAt: compactNum,
    toolsSettings: canonicalToolsSettings(input.toolsSettings),
    gateway: input.gateway ? JSON.stringify(input.gateway) : '',
    mcpStamp: typeof input.mcpStamp === 'string' ? input.mcpStamp : '',
    epoch,
  };
}

export function diffWarmFingerprint(held: WarmFingerprint, next: WarmFingerprint): string | null {
  if (held.epoch !== next.epoch) return 'state_invalidated';
  if (held.model !== next.model) return 'model_changed';
  if (held.effort !== next.effort) return 'effort_changed';
  if (held.claudeFast !== next.claudeFast) return 'fast_mode_changed';
  if (held.permissionMode !== next.permissionMode) return 'permission_changed';
  if (held.cwd !== next.cwd) return 'cwd_changed';
  if (held.autoCompactAt !== next.autoCompactAt) return 'compact_changed';
  if (held.toolsSettings !== next.toolsSettings) return 'tools_changed';
  if (held.gateway !== next.gateway) return 'gateway_changed';
  if (held.mcpStamp !== next.mcpStamp) return 'mcp_changed';
  return null;
}

type HeldWarmEntry = {
  sessionId: string;
  fingerprint: WarmFingerprint;
  model: string;
  heldAt: number;
  turnsServed: number;
  release: () => void;
};

type LatencyStats = {
  count: number;
  totalMs: number;
  lastMs: number | null;
};

export function createClaudeWarmHoldManager(options: { log?: (line: string) => void; now?: () => number } = {}) {
  const log = options.log ?? ((line) => console.log(line));
  const now = options.now ?? (() => Date.now());

  let invalidationEpoch = 0;
  let active: HeldWarmEntry | null = null;
  let holds = 0;
  let hits = 0;
  let misses = 0;
  const missReasons: Record<string, number> = {};
  const releases: Record<string, number> = {};
  const warmLatency: LatencyStats = { count: 0, totalMs: 0, lastMs: null };
  const coldLatency: LatencyStats = { count: 0, totalMs: 0, lastMs: null };

  const bump = (map: Record<string, number>, key: string) => {
    map[key] = (map[key] ?? 0) + 1;
  };

  const releaseActive = (reason: string) => {
    if (!active) return false;
    const entry = active;
    active = null;
    bump(releases, reason);
    log(`[claude-warm] release session=${entry.sessionId} reason=${reason} ageMs=${Math.max(0, now() - entry.heldAt)} turnsServed=${entry.turnsServed}`);
    try {
      entry.release();
    } catch {
      // Best-effort close; process may already be exiting.
    }
    return true;
  };

  return {
    getEpoch: () => invalidationEpoch,

    isWarmHeld: (sessionId: string | null | undefined): boolean => Boolean(sessionId && active?.sessionId === sessionId),

    enterWarmHold(input: {
      sessionId: string;
      fingerprint: WarmFingerprint;
      model?: string;
      turnsServed?: number;
      release: () => void;
    }): boolean {
      if (!isClaudeWarmHoldEnabled() || !input.sessionId) return false;
      if (active && active.sessionId !== input.sessionId) {
        releaseActive('evicted_by_other');
      }
      const prevTurns = active?.sessionId === input.sessionId ? active.turnsServed : (input.turnsServed ?? 1);
      active = {
        sessionId: input.sessionId,
        fingerprint: input.fingerprint,
        model: input.model ?? input.fingerprint.model ?? '',
        heldAt: now(),
        turnsServed: prevTurns,
        release: input.release,
      };
      holds += 1;
      log(`[claude-warm] hold session=${input.sessionId} model=${active.model || 'default'} ttlMs=${claudeWarmHoldTtlMs()} turnsServed=${prevTurns}`);
      return true;
    },

    checkWarmReuse(
      sessionId: string,
      nextFingerprint: WarmFingerprint,
      turnOptions: Record<string, unknown> | null | undefined,
    ): { ok: true; turnsServed: number } | { ok: false; reason: string } {
      if (!active || active.sessionId !== sessionId) {
        return { ok: false, reason: 'not_held' };
      }
      if (!isClaudeWarmHoldEnabled()) {
        misses += 1;
        bump(missReasons, 'disabled');
        releaseActive('disabled');
        return { ok: false, reason: 'disabled' };
      }
      if (!isWarmHoldEligible(turnOptions)) {
        misses += 1;
        bump(missReasons, 'special_run');
        releaseActive('special_run');
        return { ok: false, reason: 'special_run' };
      }
      const mismatch = diffWarmFingerprint(active.fingerprint, nextFingerprint);
      if (mismatch) {
        misses += 1;
        bump(missReasons, mismatch);
        releaseActive(mismatch);
        return { ok: false, reason: mismatch };
      }
      const entry = active;
      active = null;
      const turnsServed = entry.turnsServed + 1;
      hits += 1;
      log(`[claude-warm] hit session=${sessionId} idleMs=${Math.max(0, now() - entry.heldAt)} turnsServed=${turnsServed}`);
      return { ok: true, turnsServed };
    },

    releaseSession(sessionId: string | null | undefined, reason: string): boolean {
      if (!sessionId || !active || active.sessionId !== sessionId) return false;
      return releaseActive(reason);
    },

    /** Clears tracking without calling release() (when the process exited on its own). */
    forgetSession(sessionId: string | null | undefined): void {
      if (sessionId && active?.sessionId === sessionId) {
        active = null;
      }
    },

    invalidateAll(reason: string): boolean {
      invalidationEpoch += 1;
      return releaseActive(reason);
    },

    recordFirstToken(warm: boolean, ms: number): void {
      if (!Number.isFinite(ms) || ms < 0) return;
      const bucket = warm ? warmLatency : coldLatency;
      bucket.count += 1;
      bucket.totalMs += ms;
      bucket.lastMs = Math.round(ms);
    },

    getStats() {
      return {
        enabled: isClaudeWarmHoldEnabled(),
        ttlMs: claudeWarmHoldTtlMs(),
        maxWarmSessions: MAX_WARM_HOLD_SESSIONS,
        epoch: invalidationEpoch,
        holds,
        hits,
        misses,
        hitRate: hits + misses > 0 ? Number((hits / (hits + misses)).toFixed(3)) : null,
        missReasons: { ...missReasons },
        releases: { ...releases },
        activeWarm: active
          ? {
              sessionId: active.sessionId,
              model: active.model || null,
              heldAt: new Date(active.heldAt).toISOString(),
              ageMs: Math.max(0, now() - active.heldAt),
              turnsServed: active.turnsServed,
            }
          : null,
        firstTokenMs: {
          warmCount: warmLatency.count,
          warmAvgMs: warmLatency.count > 0 ? Math.round(warmLatency.totalMs / warmLatency.count) : null,
          warmLastMs: warmLatency.lastMs,
          coldCount: coldLatency.count,
          coldAvgMs: coldLatency.count > 0 ? Math.round(coldLatency.totalMs / coldLatency.count) : null,
          coldLastMs: coldLatency.lastMs,
        },
      };
    },

    resetForTests(): void {
      active = null;
      invalidationEpoch = 0;
      holds = 0;
      hits = 0;
      misses = 0;
      for (const k of Object.keys(missReasons)) delete missReasons[k];
      for (const k of Object.keys(releases)) delete releases[k];
      warmLatency.count = 0; warmLatency.totalMs = 0; warmLatency.lastMs = null;
      coldLatency.count = 0; coldLatency.totalMs = 0; coldLatency.lastMs = null;
    },
  };
}

export const claudeWarmHold = createClaudeWarmHoldManager();
