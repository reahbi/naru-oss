import type { ChildProcessWithoutNullStreams } from 'node:child_process';

import crossSpawn from 'cross-spawn';

import { asideCliPath } from './aside-cli.js';

/**
 * naru (M13, docs/specs/browser-login.md §2.1): a client for Aside's public
 * `aside mcp` stdio server — the only Aside surface naru uses (no internal ports).
 *
 * - Started lazily on the first call: initialize → notifications/initialized →
 *   tools/call `repl` (which needs both `title` and `code`; results come back only
 *   as `console.log` text).
 * - Calls are serialized: one REPL, one call at a time.
 * - A call has 120 s on Aside's side; past 125 s here the process is restarted.
 *   Live-view calls pass a much shorter limit (LIVE_CALL_TIMEOUT_MS): one stuck call
 *   blocks every call queued behind it, and a viewer would sit on "연결하는 중" for two
 *   minutes (seen 2026-11-14 from Windows). On that limit the process is restarted at
 *   once, which frees the queue. Slow and timed-out calls are logged by title and time
 *   only.
 * - The process is restarted on the next call after it exits (Aside quit, crash).
 *   Aside drops an idle REPL after 30 minutes; callers re-attach their tab on every
 *   call, so a fresh REPL needs nothing else.
 * - Stopped after 10 minutes without a call (no viewers means no calls).
 *
 * Nothing here logs code or results: they carry page content and typed text.
 */

/** Limit for live-view calls (tab list, capture, input); each normally takes well under a second. */
export const LIVE_CALL_TIMEOUT_MS = 10_000;
const SLOW_CALL_MS = 3_000;

export type AsideErrorCode = 'aside_missing' | 'aside_off' | 'aside_failed' | 'aside_timeout';

export class AsideError extends Error {
  constructor(readonly code: AsideErrorCode, message: string) {
    super(message);
    this.name = 'AsideError';
  }
}

export type SpawnLike = (command: string, args: string[]) => ChildProcessWithoutNullStreams;

export type AsideMcpClientOptions = {
  command?: string;
  args?: string[];
  spawnImpl?: SpawnLike;
  callTimeoutMs?: number;
  idleShutdownMs?: number;
  initTimeoutMs?: number;
};

type Pending = { resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };

export type ReplResult = { text: string; isError: boolean };

/**
 * `aside` on Mac/Linux; on Windows cross-spawn resolves `aside.cmd` / `aside.exe` through PATHEXT.
 * naru-kit §4: the CLI found in a known install place is used when it is not on PATH.
 */
export function defaultAsideCommand(): string {
  return (process.env.NARU_ASIDE_CLI || '').trim() || asideCliPath() || 'aside';
}

const defaultSpawn: SpawnLike = (command, args) => crossSpawn(command, args, {
  stdio: ['pipe', 'pipe', 'pipe'],
  windowsHide: true,
}) as unknown as ChildProcessWithoutNullStreams;

export class AsideMcpClient {
  private child: ChildProcessWithoutNullStreams | null = null;
  private ready: Promise<void> | null = null;
  private buffer = '';
  private nextId = 0;
  private readonly pending = new Map<number, Pending>();
  private chain: Promise<unknown> = Promise.resolve();
  private idleTimer: NodeJS.Timeout | null = null;
  private readonly command: string;
  private readonly args: string[];
  private readonly spawnImpl: SpawnLike;
  private readonly callTimeoutMs: number;
  private readonly idleShutdownMs: number;
  private readonly initTimeoutMs: number;
  /** How many processes this client has started (tests, logs). */
  starts = 0;
  calls = 0;

  constructor(options: AsideMcpClientOptions = {}) {
    this.command = options.command ?? defaultAsideCommand();
    this.args = options.args ?? ['mcp'];
    this.spawnImpl = options.spawnImpl ?? defaultSpawn;
    this.callTimeoutMs = options.callTimeoutMs ?? 125_000;
    this.idleShutdownMs = options.idleShutdownMs ?? 10 * 60_000;
    this.initTimeoutMs = options.initTimeoutMs ?? 20_000;
  }

  get running(): boolean {
    return this.child !== null;
  }

  /** Runs JavaScript in Aside's REPL. Serialized behind any call already queued. */
  repl(code: string, title = 'naru live view', timeoutMs?: number): Promise<ReplResult> {
    const queuedAt = Date.now();
    const run = async (): Promise<ReplResult> => {
      await this.ensureStarted();
      this.calls += 1;
      const startedAt = Date.now();
      let response: any;
      try {
        response = await this.request('tools/call', { name: 'repl', arguments: { title, code } }, timeoutMs ?? this.callTimeoutMs);
      } catch (error) {
        if ((error as AsideError)?.code === 'aside_timeout') {
          console.warn('[browser-live] Aside call timed out; restarting the Aside connection', { title, ms: Date.now() - startedAt, waitedMs: startedAt - queuedAt });
        }
        throw error;
      }
      const took = Date.now() - startedAt;
      if (took >= SLOW_CALL_MS || startedAt - queuedAt >= SLOW_CALL_MS) {
        console.warn('[browser-live] Aside call slow', { title, ms: took, waitedMs: startedAt - queuedAt });
      }
      const content = Array.isArray(response?.content) ? response.content : [];
      const text = content.map((part: { text?: unknown }) => (typeof part?.text === 'string' ? part.text : '')).join('');
      return { text, isError: Boolean(response?.isError) };
    };
    const next = this.chain.then(run, run);
    // The chain must not stay rejected, or every later call fails too.
    this.chain = next.catch(() => undefined);
    void next.finally(() => this.armIdleTimer()).catch(() => undefined);
    return next;
  }

  /** Stops the process (server shutdown, idle). The next call starts a new one. */
  stop(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    const child = this.child;
    this.child = null;
    this.ready = null;
    this.failPending(new AsideError('aside_off', 'Aside connection closed'));
    if (child && child.exitCode === null) {
      try { child.stdin.end(); } catch { /* already closed */ }
      try { child.kill(); } catch { /* already gone */ }
    }
  }

  private armIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (this.pending.size === 0) {
        console.log('[browser-live] Aside connection idle for 10 minutes; closing it');
        this.stop();
      }
    }, this.idleShutdownMs);
    this.idleTimer.unref?.();
  }

  private ensureStarted(): Promise<void> {
    if (this.ready) return this.ready;
    this.ready = this.start().catch((error) => {
      this.ready = null;
      throw error;
    });
    return this.ready;
  }

  private async start(): Promise<void> {
    let child: ChildProcessWithoutNullStreams;
    try {
      child = this.spawnImpl(this.command, this.args);
    } catch (error) {
      throw this.spawnError(error);
    }
    this.child = child;
    this.starts += 1;
    this.buffer = '';
    const spawnFailed = new Promise<never>((_, reject) => {
      child.once('error', (error) => reject(this.spawnError(error)));
    });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => this.onData(chunk));
    // stderr carries Aside's own JSON event lines (startup, shutdown); not page data, but not needed either.
    child.stderr.on('data', () => undefined);
    child.on('exit', () => {
      if (this.child === child) {
        this.child = null;
        this.ready = null;
        this.failPending(new AsideError('aside_off', 'Aside exited'));
      }
    });
    child.stdin.on('error', () => undefined);
    // A later 'error' (after start) must not throw; 'exit' does the cleanup.
    child.on('error', () => undefined);

    await Promise.race([
      spawnFailed,
      this.request('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'naru-browser-live', version: '1' },
      }, this.initTimeoutMs),
    ]);
    this.write({ jsonrpc: '2.0', method: 'notifications/initialized' });
  }

  private spawnError(error: unknown): AsideError {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') return new AsideError('aside_missing', 'Aside CLI not found');
    return new AsideError('aside_off', `Could not start Aside: ${(error as Error)?.message || error}`);
  }

  private request(method: string, params: unknown, timeoutMs: number): Promise<any> {
    const child = this.child;
    if (!child) return Promise.reject(new AsideError('aside_off', 'Aside is not running'));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new AsideError('aside_timeout', `Aside did not answer ${method} in time`));
        // A REPL stuck past its own 120 s limit is not coming back; start over next call.
        if (this.child === child) this.stop();
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  private write(message: unknown): void {
    try {
      this.child?.stdin.write(`${JSON.stringify(message)}\n`);
    } catch {
      /* exit handler fails the pending call */
    }
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let newline: number;
    while ((newline = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (!line) continue;
      let message: { id?: number; result?: unknown; error?: { code?: number; message?: string } };
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof message.id !== 'number') continue;
      const pending = this.pending.get(message.id);
      if (!pending) continue;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) {
        pending.reject(new AsideError('aside_failed', `Aside error ${message.error.code ?? ''}`.trim()));
      } else {
        pending.resolve(message.result);
      }
    }
  }

  private failPending(error: Error): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(id);
    }
  }
}
