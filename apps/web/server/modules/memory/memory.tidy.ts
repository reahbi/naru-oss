// naru (docs/specs/memory.md §5): the daily tidy — the same rules whichever model runs it.
// The model only picks operations from a fixed list (no new text, no rewriting, no index); code
// checks every one and applies them all or none. One tool-free call per project that changed.
import type { Memory } from './memory.format.js';
import type { InstructionFile } from './memory.instructions.js';
import { localDay, type MemoryScope, type MemoryStore } from './memory.store.js';

export const FORGET_REASONS = ['done', 'stale', 'wrong', 'not-a-memory', 'duplicate'] as const;
export type ForgetReason = (typeof FORGET_REASONS)[number];

export type TidyOp =
  | { op: 'merge'; ids: number[]; keep: number; why: string }
  | { op: 'replace'; old: number; new: number; why: string }
  | { op: 'trim'; id: number; keep_lines: number[]; why: string }
  | { op: 'close'; id: number; why: string }
  | { op: 'forget'; id: number; reason: ForgetReason; why: string }
  | { op: 'cool'; id: number; why: string };

export type TidyMaterial = {
  memories: Memory[];
  /** The user's own messages since the last tidy, newest first. */
  userLines: { day: string; text: string }[];
  /** Commit titles since the last tidy, newest first. */
  commits: string[];
  /** name → how often a conversation opened or cited it, and when last. */
  usage: Record<string, { uses: number; last: string }>;
  /** The instruction files every conversation of this project already loads (v2 §15.4). */
  instructions?: InstructionFile[];
};

/** What the daily tidy may apply without the user (v2): only taking a note out of the index. */
export const AUTO_TIDY_OPS: ReadonlySet<TidyOp['op']> = new Set(['cool']);

export const TIDY_MAX_OPS = 20;
export const TIDY_MAX_SHARE = 0.25;
const USER_TEXT_BUDGET = 40_000;
const COMMITS_MAX = 30;
const INSTRUCTIONS_BUDGET = 40_000;

/** The day's cap (§5.5): 25% of the active memories, at most 20 operations, at least 1. */
export function tidyCap(activeCount: number): number {
  return Math.max(1, Math.min(TIDY_MAX_OPS, Math.floor(activeCount * TIDY_MAX_SHARE)));
}

export const TIDY_SYSTEM = [
  'You tidy the memory notes of one software project. Several AI assistants (Claude, Gemini, Codex) read these notes at the start of every conversation, so every useless note costs every conversation.',
  'A good note is something a new conversation would otherwise get wrong and cannot learn from the code, git or docs: the user\'s instructions and corrections, a decision and its reason, a trap learned the hard way, a fact about a device or the outside world, a question waiting for the user.',
  'You may only choose operations from this list. You never write new text.',
  '- merge {ids, keep, why}: notes that say the same thing; only `keep` stays, word for word.',
  '- replace {old, new, why}: the note `new` makes the note `old` obsolete.',
  '- trim {id, keep_lines, why}: keep only these body line numbers; the other lines are progress logs or details that no longer matter. Keep at least one line. Never trim to change the meaning.',
  '- close {id, why}: a note marked "open" (waiting for the user) whose answer has come.',
  '- forget {id, reason, why}: reason is done (the work it tracked is finished), stale (no longer true), wrong (contradicted), not-a-memory (a progress log, an answer, tool output), or duplicate.',
  '- cool {id, why}: keep the note but take it out of the index; for notes nobody used for a long time that still might be useful, and for notes that only repeat an instruction file (cite its I<n>).',

  'Rules: notes marked "user" were set by the user: never forget, trim, cool or replace them, and in a merge only another "user" note may be dropped. Notes marked "pinned" must not be touched at all. Touch each note at most once.',
  'Every operation needs evidence in `why`: cite U<n> (a user message), C<n> (a commit title), I<n> (an instruction file) or M<n> (another note). For trim and cool a short reason is enough.',
  'First, when instruction files are listed (I<n>): every conversation already loads them. Go through every note and ask: is its rule or fact already stated in an instruction file, in any language or wording (an English note can repeat a Korean file)? If so, cool it and cite that I<n> — this is safe (the note stays searchable) and expected; do it even for notes marked "user". Keep a note that adds a concrete detail, reason or case the file lacks.',
  'For every other operation: when in doubt, do nothing. Most days the right answer is a few operations or none.',
  'Answer with JSON only: {"ops": [...]}, using the M numbers as ids.',
].join('\n');

export const TIDY_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    ops: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          op: { type: 'string', enum: ['merge', 'replace', 'trim', 'close', 'forget', 'cool'] },
          id: { type: 'integer' },
          ids: { type: 'array', items: { type: 'integer' } },
          keep: { type: 'integer' },
          old: { type: 'integer' },
          new: { type: 'integer' },
          keep_lines: { type: 'array', items: { type: 'integer' } },
          reason: { type: 'string', enum: [...FORGET_REASONS] },
          why: { type: 'string' },
        },
        required: ['op', 'why'],
      },
    },
  },
  required: ['ops'],
};

/**
 * The same answer shape for Codex (`codex exec --output-schema`): OpenAI's strict structured
 * output wants `additionalProperties: false` and every property required, so optional ones
 * become nullable. Works on any of the tidy schemas.
 */
export function strictSchema(schema: unknown): unknown {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return schema;
  const s = schema as Record<string, unknown>;
  if (s.type === 'object' && s.properties && typeof s.properties === 'object') {
    const required = new Set(Array.isArray(s.required) ? (s.required as string[]) : []);
    const properties: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(s.properties as Record<string, unknown>)) {
      const inner = strictSchema(value) as Record<string, unknown>;
      if (required.has(key)) properties[key] = inner;
      else {
        const type = inner.type;
        properties[key] = {
          ...inner,
          type: Array.isArray(type) ? [...type, 'null'] : [type, 'null'],
          ...(Array.isArray(inner.enum) ? { enum: [...(inner.enum as unknown[]), null] } : {}),
        };
      }
    }
    return { ...s, additionalProperties: false, required: Object.keys(properties), properties };
  }
  if (s.type === 'array' && s.items) return { ...s, items: strictSchema(s.items) };
  return s;
}

/** Drop the nulls a strict-schema answer carries, so the same checks read it. */
export function withoutNulls(output: unknown): unknown {
  const ops = (output as { ops?: unknown[] } | null)?.ops;
  if (!Array.isArray(ops)) return output;
  return { ops: ops.map((op) => (op && typeof op === 'object' ? Object.fromEntries(Object.entries(op).filter(([, v]) => v !== null)) : op)) };
}

const bodyLines = (m: Memory) => m.body.split('\n');

/** The prompt: numbered notes with numbered body lines, the user's words, commit titles. */
export function renderTidyMaterial(material: TidyMaterial, today: string): string {
  const out: string[] = [`Today: ${today}`, '', '# Notes'];
  material.memories.forEach((m, i) => {
    const use = material.usage[m.name];
    const marks = [
      m.meta.type,
      m.meta.by === 'user' ? 'user' : 'ai',
      m.meta.pinned ? 'pinned' : null,
      m.meta.open ? `open since ${m.meta.open}` : null,
      m.meta.cooled ? 'cooled' : null,
      `updated ${m.meta.updated}`,
      use ? `used ${use.uses}× last ${use.last}` : 'never used',
    ].filter(Boolean).join(' · ');
    out.push(`M${i + 1} ${m.name} (${marks}) — ${m.description}`);
    bodyLines(m).forEach((line, n) => out.push(`  ${n + 1}| ${line}`));
  });
  out.push('', '# The user\'s messages since the last tidy (newest first)');
  let budget = USER_TEXT_BUDGET;
  let n = 0;
  for (const line of material.userLines) {
    const text = line.text.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    if (text.length > budget) break;
    budget -= text.length;
    n += 1;
    out.push(`U${n} [${line.day}] ${text}`);
  }
  if (n === 0) out.push('(none)');
  out.push('', '# Commit titles since the last tidy (newest first)');
  const commits = material.commits.slice(0, COMMITS_MAX);
  commits.forEach((title, i) => out.push(`C${i + 1} ${title}`));
  if (!commits.length) out.push('(none)');
  const files = material.instructions ?? [];
  if (files.length) {
    out.push('', '# Instruction files every conversation already loads');
    let left = INSTRUCTIONS_BUDGET;
    files.forEach((file, i) => {
      const text = file.text.slice(0, Math.max(0, left));
      left -= text.length;
      out.push(`I${i + 1} ${file.name}`, text, '');
    });
  }
  return out.join('\n');
}

export type CheckedOps = { accepted: TidyOp[]; rejected: { op: unknown; why: string }[]; full: boolean };

const EVIDENCE_RE = /\b[UCIM]\d+\b/;

/** Every rule of §5.5 the code enforces. A bad operation is dropped alone; the rest stand. */
export function checkTidyOps(raw: unknown, material: Pick<TidyMaterial, 'memories' | 'userLines' | 'commits' | 'instructions'>): CheckedOps {
  const memories = material.memories;
  const ops = Array.isArray((raw as { ops?: unknown })?.ops) ? (raw as { ops: unknown[] }).ops : [];
  const accepted: TidyOp[] = [];
  const rejected: { op: unknown; why: string }[] = [];
  const touched = new Set<number>();
  const active = memories.filter((m) => !m.meta.cooled).length;
  const cap = tidyCap(active);
  const at = (id: unknown): Memory | null => (Number.isInteger(id) && (id as number) >= 1 && (id as number) <= memories.length ? memories[(id as number) - 1] : null);
  const citesExisting = (why: string) => {
    for (const ref of why.match(/\b[UCIM]\d+\b/g) ?? []) {
      const n = Number(ref.slice(1));
      if (ref[0] === 'I' && (n < 1 || n > (material.instructions?.length ?? 0))) return false;
      if (ref[0] === 'M' && !at(n)) return false;
      if (ref[0] === 'C' && (n < 1 || n > Math.min(material.commits.length, COMMITS_MAX))) return false;
      if (ref[0] === 'U' && (n < 1 || n > material.userLines.length)) return false;
    }
    return true;
  };

  for (const op of ops) {
    const reject = (why: string) => rejected.push({ op, why });
    if (!op || typeof op !== 'object') { reject('not an object'); continue; }
    const o = op as Record<string, unknown>;
    const why = typeof o.why === 'string' ? o.why.trim() : '';
    if (!why) { reject('no evidence'); continue; }
    if (!citesExisting(why)) { reject('cites something that is not there'); continue; }
    const needsCite = o.op === 'merge' || o.op === 'replace' || o.op === 'close' || o.op === 'forget';
    if (needsCite && !EVIDENCE_RE.test(why)) { reject('no U/C/M evidence'); continue; }
    if (accepted.length >= cap) { reject(`over the day's cap (${cap})`); continue; }

    const claim = (ids: number[]) => {
      if (ids.some((id) => touched.has(id))) return false;
      ids.forEach((id) => touched.add(id));
      return true;
    };

    if (o.op === 'merge') {
      const ids = Array.isArray(o.ids) ? [...new Set(o.ids as unknown[])] : [];
      const keep = o.keep;
      const all = ids.map(at);
      if (ids.length < 2 || all.some((m) => !m) || !ids.includes(keep as number)) { reject('bad ids'); continue; }
      const kept = at(keep)!;
      const dropped = ids.filter((id) => id !== keep).map((id) => at(id)!);
      if ([kept, ...dropped].some((m) => m.meta.pinned)) { reject('pinned'); continue; }
      if (dropped.some((m) => m.meta.by === 'user') && kept.meta.by !== 'user') { reject('would drop a user note for an AI one'); continue; }
      if (!claim(ids as number[])) { reject('touches a note twice'); continue; }
      accepted.push({ op: 'merge', ids: ids as number[], keep: keep as number, why });
    } else if (o.op === 'replace') {
      const oldM = at(o.old);
      const newM = at(o.new);
      if (!oldM || !newM || o.old === o.new) { reject('bad ids'); continue; }
      if (oldM.meta.pinned || newM.meta.pinned) { reject('pinned'); continue; }
      if (oldM.meta.by === 'user' && newM.meta.by !== 'user') { reject('would replace a user note with an AI one'); continue; }
      if (!claim([o.old as number, o.new as number])) { reject('touches a note twice'); continue; }
      accepted.push({ op: 'replace', old: o.old as number, new: o.new as number, why });
    } else if (o.op === 'trim') {
      const m = at(o.id);
      const lines = Array.isArray(o.keep_lines) ? [...new Set(o.keep_lines as unknown[])].filter((n) => Number.isInteger(n)) as number[] : [];
      if (!m) { reject('bad id'); continue; }
      const total = bodyLines(m).length;
      if (m.meta.by === 'user') { reject('user note'); continue; }
      if (m.meta.pinned) { reject('pinned'); continue; }
      if (!lines.length || lines.length >= total || lines.some((n) => n < 1 || n > total)) { reject('keep_lines out of range or keeps everything'); continue; }
      if (!bodyLines(m).some((line, i) => lines.includes(i + 1) && line.trim())) { reject('keeps only blank lines'); continue; }
      if (!claim([o.id as number])) { reject('touches a note twice'); continue; }
      accepted.push({ op: 'trim', id: o.id as number, keep_lines: lines.sort((a, b) => a - b), why });
    } else if (o.op === 'close') {
      const m = at(o.id);
      if (!m) { reject('bad id'); continue; }
      if (!m.meta.open) { reject('not an open note'); continue; }
      if (m.meta.by === 'user' || m.meta.pinned) { reject('user or pinned note'); continue; }
      if (!/\b[UC]\d+\b/.test(why)) { reject('closing needs a user message or commit'); continue; }
      if (!claim([o.id as number])) { reject('touches a note twice'); continue; }
      accepted.push({ op: 'close', id: o.id as number, why });
    } else if (o.op === 'forget') {
      const m = at(o.id);
      if (!m) { reject('bad id'); continue; }
      if (!(FORGET_REASONS as readonly string[]).includes(o.reason as string)) { reject('bad reason'); continue; }
      if (m.meta.by === 'user' || m.meta.pinned) { reject('user or pinned note'); continue; }
      if (!claim([o.id as number])) { reject('touches a note twice'); continue; }
      accepted.push({ op: 'forget', id: o.id as number, reason: o.reason as ForgetReason, why });
    } else if (o.op === 'cool') {
      const m = at(o.id);
      if (!m) { reject('bad id'); continue; }
      // A user note may be cooled only for repeating an instruction file (it stays, and memory_search finds it).
      const repeatsFile = /\bI\d+\b/.test(why);
      if ((m.meta.by === 'user' && !repeatsFile) || m.meta.always || m.meta.pinned || m.meta.cooled || m.meta.open) { reject('user, always, pinned, open or already cooled'); continue; }
      if (!claim([o.id as number])) { reject('touches a note twice'); continue; }
      accepted.push({ op: 'cool', id: o.id as number, why });
    } else {
      reject('unknown op');
    }
  }
  return { accepted, rejected, full: accepted.length >= cap };
}

/** One readable line per operation, for the journal and the "어제 정리" footnote. */
export function describeOp(op: TidyOp, memories: Memory[]): string {
  const n = (id: number) => memories[id - 1]?.name ?? `M${id}`;
  switch (op.op) {
    case 'merge': return `합침: ${op.ids.filter((id) => id !== op.keep).map(n).join(', ')} → ${n(op.keep)} (${op.why})`;
    case 'replace': return `대체: ${n(op.old)} → ${n(op.new)} (${op.why})`;
    case 'trim': return `줄임: ${n(op.id)} — ${op.keep_lines.length}줄 남김 (${op.why})`;
    case 'close': return `닫음: ${n(op.id)} (${op.why})`;
    case 'forget': return `잊음: ${n(op.id)} — ${op.reason} (${op.why})`;
    case 'cool': return `목차에서 뺌: ${n(op.id)} (${op.why})`;
  }
}

/** Apply all or nothing (§5.5). Returns what each operation did. */
export function applyTidyOps(store: MemoryStore, scope: MemoryScope, memories: Memory[], ops: TidyOp[], today: string): string[] {
  const restore = store.backupScope(scope);
  const done: string[] = [];
  try {
    for (const op of ops) {
      const m = (id: number) => memories[id - 1];
      if (op.op === 'merge') {
        for (const id of op.ids) if (id !== op.keep && !store.forget(scope, m(id).name, { replacedBy: m(op.keep).name, reason: 'duplicate' })) throw new Error(`merge: ${m(id).name} is gone`);
      } else if (op.op === 'replace') {
        if (!store.forget(scope, m(op.old).name, { replacedBy: m(op.new).name, reason: 'replaced' })) throw new Error(`replace: ${m(op.old).name} is gone`);
      } else if (op.op === 'trim') {
        const current = store.get(scope, m(op.id).name);
        if (!current) throw new Error(`trim: ${m(op.id).name} is gone`);
        store.keepTrimmedOriginal(scope, current);
        const body = bodyLines(current).filter((_, i) => op.keep_lines.includes(i + 1)).join('\n');
        store.put(scope, { ...current, body });
      } else if (op.op === 'close') {
        if (!store.forget(scope, m(op.id).name, { reason: 'resolved' })) throw new Error(`close: ${m(op.id).name} is gone`);
      } else if (op.op === 'forget') {
        if (!store.forget(scope, m(op.id).name, { reason: op.reason })) throw new Error(`forget: ${m(op.id).name} is gone`);
      } else if (op.op === 'cool') {
        const current = store.get(scope, m(op.id).name);
        if (!current) throw new Error(`cool: ${m(op.id).name} is gone`);
        store.put(scope, { ...current, meta: { ...current.meta, cooled: today } });
      }
      done.push(describeOp(op, memories));
    }
    return done;
  } catch (error) {
    restore();
    throw error;
  }
}

export type TidyModel = (prompt: string, job: { system: string; schema: Record<string, unknown> }) => Promise<{ output: unknown; route?: string }>;

export type TidyProjectResult = {
  projectId: string;
  ran: boolean;
  dryRun: boolean;
  applied: string[];
  rejected: number;
  full: boolean;
  paused?: boolean;
  error?: string;
};

/** One project's tidy: material → model → checks → apply (or only log, the first week). */
export async function tidyProject(input: {
  store: MemoryStore;
  projectId: string;
  material: Omit<TidyMaterial, 'memories'>;
  model: TidyModel;
  dryRun: boolean;
  now: Date;
}): Promise<TidyProjectResult & { prompt: string; ops: TidyOp[] }> {
  const scope: MemoryScope = { kind: 'project', projectId: input.projectId };
  const memories = input.store.list(scope);
  const material: TidyMaterial = { ...input.material, memories };
  const today = localDay(input.now);
  const prompt = renderTidyMaterial(material, today);
  const answer = await input.model(prompt, { system: TIDY_SYSTEM, schema: TIDY_SCHEMA });
  const checked = checkTidyOps(answer.output, material);
  // v2 (artifacts/memory-v2/PLAN-FINAL.md 1단계): on its own the tidy only takes notes out of the
  // index (`cool`). Forgetting, merging, trimming and closing are written to the journal as
  // proposals; the user has them done in a conversation ("기억 정리해 줘").
  const automatic = input.dryRun ? [] : checked.accepted.filter((op) => AUTO_TIDY_OPS.has(op.op));
  const proposed = checked.accepted.filter((op) => !automatic.includes(op));
  const applied = [
    ...(automatic.length ? applyTidyOps(input.store, scope, memories, automatic, today) : []),
    ...proposed.map((op) => (input.dryRun ? describeOp(op, memories) : `제안(적용 안 함) ${describeOp(op, memories)}`)),
  ];
  return { projectId: input.projectId, ran: true, dryRun: input.dryRun, applied, rejected: checked.rejected.length, full: checked.full && automatic.length > 0, prompt, ops: automatic };
}
