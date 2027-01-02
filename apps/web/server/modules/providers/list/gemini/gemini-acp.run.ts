import type { ChildProcess } from 'node:child_process';
import readline from 'node:readline';

import crossSpawn from 'cross-spawn';

type AnyRecord = Record<string, any>;

/**
 * naru (docs/specs/native-commands.md step C, 2026-12-01): one Gemini run through
 * agy's own Agent Client Protocol server (`agy acp`) — the way ACP clients such
 * as Zed and T3 Code drive it — instead of `agy --print`.
 *
 * A run is one `agy acp` process for one user message (like a print run was):
 * `initialize`, `session/new` or `session/resume` (with this run's MCP servers
 * and naru's instructions in agy's system-prompt slot), the mode and model, then
 * `session/prompt`. agy's `session/update`s go to the caller as they come; its
 * `session/request_permission`s are answered by the caller (naru's approval
 * card). A second prompt sent while one runs joins it — agy ends the first and
 * carries on under the new one (measured) — so the run lasts until the latest
 * prompt ends.
 */

export type AcpMcpServer = { name: string; command: string; args: string[]; env: Array<{ name: string; value: string }> };

export type AcpPermissionRequest = {
  toolCall: AnyRecord;
  options: Array<{ optionId: string; name?: string; kind?: string }>;
  meta?: AnyRecord | null;
};

export type AcpElicitationRequest = {
  sessionId?: string;
  toolCallId?: string;
  mode?: string;
  message?: string;
  requestedSchema?: AnyRecord;
};

export type AcpElicitationResponse =
  | { action: 'accept'; content: Record<string, unknown> }
  | { action: 'decline' }
  | { action: 'cancel' };

export type AcpRunOptions = {
  cliPath: string;
  env: NodeJS.ProcessEnv;
  cwd: string;
  /** Resume this agy conversation, or start one when null. */
  resumeId: string | null;
  mcpServers: AcpMcpServer[];
  /** MCP server names to load eagerly into the prompt instead of agy 1.5.26+ lazy loading. */
  eagerMcpServers?: string[];
  /** Added to agy's system prompt for this conversation (naru's instructions). */
  systemAppend: string | null;
  additionalDirectories?: string[];
  modeId: string | null;
  /** Model ids to try in order (agy names a model with its effort); empty keeps agy's own. */
  modelIds: string[];
  prompt: AnyRecord[];
  onUpdate(update: AnyRecord): void;
  /** The chosen option id, or null to cancel the call. */
  onPermission(request: AcpPermissionRequest): Promise<string | null>;
  /** Answers an `elicitation/create` form request (agy's `ask_question`), or null to cancel. */
  onElicitation?: (request: AcpElicitationRequest) => Promise<AcpElicitationResponse | null>;
  /** Aborts startup or an active turn immediately (kills the child process). */
  signal?: AbortSignal;
  spawnServer?: () => ChildProcess;
};

export type AcpRunResult = { stopReason: string; usage: AnyRecord | null };

export type AcpRun = {
  readonly sessionId: string;
  /** Settles when the latest prompt ends. */
  done: Promise<AcpRunResult>;
  /** Adds a message to the work in progress (a second `session/prompt`); false when the run has ended. */
  steer(prompt: AnyRecord[]): Promise<boolean>;
  /** `session/cancel`, then the process ends. */
  cancel(): Promise<void>;
  close(): void;
};

const REQUEST_TIMEOUT_MS = 60_000;

export async function startAcpRun(options: AcpRunOptions): Promise<AcpRun> {
  const child = options.spawnServer
    ? options.spawnServer()
    : crossSpawn(options.cliPath, ['acp'], { cwd: options.cwd, env: options.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });

  let stderr = '';
  child.stderr?.on('data', (chunk) => { stderr = (stderr + String(chunk)).slice(-4000); });
  child.stderr?.on('error', () => {});

  let nextId = 1;
  const pending = new Map<number, (message: AnyRecord) => void>();
  let exitReason: string | null = null;
  let closed = false;
  const write = (message: AnyRecord) => {
    if (exitReason) return;
    try {
      child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    } catch {
      // The exit handler reports a dead process.
    }
  };
  const lastStderrLine = () => stderr.trim().split('\n').filter(Boolean).slice(-1)[0] ?? '';
  const call = (method: string, params: unknown, timeoutMs: number | null = REQUEST_TIMEOUT_MS): Promise<AnyRecord> =>
    new Promise((resolve, reject) => {
      if (exitReason) {
        reject(new Error(`Antigravity CLI is not running: ${exitReason}${lastStderrLine() ? ` — ${lastStderrLine()}` : ''}`));
        return;
      }
      const id = nextId++;
      const timer = timeoutMs
        ? setTimeout(() => {
          pending.delete(id);
          reject(new Error(`Antigravity CLI did not answer "${method}" in time.`));
        }, timeoutMs)
        : null;
      timer?.unref?.();
      pending.set(id, (message) => {
        if (timer) clearTimeout(timer);
        if (message.error) reject(new Error(String(message.error.message || `Antigravity CLI refused "${method}".`)));
        else resolve((message.result ?? {}) as AnyRecord);
      });
      write({ id, method, params });
    });

  const onRequest = async (id: number | string, method: string, params: AnyRecord) => {
    if (method === 'session/request_permission') {
      try {
        const optionId = await options.onPermission({
          toolCall: (params?.toolCall ?? {}) as AnyRecord,
          options: Array.isArray(params?.options) ? params.options : [],
          meta: params?._meta && typeof params._meta === 'object' ? (params._meta as AnyRecord) : null,
        });
        write({ id, result: { outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } } });
      } catch {
        write({ id, result: { outcome: { outcome: 'cancelled' } } });
      }
      return;
    }
    if (method === 'elicitation/create' && options.onElicitation) {
      try {
        const response = await options.onElicitation({
          sessionId: typeof params?.sessionId === 'string' ? params.sessionId : undefined,
          toolCallId: typeof params?.toolCallId === 'string' ? params.toolCallId : undefined,
          mode: typeof params?.mode === 'string' ? params.mode : undefined,
          message: typeof params?.message === 'string' ? params.message : undefined,
          requestedSchema: (params?.requestedSchema ?? undefined) as AnyRecord | undefined,
        });
        write({ id, result: response ?? { action: 'cancel' } });
      } catch {
        write({ id, result: { action: 'cancel' } });
      }
      return;
    }
    // naru told agy it has no file system or terminal of its own to lend.
    write({ id, error: { code: -32601, message: `naru does not handle ${method}` } });
  };

  const reader = readline.createInterface({ input: child.stdout! });
  reader.on('line', (line) => {
    if (!line.trim()) return;
    let message: AnyRecord;
    try {
      message = JSON.parse(line) as AnyRecord;
    } catch {
      return;
    }
    if (message.method && message.id !== undefined) {
      void onRequest(message.id, message.method, message.params ?? {});
      return;
    }
    if (message.method === 'session/update') {
      try {
        options.onUpdate((message.params?.update ?? {}) as AnyRecord);
      } catch (error) {
        console.warn('[gemini-acp] update handler failed:', (error as Error)?.message || error);
      }
      return;
    }
    if (typeof message.id === 'number' && !message.method) {
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    }
  });

  // ---- the latest prompt decides when the run ends ----
  let settleDone: (result: AcpRunResult) => void = () => {};
  let failDone: (error: Error) => void = () => {};
  const done = new Promise<AcpRunResult>((resolve, reject) => {
    settleDone = resolve;
    failDone = reject;
  });
  done.catch(() => {});
  let generation = 0;
  let finished = false;
  const sendPrompt = (prompt: AnyRecord[], sessionId: string) => {
    const mine = ++generation;
    call('session/prompt', { sessionId, prompt }, null).then(
      (result) => {
        if (mine !== generation || finished) return;
        finished = true;
        settleDone({ stopReason: String(result?.stopReason ?? 'end_turn'), usage: (result?.usage ?? null) as AnyRecord | null });
      },
      (error: Error) => {
        if (mine !== generation || finished) return;
        finished = true;
        failDone(error);
      },
    );
  };

  let settleExit: () => void = () => {};
  const exited = new Promise<void>((resolve) => {
    settleExit = resolve;
  });

  let sessionId = '';
  const onExit = (reason: string) => {
    if (exitReason) return;
    exitReason = reason;
    options.signal?.removeEventListener('abort', onSignalAbort);
    settleExit();
    for (const resolve of pending.values()) resolve({ error: { message: `Antigravity CLI stopped (${reason})${lastStderrLine() ? `: ${lastStderrLine()}` : ''}` } });
    pending.clear();
    if (!finished) {
      finished = true;
      failDone(new Error(closed ? 'cancelled' : `Antigravity CLI stopped unexpectedly (${reason})${lastStderrLine() ? `: ${lastStderrLine()}` : ''}`));
    }
  };
  child.on('error', (error) => onExit(error.message));
  child.on('exit', (code, signal) => onExit(`code ${code ?? 'null'}, signal ${signal ?? 'null'}`));
  child.stdin?.on('error', (error) => onExit(error.message));
  child.stdout?.on('error', (error) => onExit(error.message));

  const close = () => {
    closed = true;
    options.signal?.removeEventListener('abort', onSignalAbort);
    reader.close();
    if (!exitReason) {
      try {
        child.kill();
      } catch {
        // Already gone.
      }
    }
  };

  const waitForExit = async () => {
    if (exitReason) return;
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 1500).unref?.())]);
    if (!exitReason) {
      try {
        child.kill('SIGKILL');
      } catch {
        // Already gone.
      }
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 1000).unref?.())]);
    }
  };

  function onSignalAbort() {
    if (sessionId && !exitReason) {
      write({ method: 'session/cancel', params: { sessionId } });
    }
    close();
  }
  if (options.signal) {
    if (options.signal.aborted) {
      close();
      await waitForExit();
      throw new Error('cancelled');
    }
    options.signal.addEventListener('abort', onSignalAbort, { once: true });
  }

  try {
    await call('initialize', {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        ...(options.onElicitation ? { elicitation: { form: {} } } : {}),
      },
      clientInfo: { name: 'naru', version: '1' },
    });
    const baseSessionParams: AnyRecord = {
      cwd: options.cwd,
      mcpServers: options.mcpServers,
      ...(options.additionalDirectories?.length ? { additionalDirectories: options.additionalDirectories } : {}),
    };
    const eagerMcpServers = Array.isArray(options.eagerMcpServers) && options.eagerMcpServers.length > 0
      ? options.eagerMcpServers
      : null;
    if (options.resumeId) {
      // agy appends `_meta.antigravity.systemPrompt.append` to the session's
      // persisted system prompt rather than replacing it, duplicating naru's
      // full instruction block on resume. Send systemPrompt on `session/new` only,
      // while per-run MCP loading preferences (`eagerMcpServers`) still apply on resume.
      await call('session/resume', {
        sessionId: options.resumeId,
        ...baseSessionParams,
        ...(eagerMcpServers ? { _meta: { antigravity: { eagerMcpServers } } } : {}),
      });
      sessionId = options.resumeId;
    } else {
      const antigravityMeta: AnyRecord = {
        ...(options.systemAppend ? { systemPrompt: { append: options.systemAppend } } : {}),
        ...(eagerMcpServers ? { eagerMcpServers } : {}),
      };
      const created = await call('session/new', {
        ...baseSessionParams,
        ...(Object.keys(antigravityMeta).length > 0 ? { _meta: { antigravity: antigravityMeta } } : {}),
      });
      sessionId = String(created?.sessionId ?? '');
      if (!sessionId) throw new Error('Antigravity CLI did not open a conversation.');
    }
    // A mode or model this account cannot use leaves agy's own; the run goes on.
    if (options.modeId) await call('session/set_mode', { sessionId, modeId: options.modeId }).catch(() => null);
    for (const modelId of options.modelIds) {
      if (await call('session/set_model', { sessionId, modelId }).then(() => true, () => false)) break;
    }
    sendPrompt(options.prompt, sessionId);
  } catch (error) {
    close();
    throw error;
  }

  return {
    get sessionId() { return sessionId; },
    done,
    async steer(prompt: AnyRecord[]): Promise<boolean> {
      if (finished || exitReason) return false;
      sendPrompt(prompt, sessionId);
      return true;
    },
    async cancel(): Promise<void> {
      if (!exitReason) {
        write({ method: 'session/cancel', params: { sessionId } });
        await Promise.race([done.catch(() => null), new Promise((resolve) => setTimeout(resolve, 3000).unref?.())]);
      }
      if (!finished) {
        finished = true;
        settleDone({ stopReason: 'cancelled', usage: null });
      }
      close();
      await waitForExit();
    },
    close,
  };
}

/** A tool call's output as text: agy puts it in `rawOutput` (a string or `{output}`) and in `content`. */
export function acpToolOutputText(update: AnyRecord): string {
  const raw = update?.rawOutput;
  if (typeof raw === 'string') return raw;
  if (raw && typeof raw === 'object' && typeof raw.output === 'string') return raw.output;
  const parts = (Array.isArray(update?.content) ? update.content : [])
    .map((entry: AnyRecord) => entry?.content?.text ?? entry?.text)
    .filter((text: unknown): text is string => typeof text === 'string');
  if (parts.length) return parts.join('\n');
  return raw === undefined || raw === null ? '' : JSON.stringify(raw);
}

export type AcpForkOptions = {
  cliPath: string;
  env: NodeJS.ProcessEnv;
  cwd: string;
  /** Source agy conversation ID to branch from. */
  sessionId: string;
  /** Optional agy step-keyed messageId (`step-<N>`) to branch after that turn; omitted forks the full conversation. */
  messageId?: string;
  spawnServer?: () => ChildProcess;
};

/**
 * Forks an existing agy conversation via ACP `session/fork` (agy 1.5.28+).
 * Spawns one short-lived `agy acp` process, issues `initialize` + `session/fork`,
 * and tears down the child immediately once the new conversation ID returns.
 */
export async function forkAcpSession(options: AcpForkOptions): Promise<{ sessionId: string }> {
  const child = options.spawnServer
    ? options.spawnServer()
    : crossSpawn(options.cliPath, ['acp'], { cwd: options.cwd, env: options.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });

  let stderr = '';
  child.stderr?.on('data', (chunk) => { stderr = (stderr + String(chunk)).slice(-4000); });
  child.stderr?.on('error', () => {});

  let nextId = 1;
  const pending = new Map<number, (message: AnyRecord) => void>();
  let exitReason: string | null = null;
  const lastStderrLine = () => stderr.trim().split('\n').filter(Boolean).slice(-1)[0] ?? '';

  const reader = readline.createInterface({ input: child.stdout! });
  reader.on('line', (line) => {
    if (!line.trim()) return;
    let message: AnyRecord;
    try {
      message = JSON.parse(line) as AnyRecord;
    } catch {
      return;
    }
    if (typeof message.id === 'number' && !message.method) {
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    }
  });

  const onExit = (reason: string) => {
    if (exitReason) return;
    exitReason = reason;
    for (const resolve of pending.values()) {
      resolve({ error: { message: `Antigravity CLI stopped (${reason})${lastStderrLine() ? `: ${lastStderrLine()}` : ''}` } });
    }
    pending.clear();
  };
  child.on('error', (error) => onExit(error.message));
  child.on('exit', (code, signal) => onExit(`code ${code ?? 'null'}, signal ${signal ?? 'null'}`));
  child.stdin?.on('error', (error) => onExit(error.message));
  child.stdout?.on('error', (error) => onExit(error.message));

  const call = (method: string, params: unknown): Promise<AnyRecord> =>
    new Promise((resolve, reject) => {
      if (exitReason) {
        reject(new Error(`Antigravity CLI is not running: ${exitReason}${lastStderrLine() ? ` — ${lastStderrLine()}` : ''}`));
        return;
      }
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Antigravity CLI did not answer "${method}" in time.`));
      }, REQUEST_TIMEOUT_MS);
      timer.unref?.();
      pending.set(id, (message) => {
        clearTimeout(timer);
        if (message.error) reject(new Error(String(message.error.message || `Antigravity CLI refused "${method}".`)));
        else resolve((message.result ?? {}) as AnyRecord);
      });
      try {
        child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      } catch (error) {
        clearTimeout(timer);
        pending.delete(id);
        reject(error as Error);
      }
    });

  try {
    await call('initialize', {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
      clientInfo: { name: 'naru', version: '1' },
    });
    const forkParams: AnyRecord = {
      sessionId: options.sessionId,
      cwd: options.cwd,
      mcpServers: [],
      ...(options.messageId ? { _meta: { jetbrains: { air: { fork: { messageId: options.messageId } } } } } : {}),
    };
    const result = await call('session/fork', forkParams);
    const forkedId = String(result?.sessionId ?? '').trim();
    if (!forkedId) {
      throw new Error('Antigravity CLI did not return a forked conversation ID.');
    }
    return { sessionId: forkedId };
  } finally {
    reader.close();
    if (!exitReason) {
      try {
        child.kill();
      } catch {
        // Already exited.
      }
    }
  }
}
