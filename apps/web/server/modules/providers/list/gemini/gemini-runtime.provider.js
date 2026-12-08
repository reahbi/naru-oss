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
import { readFile } from 'node:fs/promises';

/**
 * Gemini runs through agy's own ACP server (`agy acp`), the way ACP clients such
 * as Zed and T3 Code drive it (docs/specs/native-commands.md 단계 C, 2026-12-01).
 * naru adds only what it shows and its own features: the chat rows, naru's
 * approval card, naru's tools (as this conversation's MCP servers, not agy's
 * global config), naru's instructions (in agy's system-prompt slot), the `/`
 * menu, "이어서", schedules and usage.
 */

/** @type {Map<string, { run: import('./gemini-acp.run.js').AcpRun | null, aborted: boolean, cwd: string }>} */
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
  if (bypassing || permissionMode === 'bypassPermissions') return 'auto';
  if (permissionMode === 'acceptEdits') return 'accept-edits';
  if (permissionMode === 'plan') return 'plan';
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
    if (kit.aside) servers.push({ name: 'aside', command: kit.aside.command, args: kit.aside.args, env: [] });
  } else if (localNaru) {
    // A run outside a chat (no kit): naru's file card still works.
    servers.push({ name: 'naru', command: localNaru.command, args: localNaru.args, env: [] });
  }
  return servers;
}

/**
 * naru (native-commands.md 단계 A): agy's own `/schedule` runs a timer inside the
 * agy process, which ends with the run — naru's schedule survives restarts. The
 * user's text is kept; naru's note in front also stops agy expanding the command
 * (agy only takes a prompt that starts with `/` as a command, measured).
 */
export const AGY_SCHEDULE_CONTEXT = 'The user typed agy\'s /schedule command. Do not use your own schedule tool (it stops when this run ends): set it up with naru\'s schedule_message tool (repeat/every_minutes for repeating ones), or show them with list_scheduled when nothing follows /schedule.';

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
 * @param {{ runKey: string, sessionId: () => (string | null), onCommands?: (commands: any[]) => void, onContextWindow?: (size: number) => void, answersForToolCall?: (toolCallId: string) => Record<string, string> | null }} options
 */
export function createAcpMessageMapper({
  runKey,
  sessionId,
  onCommands = (_commands) => {},
  onContextWindow = (_size) => {},
  answersForToolCall = (_toolCallId) => null,
  model = null,
}) {
  let segment = 0;
  let textOpen = false;
  let thoughtSegment = 0;
  let thoughtText = '';
  const tools = new Map();
  const finished = new Set();
  let sawTool = false;
  let sawTodoTool = false;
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
    if (!textOpen) return;
    textOpen = false;
    segment += 1;
    out.push(base({ kind: 'stream_end' }));
  };

  return {
    get sawTool() { return sawTool; },
    end() {
      const out = [];
      closeThought();
      closeText(out);
      return out;
    },
    map(update) {
      const out = [];
      switch (update?.sessionUpdate) {
        case 'agent_message_chunk': {
          const text = update.content?.type === 'text' ? update.content.text : '';
          if (text) {
            closeThought();
            textOpen = true;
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
            onContextWindow(reportedTotal);
          }
          const total = Number.isFinite(reportedTotal) && reportedTotal > 0
            ? reportedTotal
            : getReportedGeminiContextWindow(sessionId());
          if (Number.isFinite(used) && used > 0) {
            out.push(base({ kind: 'status', text: 'token_budget', tokenBudget: { used, ...(Number.isFinite(total) && total > 0 ? { total, ...agyAutoCompactField(total, model) } : {}) } }));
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
  const info = agyInfoCommand(command);
  if (info && !normalizeAttachmentDescriptors(images).length && !normalizeAttachmentDescriptors(files).length) {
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
  // The bridge's address and token in agy's own environment too: agy hands it to the MCP
  // servers it starts, so a `naru` entry still in agy's config (an older naru put one
  // there) also reaches this run's tools rather than its file tool alone.
  if (kit) Object.assign(env, kit.bridge.env);
  const bypassing = Boolean(skipPermissions || toolsSettings?.skipPermissions || permissionMode === 'bypassPermissions');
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
  const entry = { run: null, aborted: false, cwd: workingDir };
  const registerKey = () => sessionId || capturedSessionId || runKey;
  activeGeminiRuns.set(registerKey(), entry);

  const answeredQuestions = new Map();
  let pendingContextWindow = null;
  const mapper = createAcpMessageMapper({
    runKey,
    sessionId: socketSessionId,
    model: resolvedModel,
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

  const onPermission = async ({ toolCall, options: choices }) => {
    const pick = (test) => choices.find((choice) => test(String(choice?.kind ?? ''), String(choice?.optionId ?? '')));
    const allowOnce = pick((kind, id) => kind === 'allow_once') ?? pick((kind, id) => /allow/.test(kind) || /allow/.test(id));
    const allowAlways = pick((kind) => kind === 'allow_always');
    const reject = pick((kind) => kind === 'reject_once') ?? pick((kind, id) => /reject|deny/.test(kind) || /deny|reject/.test(id));
    const args = toolCall?.args ?? toolCall?.rawInput ?? {};
    // naru's own tools ask on their own card (the bridge), Aside is the user's own browser.
    const mcpServer = toolCall?.name === 'call_mcp_tool' ? String(args?.ServerName ?? '') : readAcpMcpToolName(toolCall?.name)?.server ?? '';
    const isNaruTool = ['naru', 'aside'].includes(mcpServer);
    if (bypassing || isNaruTool) return allowOnce?.optionId ?? null;
    const { toolName, toolInput } = mapAgyToolCall(toolCall?.name, args);
    const decision = await askGeminiApproval(ws, socketSessionId(), toolName, toolInput, sessionId || null);
    if (!decision?.allow) return reject?.optionId ?? null;
    return (decision.rememberEntry && allowAlways ? allowAlways : allowOnce)?.optionId ?? null;
  };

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
  try {
    // naru (docs/specs/multi-account.md): retry in-place if a backup Google
    // account is available when the active account hits its quota wall.
    for (;;) {
      failure = null;
      result = null;
      try {
        const run = await startAcpRun({
          cliPath,
          env,
          cwd: workingDir,
          resumeId: capturedSessionId || null,
          mcpServers: buildAcpMcpServers(kit),
          systemAppend: kit?.instructions || null,
          additionalDirectories: collectAttachmentDirs(images, files, workingDir),
          modeId: acpModeFor(permissionMode, bypassing),
          modelIds: acpModelIdsFor(resolvedModel, effort),
          prompt: promptBlocks(promptText, images, files),
          onUpdate: (update) => { for (const message of mapper.map(update)) send(message); },
          onPermission,
          onElicitation,
        });
        entry.run = run;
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
        break;
      } catch (error) {
        entry.run?.close();
        entry.run = null;
        if (entry.aborted) {
          failure = error;
          break;
        }
        const failText = explainAgyFailure(error?.message || String(error));
        if (isAgyQuotaStop(failText) && typeof context?.tryRotateOnLimit === 'function') {
          const rotation = await context.tryRotateOnLimit({
            model: resolvedModel || null,
            resetsAtMs: null,
            limitWindow: null,
          }).catch(() => null);
          if (rotation?.rotated && rotation.toAlias) {
            const fromLabel = rotation.fromAlias ? `${rotation.fromAlias} 계정` : '이전 계정';
            send(createNormalizedMessage({
              kind: 'status',
              text: `${fromLabel} 한도 도달 → ${rotation.toAlias} 계정으로 자동 전환해 이어서 진행합니다.`,
              sessionId: socketSessionId(),
              provider: 'gemini',
            }));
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
    entry.run?.close();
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
          resetsAtMs: exhaustedReset?.resetsAtMs ?? null,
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
  void geminiPlanUsage.refreshInBackground({ force: true });
  send(createCompleteMessage({ provider: 'gemini', sessionId: sessionId || capturedSessionId || null, exitCode: 0 }));
  notify(null);
}

function abortGeminiSession(sessionId) {
  const entry = activeGeminiRuns.get(sessionId);
  if (!entry) {
    return false;
  }
  entry.aborted = true;
  activeGeminiRuns.delete(sessionId);
  void entry.run?.cancel();
  for (const approval of [...pendingGeminiApprovals.values()]) {
    if (approval.sessionId === sessionId || approval.appSessionId === sessionId) approval.resolve(null);
  }
  return true;
}

/** A message sent while Gemini works joins the work in progress (a second ACP prompt, measured). */
async function steerGeminiSession(sessionId, command, options = {}) {
  const entry = activeGeminiRuns.get(sessionId);
  if (!entry?.run || entry.aborted) return null;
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
  },
  stopAllForShutdown() {
    for (const sessionId of [...activeGeminiRuns.keys()]) abortGeminiSession(sessionId);
  },
};

export {
  runGemini as spawnGemini,
  abortGeminiSession,
  isGeminiSessionActive,
  getActiveGeminiSessions,
};
