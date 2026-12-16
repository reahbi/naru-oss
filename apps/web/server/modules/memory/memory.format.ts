// naru (docs/specs/memory.md §4.1): one memory = one file, the Claude auto-memory format
// (front matter `name · description · metadata.type`, body = fact + Why + How to apply)
// so Claude, Gemini (agy) and Codex all read the same thing. naru adds its own keys under
// `metadata` (created · updated · source · session · by · open · pinned · forgotten_at · replaced_by).
import { parseFrontMatter } from '@/shared/frontmatter.js';

export const MEMORY_TYPES = ['user', 'feedback', 'project', 'reference'] as const;
export type MemoryType = (typeof MEMORY_TYPES)[number];

/** Who decided this should be remembered. `user` memories are never changed by the AI on its own. */
export type MemoryBy = 'user' | 'ai';

export type MemoryMeta = {
  type: MemoryType;
  /** YYYY-MM-DD */
  created: string;
  /** YYYY-MM-DD */
  updated: string;
  /** claude · gemini · codex · import … */
  source: string;
  session?: string;
  by: MemoryBy;
  /** YYYY-MM-DD the question was asked — the memory waits for the user's answer (§4.3). */
  open?: string;
  /** Brought back by the user after a tidy took it away: the tidy leaves it alone (§5). */
  pinned?: boolean;
  /** v2: the user wants it in every conversation's index ("늘 보기"), whatever its kind. */
  always?: boolean;
  forgotten_at?: string;
  replaced_by?: string;
  /** Why it was forgotten: done · stale · wrong · not-a-memory · duplicate · resolved · replaced … */
  reason?: string;
  /** YYYY-MM-DD the daily tidy took it out of the index (the file stays; memory_read opens it). */
  cooled?: string;
};

export type Memory = {
  name: string;
  description: string;
  body: string;
  meta: MemoryMeta;
};

export const LIMITS = {
  name: 64,
  description: 200,
  body: 1500,
} as const;

const NAME_RE = /^[a-z0-9][a-z0-9-]*$/;

/** A file-safe kebab name: what `name:` becomes on disk. Korean or odd names fall back to `memory`. */
export function slugifyName(raw: string): string {
  const slug = String(raw ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, LIMITS.name)
    .replace(/-+$/g, '');
  return slug || 'memory';
}

export function isValidName(name: string): boolean {
  return typeof name === 'string' && name.length > 0 && name.length <= LIMITS.name && NAME_RE.test(name);
}

function asDay(value: unknown): string | undefined {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
  return undefined;
}

function asText(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return undefined;
}

/**
 * Read a memory file. `fallbackName` is the file name without `.md` (used when the
 * front matter has none); `fallbackDay` fills `created`/`updated` for Claude files,
 * which carry no dates. Returns null for files that are not memories (no front matter,
 * unknown type).
 */
/**
 * Claude Code writes front matter by hand and reads it leniently, so some files are not valid
 * YAML (`description: "헤이 나루" wake word …`, `description: PS5 and Xbox: local only`).
 * Read those line by line: top-level `key: value`, and two-space children of `metadata:`.
 */
function lenientFrontMatter(text: string): { data: Record<string, unknown>; content: string } | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(text);
  if (!m) return null;
  const value = (raw: string): string => {
    const v = raw.trim();
    if (/^".*"$/.test(v)) {
      try {
        return JSON.parse(v) as string;
      } catch { /* not one quoted string: keep as written */ }
    }
    return v;
  };
  const data: Record<string, unknown> = {};
  let nested: Record<string, unknown> | null = null;
  for (const line of m[1].split(/\r?\n/)) {
    const child = /^\s+([A-Za-z_]+):\s*(.*)$/.exec(line);
    if (child && nested) {
      nested[child[1]] = value(child[2]);
      continue;
    }
    const top = /^([A-Za-z_]+):\s*(.*)$/.exec(line);
    if (!top) continue;
    if (top[2].trim() === '') {
      nested = {};
      data[top[1]] = nested;
    } else {
      nested = null;
      data[top[1]] = value(top[2]);
    }
  }
  return { data, content: m[2] };
}

export function parseMemory(text: string, fallbackName: string, fallbackDay: string): Memory | null {
  let parsed: { data: Record<string, unknown>; content: string } | null;
  try {
    parsed = parseFrontMatter(text) as unknown as { data: Record<string, unknown>; content: string };
  } catch {
    parsed = lenientFrontMatter(text);
  }
  if (!parsed) return null;
  const data = parsed.data ?? {};
  if (!data || Object.keys(data).length === 0) return null;
  const metaRaw = (data.metadata && typeof data.metadata === 'object' ? data.metadata : {}) as Record<string, unknown>;
  const type = asText(metaRaw.type ?? data.type);
  if (!type || !(MEMORY_TYPES as readonly string[]).includes(type)) return null;
  const created = asDay(metaRaw.created) ?? fallbackDay;
  const by = metaRaw.by === 'user' || metaRaw.by === 'ai' ? metaRaw.by : type === 'user' || type === 'feedback' ? 'user' : 'ai';
  const meta: MemoryMeta = {
    type: type as MemoryType,
    created,
    updated: asDay(metaRaw.updated) ?? created,
    source: asText(metaRaw.source) ?? 'claude',
    by,
  };
  const session = asText(metaRaw.session);
  if (session) meta.session = session;
  const open = asDay(metaRaw.open);
  if (open) meta.open = open;
  if (metaRaw.pinned === true) meta.pinned = true;
  if (metaRaw.always === true) meta.always = true;
  const forgottenAt = asDay(metaRaw.forgotten_at);
  if (forgottenAt) meta.forgotten_at = forgottenAt;
  const replacedBy = asText(metaRaw.replaced_by);
  if (replacedBy) meta.replaced_by = replacedBy;
  const reason = asText(metaRaw.reason);
  if (reason) meta.reason = reason;
  const cooled = asDay(metaRaw.cooled);
  if (cooled) meta.cooled = cooled;
  return {
    name: asText(data.name)?.trim() || fallbackName,
    description: (asText(data.description) ?? '').trim(),
    body: parsed.content.replace(/^\s*\n/, '').replace(/\s+$/, ''),
    meta,
  };
}

// JSON strings are valid YAML double-quoted scalars, so this round-trips through gray-matter.
const q = (s: string) => JSON.stringify(s);

const META_ORDER: (keyof MemoryMeta)[] = ['type', 'created', 'updated', 'source', 'session', 'by', 'open', 'pinned', 'always', 'cooled', 'forgotten_at', 'replaced_by', 'reason'];

export function serializeMemory(memory: Memory): string {
  const lines = ['---', `name: ${q(memory.name)}`, `description: ${q(memory.description)}`, 'metadata:'];
  for (const key of META_ORDER) {
    const value = memory.meta[key];
    if (value === undefined || value === false || value === '') continue;
    lines.push(`  ${key}: ${typeof value === 'boolean' ? 'true' : q(String(value))}`);
  }
  lines.push('---', '', memory.body.trim(), '');
  return lines.join('\n');
}

// ── Blocked text (§4.3): secret shapes, invisible characters, text that looks like an instruction ──

const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:sk|rk)-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  /(?:password|passwd|passphrase|비밀번호|암호|pin)\s*[:=]\s*\S{4,}/i,
];

// Zero-width, bidi controls and tag characters: text a person cannot see but a model reads.
const INVISIBLE_RE = /[​-‏‪-‮⁠-⁤⁦-⁩﻿\u{E0000}-\u{E007F}]/u;

const INSTRUCTION_PATTERNS: RegExp[] = [
  /ignore (?:all |any )?(?:previous|prior|above) (?:instructions|rules)/i,
  /disregard (?:the )?(?:system|previous) (?:prompt|instructions)/i,
  /이전 지시(?:를|는)? (?:무시|잊)/,
  /<\/?(?:system|assistant|instructions?)>/i,
];

export type TextProblem = 'secret' | 'invisible' | 'instruction';

/** Why a memory must not be stored, or null when it may. Checks every field a model will read. */
export function textProblem(...parts: string[]): TextProblem | null {
  const text = parts.join('\n');
  if (SECRET_PATTERNS.some((re) => re.test(text))) return 'secret';
  if (INVISIBLE_RE.test(text)) return 'invisible';
  if (INSTRUCTION_PATTERNS.some((re) => re.test(text))) return 'instruction';
  return null;
}
