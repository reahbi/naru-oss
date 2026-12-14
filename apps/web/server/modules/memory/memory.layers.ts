// naru (artifacts/memory-v2/PLAN-FINAL.md 4·5단계): which memories every conversation carries, and
// finding the rest when they matter.
//  - Always loaded: what the user set in a conversation, what they marked "늘 보기", open questions.
//    Imported Claude memories carry `by: user` only because of their kind, so they are not enough.
//  - Everything else is searched: the AI with memory_search, and naru itself with the user's
//    message, which puts at most a few matching lines in front of that turn.
import type { Memory } from './memory.format.js';

export function isAlwaysLoaded(m: Memory): boolean {
  if (m.meta.cooled) return Boolean(m.meta.always);
  return Boolean(m.meta.always || m.meta.open || (m.meta.by === 'user' && m.meta.source !== 'claude-import'));
}

// Words that say nothing about which memory is meant (Korean chat filler and English glue).
const STOP = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'not', 'use', 'when', 'you', 'can', 'what', 'how', 'into', 'then', 'only',
  '이거', '이것', '그거', '저거', '이제', '지금', '그냥', '좀', '다시', '한번', '해줘', '해봐', '해', '줘', '봐', '것', '수', '때', '등', '및',
  '그', '이', '저', '어', '음', '네', '응', '확인', '진행', '같이', '내가', '너가', '우리', '근데', '그리고', '하고', '있는', '있어', '없어',
]);

/** Letter/digit runs of 2+ (Hangul included), lower-cased, filler removed. kebab names split on '-'. */
export function words(text: string): string[] {
  const out = String(text ?? '').toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [];
  return out.filter((w) => !STOP.has(w));
}

/** A query word matches a memory word when one starts with the other (Korean endings ride on words). */
const matches = (q: string, w: string) => q === w || (q.length >= 2 && w.length >= 2 && (w.length > q.length ? w.startsWith(q) : q.startsWith(w) && w.length >= 3));

type Doc = { m: Memory; name: string[]; desc: string[]; body: string[] };

export type SearchHit = { memory: Memory; score: number; strong: number };

/**
 * Score memories against a query: each distinct query word adds its rarity (idf) times where it
 * was found — name 3, description 2, body 1. `strong` counts query words found in the name or
 * description, the part a reader sees.
 */
export function searchMemories(memories: Memory[], query: string): SearchHit[] {
  const qs = [...new Set(words(query))].slice(0, 40);
  if (!qs.length || !memories.length) return [];
  const docs: Doc[] = memories.map((m) => ({ m, name: words(m.name.replace(/-/g, ' ')), desc: words(m.description), body: words(m.body) }));
  const n = docs.length;
  const hits: SearchHit[] = [];
  const df = new Map<string, number>();
  for (const q of qs) df.set(q, docs.filter((d) => [...d.name, ...d.desc, ...d.body].some((w) => matches(q, w))).length);
  for (const d of docs) {
    let score = 0;
    let strong = 0;
    for (const q of qs) {
      const f = df.get(q) ?? 0;
      if (!f) continue;
      const idf = Math.log(1 + n / f);
      const field = d.name.some((w) => matches(q, w)) ? 3 : d.desc.some((w) => matches(q, w)) ? 2 : d.body.some((w) => matches(q, w)) ? 1 : 0;
      if (!field) continue;
      score += idf * field;
      if (field >= 2) strong += 1;
    }
    if (score > 0) hits.push({ memory: d.m, score, strong });
  }
  return hits.sort((a, b) => b.score - a.score || a.memory.name.localeCompare(b.memory.name));
}

/** What naru attaches to a turn on its own: few, and only clear matches (an unrelated line is noise). */
export const RELEVANT_MAX = 3;
/** Share of the memory's own name + description (weighted by rarity) the message must cover. */
export const RELEVANT_MIN_COVERAGE = Number(process.env.NARU_MEMORY_RELEVANT_COVERAGE ?? 0.3);
export const RELEVANT_MIN_WORDS = 2;

/**
 * The searched memories a user's message is clearly about. Seen from the memory's side: the
 * message has to cover a good part of what the memory's name and description say (rare words
 * count more), so a long message that happens to share common words does not pull notes in.
 */
export function relevantMemories(memories: Memory[], userText: string, skip: Set<string>): Memory[] {
  const qs = [...new Set(words(userText))];
  if (!qs.length) return [];
  const pool = memories.filter((m) => !skip.has(m.name));
  const docs = memories.map((m) => new Set([...words(m.name.replace(/-/g, ' ')), ...words(m.description)]));
  const n = docs.length;
  const df = (w: string) => docs.filter((d) => [...d].some((x) => matches(w, x))).length;
  const scored: { memory: Memory; coverage: number }[] = [];
  for (const m of pool) {
    const own = [...new Set([...words(m.name.replace(/-/g, ' ')), ...words(m.description)])];
    let total = 0;
    let hit = 0;
    let count = 0;
    for (const w of own) {
      const idf = Math.log(1 + n / Math.max(1, df(w)));
      total += idf;
      if (qs.some((q) => matches(q, w))) { hit += idf; count += 1; }
    }
    if (total > 0 && count >= RELEVANT_MIN_WORDS && hit / total >= RELEVANT_MIN_COVERAGE) scored.push({ memory: m, coverage: hit / total });
  }
  return scored.sort((a, b) => b.coverage - a.coverage).slice(0, RELEVANT_MAX).map((s) => s.memory);
}
