import type { WorkLogRow } from '@/modules/database/index.js';

import { summaryLanguage, type SummaryLanguagePack } from './summary-language.js';

/**
 * naru (M10, docs/specs/flow.md §6.2): what the summarizer sends and expects.
 * The input is the work log only (asks, answers, file names, commit subjects),
 * never the transcript.
 */

export const TURN_KINDS = ['design', 'build', 'verify', 'research', 'answer', 'deploy'] as const;
export type TurnKind = (typeof TURN_KINDS)[number];

/** §6.2: when the input passes this, the oldest turns shrink to their preview. */
export const INPUT_MAX_CHARS = 6000;

/** The turn summary's system prompt in the owner's language (summary-language.ts holds each wording). */
export function summarySystemPrompt(lang: unknown): string {
  return summaryLanguage(lang).sessionSystem;
}

export const SUMMARY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['turns', 'title', 'topicChanged', 'status', 'next', 'waiting', 'deckHead', 'deckLine', 'risky'],
  properties: {
    turns: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['index', 'kind', 'head', 'body'],
        properties: {
          index: { type: 'integer' },
          kind: { type: 'string', enum: [...TURN_KINDS] },
          head: { type: 'string' },
          body: { type: 'string' },
        },
      },
    },
    title: { type: 'string' },
    topicChanged: { type: 'boolean' },
    status: { type: 'string' },
    next: { type: 'string' },
    waiting: { type: 'string' },
    deckHead: { type: 'string' },
    deckLine: { type: 'string' },
    risky: { type: 'boolean' },
  },
} as const;

export type SummaryOutput = {
  turns: Array<{ index: number; kind: TurnKind; head: string; body: string }>;
  title: string;
  topicChanged: boolean;
  status: string;
  next: string;
  waiting: string;
  /** M15 (deck.md §6.1.1): the deck strip's title and line; "" when the model left them out. */
  deckHead: string;
  deckLine: string;
  /** flow-risky (shadow): the last turn ended asking a hard-to-undo decision, by the model. */
  risky: boolean;
};

function parseList<T>(value: string): T[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function turnBlock(turn: WorkLogRow, short: boolean, last: boolean, label: SummaryLanguagePack['input']): string {
  const time = turn.started_at.slice(11, 16);
  const lines = [`${label.turn(turn.turn_index)} ${time}`, `${label.ask}: ${short ? turn.ask.slice(0, 80) : turn.ask}`];
  lines.push(`${label.answer}: ${short ? turn.preview : turn.answer || turn.preview || label.noAnswer}`);
  // flow-risky: the answer above is the longest reply, clipped — the asking end of the last reply is here.
  if (!short && last && turn.answer_tail) lines.push(`${label.answerEnd}: …${turn.answer_tail}`);
  if (!short) {
    const files = parseList<string>(turn.files);
    if (files.length) lines.push(`${label.files}: ${files.slice(0, 8).map((file) => file.split(/[\\/]/).filter(Boolean).pop() ?? file).join(', ')}`);
    const commits = parseList<{ subject: string }>(turn.commits);
    if (commits.length) lines.push(`${label.commits}: ${commits.map((commit) => commit.subject).join(' / ')}`);
  }
  if (turn.outcome !== 'done') lines.push(`${label.outcome}: ${turn.outcome}`);
  return lines.join('\n');
}

/**
 * The user message: the session's title and topic, then each turn. Over
 * INPUT_MAX_CHARS, the oldest turns are cut to their preview first (§6.2).
 * The labels are in `lang`, the language the system prompt is in.
 */
export function buildSummaryInput(input: { title: string | null; topic: string | null; turns: WorkLogRow[] }, lang: unknown): string {
  const label = summaryLanguage(lang).input;
  const head = [`${label.title}: ${input.title || label.none}`, `${label.topic}: ${input.topic || label.none}`].join('\n');
  const short = new Set<number>();
  const lastIndex = input.turns.at(-1)?.turn_index;
  const render = () => [head, ...input.turns.map((turn) => turnBlock(turn, short.has(turn.turn_index), turn.turn_index === lastIndex, label))].join('\n\n');
  let text = render();
  for (const turn of input.turns.slice(0, -1)) {
    if (text.length <= INPUT_MAX_CHARS) break;
    short.add(turn.turn_index);
    text = render();
  }
  return text.length > INPUT_MAX_CHARS ? text.slice(text.length - INPUT_MAX_CHARS) : text;
}

const clip = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');
/** The model sometimes writes an empty answer as `""` or 없음. */
const text = (value: unknown, max: number) => {
  const cleaned = clip(value, max);
  return /^(["'`]{2}|없음|none|n\/a|-)$/i.test(cleaned) ? '' : cleaned;
};

/**
 * Checks the model's JSON; keeps only turns that were asked about. Null when it is unusable.
 * `lang` picks how much of each field is kept: the limits follow the prompt that asked.
 */
export function parseSummaryOutput(raw: unknown, turnIndexes: number[], lang: unknown): SummaryOutput | null {
  if (!raw || typeof raw !== 'object') return null;
  const caps = summaryLanguage(lang).caps;
  const value = raw as Record<string, unknown>;
  const asked = new Set(turnIndexes);
  const turns = (Array.isArray(value.turns) ? value.turns : [])
    .map((item) => item as Record<string, unknown>)
    .filter((item) => Number.isInteger(item.index) && asked.has(item.index as number))
    .map((item) => ({
      index: item.index as number,
      kind: (TURN_KINDS as readonly string[]).includes(item.kind as string) ? (item.kind as TurnKind) : 'build',
      head: clip(item.head, caps.head),
      body: clip(item.body, caps.body),
    }))
    .filter((item) => item.head);
  const title = clip(value.title, caps.title);
  if (!title && turns.length === 0) return null;
  return {
    turns,
    title,
    topicChanged: value.topicChanged === true,
    status: text(value.status, caps.line),
    next: text(value.next, caps.line),
    waiting: text(value.waiting, caps.line),
    deckHead: text(value.deckHead, caps.deckHead),
    deckLine: text(value.deckLine, caps.deckLine),
    risky: value.risky === true,
  };
}
