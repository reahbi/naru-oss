import type { WorkLogRow } from '@/modules/database/index.js';

/**
 * naru (M10, docs/specs/flow.md §6.2): what the summarizer sends and expects.
 * The input is the work log only (asks, answers, file names, commit subjects),
 * never the transcript.
 */

export const TURN_KINDS = ['design', 'build', 'verify', 'research', 'answer', 'deploy'] as const;
export type TurnKind = (typeof TURN_KINDS)[number];

/** §6.2: when the input passes this, the oldest turns shrink to their preview. */
export const INPUT_MAX_CHARS = 6000;

export const SUMMARY_SYSTEM_PROMPT = `코딩 에이전트 세션의 최근 턴들을 작업 기록용으로 요약한다. 사용자가 쓴 언어로 쓴다. 프로젝트 이름은 넣지 않는다.
- turns: 주어진 턴마다 kind(design 설계 | build 구현·수정 | verify 확인·시험 | research 조사·분석 | answer 질문에 답 | deploy 커밋·배포·재시작), head(무슨 일인지 20자 안팎 명사구), body(결과·숫자·커밋을 60자 안팎).
- title: 지금 주제를 20자 안팎 명사구로. topicChanged: 마지막 턴들이 '지금 제목'과 다른 주제로 옮겨 갔으면 true.
- status: 지금 어디까지 왔는지 한 줄. next: 다음 할 일(없으면 "").
- waiting: 마지막 답이 사용자에게 결정·확인·답을 요구하면 그것을 한 줄로(없으면 ""). 에이전트가 스스로 계속할 수 있으면 "".
- deckHead: 작은 화면(덱 띠)에 쓸 제목. 이 세션이 한 일을 14자 안 명사구로(예: "덱 오픈소스 14개 조사").
- deckLine: 작은 화면에 쓸 한 줄. 마지막 턴까지 무엇이 어떻게 됐는지 36자 안 한 문장(예: "N4 Pro 직접 지원은 없고, DeckBridge 방식이 가장 가깝다."). 사용자에게 물은 것이 있으면 그 물음을 쓴다.
- risky: 마지막 턴의 답이 되돌리기 어려운 결정(main에 합치기 · push · 배포 · 지우기 · 되돌리기)을 사용자에게 묻고 끝났으면 true, 아니면 false. '답 끝'이 있으면 그것이 마지막 답의 끝이다.`;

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

function turnBlock(turn: WorkLogRow, short: boolean, last = false): string {
  const time = turn.started_at.slice(11, 16);
  const lines = [`[턴 ${turn.turn_index}] ${time}`, `요청: ${short ? turn.ask.slice(0, 80) : turn.ask}`];
  lines.push(`답: ${short ? turn.preview : turn.answer || turn.preview || '(답 없음)'}`);
  // flow-risky: the answer above is the longest reply, clipped — the asking end of the last reply is here.
  if (!short && last && turn.answer_tail) lines.push(`답 끝: …${turn.answer_tail}`);
  if (!short) {
    const files = parseList<string>(turn.files);
    if (files.length) lines.push(`바뀐 파일: ${files.slice(0, 8).map((file) => file.split('/').pop()).join(', ')}`);
    const commits = parseList<{ subject: string }>(turn.commits);
    if (commits.length) lines.push(`커밋: ${commits.map((commit) => commit.subject).join(' / ')}`);
  }
  if (turn.outcome !== 'done') lines.push(`결과: ${turn.outcome}`);
  return lines.join('\n');
}

/**
 * The user message: the session's title and topic, then each turn. Over
 * INPUT_MAX_CHARS, the oldest turns are cut to their preview first (§6.2).
 */
export function buildSummaryInput(input: { title: string | null; topic: string | null; turns: WorkLogRow[] }): string {
  const head = [`지금 제목: ${input.title || '(없음)'}`, `지금 주제: ${input.topic || '(없음)'}`].join('\n');
  const short = new Set<number>();
  const lastIndex = input.turns.at(-1)?.turn_index;
  const render = () => [head, ...input.turns.map((turn) => turnBlock(turn, short.has(turn.turn_index), turn.turn_index === lastIndex))].join('\n\n');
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

/** Checks the model's JSON; keeps only turns that were asked about. Null when it is unusable. */
export function parseSummaryOutput(raw: unknown, turnIndexes: number[]): SummaryOutput | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const asked = new Set(turnIndexes);
  const turns = (Array.isArray(value.turns) ? value.turns : [])
    .map((item) => item as Record<string, unknown>)
    .filter((item) => Number.isInteger(item.index) && asked.has(item.index as number))
    .map((item) => ({
      index: item.index as number,
      kind: (TURN_KINDS as readonly string[]).includes(item.kind as string) ? (item.kind as TurnKind) : 'build',
      head: clip(item.head, 40),
      body: clip(item.body, 120),
    }))
    .filter((item) => item.head);
  const title = clip(value.title, 40);
  if (!title && turns.length === 0) return null;
  return {
    turns,
    title,
    topicChanged: value.topicChanged === true,
    status: text(value.status, 160),
    next: text(value.next, 160),
    waiting: text(value.waiting, 160),
    // The prompt asks for 14 / 36 characters; a little slack, the deck clamps what it shows.
    deckHead: text(value.deckHead, 20),
    deckLine: text(value.deckLine, 48),
    risky: value.risky === true,
  };
}
