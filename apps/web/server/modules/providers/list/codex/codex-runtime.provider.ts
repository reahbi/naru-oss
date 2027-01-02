/**
 * OpenAI Codex SDK Integration
 * =============================
 *
 * This module provides integration with the OpenAI Codex SDK for non-interactive
 * chat sessions. It mirrors the Claude runtime adapter for consistency.
 *
 * ## Usage
 *
 * - codexRuntime.run(command, options, writer, context) - Execute a streamed prompt
 * - codexRuntime.abort(sessionId) - Cancel an active session
 */

import { randomUUID } from 'node:crypto';
import fsSync from 'node:fs';
import { readFile } from 'node:fs/promises';

import { resolveCodexSpeed } from '../../../../../shared/codexSpeed.js';
import TOML from '@iarna/toml';

import {
  appendFilesInputTag,
  buildCodexInputItems,
  normalizeImageDescriptors,
  createCompleteMessage,
  createNormalizedMessage,
} from '@/shared/index.js';
import { notifyRunFailed, notifyRunStopped } from '@/modules/notifications/index.js';
import { codexPlanUsage } from '@/modules/plan-usage/index.js';
import { codexHomePath } from '@/modules/providers/list/codex/codex-home.js';
import { importCodexGeneratedImageSync } from '@/modules/providers/list/codex/codex-image-asset.js';
import { catalogForAccount, CODEX_PREDEFINED_MODELS, CodexProviderModels, readCodexAccountModels } from '@/modules/providers/list/codex/codex-models.provider.js';
import type { AnyRecord, ProviderRuntimeContext, ProviderRuntimeWriter } from '@/shared/index.js';
import type { BackgroundTaskSummary, NaruKitBag, ProviderPermissionDecision } from '@/shared/types.js';
import { naruKitBridge } from '@/modules/naru-kit/index.js';
import { resolveUserLanguage } from '@/modules/user/user-language.js';
import { tr } from '@/shared/i18n/index.js';
import { getLocaleMeta } from '../../../../../shared/locales.js';
import { wrapNaruContext } from '@/shared/naru-context.js';
import { codexAutoCompactLimit, getAutoCompactOverride } from '@/modules/providers/services/auto-compact-limit.js';
import { resolveWorktreeSandboxDirsSync } from '@/modules/worktrees/worktree-naru.tool.js';
import {
  startCodexAppServerRun,
  toAppServerInput,
  withCodexAppServer,
} from '@/modules/providers/list/codex/codex-app-server.run.js';
import type { CodexAppServerAction, CodexAppServerRun, CodexApprovalAnswer, CodexApprovalRequest, CodexBackgroundTerminal } from '@/modules/providers/list/codex/codex-app-server.run.js';
import { createCodexStreamGate } from '@/modules/providers/list/codex/codex-stream-gate.js';
import {
  buildCodexMcpFormResponse,
  buildCodexUserInputResponse,
  parseCodexMcpElicitation,
  parseCodexUserInput,
} from '@/modules/providers/list/codex/codex-user-input.js';

type ActiveCodexSession = {
  run: CodexAppServerRun | null;
  status: 'running' | 'aborted' | 'completed';
  abortController: AbortController;
  startedAt: string;
  /** Files steered into the run are resolved against this. */
  cwd: string;
  /** Background terminals carried into this turn from a held app-server. */
  backgroundTasks?: Map<string, BackgroundTaskSummary>;
};

type HeldCodexRun = {
  sessionKey: string;
  threadId: string;
  run: CodexAppServerRun;
  cwd: string;
  permissionMode: string;
  /** The naru-kit token owned by this app-server's spawned MCP children. */
  bridgeToken: string | null;
  tasks: Map<string, BackgroundTaskSummary>;
  holdTimer: NodeJS.Timeout;
  unsubscribeEnd: () => void;
  heldAt: number;
};

const CODEX_BG_HOLD_CEILING_MS = 30 * 60 * 1000;
const MAX_HELD_CODEX_RUNS = 6;
const heldCodexRuns = new Map<string, HeldCodexRun>();

function toCodexBackgroundTaskSummary(terminal: CodexBackgroundTerminal, existing?: BackgroundTaskSummary): BackgroundTaskSummary {
  return {
    taskId: terminal.processId,
    toolUseId: terminal.itemId || terminal.processId,
    taskType: 'local_bash',
    description: terminal.command || 'Background command',
    startedAt: existing?.startedAt ?? Date.now(),
  };
}

function releaseHeldCodexRun(sessionKey: string): boolean {
  const held = heldCodexRuns.get(sessionKey);
  if (!held) return false;
  heldCodexRuns.delete(sessionKey);
  clearTimeout(held.holdTimer);
  held.unsubscribeEnd();
  held.tasks.clear();
  if (held.bridgeToken) {
    naruKitBridge.release(held.bridgeToken);
  }
  try {
    held.run.close();
  } catch {
    // Ignore close errors during cleanup.
  }
  return true;
}

function evictOldestHeldCodexRunIfFull(exceptKey: string): void {
  if (heldCodexRuns.size < MAX_HELD_CODEX_RUNS) return;
  let oldestKey: string | null = null;
  let oldestAt = Infinity;
  for (const [key, entry] of heldCodexRuns) {
    if (key === exceptKey) continue;
    if (entry.heldAt < oldestAt) {
      oldestAt = entry.heldAt;
      oldestKey = key;
    }
  }
  if (oldestKey) releaseHeldCodexRun(oldestKey);
}

function holdCodexRun(params: {
  sessionKey: string;
  threadId: string;
  run: CodexAppServerRun;
  cwd: string;
  permissionMode: string;
  bridgeToken: string | null;
  terminals: CodexBackgroundTerminal[];
  previousTasks?: Map<string, BackgroundTaskSummary>;
}): void {
  releaseHeldCodexRun(params.sessionKey);
  evictOldestHeldCodexRunIfFull(params.sessionKey);
  const tasks = new Map<string, BackgroundTaskSummary>();
  for (const terminal of params.terminals) {
    tasks.set(terminal.processId, toCodexBackgroundTaskSummary(terminal, params.previousTasks?.get(terminal.processId)));
  }
  if (params.bridgeToken) {
    naruKitBridge.retain(params.bridgeToken);
  }
  const holdTimer = setTimeout(() => {
    releaseHeldCodexRun(params.sessionKey);
  }, CODEX_BG_HOLD_CEILING_MS);
  holdTimer.unref?.();

  const unsubscribeEnd = params.run.onBackgroundTerminalEnded?.((endedItemId) => {
    const current = heldCodexRuns.get(params.sessionKey);
    if (!current || current.run !== params.run) return;
    if (endedItemId === null) {
      releaseHeldCodexRun(params.sessionKey);
      return;
    }
    for (const [taskId, task] of [...current.tasks.entries()]) {
      if (task.toolUseId === endedItemId) {
        current.tasks.delete(taskId);
      }
    }
    void params.run.listBackgroundTerminals?.().then((remaining) => {
      const stillHeld = heldCodexRuns.get(params.sessionKey);
      if (!stillHeld || stillHeld.run !== params.run) return;
      const next = new Map<string, BackgroundTaskSummary>();
      for (const terminal of remaining) {
        next.set(terminal.processId, toCodexBackgroundTaskSummary(terminal, stillHeld.tasks.get(terminal.processId)));
      }
      stillHeld.tasks = next;
      if (next.size === 0) {
        releaseHeldCodexRun(params.sessionKey);
      }
    }).catch(() => {
      releaseHeldCodexRun(params.sessionKey);
    });
  }) ?? (() => {});

  heldCodexRuns.set(params.sessionKey, {
    sessionKey: params.sessionKey,
    threadId: params.threadId,
    run: params.run,
    cwd: params.cwd,
    permissionMode: params.permissionMode,
    bridgeToken: params.bridgeToken,
    tasks,
    holdTimer,
    unsubscribeEnd,
    heldAt: Date.now(),
  });
}

type PendingCodexApproval = {
  sessionId: string | null;
  toolName: string;
  input: unknown;
  receivedAt: Date;
  resolve(decision: ProviderPermissionDecision | null): void;
};

/** Codex asking before a command or a file change, waiting on the user's card. */
const pendingCodexApprovals = new Map<string, PendingCodexApproval>();
const CODEX_APPROVAL_TIMEOUT_MS = 30 * 60_000;

let startRun: typeof startCodexAppServerRun = startCodexAppServerRun;
/** Tests replace the app-server with a fake run; returns the undo. */
export function setCodexRunStarterForTests(starter: typeof startCodexAppServerRun): () => void {
  startRun = starter;
  return () => { startRun = startCodexAppServerRun; };
}

const activeCodexSessions = new Map<string, ActiveCodexSession>();

// Codex CLI requires non-whitespace stdin even when --image arguments are
// present, so attachment-only turns need a small text instruction.
const CODEX_IMAGE_ONLY_PROMPT = 'Please analyze the attached image(s).';

/**
 * Item types whose in-flight updates are worth showing. These are the ones a
 * user waits on — a shell command's output, an MCP call, reasoning, and the running plan.
 */
const PROGRESSIVE_CODEX_ITEM_TYPES = new Set(['command_execution', 'mcp_tool_call', 'todo_list', 'context_compaction', 'reasoning', 'image_generation']);

function readUsageNumber(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function extractCodexTokenBudget(event: AnyRecord, model: string | null = null) {
  const info = event?.info || event?.payload?.info || event?.usage?.info;
  const usage = info?.total_token_usage || event?.usage?.total_token_usage || event?.usage;
  if (!usage || typeof usage !== 'object') {
    return null;
  }

  const inputTokens = readUsageNumber(usage.input_tokens);
  const outputTokens = readUsageNumber(usage.output_tokens);
  const used = readUsageNumber(usage.total_tokens) || inputTokens + outputTokens;

  const window = readUsageNumber(info?.model_context_window || event?.usage?.model_context_window);
  // naru: the gauge's limit is where Codex compacts, not the window itself.
  const autoCompactAt = codexAutoCompactLimit(model, window || null);
  return {
    used,
    total: window || 200000,
    ...(autoCompactAt > 0 ? { autoCompactAt } : {}),
    inputTokens,
    outputTokens,
    breakdown: {
      input: inputTokens,
      output: outputTokens,
    },
  };
}

/**
 * Transform Codex SDK event to WebSocket message format
 * @param {object} event - SDK event
 * @returns {object} - Transformed event for WebSocket
 */
function transformCodexEvent(event: AnyRecord, threadId: string | null = null): AnyRecord {
  // Map SDK event types to a consistent format
  switch (event.type) {
    case 'item.started':
    case 'item.updated':
    case 'item.completed':
      const item = event.item;
      if (!item) {
        return { type: event.type, item: null };
      }

      // `itemId` is the SDK's stable per-item id. Carrying it through means an
      // in-progress row and its later completion normalize to the same message
      // id, so the client updates one transcript entry instead of appending a
      // new one for every progress tick.
      switch (item.type) {
        case 'agent_message':
          return {
            type: 'item',
            itemType: 'agent_message',
            itemId: item.id,
            message: {
              role: 'assistant',
              content: item.text
            }
          };

        case 'reasoning':
          return {
            type: 'item',
            itemType: 'reasoning',
            itemId: item.id,
            message: {
              role: 'assistant',
              content: item.text,
              isReasoning: true
            }
          };

        case 'command_execution':
          return {
            type: 'item',
            itemType: 'command_execution',
            itemId: item.id,
            command: item.command,
            output: item.aggregated_output,
            exitCode: item.exit_code,
            status: item.status
          };

        case 'file_change':
          return {
            type: 'item',
            itemType: 'file_change',
            itemId: item.id,
            changes: item.changes,
            status: item.status
          };

        case 'mcp_tool_call':
          return {
            type: 'item',
            itemType: 'mcp_tool_call',
            itemId: item.id,
            server: item.server,
            tool: item.tool,
            arguments: item.arguments,
            progress: typeof item.progress === 'string' ? item.progress : undefined,
            result: item.result,
            error: item.error,
            status: item.status
          };

        case 'web_search':
          return {
            type: 'item',
            itemType: 'web_search',
            itemId: item.id,
            query: item.query
          };

        case 'image_generation': {
          const isCompleted = item.status === 'completed';
          const asset = isCompleted
            ? importCodexGeneratedImageSync({
              itemId: String(item.id || ''),
              threadId,
              savedPath: typeof item.saved_path === 'string' ? item.saved_path : null,
              base64Result: typeof item.result === 'string' ? item.result : null,
            })
            : null;
          return {
            type: 'item',
            itemType: 'image_generation',
            itemId: item.id,
            status: item.status,
            revisedPrompt: typeof item.revised_prompt === 'string' ? item.revised_prompt : undefined,
            imagePath: asset?.path,
            imageName: asset?.name,
            failure: item.failure ?? undefined,
          };
        }

        case 'todo_list':
          return {
            type: 'item',
            itemType: 'todo_list',
            itemId: item.id,
            items: item.items
          };

        case 'context_compaction':
          return {
            type: 'item',
            itemType: 'context_compaction',
            itemId: item.id,
            status: item.status,
            trigger: item.trigger,
            preTokens: item.preTokens,
            postTokens: item.postTokens,
            durationMs: item.durationMs,
          };

        case 'error':
          return {
            type: 'item',
            itemType: 'error',
            itemId: item.id,
            message: {
              role: 'error',
              content: item.message
            }
          };

        default:
          return {
            type: 'item',
            itemType: item.type,
            itemId: item.id,
            item: item
          };
      }

    case 'turn.started':
      return {
        type: 'turn_started'
      };

    case 'turn.completed':
      return {
        type: 'turn_complete',
        usage: event.usage
      };

    case 'turn.failed':
      return {
        type: 'turn_failed',
        error: event.error
      };

    case 'thread.started':
      return {
        type: 'thread_started',
        threadId: event.thread_id || event.id
      };

    case 'error':
      return {
        type: 'error',
        message: event.message
      };

    default:
      return {
        type: event.type,
        data: event
      };
  }
}

/**
 * Map permission mode to Codex SDK options
 * @param {string} permissionMode - 'default', 'acceptEdits', or 'bypassPermissions'
 * @returns {object} - { sandboxMode, approvalPolicy }
 */
export function mapPermissionModeToCodexOptions(
  permissionMode: string,
): { sandboxMode: string; approvalPolicy: string; approvalsReviewer?: 'user' | 'auto_review' } {
  switch (permissionMode) {
    case 'auto':
      return {
        sandboxMode: 'workspace-write',
        approvalPolicy: 'on-request',
        approvalsReviewer: 'auto_review',
      };
    case 'acceptEdits':
      return {
        sandboxMode: 'workspace-write',
        approvalPolicy: 'never'
      };
    case 'bypassPermissions':
      return {
        sandboxMode: 'danger-full-access',
        approvalPolicy: 'never'
      };
    // naru (codex-parity G2): plan mode — the quick-ask side chat runs in it —
    // must not write. Until Codex's own plan collaboration mode is wired
    // (step 2), a read-only sandbox that never stops to ask.
    case 'plan':
      return {
        sandboxMode: 'read-only',
        approvalPolicy: 'never'
      };
    case 'default':
    default:
      return {
        sandboxMode: 'workspace-write',
        // Current Codex CLI versions reject the retired `untrusted` policy.
        // naru (step B): through the app-server Codex can ask, and the user answers on a card.
        // Codex 0.180+: workspace-write defaults to `auto_review`, so pin `user` in ask mode.
        approvalPolicy: 'on-request',
        approvalsReviewer: 'user',
      };
  }
}

/**
 * Execute a Codex query with streaming
 * @param {string} command - The prompt to send
 * @param {object} options - Options including cwd, sessionId, model, permissionMode
 * @param {WebSocket|object} ws - WebSocket connection or response writer
 */
async function queryCodex(
  command: string,
  options: AnyRecord = {},
  ws: ProviderRuntimeWriter,
  context: ProviderRuntimeContext,
) {
  const {
    sessionId,
    sessionSummary,
    cwd,
    projectPath,
    model,
    effort,
    images,
    files,
    permissionMode: requestedPermissionMode = 'default',
    toolsSettings,
  } = options;
  // naru (provider-parity step 0): the global "skip permissions" switch applies
  // to Codex too, as it does to Claude and Gemini — except plan mode, which
  // stays read-only as Claude's does (codex-parity G23).
  const permissionMode = (toolsSettings as { skipPermissions?: boolean } | undefined)?.skipPermissions
    && requestedPermissionMode !== 'plan'
    ? 'bypassPermissions'
    : requestedPermissionMode;

  // Callers pass the stable app session id; the SDK resumes threads with the
  // provider-native id recorded on the session row.
  const providerSessionId = context.resolveProviderSessionId(sessionId);

  // naru (provider-parity step 0): a run that names no model (a handoff, a run
  // the server starts) used to leave the choice to config.toml, whose model
  // this account may not have (gpt-6.1-sol → 400). The adapter's own answer
  // keeps a usable config.toml model and otherwise picks the account default.
  const resolvedModel = (await context.resolveResumeModel(sessionId, model))
    || (await new CodexProviderModels().getCurrentActiveModel()).model
    || undefined;

  const workingDirectory = cwd || projectPath || process.cwd();
  const { sandboxMode, approvalPolicy, approvalsReviewer } = mapPermissionModeToCodexOptions(permissionMode);
  const catalog = await context.getProviderModels();
  const selectedModel = catalog.OPTIONS.find((option) => option.value === resolvedModel) || null;
  // Resolve on the executing machine on every turn (including queued turns) after a plan/model change.
  // A session choice wins; otherwise fall back to the model's Settings default speed when picked.
  const speed = resolveCodexSpeed(options.codexSpeed ?? selectedModel?.codexSpeed?.chosen, selectedModel?.codexSpeed);
  const allowedEfforts = selectedModel?.effort?.values?.map((value) => value.value) || [];
  const resolvedEffort = typeof effort === 'string' && effort !== 'default' && allowedEfforts.includes(effort)
    ? effort
    : undefined;

  let run: CodexAppServerRun | null = null;
  let heldForBackground = false;
  let activeBridgeToken: string | null = null;
  let carriedBackgroundTasks: Map<string, BackgroundTaskSummary> | undefined;
  let activeEventStream: AsyncIterable<AnyRecord> | null = null;
  // Provider-native thread id (starts as the resume id, or is captured from
  // the stream for brand-new sessions).
  let capturedSessionId = providerSessionId;
  let sessionCreatedSent = false;
  let terminalFailure: { message: string } | null = null;
  // Codex surfaces API failures as streamed error items/turn.failed events;
  // a failure the stream already showed is not shown a second time.
  let errorSurfaced = false;
  // codex-parity G8: what of each answer has been streamed so far.
  const streamGate = createCodexStreamGate();
  // naru (naru-turn T2): this turn stopped on the plan's usage limit.
  let usageLimitStopped = false;
  let failureNotified = false;
  const abortController = new AbortController();
  // Session-map key: the app session id when the caller supplied one, else
  // the provider-native thread id once captured (legacy/direct API callers).
  const sessionKey = () => sessionId || capturedSessionId || null;
  const appSessionId = () => sessionId || capturedSessionId || null;

  const registerSession = (id: string | null) => {
    if (!id) {
      return;
    }
    const existing = activeCodexSessions.get(id);
    if (existing && existing.abortController === abortController) {
      existing.run = run;
      return;
    }
    activeCodexSessions.set(id, {
      run,
      status: 'running',
      abortController,
      startedAt: new Date().toISOString(),
      cwd: workingDirectory,
    });
  };

  try {
    const userLang = resolveUserLanguage(typeof ws?.userId === 'number' ? ws.userId : null);
    // naru (native-commands.md step B): Codex's own commands, run through the app-server.
    const nativeCommand = parseCodexNativeCommand(command);
    if (nativeCommand?.type === 'info') {
      const text = await answerCodexInfoCommand(nativeCommand.name, nativeCommand.arg, {
        threadId: providerSessionId,
        model: resolvedModel ?? null,
        effort: resolvedEffort ?? null,
        permissionMode,
        lang: userLang,
      });
      sendMessage(ws, createNormalizedMessage({ kind: 'text', role: 'assistant', content: text, sessionId: appSessionId(), provider: 'codex' }));
      sendMessage(ws, createCompleteMessage({ provider: 'codex', sessionId: appSessionId(), actualSessionId: providerSessionId || sessionId || null, exitCode: 0 }));
      return;
    }

    const kitOptions = await codexOptionsForKit(context.naru?.kit ?? null);
    if (sessionKey()) {
      registerSession(sessionKey());
    }

    let action: CodexAppServerAction;
    if (nativeCommand) {
      if (nativeCommand.type !== 'goal' && !providerSessionId) {
        throw new Error(tr(userLang, nativeCommand.type === 'compact' ? 'codex.compactNoSession' : 'codex.reviewNoSession'));
      }
      action = nativeCommand;
    } else {
      // Turns with image attachments send structured input items so Codex reads
      // the images from their local asset paths.
      // naru-turn (T4): notes left while this conversation rested go in front, tagged so history hides them.
      const promptWithFiles = appendFilesInputTag(wrapNaruContext(context.naru?.preface, command), files);
      const normalizedImages = normalizeImageDescriptors(images);
      const promptWithImageFallback = !promptWithFiles.trim() && normalizedImages.length > 0
        ? CODEX_IMAGE_ONLY_PROMPT
        : promptWithFiles;
      const turnInput = normalizedImages.length > 0
        ? buildCodexInputItems(promptWithImageFallback, normalizedImages, workingDirectory)
        : promptWithFiles;
      action = {
        type: 'turn',
        input: toAppServerInput(turnInput as string | AnyRecord[]),
        ...(resolvedModel ? { model: resolvedModel } : {}),
        ...(resolvedEffort ? { effort: resolvedEffort } : {}),
        ...(speed ? { serviceTierForTurn: speed } : {}),
        // codex-parity G6: Codex's own plan mode on top of the read-only sandbox.
        ...(permissionMode === 'plan' ? { plan: true } : {}),
      };
    }

    const compactAt = getAutoCompactOverride('codex', resolvedModel);
    const writableRootsConfig = sandboxMode === 'workspace-write'
      ? codexWorktreeWritableRootsConfigSync(workingDirectory)
      : undefined;
    const turnHandlers = {
      onApproval: (request: CodexApprovalRequest) => askCodexApproval(request, ws, appSessionId()),
      onUserInput: (params: AnyRecord) => answerCodexUserInput(params, ws, appSessionId()),
      onMcpElicitation: (params: AnyRecord) => answerCodexMcpElicitation(params, ws, appSessionId(), userLang),
    };
    const nextBridgeToken = kitOptions?.env?.NARU_MCP_TOKEN ?? null;

    // Reuse an already-held app-server for this conversation when background terminals
    // kept it alive and the thread/workspace/permission contract still matches.
    const reuseKey = sessionKey();
    const existingHeld = reuseKey ? heldCodexRuns.get(reuseKey) : undefined;
    const canReuseHeld = Boolean(
      existingHeld
      && existingHeld.run.isAlive?.()
      && existingHeld.run.startNextTurn
      && providerSessionId
      && existingHeld.threadId === providerSessionId
      && existingHeld.cwd === workingDirectory
      && existingHeld.permissionMode === permissionMode,
    );

    if (existingHeld && canReuseHeld && reuseKey) {
      heldCodexRuns.delete(reuseKey);
      clearTimeout(existingHeld.holdTimer);
      existingHeld.unsubscribeEnd();
      carriedBackgroundTasks = existingHeld.tasks;
      activeBridgeToken = existingHeld.bridgeToken;
      if (existingHeld.bridgeToken && nextBridgeToken) {
        const nextKitRun = naruKitBridge.find(nextBridgeToken);
        if (nextKitRun) {
          naruKitBridge.rebind(existingHeld.bridgeToken, nextKitRun);
        }
      }
      run = existingHeld.run;
      activeEventStream = await run.startNextTurn!(action, turnHandlers);
    } else {
      if (reuseKey && existingHeld) {
        releaseHeldCodexRun(reuseKey);
      }
      activeBridgeToken = nextBridgeToken;
      run = await startRun({
        env: kitOptions?.env ?? process.env,
        threadId: providerSessionId || null,
        thread: {
          cwd: workingDirectory,
          model: resolvedModel,
          approvalPolicy,
          ...(approvalsReviewer ? { approvalsReviewer } : {}),
          sandbox: sandboxMode,
          ...(kitOptions ? { developerInstructions: kitOptions.config.developer_instructions } : {}),
          config: {
            ...(kitOptions ? { mcp_servers: kitOptions.config.mcp_servers } : {}),
            // naru (2026-12-07): where the user set this model to compact, from the context meter's panel.
            ...(compactAt ? { model_auto_compact_token_limit: compactAt } : {}),
            ...(writableRootsConfig ?? {}),
            ...CODEX_NATIVE_MEMORY_OFF,
          },
        },
        action,
        holdForBackgroundTerminals: true,
        ...turnHandlers,
      });
      activeEventStream = run.events;
    }

    registerSession(sessionKey());
    if (sessionKey() && carriedBackgroundTasks) {
      const currentSession = activeCodexSessions.get(sessionKey()!);
      if (currentSession) currentSession.backgroundTasks = carriedBackgroundTasks;
    }
    if (abortController.signal.aborted) {
      await run.interrupt();
    }

    for await (const event of activeEventStream!) {
      // Capture thread/session id from the stream for brand-new sessions.
      if (event.type === 'thread.started') {
        const discoveredSessionId: string | null = typeof event.thread_id === 'string' ? event.thread_id : null;
        if (discoveredSessionId && !capturedSessionId) {
          capturedSessionId = discoveredSessionId;
          registerSession(sessionKey());

          if (ws.setSessionId && typeof ws.setSessionId === 'function') {
            ws.setSessionId(capturedSessionId);
          }

          if (!providerSessionId && !sessionCreatedSent) {
            sessionCreatedSent = true;
            sendMessage(ws, createNormalizedMessage({ kind: 'session_created', newSessionId: capturedSessionId, sessionId: capturedSessionId, provider: 'codex' }));
          }
        }
      }

      // Check if session was aborted
      if (abortController.signal.aborted) {
        break;
      }
      if (sessionKey()) {
        const session = activeCodexSessions.get(sessionKey() || '');
        if (session?.status === 'aborted') {
          break;
        }
      }

      // codex-parity G8: stream the answer as it is written. The finished answer
      // still comes as its own message; the chat folds the streamed row into it.
      if (event.type === 'agent.delta') {
        const text = streamGate.push(String(event.itemId), String(event.delta ?? ''));
        if (text) {
          sendMessage(ws, createNormalizedMessage({ kind: 'stream_delta', content: text, sessionId: capturedSessionId || sessionId || null, provider: 'codex' }));
        }
        continue;
      }
      if (event.type === 'item.completed' && event.item?.type === 'agent_message' && streamGate.end(String(event.item.id))) {
        sendMessage(ws, createNormalizedMessage({ kind: 'stream_end', sessionId: capturedSessionId || sessionId || null, provider: 'codex' }));
      }

      // codex-parity G12: a token reading mid-turn only moves the context meter.
      if (event.type === 'token.usage') {
        const tokenBudget = extractCodexTokenBudget(event, resolvedModel ?? null);
        if (tokenBudget) {
          sendMessage(ws, createNormalizedMessage({ kind: 'status', text: 'token_budget', tokenBudget, sessionId: capturedSessionId || sessionId || null, provider: 'codex' }));
        }
        continue;
      }

      // Progress events of a command, an MCP call and the running plan are
      // shown as they go; every item carries a stable id, so the client
      // replaces the row it already has rather than stacking a new one.
      if (
        (event.type === 'item.started' || event.type === 'item.updated')
        && !PROGRESSIVE_CODEX_ITEM_TYPES.has(event.item?.type)
      ) {
        continue;
      }
      const errorText = event.item?.type === 'error' ? String(event.item.message ?? '') : null;
      if (errorText !== null && (event.codexErrorInfo === 'usageLimitExceeded' || isCodexUsageLimitStop(errorText))) {
        usageLimitStopped = true;
      }

      if (errorText !== null) {
        // Sent as is: the adapter's mapping drops error items (they carry a message role).
        errorSurfaced = true;
        if (!terminalFailure) terminalFailure = { message: errorText };
        sendMessage(ws, createNormalizedMessage({ kind: 'error', content: await explainCodexError(errorText), sessionId: capturedSessionId || sessionId || null, provider: 'codex' }));
        continue;
      }

      const transformed = transformCodexEvent(event, capturedSessionId || run?.threadId || null);
      if (transformed.type === 'error' || transformed.itemType === 'error') {
        errorSurfaced = true;
      }
      // The turn's end is the run's own `complete` below; a failed turn whose
      // error was already shown is not shown again.
      if (transformed.type === 'turn_complete' || (transformed.type === 'turn_failed' && errorSurfaced)) {
        transformed.type = `${transformed.type}_seen`;
      }

      // Normalize the transformed event into NormalizedMessage(s) via adapter
      const normalizedMsgs = context.normalizeMessage(transformed, capturedSessionId || sessionId || null);
      for (const msg of normalizedMsgs) {
        if (msg.kind === 'error' && typeof msg.content === 'string') {
          if (isCodexUsageLimitStop(msg.content)) usageLimitStopped = true;
          msg.content = await explainCodexError(msg.content);
        }
        sendMessage(ws, msg);
      }

      if (event.type === 'turn.failed' && !failureNotified) {
        failureNotified = true;
        terminalFailure = event.error || new Error('Turn failed');
        errorSurfaced = true;
        // Notifications are app-facing, so they carry the app session id.
        notifyRunFailed({
          userId: ws?.userId || null,
          provider: 'codex',
          sessionId: sessionId || capturedSessionId || null,
          sessionName: sessionSummary,
          error: terminalFailure
        });
      }

      // Extract and send token usage if available (normalized to match Claude format)
      if (event.type === 'turn.completed') {
        const tokenBudget = extractCodexTokenBudget(event, resolvedModel ?? null);
        if (tokenBudget) {
          sendMessage(ws, createNormalizedMessage({ kind: 'status', text: 'token_budget', tokenBudget, sessionId: capturedSessionId || sessionId || null, provider: 'codex' }));
        }
        void codexPlanUsage.refreshInBackground();
      }
    }

    // Send the terminal completion event — skipped for aborted runs, whose
    // terminal `complete` (aborted: true) was already sent by abort-session.
    const runSession = activeCodexSessions.get(sessionKey() || '');
    const runAborted = runSession?.status === 'aborted' || abortController.signal.aborted;
    const holdKey = sessionKey();
    const holdThreadId = capturedSessionId || run?.threadId || null;
    if (!runAborted && run && holdKey && holdThreadId && run.isAlive?.() && run.listBackgroundTerminals) {
      const remaining = await run.listBackgroundTerminals().catch(() => []);
      if (remaining.length > 0) {
        heldForBackground = true;
        holdCodexRun({
          sessionKey: holdKey,
          threadId: holdThreadId,
          run,
          cwd: workingDirectory,
          permissionMode,
          bridgeToken: activeBridgeToken,
          terminals: remaining,
          previousTasks: carriedBackgroundTasks,
        });
      }
    }
    if (!runAborted) {
      if (usageLimitStopped) {
        // The skeleton schedules "이어서" from Codex's usage reading (no reset time here).
        context.turn?.settled({ outcome: 'failed', limit: { stopped: true, window: null, resetsAtMs: null } });
      }
      sendMessage(ws, createCompleteMessage({
        provider: 'codex',
        sessionId: capturedSessionId || sessionId || null,
        actualSessionId: capturedSessionId || run?.threadId || sessionId || null,
        exitCode: terminalFailure ? 1 : 0,
      }));
      if (!terminalFailure) {
        notifyRunStopped({
          userId: ws?.userId || null,
          provider: 'codex',
          sessionId: sessionId || capturedSessionId || null,
          sessionName: sessionSummary,
          stopReason: 'completed'
        });
      }
    }

  } catch (error) {
    const session = activeCodexSessions.get(sessionKey() || '');
    const runError = error instanceof Error ? error : new Error(String(error));
    const wasAborted =
      session?.status === 'aborted' ||
      runError.name === 'AbortError' ||
      runError.message.toLowerCase().includes('aborted');

    if (!wasAborted) {
      console.error('[Codex] Error:', error);

      if (usageLimitStopped || isCodexUsageLimitStop(runError.message)) {
        context.turn?.settled({ outcome: 'failed', limit: { stopped: true, window: null, resetsAtMs: null } });
      }
      if (!errorSurfaced) {
        // Check if Codex SDK is available for a clearer error message
        const installed = await context.isProviderInstalled();
        const errorContent = !installed
          ? 'Codex CLI is not configured. Please set up authentication first.'
          : await explainCodexError(runError.message);

        sendMessage(ws, createNormalizedMessage({ kind: 'error', content: errorContent, sessionId: capturedSessionId || sessionId || null, provider: 'codex' }));
      }
      sendMessage(ws, createCompleteMessage({
        provider: 'codex',
        sessionId: capturedSessionId || sessionId || null,
        exitCode: 1,
      }));
      if (!failureNotified) {
        notifyRunFailed({
          userId: ws?.userId || null,
          provider: 'codex',
          sessionId: sessionId || capturedSessionId || null,
          sessionName: sessionSummary,
          error
        });
      }
    }

  } finally {
    if (!heldForBackground) {
      run?.close();
      if (activeBridgeToken) {
        naruKitBridge.release(activeBridgeToken);
      }
    }
    // Update session status
    if (sessionKey()) {
      const session = activeCodexSessions.get(sessionKey() || '');
      if (session) {
        session.status = session.status === 'aborted' ? 'aborted' : 'completed';
        session.backgroundTasks = undefined;
      }
    }
  }
}

/**
 * Abort an active Codex session
 * @param {string} sessionId - Session ID to abort
 * @returns {boolean} - Whether abort was successful
 */
function abortCodexSession(sessionId: string) {
  const releasedHeld = releaseHeldCodexRun(sessionId);
  const session = activeCodexSessions.get(sessionId);

  if (!session) {
    return releasedHeld;
  }

  session.status = 'aborted';
  try {
    session.abortController?.abort();
    void session.run?.interrupt();
  } catch (error) {
    console.warn(`[Codex] Failed to abort session ${sessionId}:`, error);
  }
  // Approvals the stopped run was waiting on are answered "no".
  for (const entry of [...pendingCodexApprovals.values()]) {
    if (entry.sessionId === sessionId) entry.resolve(null);
  }

  return true;
}

function listCodexBackgroundWork(): Array<{ sessionId: string; tasks: BackgroundTaskSummary[] }> {
  const bySession = new Map<string, Map<string, BackgroundTaskSummary>>();
  for (const [sessionId, held] of heldCodexRuns) {
    if (held.tasks.size === 0) continue;
    bySession.set(sessionId, new Map(held.tasks));
  }
  for (const [sessionId, session] of activeCodexSessions) {
    if (session.status !== 'running' || !session.backgroundTasks?.size) continue;
    const target = bySession.get(sessionId) ?? new Map<string, BackgroundTaskSummary>();
    for (const [taskId, task] of session.backgroundTasks) target.set(taskId, task);
    bySession.set(sessionId, target);
  }
  return [...bySession.entries()].map(([sessionId, tasks]) => ({ sessionId, tasks: [...tasks.values()] }));
}

async function stopCodexBackgroundTask(sessionId: string, taskId: string): Promise<boolean> {
  const held = heldCodexRuns.get(sessionId);
  if (held) {
    if (!held.tasks.has(taskId)) return false;
    const stopped = Boolean(await held.run.terminateBackgroundTerminal?.(taskId));
    if (stopped) {
      held.tasks.delete(taskId);
      if (held.tasks.size === 0) {
        releaseHeldCodexRun(sessionId);
      }
    }
    return stopped;
  }
  const active = activeCodexSessions.get(sessionId);
  if (active && active.status === 'running' && active.run?.terminateBackgroundTerminal) {
    const stopped = Boolean(await active.run.terminateBackgroundTerminal(taskId));
    if (stopped) active.backgroundTasks?.delete(taskId);
    return stopped;
  }
  return false;
}

async function stopCodexBackgroundWork(sessionId: string): Promise<boolean> {
  const held = heldCodexRuns.get(sessionId);
  if (held) {
    for (const taskId of [...held.tasks.keys()]) {
      await held.run.terminateBackgroundTerminal?.(taskId).catch(() => {});
    }
    return releaseHeldCodexRun(sessionId);
  }
  const active = activeCodexSessions.get(sessionId);
  if (active && active.status === 'running' && active.backgroundTasks?.size && active.run?.terminateBackgroundTerminal) {
    for (const taskId of [...active.backgroundTasks.keys()]) {
      await active.run.terminateBackgroundTerminal(taskId).catch(() => {});
      active.backgroundTasks.delete(taskId);
    }
    return true;
  }
  return false;
}

/**
 * naru (native-commands.md step B): a message sent while Codex works goes into
 * the running turn (`turn/steer`), as Claude's does.
 */
async function steerCodexSession(
  sessionId: string,
  command: string,
  options: { images?: unknown[]; files?: unknown[]; cwd?: string },
): Promise<{ uuid: string } | null> {
  const session = activeCodexSessions.get(sessionId);
  if (!session || session.status !== 'running' || !session.run?.turnId) return null;
  const cwd = options.cwd || session.cwd;
  const prompt = appendFilesInputTag(command, options.files as never);
  const images = normalizeImageDescriptors(options.images as never);
  const input = images.length > 0
    ? buildCodexInputItems(prompt.trim() ? prompt : CODEX_IMAGE_ONLY_PROMPT, images, cwd)
    : prompt;
  const steered = await session.run.steer(toAppServerInput(input as string | AnyRecord[]));
  return steered ? { uuid: randomUUID() } : null;
}

/** Asks the user on the approval card; Codex waits for the answer. */
async function askCodexApproval(
  request: CodexApprovalRequest,
  ws: ProviderRuntimeWriter,
  sessionId: string | null,
): Promise<CodexApprovalAnswer> {
  const toolName = request.kind === 'command' ? 'Bash' : 'Edit';
  const input = request.kind === 'command'
    ? { command: request.command ?? '', description: request.reason ?? '' }
    : {
      file_path: request.changes?.[0]?.path ?? '',
      files: (request.changes ?? []).map((change) => `${change.kind} ${change.path}`),
      description: request.reason ?? '',
    };
  // Codex 0.179+: sandbox-escape retries and elevated/subcommand approvals carry a
  // distinct `approvalId` or `additionalPermissions` on the same command text. Never
  // reuse or populate the session-wide allow cache for these escalations.
  const isEscalatedApproval = Boolean(request.approvalId || request.additionalPermissions);
  const remembered = !isEscalatedApproval && sessionId ? codexSessionAllows.get(sessionId) : null;
  const key = codexAllowKey(request);
  if (remembered?.has(key)) return 'acceptForSession';
  const decision = await askCodexCard(toolName, input, ws, sessionId);
  if (!isEscalatedApproval && decision?.allow && decision.rememberEntry && sessionId) {
    const allows = codexSessionAllows.get(sessionId) ?? new Set<string>();
    allows.add(key);
    codexSessionAllows.set(sessionId, allows);
  }
  if (!decision?.allow) return 'decline';
  return !isEscalatedApproval && decision.rememberEntry ? 'acceptForSession' : 'accept';
}

/**
 * codex-parity G16: "allow for this conversation" — Codex keeps it only inside its app-server
 * process, and naru starts one per message, so naru keeps it: the same command, or any file
 * edit, is allowed again without a card for the rest of this conversation (until naru restarts).
 */
const codexSessionAllows = new Map<string, Set<string>>();
export function codexAllowKey(request: Pick<CodexApprovalRequest, 'kind' | 'command'>): string {
  return request.kind === 'command' ? `command:${String(request.command ?? '').trim()}` : 'fileChange';
}
/** Tests: what a conversation was allowed for the rest of it. */
export function rememberCodexSessionAllowForTests(sessionId: string, key: string | null): void {
  if (key === null) codexSessionAllows.delete(sessionId);
  else codexSessionAllows.set(sessionId, new Set([...(codexSessionAllows.get(sessionId) ?? []), key]));
}

/** codex-parity G5: Codex's own question on the choice card; the answered card stays in the chat. */
async function answerCodexUserInput(params: AnyRecord, ws: ProviderRuntimeWriter, sessionId: string | null): Promise<AnyRecord> {
  const parsed = parseCodexUserInput(params);
  if (!parsed) return { answers: {} };
  const decision = await askCodexCard('AskUserQuestion', parsed.toolInput, ws, sessionId);
  const { response, shown } = buildCodexUserInputResponse(parsed, decision);
  const itemId = typeof params?.itemId === 'string' ? params.itemId : '';
  if (itemId && Object.keys(shown).length > 0) {
    sendMessage(ws, createNormalizedMessage({ id: itemId, kind: 'tool_use', toolName: 'AskUserQuestion', toolInput: { ...parsed.toolInput, answers: shown }, toolId: itemId, sessionId, provider: 'codex' }));
  }
  return response;
}

/**
 * codex-parity G7: an MCP server's form on the choice card; a sign-in page (`url`) as a
 * card that names the page, answered once the user has opened it. Anything else: declined.
 */
async function answerCodexMcpElicitation(params: AnyRecord, ws: ProviderRuntimeWriter, sessionId: string | null, lang: string): Promise<AnyRecord> {
  const parsed = parseCodexMcpElicitation(params);
  if (!parsed) return { action: 'decline', content: null };
  if (parsed.kind === 'form') {
    const decision = await askCodexCard('AskUserQuestion', parsed.form.toolInput, ws, sessionId);
    return buildCodexMcpFormResponse(parsed.form, decision).response;
  }
  const done = tr(lang, 'codex.mcpPage.done');
  const question = tr(lang, 'codex.mcpPage.question', { server: parsed.serverName || 'MCP', url: parsed.url })
    + (parsed.message ? `\n${parsed.message}` : '');
  const decision = await askCodexCard('AskUserQuestion', {
    questions: [{ question, options: [{ label: done }, { label: tr(lang, 'codex.mcpPage.cancel') }] }],
  }, ws, sessionId);
  const answer = (decision?.updatedInput as AnyRecord | undefined)?.answers?.[question];
  return { action: decision?.allow && answer === done ? 'accept' : 'cancel', content: null };
}

/** One card (approval or question) for this Codex run; null when it timed out or the run stopped. */
function askCodexCard(
  toolName: string,
  input: unknown,
  ws: ProviderRuntimeWriter,
  sessionId: string | null,
): Promise<ProviderPermissionDecision | null> {
  const requestId = randomUUID();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (!pendingCodexApprovals.has(requestId)) return;
      pendingCodexApprovals.delete(requestId);
      sendMessage(ws, createNormalizedMessage({ kind: 'permission_cancelled', requestId, reason: 'timeout', sessionId, provider: 'codex' } as never));
      resolve(null);
    }, CODEX_APPROVAL_TIMEOUT_MS);
    timer.unref?.();
    pendingCodexApprovals.set(requestId, {
      sessionId,
      toolName,
      input,
      receivedAt: new Date(),
      resolve: (decision) => {
        clearTimeout(timer);
        if (!pendingCodexApprovals.delete(requestId)) return;
        if (decision) sendMessage(ws, createNormalizedMessage({ kind: 'permission_resolved', requestId, sessionId, provider: 'codex' } as never));
        else sendMessage(ws, createNormalizedMessage({ kind: 'permission_cancelled', requestId, reason: 'stopped', sessionId, provider: 'codex' } as never));
        resolve(decision ?? null);
      },
    });
    sendMessage(ws, createNormalizedMessage({ kind: 'permission_request', requestId, toolName, input, sessionId, provider: 'codex' } as never));
  });
}

type CodexNativeCommand =
  | Exclude<CodexAppServerAction, { type: 'turn' }>
  | { type: 'info'; name: 'goal' | 'status'; arg: string };

/**
 * naru (native-commands.md step B): Codex's own commands. In `codex exec` they
 * were plain text; naru runs them through the app-server. Anything else that
 * starts with `/` (a skill, a path) goes to Codex as written.
 */
export function parseCodexNativeCommand(command: string): CodexNativeCommand | null {
  const match = /^\s*\/(goal|compact|review|status)(?:\s+([\s\S]*))?$/i.exec(String(command ?? ''));
  if (!match) return null;
  const name = match[1].toLowerCase();
  const arg = (match[2] ?? '').trim();
  switch (name) {
    case 'goal':
      if (!arg || /^(clear|status)$/i.test(arg)) return { type: 'info', name: 'goal', arg: arg.toLowerCase() };
      return { type: 'goal', objective: arg };
    case 'compact':
      return { type: 'compact' };
    case 'review': {
      if (!arg) return { type: 'review', target: { type: 'uncommittedChanges' } };
      const base = /^base\s+(\S+)$/i.exec(arg);
      if (base) return { type: 'review', target: { type: 'baseBranch', branch: base[1] } };
      const commit = /^commit\s+([0-9a-f]{6,40})$/i.exec(arg);
      if (commit) return { type: 'review', target: { type: 'commit', sha: commit[1] } };
      return { type: 'review', target: { type: 'custom', instructions: arg } };
    }
    default:
      return { type: 'info', name: 'status', arg };
  }
}

function formatPercentLeft(window: AnyRecord | null | undefined, lang: string = 'en'): string | null {
  if (!window || typeof window.usedPercent !== 'number') return null;
  const minutes = Number(window.windowDurationMins);
  const label = minutes >= 10_080
    ? tr(lang, minutes >= 40_000 ? 'codex.window.month' : 'codex.window.weekly')
    : minutes >= 300
      ? tr(lang, 'codex.window.fiveHours')
      : tr(lang, 'codex.window.minutes', { minutes });
  const bcp47 = getLocaleMeta(lang).bcp47;
  const when = typeof window.resetsAt === 'number'
    ? new Date(window.resetsAt * 1000).toLocaleString(bcp47, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '';
  const reset = when ? tr(lang, 'codex.window.resetsAt', { when }) : '';
  return tr(lang, 'codex.window.remaining', { label, remaining: Math.max(0, 100 - window.usedPercent), reset });
}

/** `/status` and `/goal` (no new goal): read from the app-server, answered as text. */
async function answerCodexInfoCommand(
  name: 'goal' | 'status',
  arg: string,
  state: { threadId: string | null; model: string | null; effort: string | null; permissionMode: string; lang?: string },
): Promise<string> {
  const lang = state.lang ?? 'en';
  const bcp47 = getLocaleMeta(lang).bcp47;
  try {
    return await withCodexAppServer(process.env, async (call) => {
      if (name === 'goal') {
        if (!state.threadId) return tr(lang, 'codex.goal.none');
        await call('thread/resume', { threadId: state.threadId }).catch(() => null);
        if (arg === 'clear') {
          await call('thread/goal/clear', { threadId: state.threadId });
          return tr(lang, 'codex.goal.cleared');
        }
        const read = await call('thread/goal/get', { threadId: state.threadId }).catch(() => null);
        const goal = read?.goal as AnyRecord | null | undefined;
        if (!goal) return tr(lang, 'codex.goal.noneInChat');
        const statusKey = `codex.goal.status.${String(goal.status)}`;
        const statusText = tr(lang, statusKey) === statusKey ? String(goal.status) : tr(lang, statusKey);
        return [
          `**/goal**: ${goal.objective}`,
          '',
          tr(lang, 'codex.goal.stateLine', { status: statusText }),
          tr(lang, 'codex.goal.usageLine', {
            minutes: Math.round(Number(goal.timeUsedSeconds ?? 0) / 60),
            tokens: Number(goal.tokensUsed ?? 0).toLocaleString(bcp47),
          }),
        ].join('\n');
      }
      const limits = await call('account/rateLimits/read', {}).catch(() => null);
      const account = await call('account/read', { refreshToken: false }).catch(() => null);
      const rate = (limits?.rateLimits ?? null) as AnyRecord | null;
      const permKey = `codex.status.perm.${state.permissionMode}`;
      const permText = tr(lang, permKey) === permKey ? state.permissionMode : tr(lang, permKey);
      const modelLabel = `${state.model ?? tr(lang, 'codex.status.modelDefault')}${state.effort ? ` · ${state.effort}` : ''}`;
      const lines = [
        tr(lang, 'codex.status.model', { model: modelLabel }),
        tr(lang, 'codex.status.permission', { permission: permText }),
        ...(account?.account && typeof (account.account as AnyRecord).planType === 'string'
          ? [tr(lang, 'codex.status.planType', { plan: String((account.account as AnyRecord).planType) })]
          : []),
        ...[formatPercentLeft(rate?.primary, lang), formatPercentLeft(rate?.secondary, lang)].filter(Boolean).map((line) => `- ${line}`),
        ...(state.threadId ? [tr(lang, 'codex.status.threadId', { id: state.threadId })] : []),
      ];
      return [tr(lang, 'codex.status.heading'), '', ...lines].join('\n');
    });
  } catch (error) {
    return tr(lang, 'codex.infoError', { name, error: (error as Error)?.message || String(error) });
  }
}

/**
 * naru-kit (provider-parity step 3): naru's instructions and tools for this run.
 * The instructions go in as `developer_instructions` (after any the user set in
 * config.toml), naru's tools as the `naru` stdio MCP server. The bridge token is
 * never on the command line: the SDK spreads `config` into `--config` arguments,
 * so only the variable names go there (`env_vars`, measured to reach the server)
 * and the values ride in the CLI's environment. Codex approves naru's tools
 * itself; naru's own approval card asks where a tool needs it.
 */
/**
 * naru (docs/specs/memory.md §4.2): naru conversations use naru's project memory, shared with
 * Claude and Gemini; Codex's own memories (read and written) stay off here. Dotted keys, so
 * only these settings change and the rest of the user's [features] / [memories] stay.
 */
export const CODEX_NATIVE_MEMORY_OFF = {
  'features.memories': false,
  'memories.use_memories': false,
  'memories.generate_memories': false,
} as const;

/**
 * naru (worktree-parity-and-defaults): merges naru's worktree sandbox dirs
 * (`<mainRoot>/.git` inside a linked worktree, or `<repo>-worktrees` in an
 * original checkout) with any `sandbox_workspace_write.writable_roots` already
 * in `config.toml`, using a dotted key so sibling settings like `network_access`
 * stay untouched.
 */
export function codexWorktreeWritableRootsConfigSync(
  cwd: string | null | undefined,
  configPath: string = codexHomePath('config.toml'),
): Record<string, string[]> | undefined {
  const extraDirs = resolveWorktreeSandboxDirsSync(cwd);
  if (extraDirs.length === 0) return undefined;
  let existingRoots: string[] = [];
  try {
    const parsed = TOML.parse(fsSync.readFileSync(configPath, 'utf8')) as {
      sandbox_workspace_write?: { writable_roots?: unknown };
    };
    const raw = parsed.sandbox_workspace_write?.writable_roots;
    if (Array.isArray(raw)) {
      existingRoots = raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
    }
  } catch {
    // Missing or unreadable config.toml: use naru's extra dirs alone.
  }
  const merged = [...new Set([...existingRoots, ...extraDirs])];
  return { 'sandbox_workspace_write.writable_roots': merged };
}

export async function codexWorktreeWritableRootsConfig(
  cwd: string | null | undefined,
  configPath: string = codexHomePath('config.toml'),
): Promise<Record<string, string[]> | undefined> {
  return codexWorktreeWritableRootsConfigSync(cwd, configPath);
}

export async function codexOptionsForKit(kit: NaruKitBag | null, configPath: string = codexHomePath('config.toml')) {
  if (!kit) return undefined;
  let userInstructions = '';
  let userHasAside = false;
  try {
    const parsed = TOML.parse(await readFile(configPath, 'utf8')) as { developer_instructions?: unknown; mcp_servers?: Record<string, unknown> };
    userInstructions = typeof parsed.developer_instructions === 'string' ? parsed.developer_instructions.trim() : '';
    userHasAside = Boolean(parsed.mcp_servers && typeof parsed.mcp_servers === 'object' && 'aside' in parsed.mcp_servers);
  } catch {
    // No config.toml, or one naru cannot read: naru's instructions alone.
  }
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') env[key] = value;
  }
  return {
    config: {
      developer_instructions: [userInstructions, kit.instructions].filter(Boolean).join('\n\n'),
      mcp_servers: {
        naru: {
          command: kit.bridge.command,
          args: kit.bridge.args,
          env_vars: Object.keys(kit.bridge.env),
          default_tools_approval_mode: 'approve',
          // A call can wait on the user (an approval card, a held browser tab).
          tool_timeout_sec: 1800,
        },
        // provider-parity step 4 + Aside gate: wrap Aside with naru's hold-waiting proxy when gated,
        // or supply raw Aside when the user did not set up their own.
        ...(kit.aside && (kit.aside.gated || !userHasAside)
          ? {
            aside: {
              command: kit.aside.command,
              args: kit.aside.args,
              ...(kit.aside.env && Object.keys(kit.aside.env).length > 0 ? { env_vars: Object.keys(kit.aside.env) } : {}),
              default_tools_approval_mode: 'approve',
              tool_timeout_sec: 1800,
            },
          }
          : {}),
      },
    },
    env: { ...env, ...kit.bridge.env, ...(kit.aside?.env ?? {}) },
  };
}

/** Used by the providers module's CodexProvider to run and abort SDK turns. */
export const codexRuntime = {
  run: queryCodex,
  abort: abortCodexSession,
  steer: steerCodexSession,
  listBackgroundWork: listCodexBackgroundWork,
  hasWarmHold(sessionId: string): boolean {
    return heldCodexRuns.has(sessionId);
  },
  stopBackgroundTask: stopCodexBackgroundTask,
  stopBackgroundWork: stopCodexBackgroundWork,
  permissions: {
    resolve(requestId: string, decision: ProviderPermissionDecision): void {
      pendingCodexApprovals.get(requestId)?.resolve(decision);
    },
    listPending(sessionId: string): unknown[] {
      return [...pendingCodexApprovals.entries()]
        .filter(([, entry]) => entry.sessionId === sessionId)
        .map(([requestId, entry]) => ({ requestId, toolName: entry.toolName, input: entry.input, sessionId, receivedAt: entry.receivedAt }));
    },
    listSessions(): string[] {
      return [...new Set([...pendingCodexApprovals.values()].map((entry) => entry.sessionId).filter((id): id is string => Boolean(id)))];
    },
  },
  stopAllForShutdown(): void {
    for (const sessionId of [...heldCodexRuns.keys()]) releaseHeldCodexRun(sessionId);
    for (const sessionId of [...activeCodexSessions.keys()]) abortCodexSession(sessionId);
  },
};

/**
 * Helper to send message via WebSocket or writer
 * @param {WebSocket|object} ws - WebSocket or response writer
 * @param {object} data - Data to send
 */
/**
 * naru (docs/specs/naru-turn.md T2): the plan's usage limit — "You've hit your
 * usage limit for … try again at …" / "Usage limit reached. You've reached your
 * usage limit" (Codex CLI 0.159 strings) or its error code. Credits running out
 * and transient rate limits are not windows that reopen, so they do not count.
 */
export function isCodexUsageLimitStop(text: string): boolean {
  return /you'?ve (hit|reached) your usage limit|usage limit reached|usage_limit_reached|usage_limit_exceeded/i.test(text);
}

const CODEX_MODEL_UNAVAILABLE = /model_not_in_accessible_catalog|model is not supported when using Codex with/i;

/**
 * naru (provider-parity step 0): Codex refuses a model the signed-in account
 * cannot use with an English 400 (`model_not_in_accessible_catalog`). A
 * conversation recorded on such a model (or picked before the list followed
 * the account) shows a Korean line naming the models that do work instead.
 * Any other error is returned unchanged.
 */
export async function explainCodexError(
  content: string,
  readAccount: typeof readCodexAccountModels = readCodexAccountModels,
): Promise<string> {
  if (!CODEX_MODEL_UNAVAILABLE.test(content)) {
    return content;
  }
  const lang = resolveUserLanguage();
  const refused = /The '([^']+)' model/.exec(content)?.[1];
  const usable = catalogForAccount(CODEX_PREDEFINED_MODELS, await readAccount()).OPTIONS.map((option) => option.label);
  const which = refused ? (lang === 'ko' ? `${refused} 모델을` : `the ${refused} model`) : tr(lang, 'codex.modelChosen');
  return usable.length > 0
    ? tr(lang, 'codex.modelUnavailableWithChoices', { which, choices: usable.join(' · ') })
    : tr(lang, 'codex.modelUnavailableGeneric', { which });
}

function sendMessage(ws: ProviderRuntimeWriter, data: unknown) {
  try {
    if (ws.isWebSocketWriter) {
      // The gateway writer handles stringification
      ws.send(data);
    } else if (typeof ws.send === 'function') {
      // Raw WebSocket - stringify here
      ws.send(JSON.stringify(data));
    }
  } catch (error) {
    console.error('[Codex] Error sending message:', error);
  }
}

// Clean up old completed sessions periodically
const completedSessionCleanupTimer = setInterval(() => {
  const now = Date.now();
  const maxAge = 30 * 60 * 1000; // 30 minutes

  for (const [id, session] of activeCodexSessions.entries()) {
    if (session.status !== 'running') {
      const startedAt = new Date(session.startedAt).getTime();
      if (now - startedAt > maxAge) {
        activeCodexSessions.delete(id);
      }
    }
  }
}, 5 * 60 * 1000); // Every 5 minutes

// Runtime cleanup should not keep focused tests or one-off scripts alive after
// their provider work has completed.
completedSessionCleanupTimer.unref?.();
