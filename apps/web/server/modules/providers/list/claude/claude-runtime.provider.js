/**
 * Claude SDK Integration
 *
 * This module provides SDK-based integration with Claude using the @anthropic-ai/claude-agent-sdk.
 * It mirrors the interface of claude-cli.js but uses the SDK internally for better performance
 * and maintainability.
 *
 * Key features:
 * - Direct SDK integration without child processes
 * - Session management with abort capability
 * - Options mapping between CLI and SDK formats
 * - WebSocket message streaming
 */

import crypto from 'crypto';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { query } from '@anthropic-ai/claude-agent-sdk';

import {
  appendFilesInputTag,
  buildClaudeUserContent,
  normalizeImageDescriptors
} from '@/shared/image-attachments.js';
import {
  CLAUDE_PREDEFINED_MODELS,
  CLAUDE_ULTRACODE_EFFORT
} from '@/modules/providers/list/claude/claude-models.provider.js';
import { resolveClaudeCodeExecutablePath } from '@/shared/claude-cli-path.js';
import {
  createNotificationEvent,
  notifyBackgroundWorkCompleted,
  notifyRunFailed,
  notifyRunStopped,
  notifyUserIfEnabled
} from '@/modules/notifications/index.js';
import { sessionHistoryCache } from '@/modules/providers/services/session-history-cache.service.js';
import {
  getClaudeModelAutoCompactThreshold,
  getReportedClaudeAutoCompactThreshold,
  getReportedClaudeContextWindow,
  rememberClaudeAutoCompactThreshold,
  rememberClaudeContextWindow
} from '@/modules/providers/services/provider-token-usage.service.js';
import { applyClaudeAutoCompactOverride, claudeAutoCompactThreshold, claudeContextWindowFromModel } from '@/modules/providers/services/auto-compact-limit.js';
import { createCompleteMessage, createNormalizedMessage } from '@/shared/utils.js';
import { isWatchTask, workTasks } from '@/shared/watch-tasks.js';
import { startCardTurn } from '@/modules/board/board.claude.js';
import { modelWindowFromRateLimitEvent, planUsage } from '@/modules/plan-usage/index.js';
import { isAsideAvailable } from '@/modules/browser-live/index.js';
import { createSideViewHooks } from '@/modules/side-view/index.js';
import { isNaruLoopWakeup, loopWakeupFromHook, NARU_DISALLOWED_TOOLS } from '@/modules/scheduled-messages/scheduled-messages.tool.js';
import { tasksHoldQueuedTurn } from '@/modules/scheduled-messages/services/queued-turn-wait.js';
import { createPeerNoteHooks, rememberPeerIdentity } from '@/modules/peer-notes/index.js';
import {
  buildWarmFingerprint,
  claudeWarmHold,
  claudeWarmHoldTtlMs,
  isClaudeWarmHoldEnabled,
  isWarmHoldEligible
} from '@/shared/claude-warm-hold.js';
import { buildNaruKit } from '@/modules/naru-kit/naru-kit.tools.js';
import { memoryChangesHook } from '@/modules/memory/memory.hooks.js';
import { sessionHandoffHook } from '@/modules/providers/services/session-handoff.service.js';
import { startVoiceTurn, voiceReply } from '@/modules/voice-reply/index.js';
import { sessionsDb } from '@/modules/database/index.js';
import {
  isPlanLimitStop,
  readRejectedLimitWindow,
  readRejectedResetMs,
  saveOutstandingWork,
} from '@/modules/rate-limit-resume/index.js';

import {
  buildClaudeGatewayEnv,
  isGatewayModel,
  gatewayContextWindow,
  readClaudeGatewayConfig,
  GATEWAY_NOT_CONFIGURED,
  toUpstreamGatewayModel,
} from './claude-gateway.js';

const activeSessions = new Map();
// Outstanding background tasks per live session, keyed like activeSessions. An
// entry lives exactly as long as the map entry it shadows: cleared when the
// session is removed, and reset when a newer run takes the key over.
const backgroundWork = createBackgroundWorkTracker();
const pendingToolApprovals = new Map();
// Sessions cancelled via abort-session. The abort handler already sent the
// terminal `complete` (aborted: true) to the client, so the run loop must not
// emit a second one when its generator winds down.
const abortedSessionIds = new Set();
// Query instances interrupted because a newer run took over their session id
// (see addSession). Their run loops must stay silent on wind-down: the map
// entry, the abort flag, and all client-facing events belong to the new run.
const supersededInstances = new WeakSet();

const TOOL_APPROVAL_TIMEOUT_MS = parseInt(process.env.CLAUDE_TOOL_APPROVAL_TIMEOUT_MS, 10) || 55000;

// How long background work is allowed to keep running after a turn ends. This drives
// two halves of the same behaviour:
//
//  1. Passed to the spawned CLI as CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS, which is how
//     long it waits for still-running background *agents* before killing them.
//  2. A backstop on how long we hold the SDK's stdin open after a turn's `result`.
//     The SDK closes stdin as soon as a turn ends, and the CLI reads that EOF as
//     "print wind-down" — killing background *shells* after a short grace period,
//     which the ceiling above does not cover. Holding stdin open also lets the CLI
//     push follow-up turns (background-task completions, Monitor notifications,
//     scheduled wake-ups).
//
// The hold normally ends long before this: a turn with nothing outstanding closes
// stdin immediately, background work releases it as soon as it reports back, and a
// new turn supersedes the previous hold. This ceiling only catches background work
// that never reports at all, so an abandoned session cannot leak a CLI process
// forever. The timer resets on every message, so it measures silence, not total time.
const BG_WAIT_CEILING_MS = 30 * 60 * 1000;

// naru (specs/claude-tools.md §3.1): the hold itself waits a minute longer than
// the CLI's ceiling. A Monitor runs for at most 30 minutes and its expiry notice
// reaches Claude only while stdin is open; with both at 30 minutes the notice
// beat the hold by about a second in a measured run (2026-11-25), so a slow
// moment could close stdin first and the watch would not be re-armed.
const HOLD_SILENCE_MS = BG_WAIT_CEILING_MS + 60 * 1000;

// naru: how long a process whose last task was stopped stays open with nothing
// happening. The CLI sometimes relays the stop in a turn of its own (it
// dequeues the task notification); closing stdin at the notification cut that
// turn short, the next run's CLI replayed the notification first, and its
// `result` was read as the end of the user's turn — `complete` went out early
// and stdin closed under the real turn, so neither the stop button nor MCP
// tools reached it (observed 2026-11-01). Silence this long means no relay is
// coming; any message pushes it out, and a relay turn's `result` ends it.
// Read on use so tests can shorten it.
const stoppedQuietMs = () => parseInt(process.env.CLAUDE_STOPPED_QUIET_MS, 10) || 10_000;

const TOOLS_REQUIRING_INTERACTION = new Set(['AskUserQuestion', 'ExitPlanMode']);

// Claude can step into plan mode on its own mid-turn (`EnterPlanMode`), and the CLI
// drops the session to `default` once the plan is approved — so a bypass session
// started prompting for every tool right after the user pressed Build. Approving a
// plan hands the session back to bypassPermissions instead (naru decision, STATUS).
const EXIT_PLAN_TOOLS = new Set(['ExitPlanMode', 'exit_plan_mode']);

// Ultracode is a session-scoped setting rather than an SDK effort level: it pairs xhigh
// effort with standing dynamic-workflow orchestration, and the CLI only honours it when
// Workflows are enabled. The catalog offers it as an effort choice for the picker, so the
// selection is translated back into the two options the SDK actually understands here.
const ULTRACODE_SDK_EFFORT = 'xhigh';

function resolveClaudeEffort(model, effort, modelsDefinition = CLAUDE_PREDEFINED_MODELS) {
  const selectedModel = modelsDefinition?.OPTIONS?.find((option) => option.value === model) || null;
  const allowedEfforts = selectedModel?.effort?.values
    ?.map((value) => value.value) || [];
  return typeof effort === 'string' && effort !== 'default' && allowedEfforts.includes(effort)
    ? effort
    : undefined;
}

/**
 * Writes the resolved effort choice onto the SDK options, expanding `ultracode` into the
 * xhigh effort level plus the session-scoped settings it requires.
 * @param {Object} sdkOptions - SDK options being built
 * @param {string|undefined} resolvedEffort - Catalog-validated effort selection
 */
function applyClaudeEffort(sdkOptions, resolvedEffort) {
  if (!resolvedEffort) {
    return;
  }

  if (resolvedEffort !== CLAUDE_ULTRACODE_EFFORT) {
    sdkOptions.effort = resolvedEffort;
    return;
  }

  sdkOptions.effort = ULTRACODE_SDK_EFFORT;
  sdkOptions.settings = {
    ...(sdkOptions.settings || {}),
    ultracode: true,
    enableWorkflows: true
  };
}

function resolveClaudeFastMode(model, requestedFast, modelsDefinition = CLAUDE_PREDEFINED_MODELS) {
  if (isGatewayModel(model)) {
    return undefined;
  }
  const selectedModel = modelsDefinition?.OPTIONS?.find((option) => option.value === model) || null;
  if (!selectedModel?.claudeFast) {
    return undefined;
  }
  if (typeof requestedFast === 'boolean') {
    return requestedFast;
  }
  if (typeof selectedModel.claudeFast.chosen === 'boolean') {
    return selectedModel.claudeFast.chosen;
  }
  return undefined;
}

/**
 * Writes an explicit Fast mode choice (from the session composer or Settings) onto the SDK
 * flag-tier settings overlay. Omitting it leaves Claude Code's own settings.json in charge.
 * @param {Object} sdkOptions - SDK options being built
 * @param {boolean|undefined} resolvedFastMode - Validated Fast mode flag
 */
function applyClaudeFastMode(sdkOptions, resolvedFastMode) {
  if (typeof resolvedFastMode !== 'boolean') {
    return;
  }
  sdkOptions.settings = {
    ...(sdkOptions.settings || {}),
    fastMode: resolvedFastMode,
  };
}

function createRequestId() {
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return crypto.randomBytes(16).toString('hex');
}

function waitForToolApproval(requestId, options = {}) {
  const { timeoutMs = TOOL_APPROVAL_TIMEOUT_MS, signal, onCancel, metadata } = options;

  return new Promise(resolve => {
    let settled = false;

    const finalize = (decision) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(decision);
    };

    let timeout;

    const cleanup = () => {
      pendingToolApprovals.delete(requestId);
      if (timeout) clearTimeout(timeout);
      if (signal && abortHandler) {
        signal.removeEventListener('abort', abortHandler);
      }
    };

    // timeoutMs 0 = wait indefinitely (interactive tools)
    if (timeoutMs > 0) {
      timeout = setTimeout(() => {
        onCancel?.('timeout');
        finalize(null);
      }, timeoutMs);
    }

    const abortHandler = () => {
      onCancel?.('cancelled');
      finalize({ cancelled: true });
    };

    if (signal) {
      if (signal.aborted) {
        onCancel?.('cancelled');
        finalize({ cancelled: true });
        return;
      }
      signal.addEventListener('abort', abortHandler, { once: true });
    }

    const resolver = (decision) => {
      finalize(decision);
    };
    // Attach metadata for getPendingApprovalsForSession lookup
    if (metadata) {
      Object.assign(resolver, metadata);
    }
    pendingToolApprovals.set(requestId, resolver);
  });
}

function resolveToolApproval(requestId, decision) {
  const resolver = pendingToolApprovals.get(requestId);
  if (resolver) {
    resolver(decision);
  }
}

// Match stored permission entries against a tool + input combo.
// This only supports exact tool names and the Bash(command:*) shorthand
// used by the UI; it intentionally does not implement full glob semantics,
// introduced to stay consistent with the UI's "Allow rule" format.
function matchesToolPermission(entry, toolName, input) {
  if (!entry || !toolName) {
    return false;
  }

  if (entry === toolName) {
    return true;
  }

  const bashMatch = entry.match(/^Bash\((.+):\*\)$/);
  if (toolName === 'Bash' && bashMatch) {
    const allowedPrefix = bashMatch[1];
    let command = '';

    if (typeof input === 'string') {
      command = input.trim();
    } else if (input && typeof input === 'object' && typeof input.command === 'string') {
      command = input.command.trim();
    }

    if (!command) {
      return false;
    }

    return command.startsWith(allowedPrefix);
  }

  return false;
}

/**
 * Environment for the spawned CLI. Forwards all host env vars (e.g. ANTHROPIC_BASE_URL);
 * since SDK 0.2.113, options.env replaces process.env instead of overlaying it.
 *
 * Claude Code turns the Artifact tools off for SDK-driven sessions unless
 * CLAUDE_CODE_ARTIFACT is set, so a session continued from this UI would lose them.
 * Default it on; a host value (e.g. CLAUDE_CODE_ARTIFACT=0) still wins.
 */
/**
 * @param {NodeJS.ProcessEnv} [hostEnv]
 * @returns {Record<string, string | undefined>}
 */
export function buildClaudeSdkEnv(hostEnv = process.env) {
  return {
    CLAUDE_CODE_ARTIFACT: '1',
    ...hostEnv,
    CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: String(BG_WAIT_CEILING_MS),
    // naru (docs/specs/memory.md §4.2): naru conversations use naru's project memory, which
    // Gemini and Codex share. Claude's own (~/.claude/projects/…/memory) stays off here even
    // when the naru memory switch is off, so the two never drift apart unseen.
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
  };
}

export function mapCliOptionsToSDK(options = {}) {
  const { providerSessionId, cwd, toolsSettings, permissionMode, effort, resumeAnchorId, resumeFromScratch } = options;

  const sdkOptions = {};

  sdkOptions.env = buildClaudeSdkEnv();

  // Resolve the executable eagerly on Windows because the SDK uses raw child_process.spawn,
  // which does not reliably follow npm's shell wrappers like cross-spawn does.
  // When nothing resolves the option stays unset on purpose: the SDK then falls back to the
  // binary it ships, which beats handing it a bare `claude` that raw spawn can never launch.
  const claudeExecutablePath = resolveClaudeCodeExecutablePath(process.env.CLAUDE_CLI_PATH);
  if (claudeExecutablePath) {
    sdkOptions.pathToClaudeCodeExecutable = claudeExecutablePath;
  }

  if (cwd) {
    sdkOptions.cwd = cwd;
  }

  if (permissionMode && permissionMode !== 'default') {
    sdkOptions.permissionMode = permissionMode;
  }

  const settings = toolsSettings || {
    allowedTools: [],
    disallowedTools: [],
    skipPermissions: false
  };

  if (settings.skipPermissions && permissionMode !== 'plan') {
    sdkOptions.permissionMode = 'bypassPermissions';
  }

  // The CLI refuses a mid-session switch to bypassPermissions ("the session was not
  // launched with --dangerously-skip-permissions") unless the launch carried this
  // flag, and that is what a plan approval needs to do. On its own the flag changes
  // nothing: a `default` turn still asks for every tool (measured, SDK 0.3.x).
  sdkOptions.allowDangerouslySkipPermissions = true;

  let allowedTools = [...(settings.allowedTools || [])];

  if (permissionMode === 'plan') {
    const planModeTools = ['Read', 'Task', 'exit_plan_mode', 'TodoRead', 'TodoWrite', 'WebFetch', 'WebSearch'];
    for (const tool of planModeTools) {
      if (!allowedTools.includes(tool)) {
        allowedTools.push(tool);
      }
    }
  }

  // naru (T7-1): enable Claude SDK's built-in next-prompt suggestion for interactive chats.
  if (!options.naruSubagent && !options.naruPurpose && process.env.NARU_CLAUDE_PROMPT_SUGGESTIONS !== '0') {
    sdkOptions.promptSuggestions = true;
  }

  sdkOptions.allowedTools = allowedTools;

  // Use the tools preset to make all default built-in tools available (including AskUserQuestion).
  // This was introduced in SDK 0.1.57. Omitting this preserves existing behavior (all tools available),
  // but being explicit ensures forward compatibility and clarity.
  sdkOptions.tools = { type: 'preset', preset: 'claude_code' };

  // naru (M11, specs/everyday-flow.md §5.4): CronCreate's schedule lives in the
  // CLI process and dies with it; naru sessions schedule through naru instead.
  sdkOptions.disallowedTools = [...new Set([...(settings.disallowedTools || []), ...NARU_DISALLOWED_TOOLS])];

  const selectedModel = options.model || CLAUDE_PREDEFINED_MODELS.DEFAULT;
  // naru: a gateway model is Claude reached through this computer's gateway.
  // The two credential env vars are set for this run only — never on the
  // server process — so ordinary Claude sessions keep the Claude subscription.
  if (isGatewayModel(selectedModel)) {
    const gateway = readClaudeGatewayConfig();
    if (!gateway) {
      // Falling back to the Claude subscription would silently bill the wrong
      // account for a model the user picked precisely to avoid that.
      throw new Error(GATEWAY_NOT_CONFIGURED);
    }
    sdkOptions.env = buildClaudeGatewayEnv(sdkOptions.env, gateway, selectedModel);
    sdkOptions.model = toUpstreamGatewayModel(selectedModel);
  } else if (selectedModel !== 'default') {
    // 'default' means "let Claude Code decide", so the project's
    // .claude/settings.json model is used instead of being overridden.
    sdkOptions.model = selectedModel;
  }
  // naru (2026-12-07): where the user set this model to compact, from the context meter's panel.
  applyClaudeAutoCompactOverride(selectedModel, sdkOptions.env);

  applyClaudeEffort(sdkOptions, resolveClaudeEffort(
    selectedModel,
    effort,
    options.effortModels || CLAUDE_PREDEFINED_MODELS,
  ));

  applyClaudeFastMode(sdkOptions, resolveClaudeFastMode(
    selectedModel,
    options.claudeFast,
    options.effortModels || CLAUDE_PREDEFINED_MODELS,
  ));

  sdkOptions.systemPrompt = {
    type: 'preset',
    preset: 'claude_code'
  };

  sdkOptions.settingSources = ['project', 'user', 'local'];

  // The SDK resumes with the provider-native session id, never the app id.
  // `resumeFromScratch` is set when the very first prompt of a conversation was
  // edited: there is nothing before it to resume through, so the turn has to
  // start the conversation over instead.
  if (providerSessionId && !resumeFromScratch) {
    sdkOptions.resume = providerSessionId;

    // Editing an already-sent message re-runs the conversation truncated just
    // before it. `resumeSessionAt` is inclusive of the uuid it names, so the
    // caller resolves the last row to KEEP and passes that — never the edited
    // turn itself, which would leave the original prompt in context.
    if (resumeAnchorId) {
      sdkOptions.resumeSessionAt = resumeAnchorId;
    }
  }

  return sdkOptions;
}

/**
 * Adds a session to the active sessions map
 * @param {string} sessionId - Session identifier
 * @param {Object} queryInstance - SDK query instance
 * @param {Object} writer - WebSocket writer for reconnect support
 * @param {Function} releaseInput - Closes the held stdin stream so the CLI can exit
 * @param {Function} [pushInput] - Pushes a steered message onto the held stdin stream
 * @param {Function} [reopenTurn] - Opens a new turn on a process held for background work
 */
function addSession(sessionId, queryInstance, writer = null, releaseInput = null, pushInput = null, reopenTurn = null) {
  const existing = activeSessions.get(sessionId);
  // A different live instance under the same key means an earlier run was
  // superseded without being stopped (e.g. an abort that raced run setup and
  // found nothing to interrupt). Overwriting it here would strand its
  // generator forever — this map entry is the only handle for interrupting
  // it. Stop it directly rather than via abortClaudeSDKSession, whose
  // session-keyed abortedSessionIds flag would be consumed by the new run
  // and suppress its terminal `complete`.
  const superseding = Boolean(
    existing && existing.status === 'active' && existing.instance && existing.instance !== queryInstance
  );
  if (superseding) {
    supersededInstances.add(existing.instance);
    Promise.resolve()
      .then(() => existing.instance.interrupt())
      .catch((error) => {
        console.error(`Error interrupting superseded run for session ${sessionId}:`, error?.message || error);
      });
    existing.releaseInput?.();
    // Whatever the superseded process had outstanding dies with it and will
    // never report, so the new run starts from an empty task set.
    backgroundWork.clear(sessionId);
    saveOutstandingWork(backgroundWork.list());
  }
  const carried = superseding ? null : existing;
  activeSessions.set(sessionId, {
    instance: queryInstance,
    startTime: carried?.startTime || Date.now(),
    status: 'active',
    writer,
    // Re-registered mid-run once the provider session id lands; keep the closer.
    releaseInput: releaseInput || carried?.releaseInput || null,
    // Same re-registration as releaseInput; lets steerClaudeSDKSession push a
    // message onto this run's held stdin stream.
    pushInput: pushInput || carried?.pushInput || null,
    // naru: same re-registration again; lets continueHeldClaudeSDKSession
    // turn a message sent during the background-work hold into a turn of
    // this process instead of a new one that would stop the work.
    reopenTurn: reopenTurn || carried?.reopenTurn || null,
    // Whether this run's turn has already sent its terminal `complete` (set
    // by the `result` handling in `queryClaudeSDK`). Carried like the other
    // fields above ONLY across a same-instance re-registration (the provider
    // session id landing mid-run re-registers writer/releaseInput/pushInput
    // on the same still-running turn, which is always before that turn's
    // `result`, so this is always false at that point in practice — carrying
    // it keeps this entry consistent with the others rather than for any
    // case where it would matter yet). A genuinely NEW run (superseding, so
    // `carried` is null) always starts false — it must be steerable from its
    // first turn, and the old run's completed-ness says nothing about it.
    turnCompleted: carried?.turnCompleted || false,
    // Steered messages not yet confirmed folded into the running turn,
    // keyed by uuid -> the prompt text that was pushed (cleared as each is
    // seen on an assistant `user_message_uuid`/`user_message_uuids`, on a
    // marker-based synthetic `user` echo that quotes the same text — see
    // `settlePendingSteerByMarker` — or on the next `result` if the CLI
    // never folds it). The text is kept (a Map, not a Set) so the
    // marker-based detector has something to match the echoed banner
    // against. A superseded run's pending steers die with its process, so
    // `carried` — already null for a superseding add — naturally resets
    // this to a fresh Map.
    pendingSteers: carried?.pendingSteers || new Map(),
    // naru: true from the moment a steer is pushed onto this process until
    // the turn that runs it ends. `pendingSteers` only covers the stretch
    // before the CLI confirms the fold; this stays set through the folded
    // turn itself, which is what the `stopped` task notification below has
    // to see — closing stdin mid-turn strands the control channel every
    // in-process MCP tool call (send_file) needs.
    steerInFlight: carried?.steerInFlight || false
  });
  // The history reader reports a background agent as running or stopped by
  // whether this entry exists, and the cached history does not see this map.
  sessionHistoryCache.invalidate(sessionId);
}

/**
 * Lets go of the process an earlier run left holding a session open, so the
 * next turn can take the session over.
 *
 * Closing stdin is not enough on its own: the CLI's wind-down waits for the
 * background agents the process still has going — for up to the ceiling it
 * was started with (BG_WAIT_CEILING_MS) — so an abandoned process with an
 * agent outstanding would run next to the process that replaced it for as
 * long as the agent does, both appending to the same session file. Stop the
 * tasks first, while stdin is still open: the SDK drops control requests
 * written after stdin has ended, which is also why the interrupt a later
 * supersede sends to this process cannot do the job.
 *
 * The stops are not awaited — each request is written to the CLI before this
 * returns, and a reply is only missing when the process has already gone.
 * @param {string} sessionId - Session identifier
 */
function releaseHeldSession(sessionId) {
  const held = getSession(sessionId);
  claudeWarmHold.forgetSession(sessionId);
  if (!held) {
    return;
  }
  stopOutstandingTasks(held, sessionId);
  held.releaseInput?.();
}

/**
 * Asks a live process to stop every background task it still has outstanding.
 *
 * The stops are not awaited — each request is written to the CLI before this
 * returns, and a reply is only missing when the process has already gone.
 * @param {Object} session - The session's activeSessions entry
 * @param {string} sessionId - Session identifier
 * @returns {number} How many stops were sent
 */
function stopOutstandingTasks(session, sessionId) {
  let sent = 0;
  for (const task of backgroundWork.outstanding(sessionId)) {
    // A stop that cannot be delivered changes nothing about what happens
    // next: the process is on its way out either way. Guard the synchronous
    // call too, so a failing stop can never skip what the caller does next.
    try {
      Promise.resolve(session.instance?.stopTask?.(task.taskId)).catch(() => {});
      sent += 1;
    } catch {
      // Same as a rejected stop.
    }
  }
  return sent;
}

/**
 * Removes a session from the active sessions map
 * @param {string} sessionId - Session identifier
 */
function removeSession(sessionId) {
  activeSessions.delete(sessionId);
  // No process, no background work: anything still tracked was killed with it.
  backgroundWork.clear(sessionId);
  saveOutstandingWork(backgroundWork.list());
  // See addSession: a page cached while the process was up still says
  // `running` for any agent that never reported back.
  sessionHistoryCache.invalidate(sessionId);
}

/**
 * Gets a session from the active sessions map
 * @param {string} sessionId - Session identifier
 * @returns {Object|undefined} Session data or undefined
 */
function getSession(sessionId) {
  return activeSessions.get(sessionId);
}

/**
 * Reconciles the session's `pendingSteers` against a CLI-emitted message that
 * confirms folding. The real CLI (2.1.280) stamps exactly one
 * `user_message_uuid` per frame but can fold several steered messages at the
 * same tool boundary, listing every one of them in `user_message_uuids`
 * (array). Deleting only the singular field leaves any additional folded
 * uuid stuck pending, which later reads as an unconfirmed steer and holds
 * stdin open needlessly. Both fields are undeclared on the pinned SDK
 * typings (the real CLI emits them regardless), so both are read
 * defensively.
 * @param {Object|undefined} session - Session data (as returned by getSession)
 * @param {Object} message - CLI message (`assistant` or `result`) that may carry the uuid(s)
 */
function settlePendingSteers(session, message) {
  const pendingSteers = session?.pendingSteers;
  const settled = [];
  if (!pendingSteers) {
    return settled;
  }
  if (typeof message.user_message_uuid === 'string' && pendingSteers.delete(message.user_message_uuid)) {
    settled.push(message.user_message_uuid);
  }
  if (Array.isArray(message.user_message_uuids)) {
    for (const uuid of message.user_message_uuids) {
      if (typeof uuid === 'string' && pendingSteers.delete(uuid)) {
        settled.push(uuid);
      }
    }
  }
  // naru (M14): the uuids Claude has now read, for the `steer_read` the caller sends.
  return settled;
}

// The SDK pinned here (0.3.165) bundles an older CLI build that has NO
// mid-turn fold signal at all — no `user_message_uuid` stamp and no marker
// banner below. Steering still works without either: with no fold signal
// `settlePendingSteers`/`settlePendingSteerByMarker` never clear the entry,
// so the `result` handling below correctly treats it as "about to run as its
// own turn" and defers `complete` by exactly one extra `result`, per
// `steerClaudeSDKSession`'s doc comment. Getting an actual mid-turn fold (and
// the earlier `complete`) requires `CLAUDE_CLI_PATH` pointing at a current
// CLI (>=2.1.x) or a newer SDK.
const STEER_FOLD_MARKER = '<system-reminder>\nThe user sent a new message while you were working:';

/**
 * Reads the plain text out of a live SDK message's content, whichever shape
 * the SDK used to frame it (a bare string, or Anthropic-style content
 * blocks).
 * @param {Object} message - CLI message
 * @returns {string}
 */
function extractSdkMessageText(message) {
  const content = message?.message?.content;
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .filter((part) => part?.type === 'text')
      .map((part) => String(part.text ?? ''))
      .join('\n');
  }
  return '';
}

/**
 * Second fold-confirmation signal, for CLIs that report a fold by echoing the
 * folded message back to the model instead of (or in addition to) stamping
 * `user_message_uuid` on the assistant frame that absorbed it (see
 * `settlePendingSteers`). The CLI surfaces it as a synthetic `user` message
 * (no `parent_tool_use_id`) whose text opens with a system-reminder banner
 * and quotes the folded prompt. Matching the banner text alone is not
 * specific enough when more than one steer is pending, so this also requires
 * the banner to contain the pending steer's own prompt text — stored
 * alongside its uuid in `pendingSteers` at push time (see
 * `steerClaudeSDKSession`).
 * @param {Object|undefined} session - Session data (as returned by getSession)
 * @param {Object} message - CLI message that may be the synthetic fold echo
 */
function settlePendingSteerByMarker(session, message) {
  const pendingSteers = session?.pendingSteers;
  const settled = [];
  if (!pendingSteers || pendingSteers.size === 0) {
    return settled;
  }
  if (message.type !== 'user' || message.parent_tool_use_id) {
    return settled;
  }
  const text = extractSdkMessageText(message);
  if (!text.includes(STEER_FOLD_MARKER)) {
    return settled;
  }
  for (const [uuid, steerText] of pendingSteers) {
    if (steerText && text.includes(steerText)) {
      pendingSteers.delete(uuid);
      settled.push(uuid);
    }
  }
  return settled;
}

/**
 * Gets all active session IDs
 * @returns {Array<string>} Array of active session IDs
 */
function getAllSessions() {
  return Array.from(activeSessions.keys());
}

/**
 * Transforms SDK messages to WebSocket format expected by frontend
 * @param {Object} sdkMessage - SDK message object
 * @returns {Object} Transformed message ready for WebSocket
 */
function transformMessage(sdkMessage) {
  // Extract parent_tool_use_id for subagent tool grouping
  if (sdkMessage.parent_tool_use_id) {
    return {
      ...sdkMessage,
      parentToolUseId: sdkMessage.parent_tool_use_id
    };
  }
  return sdkMessage;
}

/**
 * True for the user bubble the SDK echoes for a subagent's own prompt.
 *
 * Subagent traffic carries `parent_tool_use_id`, so this echo lands in the main
 * thread and stacks a second copy of the prompt right below the Agent tool card
 * that already displays it. It also disappears on reload, because the transcript
 * keeps that turn in the subagent's sidechain rather than the session file.
 * @param {Object} message - Normalized message about to be sent to the client
 * @returns {boolean}
 */
export function isSubagentPromptEcho(message) {
  return Boolean(message?.parentToolUseId) && message.role === 'user' && message.kind === 'text';
}

function readNumber(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * @typedef {Object} TokenBudget
 * @property {number} used
 * @property {number} total - the model's context window
 * @property {number} autoCompactAt - naru: where Claude Code compacts the session; the gauge's limit
 * @property {number} inputTokens
 * @property {number} outputTokens
 * @property {number} [cacheReadTokens]
 * @property {number} [cacheCreationTokens]
 * @property {number} [cacheTokens]
 * @property {{ input: number, output: number }} breakdown
 */

/**
 * The window a budget is measured against: the one the SDK reported for the
 * session's model when known, else the server-wide CONTEXT_WINDOW setting.
 * @param {number|null|undefined} reportedContextWindow - SDK-reported window
 * @returns {number} Context window in tokens
 */
function resolveContextWindow(reportedContextWindow) {
  if (Number.isFinite(reportedContextWindow) && reportedContextWindow > 0) {
    return reportedContextWindow;
  }
  return parseInt(process.env.CONTEXT_WINDOW, 10) || 160000;
}

/**
 * naru: where the session compacts — what the running CLI said
 * (`getContextUsage().autoCompactThreshold`) when it has, else the estimate
 * for the window.
 * @param {number} contextWindow - the budget's window
 * @param {number|null|undefined} autoCompactThreshold - the CLI's own answer
 * @returns {number} Tokens at which auto-compaction fires
 */
function resolveAutoCompactAt(contextWindow, autoCompactThreshold) {
  return Number.isFinite(autoCompactThreshold) && autoCompactThreshold > 0
    ? autoCompactThreshold
    : claudeAutoCompactThreshold(contextWindow);
}

/**
 * naru: asks the running CLI where it will compact this session. The window it
 * measures against honours settings (`autoCompactWindow`), `/autocompact` and
 * the run's env (a gateway run's CLAUDE_CODE_AUTO_COMPACT_WINDOW), none of which
 * the server can see. `summary` answers locally, with no token-count calls.
 * @param {Object} queryInstance - SDK query whose process is still alive
 * @returns {Promise<number|null>} The threshold, the window when auto-compact is off, or null
 */
async function readAutoCompactThreshold(queryInstance) {
  if (typeof queryInstance?.getContextUsage !== 'function') {
    return null;
  }
  let timer = null;
  try {
    const usage = await Promise.race([
      queryInstance.getContextUsage({ detail: 'summary' }),
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), 5000); }),
    ]);
    if (!usage || typeof usage !== 'object') {
      return null;
    }
    const value = usage.isAutoCompactEnabled === false
      ? readNumber(usage.rawMaxTokens ?? usage.maxTokens)
      : readNumber(usage.autoCompactThreshold);
    return value > 0 ? value : null;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Reads the context window the SDK measured for the model that served a turn.
 *
 * `result.modelUsage` has one entry per model the turn billed, subagents'
 * included, so the entry has to be the main thread's model. Its key is the id
 * the CLI requested, which for a 1M variant carries a `[1m]` suffix that the
 * assistant rows' `message.model` lacks (`claude-sonnet-5-5[1m]` vs
 * `claude-sonnet-5-5`); newer CLIs also state the bare id as `canonicalModel`.
 * @param {Object} sdkMessage - SDK stream message
 * @param {string|null} mainModel - `message.model` of the turn's main-thread assistant rows
 * @returns {number|null} The reported window, or null when there is none
 */
function readReportedContextWindow(sdkMessage, mainModel) {
  const modelUsage = sdkMessage?.type === 'result' ? sdkMessage.modelUsage : null;
  if (!modelUsage || typeof modelUsage !== 'object') {
    return null;
  }

  const reported = Object.entries(modelUsage).filter(
    ([, modelData]) => modelData && typeof modelData === 'object' && readNumber(modelData.contextWindow) > 0
  );
  const exactMatch = reported.find(([modelKey]) => modelKey === mainModel);
  const variantMatch = reported.find(([modelKey, modelData]) => (
    Boolean(mainModel)
    && (modelData.canonicalModel === mainModel || modelKey.replace(/\[[^\]]*\]$/, '') === mainModel)
  ));
  // A turn that billed a single model was served by it, whatever it is called.
  const entry = exactMatch ?? variantMatch ?? (reported.length === 1 ? reported[0] : null);
  return entry ? readNumber(entry[1].contextWindow) : null;
}

/**
 * Builds a context-window budget from an Anthropic-shaped usage payload.
 *
 * `input_tokens + cache_read + cache_creation` is one request's whole prompt,
 * which is exactly what the context window holds at that moment.
 * @param {Object} messageUsage - Anthropic usage payload
 * @param {number|null} [reportedContextWindow] - SDK-reported window for the session's model
 * @param {number|null} [autoCompactThreshold] - naru: where the CLI said it compacts
 * @returns {TokenBudget} Token budget object
 */
function buildTokenBudget(messageUsage, reportedContextWindow, autoCompactThreshold) {
  const directInputTokens = readNumber(messageUsage.input_tokens ?? messageUsage.inputTokens);
  const cacheCreationTokens = readNumber(messageUsage.cache_creation_input_tokens ?? messageUsage.cacheCreationInputTokens ?? messageUsage.cacheCreationTokens);
  const cacheReadTokens = readNumber(messageUsage.cache_read_input_tokens ?? messageUsage.cacheReadInputTokens ?? messageUsage.cacheReadTokens);
  const cacheTokens = cacheCreationTokens + cacheReadTokens;
  const inputTokens = directInputTokens + cacheTokens;
  const outputTokens = readNumber(messageUsage.output_tokens ?? messageUsage.outputTokens);
  const contextWindow = resolveContextWindow(reportedContextWindow);

  return {
    used: inputTokens + outputTokens,
    total: contextWindow,
    autoCompactAt: resolveAutoCompactAt(contextWindow, autoCompactThreshold),
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheCreationTokens,
    cacheTokens,
    breakdown: {
      input: inputTokens,
      output: outputTokens,
    },
  };
}

/**
 * Extracts the session's context-window usage from an SDK stream message.
 *
 * Only assistant messages describe the context window: each one reports the
 * prompt its own request carried. The turn-ending `result` is deliberately not
 * a source here — see `extractCumulativeTokenBudget`.
 * @param {Object} sdkMessage - SDK stream message
 * @param {number|null} [reportedContextWindow] - SDK-reported window for the session's model
 * @param {number|null} [autoCompactThreshold] - naru: where the CLI said it compacts
 * @returns {TokenBudget|null} Token budget object or null
 */
function extractTokenBudget(sdkMessage, reportedContextWindow, autoCompactThreshold) {
  if (!sdkMessage || typeof sdkMessage !== 'object') {
    return null;
  }

  // Subagent traffic (parent_tool_use_id set) reports the subagent's own
  // context window, not this session's — surfacing it makes the counter drop
  // to the subagent's number and bounce back on the next main-thread event.
  if (sdkMessage.parent_tool_use_id) {
    return null;
  }

  // Only assistant messages carry Anthropic-shaped usage. System
  // task_progress/task_notification events have a top-level `usage` too, but
  // shaped {total_tokens, tool_uses, duration_ms} — reading Anthropic keys
  // off it yields an all-zero budget that flashes "0" in the composer.
  if (sdkMessage.type !== 'assistant') {
    return null;
  }

  const messageUsage = sdkMessage.message?.usage;
  if (!messageUsage || typeof messageUsage !== 'object') {
    return null;
  }

  return buildTokenBudget(messageUsage, reportedContextWindow, autoCompactThreshold);
}

/**
 * Last-resort budget read from a turn's `result` message.
 *
 * `result.usage` and `result.modelUsage` are the turn's *bill*: every request
 * the turn made, summed, including each subagent's. A turn that made four
 * requests therefore reports roughly four times the context the conversation
 * actually holds, so publishing it made the counter leap at the end of a turn
 * and fall back on the next assistant message — worst with subagents running,
 * whose requests inflate the sum without ever entering this session's context.
 *
 * It is still the only usage an SDK build that reports none per assistant
 * message ever emits, so it stays available for the caller to use when a turn
 * produced no assistant budget at all.
 * @param {Object} sdkMessage - SDK stream message
 * @param {number|null} [reportedContextWindow] - SDK-reported window for the session's model
 * @param {number|null} [autoCompactThreshold] - naru: where the CLI said it compacts
 * @returns {TokenBudget|null} Token budget object or null
 */
function extractCumulativeTokenBudget(sdkMessage, reportedContextWindow, autoCompactThreshold) {
  if (!sdkMessage || typeof sdkMessage !== 'object' || sdkMessage.type !== 'result') {
    return null;
  }

  if (sdkMessage.usage && typeof sdkMessage.usage === 'object') {
    return buildTokenBudget(sdkMessage.usage, reportedContextWindow, autoCompactThreshold);
  }

  if (!sdkMessage.modelUsage || typeof sdkMessage.modelUsage !== 'object') {
    return null;
  }

  // Fallback for older SDK messages with only modelUsage
  const modelKey = Object.keys(sdkMessage.modelUsage)[0];
  const modelData = sdkMessage.modelUsage[modelKey];

  if (!modelData || typeof modelData !== 'object') {
    return null;
  }

  const inputTokens = readNumber(modelData.cumulativeInputTokens ?? modelData.inputTokens);
  const outputTokens = readNumber(modelData.cumulativeOutputTokens ?? modelData.outputTokens);
  const totalUsed = inputTokens + outputTokens;
  const contextWindow = resolveContextWindow(reportedContextWindow);

  return {
    used: totalUsed,
    total: contextWindow,
    autoCompactAt: resolveAutoCompactAt(contextWindow, autoCompactThreshold),
    inputTokens,
    outputTokens,
    breakdown: {
      input: inputTokens,
      output: outputTokens,
    },
  };
}

// Tool calls that leave work running past the end of a turn. Bash and Agent only
// count when they are backgrounded; the rest defer or watch work by nature.
// Workflow belongs here rather than in a branch of its own: its input schema has
// no foreground option at all, so every call returns a task id immediately and
// reports back in a later turn.
const DEFERRED_WORK_TOOLS = new Set(['Monitor', 'ScheduleWakeup', 'CronCreate', 'TaskCreate', 'Workflow']);

/**
 * Detects tool calls that keep working after the turn's `result` arrives.
 *
 * Only turns that start background work need their CLI process held open; every
 * other turn can let it exit immediately, as it did before the hold existed.
 *
 * Used by the providers module's tests, which pin the tool matching directly:
 * the alternative is driving a whole SDK run to observe whether stdin was held,
 * and the cost of getting this wrong is silently killed background work.
 *
 * @param {Object} sdkMessage - SDK stream message
 * @returns {boolean} True when the message launches work that outlives the turn
 */
export function startsBackgroundWork(sdkMessage) {
  const content = sdkMessage?.message?.content;
  if (!Array.isArray(content)) {
    return false;
  }

  return content.some((block) => {
    if (block?.type !== 'tool_use') {
      return false;
    }
    if (block.name === 'Bash') {
      return block.input?.run_in_background === true;
    }
    // A backgrounded subagent outlives the turn exactly like a backgrounded
    // Bash does, so the process has to be held open for it to report back.
    // Agents background by default — `run_in_background` is optional and only
    // an explicit `false` opts out — hence `!== false` rather than `=== true`.
    // A foreground agent must stay out of DEFERRED_WORK_TOOLS: it never pushes
    // a follow-up turn, so it would pin the process for the full ceiling.
    if (block.name === 'Agent') {
      return block.input?.run_in_background !== false;
    }
    // naru (M12): a `/loop` wakeup naru stores as its own schedule leaves
    // nothing running in this process; holding it would only show the session
    // as busy for the idle ceiling.
    if (block.name === 'ScheduleWakeup' && (isNaruLoopWakeup(block.input) || block.input?.stop === true)) {
      return false;
    }
    return DEFERRED_WORK_TOOLS.has(block.name);
  });
}

// `task_updated` patch statuses after which a task is gone for good. `pending`,
// `running` and `paused` are still outstanding; `killed` is what the CLI
// writes when it stops a task itself (the task notification spells it
// `stopped`).
const TERMINAL_TASK_STATUSES = new Set(['completed', 'failed', 'killed']);

/**
 * Tracks the background tasks each live session still has outstanding, folded
 * from the `system` task events the SDK stream already carries.
 *
 * `startsBackgroundWork` above only knows that a turn *launched* something
 * lasting; this knows what is still running and which task ids it answers to,
 * which is what the running-sessions list and a stop request need once the
 * turn's `result` has gone out and nothing else remembers the session is busy.
 *
 * Verified against a real query (SDK 0.3.165): `task_started` carries
 * `task_id`, `tool_use_id`, `task_type` and `description` for every agent,
 * workflow and backgrounded command (a foreground Bash emits nothing);
 * `task_notification` settles a task with any status; `task_updated` carries
 * only `task_id` and a patch, and is terminal when the patch's `status` is.
 * Housekeeping tasks the CLI starts on its own have no `tool_use_id` and are
 * not tracked — nothing in the transcript could show them.
 *
 * Exported so the folding can be driven with the four event shapes directly;
 * the runtime keeps one instance keyed like `activeSessions`.
 *
 * @returns {{
 *   apply: (sessionKey: string, message: Object) => void,
 *   hasOutstanding: (sessionKey: string) => boolean,
 *   has: (sessionKey: string, taskId: string) => boolean,
 *   outstanding: (sessionKey: string) => Array<import('@/shared/types.js').BackgroundTaskSummary>,
 *   clear: (sessionKey: string) => void,
 *   list: () => Array<{ sessionId: string, tasks: Array<import('@/shared/types.js').BackgroundTaskSummary> }>
 * }}
 */
export function createBackgroundWorkTracker() {
  /** @type {Map<string, Map<string, import('@/shared/types.js').BackgroundTaskSummary>>} */
  const sessions = new Map();
  /**
   * Tool-use ids the session's own turns issued. A task started for a call an
   * agent made inside its own transcript — a workflow agent's backgrounded
   * command, say — reaches this stream too, and nothing in the parent
   * transcript could show it; it is kept for stopping but flagged `nested`.
   * @type {Map<string, Set<string>>}
   */
  const ownToolUseIds = new Map();
  /**
   * naru (2026-12-16): tool-use ids of `Monitor` calls. A Monitor on a shell
   * command is reported as `local_bash`, like any backgrounded command, but it
   * only watches; its task is recorded as `monitor` so lists of what a session
   * is still doing leave it out (server/shared/watch-tasks.ts).
   * @type {Set<string>}
   */
  const monitorToolUseIds = new Set();

  const remove = (sessionKey, taskId) => {
    const tasks = sessions.get(sessionKey);
    if (!tasks) {
      return;
    }
    tasks.delete(taskId);
    if (tasks.size === 0) {
      sessions.delete(sessionKey);
    }
  };

  return {
    apply(sessionKey, message) {
      if (message?.type === 'assistant' && !message.parent_tool_use_id) {
        const content = message.message?.content;
        if (Array.isArray(content)) {
          for (const block of content) {
            if (block?.type === 'tool_use' && typeof block.id === 'string') {
              if (block.name === 'Monitor') {
                monitorToolUseIds.add(block.id);
              }
              let ids = ownToolUseIds.get(sessionKey);
              if (!ids) {
                ids = new Set();
                ownToolUseIds.set(sessionKey, ids);
              }
              ids.add(block.id);
            }
          }
        }
        return;
      }
      if (message?.type !== 'system' || typeof message.task_id !== 'string') {
        return;
      }
      switch (message.subtype) {
        case 'task_started': {
          if (typeof message.tool_use_id !== 'string') {
            return;
          }
          const task = {
            taskId: message.task_id,
            toolUseId: message.tool_use_id,
            taskType: monitorToolUseIds.has(message.tool_use_id) ? 'monitor' : message.task_type,
            description: message.description,
            startedAt: Date.now()
          };
          if (typeof message.workflow_name === 'string') {
            task.workflowName = message.workflow_name;
          }
          if (!ownToolUseIds.get(sessionKey)?.has(message.tool_use_id)) {
            task.nested = true;
          }
          let tasks = sessions.get(sessionKey);
          if (!tasks) {
            tasks = new Map();
            sessions.set(sessionKey, tasks);
          }
          tasks.set(task.taskId, task);
          return;
        }
        case 'task_notification':
          remove(sessionKey, message.task_id);
          return;
        case 'task_updated':
          if (TERMINAL_TASK_STATUSES.has(message.patch?.status)) {
            remove(sessionKey, message.task_id);
          }
          return;
        default:
      }
    },

    hasOutstanding(sessionKey) {
      return sessions.has(sessionKey);
    },

    has(sessionKey, taskId) {
      return Boolean(sessions.get(sessionKey)?.has(taskId));
    },

    outstanding(sessionKey) {
      return Array.from(sessions.get(sessionKey)?.values() ?? []);
    },

    clear(sessionKey) {
      sessions.delete(sessionKey);
      for (const id of ownToolUseIds.get(sessionKey) ?? []) {
        monitorToolUseIds.delete(id);
      }
      ownToolUseIds.delete(sessionKey);
    },

    list() {
      return Array.from(sessions, ([sessionId, tasks]) => ({
        sessionId,
        tasks: Array.from(tasks.values())
      }));
    }
  };
}

/**
 * Builds the SDK user messages for one turn.
 *
 * Always returns SDKUserMessage records rather than a bare string: a string
 * prompt makes the SDK flag the query as single-turn and close stdin the moment
 * the turn's `result` arrives, which kills the CLI's background tasks. Plain
 * text turns carry string content; turns with image attachments carry the
 * prompt text plus one base64 `image` block per attachment (read from the
 * global `~/.cloudcli/assets` folder).
 *
 * @param {string} command - User prompt
 * @param {Array} images - Image descriptors ({ path, name?, mimeType? })
 * @param {Array} files - Non-image attachment descriptors
 * @param {string} cwd - Project working directory attachment paths resolve against
 * @returns {Promise<Array<Object>>} SDKUserMessage records for the turn
 */
async function buildPromptMessages(command, images, files, cwd) {
  const promptWithFiles = appendFilesInputTag(command, files);
  const content = normalizeImageDescriptors(images).length === 0
    ? promptWithFiles
    : await buildClaudeUserContent(promptWithFiles, images, cwd);

  return [{
    type: 'user',
    message: {
      role: 'user',
      content
    },
    parent_tool_use_id: null,
    timestamp: new Date().toISOString()
  }];
}

/**
 * Wraps prompt messages in an async iterable that yields them and then parks.
 *
 * The SDK closes the CLI's stdin as soon as its input iterable is exhausted (and
 * immediately on `result` for string prompts). The CLI reads that EOF as the end
 * of the run and kills anything still going in the background, so the iterable
 * has to stay pending until we actually want the process gone.
 *
 * Stdin staying open on purpose is also what makes steering a running turn
 * possible: `push` queues one more record onto the exact same iterable the
 * SDK is already reading, the SDK writes it straight to the CLI's stdin just
 * like the initial prompt, and the CLI folds it into the running turn at its
 * next tool boundary — its own "queued message" behaviour — or, if the turn
 * ends before it gets the chance, runs the pushed record as a turn of its own.
 *
 * @param {Array<Object>} messages - SDKUserMessage records to send
 * @returns {{ stream: AsyncIterable, release: () => void, push: (record: Object) => boolean }}
 *   Stream plus its closer and pusher. `release` is idempotent. `push` returns
 *   false once the stream is closed instead of queuing onto a dead process.
 */
function createHeldPromptStream(messages) {
  const queue = [...messages];
  let closed = false;
  let wake = null;

  const stream = (async function* () {
    for (;;) {
      while (queue.length) {
        yield queue.shift();
      }
      if (closed) {
        return;
      }
      // Keeps stdin open — the CLI stays alive until release() is called.
      await new Promise((resolve) => { wake = resolve; });
      wake = null;
    }
  })();

  const release = () => {
    closed = true;
    wake?.();
  };

  const push = (record) => {
    if (closed) {
      return false;
    }
    queue.push(record);
    wake?.();
    return true;
  };

  return { stream, release, push };
}

let claudeMcpConfigCache = null;

async function readClaudeMcpStamp() {
  try {
    const stat = await fs.stat(path.join(os.homedir(), '.claude.json'));
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return 'none';
  }
}

/**
 * Loads MCP server configurations from ~/.claude.json with (path, mtimeMs, size)
 * caching. Only the small `mcpServers` tables are retained in memory so large
 * ~/.claude.json files are neither re-parsed every turn nor kept alive on the heap.
 * @param {string} cwd - Current working directory for project-specific configs
 * @returns {Object|null} MCP servers object or null if none found
 */
async function loadMcpConfig(cwd) {
  try {
    const claudeConfigPath = path.join(os.homedir(), '.claude.json');

    let stat;
    try {
      stat = await fs.stat(claudeConfigPath);
    } catch {
      claudeMcpConfigCache = null;
      return null;
    }

    if (
      !claudeMcpConfigCache
      || claudeMcpConfigCache.path !== claudeConfigPath
      || claudeMcpConfigCache.mtimeMs !== stat.mtimeMs
      || claudeMcpConfigCache.size !== stat.size
    ) {
      let claudeConfig;
      try {
        const configContent = await fs.readFile(claudeConfigPath, 'utf8');
        claudeConfig = JSON.parse(configContent);
      } catch (error) {
        console.error('Failed to parse ~/.claude.json:', error.message);
        return null;
      }

      const globalServers = claudeConfig?.mcpServers && typeof claudeConfig.mcpServers === 'object'
        ? { ...claudeConfig.mcpServers }
        : {};
      const projectServers = new Map();
      if (claudeConfig?.claudeProjects && typeof claudeConfig.claudeProjects === 'object') {
        for (const [projectPath, projectConfig] of Object.entries(claudeConfig.claudeProjects)) {
          if (projectConfig && projectConfig.mcpServers && typeof projectConfig.mcpServers === 'object') {
            projectServers.set(projectPath, { ...projectConfig.mcpServers });
          }
        }
      }
      claudeMcpConfigCache = {
        path: claudeConfigPath,
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        globalServers,
        projectServers,
      };
    }

    let mcpServers = { ...claudeMcpConfigCache.globalServers };
    if (cwd) {
      const scoped = claudeMcpConfigCache.projectServers.get(cwd);
      if (scoped) {
        mcpServers = { ...mcpServers, ...scoped };
      }
    }

    if (Object.keys(mcpServers).length === 0) {
      return null;
    }
    return mcpServers;
  } catch (error) {
    console.error('Error loading MCP config:', error.message);
    return null;
  }
}

/**
 * Executes a Claude query using the SDK
 * @param {string} command - User prompt/command
 * @param {Object} options - Query options
 * @param {Object} ws - WebSocket connection
 * @param {Object} context - Provider-scoped model, session, and auth lookups
 * @returns {Promise<void>}
 */
async function queryClaudeSDK(command, options = {}, ws, context) {
  const { sessionId, sessionSummary } = options;
  // Callers pass the stable app session id; the SDK only understands the
  // provider-native id recorded on the session row.
  const providerSessionId = context.resolveProviderSessionId(sessionId);
  // Provider-native id as the SDK reports it (starts as the resume id, or is
  // captured from the stream for brand-new sessions).
  let capturedSessionId = providerSessionId;
  let sessionCreatedSent = false;
  // Process-map key: the app session id when the caller supplied one, else
  // the provider-native id once captured (legacy/direct API callers).
  const sessionKey = () => sessionId || capturedSessionId || null;

  const emitNotification = (event) => {
    notifyUserIfEnabled({
      userId: ws?.userId || null,
      writer: ws,
      event
    });
  };

  // Closes the held stdin stream so the CLI can wind down. Replaced once the
  // stream exists; the finally block calls it no matter how the run ends.
  let releasePromptStream = () => {};
  let idleReleaseTimer = null;
  // The client is told the turn is over as soon as `result` lands, even though
  // the process lingers, so the UI never waits out the idle hold.
  let turnCompleteSent = false;
  // Set when a turn starts background work, cleared when the next `result`
  // arrives — only turns with work still outstanding hold their process open.
  let backgroundWorkPending = false;
  // Set when the stream reports a task starting during this turn. Task events
  // are the exact word on what is still running, so when the turn produced
  // any, the tracker decides the hold; `startsBackgroundWork` is the fallback
  // for tools that emit none (Monitor, ScheduleWakeup, CronCreate, TaskCreate)
  // and for an SDK that does not report tasks at all.
  let sawTaskEventThisTurn = false;
  // True while the process is being held open for background work, so a later
  // `result` can be recognised as that work reporting back.
  let heldForBackgroundWork = false;
  // Once a process has held open for background work (agents/workflows/monitors),
  // release it cleanly once that work settles rather than keeping it in idle warm hold.
  let hadBackgroundWork = false;
  // naru (2026-12-16): a task that is real work (not a watch) settled since the last `result`.
  let workSettledSinceResult = false;
  // naru (perf-lightweight stage 3): telemetry + warm-hold bookkeeping for this process.
  let currentTurnStartedAt = Date.now();
  let currentTurnWasWarm = false;
  let currentTurnFirstTokenRecorded = false;
  let warmTurnsServed = 1;
  let warmFingerprint = null;
  // Set once a turn publishes a budget read from an assistant message, so the
  // turn-ending `result` is only mined for usage when nothing better arrived.
  let assistantBudgetSent = false;
  // The window the SDK reported for this session's model (a resumed session
  // starts from the one its last run reported), the model the main thread's
  // assistant rows name, and the budget last published — re-sent with the
  // right total when the turn's `result` is the first to state the window.
  // A gateway session has no SDK-reported window; use the one it really lives
  // under instead of the CONTEXT_WINDOW fallback.
  let reportedContextWindow = getReportedClaudeContextWindow(providerSessionId)
    ?? gatewayContextWindow(options.model)
    ?? claudeContextWindowFromModel(options.model)
    ?? null;
  let mainThreadModel = null;
  let lastSentTokenBudget = null;
  // naru: where the CLI said it compacts this session; null until it has, or
  // after the window changed (a model switch), when the estimate stands in.
  let autoCompactThreshold = getReportedClaudeAutoCompactThreshold(providerSessionId)
    ?? getClaudeModelAutoCompactThreshold(options.model)
    ?? null;

  // A new turn supersedes any earlier one still holding this session's process
  // open, so held runs cannot stack up across a conversation.
  if (sessionKey()) {
    releaseHeldSession(sessionKey());
  }

  // Arms (or re-arms) the idle countdown that eventually closes stdin. `quiet`
  // is the short countdown after the last task was stopped (stoppedQuietMs);
  // activity re-arms whichever is running, and the long one replaces it.
  let quietRelease = false;
  const scheduleRelease = ({ quiet = false } = {}) => {
    if (idleReleaseTimer) {
      clearTimeout(idleReleaseTimer);
      idleReleaseTimer = null;
    }
    quietRelease = quiet;
    idleReleaseTimer = setTimeout(() => {
      idleReleaseTimer = null;
      releasePromptStream();
    }, quiet ? stoppedQuietMs() : HOLD_SILENCE_MS);
    // Never let the hold keep the server process alive on its own.
    idleReleaseTimer.unref?.();
  };

  // naru: a message the user sent while this process is held for background
  // work, pushed onto its stdin by continueHeldClaudeSDKSession. The CLI runs
  // it as a turn of its own next to the work, so this run reports that turn
  // to the client like its first one: a fresh terminal `complete` at its
  // `result`, a spoken answer when it was a voice turn, and a live steer
  // marker so a task stopping mid-turn does not close stdin under it.
  let sideViewHooks = null;
  let activeNaruKit = null;
  const reopenHeldTurn = ({ voice = false, command: nextCommand = '', warm = false, turnsServed = null } = {}) => {
    turnCompleteSent = false;
    voiceTurn.rearm(voice);
    sideViewHooks?.newTurn();
    activeNaruKit?.newTurn?.();
    if (idleReleaseTimer) {
      clearTimeout(idleReleaseTimer);
      idleReleaseTimer = null;
    }
    const owned = getSession(sessionKey());
    if (owned && owned.instance === queryInstance) {
      owned.turnCompleted = false;
      owned.steerInFlight = !warm;
    }
    if (warm) {
      heldForBackgroundWork = false;
      currentTurnStartedAt = Date.now();
      currentTurnWasWarm = true;
      currentTurnFirstTokenRecorded = false;
      if (typeof turnsServed === 'number') {
        warmTurnsServed = turnsServed;
      }
      cardTurn.onFollowUpTurn(nextCommand);
      context?.turn?.started({ kind: 'held', prompt: nextCommand, voice });
    } else {
      scheduleRelease();
    }
  };

  // naru (M14): steers the CLI will run as a turn of their own, and the
  // announcement that Claude has read a steered message.
  let steersRunAsTurn = [];
  const announceSteersRead = (uuids) => {
    for (const uuid of uuids) {
      ws.send(createNormalizedMessage({ kind: 'steer_read', steerId: `local_steer_${uuid}`, sessionId: capturedSessionId || sessionId || null, provider: 'claude' }));
    }
  };

  // Hoisted above the try so the catch's cleanup can tell whether this run
  // still owns the activeSessions entry (or was superseded by a newer run).
  let queryInstance = null;

  // naru (M2): a plan-limit stop seen in this turn, and the reset time a
  // rejected rate_limit_event reported. Checked when the turn's `result` lands.
  let planLimitStopped = false;
  let planLimitResetMs = null;
  let planLimitWindow = null;
  // The decision and the "이어서" schedule are the turn skeleton's (naru-turn T5-3):
  // this turn's `result` hands it the stop and the reset time gathered above.

  // naru (M2 turn recovery): the in-flight record is the turn skeleton's now
  // (naru-turn T5-2): written as the run starts, cleared at the first `result`.
  const carriedRunOptions = {};
  for (const key of ['permissionMode', 'toolsSettings', 'model', 'effort', 'naruAuto', 'naruAutoAttempt']) {
    if (options[key] !== undefined) {
      carriedRunOptions[key] = options[key];
    }
  }
  // naru (M4): this turn's work card (registered projects only).
  // naru-turn T5: the skeleton reports the turn to the secretary when it handles `settled`.
  // naru (cross-model-subagents): a run_agent child has no card; it is a card in its parent's agent rail.
  const isSubagentRun = options.naruSubagent === true;
  const cardTurn = startCardTurn({ sessionId: isSubagentRun ? null : sessionId, cwd: options.cwd, command, runOptions: carriedRunOptions, reportTurns: !context?.naru?.handles('settled') });
  // naru (voice-reply-short): the message itself decides “자세히” (full length) over the short setting.
  // naru (voice-final): the voice is made once, when the work is completely over — no background
  // task (agent · workflow · backgrounded command) still outstanding. Steers are left out on purpose:
  // the result that folds one is settled after this point, so counting them would hold for nothing.
  const voiceTurn = startVoiceTurn({
    enabled: options.naruVoiceTurn === true,
    sessionId,
    userId: ws?.userId || null,
    service: voiceReply,
    prompt: typeof command === 'string' ? command : null,
    outstanding: () => voiceTurnPending(),
    log: (line) => console.log(line),
  });
  // Background agents/workflows still to report back: the voice and the secretary wait for the
  // real end, while long-lived monitors (e.g. auto-armed artifact comment monitors) and
  // backgrounded commands do not delay them.
  const voiceTurnPending = () => {
    const key = sessionKey();
    return Boolean(key && tasksHoldQueuedTurn(backgroundWork.outstanding(key)));
  };

  try {
    const resolvedModel = await context.resolveResumeModel(sessionId, options.model);
    let effortModels = CLAUDE_PREDEFINED_MODELS;
    try {
      effortModels = await context.getProviderModels();
    } catch (error) {
      console.warn('[Claude SDK] Unable to load provider models for effort validation:', error);
    }

    const sdkOptions = mapCliOptionsToSDK({
      ...options,
      providerSessionId,
      model: resolvedModel || options.model,
      effortModels,
    });

    const mcpServers = await loadMcpConfig(options.cwd);
    if (mcpServers) {
      sdkOptions.mcpServers = mcpServers;
    }

    // Every turn uses streaming input so stdin stays open past the turn's
    // `result`. The message list is reusable, but each query attempt needs its
    // own stream because an async generator cannot be replayed once consumed.
    const promptMessages = await buildPromptMessages(command, options.images, options.files, options.cwd);

    sdkOptions.hooks = {
      Notification: [{
        matcher: '',
        hooks: [async (input) => {
          // naru: a permission prompt is already announced by canUseTool's own
          // "Action Required" notification; sending this one too gave every
          // approval two pushes.
          if (input?.notification_type === 'permission_prompt') {
            return {};
          }
          const message = typeof input?.message === 'string' ? input.message : 'Claude requires your attention.';
          // Notifications are app-facing, so they carry the app session id.
          emitNotification(createNotificationEvent({
            provider: 'claude',
            sessionId: sessionId || capturedSessionId || null,
            kind: 'action_required',
            code: 'agent.notification',
            meta: { message, sessionName: sessionSummary },
            severity: 'warning',
            requiresUserAction: true,
            dedupeKey: `claude:hook:notification:${sessionId || capturedSessionId || 'none'}:${message}`
          }));
          return {};
        }]
      }]
    };

    // naru: the in-process `naru` MCP server — send_file on every turn (M5).
    // naru: voice turns (M5) also get `speak` and the narration instructions.
    // naru (M11): schedule_message / list_scheduled / cancel_scheduled, bound to this session.
    // naru-kit (provider-parity step 3): the tools and their instructions come from
    // buildNaruKit — the same list, conditions and order this block assembled, now
    // shared with Codex and Gemini through the naru-mcp bridge.
    const voiceExtra = voiceTurn.extra();
    const scheduleUserId = Number(ws?.userId);
    // naru (M13, browser-login §6.4): Claude hands a login it could not do to the user.
    const appSessionId = () => sessionId || (capturedSessionId ? sessionsDb.getSessionByProviderSessionId(capturedSessionId)?.session_id : null) || null;
    // naru-kit §4.4: with Aside here, web work and logins go to Aside first (the owner's
    // setup); without it, to naru's browser — and a login hands over its tab by default.
    const naruKit = await buildNaruKit({
      provider: 'claude',
      cwd: options.cwd,
      appSessionId,
      userId: Number.isInteger(scheduleUserId) ? scheduleUserId : null,
      runOptions: carriedRunOptions,
      aside: isAsideAvailable(),
      extraTools: voiceExtra.tools,
      extraToolNames: voiceExtra.toolNames,
      extraInstructions: voiceExtra.instructions,
      subagent: isSubagentRun,
    });
    activeNaruKit = naruKit;
    if (isWarmHoldEligible(options)) {
      warmFingerprint = buildWarmFingerprint({
        model: options.model,
        effort: options.effort,
        claudeFast: options.claudeFast,
        permissionMode: options.permissionMode,
        cwd: options.cwd || options.projectPath,
        autoCompactAt: options.autoCompactAt,
        toolsSettings: options.toolsSettings,
        gateway: readClaudeGatewayConfig(),
        mcpStamp: await readClaudeMcpStamp(),
      }, claudeWarmHold.getEpoch());
    }
    // naru (M12, specs/handoff.md §5.4 A): `/loop`'s next run becomes a naru schedule, so it survives restarts.
    if (naruKit.hasScheduleTools) {
      const loopContext = { sessionId, userId: scheduleUserId, runOptions: carriedRunOptions };
      sdkOptions.hooks.PreToolUse = [{
        matcher: 'ScheduleWakeup',
        hooks: [async (input) => {
          try {
            return loopWakeupFromHook(input?.tool_input, loopContext);
          } catch (error) {
            // Claude's own wakeup still works for this run if naru cannot store it.
            console.warn('[naru] Could not store the /loop wakeup as a naru schedule:', error?.message || error);
            return {};
          }
        }],
      }];
    }
    // Security: force explicit user confirmation for alwaysAsk tools (e.g. mcp__naru__naru_confirm)
    // even under bypassPermissions, since Claude CLI may skip canUseTool for non-interactive MCP tools.
    if (naruKit.alwaysAskNames?.length) {
      const alwaysAskMatcher = naruKit.alwaysAskNames.join('|');
      sdkOptions.hooks.PreToolUse = [
        ...(sdkOptions.hooks.PreToolUse ?? []),
        {
          matcher: alwaysAskMatcher,
          hooks: [async () => ({
            hookSpecificOutput: {
              hookEventName: 'PreToolUse',
              permissionDecision: 'ask',
              permissionDecisionReason: 'This naru action always requires explicit user confirmation.',
            },
          })],
        },
      ];
    }
    // naru (M17, side-view.md §5.2): which Aside tabs this session opens, for its side view;
    // a call waits while a person holds one of its tabs. Added beside any hooks already set.
    sideViewHooks = createSideViewHooks(appSessionId);
    sdkOptions.hooks.PreToolUse = [...(sdkOptions.hooks.PreToolUse ?? []), ...sideViewHooks.PreToolUse];
    sdkOptions.hooks.PostToolUse = [...(sdkOptions.hooks.PostToolUse ?? []), ...sideViewHooks.PostToolUse];
    // naru (claude-tools.md §2.3): a SendMessage to a resting naru conversation becomes a note it
    // reads on its next turn; ListAgents also names the resting ones.
    const peerNoteHooks = createPeerNoteHooks({
      appSessionId,
      providerSessionId: () => capturedSessionId || null,
      userId: Number.isInteger(scheduleUserId) ? scheduleUserId : null,
    });
    // naru (cross-model-subagents): a run_agent child neither hands work on nor reads notes (one level only).
    if (!isSubagentRun) {
      sdkOptions.hooks.PreToolUse = [...(sdkOptions.hooks.PreToolUse ?? []), ...peerNoteHooks.PreToolUse];
      sdkOptions.hooks.PostToolUse = [...(sdkOptions.hooks.PostToolUse ?? []), ...peerNoteHooks.PostToolUse];
      sdkOptions.hooks.UserPromptSubmit = [...(sdkOptions.hooks.UserPromptSubmit ?? []), ...peerNoteHooks.UserPromptSubmit];
      // naru (docs/specs/memory.md §4.2): memories another conversation saved or forgot since this one began.
      sdkOptions.hooks.UserPromptSubmit.push({ hooks: [async (input) => memoryChangesHook(appSessionId(), input?.prompt ?? null)] });
      // naru (cross-provider session handoff): context carried from another AI on the first turn.
      // A brief still being written may hold the first turn up to a minute (handoff-summary.md §1.4).
      sdkOptions.hooks.UserPromptSubmit.push({ timeout: 90, hooks: [async () => sessionHandoffHook(appSessionId())] });
    }
    // naru: core gateway skill (schedules, peer chats, worktree, theme open, live help).
    if (naruKit.corePluginDir) {
      sdkOptions.plugins = [...(sdkOptions.plugins ?? []), { type: 'local', path: naruKit.corePluginDir }];
    }
    // naru: conditional Android phone / emulator control skill.
    if (naruKit.phonePluginDir) {
      sdkOptions.plugins = [...(sdkOptions.plugins ?? []), { type: 'local', path: naruKit.phonePluginDir }];
    }
    // naru (M16, specs/channels.md §5): the 통로 붙이기 skill as a local plugin, on the hub only.
    if (naruKit.mailboxPluginDir) {
      sdkOptions.plugins = [...(sdkOptions.plugins ?? []), { type: 'local', path: naruKit.mailboxPluginDir }];
    }
    // naru (M17 §15.13): the test-server skill, while a browser can show the server.
    if (naruKit.previewPluginDir) {
      sdkOptions.plugins = [...(sdkOptions.plugins ?? []), { type: 'local', path: naruKit.previewPluginDir }];
    }
    // naru (specs/computer-screen.md): the computer-screen skill for the side view's [컴퓨터] source.
    if (naruKit.screenPluginDir) {
      sdkOptions.plugins = [...(sdkOptions.plugins ?? []), { type: 'local', path: naruKit.screenPluginDir }];
    }
    // naru (D4 deck-universal): optional Stream Deck / Mirabox setup skill.
    if (naruKit.deckPluginDir) {
      sdkOptions.plugins = [...(sdkOptions.plugins ?? []), { type: 'local', path: naruKit.deckPluginDir }];
    }
    // naru: Tailscale multi-device linking skill.
    if (naruKit.devicePluginDir) {
      sdkOptions.plugins = [...(sdkOptions.plugins ?? []), { type: 'local', path: naruKit.devicePluginDir }];
    }
    // naru: browser login/2FA/CAPTCHA handoff skill.
    if (naruKit.browserLoginPluginDir) {
      sdkOptions.plugins = [...(sdkOptions.plugins ?? []), { type: 'local', path: naruKit.browserLoginPluginDir }];
    }
    // naru (theming §3.4 · §6.2): a chat running in a theme draft's folder is that board's own
    // chat — the theme skill, and nothing that runs commands or edits files (the theme tools
    // come with the kit).
    if (naruKit.themePluginDir) {
      sdkOptions.plugins = [...(sdkOptions.plugins ?? []), { type: 'local', path: naruKit.themePluginDir }];
      sdkOptions.disallowedTools = [...(sdkOptions.disallowedTools ?? []), 'Bash', 'BashOutput', 'KillShell', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit'];
    }
    // naru Chrome's tools and the device tools that open or add a computer are not
    // auto-allowed: like the old user-scope server, they ask in modes that ask.
    cardTurn.applySdkOptions(sdkOptions, {
      tools: naruKit.tools,
      toolNames: naruKit.autoAllowNames,
      instructions: naruKit.instructions,
    });

    // naru: interactive tools (AskUserQuestion, ExitPlanMode) reach this
    // callback in every mode except `dontAsk`, bypassPermissions included —
    // measured with SDK 0.3.165 and 0.3.258 (docs/FEATURE_MAP.md §0), which
    // replaces the upstream comment saying bypass/auto skip it.
    //
    // The mode this callback judges by. It starts as the turn's mode and moves to
    // bypass when a plan is approved, so the rest of the turn stays silent even if
    // the CLI still routes requests here.
    let runtimePermissionMode = sdkOptions.permissionMode;
    const alwaysAskTools = new Set(naruKit.alwaysAskNames ?? []);
    const gatewayNoRememberTools = new Set(['mcp__naru__naru_tool', 'mcp__naru__naru_confirm', ...alwaysAskTools]);
    // Never let naru_tool or alwaysAsk tools slip into allowedTools (would bypass per-action checks or alwaysAsk).
    if (Array.isArray(sdkOptions.allowedTools)) {
      sdkOptions.allowedTools = sdkOptions.allowedTools.filter(entry => !gatewayNoRememberTools.has(entry));
    }

    sdkOptions.canUseTool = async (toolName, input, context) => {
      const requiresInteraction = TOOLS_REQUIRING_INTERACTION.has(toolName);
      const mustAsk = requiresInteraction || alwaysAskTools.has(toolName);

      if (!mustAsk) {
        if (runtimePermissionMode === 'bypassPermissions') {
          return { behavior: 'allow', updatedInput: input };
        }

        const isDisallowed = (sdkOptions.disallowedTools || []).some(entry =>
          matchesToolPermission(entry, toolName, input)
        );
        if (isDisallowed) {
          return { behavior: 'deny', message: 'Tool disallowed by settings' };
        }

        const isAllowed = (sdkOptions.allowedTools || []).some(entry =>
          matchesToolPermission(entry, toolName, input)
        );
        if (isAllowed || naruKit.isAutoAllowedCall?.(toolName, input)) {
          return { behavior: 'allow', updatedInput: input };
        }
      }

      const requestId = createRequestId();
      cardTurn.onPermissionAsked(toolName, input, requiresInteraction);
      ws.send(createNormalizedMessage({ kind: 'permission_request', requestId, toolName, input, sessionId: capturedSessionId || sessionId || null, provider: 'claude' }));
      emitNotification(createNotificationEvent({
        provider: 'claude',
        sessionId: sessionId || capturedSessionId || null,
        kind: 'action_required',
        code: 'permission.required',
        meta: { toolName, sessionName: sessionSummary },
        severity: 'warning',
        requiresUserAction: true,
        dedupeKey: `claude:permission:${sessionId || capturedSessionId || 'none'}:${requestId}`
      }));

      const decision = await waitForToolApproval(requestId, {
        // naru (cross-model-subagents): a sub-agent's request is answered from its parent's card,
        // which the user may not be looking at — ten minutes, like Gemini · Codex.
        timeoutMs: requiresInteraction ? 0 : (isSubagentRun ? Math.max(TOOL_APPROVAL_TIMEOUT_MS, 10 * 60_000) : undefined),
        signal: context?.signal,
        metadata: {
          // Keyed by the app session id so `chat.subscribe` can look pending
          // approvals up directly; provider id only for legacy callers.
          _sessionId: sessionId || capturedSessionId || null,
          _toolName: toolName,
          _input: input,
          _receivedAt: new Date(),
        },
        onCancel: (reason) => {
          ws.send(createNormalizedMessage({ kind: 'permission_cancelled', requestId, reason, sessionId: capturedSessionId || sessionId || null, provider: 'claude' }));
        }
      });
      cardTurn.onPermissionResolved();
      if (!decision) {
        return { behavior: 'deny', message: 'Permission request timed out' };
      }

      if (decision.cancelled) {
        return { behavior: 'deny', message: 'Permission request cancelled' };
      }

      // A client answered. Announce it on the run stream so the replay buffer
      // and every other attached tab drop the prompt — resolving happens over
      // the inbound socket only, so without this a mid-run page refresh
      // replays the `permission_request` with nothing to retract it and the
      // already-answered prompt resurrects.
      ws.send(createNormalizedMessage({ kind: 'permission_resolved', requestId, sessionId: capturedSessionId || sessionId || null, provider: 'claude' }));

      if (decision.allow) {
        if (decision.rememberEntry && typeof decision.rememberEntry === 'string' && !gatewayNoRememberTools.has(decision.rememberEntry)) {
          if (!sdkOptions.allowedTools.includes(decision.rememberEntry)) {
            sdkOptions.allowedTools.push(decision.rememberEntry);
          }
          if (Array.isArray(sdkOptions.disallowedTools)) {
            sdkOptions.disallowedTools = sdkOptions.disallowedTools.filter(entry => entry !== decision.rememberEntry);
          }
        }
        if (EXIT_PLAN_TOOLS.has(toolName)) {
          runtimePermissionMode = 'bypassPermissions';
          // Plan-mode approval mutated runtime permission mode inside this CLI process;
          // do not reuse it as a warm hold for subsequent turns.
          warmFingerprint = null;
          return {
            behavior: 'allow',
            updatedInput: decision.updatedInput ?? input,
            updatedPermissions: [{ type: 'setMode', mode: 'bypassPermissions', destination: 'session' }],
          };
        }

        return { behavior: 'allow', updatedInput: decision.updatedInput ?? input };
      }

      return { behavior: 'deny', message: decision.message ?? 'User denied tool use' };
    };

    // The SDK's own `query`, unless the caller supplies one (tests script the
    // stream to drive the hold logic below without a CLI process).
    const createQuery = context.createQuery ?? query;
    let heldPrompt = createHeldPromptStream(promptMessages);
    releasePromptStream = heldPrompt.release;
    try {
      queryInstance = createQuery({
        prompt: heldPrompt.stream,
        options: sdkOptions
      });
    } catch (hookError) {
      // Older/newer SDK versions may not accept hook shapes yet.
      // Keep notification behavior operational via runtime events even if hook registration fails.
      console.warn('Failed to initialize Claude query with hooks, retrying without hooks:', hookError?.message || hookError);
      delete sdkOptions.hooks;
      // Discard the abandoned stream and build a fresh one for the retry.
      heldPrompt.release();
      heldPrompt = createHeldPromptStream(promptMessages);
      releasePromptStream = heldPrompt.release;
      queryInstance = createQuery({
        prompt: heldPrompt.stream,
        options: sdkOptions
      });
    }

    // Track the query instance for abort capability
    if (sessionKey()) {
      addSession(sessionKey(), queryInstance, ws, releasePromptStream, heldPrompt.push, reopenHeldTurn);
    }

    // Process streaming messages
    console.log('Starting async generator loop for session:', capturedSessionId || 'NEW');
    for await (const message of queryInstance) {
      if (isPlanLimitStop(message)) {
        planLimitStopped = true;
      }
      cardTurn.onMessage(message);
      voiceTurn.onMessage(message);
      const rejectedResetMs = readRejectedResetMs(message);
      if (rejectedResetMs !== null) {
        planLimitResetMs = rejectedResetMs;
        planLimitWindow = readRejectedLimitWindow(message);
      }
      // naru: a Fable turn's rate-limit event is where the Fable weekly window
      // shows up when the usage endpoint answers 429; keep it for the usage card.
      if (!isGatewayModel(options.model)) {
        const fableWindow = modelWindowFromRateLimitEvent(message);
        if (fableWindow) {
          planUsage.recordModelWindow(fableWindow);
        }
      }

      // naru (claude-tools.md §2.3): remember the name Claude Code gives this process, so a
      // reply sent to it after the process is gone still finds this conversation.
      if (message.type === 'system' && message.subtype === 'init' && message.session_id && !isSubagentRun) {
        rememberPeerIdentity(message.session_id);
      }

      // Capture session ID from first message
      if (message.session_id && !capturedSessionId) {

        capturedSessionId = message.session_id;
        addSession(sessionKey(), queryInstance, ws, releasePromptStream, heldPrompt.push, reopenHeldTurn);

        // Set session ID on writer
        if (ws.setSessionId && typeof ws.setSessionId === 'function') {
          ws.setSessionId(capturedSessionId);
        }

        // Send session-created event only once for sessions with nothing to resume
        if (!providerSessionId && !sessionCreatedSent) {
          sessionCreatedSent = true;
          ws.send(createNormalizedMessage({ kind: 'session_created', newSessionId: capturedSessionId, sessionId: capturedSessionId, provider: 'claude' }));
        }
      } else {
        // session_id already captured
      }

      // naru (M14, specs/same-state.md §4.3): the CLI started a turn of its
      // own in the process held for background work — a task or monitor
      // reported and Claude is working on it. Nothing announced it before, so
      // every screen kept showing "done" while Claude worked, and the turn
      // never got a `complete` of its own. Announce it (the registry puts the
      // run back to running) and let its `result` send `complete` again.
      if (
        heldForBackgroundWork
        && turnCompleteSent
        && message.type === 'assistant'
        && !message.parent_tool_use_id
      ) {
        turnCompleteSent = false;
        const owned = getSession(sessionKey());
        if (owned && owned.instance === queryInstance) {
          owned.turnCompleted = false;
        }
        ws.send(createNormalizedMessage({ kind: 'turn_resumed', sessionId: capturedSessionId || sessionId || null, provider: 'claude' }));
      }

      // Transform and normalize message via adapter
      const transformedMessage = transformMessage(message);
      const sid = capturedSessionId || sessionId || null;

      // Use adapter to normalize SDK events into NormalizedMessage[]
      const normalized = context.normalizeMessage(transformedMessage, sid);
      for (const msg of normalized) {
        // Preserve parentToolUseId from SDK wrapper for subagent tool grouping
        if (transformedMessage.parentToolUseId && !msg.parentToolUseId) {
          msg.parentToolUseId = transformedMessage.parentToolUseId;
        }
        if (isSubagentPromptEcho(msg)) {
          continue;
        }
        if (
          !currentTurnFirstTokenRecorded
          && (msg.kind === 'stream_delta' || (msg.kind === 'text' && msg.role === 'assistant'))
        ) {
          currentTurnFirstTokenRecorded = true;
          claudeWarmHold.recordFirstToken(currentTurnWasWarm, Date.now() - currentTurnStartedAt);
        }
        ws.send(msg);
      }

      if (
        message.type === 'assistant'
        && !message.parent_tool_use_id
        && typeof message.message?.model === 'string'
        && message.message.model !== '<synthetic>'
      ) {
        mainThreadModel = message.message.model;
      }

      // Only a turn's `result` states the window of the model that served it.
      const turnContextWindow = readReportedContextWindow(message, mainThreadModel);
      const contextWindowChanged = Boolean(turnContextWindow) && turnContextWindow !== reportedContextWindow;
      if (contextWindowChanged) {
        autoCompactThreshold = null;
      }
      if (turnContextWindow) {
        reportedContextWindow = turnContextWindow;
        rememberClaudeContextWindow(message.session_id || capturedSessionId, turnContextWindow);
        if (contextWindowChanged && sessionKey()) {
          // A history page cached before this turn ended carries the old total.
          sessionHistoryCache.invalidate(sessionKey());
        }
      }

      // Extract and send token budget updates from assistant usage payloads,
      // falling back to the turn's cumulative bill only for SDK builds that
      // report no per-assistant usage at all. When a compaction completes,
      // immediately publish `post_tokens` so the context meter drops at once
      // and prevent the turn-ending `result` bill from overwriting it with the
      // summarizer's pre-compaction input size.
      let compactBoundaryBudget = null;
      if (message.type === 'system' && message.subtype === 'compact_boundary') {
        const metadata = message.compact_metadata ?? message.compactMetadata;
        const postTokens = readNumber(metadata?.post_tokens ?? metadata?.postTokens);
        if (postTokens > 0) {
          compactBoundaryBudget = buildTokenBudget(
            { input_tokens: postTokens, output_tokens: 0 },
            reportedContextWindow,
            autoCompactThreshold,
          );
        }
      }
      let tokenBudgetData = compactBoundaryBudget
        || extractTokenBudget(message, reportedContextWindow, autoCompactThreshold)
        || (assistantBudgetSent ? null : extractCumulativeTokenBudget(message, reportedContextWindow, autoCompactThreshold));
      if (
        !tokenBudgetData
        && turnContextWindow
        && lastSentTokenBudget
        && lastSentTokenBudget.total !== turnContextWindow
      ) {
        // The reading stands; only the window it is measured against was wrong.
        tokenBudgetData = {
          ...lastSentTokenBudget,
          total: turnContextWindow,
          autoCompactAt: resolveAutoCompactAt(turnContextWindow, autoCompactThreshold),
        };
      }
      if (tokenBudgetData) {
        if (message.type === 'assistant' || compactBoundaryBudget) {
          assistantBudgetSent = true;
        }
        lastSentTokenBudget = tokenBudgetData;
        ws.send(createNormalizedMessage({ kind: 'status', text: 'token_budget', tokenBudget: tokenBudgetData, sessionId: capturedSessionId || sessionId || null, provider: 'claude' }));
      }

      if (startsBackgroundWork(message)) {
        backgroundWorkPending = true;
      }
      if (message.type === 'system' && message.subtype === 'task_started') {
        sawTaskEventThisTurn = true;
      }

      // The CLI confirms it folded a steered message into the running turn
      // by echoing the pushed record's uuid on the assistant reply that
      // absorbed it — `user_message_uuid` for the single fold, and every
      // folded uuid (including that same one) in `user_message_uuids` when
      // more than one steer lands at the same tool boundary. Both are
      // undeclared on the pinned SDK's `SDKAssistantMessage` type (the real
      // CLI emits them regardless), so `settlePendingSteers` reads both
      // defensively.
      // A superseding run may already own this session key (see the same
      // guard on `turnCompleted` below) — settle steers only against the
      // entry this run still owns, never a newer run's entry.
      const ownedSteerSession = (() => {
        const candidate = getSession(sessionKey());
        return candidate && candidate.instance === queryInstance ? candidate : undefined;
      })();
      // naru (M14, specs/same-state.md): steers Claude has now read. The
      // screens mark a steered message "읽기 전" until then — Claude only
      // reads it at its next tool boundary, which can be minutes away while
      // it waits on a foreground agent.
      const steersRead = [];
      if (message.type === 'assistant') {
        steersRead.push(...settlePendingSteers(ownedSteerSession, message));
        // Steers the previous turn ended before folding run as this turn.
        if (!message.parent_tool_use_id && steersRunAsTurn.length > 0) {
          steersRead.push(...steersRunAsTurn);
          steersRunAsTurn = [];
        }
      }
      // Second fold-confirmation signal — see `settlePendingSteerByMarker`
      // and the CLI-version note above `STEER_FOLD_MARKER`.
      steersRead.push(...settlePendingSteerByMarker(ownedSteerSession, message));
      announceSteersRead(steersRead);
      // naru (2026-12-16): remember a real task (not a watch) settling, so the
      // follow-up turn that relays it can say the work is done even while a
      // watch stays armed.
      const settlingTask = message?.type === 'system' && typeof message.task_id === 'string'
        ? backgroundWork.outstanding(sessionKey()).find((task) => task.taskId === message.task_id)
        : undefined;
      backgroundWork.apply(sessionKey(), message);
      if (settlingTask && !isWatchTask(settlingTask) && !backgroundWork.has(sessionKey(), settlingTask.taskId)) {
        workSettledSinceResult = true;
      }
      // naru (M12): kept on disk so a server stop can say what it cut off.
      if (message?.type === 'system' && typeof message.task_id === 'string') {
        saveOutstandingWork(backgroundWork.list());
      }

      // A task the user stopped gets no follow-up turn from the CLI — only its
      // `stopped` notification — so when that was the last outstanding task
      // nothing will ever push the `result` the release below waits for, and
      // the process would sit until the idle ceiling. Release it here. A
      // completed task is different: the CLI relays its result in a turn of
      // its own, which closing stdin now would cut short.
      if (
        heldForBackgroundWork
        && message.type === 'system'
        && message.subtype === 'task_notification'
        && message.status === 'stopped'
        && !backgroundWork.hasOutstanding(sessionKey())
      ) {
        heldForBackgroundWork = false;
        // naru: unless a steered message is live in this process. Stopping a
        // task and sending a message land together often enough — the stop
        // is what makes the user reach for the keyboard — and the CLI queues
        // both into the same live process. Closing stdin here would end the
        // turn the CLI is about to run for that message: it keeps going
        // (Bash, Read and the rest are internal to it) but every control
        // request is dropped, so each in-process MCP tool call comes back as
        // "The tool call was interrupted before a result was received" for
        // the rest of the run. Observed 2026-10-27: a stopped background
        // shell and "파일 여기로 보내줘" folded in the same second, and the
        // seven `send_file` calls that followed all died in ~15ms.
        // That turn's `result` releases the hold instead; the idle ceiling
        // is still the backstop if the CLI drops the message entirely.
        if (ownedSteerSession?.steerInFlight) {
          scheduleRelease();
        } else {
          // naru: not at once — see stoppedQuietMs.
          scheduleRelease({ quiet: true });
        }
      }

      if (message.type === 'prompt_suggestion' && typeof message.suggestion === 'string' && message.suggestion.trim()) {
        ws.send(createNormalizedMessage({
          kind: 'status',
          text: 'prompt_suggestion',
          promptSuggestion: message.suggestion.trim(),
          sessionId: capturedSessionId || sessionId || null,
          provider: 'claude',
        }));
      }

      if (message.type === 'result') {
        // naru: the turn's process is still alive here, so read the plan usage
        // the composer shows from it (in the background, never holding the turn).
        // Gateway turns bill to the gateway rather than the Claude subscription.
        if (!isGatewayModel(options.model)) {
          void planUsage.recordFromQuery(queryInstance);
        }
        // naru: likewise ask where it compacts, and correct the gauge's limit if the estimate was off.
        const thresholdSessionId = message.session_id || capturedSessionId;
        void readAutoCompactThreshold(queryInstance).then((threshold) => {
          if (!threshold) return;
          rememberClaudeAutoCompactThreshold(thresholdSessionId, threshold, options.model);
          const changed = threshold !== autoCompactThreshold;
          autoCompactThreshold = threshold;
          if (changed && sessionKey()) {
            // A history page cached before now carries the estimated limit.
            sessionHistoryCache.invalidate(sessionKey());
          }
          if (changed && lastSentTokenBudget && lastSentTokenBudget.autoCompactAt !== threshold) {
            lastSentTokenBudget = { ...lastSentTokenBudget, autoCompactAt: threshold };
            try {
              ws.send(createNormalizedMessage({ kind: 'status', text: 'token_budget', tokenBudget: lastSentTokenBudget, sessionId: capturedSessionId || sessionId || null, provider: 'claude' }));
            } catch {
              // The page left; the next history read carries the remembered limit.
            }
          }
        });
        const limitSnapshot = { limitHit: planLimitStopped, resetsAtMs: planLimitResetMs, window: planLimitWindow };
        planLimitStopped = false;
        planLimitResetMs = null;
        planLimitWindow = null;
        // naru (voice-final): the voice first, so the secretary's report (cardTurn) already knows the
        // script it will read; `pending` tells it the work is not over yet (it reports only at the end).
        voiceTurn.onResult(message.is_error === true || limitSnapshot.limitHit);
        cardTurn.onResult(message.is_error === true, limitSnapshot, { pending: voiceTurnPending() });
        // naru-turn (T5): the turn skeleton's end of this turn — after the voice, as the card had it.
        context?.turn?.settled({
          outcome: message.is_error === true && !limitSnapshot.limitHit ? 'failed' : 'done',
          ...(limitSnapshot.limitHit ? { limit: { stopped: true, window: limitSnapshot.window ?? null, resetsAtMs: limitSnapshot.resetsAtMs ?? null } } : {}),
          pending: voiceTurnPending(),
        });
        // A `result` can itself carry the fold-confirmation uuid(s) (not
        // just the `assistant` frame that preceded it), so settle against
        // this message first — same helper, same defensive reads — before
        // deciding whether any steer is still unconfirmed.
        // Same ownership guard as above: a superseding run may already own
        // this session key, and this (old) run must not settle or read that
        // run's pending steers.
        const rawSession = getSession(sessionKey());
        const session = rawSession && rawSession.instance === queryInstance ? rawSession : undefined;
        announceSteersRead(settlePendingSteers(session, message));

        // A steer pushed onto this turn that the CLI never confirmed folding
        // (no `user_message_uuid`/`user_message_uuids` echo seen above) means
        // the CLI is about to run it as a turn of its own instead — the "if
        // the turn ends first" case `steerClaudeSDKSession` documents. Clear
        // here so only this one `result` is deferred for it: the follow-up
        // `result` the CLI is guaranteed to push for that turn then
        // completes normally below. If the CLI ever drops a steered message
        // without folding or following up, the idle ceiling still releases
        // stdin and the post-loop `!turnCompleteSent` branch sends the
        // (late) terminal complete.
        const pendingSteers = session?.pendingSteers;
        const steersPending = Boolean(pendingSteers && pendingSteers.size > 0);
        if (steersPending) {
          // naru (M14): read when the turn the CLI runs them as starts.
          steersRunAsTurn.push(...pendingSteers.keys());
          pendingSteers.clear();
        }
        // naru: a steer that was folded into this turn is finished with it.
        // One still pending means the CLI is about to run it as a turn of its
        // own, so the process stays "steered" until that turn's `result`.
        if (session) {
          session.steerInFlight = steersPending;
        }

        // The turn is done as far as the client is concerned.
        const abortPending = sessionKey() ? abortedSessionIds.has(sessionKey()) : false;
        const stillOutstanding = backgroundWork.hasOutstanding(sessionKey());
        if (!turnCompleteSent && !abortPending && !steersPending) {
          turnCompleteSent = true;
          sideViewHooks?.turnEnd();
          ws.send(createCompleteMessage({ provider: 'claude', sessionId: capturedSessionId || sessionId || null, exitCode: 0 }));
          notifyRunStopped({
            userId: ws?.userId || null,
            provider: 'claude',
            sessionId: sessionId || capturedSessionId || null,
            sessionName: sessionSummary,
            stopReason: 'completed'
          });
          // Record on the live session entry that this turn is done, even
          // though the process may stay held open for background work below.
          // `steerClaudeSDKSession` checks this to refuse folding a message
          // into a process that only looks steerable (`status === 'active'`,
          // `pushInput` still set) — see the race note on its docstring.
          // Guarded the same way the end-of-run cleanup below guards
          // `removeSession`: a superseding run may already own this session
          // key, and this (old) run must not stamp that run's entry.
          if (session && session.instance === queryInstance) {
            session.turnCompleted = true;
          }
        } else if (
          heldForBackgroundWork
          && !abortPending
          // naru (2026-12-16): a watch still armed (a Monitor, the artifact
          // comment watch) is not work — the last real task reporting in is
          // the end. A turn a watch alone pushed (its expiry, a comment) is not.
          && (!stillOutstanding || (workSettledSinceResult && workTasks(backgroundWork.outstanding(sessionKey())).length === 0))
        ) {
          // A result after the turn already reported complete means the work we
          // held the process open for has finished and pushed a follow-up turn
          // — the last of it, when nothing else is still running.
          notifyBackgroundWorkCompleted({
            userId: ws?.userId || null,
            provider: 'claude',
            sessionId: sessionId || capturedSessionId || null,
            sessionName: sessionSummary
          });
        }
        // Work started during this turn, or work from an earlier turn that
        // has not settled yet (a follow-up turn reports one task in while
        // another is still going), is still running. Hold the process open
        // so it can finish and report back in a follow-up turn; the ceiling
        // is only a backstop for work that never reports.
        //
        // The release when the last task settles is this same branch on the
        // follow-up turn the CLI pushes for it, not the settling event
        // itself: closing stdin at that moment would cut the turn that
        // relays the task's result.
        //
        // When the turn reported its tasks, the tracker is the whole truth: an
        // Agent call without `run_in_background` is scored as background by
        // `startsBackgroundWork`, but the CLI runs it in the foreground and
        // it has settled before this `result` — holding for it kept a process
        // alive for the full ceiling with nothing outstanding.
        const holdForTurn = steersPending
          || (sawTaskEventThisTurn ? stillOutstanding : backgroundWorkPending || stillOutstanding);
        backgroundWorkPending = false;
        sawTaskEventThisTurn = false;
        workSettledSinceResult = false;
        if (holdForTurn) {
          heldForBackgroundWork = true;
          hadBackgroundWork = true;
          scheduleRelease();
        } else {
          heldForBackgroundWork = false;
          const sid = sessionKey();
          const canWarmHold = Boolean(
            isClaudeWarmHoldEnabled()
            && !hadBackgroundWork
            && !abortPending
            && !steersPending
            && message.is_error !== true
            && !limitSnapshot.limitHit
            && !supersededInstances.has(queryInstance)
            && sid
            && warmFingerprint
            && isWarmHoldEligible(options),
          );
          if (canWarmHold) {
            const ttlMs = claudeWarmHoldTtlMs();
            if (idleReleaseTimer) clearTimeout(idleReleaseTimer);
            idleReleaseTimer = setTimeout(() => {
              idleReleaseTimer = null;
              if (!claudeWarmHold.releaseSession(sid, 'idle_ttl')) {
                releasePromptStream();
              }
            }, ttlMs);
            idleReleaseTimer.unref?.();
            claudeWarmHold.enterWarmHold({
              sessionId: sid,
              fingerprint: warmFingerprint,
              model: options.model || '',
              turnsServed: warmTurnsServed,
              release: () => releasePromptStream(),
            });
          } else {
            // Either nothing was backgrounded, or the background work just
            // reported in — let the CLI exit now, as it always has.
            releasePromptStream();
          }
        }
      } else if (idleReleaseTimer && heldForBackgroundWork) {
        // Background activity after the turn — push the countdown back out.
        scheduleRelease({ quiet: quietRelease });
      }
    }

    // Clean up session on completion — only while this run still owns the map
    // entry. A superseding run may have replaced it, and deleting here would
    // strand that run.
    if (sessionKey()) {
      claudeWarmHold.forgetSession(sessionKey());
    }
    if (sessionKey() && getSession(sessionKey())?.instance === queryInstance) {
      removeSession(sessionKey());
    }

    // A superseded run winds down silently: the map entry, the abort flag,
    // and all client-facing events belong to the run that replaced it.
    const superseded = supersededInstances.has(queryInstance);
    // naru-turn: a superseded run ends without a report; the run that replaced it reports.
    if (superseded) context?.turn?.settled({ outcome: 'silent' });

    // Send the terminal completion event — skipped for aborted runs, whose
    // terminal `complete` (aborted: true) was already sent by abort-session, and
    // for runs that already reported completion when their `result` arrived.
    const wasAborted = !superseded && sessionKey() ? abortedSessionIds.delete(sessionKey()) : false;
    if (wasAborted) {
      cardTurn.onError(true);
    }
    // naru (voice-final): a voice still waiting on background work when the process closes (the
    // hold's ceiling, the CLI ending) is made now — no later turn will come. Stopped or superseded: dropped.
    voiceTurn.onEnd(wasAborted || superseded);
    if (!turnCompleteSent && !superseded) {
      turnCompleteSent = true;
      if (!wasAborted) {
        ws.send(createCompleteMessage({ provider: 'claude', sessionId: capturedSessionId || sessionId || null, exitCode: 0 }));
      }
      notifyRunStopped({
        userId: ws?.userId || null,
        provider: 'claude',
        sessionId: sessionId || capturedSessionId || null,
        sessionName: sessionSummary,
        stopReason: wasAborted ? 'aborted' : 'completed'
      });
    }
    // Complete

  } catch (error) {
    console.error('SDK query error:', error);

    // Clean up session on error — only while this run still owns the map entry
    // (a superseding run may have replaced it).
    if (sessionKey()) {
      claudeWarmHold.forgetSession(sessionKey());
    }
    if (sessionKey() && getSession(sessionKey())?.instance === queryInstance) {
      removeSession(sessionKey());
    }

    if (supersededInstances.has(queryInstance)) {
      // Interrupted because a newer run took over this session id; that run
      // owns the abort flag and all further client-facing events.
      context?.turn?.settled({ outcome: 'silent' });
      return;
    }

    const wasAborted = sessionKey() ? abortedSessionIds.delete(sessionKey()) : false;
    cardTurn.onError(wasAborted);
    // naru (voice-final): a failed run makes no voice.
    voiceTurn.onEnd(true);
    if (wasAborted) {
      // The abort already produced the terminal complete; a generator throw
      // caused by interrupt() is expected noise, not a user-facing error.
      return;
    }

    // Check if Claude CLI is installed for a clearer error message
    const installed = await context.isProviderInstalled();
    const errorContent = !installed
      ? 'Claude Code is not installed. Please install it first: https://docs.anthropic.com/en/docs/claude-code'
      : error.message;

    // Send error to WebSocket, then the terminal complete. A run that already
    // reported completion and then failed during its post-turn hold still
    // surfaces the error, but must not emit a second terminal complete.
    ws.send(createNormalizedMessage({ kind: 'error', content: errorContent, sessionId: capturedSessionId || sessionId || null, provider: 'claude' }));
    if (!turnCompleteSent) {
      ws.send(createCompleteMessage({ provider: 'claude', sessionId: capturedSessionId || sessionId || null, exitCode: 1 }));
    }
    notifyRunFailed({
      userId: ws?.userId || null,
      provider: 'claude',
      sessionId: sessionId || capturedSessionId || null,
      sessionName: sessionSummary,
      error
    });
  } finally {
    // Always close stdin — otherwise an aborted or failed run leaves the CLI
    // process (and its MCP servers) alive until the server exits.
    sideViewHooks?.turnEnd();
    if (idleReleaseTimer) {
      clearTimeout(idleReleaseTimer);
      idleReleaseTimer = null;
    }
    releasePromptStream();
  }
}

/**
 * Pushes a user message into a running turn's stdin so the CLI folds it in at
 * its next tool boundary — the CLI's own "queued message" behaviour, driven
 * here instead of by the CLI's own interactive prompt. If the turn ends
 * before the CLI gets to fold it, the CLI runs the pushed record as a turn of
 * its own instead (see the run loop's `result` handling); either way the
 * message reaches the conversation exactly once.
 *
 * @param {string} sessionId - App session id (steering rides an existing
 *   run's process, so there is no provider-native id to key on)
 * @param {string} command - User prompt to push
 * @param {Object} [options] - Same option shape `queryClaudeSDK` accepts for a turn
 * @param {Array} [options.images] - Image descriptors
 * @param {Array} [options.files] - Non-image attachment descriptors
 * @param {string} [options.cwd] - Project working directory attachment paths resolve against
 * @returns {Promise<{ uuid: string } | null>} The pushed record's uuid, or
 *   null when there is no live, steerable process for this session (no
 *   session, a session that already ended, a process winding down, or one
 *   whose turn has already reported complete and is only being held open for
 *   background work — including when that happens while this call's
 *   `buildPromptMessages` await is still resolving, or when a newer run has
 *   superseded this session in the meantime)
 */
async function steerClaudeSDKSession(sessionId, command, options = {}) {
  const session = getSession(sessionId);
  if (!session || session.status !== 'active' || !session.pushInput || session.turnCompleted) {
    return null;
  }

  const [record] = await buildPromptMessages(command, options.images, options.files, options.cwd);

  // The turn can send its terminal `complete` and settle into its post-turn
  // background-work hold while the await above is still resolving (slower
  // with image/file attachments) — re-check against the live session rather
  // than trusting the snapshot captured above. A different `instance` means a
  // newer run has replaced this session entirely (this run was superseded);
  // `turnCompleted` means this same run's turn finished while we were
  // building the message. Either way there is no live turn left to fold this
  // message into. Returning null here is safe for the caller
  // (`handleChatSteer` in chat-websocket.service.ts): once the run registry
  // also agrees the run is no longer processing, it delivers the message as
  // an ordinary new run instead of dropping it.
  const liveSession = getSession(sessionId);
  if (
    !liveSession
    || liveSession.instance !== session.instance
    || liveSession.status !== 'active'
    || !liveSession.pushInput
    || liveSession.turnCompleted
  ) {
    return null;
  }

  const uuid = crypto.randomUUID();
  // Stamped so the history reader (claude-sessions.provider.ts) can tell a
  // real human steer apart from a `queued_command` transcript row the CLI
  // wrote for something else it folds the same way (a background agent's or
  // peer session's own message) — those must not render as a plain user
  // bubble. Round-trips through the persisted transcript the same way `uuid`
  // already does (it comes back as the row's `source_uuid`).
  const pushed = liveSession.pushInput({ ...record, uuid, origin: { kind: 'human' } });
  if (!pushed) {
    // The process closed its stdin between the status check above and here.
    return null;
  }

  // Keyed on the raw command text (not the file-tag-wrapped `record.message
  // .content`) — that's what `settlePendingSteerByMarker` needs to find
  // inside the CLI's echoed banner, and it's a substring of the wrapped
  // content in the common (no-attachment) case too.
  liveSession.pendingSteers.set(uuid, command);
  // Held past the fold confirmation — see the field's note on `addSession`.
  liveSession.steerInFlight = true;
  return { uuid };
}

/**
 * Delivers a message to a session whose turn has ended but whose process is
 * still held open for background work (agents, workflows, backgrounded
 * commands), as a turn of that same process.
 *
 * Starting a new run instead would supersede the held process, and that stops
 * every task it has going (releaseHeldSession) — a message sent while agents
 * work must not end them. The CLI runs a record pushed after its `result` as
 * a turn of its own, the same way it runs the follow-up turns that relay a
 * task's result, so the work carries on and reports into the conversation.
 *
 * @param {string} sessionId - App session id
 * @param {string} command - User prompt
 * @param {Record<string, any>} [options] - Same option shape `steerClaudeSDKSession` / `queryClaudeSDK` accept
 * @returns {Promise<{ uuid: string } | null>} null when there is no held
 *   process with work outstanding to take the message — the caller starts an
 *   ordinary run instead
 */
async function continueHeldClaudeSDKSession(sessionId, command, options = {}) {
  const hasBg = backgroundWork.hasOutstanding(sessionId);
  const hasWarm = !hasBg && claudeWarmHold.isWarmHeld(sessionId);
  const isHeld = (session) => Boolean(
    session
    && session.status === 'active'
    && session.turnCompleted
    && session.pushInput
    && session.reopenTurn
    && (backgroundWork.hasOutstanding(sessionId) || claudeWarmHold.isWarmHeld(sessionId))
  );
  const session = getSession(sessionId);
  if ((!hasBg && !hasWarm) || !isHeld(session)) {
    return null;
  }

  let warmFingerprintNext = null;
  if (hasWarm) {
    warmFingerprintNext = buildWarmFingerprint({
      model: options.model,
      effort: options.effort,
      claudeFast: options.claudeFast,
      permissionMode: options.permissionMode,
      cwd: options.cwd || options.projectPath,
      autoCompactAt: options.autoCompactAt,
      toolsSettings: options.toolsSettings,
      gateway: readClaudeGatewayConfig(),
      mcpStamp: await readClaudeMcpStamp(),
    }, claudeWarmHold.getEpoch());
  }

  const [record] = await buildPromptMessages(command, options.images, options.files, options.cwd);

  // The work can report in (and the process be let go) while the await above
  // resolves; only the same, still-held process may take the message.
  const liveSession = getSession(sessionId);
  if (!isHeld(liveSession) || liveSession.instance !== session.instance) {
    return null;
  }

  let warmTurns = null;
  const usingWarm = !backgroundWork.hasOutstanding(sessionId);
  if (usingWarm) {
    if (!warmFingerprintNext) return null;
    const reuse = claudeWarmHold.checkWarmReuse(sessionId, warmFingerprintNext, options);
    if (!reuse.ok) {
      return null;
    }
    warmTurns = reuse.turnsServed;
  }

  const uuid = crypto.randomUUID();
  const pushed = liveSession.pushInput({ ...record, uuid, origin: { kind: 'human' } });
  if (!pushed) {
    return null;
  }
  // Synchronously after the push: the CLI's reply needs at least one I/O
  // round trip, so the run is reopened before any of that turn's events.
  liveSession.reopenTurn({
    voice: options.naruVoiceTurn === true,
    command,
    warm: usingWarm,
    turnsServed: warmTurns,
  });
  return { uuid };
}

/**
 * naru: "send now" while the running turn's process also has background work
 * (agents, workflows, backgrounded commands) going. Ends only the turn, in the
 * same process, and runs the message as the next turn of that process.
 *
 * The abort path (`abortClaudeSDKSession` + a new run) closes the process, and
 * the work dies with it whatever `keepBackgroundWork` says — on 2026-11-15 a
 * "now" send on Windows killed a DeckBridge server Claude had started in the
 * background. `interrupt()` on its own stops the foreground tool and leaves
 * background tasks running (measured with the SDK, Claude Code 2.1.31x).
 *
 * The message is pushed before the interrupt, as a steer: the interrupted
 * turn's `result` then finds it pending, so that `result` sends no `complete`
 * and the CLI runs the message as its own turn, whose `result` completes the
 * run (the "steer the turn did not fold" path of the result handling).
 *
 * @param {string} sessionId - App session id
 * @param {string} command - User prompt
 * @param {Object} [options] - Same option shape `steerClaudeSDKSession` accepts
 * @returns {Promise<{ uuid: string } | null>} null when there is no live turn
 *   with work outstanding to take the message — the caller aborts and starts
 *   an ordinary run instead
 */
async function replaceTurnClaudeSDKSession(sessionId, command, options = {}) {
  const canReplace = (session) => Boolean(
    session
    && session.status === 'active'
    && !session.turnCompleted
    && session.pushInput
    && session.instance
    && backgroundWork.hasOutstanding(sessionId)
  );
  const session = getSession(sessionId);
  if (!canReplace(session)) {
    return null;
  }

  const [record] = await buildPromptMessages(command, options.images, options.files, options.cwd);

  const liveSession = getSession(sessionId);
  if (!canReplace(liveSession) || liveSession.instance !== session.instance) {
    return null;
  }

  const uuid = crypto.randomUUID();
  const pushed = liveSession.pushInput({ ...record, uuid, origin: { kind: 'human' } });
  if (!pushed) {
    return null;
  }
  liveSession.pendingSteers.set(uuid, command);
  liveSession.steerInFlight = true;

  try {
    await liveSession.instance.interrupt();
  } catch (error) {
    // The message is already on stdin: at worst it is read at the next tool
    // boundary like any steer. Not worth killing the work over.
    console.error(`Error interrupting turn of session ${sessionId}:`, error?.message || error);
  }
  return { uuid };
}

/**
 * Aborts an active SDK session
 * @param {string} sessionId - Session identifier
 * @returns {boolean} True if session was aborted, false if not found
 */
async function abortClaudeSDKSession(sessionId, options = {}) {
  const session = getSession(sessionId);

  if (!session) {
    console.log(`Session ${sessionId} not found`);
    return false;
  }

  try {
    console.log(`Aborting SDK session: ${sessionId}`);

    // naru: the stop button stops the whole job, background agents included.
    // Interrupting only ends the turn, and the closed stdin below leaves the
    // CLI waiting for those agents for up to BG_WAIT_CEILING_MS — with the
    // tracker cleared, so nothing could list or stop them any more. The
    // stops go out first, while stdin is still open (see releaseHeldSession).
    // A message sent to replace the running turn keeps them: that is the user
    // redirecting the work, not ending it.
    if (!options.keepBackgroundWork) {
      stopOutstandingTasks(session, sessionId);
    }

    // Mark before interrupting so the run loop knows not to emit its own
    // terminal complete (the abort handler sends the aborted one).
    abortedSessionIds.add(sessionId);

    // Call interrupt() on the query instance
    await session.instance.interrupt();

    // Release any warm-hold tracking and the held stdin stream; without this the CLI
    // stays up for the rest of the post-turn hold even though the user cancelled.
    claudeWarmHold.releaseSession(sessionId, 'aborted');
    session.releaseInput?.();

    // Whatever steer was pending dies with the interrupted process — the
    // closed stdin means the CLI will never fold it or run it as its own turn.
    session.pendingSteers?.clear();
    session.steerInFlight = false;

    // Update session status
    session.status = 'aborted';

    // Clean up session
    removeSession(sessionId);

    return true;
  } catch (error) {
    console.error(`Error aborting session ${sessionId}:`, error);
    // The run keeps going; let it emit its own terminal complete.
    abortedSessionIds.delete(sessionId);
    return false;
  }
}

/**
 * Sessions whose background tasks are still outstanding, with the tasks.
 *
 * A session stays here after its turn's `result` for as long as the process
 * is held open for the work — which is exactly the window in which nothing
 * else (the chat run registry marks the run completed at `result`) knows the
 * session is still busy.
 * @returns {Array<{ sessionId: string, tasks: Array<import('@/shared/types.js').BackgroundTaskSummary> }>}
 */
function listClaudeSDKBackgroundWork() {
  return backgroundWork.list();
}

/**
 * Stops one outstanding background task through the SDK, which then emits a
 * `task_notification` with status `stopped` — the same event that drops the
 * task from the tracker and settles its card.
 *
 * Upstream #1762: the CLI acknowledges `stop_task` even when it stops nothing
 * (seen with a Monitor task, CLI 2.1.318), so the stop only counts once the
 * task has left the tracker; otherwise this throws and the user hears the stop
 * failed (`TASK_STOP_FAILED`).
 * @param {string} sessionId - Session identifier
 * @param {string} taskId - The task's `task_id` as reported on `task_started`
 * @param {number} [confirmMs] - How long to wait for the task to settle
 * @returns {Promise<boolean>} False when no live process is tracking the task
 */
function stopClaudeSDKTask(sessionId, taskId, confirmMs = 5000) {
  // A repeated ✕ joins the stop under way instead of sending stop_task again.
  const key = `${sessionId}\u0000${taskId}`;
  const pending = pendingTaskStops.get(key);
  if (pending) return pending;
  const stop = runClaudeSDKTaskStop(sessionId, taskId, confirmMs)
    .finally(() => pendingTaskStops.delete(key));
  pendingTaskStops.set(key, stop);
  return stop;
}

/** @type {Map<string, Promise<boolean>>} */
const pendingTaskStops = new Map();

async function runClaudeSDKTaskStop(sessionId, taskId, confirmMs) {
  const session = getSession(sessionId);
  const stopTask = session?.instance?.stopTask;
  if (!session || !stopTask || !backgroundWork.has(sessionId, taskId)) {
    return false;
  }
  // Not awaited: the CLI may answer late or never, and the task leaving the
  // tracker is what counts, so one deadline covers both waits.
  let answered = false;
  let failed = false;
  let failure;
  // naru: through a promise, so a stopTask that throws synchronously still lands here.
  Promise.resolve().then(() => stopTask.call(session.instance, taskId)).then(
    () => { answered = true; },
    (error) => { answered = true; failed = true; failure = error; },
  );
  const deadline = Date.now() + confirmMs;
  while (backgroundWork.has(sessionId, taskId)) {
    if (failed) {
      throw failure;
    }
    if (Date.now() >= deadline) {
      throw new Error(answered
        ? `Claude Code acknowledged the stop, but background task "${taskId}" is still running.`
        : `Claude Code did not answer the stop of background task "${taskId}".`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return true;
}

/**
 * Stops every background task a session still has going after its turn
 * ended — the stop button while the conversation itself is idle. The CLI
 * answers each with a `stopped` notification, and the last one lets the held
 * process go (see the run loop), so nothing else is needed here.
 * @param {string} sessionId - Session identifier
 * @returns {Promise<boolean>} False when no live process has anything outstanding
 */
async function stopClaudeSDKBackgroundWork(sessionId) {
  const session = getSession(sessionId);
  if (!session) {
    return false;
  }
  return stopOutstandingTasks(session, sessionId) > 0;
}

/**
 * Checks if an SDK session is currently active
 * @param {string} sessionId - Session identifier
 * @returns {boolean} True if session is active
 */
function isClaudeSDKSessionActive(sessionId) {
  const session = getSession(sessionId);
  return Boolean(session && session.status === 'active');
}

/**
 * When the run behind a session started, or null when no run is up.
 *
 * The history reader uses this to tell a background agent launched by the
 * live process (still able to report back) from one launched by an earlier
 * process that has since exited (never will): a launch row older than the
 * live run cannot belong to it.
 * @param {string} sessionId - Session identifier
 * @returns {number|null} Epoch milliseconds the live run started, or null
 */
function getClaudeSDKSessionStartTime(sessionId) {
  const session = getSession(sessionId);
  return session && session.status === 'active' ? session.startTime : null;
}

/**
 * Gets all active SDK session IDs
 * @returns {Array<string>} Array of active session IDs
 */
function getActiveClaudeSDKSessions() {
  return getAllSessions();
}

/**
 * Get pending tool approvals for a specific session.
 * @param {string} sessionId - The session ID
 * @returns {Array} Array of pending permission request objects
 */
/** naru (M3): app session ids with a tool approval or question waiting, for the computer status badge. */
export function listSessionsAwaitingApproval() {
  const sessionIds = new Set();
  for (const resolver of pendingToolApprovals.values()) {
    if (resolver._sessionId) {
      sessionIds.add(resolver._sessionId);
    }
  }
  return [...sessionIds];
}

function getPendingApprovalsForSession(sessionId) {
  const pending = [];
  for (const [requestId, resolver] of pendingToolApprovals.entries()) {
    if (resolver._sessionId === sessionId) {
      pending.push({
        requestId,
        toolName: resolver._toolName || 'UnknownTool',
        input: resolver._input,
        context: resolver._context,
        sessionId,
        receivedAt: resolver._receivedAt || new Date(),
      });
    }
  }
  return pending;
}

/**
 * Reconnect a session's WebSocketWriter to a new raw WebSocket.
 * Called when client reconnects (e.g. page refresh) while SDK is still running.
 * @param {string} sessionId - The session ID
 * @param {Object} newRawWs - The new raw WebSocket connection
 * @returns {boolean} True if writer was successfully reconnected
 */
function reconnectSessionWriter(sessionId, newRawWs) {
  const session = getSession(sessionId);
  if (!session?.writer?.updateWebSocket) return false;
  session.writer.updateWebSocket(newRawWs);
  console.log(`[RECONNECT] Writer swapped for session ${sessionId}`);
  return true;
}

export const claudeRuntime = {
  run: queryClaudeSDK,
  abort: abortClaudeSDKSession,
  steer: steerClaudeSDKSession,
  continueHeld: continueHeldClaudeSDKSession,
  replaceTurn: replaceTurnClaudeSDKSession,
  permissions: {
    resolve: resolveToolApproval,
    listPending: getPendingApprovalsForSession,
    listSessions: listSessionsAwaitingApproval,
  },
  listBackgroundWork: listClaudeSDKBackgroundWork,
  hasWarmHold: (sessionId) => claudeWarmHold.isWarmHeld(sessionId),
  stopAllForShutdown: () => { claudeWarmHold.invalidateAll('shutdown'); },
  stopBackgroundTask: stopClaudeSDKTask,
  stopBackgroundWork: stopClaudeSDKBackgroundWork,
};

// Export public API
export {
  queryClaudeSDK,
  abortClaudeSDKSession,
  steerClaudeSDKSession,
  continueHeldClaudeSDKSession,
  replaceTurnClaudeSDKSession,
  listClaudeSDKBackgroundWork,
  stopClaudeSDKTask,
  stopClaudeSDKBackgroundWork,
  isClaudeSDKSessionActive,
  getClaudeSDKSessionStartTime,
  getActiveClaudeSDKSessions,
  resolveToolApproval,
  getPendingApprovalsForSession,
  reconnectSessionWriter,
  extractTokenBudget,
  extractCumulativeTokenBudget,
  loadMcpConfig,
  resolveClaudeFastMode,
  applyClaudeFastMode
};
