// naru (docs/specs/memory.md §4.1 "처음 들여오기", "first import"): bring this computer's Claude memories
// (~/.claude/projects/<encoded path>/memory/*.md) into naru's own folders, once per folder.
// The Claude originals are only read. A folder with no matching naru project is skipped
// and tried again on a later start (the project may be added then). A memory the user
// later forgets is not brought back: each folder is imported once.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { isValidName, parseMemory, slugifyName, textProblem } from './memory.format.js';
import { localDay, type MemoryStore } from './memory.store.js';

/** How Claude Code names a project's folder: every character that is not a letter or digit becomes `-`. */
export function claudeProjectFolderName(projectPath: string): string {
  return projectPath.replace(/[^a-zA-Z0-9]/g, '-');
}

export function defaultClaudeProjectsDir(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.CLAUDE_CONFIG_DIR ? path.resolve(env.CLAUDE_CONFIG_DIR) : path.join(os.homedir(), '.claude');
  return path.join(base, 'projects');
}

export type ImportProject = { projectId: string; projectPath: string };

export type ImportResult = {
  /** Claude folders looked at this time (not imported before, with memories) */
  folders: number;
  imported: number;
  skippedExisting: number;
  skippedUnsafe: number;
  skippedUnreadable: number;
  /** Claude folders with memories but no naru project (yet) */
  unmatched: string[];
};

type ImportState = { folders: Record<string, { projectId: string; at: string; imported: number }> };

export function importClaudeMemories(store: MemoryStore, projects: ImportProject[], opts: { claudeProjectsDir?: string; now?: () => Date } = {}): ImportResult {
  const claudeDir = opts.claudeProjectsDir ?? defaultClaudeProjectsDir();
  const now = opts.now ?? (() => new Date());
  const state = store.readState<ImportState>('claude-import');
  const done = { ...(state.folders ?? {}) };
  const byFolder = new Map<string, ImportProject>();
  for (const p of projects) byFolder.set(claudeProjectFolderName(p.projectPath), p);

  const result: ImportResult = { folders: 0, imported: 0, skippedExisting: 0, skippedUnsafe: 0, skippedUnreadable: 0, unmatched: [] };
  let folders: string[];
  try {
    folders = fs.readdirSync(claudeDir).sort();
  } catch {
    return result;
  }

  for (const folder of folders) {
    if (done[folder]) continue;
    const memoryDir = path.join(claudeDir, folder, 'memory');
    let files: string[];
    try {
      files = fs.readdirSync(memoryDir).filter((f) => f.endsWith('.md') && f !== 'MEMORY.md').sort();
    } catch {
      continue;
    }
    if (files.length === 0) continue;
    const project = byFolder.get(folder);
    if (!project) {
      result.unmatched.push(folder);
      continue;
    }
    result.folders += 1;
    const scope = { kind: 'project' as const, projectId: project.projectId };
    let imported = 0;
    for (const file of files) {
      const full = path.join(memoryDir, file);
      let text: string;
      let mtime: Date;
      try {
        const st = fs.lstatSync(full);
        if (!st.isFile()) throw new Error('not a file');
        text = fs.readFileSync(full, 'utf8');
        mtime = st.mtime;
      } catch {
        result.skippedUnreadable += 1;
        continue;
      }
      const stem = file.slice(0, -3);
      const parsed = parseMemory(text, stem, localDay(mtime));
      if (!parsed || !parsed.body) {
        result.skippedUnreadable += 1;
        continue;
      }
      if (textProblem(parsed.name, parsed.description, parsed.body)) {
        result.skippedUnsafe += 1;
        continue;
      }
      const name = isValidName(stem) ? stem : slugifyName(stem);
      if (store.get(scope, name)) {
        result.skippedExisting += 1;
        continue;
      }
      const by = parsed.meta.type === 'user' || parsed.meta.type === 'feedback' ? 'user' : 'ai';
      store.put(scope, {
        name,
        description: parsed.description,
        body: parsed.body,
        meta: { type: parsed.meta.type, created: parsed.meta.created, updated: parsed.meta.created, source: 'claude-import', by },
      });
      imported += 1;
    }
    result.imported += imported;
    done[folder] = { projectId: project.projectId, at: now().toISOString(), imported };
  }

  store.writeState('claude-import', { folders: done });
  return result;
}
