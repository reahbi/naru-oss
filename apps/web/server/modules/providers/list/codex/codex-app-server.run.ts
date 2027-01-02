import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import readline from 'node:readline';

import type { CodexSpeed } from '../../../../../shared/codexSpeed.js';
import { resolveOwnerLanguage } from '@/modules/user/user-language.js';
import { tr } from '@/shared/i18n/index.js';
import type { AnyRecord } from '@/shared/index.js';

/**
 * naru (docs/specs/native-commands.md step B): one Codex run through
 * `codex app-server` instead of `codex exec` (the SDK).
 *
 * `exec` runs a turn and nothing else: Codex's own commands are plain text
 * there, it cannot ask before a command, and a message sent while it works has
 * to wait. The app-server — what Codex's IDE and desktop clients drive — has
 * each of those: approval requests, `turn/steer`, `thread/goal`,
 * `thread/compact`, `review`. A run here is one app-server process for one
 * user message (and the turns a goal keeps starting), like an `exec` was.
 *
 * The run yields the same events the SDK's `runStreamed` did (`thread.started`,
 * `item.*` with snake_case items, `turn.completed` / `turn.failed`, `error`),
 * so the runtime's mapping to chat messages stays one piece of code.
 */

type JsonRpcMessage = {
  id?: number | string;
  method?: string;
  params?: AnyRecord;
  result?: unknown;
  error?: { code?: number; message?: string };
};

/** An exec-style event, as `@openai/codex-sdk`'s `runStreamed` yields them. */
export type CodexRunEvent = AnyRecord & { type: string };

export type CodexApprovalRequest = {
  kind: 'command' | 'fileChange';
  itemId: string;
  /** Non-null on sandbox-escape retries, subcommand approvals, or stdin approvals (Codex 0.179+). */
  approvalId?: string | null;
  command?: string;
  cwd?: string;
  reason?: string;
  additionalPermissions?: AnyRecord | null;
  changes?: Array<{ path: string; kind: string }>;
};
export type CodexApprovalAnswer = 'accept' | 'acceptForSession' | 'decline';

export type CodexAppServerAction =
  | { type: 'turn'; input: AnyRecord[]; model?: string; effort?: string; serviceTierForTurn?: CodexSpeed; plan?: boolean }
  | { type: 'goal'; objective: string }
  | { type: 'compact' }
  | { type: 'review'; target: AnyRecord };

export type CodexBackgroundTerminal = {
  itemId: string;
  processId: string;
  command: string;
  cwd: string;
};

export type CodexTurnHandlers = {
  onApproval(request: CodexApprovalRequest): Promise<CodexApprovalAnswer>;
  onUserInput?(params: AnyRecord): Promise<AnyRecord>;
  onMcpElicitation?(params: AnyRecord): Promise<AnyRecord>;
};

export type CodexAppServerRunOptions = {
  env: NodeJS.ProcessEnv;
  /** Resume this thread, or start a new one when null. */
  threadId: string | null;
  thread: {
    cwd: string;
    model?: string;
    approvalPolicy: string;
    /** Explicit approval reviewer ('user' preserves manual prompts on Codex 0.180+ workspace-write). */
    approvalsReviewer?: 'user' | 'auto_review' | 'guardian_subagent';
    sandbox: string;
    config?: AnyRecord;
    developerInstructions?: string;
  };
  action: CodexAppServerAction;
  onApproval(request: CodexApprovalRequest): Promise<CodexApprovalAnswer>;
  /** codex-parity G5: Codex's own question (`item/tool/requestUserInput`); the answer as Codex wants it. */
  onUserInput?(params: AnyRecord): Promise<AnyRecord>;
  /** codex-parity G7: an MCP server's form or sign-in page (`mcpServer/elicitation/request`). */
  onMcpElicitation?(params: AnyRecord): Promise<AnyRecord>;
  /**
   * When true, ending a turn does not immediately kill the app-server process
   * so the caller can inspect `listBackgroundTerminals()` and hold the process
   * alive while background terminals remain running.
   */
  holdForBackgroundTerminals?: boolean;
  /** Spawns the app-server; tests pass a fake. */
  spawnServer?: () => ChildProcess;
};

export type CodexAppServerRun = {
  events: AsyncIterable<CodexRunEvent>;
  readonly threadId: string | null;
  readonly turnId: string | null;
  /** True while the underlying app-server process and thread are still alive. */
  isAlive?(): boolean;
  /** Lists background terminals still running in this thread (`thread/backgroundTerminals/list`). */
  listBackgroundTerminals?(): Promise<CodexBackgroundTerminal[]>;
  /** Terminates one background terminal by `processId` (`thread/backgroundTerminals/terminate`). */
  terminateBackgroundTerminal?(processId: string): Promise<boolean>;
  /** Registers a listener invoked when a background command completes or the process exits. */
  onBackgroundTerminalEnded?(handler: (itemId: string | null) => void): () => void;
  /** Starts another turn on the already-open thread and returns its event stream. */
  startNextTurn?(action: CodexAppServerAction, handlers: CodexTurnHandlers): Promise<AsyncIterable<CodexRunEvent>>;
  /** Adds a message to the turn that is running (`turn/steer`); false when none is. */
  steer(input: AnyRecord[]): Promise<boolean>;
  /** Stops the running turn and ends the run. */
  interrupt(): Promise<void>;
  /** Ends the process (a run that ended or failed). */
  close(): void;
};

function killCodexChild(child: ChildProcess): void {
  if (process.platform === 'win32' && typeof child.pid === 'number' && child.pid > 0) {
    try {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      killer.on('error', () => {
        try { child.kill(); } catch { /* ignore */ }
      });
      killer.unref?.();
      return;
    } catch {
      // Fall through to child.kill().
    }
  }
  try {
    child.kill();
  } catch {
    // Ignore already-exited child.
  }
}

const REQUEST_TIMEOUT_MS = 60_000;
/** After a turn ends with a goal still active, how long to wait for Codex to start the next one. */
const GOAL_NEXT_TURN_WAIT_MS = 15_000;

const CODEX_PLATFORM_PACKAGE_BY_TARGET: Record<string, string> = {
  'x86_64-unknown-linux-musl': '@openai/codex-linux-x64',
  'aarch64-unknown-linux-musl': '@openai/codex-linux-arm64',
  'x86_64-apple-darwin': '@openai/codex-darwin-x64',
  'aarch64-apple-darwin': '@openai/codex-darwin-arm64',
  'x86_64-pc-windows-msvc': '@openai/codex-win32-x64',
  'aarch64-pc-windows-msvc': '@openai/codex-win32-arm64',
};

function codexTargetTriple(platform: NodeJS.Platform, arch: string): string | null {
  if (platform === 'linux' || platform === 'android') {
    if (arch === 'x64') return 'x86_64-unknown-linux-musl';
    if (arch === 'arm64') return 'aarch64-unknown-linux-musl';
  } else if (platform === 'darwin') {
    if (arch === 'x64') return 'x86_64-apple-darwin';
    if (arch === 'arm64') return 'aarch64-apple-darwin';
  } else if (platform === 'win32') {
    if (arch === 'x64') return 'x86_64-pc-windows-msvc';
    if (arch === 'arm64') return 'aarch64-pc-windows-msvc';
  }
  return null;
}

export function resolveCodexAppServerLauncher(): string {
  return createRequire(import.meta.url).resolve('@openai/codex/bin/codex.js');
}

export type CodexSpawnSpec = {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
};

/**
 * Resolves the native Codex binary directly so Windows never spawns through
 * `@openai/codex/bin/codex.js` (which spawns `codex.exe` with `stdio: 'inherit'`
 * and without `windowsHide: true`, popping up a console window). Falls back to
 * running the Node launcher when the platform binary cannot be located.
 */
export function resolveCodexSpawnSpec(
  codexArgs: string[],
  baseEnv: NodeJS.ProcessEnv = process.env,
  options: {
    launcherPath?: string;
    platform?: NodeJS.Platform;
    arch?: string;
    existsSync?: (target: string) => boolean;
    resolvePackageJson?: (specifier: string) => string;
  } = {},
): CodexSpawnSpec {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const existsSync = options.existsSync ?? fs.existsSync;
  const launcherPath = options.launcherPath ?? resolveCodexAppServerLauncher();
  const pathLib = platform === 'win32' ? path.win32 : path;
  const triple = codexTargetTriple(platform, arch);
  const platformPackage = triple ? CODEX_PLATFORM_PACKAGE_BY_TARGET[triple] : null;
  if (triple && platformPackage) {
    let packageRoot: string;
    try {
      packageRoot = options.launcherPath ? pathLib.resolve(pathLib.dirname(launcherPath), '..') : fs.realpathSync(pathLib.join(pathLib.dirname(launcherPath), '..'));
    } catch {
      packageRoot = pathLib.resolve(pathLib.dirname(launcherPath), '..');
    }
    let vendorRoot: string;
    try {
      const resolvePkg = options.resolvePackageJson ?? ((specifier: string) => createRequire(launcherPath).resolve(specifier));
      vendorRoot = pathLib.join(pathLib.dirname(resolvePkg(`${platformPackage}/package.json`)), 'vendor');
    } catch {
      vendorRoot = pathLib.join(packageRoot, 'vendor');
    }
    const binaryPath = pathLib.join(vendorRoot, triple, 'bin', platform === 'win32' ? 'codex.exe' : 'codex');
    if (existsSync(binaryPath)) {
      const env: NodeJS.ProcessEnv = { ...baseEnv, CODEX_MANAGED_PACKAGE_ROOT: packageRoot };
      delete env.CODEX_MANAGED_BY_NPM;
      delete env.CODEX_MANAGED_BY_BUN;
      delete env.CODEX_MANAGED_BY_PNPM;
      delete env.CODEX_MANAGED_BY_VITE_PLUS;
      delete env.OSC7577_TOKEN;
      delete env.PROGRAM_RESUME_TOKEN;
      env.CODEX_MANAGED_BY_NPM = '1';
      return { command: binaryPath, args: codexArgs, env };
    }
  }
  return { command: process.execPath, args: [launcherPath, ...codexArgs], env: baseEnv };
}

/** The SDK's input items (`{type:'text'}`, `{type:'local_image'}`) as app-server `UserInput`. */
export function toAppServerInput(input: string | AnyRecord[]): AnyRecord[] {
  if (typeof input === 'string') return [{ type: 'text', text: input, text_elements: [] }];
  return input.map((item) => {
    if (item?.type === 'local_image') return { type: 'localImage', path: item.path };
    if (item?.type === 'text') return { type: 'text', text: String(item.text ?? ''), text_elements: [] };
    return item;
  });
}

const STATUS_MAP: Record<string, string> = { inProgress: 'in_progress', completed: 'completed', failed: 'failed', declined: 'failed' };

/** An app-server `ThreadItem` (camelCase) as the SDK's exec item, or null when the chat does not show it. */
export function toExecItem(item: AnyRecord | null | undefined): AnyRecord | null {
  if (!item || typeof item !== 'object') return null;
  const status = STATUS_MAP[String(item.status)] ?? item.status;
  switch (item.type) {
    case 'agentMessage':
      return { id: item.id, type: 'agent_message', text: String(item.text ?? '') };
    case 'reasoning': {
      const parts = [...(Array.isArray(item.summary) ? item.summary : []), ...(Array.isArray(item.content) ? item.content : [])]
        .map((part) => (typeof part === 'string' ? part : String(part?.text ?? '')))
        .filter((text) => text.trim());
      return parts.length ? { id: item.id, type: 'reasoning', text: parts.join('\n\n') } : null;
    }
    case 'commandExecution':
      return {
        id: item.id,
        type: 'command_execution',
        command: String(item.command ?? ''),
        aggregated_output: typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput : '',
        exit_code: typeof item.exitCode === 'number' ? item.exitCode : undefined,
        status,
      };
    case 'fileChange':
      return {
        id: item.id,
        type: 'file_change',
        changes: (Array.isArray(item.changes) ? item.changes : []).map((change: AnyRecord) => ({
          path: String(change?.path ?? ''),
          kind: String(change?.kind?.type ?? change?.kind ?? 'update'),
          // codex-parity G21: what changed, shown as the same diff an Edit row shows.
          ...(typeof change?.diff === 'string' && change.diff ? { diff: change.diff } : {}),
        })),
        status,
      };
    case 'mcpToolCall':
      return {
        id: item.id,
        type: 'mcp_tool_call',
        server: item.server,
        tool: item.tool,
        arguments: item.arguments,
        result: item.result ?? undefined,
        error: item.error ?? undefined,
        status,
      };
    case 'webSearch':
      return { id: item.id, type: 'web_search', query: String(item.query ?? '') };
    case 'imageGeneration':
      return {
        id: item.id,
        type: 'image_generation',
        status: status || 'completed',
        ...(typeof item.revisedPrompt === 'string' && item.revisedPrompt ? { revised_prompt: item.revisedPrompt } : {}),
        ...(typeof item.savedPath === 'string' && item.savedPath ? { saved_path: item.savedPath } : {}),
        ...(typeof item.result === 'string' && item.result ? { result: item.result } : {}),
        ...(item.failure ? { failure: item.failure } : {}),
      };
    case 'plan':
      // A proposed plan: the chat draws it as a plan card, as it does from history.
      return typeof item.text === 'string' && item.text.trim()
        ? { id: item.id, type: 'agent_message', text: `<proposed_plan>\n${item.text}\n</proposed_plan>` }
        : null;
    case 'contextCompaction':
      return {
        id: item.id,
        type: 'context_compaction',
        status: item.status === 'failed'
          ? 'failed'
          : (typeof item.completedAtMs === 'number' || item.status === 'completed')
            ? 'completed'
            : 'in_progress',
        ...(typeof item.startedAtMs === 'number' ? { startedAtMs: item.startedAtMs } : {}),
        ...(typeof item.completedAtMs === 'number' ? { completedAtMs: item.completedAtMs } : {}),
      };
    case 'enteredReviewMode':
    case 'exitedReviewMode':
      // The review's findings arrive as the exit item's text.
      return item.type === 'exitedReviewMode' && typeof item.review === 'string' && item.review.trim()
        ? { id: item.id, type: 'agent_message', text: item.review }
        : null;
    default:
      return null;
  }
}

/** An app-server error message is often the API's JSON; the readable part is inside. */
export function readableCodexError(message: unknown): string {
  const text = String(message ?? '').trim();
  if (!text.startsWith('{')) return text || 'Codex error';
  try {
    const parsed = JSON.parse(text) as AnyRecord;
    const inner = parsed?.error?.message ?? parsed?.message;
    // Keep the code words naru's own explanations look for.
    const code = [parsed?.error?.code, parsed?.error?.subreason].filter(Boolean).join(' ');
    return inner ? `${inner}${code ? ` (${code})` : ''}` : text;
  } catch {
    return text;
  }
}

/** Starts one run. Resolves once the thread is open and the action was accepted. */
export async function startCodexAppServerRun(options: CodexAppServerRunOptions): Promise<CodexAppServerRun> {
  const child = options.spawnServer
    ? options.spawnServer()
    : (() => {
      const spec = resolveCodexSpawnSpec(['app-server'], options.env);
      return spawn(spec.command, spec.args, { env: spec.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    })();

  let stderr = '';
  child.stderr?.on('data', (chunk) => { stderr = (stderr + String(chunk)).slice(-2000); });
  child.stderr?.on('error', () => {});

  // ---- the event queue the runtime reads ----
  const queue: CodexRunEvent[] = [];
  let wake: (() => void) | null = null;
  let ended = false;
  const push = (event: CodexRunEvent) => {
    if (ended) return;
    queue.push(event);
    wake?.();
  };
  const end = () => {
    if (ended) return;
    ended = true;
    wake?.();
  };

  // ---- JSON-RPC ----
  let nextId = 1;
  const pending = new Map<number, (message: JsonRpcMessage) => void>();
  let exitReason: string | null = null;
  const write = (message: AnyRecord) => {
    if (exitReason) return;
    try {
      child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    } catch {
      // The exit handler reports a dead process.
    }
  };
  const call = (method: string, params: unknown): Promise<AnyRecord> => new Promise((resolve, reject) => {
    if (exitReason) {
      reject(new Error(`Codex app-server is not running: ${exitReason}`));
      return;
    }
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Codex app-server did not answer "${method}" in time.`));
    }, REQUEST_TIMEOUT_MS);
    timer.unref?.();
    pending.set(id, (message) => {
      clearTimeout(timer);
      if (message.error) reject(new Error(message.error.message || `Codex app-server refused "${method}".`));
      else resolve((message.result ?? {}) as AnyRecord);
    });
    write({ id, method, params });
  });

  // ---- run state ----
  let threadId: string | null = options.threadId;
  let turnId: string | null = null;
  let currentAction: CodexAppServerAction = options.action;
  let activeHandlers: CodexTurnHandlers = {
    onApproval: options.onApproval,
    onUserInput: options.onUserInput,
    onMcpElicitation: options.onMcpElicitation,
  };
  let goalActive = currentAction.type === 'goal';
  let lastUsage: AnyRecord | null = null;
  let preCompactTokens: number | null = null;
  let lastFailure: string | null = null;
  let finishTimer: NodeJS.Timeout | null = null;
  let interrupted = false;
  let errorCount = 0;
  const bgEndHandlers = new Set<(itemId: string | null) => void>();
  const notifyBgEnd = (itemId: string | null) => {
    for (const handler of [...bgEndHandlers]) {
      try {
        handler(itemId);
      } catch {
        // Never break notification dispatch.
      }
    }
  };
  // A file change asks for approval by item id; its files came with the item.
  const fileChanges = new Map<string, Array<{ path: string; kind: string }>>();
  // Live state for progressive items (command output, MCP progress, reasoning deltas).
  const activeCommands = new Map<string, { command: string; output: string; lastEmitAt: number }>();
  const activeMcpCalls = new Map<string, { server: unknown; tool: unknown; arguments: unknown }>();
  const activeReasoning = new Map<string, { summary: string; content: string; lastEmitAt: number }>();
  const STREAM_DELTA_THROTTLE_MS = 120;
  const MAX_LIVE_CMD_OUTPUT_CHARS = 64_000;

  const finishRun = (event: CodexRunEvent) => {
    if (finishTimer) clearTimeout(finishTimer);
    push(event);
    end();
  };

  const usageEvent = (): AnyRecord => {
    const last = lastUsage?.last ?? lastUsage?.total;
    return last
      ? {
        input_tokens: last.inputTokens ?? 0,
        cached_input_tokens: last.cachedInputTokens ?? 0,
        output_tokens: last.outputTokens ?? 0,
        total_tokens: last.totalTokens ?? 0,
        model_context_window: lastUsage?.modelContextWindow ?? undefined,
      }
      : {};
  };

  const onTurnCompleted = (turn: AnyRecord) => {
    turnId = null;
    const status = String(turn?.status ?? 'completed');
    if (status === 'failed') {
      finishRun({ type: 'turn.failed', error: { message: readableCodexError(turn?.error?.message ?? lastFailure ?? 'Turn failed') } });
      return;
    }
    if (status === 'interrupted' || interrupted) {
      end();
      return;
    }
    if (goalActive) {
      // A goal keeps Codex going: it starts the next turn itself. Wait for it.
      if (finishTimer) clearTimeout(finishTimer);
      finishTimer = setTimeout(() => finishRun({ type: 'turn.completed', usage: usageEvent() }), GOAL_NEXT_TURN_WAIT_MS);
      finishTimer.unref?.();
      return;
    }
    finishRun({ type: 'turn.completed', usage: usageEvent() });
  };

  const onNotification = (method: string, params: AnyRecord) => {
    if (params?.threadId && threadId && params.threadId !== threadId) return;
    switch (method) {
      case 'turn/started':
        if (finishTimer) {
          clearTimeout(finishTimer);
          finishTimer = null;
        }
        turnId = params?.turn?.id ?? turnId;
        return;
      case 'item/started':
      case 'item/completed': {
        const item = toExecItem(params?.item);
        const rawItemId = String(params?.item?.id ?? '');
        if (item?.type === 'file_change') fileChanges.set(String(item.id), item.changes);
        if (method === 'item/started' && rawItemId) {
          if (item?.type === 'command_execution') {
            activeCommands.set(rawItemId, { command: String(item.command ?? ''), output: String(item.aggregated_output ?? ''), lastEmitAt: 0 });
          } else if (item?.type === 'mcp_tool_call') {
            activeMcpCalls.set(rawItemId, { server: item.server, tool: item.tool, arguments: item.arguments });
          } else if (params?.item?.type === 'reasoning') {
            activeReasoning.set(rawItemId, { summary: '', content: '', lastEmitAt: 0 });
          }
        } else if (method === 'item/completed' && rawItemId) {
          activeCommands.delete(rawItemId);
          activeMcpCalls.delete(rawItemId);
          activeReasoning.delete(rawItemId);
          if (item?.type === 'command_execution') {
            notifyBgEnd(rawItemId);
          }
        }
        if (item?.type === 'context_compaction') {
          const trigger = currentAction.type === 'compact' ? 'manual' : 'auto';
          if (method === 'item/started') {
            preCompactTokens = Number(lastUsage?.last?.totalTokens ?? lastUsage?.total?.totalTokens) || null;
            push({
              type: 'item.started',
              item: { ...item, status: 'in_progress', trigger },
            });
          } else {
            const postTokens = Number(lastUsage?.last?.totalTokens) || undefined;
            const startedAtMs = typeof params?.item?.startedAtMs === 'number' ? params.item.startedAtMs : null;
            const completedAtMs = typeof params?.item?.completedAtMs === 'number' ? params.item.completedAtMs : null;
            const durationMs = startedAtMs !== null && completedAtMs !== null && completedAtMs >= startedAtMs
              ? completedAtMs - startedAtMs
              : undefined;
            push({
              type: 'item.completed',
              item: {
                ...item,
                status: item.status === 'failed' ? 'failed' : 'completed',
                trigger,
                ...(preCompactTokens && preCompactTokens > 0 ? { preTokens: preCompactTokens } : {}),
                ...(postTokens && postTokens > 0 ? { postTokens } : {}),
                ...(durationMs !== undefined && durationMs > 0 ? { durationMs } : {}),
              },
            });
            preCompactTokens = null;
          }
          return;
        }
        if (item) push({ type: method === 'item/started' ? 'item.started' : 'item.completed', item });
        return;
      }
      case 'item/agentMessage/delta':
        // codex-parity G8: the answer as it is written; the runtime gates and streams it.
        if (typeof params?.delta === 'string' && params.delta) {
          push({ type: 'agent.delta', itemId: String(params?.itemId ?? ''), delta: params.delta });
        }
        return;
      case 'item/commandExecution/outputDelta': {
        // Codex 0.180+: stream live shell output into the in-progress Bash card.
        const itemId = String(params?.itemId ?? '');
        const delta = typeof params?.delta === 'string' ? params.delta : '';
        if (!itemId || !delta) return;
        const entry = activeCommands.get(itemId) ?? { command: '', output: '', lastEmitAt: 0 };
        entry.output = (entry.output + delta).slice(-MAX_LIVE_CMD_OUTPUT_CHARS);
        activeCommands.set(itemId, entry);
        const now = Date.now();
        if (now - entry.lastEmitAt >= STREAM_DELTA_THROTTLE_MS) {
          entry.lastEmitAt = now;
          push({
            type: 'item.updated',
            item: {
              id: itemId,
              type: 'command_execution',
              command: entry.command,
              aggregated_output: entry.output,
              status: 'in_progress',
            },
          });
        }
        return;
      }
      case 'item/mcpToolCall/progress': {
        // Codex 0.180+: long-running MCP tasks stream live progress messages.
        const itemId = String(params?.itemId ?? '');
        const message = typeof params?.message === 'string' ? params.message.trim() : '';
        if (!itemId || !message) return;
        const meta = activeMcpCalls.get(itemId);
        push({
          type: 'item.updated',
          item: {
            id: itemId,
            type: 'mcp_tool_call',
            server: meta?.server,
            tool: meta?.tool,
            arguments: meta?.arguments,
            progress: message,
            status: 'in_progress',
          },
        });
        return;
      }
      case 'item/reasoning/summaryPartAdded': {
        const itemId = String(params?.itemId ?? '');
        if (!itemId) return;
        const entry = activeReasoning.get(itemId) ?? { summary: '', content: '', lastEmitAt: 0 };
        if (entry.summary && !entry.summary.endsWith('\n\n')) entry.summary += '\n\n';
        activeReasoning.set(itemId, entry);
        return;
      }
      case 'item/reasoning/summaryTextDelta':
      case 'item/reasoning/textDelta': {
        const itemId = String(params?.itemId ?? '');
        const delta = typeof params?.delta === 'string' ? params.delta : '';
        if (!itemId || !delta) return;
        const entry = activeReasoning.get(itemId) ?? { summary: '', content: '', lastEmitAt: 0 };
        if (method === 'item/reasoning/summaryTextDelta') entry.summary += delta;
        else entry.content += delta;
        activeReasoning.set(itemId, entry);
        const now = Date.now();
        if (now - entry.lastEmitAt >= STREAM_DELTA_THROTTLE_MS) {
          entry.lastEmitAt = now;
          const combined = [entry.summary.trim(), entry.content.trim()].filter(Boolean).join('\n\n');
          if (combined) {
            push({ type: 'item.updated', item: { id: itemId, type: 'reasoning', text: combined } });
          }
        }
        return;
      }
      case 'turn/plan/updated': {
        const plan = Array.isArray(params?.plan) ? params.plan : [];
        if (plan.length) {
          push({
            type: 'item.updated',
            item: {
              id: `plan_${params?.turnId ?? 'turn'}`,
              type: 'todo_list',
              // codex-parity G13: keep the step in flight (`inProgress`), not only done / not done.
              items: plan.map((step: AnyRecord) => ({
                text: String(step?.step ?? ''),
                completed: step?.status === 'completed',
                status: step?.status === 'completed' ? 'completed' : step?.status === 'inProgress' ? 'in_progress' : 'pending',
              })),
            },
          });
        }
        return;
      }
      case 'thread/tokenUsage/updated':
        lastUsage = params?.tokenUsage ?? lastUsage;
        // codex-parity G12: the context meter moves during the turn, not only at its end.
        if (lastUsage) push({ type: 'token.usage', usage: usageEvent() });
        return;
      case 'thread/goal/updated':
        goalActive = params?.goal?.status === 'active';
        return;
      case 'thread/goal/cleared':
        goalActive = false;
        return;
      case 'error':
        if (params?.willRetry) return;
        lastFailure = readableCodexError(params?.error?.message);
        // As an error item: the chat draws those (a bare `error` event it does not).
        push({
          type: 'item.completed',
          item: { id: `error_${++errorCount}`, type: 'error', message: lastFailure },
          codexErrorInfo: params?.error?.codexErrorInfo ?? null,
        });
        return;
      case 'turn/completed':
        onTurnCompleted(params?.turn ?? {});
        return;
      default:
    }
  };

  const onRequest = async (id: number | string, method: string, params: AnyRecord) => {
    const respond = (result: unknown) => write({ id, result });
    try {
      if (method === 'item/commandExecution/requestApproval') {
        const decision = await activeHandlers.onApproval({
          kind: 'command',
          itemId: String(params?.itemId ?? ''),
          approvalId: typeof params?.approvalId === 'string' && params.approvalId ? params.approvalId : null,
          command: typeof params?.command === 'string' ? params.command : undefined,
          cwd: typeof params?.cwd === 'string' ? params.cwd : undefined,
          reason: typeof params?.reason === 'string' ? params.reason : undefined,
          additionalPermissions: params?.additionalPermissions && typeof params.additionalPermissions === 'object'
            ? (params.additionalPermissions as AnyRecord)
            : null,
        });
        respond({ decision });
        return;
      }
      if (method === 'item/fileChange/requestApproval') {
        const decision = await activeHandlers.onApproval({
          kind: 'fileChange',
          itemId: String(params?.itemId ?? ''),
          reason: typeof params?.reason === 'string' ? params.reason : undefined,
          changes: fileChanges.get(String(params?.itemId ?? '')),
        });
        respond({ decision });
        return;
      }
      if (method === 'item/tool/requestUserInput') {
        respond(activeHandlers.onUserInput ? await activeHandlers.onUserInput(params) : { answers: {} });
        return;
      }
      if (method === 'mcpServer/elicitation/request') {
        respond(activeHandlers.onMcpElicitation ? await activeHandlers.onMcpElicitation(params) : { action: 'decline', content: null });
        return;
      }
      // Anything else naru cannot answer here is refused rather than left hanging.
      write({ id, error: { code: -32601, message: `naru does not handle ${method}` } });
    } catch (error) {
      write({ id, error: { code: -32603, message: (error as Error)?.message || 'failed' } });
    }
  };

  const reader = readline.createInterface({ input: child.stdout! });
  reader.on('line', (line) => {
    if (!line.trim()) return;
    let message: JsonRpcMessage;
    try {
      message = JSON.parse(line) as JsonRpcMessage;
    } catch {
      return;
    }
    if (message.method && message.id !== undefined) {
      void onRequest(message.id, message.method, message.params ?? {});
      return;
    }
    if (message.method) {
      onNotification(message.method, message.params ?? {});
      return;
    }
    if (typeof message.id === 'number') {
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    }
  });

  const onExit = (reason: string) => {
    if (exitReason) return;
    exitReason = reason;
    for (const resolve of pending.values()) resolve({ error: { message: reason } });
    pending.clear();
    if (!ended && !interrupted) {
      const detail = stderr.trim().split('\n').slice(-1)[0];
      push({ type: 'item.completed', item: { id: `error_${++errorCount}`, type: 'error', message: `Codex stopped unexpectedly (${reason})${detail ? `: ${detail}` : ''}` } });
    }
    notifyBgEnd(null);
    end();
  };
  child.on('error', (error) => onExit(error.message));
  child.on('exit', (code, signal) => onExit(`code ${code ?? 'null'}, signal ${signal ?? 'null'}`));
  child.stdin?.on('error', (error) => onExit(error.message));
  child.stdout?.on('error', (error) => onExit(error.message));

  const close = () => {
    if (finishTimer) clearTimeout(finishTimer);
    reader.close();
    if (!exitReason) {
      exitReason = 'closed';
      killCodexChild(child);
    }
    bgEndHandlers.clear();
    end();
  };

  const dispatchAction = async (action: CodexAppServerAction): Promise<void> => {
    if (!threadId) throw new Error('Codex thread is not open.');
    currentAction = action;
    goalActive = action.type === 'goal';
    lastFailure = null;
    interrupted = false;
    turnId = null;
    if (action.type === 'turn') {
      const started = await call('turn/start', {
        threadId,
        input: action.input,
        ...(action.model ? { model: action.model } : {}),
        ...(action.effort ? { effort: action.effort } : {}),
        // Per turn only. Never change the CLI profile or other conversations.
        ...(action.serviceTierForTurn ? { serviceTierForTurn: action.serviceTierForTurn } : {}),
        // codex-parity G6: Codex's own plan mode. `developer_instructions: null` keeps the
        // thread's (naru's kit) instructions — measured 2026-12-17; the model is required.
        ...(action.plan && action.model
          ? { collaborationMode: { mode: 'plan', settings: { model: action.model, reasoning_effort: action.effort ?? null, developer_instructions: null } } }
          : {}),
      });
      turnId = started?.turn?.id ?? turnId;
    } else if (action.type === 'goal') {
      await call('thread/goal/set', { threadId, objective: action.objective, status: 'active' });
    } else if (action.type === 'compact') {
      await call('thread/compact/start', { threadId });
    } else {
      await call('review/start', { threadId, target: action.target });
    }
  };

  try {
    // codex-parity step 2: the experimental API carries plan mode (`collaborationMode`) and
    // the question tool. The bundled Codex is pinned, so these do not shift under naru.
    await call('initialize', { clientInfo: { name: 'naru', title: 'naru', version: '1' }, capabilities: { experimentalApi: true } });
    write({ method: 'initialized', params: {} });

    const threadParams: AnyRecord = {
      cwd: options.thread.cwd,
      approvalPolicy: options.thread.approvalPolicy,
      ...(options.thread.approvalsReviewer ? { approvalsReviewer: options.thread.approvalsReviewer } : {}),
      sandbox: options.thread.sandbox,
      ...(options.thread.model ? { model: options.thread.model } : {}),
      ...(options.thread.config ? { config: options.thread.config } : {}),
      ...(options.thread.developerInstructions ? { developerInstructions: options.thread.developerInstructions } : {}),
    };
    const opened = options.threadId
      ? await call('thread/resume', { threadId: options.threadId, ...threadParams })
      : await call('thread/start', threadParams);
    threadId = String(opened?.thread?.id ?? options.threadId ?? '') || null;
    if (!options.threadId && threadId) push({ type: 'thread.started', thread_id: threadId });
    if (!threadId) throw new Error('Codex did not open a thread.');

    await dispatchAction(options.action);
  } catch (error) {
    close();
    throw new Error(`${(error as Error)?.message || error}${stderr.trim() ? ` — ${stderr.trim().split('\n').slice(-1)[0]}` : ''}`);
  }

  async function* createTurnEvents(): AsyncGenerator<CodexRunEvent> {
    try {
      for (;;) {
        while (queue.length) yield queue.shift()!;
        if (ended) return;
        await new Promise<void>((resolve) => { wake = resolve; });
        wake = null;
      }
    } finally {
      if (!options.holdForBackgroundTerminals) {
        close();
      }
    }
  }

  return {
    events: createTurnEvents(),
    get threadId() { return threadId; },
    get turnId() { return turnId; },
    isAlive(): boolean {
      return !exitReason && Boolean(threadId);
    },
    async listBackgroundTerminals(): Promise<CodexBackgroundTerminal[]> {
      if (exitReason || !threadId) return [];
      try {
        const res = await call('thread/backgroundTerminals/list', { threadId });
        const rows = Array.isArray(res?.data) ? res.data : [];
        return rows
          .filter((row: AnyRecord) => row && typeof row.processId === 'string' && row.processId)
          .map((row: AnyRecord) => ({
            itemId: String(row.itemId ?? ''),
            processId: String(row.processId),
            command: String(row.command ?? ''),
            cwd: String(row.cwd ?? ''),
          }));
      } catch {
        return [];
      }
    },
    async terminateBackgroundTerminal(processId: string): Promise<boolean> {
      if (exitReason || !threadId || !processId) return false;
      try {
        const res = await call('thread/backgroundTerminals/terminate', { threadId, processId });
        return Boolean(res?.terminated ?? true);
      } catch {
        return false;
      }
    },
    onBackgroundTerminalEnded(handler: (itemId: string | null) => void): () => void {
      bgEndHandlers.add(handler);
      return () => { bgEndHandlers.delete(handler); };
    },
    async startNextTurn(nextAction: CodexAppServerAction, handlers: CodexTurnHandlers): Promise<AsyncIterable<CodexRunEvent>> {
      if (exitReason || !threadId) {
        throw new Error('Codex app-server is not running.');
      }
      if (finishTimer) {
        clearTimeout(finishTimer);
        finishTimer = null;
      }
      queue.length = 0;
      ended = false;
      wake = null;
      activeHandlers = handlers;
      await dispatchAction(nextAction);
      return createTurnEvents();
    },
    async steer(input: AnyRecord[]): Promise<boolean> {
      if (!threadId || !turnId || ended) return false;
      try {
        await call('turn/steer', { threadId, expectedTurnId: turnId, input });
        return true;
      } catch {
        return false;
      }
    },
    async interrupt(): Promise<void> {
      interrupted = true;
      goalActive = false;
      if (threadId && turnId && !exitReason) {
        await Promise.race([
          call('turn/interrupt', { threadId, turnId }).catch(() => {}),
          new Promise((resolve) => setTimeout(resolve, 3000).unref?.()),
        ]);
      }
      close();
    },
    close,
  };
}

/** One short app-server exchange that needs no turn (`/status`, `/goal` with nothing after it). */
export async function withCodexAppServer<T>(
  env: NodeJS.ProcessEnv,
  run: (call: (method: string, params: unknown) => Promise<AnyRecord>) => Promise<T>,
  options: { timeoutMs?: number } = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const spec = resolveCodexSpawnSpec(['app-server'], env);
  const child = spawn(spec.command, spec.args, { env: spec.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  child.stderr?.on('data', () => {});
  child.stderr?.on('error', () => {});
  let nextId = 1;
  const pending = new Map<number, (message: JsonRpcMessage) => void>();
  let dead: string | null = null;
  const reader = readline.createInterface({ input: child.stdout! });
  reader.on('line', (line) => {
    let message: JsonRpcMessage;
    try {
      message = JSON.parse(line) as JsonRpcMessage;
    } catch {
      return;
    }
    if (message.method && message.id !== undefined) {
      child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'not handled' } })}\n`);
      return;
    }
    if (typeof message.id === 'number' && !message.method) {
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    }
  });
  const fail = (reason: string) => {
    dead = reason;
    for (const resolve of pending.values()) resolve({ error: { message: reason } });
    pending.clear();
  };
  child.on('error', (error) => fail(error.message));
  child.on('exit', () => fail('exited'));
  child.stdin?.on('error', (error) => fail(error.message));
  const call = (method: string, params: unknown): Promise<AnyRecord> => new Promise((resolve, reject) => {
    if (dead) {
      reject(new Error(dead));
      return;
    }
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`"${method}" timed out`));
    }, timeoutMs);
    timer.unref?.();
    pending.set(id, (message) => {
      clearTimeout(timer);
      if (message.error) reject(new Error(message.error.message || method));
      else resolve((message.result ?? {}) as AnyRecord);
    });
    child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  try {
    await call('initialize', { clientInfo: { name: 'naru', title: 'naru', version: '1' }, capabilities: {} });
    child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'initialized', params: {} })}\n`);
    return await run(call);
  } finally {
    reader.close();
    child.kill();
  }
}

export type CodexEphemeralForkOptions = {
  threadId: string;
  cwd: string;
  prompt: string;
  effort?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  spawnServer?: () => ChildProcess;
};

export type CodexEphemeralForkResult =
  | { ok: true; forkId: string; text: string; usage: { input: number; cacheRead: number; cacheWrite: number; output: number }; ms: number }
  | { ok: false; why: string };

/**
 * Runs a read-only, non-persisted side-question against an existing Codex
 * thread via `thread/fork` (`ephemeral: true, excludeTurns: true`) + a single
 * `turn/start`. Writes zero rollout files and refuses every approval/tool
 * prompt so the parent conversation is never touched.
 */
export async function askCodexEphemeralFork(options: CodexEphemeralForkOptions): Promise<CodexEphemeralForkResult> {
  const t0 = Date.now();
  const timeoutMs = options.timeoutMs ?? 60_000;
  const child = options.spawnServer
    ? options.spawnServer()
    : (() => {
      const spec = resolveCodexSpawnSpec(['app-server'], options.env ?? process.env);
      return spawn(spec.command, spec.args, { env: spec.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    })();
  child.stderr?.on('data', () => {});
  child.stderr?.on('error', () => {});

  let nextId = 1;
  const pending = new Map<number, (message: JsonRpcMessage) => void>();
  let dead: string | null = null;
  let forkId: string | null = null;
  let turnId: string | null = null;
  let answerText = '';
  let streamedDelta = '';
  let lastUsage: AnyRecord | null = null;
  let turnResolve: ((status: { status: string; error?: string }) => void) | null = null;

  const write = (message: AnyRecord) => {
    if (dead) return;
    try {
      child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    } catch {
      // Exit handler settles pending calls.
    }
  };

  const reader = readline.createInterface({ input: child.stdout! });
  reader.on('line', (line) => {
    if (!line.trim()) return;
    let message: JsonRpcMessage;
    try {
      message = JSON.parse(line) as JsonRpcMessage;
    } catch {
      return;
    }
    if (message.method && message.id !== undefined) {
      if (message.method === 'item/commandExecution/requestApproval' || message.method === 'item/fileChange/requestApproval') {
        write({ id: message.id, result: { decision: 'decline' } });
      } else {
        write({ id: message.id, error: { code: -32601, message: 'ephemeral fork is read-only' } });
      }
      return;
    }
    if (message.method) {
      const params = message.params ?? {};
      if (forkId && params.threadId && params.threadId !== forkId) return;
      if (message.method === 'turn/started' && params.turn?.id) {
        turnId = String(params.turn.id);
      } else if (message.method === 'item/agentMessage/delta' && typeof params.delta === 'string') {
        streamedDelta += params.delta;
      } else if (message.method === 'item/completed' && params.item?.type === 'agentMessage') {
        const text = String(params.item.text ?? '').trim();
        if (text) answerText = text;
      } else if (message.method === 'thread/tokenUsage/updated' && params.tokenUsage) {
        lastUsage = params.tokenUsage as AnyRecord;
      } else if (message.method === 'turn/completed') {
        const turn = (params.turn ?? {}) as AnyRecord;
        turnResolve?.({
          status: String(turn.status ?? 'completed'),
          error: turn.error?.message ? readableCodexError(turn.error.message) : undefined,
        });
      }
      return;
    }
    if (typeof message.id === 'number') {
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    }
  });

  const failAll = (reason: string) => {
    if (dead) return;
    dead = reason;
    for (const resolve of pending.values()) resolve({ error: { message: reason } });
    pending.clear();
    turnResolve?.({ status: 'failed', error: reason });
  };
  child.on('error', (error) => failAll(error.message));
  child.on('exit', (code, signal) => failAll(`exited (${code ?? 'null'}/${signal ?? 'null'})`));
  child.stdin?.on('error', (error) => failAll(error.message));

  const call = (method: string, params: unknown): Promise<AnyRecord> => new Promise((resolve, reject) => {
    if (dead) {
      reject(new Error(dead));
      return;
    }
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`"${method}" timed out`));
    }, timeoutMs);
    timer.unref?.();
    pending.set(id, (message) => {
      clearTimeout(timer);
      if (message.error) reject(new Error(message.error.message || method));
      else resolve((message.result ?? {}) as AnyRecord);
    });
    write({ id, method, params });
  });

  const onAbort = () => {
    if (forkId && turnId && !dead) {
      write({ id: nextId++, method: 'turn/interrupt', params: { threadId: forkId, turnId } });
    }
    failAll('aborted');
  };
  options.signal?.addEventListener('abort', onAbort);
  const overallTimer = setTimeout(() => failAll('timed out'), timeoutMs);
  overallTimer.unref?.();

  try {
    if (options.signal?.aborted) return { ok: false, why: 'aborted' };
    await call('initialize', {
      clientInfo: { name: 'naru', title: 'naru', version: '1' },
      capabilities: { experimentalApi: true },
    });
    write({ method: 'initialized', params: {} });

    const forked = await call('thread/fork', {
      threadId: options.threadId,
      ephemeral: true,
      excludeTurns: true,
      sandbox: 'read-only',
      approvalPolicy: 'never',
      cwd: options.cwd,
      config: {
        mcp_servers: {},
        'features.memories': false,
        'memories.use_memories': false,
        'memories.generate_memories': false,
      },
    });
    forkId = String(forked?.thread?.id ?? '') || null;
    if (!forkId) return { ok: false, why: 'Codex ephemeral fork returned no thread id' };

    const turnDone = new Promise<{ status: string; error?: string }>((resolve) => {
      turnResolve = resolve;
    });
    const started = await call('turn/start', {
      threadId: forkId,
      input: [{ type: 'text', text: options.prompt, text_elements: [] }],
      effort: options.effort ?? 'low',
    });
    turnId = started?.turn?.id ? String(started.turn.id) : turnId;
    const outcome = await turnDone;
    if (options.signal?.aborted) return { ok: false, why: 'aborted' };
    if (outcome.status !== 'completed') {
      return { ok: false, why: outcome.error || `Codex fork turn ${outcome.status}` };
    }
    const finalText = (answerText || streamedDelta).trim();
    if (!finalText) return { ok: false, why: 'Codex fork returned empty answer' };
    const usageObj = lastUsage as AnyRecord | null;
    const u = (usageObj?.last ?? usageObj?.total ?? {}) as AnyRecord;
    return {
      ok: true,
      forkId,
      text: finalText,
      usage: {
        input: Number(u.inputTokens ?? 0),
        cacheRead: Number(u.cachedInputTokens ?? 0),
        cacheWrite: 0,
        output: Number(u.outputTokens ?? 0),
      },
      ms: Date.now() - t0,
    };
  } catch (error) {
    return { ok: false, why: error instanceof Error ? error.message : String(error) };
  } finally {
    clearTimeout(overallTimer);
    options.signal?.removeEventListener('abort', onAbort);
    reader.close();
    if (!dead) {
      dead = 'closed';
      child.kill();
    }
  }
}
