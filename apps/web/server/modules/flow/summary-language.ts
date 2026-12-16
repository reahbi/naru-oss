import { pickLocale, type LocaleMap } from '../../../shared/locales.js';

/**
 * naru: everything the summarizer and the day digests say to the model, once per language.
 *
 * The owner's language picks the pack. The model is still told to answer in the language the
 * user wrote in, so a pack changes how the job is explained, not what language a summary comes
 * back in. A new pack is added beside these two; the Korean one is not a translation target —
 * small models follow instructions written in the language of the conversation they summarize
 * more reliably, so each language keeps its own wording and its own length limits.
 */
export type SummaryLanguagePack = {
  /** The turn summary's system prompt. */
  sessionSystem: string;
  /** Appended for a model with no structured output: answer with one JSON object and nothing else. */
  jsonOnly: string;
  /** Added to the prompt for the one retry after an answer that was not JSON. */
  jsonRetry: string;
  /** The labels of the turn summary's input. */
  input: {
    title: string;
    topic: string;
    none: string;
    turn: (index: number) => string;
    ask: string;
    answer: string;
    noAnswer: string;
    answerEnd: string;
    files: string;
    commits: string;
    outcome: string;
  };
  /**
   * How much of each answered field is kept. The prompt asks for less; this is slack, and the
   * deck clamps what it shows to its own width.
   */
  caps: { head: number; body: number; title: number; line: number; deckHead: number; deckLine: number };
  /** The four day-digest jobs and the labels of their inputs. */
  day: {
    projectSystem: string;
    computerSystem: string;
    overallSystem: string;
    topicsSystem: string;
    session: string;
    untitled: string;
    status: string;
    next: string;
    waiting: string;
    commits: string;
  };
};

const KO: SummaryLanguagePack = {
  sessionSystem: `코딩 에이전트 세션의 최근 턴들을 작업 기록용으로 요약한다. 사용자가 쓴 언어로 쓴다. 프로젝트 이름은 넣지 않는다.
- turns: 주어진 턴마다 kind(design 설계 | build 구현·수정 | verify 확인·시험 | research 조사·분석 | answer 질문에 답 | deploy 커밋·배포·재시작), head(무슨 일인지 20자 안팎 명사구), body(결과·숫자·커밋을 60자 안팎).
- title: 지금 주제를 20자 안팎 명사구로. topicChanged: 마지막 턴들이 '지금 제목'과 다른 주제로 옮겨 갔으면 true.
- status: 지금 어디까지 왔는지 한 줄. next: 다음 할 일(없으면 "").
- waiting: 마지막 답이 사용자에게 결정·확인·답을 요구하면 그것을 한 줄로(없으면 ""). 에이전트가 스스로 계속할 수 있으면 "".
- deckHead: 작은 화면(덱 띠)에 쓸 제목. 이 세션이 한 일을 14자 안 명사구로(예: "덱 오픈소스 14개 조사").
- deckLine: 작은 화면에 쓸 한 줄. 마지막 턴까지 무엇이 어떻게 됐는지 36자 안 한 문장(예: "N4 Pro 직접 지원은 없고, DeckBridge 방식이 가장 가깝다."). 사용자에게 물은 것이 있으면 그 물음을 쓴다.
- risky: 마지막 턴의 답이 되돌리기 어려운 결정(main에 합치기 · push · 배포 · 지우기 · 되돌리기)을 사용자에게 묻고 끝났으면 true, 아니면 false. '답 끝'이 있으면 그것이 마지막 답의 끝이다.`,
  jsonOnly: `[출력 형식 — 반드시 준수]
- 반드시 아래 JSON Schema에 맞는 JSON 객체 하나만 출력한다.
- 코드펜스(\`\`\`), 설명 문장, 마크다운, 앞뒤 텍스트를 절대 붙이지 않는다.
- 도구를 호출하지 않는다. 주어진 입력만으로 답한다.`,
  jsonRetry: '[주의] 반드시 설명이나 코드펜스 없이 JSON Schema에 맞는 순수 JSON 객체({ ... }) 하나만 출력해라.',
  input: {
    title: '지금 제목',
    topic: '지금 주제',
    none: '(없음)',
    turn: (index) => `[턴 ${index}]`,
    ask: '요청',
    answer: '답',
    noAnswer: '(답 없음)',
    answerEnd: '답 끝',
    files: '바뀐 파일',
    commits: '커밋',
    outcome: '결과',
  },
  caps: { head: 40, body: 120, title: 40, line: 160, deckHead: 20, deckLine: 48 },
  day: {
    projectSystem: `한 프로젝트에서 하루 동안 한 일을 세션 요약들로 정리한다. 사용자가 쓴 언어로, 프로젝트 이름은 빼고 쓴다.
- sentence: 오늘 무엇을 했고 어디까지 왔는지 2~3줄 한 문단.
- waiting: 사용자가 정하거나 확인해야 하는 것(세션마다 '기다리는 것'에서만, 없으면 빈 배열). sessionId를 그대로 쓴다.
- sessions: 세션마다 한 일 1~3줄(짧은 문장).
- decisions: 그날 정한 것(없으면 빈 배열). outputs: 결과물 — 커밋·배포·테스트 숫자(없으면 빈 배열).`,
    computerSystem: `한 컴퓨터에서 하루 동안 프로젝트별로 한 일을 정리한다. 사용자가 쓴 언어로 쓴다.
- sentence: 오늘 전체를 한 문장으로(프로젝트 이름은 써도 된다).
- projects: 주어진 프로젝트마다 projectPath를 그대로 쓰고, line은 오늘 한 일 한 줄, waiting은 사용자를 기다리는 것 짧게(없으면 빈 배열).`,
    overallSystem: `여러 컴퓨터에서 하루 동안 한 일을 컴퓨터별 정리로 받아 오늘 전체를 한 문장으로 쓴다. 사용자가 쓴 언어로, 컴퓨터·프로젝트 이름은 써도 된다. 사용자를 기다리는 것이 있으면 문장 끝에 짧게 넣는다.`,
    topicsSystem: `하루 동안의 코딩 에이전트 세션들을 '무슨 일이었나'로 묶는다. 사용자가 쓴 언어로 쓴다.
- 같은 일(예: 배포, 음성, 흐름 화면, 결제)이면 프로젝트·컴퓨터가 달라도 한 주제로 묶는다.
- 주제는 2~10개. name은 10자 안팎 명사구, line은 그 주제에서 한 일 한 줄.
- sessionIds에는 주어진 세션 id를 그대로 쓴다. 모든 세션은 정확히 한 주제에 넣는다.`,
    session: '세션',
    untitled: '(제목 없음)',
    status: '상태',
    next: '다음',
    waiting: '기다리는 것',
    commits: '커밋',
  },
};

const EN: SummaryLanguagePack = {
  sessionSystem: `Summarize the latest turns of a coding-agent session for a work log. Write in the language the user wrote in. Leave the project's name out.
- turns: for each turn given, kind (design: planning or design | build: implementing or changing | verify: checking or testing | research: investigating or analysing | answer: answering a question | deploy: committing, deploying or restarting), head (what the work was, as a noun phrase of about 6 words), body (the result, with its numbers and commits, in about 15 words).
- title: the current topic as a noun phrase of about 6 words. topicChanged: true when the last turns moved to a topic other than "Current title".
- status: one line on how far the work has come. next: what to do next ("" when there is nothing).
- waiting: when the last answer asks the user to decide, confirm or answer something, that in one line ("" when it does not). "" when the agent can carry on by itself.
- deckHead: a title for a small screen (the deck strip). What this session did, as a noun phrase of at most 5 words (for example "Survey of 14 deck projects").
- deckLine: one line for the small screen. What has happened up to the last turn, in one sentence of at most 12 words (for example "No direct N4 Pro support; the DeckBridge approach comes closest."). When the user was asked something, write that question.
- risky: true when the last turn's answer ended by asking the user about a decision that is hard to undo (merging into main, pushing, deploying, deleting, reverting); otherwise false. When "End of answer" is given, that is the end of the last answer.`,
  jsonOnly: `[Output format — required]
- Output exactly one JSON object that matches the JSON Schema below.
- Add no code fence (\`\`\`), no explanation, no Markdown and no text before or after it.
- Call no tools. Answer from the given input alone.`,
  jsonRetry: '[Note] Output one plain JSON object ({ ... }) that matches the JSON Schema, with no explanation and no code fence.',
  input: {
    title: 'Current title',
    topic: 'Current topic',
    none: '(none)',
    turn: (index) => `[Turn ${index}]`,
    ask: 'Request',
    answer: 'Answer',
    noAnswer: '(no answer)',
    answerEnd: 'End of answer',
    files: 'Changed files',
    commits: 'Commits',
    outcome: 'Outcome',
  },
  caps: { head: 60, body: 240, title: 60, line: 240, deckHead: 40, deckLine: 96 },
  day: {
    projectSystem: `Sum up one day's work in one project from its session summaries. Write in the language the user wrote in, and leave the project's name out.
- sentence: what was done today and how far it has come, as one paragraph of 2 or 3 lines.
- waiting: what the user has to decide or confirm (only from a session's "Waiting for" line; an empty array when there is none). Keep each sessionId exactly as given.
- sessions: for each session, what was done in 1 to 3 short sentences.
- decisions: what was decided that day (an empty array when there is none). outputs: what was produced — commits, deploys, test counts (an empty array when there is none).`,
    computerSystem: `Sum up one day's work on one computer, project by project. Write in the language the user wrote in.
- sentence: the whole day in one sentence (project names are allowed).
- projects: for each project given, keep projectPath exactly as given; line is today's work in one line; waiting is what is waiting for the user, kept short (an empty array when there is none).`,
    overallSystem: `You are given one day's work on several computers as one summary per computer. Write the whole day in one sentence, in the language the user wrote in; computer and project names are allowed. When something is waiting for the user, add it briefly at the end of the sentence.`,
    topicsSystem: `Group one day's coding-agent sessions by what the work was about. Write in the language the user wrote in.
- The same kind of work (for example deployment, voice, the flow screen, payments) is one topic even across projects and computers.
- Make 2 to 10 topics. name is a noun phrase of about 3 words; line is what was done on that topic, in one line.
- sessionIds holds the given session ids exactly as given. Every session goes into exactly one topic.`,
    session: 'Session',
    untitled: '(untitled)',
    status: 'Status',
    next: 'Next',
    waiting: 'Waiting for',
    commits: 'Commits',
  },
};

const PACKS: LocaleMap<SummaryLanguagePack> = { en: EN, ko: KO };

export function summaryLanguage(lang: unknown): SummaryLanguagePack {
  return pickLocale(PACKS, lang);
}
