import { randomUUID } from 'node:crypto';
import path from 'node:path';

import crossSpawn from 'cross-spawn';

import { notifyRunFailed, notifyRunStopped } from '@/modules/notifications/index.js';
import { geminiPlanUsage } from '@/modules/plan-usage/index.js';
import { startAcpRun, acpToolOutputText } from '@/modules/providers/list/gemini/gemini-acp.run.js';
import { buildAcpElicitationResponse, parseAcpElicitation } from '@/modules/providers/list/gemini/gemini-acp-elicitation.js';
import { splitAgyModelEffort } from '@/modules/providers/list/gemini/gemini-models.provider.js';
import { resolveAgySendFileCommand } from '@/modules/providers/list/gemini/gemini-send-file-mcp.js';
import {
  agyTranscriptPathFor,
  collectAgyTurnCompaction,
  collectAgyTurnImageRows,
  formatAgyToolOutput,
  mapAgyToolCall,
  readAcpMcpToolName,
  resolveAgyTranscriptPath,
} from '@/modules/providers/list/gemini/gemini-sessions.provider.js';
import { rememberGeminiAcpCommands } from '@/modules/providers/services/native-commands.service.js';
import {
  agyAutoCompactField,
  getReportedGeminiContextWindow,
  rememberGeminiContextWindow,
} from '@/modules/providers/services/provider-token-usage.service.js';
import { withAgyAutoCompactOverride } from '@/modules/providers/services/auto-compact-limit.js';
import { resolveGeminiCliPath, withCliDirOnPath } from '@/shared/gemini-cli-path.js';
import { resolveUserLanguage } from '@/modules/user/user-language.js';
import { tr } from '@/shared/i18n/index.js';
import { wrapNaruContext } from '@/shared/naru-context.js';
import {
  appendFilesInputTag,
  appendImagesInputTag,
  normalizeAttachmentDescriptors,
} from '@/shared/image-attachments.js';
import { createCompleteMessage, createNormalizedMessage, stripAnsiSequences } from '@/shared/utils.js';
import { resolveWorktreeSandboxDirs } from '@/modules/worktrees/worktree-naru.tool.js';
import { readFile } from 'node:fs/promises';

/**
 * Gemini runs through agy's own ACP server (`agy acp`), the way ACP clients such
 * as Zed and T3 Code drive it (docs/specs/native-commands.md step C, 2026-12-01).
 * naru adds only what it shows and its own features: the chat rows, naru's
 * approval card, naru's tools (as this conversation's MCP servers, not agy's
 * global config), naru's instructions (in agy's system-prompt slot), the `/`
 * menu, "이어서", schedules and usage.
 */

/** @type {Map<string, { run: import('./gemini-acp.run.js').AcpRun | null, aborted: boolean, abortController: AbortController, cwd: string, ready: Promise<void>, settleReady: () => void, settled: Promise<void>, settleRun: () => void }>} */
const activeGeminiRuns = new Map();
const VALID_EFFORT_LEVELS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

/** Gemini's own approvals, waiting on naru's card. */
const pendingGeminiApprovals = new Map();
const GEMINI_APPROVAL_TIMEOUT_MS = 30 * 60_000;

/**
 * Folders outside the workspace that this turn's attachments live in: naru
 * stores uploads under `~/.cloudcli/assets` (specs/gemini-agy.md D-4). They are
 * this conversation's additional directories so agy reads them without asking.
 */
export function collectAttachmentDirs(images, files, cwd) {
  const descriptors = [
    ...normalizeAttachmentDescriptors(images),
    ...normalizeAttachmentDescriptors(files),
  ];
  const workspace = cwd ? path.resolve(cwd) : null;
  const dirs = [];
  for (const descriptor of descriptors) {
    const filePath = typeof descriptor?.path === 'string' ? descriptor.path : '';
    if (!filePath || !path.isAbsolute(filePath)) {
      continue;
    }
    const dir = path.dirname(path.resolve(filePath));
    if (workspace && (dir === workspace || dir.startsWith(`${workspace}${path.sep}`))) {
      continue;
    }
    if (!dirs.includes(dir)) {
      dirs.push(dir);
    }
  }
  return dirs;
}

/**
 * naru's permission modes as agy's ACP modes. "묻지 않고 실행" is agy's `auto`
 * with naru allowing whatever agy still asks; "묻고 실행" is agy's `default`,
 * whose questions come to naru's approval card.
 */
export function acpModeFor(permissionMode, bypassing) {
  // Plan mode stays plan even with "skip permissions" on, as Claude's does (codex-parity G23).
  if (permissionMode === 'plan') return 'plan';
  if (bypassing || permissionMode === 'bypassPermissions' || permissionMode === 'auto') return 'auto';
  if (permissionMode === 'acceptEdits') return 'accept-edits';
  return 'default';
}

/**
 * The model ids to try, in order. agy names a model with its effort
 * (`gemini-4-neon-high`); the composer keeps them apart (specs/gemini-agy.md A-1).
 * A name agy does not suffix (Orchestrator) falls back to itself.
 */
export function acpModelIdsFor(resolvedModel, effort) {
  const model = typeof resolvedModel === 'string' ? resolvedModel.trim() : '';
  if (!model || model === 'auto' || model === 'default') return [];
  const normalizedEffort = typeof effort === 'string' ? effort.trim().toLowerCase() : '';
  if (!VALID_EFFORT_LEVELS.has(normalizedEffort)) return [model];
  const split = splitAgyModelEffort(model);
  const withEffort = `${split ? split.base : model}-${normalizedEffort}`;
  return withEffort === model ? [model] : [withEffort, model];
}

/** naru's tools (and Aside) for this conversation, as ACP MCP servers. */
export function buildAcpMcpServers(kit, localNaru = resolveAgySendFileCommand()) {
  const servers = [];
  if (kit) {
    servers.push({
      name: 'naru',
      command: kit.bridge.command,
      args: kit.bridge.args,
      env: Object.entries(kit.bridge.env ?? {}).map(([name, value]) => ({ name, value: String(value) })),
    });
    if (kit.aside) {
      servers.push({
        name: 'aside',
        command: kit.aside.command,
        args: kit.aside.args,
        env: Object.entries(kit.aside.env ?? {}).map(([name, value]) => ({ name, value: String(value) })),
      });
    }
  } else if (localNaru) {
    // A run outside a chat (no kit): naru's file card still works.
    servers.push({ name: 'naru', command: localNaru.command, args: localNaru.args, env: [] });
  }
  return servers;
}

/**
 * naru (native-commands.md step A): agy's own `/schedule` runs a timer inside the
 * agy process, which ends with the run — naru's schedule survives restarts. The
 * user's text is kept; naru's note in front also stops agy expanding the command
 * (agy only takes a prompt that starts with `/` as a command, measured).
 */
export const AGY_SCHEDULE_CONTEXT = 'The user typed agy\'s /schedule command. Do not use your own schedule tool (it stops when this run ends): set it up with naru_tool({ action: "schedule.add", params: { ... } }) (repeat/every_minutes for repeating ones), or list them with naru_tool({ action: "schedule.list" }) when nothing follows /schedule.';

export function isAgySlashCommand(command) {
  return /^\s*\/[A-Za-z][\w:.-]*(?:\s|$)/.test(String(command ?? ''));
}

export function isAgyScheduleCommand(command) {
  return /^\s*\/schedule(?:\s|$)/.test(String(command ?? ''));
}

/**
 * agy's information commands. Through ACP they are plain text (the model goes
 * looking for an answer, measured); agy answers them itself in print mode with
 * no model call, so naru asks it there.
 */
const AGY_INFO_COMMANDS = new Set(['usage', 'quota', 'model', 'credits', 'effort', 'skills', 'agents', 'permissions', 'hooks', 'config', 'settings', 'changelog', 'help']);

export function agyInfoCommand(command) {
  const match = /^\s*\/([a-z]+)\s*$/i.exec(String(command ?? ''));
  return match && AGY_INFO_COMMANDS.has(match[1].toLowerCase()) ? match[1].toLowerCase() : null;
}

/**
 * agy's answer to an information command, readable: a line per row, its cells
 * joined with " · ", a never-reset date (the epoch) left out.
 */
export function formatAgyCommandResult(name, response, lang = 'en') {
  const lines = String(response ?? '')
    .split(/\r?\n/)
    .map((line) => line.split('\t').map((cell) => cell.trim()).filter((cell) => cell && !/^1970-01-01T00:00:00Z$/.test(cell)))
    .filter((cells) => cells.length > 0);
  const title = `**/${name}**`;
  if (lines.length === 0) return `${title}\n\n${tr(lang, 'gemini.none')}`;
  if (lines.length === 1 && lines[0].length === 1) return `${title}: ${lines[0][0]}`;
  return [title, '', ...lines.map((cells) => `- ${cells.join(' · ')}`)].join('\n');
}

function readAgyInfoCommand(cliPath, env, cwd, name) {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let child;
    try {
      child = crossSpawn(cliPath, ['--print', `/${name}`, '--output-format', 'text'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (error) {
      resolve({ ok: false, text: error?.message || String(error) });
      return;
    }
    const timer = setTimeout(() => child.kill(), 30_000);
    child.stdout?.on('data', (chunk) => { out += String(chunk); });
    child.stderr?.on('data', (chunk) => { err += String(chunk); });
    child.on('error', (error) => { clearTimeout(timer); resolve({ ok: false, text: error.message }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0 ? { ok: true, text: out } : { ok: false, text: stripAnsiSequences(err || out).trim() || `agy exited with code ${code}` });
    });
  });
}

/** How agy says the quota is gone (its own words and the API's). */
export const AGY_LIMIT_TEXT = /(quota|resource[_ ]?exhausted|rate[ _-]?limit|limit reached|usage limit)/i;

/** Whether this failure is the quota wall rather than an ordinary error. */
export function isAgyQuotaStop(failureText) {
  return AGY_LIMIT_TEXT.test(failureText || '');
}

/**
 * naru (2026-12-11): how agy over ACP says it hit the quota. Every limit stop since
 * the ACP switch (10 of 10 in agy's own logs, 2026-12-02..11) looked the same: agy
 * streams its own warning line as the answer's last text, `⚠ Individual quota
 * reached. Please upgrade … Resets in 4h25m3s.`, then ends the prompt as a normal
 * `end_turn` — no error. Only that closing line counts: one short line that begins
 * with agy's ⚠ marker and says the quota is reached/exhausted (agy's wording), so an
 * answer that merely talks about quotas is not mistaken for one.
 */
const AGY_QUOTA_WARNING = /^\u26A0\uFE0F?[^\S\n]*[^\n]*\b(quota (reached|exceeded|exhausted)|resource[_ ]?exhausted|rate[ _-]?limit(ed| exceeded| reached)|usage limit (reached|exceeded)|out of ai credits)\b[^\n]*$/i;

/** The quota warning that ends this text, or null. */
export function agyQuotaWarningIn(text) {
  const at = String(text || '').lastIndexOf('\u26A0');
  if (at < 0) return null;
  const tail = text.slice(at).trim();
  return tail.length <= 400 && !tail.includes('\n') && AGY_QUOTA_WARNING.test(tail) ? tail : null;
}

/** "Resets in 4h25m3s" (agy's words) as an absolute time; null when agy named none. */
export function agyQuotaResetMs(text, now = Date.now()) {
  const match = /resets in\s+(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+(?:\.\d+)?)s)?/i.exec(String(text || ''));
  if (!match || (!match[1] && !match[2] && !match[3])) return null;
  const ms = ((Number(match[1] || 0) * 60 + Number(match[2] || 0)) * 60 + Number(match[3] || 0)) * 1000;
  return ms > 0 ? now + ms : null;
}

// naru (naru-turn T2): moved to the turn skeleton's limit piece; kept here for callers and tests.
export { nextQuotaResetMs } from '@/modules/naru-turn/index.js';

function explainAgyFailure(text) {
  const cleaned = stripAnsiSequences(text || '').trim();
  if (/please sign in|authentication required|not signed in|auth_required/i.test(cleaned)) {
    return 'Antigravity CLI (agy) authentication required. '
      + 'Sign in via Settings > Agents > Gemini (or run `agy` in a terminal to sign in with Google).';
  }
  return cleaned || 'Antigravity CLI stopped';
}

/** The last step index agy wrote for a conversation (its pictures are collected from the next one). */
async function readLastAgyStepIndex(conversationId) {
  try {
    const lines = (await readFile(resolveAgyTranscriptPath(agyTranscriptPathFor(conversationId)), 'utf8')).split('\n');
    let last = -1;
    for (const line of lines) {
      const index = Number(/"step_index"\s*:\s*(\d+)/.exec(line)?.[1]);
      if (Number.isFinite(index) && index > last) last = index;
    }
    return last;
  } catch {
    return -1;
  }
}

/**
 * agy's ACP updates as naru's chat rows. Tool calls carry agy's own tool name
 * and arguments, so they map to the same cards history draws (mapAgyToolCall).
 */
/**
 * @param {{ runKey: string, sessionId: () => (string | null), onCommands?: (commands: any[]) => void, onContextWindow?: (size: number) => void, answersForToolCall?: (toolCallId: string) => Record<string, string> | null, model?: string | null, isCompactTurn?: boolean }} options
 */
export function createAcpMessageMapper({
  runKey,
  sessionId,
  onCommands = (_commands) => {},
  onContextWindow = (_size) => {},
  answersForToolCall = (_toolCallId) => null,
  model = null,
  isCompactTurn = false,
}) {
  let segment = 0;
  let textOpen = false;
  let segmentText = '';
  let thoughtSegment = 0;
  let thoughtText = '';
  const tools = new Map();
  const finished = new Set();
  let sawTool = false;
  let sawTodoTool = false;
  let sawOutput = false;
  let lastObservedUsed = 0;
  let lastObservedWindow = 0;
  const base = (extra) => createNormalizedMessage({ provider: 'gemini', sessionId: sessionId(), ...extra });

  const hasNonEmptyArgs = (rawArgs) => {
    if (!rawArgs || typeof rawArgs !== 'object') return false;
    return Object.keys(rawArgs).length > 0;
  };

  const closeThought = () => {
    if (!thoughtText) return;
    thoughtText = '';
    thoughtSegment += 1;
  };

  const closeText = (out) => {
    segmentText = '';
    if (!textOpen) return;
    textOpen = false;
    segment += 1;
    out.push(base({ kind: 'stream_end' }));
  };

  return {
    get sawTool() { return sawTool; },
    /** Whether this run showed anything yet (agy took the prompt in). */
    get sawOutput() { return sawOutput; },
    get lastObservedUsed() { return lastObservedUsed; },
    get lastObservedWindow() { return lastObservedWindow; },
    /** agy's quota warning when it is the last thing this run said (see AGY_QUOTA_WARNING). */
    quotaWarning() {
      return textOpen ? agyQuotaWarningIn(segmentText) : null;
    },
    /** Ends the open answer so a retried run starts a new one rather than adding to it. */
    breakText() {
      const out = [];
      closeThought();
      closeText(out);
      return out;
    },
    end() {
      const out = [];
      closeThought();
      closeText(out);
      return out;
    },
    map(update) {
      const out = [];
      if (/^(agent_message_chunk|agent_thought_chunk|tool_call|tool_call_update|plan)$/.test(String(update?.sessionUpdate ?? ''))) sawOutput = true;
      switch (update?.sessionUpdate) {
        case 'agent_message_chunk': {
          const text = update.content?.type === 'text' ? update.content.text : '';
          if (text) {
            closeThought();
            textOpen = true;
            segmentText += text;
            out.push(base({ id: `acp_${runKey}_msg_${segment}`, kind: 'stream_delta', content: text }));
          }
          break;
        }
        case 'agent_thought_chunk': {
          const text = update.content?.type === 'text' ? update.content.text : '';
          if (text) {
            closeText(out);
            thoughtText += text;
            out.push(base({ id: `acp_${runKey}_thought_${thoughtSegment}`, kind: 'thinking', content: thoughtText }));
          }
          break;
        }
        case 'tool_call':
        case 'tool_call_update': {
          const id = String(update.toolCallId ?? '');
          if (!id) break;
          const rawArgs = update.args ?? update.rawInput;
          const existing = tools.get(id);
          if (!existing) {
            closeThought();
            closeText(out);
            sawTool = true;
            const { toolName, toolInput } = mapAgyToolCall(update.name, rawArgs);
            if (toolName === 'TodoWrite') sawTodoTool = true;
            tools.set(id, { toolName, hasArgs: hasNonEmptyArgs(rawArgs) });
            out.push(base({ id, kind: 'tool_use', toolName, toolInput, toolId: id }));
          } else if (!existing.hasArgs && hasNonEmptyArgs(rawArgs)) {
            const { toolName, toolInput } = mapAgyToolCall(update.name || existing.toolName, rawArgs);
            if (toolName === 'TodoWrite') sawTodoTool = true;
            tools.set(id, { toolName, hasArgs: true });
            out.push(base({ id, kind: 'tool_use', toolName, toolInput, toolId: id }));
          }
          const status = String(update.status ?? '');
          if ((status === 'completed' || status === 'failed') && !finished.has(id)) {
            finished.add(id);
            const trackedName = tools.get(id)?.toolName ?? 'Tool';
            const answers = trackedName === 'AskUserQuestion' ? answersForToolCall(id) : null;
            out.push(base({
              id: `${id}_result`,
              kind: 'tool_result',
              toolId: id,
              content: formatAgyToolOutput(trackedName, acpToolOutputText(update)),
              isError: status === 'failed',
              ...(answers && Object.keys(answers).length > 0 ? { toolUseResult: { answers } } : {}),
            }));
          }
          break;
        }
        case 'plan': {
          // When agy already emitted an `update_steps` tool call (`TodoWrite`),
          // avoid emitting a second synthetic `TodoWrite` row for the same plan.
          if (sawTodoTool) break;
          const entries = Array.isArray(update.entries) ? update.entries : [];
          if (entries.length) {
            out.push(base({
              id: `acp_${runKey}_plan`,
              kind: 'tool_use',
              toolName: 'TodoWrite',
              toolInput: { todos: entries.map((entry) => ({ content: String(entry?.content ?? ''), status: entry?.status === 'in_progress' ? 'in_progress' : entry?.status === 'completed' ? 'completed' : 'pending' })) },
              toolId: `acp_${runKey}_plan`,
            }));
          }
          break;
        }
        case 'usage_update': {
          // The conversation's context, as agy counts it (the print mode never said).
          const used = Number(update.used);
          const reportedTotal = Number(update.size);
          if (Number.isFinite(reportedTotal) && reportedTotal > 0) {
            lastObservedWindow = reportedTotal;
            onContextWindow(reportedTotal);
          }
          const total = Number.isFinite(reportedTotal) && reportedTotal > 0
            ? reportedTotal
            : getReportedGeminiContextWindow(sessionId());
          if (Number.isFinite(used) && used > 0) {
            lastObservedUsed = used;
            // During `/compact`, agy's usage_update reports the pre-compaction
            // summarizer call (often larger than before), not the compacted
            // context. Hold off publishing until the checkpoint finishes.
            if (!isCompactTurn) {
              out.push(base({ kind: 'status', text: 'token_budget', tokenBudget: { used, ...(Number.isFinite(total) && total > 0 ? { total, ...agyAutoCompactField(total, model) } : {}) } }));
            }
          }
          break;
        }
        case 'available_commands_update':
          onCommands(Array.isArray(update.availableCommands) ? update.availableCommands : []);
          break;
        default:
      }
      return out;
    },
  };
}

/** Asks the user on naru's approval card; null when unanswered or the run stopped. */
function askGeminiApproval(ws, sessionId, toolName, toolInput, appSessionId = null) {
  const requestId = randomUUID();
  const send = (message) => ws?.send(createNormalizedMessage({ sessionId, provider: 'gemini', ...message }));
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (!pendingGeminiApprovals.delete(requestId)) return;
      send({ kind: 'permission_cancelled', requestId, reason: 'timeout' });
      resolve(null);
    }, GEMINI_APPROVAL_TIMEOUT_MS);
    timer.unref?.();
    pendingGeminiApprovals.set(requestId, {
      sessionId,
      appSessionId,
      toolName,
      input: toolInput,
      receivedAt: new Date(),
      resolve: (decision) => {
        clearTimeout(timer);
        if (!pendingGeminiApprovals.delete(requestId)) return;
        send(decision ? { kind: 'permission_resolved', requestId } : { kind: 'permission_cancelled', requestId, reason: 'stopped' });
        resolve(decision);
      },
    });
    send({ kind: 'permission_request', requestId, toolName, input: toolInput });
  });
}

/**
 * Answers agy's permission question (ACP `session/request_permission`) with one of its
 * own option ids. "묻지 않고 실행" allows whatever agy still asks. naru's own tools are
 * allowed here because the bridge asks on its own card, tool by tool. Everything else —
 * naru (security-hardening N1, 2026-12-11): Aside too, the user's signed-in browser,
 * which used to pass unasked in every mode — goes to naru's approval card (`ask`).
 */
function readAgyAutoReviewReason(toolCall, meta) {
  const autoReview = toolCall?._meta?.antigravity?.autoReview
    ?? meta?.antigravity?.autoReview
    ?? toolCall?.autoReview
    ?? null;
  if (!autoReview || typeof autoReview !== 'object') return '';
  const parts = [
    autoReview.reason,
    autoReview.escalationReason,
    autoReview.trigger,
    autoReview.message,
  ]
    .filter((value) => typeof value === 'string' && value.trim())
    .map((value) => value.trim());
  return [...new Set(parts)].join(' — ');
}

export function createAgyPermissionHandler({ bypassing, ask }) {
  return async ({ toolCall, options: choices, meta = null }) => {
    const pick = (test) => choices.find((choice) => test(String(choice?.kind ?? ''), String(choice?.optionId ?? '')));
    const allowOnce = pick((kind, id) => kind === 'allow_once') ?? pick((kind, id) => /allow/.test(kind) || /allow/.test(id));
    const allowAlways = pick((kind) => kind === 'allow_always');
    const reject = pick((kind) => kind === 'reject_once') ?? pick((kind, id) => /reject|deny/.test(kind) || /deny|reject/.test(id));
    const args = toolCall?.args ?? toolCall?.rawInput ?? {};
    const mcpServer = toolCall?.name === 'call_mcp_tool' ? String(args?.ServerName ?? '') : readAcpMcpToolName(toolCall?.name)?.server ?? '';
    if (bypassing || mcpServer === 'naru') return allowOnce?.optionId ?? null;
    const { toolName, toolInput } = mapAgyToolCall(toolCall?.name, args);
    const autoReviewReason = readAgyAutoReviewReason(toolCall, meta);
    const enrichedInput = autoReviewReason && toolInput && typeof toolInput === 'object' && !Array.isArray(toolInput)
      ? {
        ...toolInput,
        description: toolInput.description
          ? `${String(toolInput.description)} (${autoReviewReason})`
          : autoReviewReason,
      }
      : toolInput;
    const decision = await ask(toolName, enrichedInput);
    if (!decision?.allow) return reject?.optionId ?? null;
    return (decision.rememberEntry && allowAlways ? allowAlways : allowOnce)?.optionId ?? null;
  };
}

function promptBlocks(text, images, files) {
  return [{ type: 'text', text: appendFilesInputTag(appendImagesInputTag(text || '', images), files) }];
}

async function runGemini(command, options = {}, ws, context) {
  const providerSessionId = context.resolveProviderSessionId(options.sessionId);
  const resolvedModel = await context.resolveResumeModel(options.sessionId, options.model);
  const {
    sessionId,
    projectPath,
    cwd,
    toolsSettings,
    permissionMode,
    skipPermissions,
    effort,
    sessionSummary,
    images,
    files,
  } = options;

  const workingDir = cwd || projectPath || process.cwd();
  const cliPath = resolveGeminiCliPath(process.env.AGY_PATH);
  // naru (2026-12-07): where the user set this model to compact, from the context meter's panel.
  const env = withCliDirOnPath({ ...withAgyAutoCompactOverride(resolvedModel) }, cliPath);
  let capturedSessionId = providerSessionId;
  const socketSessionId = () => capturedSessionId || sessionId || null;
  const send = (message) => ws?.send(message);
  const notify = (failure) => {
    const payload = { userId: ws?.userId || null, provider: 'gemini', sessionId: sessionId || capturedSessionId || null, sessionName: sessionSummary };
    if (failure) notifyRunFailed({ ...payload, error: failure });
    else notifyRunStopped({ ...payload, stopReason: 'completed' });
  };

  // agy's information commands: asked in print mode (no model call), answered as text.
  // agy 1.5.31+: `/usage` and `/quota` are native in ACP for existing sessions (returning
  // live session context + cumulative tokens + refreshed quota without a model call).
  // For brand-new chats with no sessionId yet, keep the print-mode shortcut so `/usage`
  // does not create an empty conversation.
  const info = agyInfoCommand(command);
  const useNativeAcpUsage = Boolean(capturedSessionId) && (info === 'usage' || info === 'quota');
  if (info && !useNativeAcpUsage && !normalizeAttachmentDescriptors(images).length && !normalizeAttachmentDescriptors(files).length) {
    const answer = await readAgyInfoCommand(cliPath, env, workingDir, info);
    send(createNormalizedMessage({
      kind: answer.ok ? 'text' : 'error',
      role: 'assistant',
      content: answer.ok ? formatAgyCommandResult(info, answer.text) : explainAgyFailure(answer.text),
      sessionId: socketSessionId(),
      provider: 'gemini',
    }));
    send(createCompleteMessage({ provider: 'gemini', sessionId: socketSessionId(), exitCode: answer.ok ? 0 : 1 }));
    notify(answer.ok ? null : answer.text);
    return;
  }

  const kit = context?.naru?.kit ?? null;
  // Security: kit.bridge.env (NARU_MCP_TOKEN) is scoped strictly to the `naru` MCP server entry
  // inside buildAcpMcpServers(kit), never exposed to agy's main process / shell tool environment.
  // Plan mode never auto-allows: "skip permissions" does not reach it (codex-parity G23).
  const bypassing = permissionMode !== 'plan'
    && Boolean(skipPermissions || toolsSettings?.skipPermissions || permissionMode === 'bypassPermissions');
  // naru-turn (T4): notes left while this conversation rested go in front of the prompt,
  // tagged so history hides them; a turn that is one of agy's `/` commands goes bare.
  const scheduleCommand = Boolean(kit) && isAgyScheduleCommand(command);
  let preface = context?.naru?.preface ?? null;
  if (!scheduleCommand && isAgySlashCommand(command) && preface) {
    context?.naru?.declinePreface?.();
    preface = null;
  }
  const naruContext = [preface, scheduleCommand ? AGY_SCHEDULE_CONTEXT : null].filter(Boolean).join('\n\n');
  const promptText = naruContext ? wrapNaruContext(naruContext, command || '') : (command || '');

  const runKey = randomUUID().slice(0, 8);
  let resolveSettled = null;
  const settled = new Promise((resolve) => { resolveSettled = resolve; });
  const entry = {
    run: null,
    aborted: false,
    abortController: new AbortController(),
    cwd: workingDir,
    ready: Promise.resolve(),
    settleReady: () => {},
    settled,
    settleRun: () => {
      const fn = resolveSettled;
      resolveSettled = null;
      fn?.();
    },
  };
  const armReady = () => {
    let resolveReady = null;
    entry.ready = new Promise((resolve) => { resolveReady = resolve; });
    entry.settleReady = () => {
      const fn = resolveReady;
      resolveReady = null;
      fn?.();
    };
  };
  armReady();
  const registerKey = () => sessionId || capturedSessionId || runKey;
  activeGeminiRuns.set(registerKey(), entry);

  const isCompactCommand = /^\/compact(?:\s|$)/i.test(String(command || '').trim());
  const compactRowId = isCompactCommand ? `acp_${runKey}_compact` : null;
  const answeredQuestions = new Map();
  let pendingContextWindow = null;
  const mapper = createAcpMessageMapper({
    runKey,
    sessionId: socketSessionId,
    model: resolvedModel,
    isCompactTurn: isCompactCommand,
    onCommands: rememberGeminiAcpCommands,
    onContextWindow: (size) => {
      if (capturedSessionId) {
        rememberGeminiContextWindow(capturedSessionId, size);
      } else {
        pendingContextWindow = size;
      }
    },
    answersForToolCall: (toolCallId) => answeredQuestions.get(toolCallId) ?? null,
  });
  const firstStep = providerSessionId ? (await readLastAgyStepIndex(providerSessionId)) + 1 : 0;
  if (compactRowId) {
    send(createNormalizedMessage({
      id: compactRowId,
      kind: 'text',
      role: 'assistant',
      content: 'Compacting conversation…',
      compact: { phase: 'running', trigger: 'manual' },
      sessionId: socketSessionId(),
      provider: 'gemini',
    }));
  }

  const onPermission = createAgyPermissionHandler({
    bypassing,
    ask: (toolName, toolInput) => askGeminiApproval(ws, socketSessionId(), toolName, toolInput, sessionId || null),
  });

  const onElicitation = async (request) => {
    const parsed = parseAcpElicitation(request);
    if (!parsed) return { action: 'decline' };
    // Interactive questions always surface on naru's choice card, even in bypassPermissions mode.
    const decision = await askGeminiApproval(ws, socketSessionId(), 'AskUserQuestion', parsed.toolInput, sessionId || null);
    const { response, answers } = buildAcpElicitationResponse(parsed, decision);
    if (request.toolCallId && Object.keys(answers).length > 0) {
      answeredQuestions.set(request.toolCallId, answers);
      send(createNormalizedMessage({
        id: request.toolCallId,
        kind: 'tool_use',
        toolName: 'AskUserQuestion',
        toolInput: { ...parsed.toolInput, answers },
        toolId: request.toolCallId,
        sessionId: socketSessionId(),
        provider: 'gemini',
      }));
    }
    return response;
  };

  let failure = null;
  let result = null;
  let exhaustedReset = null;
  // naru (2026-12-11): after a quota stop agy already holds the user's message, so the
  // retry on the next account asks it to carry on rather than sending the message twice.
  let retryText = null;
  let quotaResetMs = null;
  try {
    // naru (docs/specs/multi-account.md): retry in-place if a backup Google
    // account is available when the active account hits its quota wall.
    for (;;) {
      if (entry.aborted) break;
      failure = null;
      result = null;
      try {
        const worktreeDirs = await resolveWorktreeSandboxDirs(workingDir).catch(() => []);
        if (entry.aborted) break;
        const attachmentDirs = collectAttachmentDirs(images, files, workingDir);
        const additionalDirectories = [...new Set([...attachmentDirs, ...worktreeDirs])];
        const run = await startAcpRun({
          cliPath,
          env,
          cwd: workingDir,
          resumeId: capturedSessionId || null,
          mcpServers: buildAcpMcpServers(kit),
          // agy 1.5.26+ defaults client MCP servers to lazy loading via `call_mcp_tool`.
          // Keep naru's slimmed gateway eagerly loaded so core tools avoid an extra schema round-trip,
          // while larger servers like `aside` remain lazy.
          eagerMcpServers: kit ? ['naru'] : undefined,
          systemAppend: kit?.instructions || null,
          additionalDirectories,
          modeId: acpModeFor(permissionMode, bypassing),
          modelIds: acpModelIdsFor(resolvedModel, effort),
          prompt: retryText ? promptBlocks(retryText, [], []) : promptBlocks(promptText, images, files),
          onUpdate: (update) => { for (const message of mapper.map(update)) send(message); },
          onPermission,
          onElicitation,
          signal: entry.abortController.signal,
        });
        entry.run = run;
        entry.settleReady();
        if (!capturedSessionId) {
          capturedSessionId = run.sessionId;
          if (pendingContextWindow) {
            rememberGeminiContextWindow(capturedSessionId, pendingContextWindow);
            pendingContextWindow = null;
          }
          if (!sessionId) {
            activeGeminiRuns.delete(runKey);
            activeGeminiRuns.set(capturedSessionId, entry);
          }
          if (typeof ws?.setSessionId === 'function') ws.setSessionId(capturedSessionId);
          send(createNormalizedMessage({ kind: 'session_created', newSessionId: capturedSessionId, model: resolvedModel || 'auto', sessionId: capturedSessionId, provider: 'gemini' }));
        }
        if (entry.aborted) await run.cancel();
        result = await run.done;
        // agy ends a quota stop as a normal turn with its warning as the last text.
        const warning = entry.aborted ? null : mapper.quotaWarning();
        if (warning) {
          for (const message of mapper.breakText()) send(message);
          throw Object.assign(new Error(warning), { agyQuotaWarning: true });
        }
        break;
      } catch (error) {
        entry.run?.close();
        entry.run = null;
        entry.settleReady();
        if (entry.aborted) {
          failure = error;
          break;
        }
        const failText = explainAgyFailure(error?.message || String(error));
        if (isAgyQuotaStop(failText)) quotaResetMs = agyQuotaResetMs(failText);
        if (isAgyQuotaStop(failText) && typeof context?.tryRotateOnLimit === 'function') {
          const rotation = await context.tryRotateOnLimit({
            model: resolvedModel || null,
            resetsAtMs: quotaResetMs,
            limitWindow: null,
          }).catch(() => null);
          if (rotation?.rotated && rotation.toAlias) {
            const noticeLang = resolveUserLanguage(typeof ws?.userId === 'number' ? ws.userId : null);
            send(createNormalizedMessage({
              kind: 'status',
              text: rotation.fromAlias
                ? tr(noticeLang, 'accounts.switched.limit', { from: rotation.fromAlias, to: rotation.toAlias })
                : tr(noticeLang, 'accounts.switched.limitUnknown', { to: rotation.toAlias }),
              sessionId: socketSessionId(),
              provider: 'gemini',
            }));
            if (capturedSessionId && (error?.agyQuotaWarning || mapper.sawOutput)) {
              retryText = tr(resolveUserLanguage(typeof ws?.userId === 'number' ? ws.userId : null), 'resume.continue');
            }
            armReady();
            continue;
          }
          if (rotation?.soonestReset) {
            exhaustedReset = rotation.soonestReset;
          }
        }
        failure = error;
        break;
      }
    }
  } finally {
    entry.settleReady();
    entry.run?.close();
    entry.settleRun();
    if (activeGeminiRuns.get(registerKey()) === entry) activeGeminiRuns.delete(registerKey());
    if (activeGeminiRuns.get(runKey) === entry) activeGeminiRuns.delete(runKey);
  }
  for (const message of mapper.end()) send(message);

  // Stopped by the user: the stop already sent the run's `complete`.
  if (entry.aborted) return;

  // specs/gemini-agy.md D-1: the pictures of this turn are named only in agy's transcript.
  if (mapper.sawTool && capturedSessionId) {
    try {
      for (const row of await collectAgyTurnImageRows(capturedSessionId, firstStep)) {
        send(createNormalizedMessage({ id: row.id, kind: 'text', role: 'assistant', content: '', images: row.images, timestamp: row.timestamp || undefined, sessionId: socketSessionId(), provider: 'gemini' }));
      }
    } catch {
      // A picture naru could not bring over never blocks the turn's end.
    }
  }

  if (failure) {
    const text = explainAgyFailure(failure?.message || String(failure));
    if (compactRowId) {
      send(createNormalizedMessage({
        id: compactRowId,
        kind: 'text',
        role: 'assistant',
        content: `Compaction failed: ${text}`,
        compact: { phase: 'failed', trigger: 'manual', error: text },
        sessionId: socketSessionId(),
        provider: 'gemini',
      }));
    }
    if (isAgyQuotaStop(text)) {
      // Refresh quota immediately so both the UI and automatic limit-resume
      // see the live 0% reading and exact reset timestamp right away.
      void geminiPlanUsage.refreshInBackground({ force: true });
      // C-3: agy never says when the window reopens; the skeleton reads it from `/usage`
      // or from the soonest reset across the multi-account pool when all accounts are exhausted.
      context?.turn?.settled({
        outcome: 'failed',
        limit: {
          stopped: true,
          window: exhaustedReset?.window ?? null,
          resetsAtMs: exhaustedReset?.resetsAtMs ?? quotaResetMs,
          targetAccountId: exhaustedReset?.accountId ?? null,
          targetAccountAlias: exhaustedReset?.alias ?? null,
        },
      });
    }
    send(createNormalizedMessage({ kind: 'error', content: text, sessionId: socketSessionId(), provider: 'gemini' }));
    send(createCompleteMessage({ provider: 'gemini', sessionId: sessionId || capturedSessionId || null, exitCode: 1 }));
    notify(text);
    throw new Error(text);
  }

  if (result?.stopReason === 'refusal') {
    const lang = resolveUserLanguage(typeof ws?.userId === 'number' ? ws.userId : null);
    send(createNormalizedMessage({ kind: 'error', content: tr(lang, 'gemini.noReply'), sessionId: socketSessionId(), provider: 'gemini' }));
  }

  // agy acp emits no chat message on `/compact`; read the newly persisted
  // CHECKPOINT step so the chat shows the compaction divider + folded summary
  // immediately and lowers the context meter without waiting for a reload.
  if (compactRowId && capturedSessionId) {
    const checkpoint = await collectAgyTurnCompaction(capturedSessionId, firstStep).catch(() => null);
    const preTokens = checkpoint?.preTokens || mapper.lastObservedUsed || undefined;
    const postTokens = checkpoint?.postTokens || undefined;
    const compact = {
      phase: 'done',
      trigger: 'manual',
      ...(preTokens ? { preTokens } : {}),
      ...(postTokens ? { postTokens } : {}),
    };
    send(createNormalizedMessage({
      id: checkpoint ? `${checkpoint.id}_compact` : compactRowId,
      kind: 'text',
      role: 'assistant',
      content: 'Compacted · manual',
      compact,
      timestamp: checkpoint?.timestamp || undefined,
      sessionId: socketSessionId(),
      provider: 'gemini',
    }));
    if (checkpoint?.summary) {
      send(createNormalizedMessage({
        id: `${checkpoint.id}_summary`,
        kind: 'text',
        role: 'assistant',
        content: checkpoint.summary,
        isCompactSummary: true,
        timestamp: checkpoint.timestamp || undefined,
        sessionId: socketSessionId(),
        provider: 'gemini',
      }));
    }
    if (postTokens) {
      const total = mapper.lastObservedWindow || getReportedGeminiContextWindow(capturedSessionId);
      send(createNormalizedMessage({
        kind: 'status',
        text: 'token_budget',
        tokenBudget: {
          used: postTokens,
          ...(Number.isFinite(total) && total > 0 ? { total, ...agyAutoCompactField(total, resolvedModel) } : {}),
        },
        sessionId: socketSessionId(),
        provider: 'gemini',
      }));
    }
  }
  void geminiPlanUsage.refreshInBackground({ force: true });
  send(createCompleteMessage({ provider: 'gemini', sessionId: sessionId || capturedSessionId || null, exitCode: 0 }));
  notify(null);
}

async function abortGeminiSession(sessionId) {
  const entry = activeGeminiRuns.get(sessionId);
  if (!entry) {
    return false;
  }
  entry.aborted = true;
  entry.abortController?.abort();
  entry.settleReady?.();
  activeGeminiRuns.delete(sessionId);
  for (const approval of [...pendingGeminiApprovals.values()]) {
    if (approval.sessionId === sessionId || approval.appSessionId === sessionId) approval.resolve(null);
  }
  // Wait for the running agy process to cancel and exit so an interrupt
  // ("send now") cannot spawn a second overlapping agy process against the
  // same conversation (docs/specs/gemini-duplicate-fix.md S1).
  if (entry.run) {
    await entry.run.cancel().catch(() => {});
  } else if (entry.settled) {
    await Promise.race([entry.settled, new Promise((resolve) => setTimeout(resolve, 4000).unref?.())]);
  }
  return true;
}

/** A message sent while Gemini works joins the work in progress (a second ACP prompt, measured). */
async function steerGeminiSession(sessionId, command, options = {}) {
  const entry = activeGeminiRuns.get(sessionId);
  if (!entry || entry.aborted) return null;
  // Wait for `startAcpRun` to finish its startup handshake (`initialize`,
  // `session/resume`, mode/model) instead of rejecting early steers right after
  // a turn starts.
  if (!entry.run) {
    await entry.ready;
  }
  if (!entry.run || entry.aborted || activeGeminiRuns.get(sessionId) !== entry) return null;
  const ok = await entry.run.steer(promptBlocks(command, options.images, options.files));
  return ok ? { uuid: randomUUID() } : null;
}

function isGeminiSessionActive(sessionId) {
  return activeGeminiRuns.has(sessionId);
}

function getActiveGeminiSessions() {
  return Array.from(activeGeminiRuns.keys());
}

export const geminiRuntime = {
  run: runGemini,
  abort: abortGeminiSession,
  steer: steerGeminiSession,
  permissions: {
    resolve(requestId, decision) {
      pendingGeminiApprovals.get(requestId)?.resolve(decision);
    },
    listPending(sessionId) {
      return [...pendingGeminiApprovals.entries()]
        .filter(([, approval]) => approval.sessionId === sessionId || approval.appSessionId === sessionId)
        .map(([requestId, approval]) => ({ requestId, toolName: approval.toolName, input: approval.input, sessionId, receivedAt: approval.receivedAt }));
    },
    listSessions() {
      return [...new Set([...pendingGeminiApprovals.values()].map((approval) => approval.appSessionId || approval.sessionId).filter(Boolean))];
    },
  },
  stopAllForShutdown() {
    for (const sessionId of [...activeGeminiRuns.keys()]) void abortGeminiSession(sessionId);
  },
};

export {
  runGemini as spawnGemini,
  abortGeminiSession,
  isGeminiSessionActive,
  getActiveGeminiSessions,
};
