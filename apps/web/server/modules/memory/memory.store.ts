// naru (docs/specs/memory.md §4.1 · §4.4): the memory folders naru owns.
//   <root>/projects/<naru project id>/*.md   one project's memories
//   <root>/projects/<id>/forgotten/*.md      forgotten ones (can be brought back any time)
//   <root>/global/*.md                       the user's preferences, loaded into every project (20 lines)
//   <root>/.state/                           bookkeeping, outside git
// The root is a git repository committed once a day (§4.4). Writes are synchronous and atomic
// (temp file → rename), so two saves in one server never interleave and both survive.
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  isValidName,
  type Memory,
  MEMORY_TYPES,
  parseMemory,
  serializeMemory,
} from './memory.format.js';
import { isAlwaysLoaded } from './memory.layers.js';

export type MemoryScope = { kind: 'project'; projectId: string } | { kind: 'global' };

/** Index caps (§4.2): what every new conversation carries. */
export const INDEX_CAPS = {
  project: { lines: 80, bytes: 8 * 1024 },
  global: { lines: 20, bytes: 2 * 1024 },
} as const;

/** How many memories a scope may hold (v2: apart from what the index shows). */
export const SAVE_CAPS = { project: 80, global: 20 } as const;

const INDEX_DESCRIPTION_CHARS = 150;
/** v2 layers: how much of the index the names of the searched memories may take. */
const SEARCHED_NAMES_BYTES = 2500;
const FORGOTTEN_DIR = 'forgotten';

export function defaultMemoryRoot(env: NodeJS.ProcessEnv = process.env): string {
  return env.NARU_MEMORY_DIR ? path.resolve(env.NARU_MEMORY_DIR) : path.join(os.homedir(), '.naru', 'memory');
}

/** Local calendar day (the computer's clock), YYYY-MM-DD. */
export function localDay(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

// A project id is a database UUID; never let it walk out of the projects folder.
function safeSegment(id: string): string {
  const s = String(id ?? '').replace(/[^A-Za-z0-9_-]/g, '_');
  if (!s || s === '_' || /^_+$/.test(s)) throw new RangeError('bad project id');
  return s;
}

export type MemoryIndex = {
  text: string;
  /** memories in the folder */
  total: number;
  /** memories that made it into the text */
  shown: number;
  bytes: number;
};

export type MemoryStoreOptions = {
  root?: string;
  now?: () => Date;
  /** false in tests that do not want a git repository */
  git?: boolean;
  log?: (line: string) => void;
};

export function createMemoryStore(options: MemoryStoreOptions = {}) {
  const root = options.root ?? defaultMemoryRoot();
  const now = options.now ?? (() => new Date());
  const useGit = options.git !== false;
  const log = options.log ?? ((line: string) => console.log(line));

  const scopeDir = (scope: MemoryScope) =>
    scope.kind === 'global' ? path.join(root, 'global') : path.join(root, 'projects', safeSegment(scope.projectId));
  const forgottenDir = (scope: MemoryScope) => path.join(scopeDir(scope), FORGOTTEN_DIR);
  const fileOf = (dir: string, name: string) => {
    if (!isValidName(name)) throw new RangeError(`bad memory name: ${name}`);
    return path.join(dir, `${name}.md`);
  };

  function writeAtomic(file: string, text: string) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  function readDir(dir: string): Memory[] {
    let names: string[];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return [];
    }
    const out: Memory[] = [];
    for (const entry of names) {
      if (!entry.endsWith('.md')) continue;
      const stem = entry.slice(0, -3);
      if (!isValidName(stem)) continue;
      const file = path.join(dir, entry);
      let text: string;
      let mtime: Date;
      try {
        text = fs.readFileSync(file, 'utf8');
        mtime = fs.statSync(file).mtime;
      } catch {
        continue;
      }
      const memory = parseMemory(text, stem, localDay(mtime));
      // The file name is the identity; a front-matter name that disagrees is shown, not trusted.
      if (memory) out.push({ ...memory, name: stem });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  function list(scope: MemoryScope): Memory[] {
    return readDir(scopeDir(scope));
  }

  function listForgotten(scope: MemoryScope): Memory[] {
    return readDir(forgottenDir(scope));
  }

  function get(scope: MemoryScope, name: string): Memory | null {
    if (!isValidName(name)) return null;
    return list(scope).find((m) => m.name === name) ?? null;
  }

  /** Write (create or replace) one memory. Fills `updated`; keeps `created` of an existing one. */
  function put(scope: MemoryScope, memory: Memory): Memory {
    if (!(MEMORY_TYPES as readonly string[]).includes(memory.meta.type)) throw new RangeError('bad memory type');
    const file = fileOf(scopeDir(scope), memory.name);
    const existing = get(scope, memory.name);
    const today = localDay(now());
    const next: Memory = {
      ...memory,
      meta: { ...memory.meta, created: existing?.meta.created ?? memory.meta.created ?? today, updated: today },
    };
    writeAtomic(file, serializeMemory(next));
    return next;
  }

  /** Move a memory to `forgotten/` (§4.1). Returns the forgotten copy, or null if there was none. */
  function forget(scope: MemoryScope, name: string, opts: { replacedBy?: string; reason?: string } = {}): Memory | null {
    const current = get(scope, name);
    if (!current) return null;
    const meta = { ...current.meta, forgotten_at: localDay(now()) };
    delete meta.cooled;
    if (opts.replacedBy) meta.replaced_by = opts.replacedBy;
    else delete meta.replaced_by;
    if (opts.reason) meta.reason = opts.reason;
    else delete meta.reason;
    const gone: Memory = { ...current, meta };
    writeAtomic(fileOf(forgottenDir(scope), name), serializeMemory(gone));
    fs.rmSync(fileOf(scopeDir(scope), name), { force: true });
    return gone;
  }

  /**
   * Bring a forgotten memory back. It comes back `pinned`, so the daily tidy leaves it alone (§5).
   * Fails (null) when a live memory has taken the name since.
   */
  function restore(scope: MemoryScope, name: string): Memory | null {
    if (!isValidName(name)) return null;
    const gone = listForgotten(scope).find((m) => m.name === name);
    if (!gone || get(scope, name)) return null;
    const meta = { ...gone.meta, pinned: true, updated: localDay(now()) };
    delete meta.forgotten_at;
    delete meta.replaced_by;
    delete meta.reason;
    const back: Memory = { ...gone, meta };
    writeAtomic(fileOf(scopeDir(scope), name), serializeMemory(back));
    fs.rmSync(fileOf(forgottenDir(scope), name), { force: true });
    return back;
  }

  /**
   * The index a conversation carries (§4.2), made by code from the front matter — never a file
   * someone can edit. What matters most survives the caps: the user's own rules, then ones the
   * user brought back, then the most recently touched. Same folder → same text (cache-stable).
   */
  function index(scope: MemoryScope, opts: { layers?: boolean } = {}): MemoryIndex {
    const caps = scope.kind === 'global' ? INDEX_CAPS.global : INDEX_CAPS.project;
    // v2 layers (project scope): only what is always loaded; the rest is named by topic and searched.
    const layered = Boolean(opts.layers) && scope.kind === 'project';
    const every = list(scope);
    // A memory the daily tidy cooled stays a file (memory_read opens it) but leaves the index.
    const all = layered ? every.filter(isAlwaysLoaded) : every.filter((m) => !m.meta.cooled);
    const searched = layered ? every.filter((m) => !isAlwaysLoaded(m) && !m.meta.cooled) : [];
    const rank = (m: Memory) => (m.meta.by === 'user' ? 0 : m.meta.pinned ? 1 : 2);
    const ordered = [...all].sort((a, b) => rank(a) - rank(b) || b.meta.updated.localeCompare(a.meta.updated) || a.name.localeCompare(b.name));
    const candidates = ordered.map((m) => {
      const description = m.description.length > INDEX_DESCRIPTION_CHARS ? `${m.description.slice(0, INDEX_DESCRIPTION_CHARS - 1)}…` : m.description;
      const marks = [m.meta.type, m.meta.by === 'user' ? '사용자' : null, m.meta.open ? `답 기다림 ${m.meta.open}` : null].filter(Boolean).join(' · ');
      return `- ${m.name} (${marks}): ${description.replace(/\s+/g, ' ')}`;
    });
    const size = (line: string) => Buffer.byteLength(line, 'utf8') + 1;
    const fitsWhole = candidates.length <= caps.lines && candidates.reduce((n, l) => n + size(l), 0) <= caps.bytes;
    const lines: string[] = [];
    if (fitsWhole) lines.push(...candidates);
    else {
      // Leave room for the "… n more" line, which itself is at most ~80 bytes.
      let bytes = 0;
      for (const line of candidates) {
        if (lines.length >= caps.lines - 1 || bytes + size(line) > caps.bytes - 80) break;
        lines.push(line);
        bytes += size(line);
      }
    }
    const shown = lines.length;
    if (shown < all.length) lines.push(`- … 그 밖에 ${all.length - shown}개 (memory_read로 열 수 있음)`);
    if (searched.length) {
      // Names only (v2 measurement: a Korean request rarely shares words with an English-named note,
      // so naru alone would miss most traps; a name the AI can see, it can open).
      const names = [...searched].sort((a, b) => a.name.localeCompare(b.name)).map((m) => m.name);
      let list = '';
      let left = names.length;
      for (const name of names) {
        if (Buffer.byteLength(list, 'utf8') + name.length + 2 > SEARCHED_NAMES_BYTES) break;
        list += (list ? ', ' : '') + name;
        left -= 1;
      }
      lines.push(`- 그 밖에 ${searched.length}개는 이름만(내용은 memory_read, 낱말로는 memory_search): ${list}${left ? ` 외 ${left}개` : ''}`);
    }
    const text = lines.join('\n');
    return { text, total: all.length + searched.length, shown, bytes: Buffer.byteLength(text, 'utf8') };
  }

  /** Keep a whole original beside the forgotten ones before the tidy trims it (§5.5). */
  function keepTrimmedOriginal(scope: MemoryScope, memory: Memory): void {
    const day = localDay(now());
    writeAtomic(path.join(forgottenDir(scope), 'trimmed', `${memory.name}.${day}.md`), serializeMemory(memory));
  }

  /** A copy of one scope's folder, to put back if a tidy fails half way (§5.5: all or nothing). */
  function backupScope(scope: MemoryScope): () => void {
    const dir = scopeDir(scope);
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-memory-'));
    if (fs.existsSync(dir)) fs.cpSync(dir, copy, { recursive: true });
    return () => {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      fs.cpSync(copy, dir, { recursive: true });
      fs.rmSync(copy, { recursive: true, force: true });
    };
  }

  /** Append to the month's journal (§5.5), written by code. */
  function journal(lines: string[]): void {
    if (!lines.length) return;
    const t = now();
    const file = path.join(root, 'journal', `${localDay(t).slice(0, 7)}.md`);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.appendFileSync(file, `${lines.join('\n')}\n`, { mode: 0o600 });
  }

  /** Every project folder that has memories (for the daily tidy and the "memory n" counts). */
  function projectIds(): string[] {
    try {
      return fs
        .readdirSync(path.join(root, 'projects'), { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort();
    } catch {
      return [];
    }
  }

  // ── git (§4.4): one commit a day; reading never changes a file ──
  let gitChain: Promise<unknown> = Promise.resolve();

  function git(args: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
      execFile('git', ['-C', root, ...args], { timeout: 15_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
        if (error) reject(Object.assign(error, { stderr: String(stderr) }));
        else resolve(String(stdout));
      });
    });
  }

  /** Commit what changed. Resolves true when a commit was made. A failure only logs: the files stay. */
  function commit(message: string): Promise<boolean> {
    if (!useGit) return Promise.resolve(false);
    const job = async () => {
      try {
        fs.mkdirSync(root, { recursive: true, mode: 0o700 });
        const ignore = path.join(root, '.gitignore');
        if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '.state/\n*.tmp\n');
        if (!fs.existsSync(path.join(root, '.git'))) {
          await git(['init', '-q']);
          await git(['config', 'user.name', 'naru memory']);
          await git(['config', 'user.email', 'memory@naru.local']);
          await git(['config', 'commit.gpgsign', 'false']);
        }
        await git(['add', '-A']);
        const status = await git(['status', '--porcelain']);
        if (!status.trim()) return false;
        await git(['commit', '-q', '-m', message.slice(0, 200)]);
        return true;
      } catch (error) {
        log(`[memory] git 커밋 실패(파일은 남음): ${error instanceof Error ? error.message.split('\n')[0] : error}`);
        return false;
      }
    };
    const p = gitChain.then(job, job);
    gitChain = p.catch(() => {});
    return p;
  }

  // ── .state (outside git) ──
  const stateFile = (name: string) => path.join(root, '.state', `${name}.json`);
  function readState<T extends object>(name: string): Partial<T> {
    try {
      return JSON.parse(fs.readFileSync(stateFile(name), 'utf8')) as Partial<T>;
    } catch {
      return {};
    }
  }
  function writeState(name: string, value: object) {
    writeAtomic(stateFile(name), JSON.stringify(value, null, 2));
  }

  return { root, list, listForgotten, get, put, forget, restore, index, projectIds, commit, readState, writeState, keepTrimmedOriginal, backupScope, journal };
}

export type MemoryStore = ReturnType<typeof createMemoryStore>;
