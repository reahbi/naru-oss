// The same spoken-term rules the voice replies use (ported from the bridge).
import { koreanizeSpeechTerms } from '@/modules/voice-reply/index.js';
import { attachDetachedParticles } from '@/shared/korean/particles.js';
import { pickLocale, type LocaleMap } from '../../../shared/locales.js';
import { composeBriefingEn } from './briefing.en.js';

/**
 * naru (M11, docs/specs/everyday-flow.md §5.9): the morning briefing's words.
 *
 * Everything here is put together from text the flow already wrote (the day
 * digests frozen at 04:00, session titles, schedule texts) — no model is
 * called (§3 원칙 2, 토큰 0). The script is for the ear: no paths, hashes,
 * links or markdown, counts and times in words, and the short version stays
 * under about a minute (~9.5 characters a second, as the voice replies
 * assume). "더 자세히" is the long version with every project.
 */

export type BriefingProject = {
  /** The project's display name. */
  name: string;
  /** Another computer's name, or null for this one. */
  computerName: string | null;
  /** What was done that day, one line. */
  line: string;
  /** Turns that day, for "많이 한 순". */
  activity: number;
};

/** `kind` null: something is open there but the list did not say which (another computer's live wait). */
export type BriefingMine = { title: string | null; kind: 'question' | 'approval' | null; computerName: string | null };

export type BriefingSchedule = { at: string; content: string; computerName: string | null };

export type BriefingInput = {
  /** The briefing's day (YYYY-MM-DD, local). */
  date: string;
  /**
   * The day before, as the digests put it: the hub's overall sentence alone,
   * or each computer's own (this one first). The short script reads the first.
   */
  yesterdaySentences: string[];
  projects: BriefingProject[];
  /** Computers that did not answer. */
  offline: string[];
  mine: BriefingMine[];
  /** Sessions whose last turn ended between midnight and now. */
  finishedOvernight: number;
  schedules: BriefingSchedule[];
  /** Computer names, read as written (the spoken-term rules would turn "MacStudio" into "관련 코드"). */
  keepNames?: string[];
  /** Active UI locale for composing the script (defaults to 'ko' for direct legacy callers; briefing service passes owner locale). */
  language?: string;
};

export type BriefingScripts = { script: string; longScript: string };

/** The short version keeps to about a minute. */
export const SHORT_SCRIPT_MAX_CHARS = 560;
const SHORT_PROJECTS = 3;
const SHORT_ITEMS = 3;

// ---------------------------------------------------------------------------
// Words for numbers and times
// ---------------------------------------------------------------------------

const NATIVE = ['', '한', '두', '세', '네', '다섯', '여섯', '일곱', '여덟', '아홉', '열', '열한', '열두'];
const SINO_DIGITS = ['', '일', '이', '삼', '사', '오', '육', '칠', '팔', '구'];

/** 1 → 한, 3 → 세 … 12 → 열두; above that the digits (the voice reads them). */
export function countWord(count: number): string {
  return count >= 1 && count <= 12 ? NATIVE[count] : String(count);
}

/** 3 → "세 개", 14 → "14개" (a digit count reads better joined to its unit). */
export const countOf = (count: number, unit: string) => (count >= 1 && count <= 12 ? `${NATIVE[count]} ${unit}` : `${count}${unit}`);

/** 1..99 in Sino-Korean (분, 일, 월). */
export function sinoNumber(value: number): string {
  if (value <= 0 || value >= 100) return String(value);
  const tens = Math.floor(value / 10);
  const ones = value % 10;
  return `${tens ? `${tens > 1 ? SINO_DIGITS[tens] : ''}십` : ''}${SINO_DIGITS[ones]}`;
}

/** 08:00 → "오전 여덟 시", 14:30 → "오후 두 시 삼십 분". */
export function spokenTime(date: Date): string {
  const hour = date.getHours();
  const minute = date.getMinutes();
  const part = hour < 12 ? (hour < 5 ? '새벽' : '오전') : (hour < 18 ? '오후' : '저녁');
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  const label = hour === 12 ? '낮 열두 시' : hour === 0 ? '밤 열두 시' : `${part} ${NATIVE[twelve]} 시`;
  return minute ? `${label} ${sinoNumber(minute)} 분` : label;
}

/** 2026-11-04 → "십일월 사일". */
export function spokenDate(date: string): string {
  const [, month, day] = date.split('-').map(Number);
  const monthWord = month === 6 ? '유' : month === 10 ? '시' : sinoNumber(month);
  return `${monthWord}월 ${sinoNumber(day)}일`;
}

/** Names joined for the ear without a particle that depends on how a Latin name is read: "맥북 에어하고 RM". */
function joinNames(names: string[]): string {
  return names.join('하고 ');
}

// ---------------------------------------------------------------------------
// Making digest text fit for the ear
// ---------------------------------------------------------------------------

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const URL_PATTERN = /\b(?:https?|file):\/\/\S+/gi;
const WINDOWS_PATH = /\b[A-Za-z]:\\[^\s,)]*/g;
const ABSOLUTE_PATH = /(^|[\s(“"'])(?:~|\.{1,2})?\/[^\s,)]+/g;
/** a/b/c or a/b.ts — two slashes, or a slash and a file extension. */
const RELATIVE_PATH = /\b[\w.-]+(?:\/[\w.-]+){2,}\b|\b[\w.-]+\/[\w-]+\.[A-Za-z0-9]{1,6}\b/g;
/** A commit-like hash: 7–40 hex characters with a digit and a letter in it. */
const HASH = /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/gi;

/** Where something unreadable was taken out (a particle right after it goes too). */
const GONE = '\u0001';
const GONE_WITH_PARTICLE = new RegExp(`\\s*${GONE}(?:\\s*${GONE})*(?:\\s*(?:으로|로|을|를|이|가|은|는|에서|에|의|와|과|도)(?=[\\s,.)]|$))?`, 'g');

/** a/b/c.ts → c.ts (the spoken-term rules then say what kind of file it is); a folder → gone. */
const lastPart = (match: string) => {
  const name = match.split(/[\\/]/).filter(Boolean).pop() ?? '';
  return /\.[A-Za-z0-9]{1,8}$/.test(name) ? ` ${name}` : GONE;
};

/** Paths, links, hashes and markdown out; spoken terms in; tidy spacing. */
export function forEar(text: string | null | undefined, options: { terms?: boolean; keep?: string[] } = {}): string {
  if (!text) return '';
  const kept: string[] = [];
  let source = String(text);
  for (const name of [...(options.keep ?? [])].filter(Boolean).sort((a, b) => b.length - a.length)) {
    if (!source.includes(name)) continue;
    source = source.split(name).join(`\uE000${kept.length}\uE001`);
    kept.push(name);
  }
  let value = source
    .replace(/```[\s\S]*?```/g, GONE)
    .replace(/`([^`]*)`/g, '$1')
    // An aside in brackets is detail for the eye (ids, amounts, "기다리는 것: …"); the ear skips it.
    .replace(/\s*[(（][^()（）]*[)）]/g, '')
    .replace(/\s*[(（][\s\S]*$/, '')
    .replace(UUID, GONE)
    .replace(URL_PATTERN, GONE)
    .replace(WINDOWS_PATH, lastPart)
    .replace(ABSOLUTE_PATH, (match, lead: string) => `${lead}${lastPart(match.slice(lead.length))}`)
    .replace(RELATIVE_PATH, lastPart)
    .replace(HASH, GONE)
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_#>|~^]+/g, ' ')
    .replace(/^\s*[-•]\s+/gm, '')
    .replace(/\s*\/\s*/g, ', ')
    .replace(GONE_WITH_PARTICLE, '')
    .replace(/\s+/g, ' ');
  if (options.terms !== false) value = attachDetachedParticles(String(koreanizeSpeechTerms(value)));
  return value
    .replace(/\(\s*[,.]?\s*\)/g, ' ')
    .replace(/\(\s*$/, '')
    .replace(/\s+([,.!?])/g, '$1')
    .replace(/([,.])\1+/g, '$1')
    .replace(/,\s*([.!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,.]+/, '')
    .replace(/\uE000(\d+)\uE001/g, (_match, index: string) => kept[Number(index)] ?? '')
    .trim();
}

/** A name (project, computer, session) is read as written: only paths and marks come out. */
const nameForEar = (text: string | null | undefined) => forEar(text, { terms: false });

/** Ends a line as a sentence so the voice pauses after it. */
function sentence(text: string): string {
  const value = text.trim().replace(/[,;:\s]+$/, '');
  if (!value) return '';
  return /[.!?…]$/.test(value) ? value : `${value}.`;
}

/** At most `max` characters, cut at a sentence end when there is one, else at a space. */
export function clipForEar(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const end = Math.max(head.lastIndexOf('. '), head.lastIndexOf('요. '), head.lastIndexOf('다. '));
  if (end > max * 0.25) return head.slice(0, end + 1).trim();
  // Else at the last clause break ("…고쳤으며, …") so the cut does not fall inside a phrase.
  const comma = head.lastIndexOf(', ');
  if (comma > max * 0.4) return head.slice(0, comma).trim();
  const space = head.lastIndexOf(' ');
  return `${(space > max * 0.4 ? head.slice(0, space) : head).replace(/[,\s]+$/, '')}`;
}

// ---------------------------------------------------------------------------
// The script
// ---------------------------------------------------------------------------

const place = (project: BriefingProject) => nameForEar(project.computerName ? `${project.computerName}의 ${project.name}` : project.name) || '이름 없는 프로젝트';

function projectLine(project: BriefingProject, max: number, keep: string[]): string {
  const line = clipForEar(forEar(project.line, { keep }), max);
  return line ? sentence(`${place(project)}에서는 ${line}`) : '';
}

function mineLines(mine: BriefingMine[], limit: number): string[] {
  if (mine.length === 0) return ['지금 기다리는 질문이나 승인은 없어요.'];
  const lines = [`지금 내 차례가 ${countOf(mine.length, '개')} 있어요.`];
  for (const item of mine.slice(0, limit)) {
    const title = clipForEar(nameForEar(item.title), 40) || '이름 없는 세션';
    const where = item.computerName ? `${nameForEar(item.computerName)}의 ` : '';
    lines.push(`${where}${title}에서 ${item.kind === 'question' ? '질문에 답을' : item.kind === 'approval' ? '승인을' : '내 답을'} 기다리고 있어요.`);
  }
  if (mine.length > limit) lines.push(`나머지 ${countOf(mine.length - limit, '개')}는 화면에서 보세요.`);
  return lines;
}

function scheduleLines(schedules: BriefingSchedule[], limit: number): string[] {
  if (schedules.length === 0) return [];
  const sorted = [...schedules].sort((a, b) => a.at.localeCompare(b.at));
  const lines = [`오늘 예약은 ${countOf(sorted.length, '개')}예요.`];
  for (const item of sorted.slice(0, limit)) {
    const what = clipForEar(forEar(item.content), 40) || '보낼 말';
    lines.push(sentence(`${spokenTime(new Date(item.at))}에 ${what}`));
  }
  if (sorted.length > limit) lines.push(`그 뒤로 ${countOf(sorted.length - limit, '개')}가 더 있어요.`);
  return lines;
}

function compose(input: BriefingInput, long: boolean, shortProjects = SHORT_PROJECTS): string {
  const parts: string[] = [`좋은 아침이에요. ${spokenDate(input.date)} 아침 정리예요.`];
  const projects = [...input.projects].sort((a, b) => b.activity - a.activity);
  const yesterday = (long ? input.yesterdaySentences : input.yesterdaySentences.slice(0, 1))
    // The digest was written on that day, so it says "오늘"; under "어제 한 일" that word goes.
    .map((text) => sentence(clipForEar(forEar(text, { keep: input.keepNames }).replace(/^오늘(?:은|는)?\s+/, ''), long ? 400 : 160)))
    .filter(Boolean);
  if (yesterday.length === 0 && projects.length === 0) {
    parts.push('어제는 기록된 작업이 없었어요.');
  } else {
    if (yesterday.length) parts.push(`먼저 어제 한 일이에요. ${yesterday.join(' ')}`);
    const shown = long ? projects : projects.slice(0, shortProjects);
    const lines = shown.map((project) => projectLine(project, long ? 160 : 80, input.keepNames ?? [])).filter(Boolean);
    if (lines.length) parts.push(...lines);
    if (!long && projects.length > shown.length) parts.push(`그 밖에 프로젝트 ${countOf(projects.length - shown.length, '곳')}에서도 일했어요.`);
  }
  if (input.offline.length) {
    const names = input.offline.map((name) => nameForEar(name)).filter(Boolean);
    if (names.length) parts.push(`${joinNames(names)} 컴퓨터는 꺼져 있어서 빠졌어요.`);
  }
  parts.push(...mineLines(input.mine, long ? 20 : SHORT_ITEMS));
  if (input.finishedOvernight > 0) parts.push(`밤사이 끝난 일이 ${countOf(input.finishedOvernight, '개')} 있어요.`);
  parts.push(...scheduleLines(input.schedules, long ? 20 : SHORT_ITEMS));
  if (!long) parts.push('더 들으려면 더 자세히라고 말해 주세요.');
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

function composeBriefingKo(input: BriefingInput): BriefingScripts {
  const longScript = compose(input, true);
  let script = compose(input, false);
  for (let keep = Math.min(SHORT_PROJECTS, input.projects.length) - 1; script.length > SHORT_SCRIPT_MAX_CHARS && keep >= 1; keep -= 1) {
    script = compose(input, false, keep);
  }
  if (script.length > SHORT_SCRIPT_MAX_CHARS) script = clipForEar(script, SHORT_SCRIPT_MAX_CHARS);
  return { script, longScript };
}

const BRIEFING_COMPOSERS: LocaleMap<(input: BriefingInput) => BriefingScripts> = {
  en: composeBriefingEn,
  ko: composeBriefingKo,
};

/**
 * The two scripts. The short one drops its lowest-ranked project lines (down
 * to one) until it fits the minute, then is cut at a sentence end.
 */
export function composeBriefing(input: BriefingInput): BriefingScripts {
  const composer = pickLocale(BRIEFING_COMPOSERS, input.language ?? 'ko');
  return composer(input);
}

// ---------------------------------------------------------------------------
// Settings and timing
// ---------------------------------------------------------------------------

export type BriefingSettings = { enabled: boolean; time: string };

export const DEFAULT_BRIEFING_SETTINGS: BriefingSettings = { enabled: true, time: '08:00' };
/** Earliest time it may be made: the day before is closed after 04:00 (flow.md §5.3) and checked every 15 minutes. */
const EARLIEST_MINUTES = 4 * 60 + 30;
/** A hub that was off at the set time still makes the day's briefing when it comes back within this. */
export const BRIEFING_CATCH_UP_MS = 5 * 60 * 60 * 1000;

export function normalizeBriefingSettings(value: Partial<BriefingSettings> | null | undefined): BriefingSettings {
  const match = /^(\d{2}):(\d{2})$/.exec(String(value?.time ?? ''));
  const minutes = match ? Number(match[1]) * 60 + Number(match[2]) : -1;
  const validTime = match && Number(match[1]) < 24 && Number(match[2]) < 60 && minutes >= EARLIEST_MINUTES;
  return {
    enabled: typeof value?.enabled === 'boolean' ? value.enabled : DEFAULT_BRIEFING_SETTINGS.enabled,
    time: validTime ? String(value?.time) : DEFAULT_BRIEFING_SETTINGS.time,
  };
}

/** The local calendar day of `now` (YYYY-MM-DD). */
export function localDate(now: number): string {
  const date = new Date(now);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** Today's set time as an instant (local time, so it follows the computer's clock and DST). */
export function scheduledAt(settings: BriefingSettings, now: number): number {
  const [hour, minute] = settings.time.split(':').map(Number);
  const date = new Date(now);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour, minute, 0, 0).getTime();
}

/**
 * The next time the briefing will be made, for the settings page: today's set time while it is
 * still ahead, otherwise tomorrow's (2026-11-04: the page said "next 08:00 today" at 15:00).
 */
export function nextScheduledAt(settings: BriefingSettings, now: number): number {
  const today = scheduledAt(settings, now);
  if (now < today) return today;
  const [hour, minute] = settings.time.split(':').map(Number);
  const date = new Date(now);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1, hour, minute, 0, 0).getTime();
}

/** Whether today's briefing should be made now: on, past the set time (not hours past it), and not made yet. */
export function isBriefingDue(settings: BriefingSettings, now: number, madeToday: boolean): boolean {
  if (!settings.enabled || madeToday) return false;
  const at = scheduledAt(settings, now);
  return now >= at && now < at + BRIEFING_CATCH_UP_MS;
}
