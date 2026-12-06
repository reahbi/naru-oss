import { readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { forkSession as forkClaudeSession } from '@anthropic-ai/claude-agent-sdk';

import type { IProviderFork } from '@/shared/interfaces.js';
import { AppError } from '@/shared/utils.js';

/**
 * Branches a Claude conversation by copying its transcript into a new session
 * file.
 *
 * The SDK owns this: it remaps every message uuid and rewrites the parentUuid
 * chain, which is what makes the copy resumable rather than just a duplicate
 * file. `upToMessageId` is inclusive of the row it names.
 */
export class ClaudeForkProvider implements IProviderFork {
  async forkSession(input: {
    providerSessionId: string;
    jsonlPath: string;
    projectPath: string;
    upToAnchorId?: string;
    title?: string;
  }): Promise<{ providerSessionId: string; jsonlPath: string }> {
    // `dir` is the session's working directory, which the SDK encodes into the
    // `~/.claude/projects/<encoded>` folder name itself — passing that folder
    // makes it encode an already-encoded path and find nothing.
    const { sessionId } = await forkClaudeSession(input.providerSessionId, {
      dir: input.projectPath,
      upToMessageId: input.upToAnchorId,
      title: input.title,
    });

    if (!sessionId) {
      throw new AppError('Claude did not return a session id for the fork.', {
        code: 'FORK_FAILED',
        statusCode: 502,
      });
    }

    // Confirmed rather than assumed: the caller is about to write a database
    // row claiming this file exists, and a half-created row would show up in
    // the sidebar as a session that can never be opened.
    // The fork lands beside the transcript it was copied from.
    const forkedPath = path.join(path.dirname(input.jsonlPath), `${sessionId}.jsonl`);
    try {
      await stat(forkedPath);
    } catch {
      throw new AppError('Claude reported a fork but wrote no transcript for it.', {
        code: 'FORK_FAILED',
        statusCode: 502,
      });
    }

    await restoreForkedTimestamps(forkedPath, input.jsonlPath).catch((error) => {
      // A wrong duration on one turn is not worth failing a fork that worked.
      console.warn('[fork] could not restore copied timestamps:', error instanceof Error ? error.message : error);
    });

    return { providerSessionId: sessionId, jsonlPath: forkedPath };
  }
}

/**
 * naru: the SDK stamps the last copied row with the fork's own time (every
 * other row keeps its original). That row is usually the answer that ended
 * the anchor turn, so the chat measured that turn from its request to the
 * moment of the fork ("✓ 4분 26초" for a two-second answer). Every copied row
 * says where it came from (`forkedFrom.messageUuid`), so put back the source
 * row's time. Rows that are not copies (the fork's title line) are left alone.
 * Returns how many rows changed; the file is rewritten only when one did.
 */
export async function restoreForkedTimestamps(forkedPath: string, sourcePath: string): Promise<number> {
  const sourceTimes = new Map<string, string>();
  for (const line of (await readFile(sourcePath, 'utf8')).split('\n')) {
    if (!line.includes('"timestamp"')) continue;
    try {
      const row = JSON.parse(line) as { uuid?: unknown; timestamp?: unknown };
      if (typeof row.uuid === 'string' && typeof row.timestamp === 'string') sourceTimes.set(row.uuid, row.timestamp);
    } catch {
      // A torn line in the source is skipped, like the SDK does.
    }
  }

  let changed = 0;
  const lines = (await readFile(forkedPath, 'utf8')).split('\n').map((line) => {
    if (!line.includes('"forkedFrom"')) return line;
    try {
      const row = JSON.parse(line) as { timestamp?: unknown; forkedFrom?: { messageUuid?: unknown } };
      const messageUuid = row.forkedFrom?.messageUuid;
      const original = typeof messageUuid === 'string' ? sourceTimes.get(messageUuid) : undefined;
      if (!original || row.timestamp === original) return line;
      changed += 1;
      return JSON.stringify({ ...row, timestamp: original });
    } catch {
      return line;
    }
  });
  if (changed === 0) return 0;

  // Written beside and renamed over, so a crash never leaves half a transcript.
  const temporary = `${forkedPath}.${process.pid}.tmp`;
  await writeFile(temporary, lines.join('\n'), 'utf8');
  await rename(temporary, forkedPath);
  return changed;
}
