/**
 * naru (history-loading §9): Claude Code deletes a conversation's transcript
 * after `cleanupPeriodDays` (30 by default) without use, and naru archives a
 * quiet session after 2 days — so most archived conversations lose their file
 * a month later. `scripts/naru-backup.mjs` mirrors `~/.claude/projects` into
 * `<backups>/claude-projects` every day and never deletes there. When the
 * original is gone, history is read from that copy, and the session is not
 * pruned from the index for having lost its file.
 *
 * Keep the backup location in step with `scripts/naru-backup.mjs`.
 */
import { constants } from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

function backupDirectory(): string {
  if (process.env.NARU_BACKUP_DIR) {
    return process.env.NARU_BACKUP_DIR;
  }
  return process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library', 'Application Support', 'naru', 'backups')
    : path.join(process.env.LOCALAPPDATA || os.homedir(), 'naru', 'backups');
}

/** Where the backup keeps a copy of `filePath`, or null for a file outside `~/.claude/projects`. */
export function claudeBackupPathFor(filePath: string): string | null {
  const projectsRoot = path.join(os.homedir(), '.claude', 'projects');
  const relative = path.relative(projectsRoot, filePath);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    return null;
  }
  return path.join(backupDirectory(), 'claude-projects', relative);
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await fsp.access(filePath, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

/** The backup copy of a transcript whose original is gone, or null. */
export async function findClaudeBackupCopy(filePath: string): Promise<string | null> {
  const copy = claudeBackupPathFor(filePath);
  return copy && await exists(copy) ? copy : null;
}

/**
 * The path to read a Claude transcript from: the original while it exists,
 * else its backup copy when there is one, else the original (which then reads
 * as missing, as before).
 */
export async function resolveReadableClaudePath(filePath: string): Promise<string> {
  if (await exists(filePath)) {
    return filePath;
  }
  return await findClaudeBackupCopy(filePath) ?? filePath;
}
