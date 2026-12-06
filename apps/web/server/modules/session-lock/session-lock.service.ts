import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/**
 * naru: keeps two bridges from driving the same Claude session at once
 * (PLAN D8). Ported from claude-slack `src/core/claude/sessionGuard.js`
 * (claude-slack `d2b2572`) and shares its lock folder, so claude-slack and naru see each
 * other's locks:
 *  1. `~/.claude/bridge-locks/<sessionId>.lock`, created with O_EXCL right
 *     before a turn runs; locks whose pid is dead are reclaimed.
 *  2. Optional peer "inflight" JSON files (bridges that write no locks): a
 *     turn there in a busy phase for the same session id means busy.
 * Session ids here are Claude's own (provider) session ids.
 */
export type SessionLockHolder = {
  bridge: string;
  pid: number;
  conversationKey?: string | null;
  at?: string;
};

export type SessionLockState =
  | { locked: false }
  | { locked: true; reason: 'locked'; holder: SessionLockHolder | null }
  | { locked: true; reason: 'peer_busy'; source: string; phase: string; updatedAt?: string };

export type AcquireResult = { ok: true } | ({ ok: false } & Exclude<SessionLockState, { locked: false }>);

type FsLike = Pick<typeof fs, 'readFile' | 'writeFile' | 'mkdir' | 'open' | 'unlink'>;

export type SessionLockOptions = {
  fs?: FsLike;
  lockDir?: string;
  peerStatePaths?: string[];
  bridgeName?: string;
  pid?: number;
  now?: () => number;
  isPidAlive?: (pid: number) => boolean;
};

const BUSY_PHASES = new Set(['running', 'finalizing', 'reconnecting', 'starting']);
const PEER_STALE_MS = 6 * 60 * 60 * 1000;

export function defaultLockDir(): string {
  return path.join(os.homedir(), '.claude', 'bridge-locks');
}

function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

function hasCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && (error as NodeJS.ErrnoException).code === code;
}

export function createSessionLock(options: SessionLockOptions = {}) {
  const fsApi = options.fs ?? fs;
  const lockDir = options.lockDir ?? defaultLockDir();
  const peerStatePaths = options.peerStatePaths ?? [];
  const bridgeName = options.bridgeName ?? 'naru';
  const pid = options.pid ?? process.pid;
  const now = options.now ?? (() => Date.now());
  const isPidAlive = options.isPidAlive ?? defaultIsPidAlive;

  // Runs in this process holding each session (a newer turn can supersede an
  // older one); the file is removed only when the last of them releases.
  const holds = new Map<string, number>();
  const hold = (sessionId: string) => holds.set(sessionId, (holds.get(sessionId) ?? 0) + 1);

  function lockPath(sessionId: string): string {
    return path.join(lockDir, `${String(sessionId).replace(/[^A-Za-z0-9._-]/g, '_')}.lock`);
  }

  function isOurs(holder: SessionLockHolder | null): boolean {
    return Boolean(holder && Number(holder.pid) === pid && holder.bridge === bridgeName);
  }

  async function readHolder(sessionId: string): Promise<SessionLockHolder | null | undefined> {
    try {
      return JSON.parse(await fsApi.readFile(lockPath(sessionId), 'utf8')) as SessionLockHolder;
    } catch (error) {
      // undefined: no lock file; null: a lock file we cannot parse
      return hasCode(error, 'ENOENT') ? undefined : null;
    }
  }

  async function checkPeerBusy(sessionId: string): Promise<SessionLockState> {
    for (const statePath of peerStatePaths) {
      if (!statePath.endsWith('.json')) {
        continue;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(await fsApi.readFile(statePath, 'utf8'));
      } catch {
        continue;
      }
      const record = parsed as { turns?: Record<string, unknown> } | unknown[];
      const turns = Array.isArray(record)
        ? record
        : record && typeof record === 'object' && record.turns && typeof record.turns === 'object'
          ? Object.values(record.turns)
          : [];
      for (const turn of turns as Array<Record<string, unknown>>) {
        if (turn?.threadId !== sessionId) {
          continue;
        }
        const phase = String(turn.lifecyclePhase ?? '');
        const updatedAt = Date.parse(String(turn.updatedAt ?? '')) || 0;
        if (BUSY_PHASES.has(phase) && now() - updatedAt < PEER_STALE_MS) {
          return { locked: true, reason: 'peer_busy', source: statePath, phase, updatedAt: String(turn.updatedAt) };
        }
      }
    }
    return { locked: false };
  }

  /** Whether another bridge (or another naru process) is driving this session right now. */
  async function status(sessionId: string | null | undefined): Promise<SessionLockState> {
    if (!sessionId) {
      return { locked: false };
    }
    const peer = await checkPeerBusy(sessionId);
    if (peer.locked) {
      return peer;
    }
    const holder = await readHolder(sessionId);
    if (holder === undefined || isOurs(holder)) {
      return { locked: false };
    }
    if (holder === null || !isPidAlive(Number(holder.pid))) {
      return { locked: false };
    }
    return { locked: true, reason: 'locked', holder };
  }

  async function acquire(sessionId: string | null | undefined, conversationKey: string | null = null): Promise<AcquireResult> {
    if (!sessionId) {
      return { ok: true };
    }
    const peer = await checkPeerBusy(sessionId);
    if (peer.locked) {
      return { ok: false, ...peer };
    }
    try {
      await fsApi.mkdir(lockDir, { recursive: true });
    } catch {
      return { ok: true }; // lock dir unusable: do not block work
    }
    const target = lockPath(sessionId);
    const payload = JSON.stringify({ bridge: bridgeName, pid, conversationKey, at: new Date(now()).toISOString() });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const handle = await fsApi.open(target, 'wx');
        await handle.writeFile(payload);
        await handle.close();
        hold(sessionId);
        return { ok: true };
      } catch (error) {
        if (!hasCode(error, 'EEXIST')) {
          return { ok: true }; // lock dir unusable: do not block work
        }
        const existing = await readHolder(sessionId);
        if (existing && isOurs(existing)) {
          // Refreshing our own lock must not fail the turn: on Windows a lock file this
          // process is still deleting answers EPERM until the delete completes.
          await fsApi.writeFile(target, payload).catch(() => {});
          hold(sessionId);
          return { ok: true };
        }
        if (!existing || !isPidAlive(Number(existing.pid))) {
          await fsApi.unlink(target).catch(() => {});
          continue;
        }
        return { ok: false, locked: true, reason: 'locked', holder: existing };
      }
    }
    return { ok: false, locked: true, reason: 'locked', holder: null };
  }

  async function release(sessionId: string | null | undefined): Promise<void> {
    if (!sessionId) {
      return;
    }
    const remaining = (holds.get(sessionId) ?? 1) - 1;
    if (remaining > 0) {
      holds.set(sessionId, remaining);
      return;
    }
    holds.delete(sessionId);
    const existing = await readHolder(sessionId);
    if (existing && isOurs(existing)) {
      await fsApi.unlink(lockPath(sessionId)).catch(() => {});
    }
  }

  return { acquire, release, status, lockPath };
}

export type SessionLock = ReturnType<typeof createSessionLock>;

function parsePeerStatePaths(value: string | undefined): string[] {
  return (value ?? '')
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/** The process-wide lock used by the Claude runtime and the lock-status route. */
export const sessionLock = createSessionLock({
  peerStatePaths: parsePeerStatePaths(process.env.NARU_PEER_STATE_PATHS),
});

/** Human-readable name for a lock holder, e.g. "claude-slack". */
export function describeHolder(state: SessionLockState): string {
  if (!state.locked) {
    return '';
  }
  if (state.reason === 'peer_busy') {
    return path.basename(path.dirname(state.source)) || 'another bridge';
  }
  const bridge = state.holder?.bridge;
  if (!bridge) {
    return 'another bridge';
  }
  return bridge === 'slack' ? 'claude-slack' : bridge === 'discord' ? 'claude-discord' : bridge;
}
