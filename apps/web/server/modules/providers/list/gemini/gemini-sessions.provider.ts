import fsSync, { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

import { sessionsDb } from '@/modules/database/index.js';
import {
  forkAgySessionWithTranscript,
  resolveAgyEditAnchor,
} from '@/modules/providers/list/gemini/gemini-fork.provider.js';
import {
  extractGeminiCheckpointTokenUsage,
  extractGeminiEntryTokenUsage,
} from '@/modules/providers/services/provider-token-usage.service.js';
import { getGlobalImageAssetsDir, parseFilesInputTag, parseImagesInputTag } from '@/shared/image-attachments.js';
import type { IProviderSessions } from '@/shared/interfaces.js';
import type { AnyRecord, CompactionInfo, FetchHistoryOptions, FetchHistoryResult, NormalizedMessage } from '@/shared/types.js';
import { AppError, createNormalizedMessage, generateMessageId, readObjectRecord, sliceTailPage } from '@/shared/utils.js';
import { stripNaruContext } from '@/shared/naru-context.js';
import { prepareTranscriptMessages } from '@/shared/message-unification.js';

const PROVIDER = 'gemini';

type GeminiHistoryResult = {
  messages: AnyRecord[];
  tokenUsage?: unknown;
};

const AGY_MCP_TOOL = 'call_mcp_tool';
/** The tool name naru's chat renders as a file card (the same one Claude's own send_file uses). */
const NARU_SEND_FILE_TOOL = 'mcp__naru__send_file';

/** agy writes a tool argument as a JSON-encoded string in the transcript and plainly in the stream. */
function readAgyArgument(value: unknown): unknown {
  if (typeof value !== 'string') {
    return value;
  }
  const trimmed = value.trim();
  if (!trimmed || !/^["[{]/.test(trimmed)) {
    return value;
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

/** Unwraps every JSON-encoded argument value agy wrote in a transcript row. */
function unwrapAgyArgs(parameters: unknown): Record<string, unknown> {
  const raw = readObjectRecord(readAgyArgument(parameters));
  if (!raw) {
    return {};
  }
  const unwrapped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    unwrapped[key] = readAgyArgument(value);
  }
  return unwrapped;
}

function pickString(args: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = args[key];
    if (typeof value === 'string' && value.length > 0) {
      return value;
    }
  }
  return '';
}

function normalizeAgyTodoStatus(status: unknown): 'completed' | 'in_progress' | 'pending' {
  if (status === 'done' || status === 'completed') {
    return 'completed';
  }
  if (status === 'in_progress') {
    return 'in_progress';
  }
  return 'pending';
}

function normalizeAgyQuestions(rawQuestions: unknown): Array<{
  question: string;
  options: Array<{ label: string }>;
  multiSelect?: boolean;
}> {
  let parsedQuestions = rawQuestions;
  if (typeof parsedQuestions === 'string') {
    const trimmed = parsedQuestions.trim();
    if (!trimmed.startsWith('[')) {
      return [];
    }
    try {
      parsedQuestions = JSON.parse(trimmed);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsedQuestions)) {
    return [];
  }
  const questions: Array<{ question: string; options: Array<{ label: string }>; multiSelect?: boolean }> = [];
  for (const entry of parsedQuestions) {
    const record = readObjectRecord(entry);
    const question = typeof record?.question === 'string' ? record.question : '';
    if (!question) {
      continue;
    }
    const rawOptions = Array.isArray(record?.options) ? record.options : [];
    const options = rawOptions
      .map((opt) => {
        if (typeof opt === 'string') {
          return { label: opt };
        }
        const optRecord = readObjectRecord(opt);
        return typeof optRecord?.label === 'string' ? { label: optRecord.label } : null;
      })
      .filter((opt): opt is { label: string } => opt !== null);
    questions.push({
      question,
      options,
      ...(record?.is_multi_select || record?.multiSelect ? { multiSelect: true } : {}),
    });
  }
  return questions;
}

/**
 * What one agy tool step is, in naru's terms.
 *
 * - naru (2026-11-22, specs/gemini-agy.md D-2): every MCP call arrives as
 *   `call_mcp_tool`, with the server and tool buried in its arguments. naru's
 *   own send-file server is mapped to the tool name the chat draws a file card
 *   for; any other MCP tool reads as `<server>/<tool>`.
 * - naru (2026-11-27): agy's built-in tools (`read_file`, `edit_file`,
 *   `write_file`, `run_command`, `update_steps`, etc.) are mapped onto the
 *   canonical tool names the chat UI and turn summary already understand, so
 *   Gemini conversations get the same compact rows, diff cards, hidden read
 *   dumps and turn counts as Claude and Codex instead of raw JSON blocks.
 */
/** `mcp_<server>_<tool>` (agy's ACP names; a server name has no underscore) → its parts. */
export function readAcpMcpToolName(name: unknown): { server: string; tool: string } | null {
  const match = /^mcp_([A-Za-z0-9-]+)_(.+)$/.exec(typeof name === 'string' ? name : '');
  return match ? { server: match[1], tool: match[2] } : null;
}

export function mapAgyToolCall(
  rawName: unknown,
  parameters: unknown,
): { toolName: string; toolInput: unknown } {
  const name = typeof rawName === 'string' && rawName ? rawName : 'Tool';
  const args = unwrapAgyArgs(parameters);

  if (name === AGY_MCP_TOOL) {
    const server = String(args.ServerName ?? '');
    const tool = String(args.ToolName ?? '');
    const mcpArgs = readObjectRecord(args.Arguments) ?? args.Arguments ?? {};

    if (server === 'naru' && tool === 'send_file') {
      return { toolName: NARU_SEND_FILE_TOOL, toolInput: mcpArgs };
    }
    // naru (provider-parity, 2026-11-30): MCP tools read `mcp__<server>__<tool>` as they
    // do for Claude and Codex, so naru's own tools get their cards (speak → the play
    // button, request_browser_login → the login card) and every tool row reads alike.
    return { toolName: server && tool ? `mcp__${server}__${tool}` : name, toolInput: mcpArgs };
  }

  // naru (native-commands.md step C): agy's ACP server names an MCP call `mcp_<server>_<tool>`
  // with the tool's own arguments.
  const acpMcp = readAcpMcpToolName(name);
  if (acpMcp) {
    const toolName = `mcp__${acpMcp.server}__${acpMcp.tool}`;
    return { toolName, toolInput: args };
  }

  if (name === 'read_file' || name === 'view_file') {
    const filePath = pickString(args, 'Path', 'AbsolutePath', 'path', 'file_path');
    return { toolName: 'Read', toolInput: { file_path: filePath } };
  }

  if (name === 'edit_file' || name === 'replace_file_content') {
    const filePath = pickString(args, 'Path', 'TargetFile', 'path', 'file_path');
    const oldString = pickString(args, 'Target', 'TargetContent', 'old_string');
    const newString = pickString(args, 'Replacement', 'ReplacementContent', 'new_string');
    return {
      toolName: 'Edit',
      toolInput: { file_path: filePath, old_string: oldString, new_string: newString },
    };
  }

  if (name === 'multi_replace_file_content') {
    const filePath = pickString(args, 'TargetFile', 'Path', 'path', 'file_path');
    const chunks = Array.isArray(args.ReplacementChunks) ? args.ReplacementChunks : [];
    const oldParts: string[] = [];
    const newParts: string[] = [];
    for (const chunk of chunks) {
      const record = readObjectRecord(chunk);
      if (!record) continue;
      oldParts.push(typeof record.TargetContent === 'string' ? record.TargetContent : '');
      newParts.push(typeof record.ReplacementContent === 'string' ? record.ReplacementContent : '');
    }
    return {
      toolName: 'Edit',
      toolInput: {
        file_path: filePath,
        old_string: oldParts.join('\n...\n'),
        new_string: newParts.join('\n...\n'),
      },
    };
  }

  if (name === 'write_file' || name === 'write_to_file') {
    const filePath = pickString(args, 'Path', 'TargetFile', 'path', 'file_path');
    const content = pickString(args, 'Content', 'CodeContent', 'content');
    return { toolName: 'Write', toolInput: { file_path: filePath, content } };
  }

  if (name === 'run_command') {
    const command = pickString(args, 'CommandLine', 'Command', 'command');
    const description = pickString(args, 'toolSummary', 'Description', 'description');
    return {
      toolName: 'Bash',
      toolInput: description ? { command, description } : { command },
    };
  }

  if (name === 'grep_search') {
    const pattern = pickString(args, 'Query', 'pattern');
    const searchPath = pickString(args, 'SearchPath', 'path');
    return {
      toolName: 'Grep',
      toolInput: searchPath ? { pattern, path: searchPath } : { pattern },
    };
  }

  if (name === 'find_by_name' || name === 'list_dir') {
    const pattern = pickString(args, 'Pattern', 'pattern') || '*';
    const searchPath = pickString(args, 'SearchDirectory', 'DirectoryPath', 'path');
    return {
      toolName: 'Glob',
      toolInput: searchPath ? { pattern, path: searchPath } : { pattern },
    };
  }

  if (name === 'search_web') {
    return { toolName: 'WebSearch', toolInput: { query: pickString(args, 'query', 'Query') } };
  }

  if (name === 'read_url_content') {
    return { toolName: 'WebFetch', toolInput: { url: pickString(args, 'Url', 'url') } };
  }

  if (name === 'update_steps') {
    const steps = Array.isArray(args.steps) ? args.steps : [];
    const todos = steps
      .map((step) => {
        const record = readObjectRecord(step);
        const content = typeof record?.title === 'string'
          ? record.title
          : typeof record?.content === 'string'
            ? record.content
            : '';
        return content ? { content, status: normalizeAgyTodoStatus(record?.status) } : null;
      })
      .filter((item): item is { content: string; status: 'completed' | 'in_progress' | 'pending' } => item !== null);
    return { toolName: 'TodoWrite', toolInput: { todos } };
  }

  if (name === 'invoke_subagent') {
    const subagentType = pickString(args, 'TypeName', 'subagent_type') || 'Agent';
    const description = pickString(args, 'Role', 'description');
    const prompt = pickString(args, 'Prompt', 'prompt');
    const model = pickString(args, 'Model', 'model');
    return {
      toolName: 'Task',
      toolInput: {
        subagent_type: subagentType,
        ...(description ? { description } : {}),
        ...(prompt ? { prompt } : {}),
        ...(model && model !== 'inherit' ? { model } : {}),
      },
    };
  }

  if (name === 'ask_question') {
    return {
      toolName: 'AskUserQuestion',
      toolInput: { questions: normalizeAgyQuestions(args.questions) },
    };
  }

  return { toolName: name, toolInput: args };
}

/**
 * Drops agy's leading `Created At / Completed At` lines from shell output so
 * expanded command rows start straight at the exit status and output.
 */
export function stripAgyTimingPreamble(output: string): string {
  // agy can write the pair more than once (seen twice on an MCP call, 2026-11-30).
  return output.replace(/^(?:(?:Created At|Completed At):[^\n]*\n)+/, '');
}

/**
 * The file descriptor naru's send-file server answered with, without agy's
 * "Created At / Completed At" preamble — the chat's card parses the JSON itself.
 */
export function readSendFileResult(output: string): string {
  const match = /\{"sent":\s*true[\s\S]*?\}/.exec(output);
  return match ? match[0] : output;
}

export function formatAgyToolOutput(toolName: string, rawOutput: string): string {
  if (toolName === NARU_SEND_FILE_TOOL) {
    return readSendFileResult(rawOutput);
  }
  // naru's other tools answer JSON the chat's cards parse (speak, request_browser_login),
  // and agy's ask_question answers start after the same timing preamble (`A1: …`).
  if (toolName === 'Bash' || toolName === 'AskUserQuestion' || toolName.startsWith('mcp__')) {
    return stripAgyTimingPreamble(rawOutput);
  }
  return rawOutput;
}

const AGY_MEDIA_MIME_PREFIX = 'image/';

/**
 * Pictures one agy step read or produced.
 *
 * naru (2026-11-22, specs/gemini-agy.md D-1): agy keeps its own copy of every
 * image a step handled (a screenshot it took, a picture it generated, an image
 * it read) under the conversation's `logs/media` folder and names it in the
 * transcript's `media` array. The live stream carries none of this — the tool's
 * `tool_info` comes through empty — so the transcript is the only place naru can
 * learn about them, and the chat used to show nothing but "Showing binary file
 * of type image/png".
 */
function readAgyMediaPaths(media: unknown): string[] {
  if (!Array.isArray(media)) {
    return [];
  }

  const paths: string[] = [];
  for (const item of media) {
    const record = readObjectRecord(item);
    const uri = typeof record?.uri === 'string' ? record.uri.trim() : '';
    const mime = typeof record?.mime_type === 'string' ? record.mime_type : '';
    if (!uri || (mime && !mime.startsWith(AGY_MEDIA_MIME_PREFIX))) {
      continue;
    }
    try {
      paths.push(uri.startsWith('file://') ? fileURLToPath(uri) : uri);
    } catch {
      // A uri naru cannot turn into a path is skipped rather than shown broken.
    }
  }
  return paths;
}

/**
 * Brings an agy picture into naru's asset folder, which is the only place the
 * chat's image route serves from (and the folder the hub relays between
 * computers). Cloned where the filesystem supports it, so a screenshot does not
 * cost twice the disk, and skipped when the copy is already there.
 */
async function importAgyMediaAsset(
  sourcePath: string,
  conversationId: string,
  assetsDir: string,
): Promise<string | null> {
  const safeId = conversationId.replace(/[^A-Za-z0-9._-]/g, '');
  const assetName = `agy-${safeId}-${path.basename(sourcePath)}`;
  const targetPath = path.join(assetsDir, assetName);

  try {
    if (fsSync.existsSync(targetPath)) {
      return targetPath;
    }
    await fs.mkdir(assetsDir, { recursive: true });
    await fs.copyFile(sourcePath, targetPath, fsConstants.COPYFILE_FICLONE);
    return targetPath;
  } catch {
    return null;
  }
}

function extractAgyUserRequest(rawContent: string): string {
  const match = rawContent.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  if (match) {
    // naru-kit: naru's own instructions ride in front of the prompt; the user did not write them.
    return stripNaruContext(match[1]).trim();
  }
  return stripNaruContext(rawContent)
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
    .replace(/<USER_SETTINGS>[\s\S]*?<\/USER_SETTINGS>/gi, '')
    .trim();
}

function extractGeminiTextContent(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }

  if (!Array.isArray(content)) {
    return '';
  }

  return content
    .map((part) => {
      if (typeof part === 'string') {
        return part;
      }
      if (!part || typeof part !== 'object') {
        return '';
      }

      const record = part as AnyRecord;
      if (typeof record.text === 'string') {
        return record.text;
      }

      return '';
    })
    .filter(Boolean)
    .join('\n');
}

/**
 * Builds the session's latest context-window usage from an agy transcript row,
 * sharing the same calculation and context-window resolution as `/token-usage`
 * so live ACP updates, history refreshes and mobile views stay consistent.
 */
export function buildGeminiTokenUsage(
  tokens: unknown,
  options: {
    providerSessionId?: string | null;
    model?: string | null;
    reportedContextWindow?: number;
  } = {},
) {
  return extractGeminiEntryTokenUsage(tokens, options) ?? undefined;
}

function extractUserAttachments(
  text: string,
  role: 'user' | 'assistant',
): {
  text: string;
  images?: Array<{ path: string; name?: string }>;
  files?: Array<{ path: string; name?: string }>;
} {
  if (role !== 'user') {
    return { text };
  }

  const parsedImages = parseImagesInputTag(text);
  const parsedFiles = parseFilesInputTag(parsedImages.text);
  return {
    text: parsedFiles.text,
    images: parsedImages.attachments.length > 0 ? parsedImages.attachments : undefined,
    files: parsedFiles.attachments.length > 0 ? parsedFiles.attachments : undefined,
  };
}

/** The conversation id in an agy transcript path (`…/brain/<id>/.system_generated/logs/transcript.jsonl`). */
function readAgyConversationId(sessionFilePath: string): string {
  const match = sessionFilePath.replace(/\\/g, '/').match(/\/brain\/([^/]+)\/\.system_generated\//);
  return match ? match[1] : '';
}

/**
 * Prefers agy's untruncated `transcript_full.jsonl` when it sits beside
 * `transcript.jsonl`, so long assistant replies and tool outputs do not show
 * `<truncated ...>` placeholders after reload.
 */
export function resolveAgyTranscriptPath(sessionFilePath: string): string {
  if (path.basename(sessionFilePath) !== 'transcript.jsonl') {
    return sessionFilePath;
  }
  const fullPath = path.join(path.dirname(sessionFilePath), 'transcript_full.jsonl');
  return fsSync.existsSync(fullPath) ? fullPath : sessionFilePath;
}

/** The transcript agy writes for one conversation. */
export function agyTranscriptPathFor(conversationId: string): string {
  return path.join(
    os.homedir(),
    '.gemini',
    'antigravity-cli',
    'brain',
    conversationId,
    '.system_generated',
    'logs',
    'transcript.jsonl',
  );
}

export type AgyTurnImageRow = {
  id: string;
  timestamp: string | null;
  images: Array<{ path: string; name?: string }>;
};

/**
 * Per-step picture rows a finished turn produced, carrying the same
 * `agy_step_<n>_media` IDs as history so the post-turn reload deduplicates 1:1.
 */
export async function collectAgyTurnImageRows(
  conversationId: string,
  minStepIndex: number,
  options: { assetsDir?: string; transcriptPath?: string; waitMs?: number } = {},
): Promise<AgyTurnImageRow[]> {
  const basePath = options.transcriptPath ?? agyTranscriptPathFor(conversationId);
  const assetsDir = options.assetsDir ?? getGlobalImageAssetsDir();
  const deadline = Date.now() + (options.waitMs ?? 2_000);

  for (;;) {
    const transcriptPath = resolveAgyTranscriptPath(basePath);
    const stepEntries: Array<{ stepIndex: number; timestamp: string | null; sources: string[] }> = [];
    try {
      const lines = (await fs.readFile(transcriptPath, 'utf8')).split('\n');
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) {
          continue;
        }
        let entry: AnyRecord;
        try {
          entry = JSON.parse(trimmed) as AnyRecord;
        } catch {
          continue;
        }
        const stepIndex = Number(entry.step_index);
        if (!Number.isFinite(stepIndex) || stepIndex < minStepIndex) {
          continue;
        }
        const sources = readAgyMediaPaths(entry.media);
        if (sources.length > 0) {
          const ts = typeof entry.created_at === 'string'
            ? entry.created_at
            : typeof entry.timestamp === 'string'
              ? entry.timestamp
              : null;
          stepEntries.push({ stepIndex, timestamp: ts, sources });
        }
      }
    } catch {
      // The transcript is not readable yet.
    }

    if (stepEntries.length > 0) {
      const rows: AgyTurnImageRow[] = [];
      for (const item of stepEntries) {
        const images: Array<{ path: string; name?: string }> = [];
        for (const source of item.sources) {
          const assetPath = await importAgyMediaAsset(source, conversationId, assetsDir);
          if (assetPath) {
            images.push({ path: assetPath, name: path.basename(source) });
          }
        }
        if (images.length > 0) {
          rows.push({
            id: `agy_step_${item.stepIndex}_media`,
            timestamp: item.timestamp,
            images,
          });
        }
      }
      return rows;
    }

    if (Date.now() >= deadline) {
      return [];
    }
    await new Promise((resolve) => { setTimeout(resolve, 250); });
  }
}

/**
 * Pictures the steps of one finished turn produced, ready for the chat.
 *
 * naru (2026-11-22, specs/gemini-agy.md D-1): the live `stream-json` events
 * carry no picture at all — agy names them only in the transcript it writes as
 * the turn ends. So the runtime asks here once the process exits, waiting
 * briefly for that file to catch up, and the chat shows them without a reload.
 */
export async function collectAgyTurnImages(
  conversationId: string,
  minStepIndex: number,
  options: { assetsDir?: string; transcriptPath?: string; waitMs?: number } = {},
): Promise<Array<{ path: string; name?: string }>> {
  const rows = await collectAgyTurnImageRows(conversationId, minStepIndex, options);
  return rows.flatMap((row) => row.images);
}

function formatGeminiCompactionText(compact: CompactionInfo): string {
  if (compact.phase === 'running') {
    return 'Compacting conversation…';
  }
  if (compact.phase === 'failed') {
    return `Compaction failed${compact.error ? `: ${compact.error}` : ''}`;
  }
  const parts = ['Compacted'];
  if (compact.trigger) {
    parts.push(compact.trigger);
  }
  const formatCount = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1_000 ? `${Math.round(n / 1_000)}k` : String(n));
  if (compact.preTokens && compact.preTokens > 0) {
    parts.push(compact.postTokens && compact.postTokens > 0
      ? `${formatCount(compact.preTokens)} → ${formatCount(compact.postTokens)} tokens`
      : `${formatCount(compact.preTokens)} tokens`);
  }
  return parts.join(' · ');
}

export type AgyTurnCompaction = {
  id: string;
  timestamp: string | null;
  summary: string;
  preTokens?: number;
  postTokens?: number;
};

/**
 * Reads a `CHECKPOINT` entry written by `agy` during a finished turn (such as
 * `/compact`). Like generated images, `agy acp` does not stream checkpoint
 * summaries over ACP updates — it only persists them to the transcript.
 */
export async function collectAgyTurnCompaction(
  conversationId: string,
  minStepIndex: number,
  options: { transcriptPath?: string; waitMs?: number } = {},
): Promise<AgyTurnCompaction | null> {
  const basePath = options.transcriptPath ?? agyTranscriptPathFor(conversationId);
  const waitMs = options.waitMs ?? 2_000;
  const deadline = Date.now() + waitMs;

  for (;;) {
    const readablePath = resolveReadableAgyTranscriptPath(basePath);
    try {
      const lines = (await fs.readFile(readablePath, 'utf8')).split('\n');
      let match: AgyTurnCompaction | null = null;
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let entry: AnyRecord;
        try {
          entry = JSON.parse(trimmed) as AnyRecord;
        } catch {
          continue;
        }
        if (entry.type !== 'CHECKPOINT') continue;
        const stepIndex = Number(entry.step_index);
        if (!Number.isFinite(stepIndex) || stepIndex < minStepIndex) continue;
        const summary = typeof entry.content === 'string' ? entry.content.trim() : '';
        const preTokens = (Number(entry.input_tokens) || 0) + (Number(entry.cache_read_tokens) || 0);
        const postTokens = Number(entry.output_tokens) || 0;
        const ts = typeof entry.created_at === 'string'
          ? entry.created_at
          : typeof entry.timestamp === 'string'
            ? entry.timestamp
            : null;
        match = {
          id: `agy_step_${stepIndex}`,
          timestamp: ts,
          summary,
          ...(preTokens > 0 ? { preTokens } : {}),
          ...(postTokens > 0 ? { postTokens } : {}),
        };
      }
      if (match) {
        return match;
      }
    } catch {
      // Transcript may not be flushed yet.
    }
    if (Date.now() >= deadline) {
      return null;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** Exported for the providers tests, which read a transcript without the sessions table. */
export async function readAgyTranscriptMessages(
  sessionFilePath: string,
  options: { assetsDir?: string } = {},
): Promise<GeminiHistoryResult> {
  return getGeminiJsonlSessionMessages(sessionFilePath, options.assetsDir ?? getGlobalImageAssetsDir());
}

/**
 * agy writes both a compact `transcript.jsonl` (which truncates long responses
 * and tool payloads with `<truncated N bytes>`) and a sibling
 * `transcript_full.jsonl` with the complete text. Prefer the full file when it
 * sits beside `transcript.jsonl` so long Gemini replies never show cut-off text.
 */
function resolveReadableAgyTranscriptPath(sessionFilePath: string): string {
  if (path.basename(sessionFilePath) === 'transcript.jsonl') {
    const fullPath = path.join(path.dirname(sessionFilePath), 'transcript_full.jsonl');
    if (fsSync.existsSync(fullPath)) {
      return fullPath;
    }
  }
  return sessionFilePath;
}

async function getGeminiJsonlSessionMessages(
  sessionFilePath: string,
  assetsDir: string,
): Promise<GeminiHistoryResult> {
  const messages: AnyRecord[] = [];
  let tokenUsage: AnyRecord | undefined;
  const pendingToolCallIds: string[] = [];
  const pendingToolNames: string[] = [];
  const conversationId = readAgyConversationId(sessionFilePath);
  const readablePath = resolveReadableAgyTranscriptPath(sessionFilePath);
  // Guard against transcripts where overlapping runs wrote colliding step_index
  // numbers: keep `agy_step_<n>` for the first occurrence and disambiguate
  // collisions so every row keeps a unique ID (docs/specs/gemini-duplicate-fix.md S2).
  const seenStepIndices = new Map<number, number>();
  const allocateStepId = (stepIndex: unknown): string | undefined => {
    if (typeof stepIndex !== 'number') {
      return undefined;
    }
    const seen = seenStepIndices.get(stepIndex) ?? 0;
    seenStepIndices.set(stepIndex, seen + 1);
    return seen === 0 ? `agy_step_${stepIndex}` : `agy_step_${stepIndex}_dup_${seen}`;
  };

  try {
    const fileStream = fsSync.createReadStream(readablePath);
    const lineReader = readline.createInterface({
      input: fileStream,
      crlfDelay: Infinity,
    });

    for await (const line of lineReader) {
      const trimmed = line.trim();
      if (!trimmed) {
        continue;
      }

      let entry: AnyRecord;
      try {
        entry = JSON.parse(trimmed) as AnyRecord;
      } catch {
        continue;
      }

      if (entry.$set) {
        continue;
      }

      // naru (2026-12-16): a tool call's results are the GENERIC steps right
      // after its PLANNER_RESPONSE, matched in order (the transcript carries no
      // call ids). A call left without one (stopped by the user, or lost to a
      // restart) must not hold its place: drop it when the next response or
      // message starts, or every later card shows its neighbour's result.
      if (entry.type === 'USER_INPUT' || entry.type === 'PLANNER_RESPONSE') {
        pendingToolCallIds.length = 0;
        pendingToolNames.length = 0;
      }

      // Antigravity CLI (`agy`) transcript.jsonl format
      if (entry.type === 'USER_INPUT') {
        if (entry.source && entry.source !== 'USER_EXPLICIT') {
          continue;
        }
        const rawText = typeof entry.content === 'string' ? entry.content : extractGeminiTextContent(entry.content);
        const textContent = extractAgyUserRequest(rawText);
        if (textContent) {
          messages.push({
            type: 'message',
            uuid: allocateStepId(entry.step_index),
            message: { role: 'user', content: textContent },
            timestamp: entry.created_at || entry.timestamp || null,
          });
        }
        continue;
      }

      if (entry.type === 'PLANNER_RESPONSE') {
        const stepId = allocateStepId(entry.step_index) ?? generateMessageId('agy');
        const ts = entry.created_at || entry.timestamp || null;

        if (typeof entry.thinking === 'string' && entry.thinking.trim()) {
          messages.push({
            type: 'thinking',
            uuid: `${stepId}_thinking`,
            message: { role: 'assistant', content: entry.thinking.trim() },
            timestamp: ts,
            isReasoning: true,
          });
        }

        if (Array.isArray(entry.tool_calls)) {
          entry.tool_calls.forEach((call: AnyRecord, idx: number) => {
            const callId = `${stepId}_tool_${idx}`;
            pendingToolCallIds.push(callId);
            const mapped = mapAgyToolCall(call?.name, call?.args);
            pendingToolNames.push(mapped.toolName);
            messages.push({
              type: 'tool_use',
              uuid: callId,
              timestamp: ts,
              toolName: mapped.toolName,
              toolInput: mapped.toolInput,
              toolCallId: callId,
            });
          });
        }

        const responseText = typeof entry.response === 'string'
          ? entry.response
          : typeof entry.content === 'string'
            ? entry.content
            : '';
        if (responseText.trim()) {
          messages.push({
            type: 'message',
            uuid: stepId,
            message: { role: 'assistant', content: responseText },
            timestamp: ts,
          });
        }

        const usage = buildGeminiTokenUsage(entry, {
          providerSessionId: conversationId || undefined,
          model: typeof entry.model === 'string' ? entry.model : undefined,
        });
        if (usage) {
          tokenUsage = usage;
        }
        continue;
      }

      // Antigravity CLI (`agy`) writes compaction checkpoints as `CHECKPOINT`
      // steps carrying the full progress summary. Surface them as the same
      // compaction row + folded summary Claude produces, and reset tokenUsage
      // so the context meter drops immediately after `/compact`.
      if (entry.type === 'CHECKPOINT') {
        pendingToolCallIds.length = 0;
        pendingToolNames.length = 0;
        const stepId = allocateStepId(entry.step_index) ?? generateMessageId('agy');
        const ts = entry.created_at || entry.timestamp || null;
        const summary = typeof entry.content === 'string' ? entry.content.trim() : '';
        const prevMessage = messages[messages.length - 1];
        const prevUserText = prevMessage?.message?.role === 'user' && typeof prevMessage.message.content === 'string'
          ? prevMessage.message.content.trim()
          : '';
        const trigger: 'manual' | 'auto' = /^\/compact(?:\s|$)/i.test(prevUserText) ? 'manual' : 'auto';
        const preTokens = Number((tokenUsage as AnyRecord | undefined)?.used)
          || ((Number(entry.input_tokens) || 0) + (Number(entry.cache_read_tokens) || 0))
          || undefined;
        const postTokens = Number(entry.output_tokens) || undefined;
        const compact: CompactionInfo = {
          phase: 'done',
          trigger,
          ...(preTokens ? { preTokens } : {}),
          ...(postTokens ? { postTokens } : {}),
        };
        messages.push({
          type: 'compaction',
          uuid: stepId,
          timestamp: ts,
          compact,
          content: formatGeminiCompactionText(compact),
          ...(summary ? { summary } : {}),
        });
        const checkpointUsage = extractGeminiCheckpointTokenUsage(entry, {
          providerSessionId: conversationId || undefined,
          model: typeof entry.model === 'string' ? entry.model : undefined,
        });
        if (checkpointUsage) {
          tokenUsage = checkpointUsage;
        }
        continue;
      }

      if (entry.type === 'GENERIC' && entry.source === 'MODEL' && pendingToolCallIds.length > 0) {
        const callId = pendingToolCallIds.shift() || '';
        const toolName = pendingToolNames.shift() || '';
        const rawOutput = typeof entry.content === 'string' ? entry.content : extractGeminiTextContent(entry.content);
        // D-2 / Bash: strip agy's timing preamble from shell output and send-file descriptors.
        const output = formatAgyToolOutput(toolName, rawOutput);
        const stepId = allocateStepId(entry.step_index);
        const ts = entry.created_at || entry.timestamp || null;
        messages.push({
          type: 'tool_result',
          uuid: stepId,
          timestamp: ts,
          toolCallId: callId,
          output,
          isError: entry.status === 'ERROR',
        });

        // D-1: the step's pictures, as an assistant row the chat can show.
        const mediaPaths = readAgyMediaPaths(entry.media);
        if (mediaPaths.length > 0 && conversationId) {
          const images: Array<{ path: string; name?: string }> = [];
          for (const mediaPath of mediaPaths) {
            const assetPath = await importAgyMediaAsset(mediaPath, conversationId, assetsDir);
            if (assetPath) {
              images.push({ path: assetPath, name: path.basename(mediaPath) });
            }
          }
          if (images.length > 0) {
            messages.push({
              type: 'message',
              uuid: stepId ? `${stepId}_media` : undefined,
              message: { role: 'assistant', content: '' },
              timestamp: ts,
              images,
            });
          }
        }
        continue;
      }

    }
  } catch {
    return { messages: [] };
  }

  return { messages, tokenUsage };
}

async function getGeminiCliSessionMessages(sessionId: string): Promise<GeminiHistoryResult> {
  const session = sessionsDb.getSessionById(sessionId);
  const recordedPath = session?.jsonl_path;
  const fallbackPath = !recordedPath && session?.provider_session_id
    ? agyTranscriptPathFor(session.provider_session_id)
    : null;
  const sessionFilePath = recordedPath
    || (fallbackPath && fsSync.existsSync(fallbackPath) ? fallbackPath : null);
  if (!sessionFilePath) {
    return { messages: [] };
  }

  // agy keeps one transcript per conversation; the retired Gemini CLI's own
  // session JSON is no longer read (specs/gemini-agy.md E-2).
  if (!sessionFilePath.endsWith('.jsonl')) {
    return { messages: [] };
  }

  return getGeminiJsonlSessionMessages(sessionFilePath, getGlobalImageAssetsDir());
}

export class GeminiSessionsProvider implements IProviderSessions {
  /**
   * Resolves the last turn to keep when the Gemini prompt identified by
   * `anchorId` (`agy_step_<N>`) is replaced. Editing the first prompt returns
   * `resumeThroughId: null` so the session detaches and starts fresh.
   */
  async resolveEditAnchor(
    sessionId: string,
    anchorId: string,
  ): Promise<{ found: boolean; resumeThroughId: string | null }> {
    const session = sessionsDb.getSessionById(sessionId);
    const jsonlPath = session?.jsonl_path;
    if (!jsonlPath || !session?.provider_session_id) {
      return { found: false, resumeThroughId: null };
    }
    return resolveAgyEditAnchor(jsonlPath, anchorId);
  }

  /**
   * Branches the agy conversation at `keepThroughId` (`step-<N>`) via ACP
   * `session/fork` and repoints the app session onto the branch. The pre-edit
   * agy conversation is marked superseded so the synchronizer hides it.
   */
  async rewindSession(sessionId: string, keepThroughId: string | null): Promise<void> {
    const session = sessionsDb.getSessionById(sessionId);
    const supersededConversationId = session?.provider_session_id;
    if (!session || !supersededConversationId) {
      throw new AppError('This session has not produced a transcript yet.', {
        code: 'EDIT_SOURCE_NOT_READY',
        statusCode: 409,
      });
    }

    if (keepThroughId === null) {
      sessionsDb.markProviderSessionSuperseded({
        providerSessionId: supersededConversationId,
        provider: PROVIDER,
        sessionId,
        jsonlPath: session.jsonl_path ?? null,
      });
      sessionsDb.detachProviderSession(sessionId);
      return;
    }

    const fork = await forkAgySessionWithTranscript({
      providerSessionId: supersededConversationId,
      jsonlPath: session.jsonl_path ?? agyTranscriptPathFor(supersededConversationId),
      projectPath: session.project_path ?? '',
      upToAnchorId: keepThroughId,
    });

    sessionsDb.markProviderSessionSuperseded({
      providerSessionId: supersededConversationId,
      provider: PROVIDER,
      sessionId,
      jsonlPath: session.jsonl_path ?? null,
    });
    sessionsDb.repointSessionToProviderSession(sessionId, {
      providerSessionId: fork.providerSessionId,
      jsonlPath: fork.jsonlPath,
    });
  }

  /**
   * Normalizes live Antigravity CLI (`agy`) and legacy Gemini `stream-json`
   * events into naru's shared NormalizedMessage shape.
   */
  normalizeMessage(rawMessage: unknown, sessionId: string | null): NormalizedMessage[] {
    const raw = readObjectRecord(rawMessage);
    if (!raw) {
      return [];
    }

    const ts = raw.timestamp || new Date().toISOString();
    const baseId = raw.uuid || generateMessageId('gemini');

    // Antigravity CLI (`agy`) stream-json events
    if (raw.event === 'step_update') {
      const update = readObjectRecord(raw.step_update);
      if (!update) {
        return [];
      }

      const stepIndex = typeof update.step_index === 'number' ? update.step_index : null;
      const stepId = stepIndex !== null ? `agy_step_${stepIndex}` : baseId;
      const stepType = typeof update.step_type === 'string' ? update.step_type : '';
      const state = typeof update.state === 'string' ? update.state : '';

      if (stepType === 'agent_response') {
        const messages: NormalizedMessage[] = [];
        if (typeof update.thinking_delta === 'string' && update.thinking_delta) {
          messages.push(createNormalizedMessage({
            id: `${stepId}_thinking`,
            sessionId,
            timestamp: ts,
            provider: PROVIDER,
            kind: 'thinking',
            content: update.thinking_delta,
          }));
        }
        if (typeof update.text_delta === 'string' && update.text_delta) {
          messages.push(createNormalizedMessage({
            id: stepId,
            sessionId,
            timestamp: ts,
            provider: PROVIDER,
            kind: 'stream_delta',
            content: update.text_delta,
          }));
        }
        if (state === 'DONE') {
          messages.push(createNormalizedMessage({
            sessionId,
            timestamp: ts,
            provider: PROVIDER,
            kind: 'stream_end',
          }));
        }
        return messages;
      }

      if (stepType === 'tool') {
        const toolInfo = readObjectRecord(update.tool_info);
        const rawName = (typeof update.tool_name === 'string' && update.tool_name)
          || (typeof toolInfo?.name === 'string' && toolInfo.name)
          || 'Tool';
        const { toolName, toolInput } = mapAgyToolCall(rawName, toolInfo?.parameters);

        if (state === 'ACTIVE') {
          return [createNormalizedMessage({
            id: stepId,
            sessionId,
            timestamp: ts,
            provider: PROVIDER,
            kind: 'tool_use',
            toolName,
            toolInput,
            toolId: stepId,
          })];
        }

        if (state === 'DONE' || state === 'ERROR') {
          const output = toolInfo?.output ?? update.error ?? '';
          const text = typeof output === 'string' ? output : JSON.stringify(output);
          return [createNormalizedMessage({
            id: `${stepId}_result`,
            sessionId,
            timestamp: ts,
            provider: PROVIDER,
            kind: 'tool_result',
            toolId: stepId,
            content: formatAgyToolOutput(toolName, text),
            isError: state === 'ERROR' || Boolean(update.error),
          })];
        }
      }

      return [];
    }

    if (raw.event === 'result') {
      const result = readObjectRecord(raw.result);
      const messages: NormalizedMessage[] = [];
      if (result?.status === 'ERROR' || result?.error) {
        messages.push(createNormalizedMessage({
          id: baseId,
          sessionId,
          timestamp: ts,
          provider: PROVIDER,
          kind: 'error',
          content: String(result.error || result.message || 'Antigravity CLI error'),
        }));
      }
      messages.push(createNormalizedMessage({
        sessionId,
        timestamp: ts,
        provider: PROVIDER,
        kind: 'stream_end',
      }));
      const usage = readObjectRecord(result?.usage);
      const totalTokens = usage?.total_tokens;
      if (typeof totalTokens === 'number' && totalTokens > 0) {
        messages.push(createNormalizedMessage({
          sessionId,
          timestamp: ts,
          provider: PROVIDER,
          kind: 'status',
          text: 'Complete',
          tokens: totalTokens,
          canInterrupt: false,
        }));
      }
      return messages;
    }

    if (raw.type === 'error') {
      return [createNormalizedMessage({
        id: baseId,
        sessionId,
        timestamp: ts,
        provider: PROVIDER,
        kind: 'error',
        content: raw.message || raw.error || 'Gemini error',
      })];
    }

    return [];
  }

  /**
   * Loads persisted Antigravity CLI / Gemini session messages and returns a normalized tail page.
   */
  async fetchHistory(sessionId: string, options: FetchHistoryOptions = {}): Promise<FetchHistoryResult> {
    const { limit = null, offset = 0 } = options;
    const result = await getGeminiCliSessionMessages(sessionId);
    const normalized: NormalizedMessage[] = [];

    for (const raw of result.messages) {
      const ts = raw.timestamp || new Date().toISOString();
      const baseId = raw.uuid || generateMessageId('gemini');

      if (raw.type === 'compaction' && raw.compact && typeof raw.compact === 'object') {
        const compact = raw.compact as CompactionInfo;
        normalized.push(createNormalizedMessage({
          id: `${baseId}_compact`,
          sessionId,
          timestamp: ts,
          provider: PROVIDER,
          kind: 'text',
          role: 'assistant',
          content: typeof raw.content === 'string' && raw.content ? raw.content : formatGeminiCompactionText(compact),
          compact,
        }));
        if (typeof raw.summary === 'string' && raw.summary.trim()) {
          normalized.push(createNormalizedMessage({
            id: `${baseId}_summary`,
            sessionId,
            timestamp: ts,
            provider: PROVIDER,
            kind: 'text',
            role: 'assistant',
            content: raw.summary,
            isCompactSummary: true,
          }));
        }
        continue;
      }

      if (raw.type === 'thinking' || raw.isReasoning) {
        const thinkingText = typeof raw.message?.content === 'string'
          ? raw.message.content
          : extractGeminiTextContent(raw.message?.content ?? raw.content);
        if (thinkingText.trim()) {
          normalized.push(createNormalizedMessage({
            id: baseId,
            sessionId,
            timestamp: ts,
            provider: PROVIDER,
            kind: 'thinking',
            content: thinkingText,
          }));
        }
        continue;
      }

      if (raw.type === 'tool_use' || raw.toolName) {
        normalized.push(createNormalizedMessage({
          id: baseId,
          sessionId,
          timestamp: ts,
          provider: PROVIDER,
          kind: 'tool_use',
          toolName: raw.toolName || 'Tool',
          toolInput: raw.toolInput,
          toolId: raw.toolCallId || baseId,
        }));
        continue;
      }

      if (raw.type === 'tool_result') {
        normalized.push(createNormalizedMessage({
          id: baseId,
          sessionId,
          timestamp: ts,
          provider: PROVIDER,
          kind: 'tool_result',
          toolId: raw.toolCallId || '',
          content: raw.output === undefined ? '' : String(raw.output),
          isError: Boolean(raw.isError),
        }));
        continue;
      }

      const role = raw.message?.role || raw.role;
      const content = raw.message?.content || raw.content;
      const rawImages = Array.isArray(raw.images) ? raw.images as Array<{ path: string; name?: string }> : null;
      if (!role || (!content && !rawImages)) {
        continue;
      }

      const normalizedRole: 'user' | 'assistant' = role === 'user' ? 'user' : 'assistant';

      // D-1: a row that only carries agy's pictures (no text of its own).
      if (rawImages && rawImages.length > 0) {
        normalized.push(createNormalizedMessage({
          id: baseId,
          sessionId,
          timestamp: ts,
          provider: PROVIDER,
          kind: 'text',
          role: normalizedRole,
          content: typeof content === 'string' ? content : '',
          images: rawImages,
        }));
        continue;
      }

      if (typeof content === 'string' && content.trim()) {
        const parsed = extractUserAttachments(content, normalizedRole);
        if (parsed.text.trim() || parsed.images || parsed.files) {
          normalized.push(createNormalizedMessage({
            id: baseId,
            sessionId,
            timestamp: ts,
            provider: PROVIDER,
            kind: 'text',
            role: normalizedRole,
            content: parsed.text,
            ...(normalizedRole === 'user' && typeof raw.uuid === 'string' ? { transcriptAnchorId: raw.uuid } : {}),
            ...(parsed.images ? { images: parsed.images } : {}),
            ...(parsed.files ? { files: parsed.files } : {}),
          }));
        }
      } else {
        const textContent = extractGeminiTextContent(content);
        if (textContent.trim()) {
          const parsed = extractUserAttachments(textContent, normalizedRole);
          if (parsed.text.trim() || parsed.images || parsed.files) {
            normalized.push(createNormalizedMessage({
              id: baseId,
              sessionId,
              timestamp: ts,
              provider: PROVIDER,
              kind: 'text',
              role: normalizedRole,
              content: parsed.text,
              ...(normalizedRole === 'user' && typeof raw.uuid === 'string' ? { transcriptAnchorId: raw.uuid } : {}),
              ...(parsed.images ? { images: parsed.images } : {}),
              ...(parsed.files ? { files: parsed.files } : {}),
            }));
          }
        }
      }
    }

    const toolResultMap = new Map<string, NormalizedMessage>();
    for (const msg of normalized) {
      if (msg.kind === 'tool_result' && msg.toolId) {
        toolResultMap.set(msg.toolId, msg);
      }
    }
    for (const msg of normalized) {
      if (msg.kind === 'tool_use' && msg.toolId && toolResultMap.has(msg.toolId)) {
        const toolResult = toolResultMap.get(msg.toolId);
        if (toolResult) {
          msg.toolResult = { content: toolResult.content, isError: toolResult.isError };
        }
      }
    }

    const prepared = prepareTranscriptMessages(normalized);
    const start = Math.max(0, offset);
    const pageLimit = limit === null ? null : Math.max(0, limit);
    const { page, hasMore } = sliceTailPage(prepared, pageLimit, start);

    return {
      messages: page,
      total: prepared.length,
      hasMore,
      offset: start,
      limit: pageLimit,
      tokenUsage: result.tokenUsage,
    };
  }
}
