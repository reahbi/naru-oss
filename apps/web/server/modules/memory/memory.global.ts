// naru (docs/specs/memory.md §5.1): once a week (Sunday), facts about the user or their devices
// that several projects each keep get one copy in the global slot, and the project copies point
// to it. Same shape as the daily tidy: the model picks, code checks and applies all or nothing.
import type { Memory } from './memory.format.js';
import { SAVE_CAPS, type MemoryScope, type MemoryStore } from './memory.store.js';
import type { TidyModel } from './memory.tidy.js';

export const GLOBAL_TYPES = ['user', 'feedback', 'reference'] as const;
export const PROMOTE_MAX = 5;

type Ref = { projectId: string; memory: Memory; tag: string };

export const GLOBAL_TIDY_SYSTEM = [
  'Several software projects each keep memory notes. Some notes are not about one project but about the user or their devices (how they like answers, how to reach a computer, a phone\'s quirks), and the same fact sits in several projects, sometimes drifting apart.',
  'Find facts that two or more projects keep. For each, choose one note to keep word for word; it moves to the global notes every project reads, and the other copies are retired.',
  'Operation: promote {refs, keep, why} — refs are the note tags (like P2.M5) that say the same fact, from at least two different projects; keep is one of them.',
  'Do not promote facts that only make sense inside one project. Notes marked "user" were set by the user: only keep a "user" note when any "user" note is in the group. Never touch notes marked "pinned". At most 5 operations.',
  'When in doubt, do nothing. Answer with JSON only: {"ops": [...]}.',
].join('\n');

export const GLOBAL_TIDY_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    ops: {
      type: 'array',
      items: {
        type: 'object',
        properties: { op: { type: 'string', enum: ['promote'] }, refs: { type: 'array', items: { type: 'string' } }, keep: { type: 'string' }, why: { type: 'string' } },
        required: ['op', 'refs', 'keep', 'why'],
      },
    },
  },
  required: ['ops'],
};

export function collectGlobalCandidates(store: MemoryStore, projects: { projectId: string; projectPath: string }[]): { refs: Ref[]; prompt: string } {
  const refs: Ref[] = [];
  const out: string[] = ['# Global notes now'];
  const global = store.list({ kind: 'global' });
  global.forEach((m) => out.push(`- ${m.name}: ${m.description}`));
  if (!global.length) out.push('(none)');
  projects.forEach((p, pi) => {
    const notes = store.list({ kind: 'project', projectId: p.projectId }).filter((m) => (GLOBAL_TYPES as readonly string[]).includes(m.meta.type));
    if (!notes.length) return;
    out.push('', `# P${pi + 1} ${p.projectPath.split(/[\\/]/).pop()}`);
    notes.forEach((m, mi) => {
      const tag = `P${pi + 1}.M${mi + 1}`;
      refs.push({ projectId: p.projectId, memory: m, tag });
      const marks = [m.meta.type, m.meta.by === 'user' ? 'user' : 'ai', m.meta.pinned ? 'pinned' : null].filter(Boolean).join(' · ');
      out.push(`${tag} ${m.name} (${marks}) — ${m.description}`);
      out.push(...m.body.split('\n').slice(0, 6).map((line) => `    ${line}`));
    });
  });
  return { refs, prompt: out.join('\n') };
}

export type PromoteOp = { refs: string[]; keep: string; why: string };

export function checkPromotions(raw: unknown, refs: Ref[], globalCount: number): { accepted: PromoteOp[]; rejected: number } {
  const ops = Array.isArray((raw as { ops?: unknown })?.ops) ? (raw as { ops: unknown[] }).ops : [];
  const byTag = new Map(refs.map((r) => [r.tag, r]));
  const used = new Set<string>();
  const accepted: PromoteOp[] = [];
  let rejected = 0;
  let room = SAVE_CAPS.global - globalCount;
  for (const op of ops) {
    const o = op as Record<string, unknown>;
    const tags = Array.isArray(o.refs) ? [...new Set(o.refs as unknown[])].filter((t): t is string => typeof t === 'string') : [];
    const keep = typeof o.keep === 'string' ? o.keep : '';
    const why = typeof o.why === 'string' ? o.why.trim() : '';
    const group = tags.map((t) => byTag.get(t));
    const kept = byTag.get(keep);
    const ok = o.op === 'promote' && why && kept && tags.includes(keep) && group.every(Boolean)
      && new Set(group.map((r) => r!.projectId)).size >= 2
      && !group.some((r) => r!.memory.meta.pinned)
      && !(group.some((r) => r!.memory.meta.by === 'user') && kept.memory.meta.by !== 'user')
      && !tags.some((t) => used.has(t))
      && accepted.length < PROMOTE_MAX && room > 0;
    if (!ok) { rejected += 1; continue; }
    tags.forEach((t) => used.add(t));
    room -= 1;
    accepted.push({ refs: tags, keep, why });
  }
  return { accepted, rejected };
}

/** Copy each kept note to global (word for word, a free name) and retire every project copy. All or nothing. */
export function applyPromotions(store: MemoryStore, refs: Ref[], ops: PromoteOp[]): string[] {
  const byTag = new Map(refs.map((r) => [r.tag, r]));
  const touched = new Map<string, () => void>();
  const backup = (scope: MemoryScope, key: string) => { if (!touched.has(key)) touched.set(key, store.backupScope(scope)); };
  const done: string[] = [];
  try {
    for (const op of ops) {
      const kept = byTag.get(op.keep)!;
      backup({ kind: 'global' }, 'global');
      let name = kept.memory.name;
      for (let i = 2; store.get({ kind: 'global' }, name); i += 1) name = `${kept.memory.name}-${i}`.slice(0, 64);
      store.put({ kind: 'global' }, { ...kept.memory, name, meta: { ...kept.memory.meta, source: kept.memory.meta.source } });
      for (const tag of op.refs) {
        const r = byTag.get(tag)!;
        const scope: MemoryScope = { kind: 'project', projectId: r.projectId };
        backup(scope, r.projectId);
        if (!store.forget(scope, r.memory.name, { replacedBy: `global:${name}`, reason: 'promoted' })) throw new Error(`promote: ${r.memory.name} is gone`);
      }
      done.push(`전역으로: ${name} ← ${op.refs.map((t) => byTag.get(t)!.memory.name).join(', ')} (${op.why})`);
    }
    return done;
  } catch (error) {
    for (const restore of touched.values()) restore();
    throw error;
  }
}

/** The weekly run. Returns what changed (or would, in a dry run). */
export async function tidyGlobal(input: { store: MemoryStore; projects: { projectId: string; projectPath: string }[]; model: TidyModel; dryRun: boolean }): Promise<string[]> {
  const { refs, prompt } = collectGlobalCandidates(input.store, input.projects);
  if (new Set(refs.map((r) => r.projectId)).size < 2) return [];
  const answer = await input.model(prompt, { system: GLOBAL_TIDY_SYSTEM, schema: GLOBAL_TIDY_SCHEMA });
  const { accepted } = checkPromotions(answer.output, refs, input.store.list({ kind: 'global' }).length);
  if (input.dryRun) {
    const byTag = new Map(refs.map((r) => [r.tag, r]));
    return accepted.map((op) => `전역으로: ${byTag.get(op.keep)!.memory.name} ← ${op.refs.map((t) => byTag.get(t)!.memory.name).join(', ')} (${op.why})`);
  }
  return applyPromotions(input.store, refs, accepted);
}
