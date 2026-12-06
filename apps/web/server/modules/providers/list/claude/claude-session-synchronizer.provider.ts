import os from 'node:os';
import path from 'node:path';
import { open, readFile } from 'node:fs/promises';

import { sessionsDb, type SessionNameSource } from '@/modules/database/index.js';
import {
  buildLookupMap,
  extractFirstValidJsonlData,
  findFilesRecursivelyCreatedAfter,
  normalizeSessionName,
  readFileTimestamps,
} from '@/shared/utils.js';
import type { IProviderSessionSynchronizer } from '@/shared/interfaces.js';

type ParsedSession = {
  sessionId: string;
  projectPath: string;
  sessionName?: string;
  /** naru: who the name comes from; see processSessionFile. */
  nameSource?: SessionNameSource;
};

/**
 * Session indexer for Claude transcript artifacts.
 */
export class ClaudeSessionSynchronizer implements IProviderSessionSynchronizer {
  private readonly provider = 'claude' as const;
  private readonly claudeHome = path.join(os.homedir(), '.claude');

  /**
   * Returns true when a JSONL file is a subagent transcript or tool result
   * rather than a top-level session.
   *
   * Claude stores subagent transcripts under a `subagents/` directory and
   * tool results under a `tool-results/` directory, e.g.
   * `~/.claude/projects/<encoded-cwd>/<session-id>/subagents/agent-<id>.jsonl`.
   * Those files repeat the parent session's `sessionId`, so indexing them as
   * standalone sessions overwrites the parent row's `jsonl_path` and corrupts
   * the main session record. The recursive scan in `synchronize()` reaches
   * them, so both entry points must skip them.
   */
  private isSubagentTranscript(filePath: string): boolean {
    const pathParts = path.normalize(filePath).split(path.sep);
    return pathParts.includes('subagents') || pathParts.includes('tool-results');
  }

  /**
   * Scans ~/.claude/projects and upserts discovered sessions into DB.
   */
  async synchronize(since?: Date): Promise<number> {
    const nameMap = await buildLookupMap(path.join(this.claudeHome, 'history.jsonl'), 'sessionId', 'display');
    const files = await findFilesRecursivelyCreatedAfter(
      path.join(this.claudeHome, 'projects'),
      '.jsonl',
      since ?? null
    );

    let processed = 0;
    for (const filePath of files) {
      if (this.isSubagentTranscript(filePath)) {
        continue;
      }

      const parsed = await this.processSessionFile(filePath, nameMap);
      if (!parsed) {
        continue;
      }

      const timestamps = await readFileTimestamps(filePath);
      sessionsDb.createSession(
        parsed.sessionId,
        this.provider,
        parsed.projectPath,
        parsed.sessionName,
        timestamps.createdAt,
        timestamps.updatedAt,
        filePath,
        parsed.nameSource,
      );
      processed += 1;
    }

    return processed;
  }

  /**
   * Parses and upserts one Claude session JSONL file.
   */
  async synchronizeFile(filePath: string): Promise<string | null> {
    if (!filePath.endsWith('.jsonl')) {
      return null;
    }
    if (this.isSubagentTranscript(filePath)) {
      return null;
    }

    const nameMap = await buildLookupMap(path.join(this.claudeHome, 'history.jsonl'), 'sessionId', 'display');
    const parsed = await this.processSessionFile(filePath, nameMap);
    if (!parsed) {
      return null;
    }

    const timestamps = await readFileTimestamps(filePath);
    return sessionsDb.createSession(
      parsed.sessionId,
      this.provider,
      parsed.projectPath,
      parsed.sessionName,
      timestamps.createdAt,
      timestamps.updatedAt,
      filePath,
      parsed.nameSource,
    );
  }

  /**
   * naru: classifies, once, the names of rows indexed before name sources
   * existed — replacing a first-prompt name with the ai-title and keeping a
   * name the user typed. Only the name changes; timestamps and paths are left
   * alone. Returns the app ids whose name changed.
   */
  async classifyUnsourcedNames(): Promise<string[]> {
    const rows = sessionsDb.listSessionsWithoutNameSource(this.provider);
    if (rows.length === 0) {
      return [];
    }
    const nameMap = await buildLookupMap(path.join(this.claudeHome, 'history.jsonl'), 'sessionId', 'display');
    const changed: string[] = [];
    for (const row of rows) {
      if (!row.jsonl_path || this.isSubagentTranscript(row.jsonl_path)) {
        continue;
      }
      const parsed = await this.processSessionFile(row.jsonl_path, nameMap).catch(() => null);
      if (!parsed?.nameSource || !parsed.sessionName) {
        continue;
      }
      // The transcript must belong to this row (a stale path could point elsewhere).
      if (parsed.sessionId !== row.provider_session_id && parsed.sessionId !== row.session_id) {
        continue;
      }
      if (parsed.sessionName !== row.custom_name) {
        changed.push(row.session_id);
      }
      sessionsDb.updateSessionCustomName(row.session_id, parsed.sessionName, parsed.nameSource);
    }
    return changed;
  }

  /**
   * Extracts session metadata from one Claude JSONL session file.
   */
  private async processSessionFile(
    filePath: string,
    nameMap: Map<string, string>
  ): Promise<ParsedSession | null> {
    const parsed = await extractFirstValidJsonlData(filePath, (rawData) => {
      const data = rawData as Record<string, unknown>;
      const sessionId = typeof data.sessionId === 'string' ? data.sessionId : undefined;
      const projectPath = typeof data.cwd === 'string' ? data.cwd : undefined;

      if (!sessionId || !projectPath) {
        return null;
      }

      return {
        sessionId,
        projectPath,
      };
    });

    if (!parsed) {
      return null;
    }

    // App-created sessions are keyed by an app id, so disk-discovered provider
    // ids must be resolved through the provider-id mapping first.
    const existingSession = sessionsDb.getSessionByProviderSessionId(parsed.sessionId)
      ?? sessionsDb.getSessionById(parsed.sessionId);
    const existingName = existingSession?.custom_name?.trim() && existingSession.custom_name !== UNTITLED
      ? existingSession.custom_name
      : undefined;
    const existingSource = existingSession?.name_source ?? null;

    // naru: a name the user set, or Claude's card title, is never replaced here.
    if (existingName && (existingSource === 'manual' || existingSource === 'card')) {
      return { ...parsed, sessionName: normalizeSessionName(existingName, UNTITLED), nameSource: existingSource };
    }

    // A row from before name sources existed is read in full once, to tell a
    // name the user typed from one copied out of the transcript. After that,
    // the end of the file is enough: Claude re-appends its ai-title every turn.
    const legacy = Boolean(existingSession) && existingSource === null;
    const titles = await readTitleSources(filePath, parsed.sessionId, {
      tailBytes: existingName && !legacy ? TITLE_TAIL_BYTES : undefined,
    });

    if (titles.customTitle) {
      return { ...parsed, sessionName: normalizeSessionName(titles.customTitle, UNTITLED), nameSource: 'manual' };
    }

    if (legacy && existingName && !isNameDerivedFrom(existingName, [...titles.seen, nameMap.get(parsed.sessionId)])) {
      return { ...parsed, sessionName: normalizeSessionName(existingName, UNTITLED), nameSource: 'manual' };
    }

    // ai-title over the current name (the first prompt until an ai-title
    // exists) over the transcript's prompts.
    const sessionName = titles.aiTitle || existingName || titles.lastPrompt || nameMap.get(parsed.sessionId);
    return { ...parsed, sessionName: normalizeSessionName(sessionName, UNTITLED), nameSource: 'auto' };
  }
}

const UNTITLED = 'Untitled Claude Session';

/** How much of a transcript's end is read once a session already has a name (ai-title sits within ~32 KB of it). */
const TITLE_TAIL_BYTES = 256 * 1024;

type TitleSources = {
  /** The last `custom-title` (a CLI `/rename`). */
  customTitle?: string;
  /** The last `ai-title` (Claude's own short title). */
  aiTitle?: string;
  /** The last `last-prompt`. */
  lastPrompt?: string;
  /** Every ai-title, last-prompt and the first user prompt — where an automatic name could have come from. */
  seen: string[];
};

const collapseWhitespace = (value: string | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();

/**
 * True when `name` is (a prefix of) text found in the transcript, i.e. an
 * automatic name: the first prompt's opening words, an ai-title or a prompt.
 */
export function isNameDerivedFrom(name: string, sources: Array<string | undefined>): boolean {
  const target = collapseWhitespace(name).replace(/…$/, '');
  if (!target || target.startsWith('Untitled ')) {
    return true;
  }
  return sources.some((source) => {
    const candidate = collapseWhitespace(source);
    return candidate.length > 0 && candidate.startsWith(target);
  });
}

function userPromptText(data: Record<string, unknown>): string | undefined {
  if (data.type !== 'user' || data.isMeta) {
    return undefined;
  }
  const content = (data.message as { content?: unknown } | undefined)?.content;
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    const text = content
      .filter((block) => block && typeof block === 'object' && (block as { type?: unknown }).type === 'text')
      .map((block) => String((block as { text?: unknown }).text ?? ''))
      .join(' ');
    return text.trim() ? text : undefined;
  }
  return undefined;
}

async function readTranscriptText(filePath: string, tailBytes?: number): Promise<string> {
  if (!tailBytes) {
    return readFile(filePath, 'utf8');
  }
  const handle = await open(filePath, 'r');
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - tailBytes);
    const buffer = Buffer.alloc(size - start);
    await handle.read(buffer, 0, buffer.length, start);
    const text = buffer.toString('utf8');
    // Drop the partial first line when the read starts mid-file.
    return start === 0 ? text : text.slice(text.indexOf('\n') + 1);
  } finally {
    await handle.close();
  }
}

/**
 * Collects the title events of one session's transcript (the whole file, or
 * only its last `tailBytes`). Keeps the last match of each kind: Claude writes
 * `custom-title` immediately before `ai-title`, so a reverse scan returning
 * its first hit would lose the manual rename. A missing or unreadable file
 * yields nothing so sync can continue.
 */
async function readTitleSources(
  filePath: string,
  sessionId: string,
  { tailBytes }: { tailBytes?: number } = {},
): Promise<TitleSources> {
  const sources: TitleSources = { seen: [] };
  let content: string;
  try {
    content = await readTranscriptText(filePath, tailBytes);
  } catch {
    return sources;
  }

  let sawFirstPrompt = false;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }

    let data: Record<string, unknown>;
    try {
      data = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (data.sessionId !== sessionId) {
      continue;
    }

    if (data.type === 'custom-title' && typeof data.customTitle === 'string' && data.customTitle.trim()) {
      sources.customTitle = data.customTitle;
    } else if (data.type === 'ai-title' && typeof data.aiTitle === 'string' && data.aiTitle.trim()) {
      sources.aiTitle = data.aiTitle;
      sources.seen.push(data.aiTitle);
    } else if (data.type === 'last-prompt' && typeof data.lastPrompt === 'string' && data.lastPrompt.trim()) {
      sources.lastPrompt = data.lastPrompt;
      sources.seen.push(data.lastPrompt);
    } else if (!sawFirstPrompt && !tailBytes) {
      const prompt = userPromptText(data);
      if (prompt) {
        sawFirstPrompt = true;
        sources.seen.push(prompt);
      }
    }
  }

  return sources;
}
