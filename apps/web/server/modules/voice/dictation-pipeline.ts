/**
 * naru (T2-1, docs/specs/desktop-ux-upgrades.md): rule-based post-processing
 * for composer voice dictation (zero tokens, <1ms, works for every STT engine
 * including Cohere Transcribe 2 which accepts no vocabulary prompt).
 *
 * Modified for naru — pipeline ordering (fillers before term spelling) and
 * dictionary schema (`term`, `heardAs`, `hint`) adapted from stablyai/orca (MIT).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type DictationTerm = {
  term: string;
  heardAs?: string;
  /** Optional project scope (`null` or omitted = applies to every project). */
  projectId?: string | null;
  /** True for auto-injected project name hints: joins spaced syllables, never recases a single word. */
  hint?: true;
};

export type DictationSettings = {
  removeFillerWords: boolean;
  useProjectNameHint: boolean;
  terms: DictationTerm[];
};

export const MAX_DICTATION_TERMS = 500;
export const MAX_DICTATION_TERM_LENGTH = 100;

export const DEFAULT_DICTATION_SETTINGS: DictationSettings = {
  removeFillerWords: true,
  useProjectNameHint: true,
  terms: [],
};

const START = '(?<![\\p{L}\\p{N}])';
const LATIN_END = '(?![A-Za-z0-9])';
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function dictationSettingsPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.NARU_DICTATION_SETTINGS
    ? path.resolve(env.NARU_DICTATION_SETTINGS)
    : path.join(os.homedir(), '.naru', 'dictation-settings.json');
}

export function normalizeDictationTerms(value: unknown): DictationTerm[] {
  if (!Array.isArray(value)) return [];
  const terms: DictationTerm[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue;
    const raw = entry as { term?: unknown; heardAs?: unknown; projectId?: unknown };
    if (typeof raw.term !== 'string' || !raw.term.trim()) continue;
    const term = raw.term.trim().slice(0, MAX_DICTATION_TERM_LENGTH);
    const heardAs = typeof raw.heardAs === 'string'
      ? raw.heardAs.trim().slice(0, MAX_DICTATION_TERM_LENGTH)
      : '';
    const projectId = typeof raw.projectId === 'string' && raw.projectId.trim()
      ? raw.projectId.trim()
      : null;
    const key = `${projectId ?? ''}\u0000${term}\u0000${heardAs}`;
    if (seen.has(key)) continue;
    seen.add(key);
    terms.push({
      term,
      ...(heardAs ? { heardAs } : {}),
      ...(projectId ? { projectId } : {}),
    });
    if (terms.length >= MAX_DICTATION_TERMS) break;
  }
  return terms;
}

export function normalizeDictationSettings(value: unknown): DictationSettings {
  if (!value || typeof value !== 'object') {
    return { ...DEFAULT_DICTATION_SETTINGS, terms: [] };
  }
  const raw = value as Record<string, unknown>;
  return {
    removeFillerWords: typeof raw.removeFillerWords === 'boolean'
      ? raw.removeFillerWords
      : DEFAULT_DICTATION_SETTINGS.removeFillerWords,
    useProjectNameHint: typeof raw.useProjectNameHint === 'boolean'
      ? raw.useProjectNameHint
      : DEFAULT_DICTATION_SETTINGS.useProjectNameHint,
    terms: normalizeDictationTerms(raw.terms),
  };
}

let cachedSettings: { file: string; mtimeMs: number; settings: DictationSettings } | null = null;

export function readDictationSettings(file = dictationSettingsPath()): DictationSettings {
  let mtimeMs: number;
  try {
    mtimeMs = fs.statSync(file).mtimeMs;
  } catch {
    cachedSettings = { file, mtimeMs: -1, settings: { ...DEFAULT_DICTATION_SETTINGS, terms: [] } };
    return cachedSettings.settings;
  }
  if (cachedSettings && cachedSettings.file === file && cachedSettings.mtimeMs === mtimeMs) {
    return cachedSettings.settings;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const settings = normalizeDictationSettings(parsed);
    cachedSettings = { file, mtimeMs, settings };
    return settings;
  } catch {
    const fallback = { ...DEFAULT_DICTATION_SETTINGS, terms: [] };
    cachedSettings = { file, mtimeMs, settings: fallback };
    return fallback;
  }
}

export function writeDictationSettings(next: unknown, file = dictationSettingsPath()): DictationSettings {
  const normalized = normalizeDictationSettings(next);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8');
  cachedSettings = null;
  return normalized;
}

/**
 * Minimal, conservative filler removal for composer dictation only.
 *
 * Strips standalone leading Korean hesitation fillers ("음", "어", "으음", "어어")
 * ONLY when followed by actual speech, so standalone "어" answers and content
 * words ("그 파일", "저기 버튼", "음악", "어제") are never touched.
 * Also strips standalone English fillers ("um", "uh", "erm") when followed by text.
 */
export function removeMinimalFillers(text: string): string {
  if (!text) return text;
  let out = text;

  // Strip repeated leading Korean hesitation fillers at the start of a line/sentence
  // only when non-empty content remains after them.
  const koLeading = /(^|(?:[.?!]\s+|\n\s*))(?:(?:음+|어+|으음+)(?:[,\s]+))+(?=\S)/gu;
  out = out.replace(koLeading, '$1');

  // Strip standalone English fillers ("um", "uh", "erm") followed by more speech.
  const enFiller = /(^|[\s,(])(?:um+|uh+|erm+)(?:[,.\s]+)(?=\S)/giu;
  out = out.replace(enFiller, '$1');

  return out.replace(/[ \t]{2,}/g, ' ').trim();
}

function buildTermPattern(phrase: string): RegExp | null {
  const words = phrase.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const body = words.map(escapeRegExp).join('\\s*');
  const end = /[A-Za-z0-9]$/.test(phrase.trim()) ? LATIN_END : '';
  return new RegExp(`${START}${body}${end}`, 'giu');
}

function buildHintPattern(projectName: string): RegExp | null {
  const trimmed = projectName.trim();
  // Only split multi-word / hyphen / underscore / camelCase names so a plain
  // single word like "search" is never forcibly recased.
  const parts = trimmed
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[\s_-]+/)
    .filter(Boolean);
  if (parts.length < 2) return null;
  const body = parts.map(escapeRegExp).join('[\\s_-]+');
  const end = /[A-Za-z0-9]$/.test(trimmed) ? LATIN_END : '';
  return new RegExp(`${START}${body}${end}`, 'giu');
}

/**
 * Orders project-scoped terms first (winning over global terms), then global
 * terms, then the open project name as a gentle spacing hint.
 */
export function resolveTermsForContext(
  settings: DictationSettings,
  context: { projectId?: string | null; projectName?: string | null } = {},
): DictationTerm[] {
  const pid = context.projectId?.trim() || null;
  const projectSpecific: DictationTerm[] = [];
  const globalTerms: DictationTerm[] = [];
  for (const entry of settings.terms) {
    if (entry.projectId) {
      if (pid && entry.projectId === pid) projectSpecific.push(entry);
    } else {
      globalTerms.push(entry);
    }
  }
  const hints: DictationTerm[] = [];
  const name = context.projectName?.trim();
  if (name && settings.useProjectNameHint) {
    hints.push({ term: name.slice(0, MAX_DICTATION_TERM_LENGTH), hint: true });
  }
  return [...projectSpecific, ...globalTerms, ...hints];
}

export function applyDictationTerms(text: string, terms: readonly DictationTerm[]): string {
  if (!text || !terms.length) return text;
  let out = text;
  for (const entry of terms) {
    if (entry.hint) {
      const hintPattern = buildHintPattern(entry.term);
      if (hintPattern) {
        out = out.replace(hintPattern, () => entry.term);
      }
      continue;
    }
    const source = entry.heardAs || entry.term;
    const pattern = buildTermPattern(source);
    if (!pattern) continue;
    out = out.replace(pattern, () => entry.term);
  }
  return out;
}

export type DictationPipelineContext = {
  /** Only `composer` dictation strips fillers (secretary / phone paths stay untouched). */
  source?: string | null;
  projectId?: string | null;
  projectName?: string | null;
  settings?: DictationSettings;
};

/**
 * Runs fillers first, then custom vocabulary/mishearing replacements, so
 * removing a leading filler never alters the casing of a technical term.
 */
export function applyDictationPipeline(text: string, context: DictationPipelineContext = {}): string {
  if (!text) return text;
  const settings = context.settings ?? readDictationSettings();
  let out = text;
  if (context.source === 'composer' && settings.removeFillerWords) {
    out = removeMinimalFillers(out);
  }
  const terms = resolveTermsForContext(settings, context);
  if (terms.length > 0) {
    out = applyDictationTerms(out, terms);
  }
  return out;
}
