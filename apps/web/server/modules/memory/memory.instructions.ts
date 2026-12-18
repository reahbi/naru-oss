// naru (docs/specs/memory.md §15.4): the instruction files every conversation already loads.
// A memory that only repeats them costs context twice: the daily tidy sees these files and takes
// such notes out of the index (whether a note repeats a file is a matter of meaning, not of words —
// the notes are often English and the files Korean — so the model judges and code checks the cite). Read-only; Mac and Windows paths via `path`/`os`.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { codexHome } from '@/modules/providers/list/codex/codex-home.js';

export type InstructionFile = { name: string; text: string };

const FILE_MAX = 16 * 1024;
const PROJECT_FILES = ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md'];

/** The global instruction files of Claude, Codex, Gemini (and the shared ~/.agents one) on this computer. */
function globalFiles(home: string, env: NodeJS.ProcessEnv): string[] {
  return [
    path.join(home, '.agents', 'AGENTS.md'),
    path.join(home, '.claude', 'CLAUDE.md'),
    // Codex reads its global AGENTS.md from `$CODEX_HOME` (default ~/.codex).
    path.join(codexHome(env, home), 'AGENTS.md'),
    path.join(home, '.gemini', 'GEMINI.md'),
    path.join(home, '.gemini', 'config', 'AGENTS.md'),
  ];
}

const cache = new Map<string, { mtimeMs: number; text: string | null }>();

function readSmall(file: string): string | null {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return null;
    const hit = cache.get(file);
    if (hit && hit.mtimeMs === stat.mtimeMs) return hit.text;
    // HTML comments are not loaded into a conversation (Claude Code drops them), so they do not count.
    const raw = fs.readFileSync(file, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
    // A file that only points at another ("@AGENTS.md") adds nothing.
    const text = raw.replace(/^\s*@\S+\s*$/gm, '').trim() ? raw.slice(0, FILE_MAX) : null;
    cache.set(file, { mtimeMs: stat.mtimeMs, text });
    return text;
  } catch {
    return null;
  }
}

/** The project's and the user's instruction files, each once (same text under two names counts once). */
export function readInstructionFiles(projectPath: string | null, home = os.homedir(), env: NodeJS.ProcessEnv = process.env): InstructionFile[] {
  const files = [...(projectPath ? PROJECT_FILES.map((f) => path.join(projectPath, f)) : []), ...globalFiles(home, env)];
  const out: InstructionFile[] = [];
  const seenText = new Set<string>();
  for (const file of files) {
    const text = readSmall(file);
    if (!text || seenText.has(text)) continue;
    seenText.add(text);
    const name = file.startsWith(home) ? `~${file.slice(home.length).replace(/\\/g, '/')}` : path.basename(file);
    out.push({ name, text });
  }
  return out;
}
