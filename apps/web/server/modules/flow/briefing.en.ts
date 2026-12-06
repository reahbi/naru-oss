import type { BriefingInput, BriefingMine, BriefingProject, BriefingSchedule, BriefingScripts } from './briefing.compose.js';

/** ~1 minute of calm English speech (~15 chars/sec). */
export const SHORT_SCRIPT_MAX_CHARS_EN = 900;
const SHORT_PROJECTS = 3;
const SHORT_ITEMS = 3;

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const URL_PATTERN = /\b(?:https?|file):\/\/\S+/gi;
const WINDOWS_PATH = /\b[A-Za-z]:\\[^\s,)]*/g;
const ABSOLUTE_PATH = /(^|[\s(“"'])(?:~|\.{1,2})?\/[^\s,)]+/g;
const RELATIVE_PATH = /\b[\w.-]+(?:\/[\w.-]+){2,}\b|\b[\w.-]+\/[\w-]+\.[A-Za-z0-9]{1,6}\b/g;
const HASH = /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/gi;

const plural = (count: number, singular: string, pluralForm = `${singular}s`) =>
  `${count} ${count === 1 ? singular : pluralForm}`;

export function spokenDateEn(date: string): string {
  const [year, month, day] = date.split('-').map(Number);
  if (!year || !month || !day) return date;
  return new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric' }).format(new Date(year, month - 1, day));
}

export function spokenTimeEn(date: Date): string {
  const hour = date.getHours();
  const minute = date.getMinutes();
  if (hour === 0 && minute === 0) return 'midnight';
  if (hour === 12 && minute === 0) return 'noon';
  const period = hour < 12 ? 'AM' : 'PM';
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  if (minute === 0) return `${twelve} ${period}`;
  return `${twelve}:${String(minute).padStart(2, '0')} ${period}`;
}

function joinNamesEn(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`;
}

const lastPart = (match: string) => {
  const name = match.split(/[\\/]/).filter(Boolean).pop() ?? '';
  return /\.[A-Za-z0-9]{1,8}$/.test(name) ? ` ${name}` : ' ';
};

export function forEarEn(text: string | null | undefined, options: { keep?: string[] } = {}): string {
  if (!text) return '';
  const kept: string[] = [];
  let source = String(text);
  for (const name of [...(options.keep ?? [])].filter(Boolean).sort((a, b) => b.length - a.length)) {
    if (!source.includes(name)) continue;
    source = source.split(name).join(`\uE000${kept.length}\uE001`);
    kept.push(name);
  }
  const value = source
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\s*[(（][^()（）]*[)）]/g, '')
    .replace(/\s*[(（][\s\S]*$/, '')
    .replace(UUID, ' ')
    .replace(URL_PATTERN, ' ')
    .replace(WINDOWS_PATH, lastPart)
    .replace(ABSOLUTE_PATH, (match, lead: string) => `${lead}${lastPart(match.slice(lead.length))}`)
    .replace(RELATIVE_PATH, lastPart)
    .replace(HASH, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_#>|~^]+/g, ' ')
    .replace(/^\s*[-•]\s+/gm, '')
    .replace(/\s*\/\s*/g, ', ')
    .replace(/\(\s*[,.]?\s*\)/g, ' ')
    .replace(/\(\s*$/, '')
    .replace(/\s+([,.!?])/g, '$1')
    .replace(/([,.])\1+/g, '$1')
    .replace(/,\s*([.!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,.]+/, '')
    .replace(/\uE000(\d+)\uE001/g, (_match, index: string) => kept[Number(index)] ?? '')
    .trim();
  return value;
}

function sentenceEn(text: string): string {
  const value = text.trim().replace(/[,;:\s]+$/, '');
  if (!value) return '';
  return /[.!?…]$/.test(value) ? value : `${value}.`;
}

function clipEn(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const end = Math.max(head.lastIndexOf('. '), head.lastIndexOf('? '), head.lastIndexOf('! '));
  if (end > max * 0.25) return head.slice(0, end + 1).trim();
  const comma = head.lastIndexOf(', ');
  if (comma > max * 0.4) return head.slice(0, comma).trim();
  const space = head.lastIndexOf(' ');
  return (space > max * 0.4 ? head.slice(0, space) : head).replace(/[,\s]+$/, '');
}

const placeEn = (project: BriefingProject) =>
  forEarEn(project.computerName ? `${project.name} on ${project.computerName}` : project.name) || 'an unnamed project';

function projectLineEn(project: BriefingProject, max: number, keep: string[]): string {
  const line = clipEn(forEarEn(project.line, { keep }), max);
  return line ? sentenceEn(`In ${placeEn(project)}, ${line}`) : '';
}

function mineLinesEn(mine: BriefingMine[], limit: number): string[] {
  if (mine.length === 0) return ['Nothing is waiting for your input right now.'];
  const lines = [
    mine.length === 1
      ? 'There is 1 item waiting for your input.'
      : `There are ${mine.length} items waiting for your input.`,
  ];
  for (const item of mine.slice(0, limit)) {
    const title = clipEn(forEarEn(item.title), 50) || 'an unnamed session';
    const where = item.computerName ? ` on ${forEarEn(item.computerName)}` : '';
    const need = item.kind === 'question' ? 'an answer' : item.kind === 'approval' ? 'approval' : 'your reply';
    lines.push(`${title}${where} is waiting for ${need}.`);
  }
  if (mine.length > limit) {
    lines.push(`Check the screen for the remaining ${plural(mine.length - limit, 'item')}.`);
  }
  return lines;
}

function scheduleLinesEn(schedules: BriefingSchedule[], limit: number): string[] {
  if (schedules.length === 0) return [];
  const sorted = [...schedules].sort((a, b) => a.at.localeCompare(b.at));
  const lines = [
    sorted.length === 1
      ? 'You have 1 scheduled task today.'
      : `You have ${sorted.length} scheduled tasks today.`,
  ];
  for (const item of sorted.slice(0, limit)) {
    const what = clipEn(forEarEn(item.content), 60) || 'a scheduled message';
    lines.push(sentenceEn(`At ${spokenTimeEn(new Date(item.at))}, ${what}`));
  }
  if (sorted.length > limit) {
    lines.push(`Plus ${plural(sorted.length - limit, 'more task')} later today.`);
  }
  return lines;
}

function composeEn(input: BriefingInput, long: boolean, shortProjects = SHORT_PROJECTS): string {
  const parts: string[] = [`Good morning. Here is your morning briefing for ${spokenDateEn(input.date)}.`];
  const projects = [...input.projects].sort((a, b) => b.activity - a.activity);
  const yesterday = (long ? input.yesterdaySentences : input.yesterdaySentences.slice(0, 1))
    .map((text) => sentenceEn(clipEn(forEarEn(text, { keep: input.keepNames }).replace(/^Today[:,]?\s+/i, ''), long ? 500 : 220)))
    .filter(Boolean);

  if (yesterday.length === 0 && projects.length === 0) {
    parts.push('No work was recorded yesterday.');
  } else {
    if (yesterday.length) parts.push(`First, here is what happened yesterday. ${yesterday.join(' ')}`);
    const shown = long ? projects : projects.slice(0, shortProjects);
    const lines = shown.map((project) => projectLineEn(project, long ? 220 : 120, input.keepNames ?? [])).filter(Boolean);
    if (lines.length) parts.push(...lines);
    if (!long && projects.length > shown.length) {
      parts.push(`Work also happened in ${plural(projects.length - shown.length, 'other project')}.`);
    }
  }
  if (input.offline.length) {
    const names = input.offline.map((name) => forEarEn(name)).filter(Boolean);
    if (names.length) {
      parts.push(
        names.length === 1
          ? `${names[0]} was offline, so it was skipped.`
          : `${joinNamesEn(names)} were offline, so they were skipped.`,
      );
    }
  }
  parts.push(...mineLinesEn(input.mine, long ? 20 : SHORT_ITEMS));
  if (input.finishedOvernight > 0) {
    parts.push(
      input.finishedOvernight === 1
        ? '1 task finished overnight.'
        : `${input.finishedOvernight} tasks finished overnight.`,
    );
  }
  parts.push(...scheduleLinesEn(input.schedules, long ? 20 : SHORT_ITEMS));
  if (!long) parts.push('Say read more if you want the full briefing.');
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

export function composeBriefingEn(input: BriefingInput): BriefingScripts {
  const longScript = composeEn(input, true);
  let script = composeEn(input, false);
  for (let keep = Math.min(SHORT_PROJECTS, input.projects.length) - 1; script.length > SHORT_SCRIPT_MAX_CHARS_EN && keep >= 1; keep -= 1) {
    script = composeEn(input, false, keep);
  }
  if (script.length > SHORT_SCRIPT_MAX_CHARS_EN) script = clipEn(script, SHORT_SCRIPT_MAX_CHARS_EN);
  return { script, longScript };
}
