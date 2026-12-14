/**
 * naru: fixes words the speech-to-text engine keeps getting wrong.
 *
 * The Mac engine (Cohere Transcribe 2) takes no vocabulary hint, so coding
 * words and project names come back spelled as they sound ("나로 안드로이드",
 * "commit and" with the "push" dropped). Every transcript naru receives — the
 * composer mic, the phone app and the phone secretary — passes through here.
 *
 * Two layers:
 * - built-in rules below: generic words any user says the same way;
 * - the user's own list in `~/.naru/stt-corrections.json` (or
 *   `NARU_STT_CORRECTIONS`), for project and people names. Kept out of the
 *   code so the public build carries no one's private names. The file is
 *   re-read when it changes, so adding a word needs no restart:
 *
 *   [{ "heard": ["나로 안드로이드"], "said": "나루 안드로이드" }]
 *
 *   `heard` matches whole words, case ignored, any run of spaces (or none)
 *   between its words.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type Rule = { pattern: RegExp; replace: string | ((...match: string[]) => string) };

/** Not inside a longer word: no letter or Hangul right before. */
const START = '(?<![\\p{L}\\p{N}])';
/** Latin words must also end; Korean particles may follow directly. */
const LATIN_END = '(?![A-Za-z0-9])';

const BUILT_IN: Rule[] = [
  // "commit and push" often loses its last word.
  {
    pattern: new RegExp(`${START}(commit|커밋|컴밋)(\\s*)(and|앤드|앤|엔드|엔)(?![\\p{L}\\p{N}])(?!\\s*(?:push|푸시|푸쉬))`, 'giu'),
    replace: (_m, commit: string, gap: string, and: string) =>
      /^[a-z]/i.test(and) ? `${commit} ${and} push` : `${commit}${gap}${and} 푸시`,
  },
  { pattern: new RegExp(`${START}컴밋`, 'gu'), replace: '커밋' },
  { pattern: new RegExp(`${START}잠간`, 'gu'), replace: '잠깐' },
];

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function ruleFromEntry(heard: string, said: string): Rule | null {
  const words = heard.trim().split(/\s+/).filter(Boolean);
  if (!words.length || !said.trim()) return null;
  const body = words.map(escape).join('\\s*');
  const end = /[A-Za-z0-9]$/.test(heard.trim()) ? LATIN_END : '';
  const to = said.trim();
  return { pattern: new RegExp(`${START}${body}${end}`, 'giu'), replace: () => to };
}

export function parseUserCorrections(raw: string): Rule[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const rules: Rule[] = [];
  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object') continue;
    const { heard, said } = entry as { heard?: unknown; said?: unknown };
    if (typeof said !== 'string') continue;
    const list = Array.isArray(heard) ? heard : [heard];
    for (const one of list) {
      if (typeof one !== 'string') continue;
      const rule = ruleFromEntry(one, said);
      if (rule) rules.push(rule);
    }
  }
  return rules;
}

export function userCorrectionsPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.NARU_STT_CORRECTIONS
    ? path.resolve(env.NARU_STT_CORRECTIONS)
    : path.join(os.homedir(), '.naru', 'stt-corrections.json');
}

let cache: { file: string; mtimeMs: number; rules: Rule[] } | null = null;

function loadUserRules(file: string): Rule[] {
  let mtimeMs: number;
  try {
    mtimeMs = fs.statSync(file).mtimeMs;
  } catch {
    cache = { file, mtimeMs: -1, rules: [] };
    return [];
  }
  if (cache && cache.file === file && cache.mtimeMs === mtimeMs) return cache.rules;
  let rules: Rule[] = [];
  try {
    rules = parseUserCorrections(fs.readFileSync(file, 'utf8'));
  } catch {
    rules = [];
  }
  cache = { file, mtimeMs, rules };
  return rules;
}

/** Applies the user's list first (longer, specific names), then the built-in rules. */
export function applySttCorrections(text: string, options: { file?: string; userRules?: Rule[] } = {}): string {
  if (!text) return text;
  const rules = [...(options.userRules ?? loadUserRules(options.file ?? userCorrectionsPath())), ...BUILT_IN];
  let out = text;
  for (const rule of rules) {
    rule.pattern.lastIndex = 0;
    out = out.replace(rule.pattern, rule.replace as (substring: string, ...args: string[]) => string);
  }
  return out;
}
