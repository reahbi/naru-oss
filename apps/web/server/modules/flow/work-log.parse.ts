import path from 'node:path';

import { createLinkCollector, DEFAULT_PREVIEW_DOMAINS, type LinkCollector } from './preview-links.js';

/**
 * naru (M10, docs/specs/flow.md §5.1): turns out of a Claude transcript.
 *
 * A turn starts at a prompt the user typed and runs until the next one. Rows
 * that only continue Claude's work — tool results, a background task's
 * `<task-notification>`, meta rows (skill bodies, image notes, "no visible
 * output" nudges), the compaction summary — never start a turn. Subagent rows
 * (`isSidechain`) and rows of another session are skipped.
 *
 * No model is involved: everything here is read straight from the rows.
 */

export type TurnOutcome = 'running' | 'done' | 'stopped' | 'error' | 'limit';
export type TurnWaiting = 'question' | 'approval' | null;
export type TurnCommit = { hash: string; subject: string };

export type ParsedTurn = {
  index: number;
  /** Byte offset of the prompt row in the transcript. */
  byteStart: number;
  startedAt: string;
  endedAt: string;
  ask: string;
  answer: string;
  preview: string;
  toolCount: number;
  files: string[];
  commits: TurnCommit[];
  outcome: TurnOutcome;
  waiting: TurnWaiting;
  /** The turn's last reply ends by asking the user something or offering choices (§6.1, text rule). */
  asksUser: boolean;
  /** flow-risky: the last reply's last ANSWER_TAIL_MAX characters, when `answer` does not already end with them (else ''). */
  answerTail: string;
  /** flow-risky: ended asking the user a hard-to-undo decision (merge · push · deploy · delete · revert), by the text rule. */
  risky: boolean;
  /**
   * M11 (everyday-flow §5.7): the transcript `uuid` of the prompt row — the
   * same id the chat screen holds as `transcriptAnchorId`. Null for a row
   * without one (very old transcripts).
   */
  anchor: string | null;
  /** M11 §5.8: deploy and preview addresses the turn's replies named (at most 3). */
  links: string[];
};

export type TranscriptLine = { offset: number; text: string };

export const ASK_MAX = 300;
export const ANSWER_MAX = 600;
/** flow-risky: how much of the last reply's end the log keeps for the summarizer. */
export const ANSWER_TAIL_MAX = 600;

/**
 * flow-risky: a hard-to-undo decision asked of the user — merging, pushing, deploying, deleting, reverting
 * (Korean and English, as Claude writes them). Checked on the asking end of the last reply only.
 */
export const RISKY_ASK = /(main|메인|master|마스터)\s?(에|으로|브랜치에|브랜치로)?\s?(합치|합칠|합쳐|머지|병합)|합(칠|쳐|치면)\s?(지|까|도|드릴|될)|머지|병합|\bmerge\b|\bpush\b|푸시|(깃허브|github|원격|remote|운영|서버)[^\n]{0,20}올(릴|려)|배포|\bdeploy\b|릴리스|\brelease\b|내보낼|지울(지|까)|지워(도|\s?드릴)|삭제|\bdelete\b|\brm\s+-rf\b|되돌(릴|려)|롤백|rollback|\breset\b|\brevert\b|--force|강제로|버릴(지|까)|버려도|폐기|덮어(쓸|써)/i;

/** flow-risky: does this reply end asking a hard-to-undo decision? The asking end = the last two paragraphs. */
/** A paragraph that starts with a list line (-, *, 1. or 1)). */
const LIST_ITEM = /^\s*([-*+]|\d+[.)])\s/;

export function riskyAsk(text: string): boolean {
  const paragraphs = text.trim().split(/\n\s*\n/).map((part) => part.trim()).filter(Boolean);
  if (!paragraphs.length) return false;
  // For a list of choices separated by blank lines (1. … 2. … 3. …), the whole list and the paragraph before it (the question) are looked at, so a
  // risky choice does not fall outside the window.
  // If the paragraph before the list is a question, the reply ended asking (endsAsking looks only at the last one or two paragraphs).
  let lead = paragraphs.length - 1;
  while (lead > 0 && LIST_ITEM.test(paragraphs[lead])) lead -= 1;
  const asking = endsAsking(text) || (lead < paragraphs.length - 1 && endsAsking(paragraphs[lead]));
  if (!asking) return false;
  return RISKY_ASK.test(paragraphs.slice(Math.max(0, Math.min(lead, paragraphs.length - 2))).join('\n'));
}
export const PREVIEW_MAX = 140;
const FILES_MAX = 20;
const COMMITS_MAX = 10;

const FILE_TOOLS: Record<string, string> = {
  Edit: 'file_path',
  Write: 'file_path',
  MultiEdit: 'file_path',
  NotebookEdit: 'notebook_path',
};

/** Text rows that look like a prompt but are not the user typing. */
const NOT_A_PROMPT = /^\s*<(task-notification|command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat|bash-input|bash-stdout|bash-stderr)>/;
const INTERRUPTED = /^\s*\[Request interrupted by user/;
/**
 * naru's Stop kills the running command and the CLI with it (2026-11-04):
 * the transcript ends on this result with no interrupt row. A command that
 * was killed and then talked about is not a stop — only a turn this ends.
 */
const KILLED_RESULT = /^\s*Exit code 137\s+\[killed\]\s*$/;
/** `[main abc1234] subject` and `[main (root-commit) abc1234] subject` from `git commit`. */
const COMMIT_LINE = /^\[[^\]\n]*?\b([0-9a-f]{7,40})\] (.+)$/;
/**
 * `abc1234 subject` from `git log --oneline -1`. Claude mostly runs
 * `git commit -q` and then this (127 of 144 commits in a 3-day sample had no
 * bracket line at all), so the first such line of a commit call is taken.
 */
const ONELINE_LOG = /^([0-9a-f]{7,12}) (\S.*)$/;

/** The commits a `git commit` call's output names. */
export function commitsInOutput(output: string): TurnCommit[] {
  const lines = output.split('\n').map((line) => line.trim());
  const bracketed = lines.map((line) => COMMIT_LINE.exec(line)).filter((match): match is RegExpExecArray => match !== null);
  const matches = bracketed.length > 0
    ? bracketed
    : lines.map((line) => ONELINE_LOG.exec(line)).filter((match): match is RegExpExecArray => match !== null).slice(0, 1);
  return matches.map((match) => ({ hash: match[1], subject: clip(match[2].trim(), 120) }));
}

type OpenTurn = ParsedTurn & {
  closed: boolean;
  stopped: boolean;
  lastError: 'error' | 'limit' | null;
  pending: Map<string, string>;
  commitToolIds: Set<string>;
  fileSet: Set<string>;
  /** Length of the longest reply so far (the stored `answer` is clipped). */
  answerLength: number;
  /** Whether Claude's last row was a reply rather than a tool call. */
  answerSeenLast: boolean;
  /** The last reply of the turn (its end decides `asksUser`). */
  lastText: string;
  /** The newest row of the turn is a killed command's result (see KILLED_RESULT). */
  killedLast: boolean;
  linkCollector: LinkCollector;
};

type Row = Record<string, unknown>;

function contentBlocks(row: Row): unknown[] | string | undefined {
  const message = row.message as { content?: unknown } | undefined;
  const content = message?.content;
  return typeof content === 'string' || Array.isArray(content) ? content : undefined;
}

function blockText(block: unknown): string {
  if (!block || typeof block !== 'object') return '';
  const typed = block as { type?: unknown; text?: unknown };
  return typed.type === 'text' && typeof typed.text === 'string' ? typed.text : '';
}

function toolResultText(block: { content?: unknown }): string {
  const { content } = block;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(blockText).join('\n');
  return '';
}

/** Drops `<system-reminder>` blocks and squeezes whitespace. */
function cleanPrompt(text: string): string {
  return text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' ').replace(/\s+/g, ' ').trim();
}

export function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** The first sentence of an answer, without markdown markers, for the list (§5.1 `preview`). */
export function firstSentence(answer: string): string {
  // A heading names the reply; the sentence under it says what happened. The heading is kept only if nothing follows.
  const rawLines = answer.split('\n');
  const body = rawLines.filter((line) => !/^\s*#{1,6}\s/.test(line));
  for (const rawLine of body.some((line) => line.trim()) ? body : rawLines) {
    const line = rawLine
      .replace(/^\s*(#{1,6}\s+|[-*+]\s+|>\s*|\d+[.)]\s+)/, '')
      .replace(/\*\*|__|`/g, '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .trim();
    if (!line || /^[|:\-\s]+$/.test(line) || line.startsWith('|') || line.startsWith('```')) continue;
    const end = line.search(/[.!?。](\s|$)/);
    return clip(end >= 0 ? line.slice(0, end + 1) : line, PREVIEW_MAX);
  }
  return '';
}

export function relativeFile(filePath: string, projectPath: string | null): string {
  if (!projectPath) return filePath;
  const relative = path.relative(projectPath, filePath);
  const outside = !relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
  return outside ? filePath : relative.split(path.sep).join('/');
}

function newTurn(index: number, byteStart: number, at: string, ask: string, anchor: string | null, linkDomains: readonly string[]): OpenTurn {
  return {
    index, byteStart, startedAt: at, endedAt: at, ask: clip(ask, ASK_MAX), answer: '', preview: '',
    toolCount: 0, files: [], commits: [], outcome: 'running', waiting: null, asksUser: false, answerTail: '', risky: false, anchor, links: [],
    closed: false, stopped: false, lastError: null, pending: new Map(), commitToolIds: new Set(), fileSet: new Set(),
    answerLength: 0, answerSeenLast: false, lastText: '', killedLast: false, linkCollector: createLinkCollector(linkDomains),
  };
}

/** Phrases that hand the turn back to the user (Korean and English). */
const ASKING = /(할까요|될까요|드릴까요|볼까요|갈까요|둘까요|넣을까요|뺄까요|좋을까요|어떨까요|괜찮을까요|주세요|골라 ?주|정해 ?주|선택해 ?주|확인해 ?주|하시면 [^.\n]*(하겠습니다|드리겠습니다)|shall i|should i|do you want|would you like|which (one|option)|let me know)/i;
/** A paragraph that is only a list (choices, steps). */
const LIST_ONLY = /^(\s*([-*+]|\d+[.)])\s.*(\n|$))+$/;

/**
 * Whether a reply ends by asking the user something or offering choices
 * (§6.1: the answer ends by asking the user something or having them choose). Only the end counts: the
 * last paragraph, or the one introducing a closing list of choices; a
 * question in the middle of a report is not a hand-back. Checked against 20
 * real sessions on 2026-11-02: misses remain (an ask followed by unrelated
 * lines) — the summarizer's judgement replaces this a few seconds later.
 */
export function endsAsking(text: string): boolean {
  const paragraphs = text.trim().split(/\n\s*\n/).map((part) => part.trim()).filter(Boolean);
  const last = paragraphs[paragraphs.length - 1] ?? '';
  if (!last) return false;
  const tail = LIST_ONLY.test(last) && paragraphs.length > 1 ? [paragraphs[paragraphs.length - 2], last] : [last];
  return tail.some((paragraph) => {
    const lines = paragraph.split('\n').map((line) => line.trim()).filter(Boolean);
    return /[?？]\s*(\*\*)?$/.test(lines[lines.length - 1] ?? '') || lines.some((line) => /[?？]\s*(\*\*)?$/.test(line) && !/^([-*+]|\d+[.)])\s/.test(line)) || ASKING.test(paragraph);
  });
}

/** flow-risky: the last reply's end, unless the stored `answer` (longest reply, clipped) already ends the same way. */
export function answerTailOf(answer: string, lastText: string): string {
  const last = lastText.trim();
  if (!last) return '';
  if (answer.length < ANSWER_MAX && answer.trim().endsWith(last.slice(-80))) return '';
  return last.slice(-ANSWER_TAIL_MAX);
}

function finish(turn: OpenTurn): ParsedTurn {
  let outcome: TurnOutcome;
  let waiting: TurnWaiting = null;
  if (turn.stopped || turn.killedLast) outcome = 'stopped';
  else if (turn.lastError) outcome = turn.lastError;
  else if (turn.closed) outcome = 'done';
  else if (turn.pending.size > 0) {
    // The last thing Claude did is a tool call still without a result.
    outcome = 'running';
    const names = [...turn.pending.values()];
    if (names.includes('AskUserQuestion')) waiting = 'question';
    else if (names.includes('ExitPlanMode')) waiting = 'approval';
  } else {
    outcome = turn.answerSeenLast ? 'done' : 'running';
  }
  return {
    index: turn.index, byteStart: turn.byteStart, startedAt: turn.startedAt, endedAt: turn.endedAt,
    ask: turn.ask, answer: turn.answer, preview: firstSentence(turn.answer), toolCount: turn.toolCount,
    files: [...turn.fileSet].slice(0, FILES_MAX), commits: turn.commits.slice(0, COMMITS_MAX), outcome, waiting,
    asksUser: outcome === 'done' && endsAsking(turn.lastText),
    answerTail: answerTailOf(turn.answer, turn.lastText),
    risky: outcome === 'done' && riskyAsk(turn.lastText),
    anchor: turn.anchor, links: turn.linkCollector.links(),
  };
}

export type TurnParserOptions = {
  sessionId: string;
  projectPath: string | null;
  firstIndex: number;
  /** M11 §5.8: hosts whose addresses count as results (defaults: DEFAULT_PREVIEW_DOMAINS). */
  linkDomains?: readonly string[];
};

/**
 * Reads a transcript one row at a time and keeps only the open turn, so a
 * long transcript is never held in memory. `push` returns the turns a row
 * finished (a new prompt finishes the one before it); `end` returns the last,
 * open turn — it may still be running and is told apart by `outcome`.
 */
export function createTurnParser(options: TurnParserOptions): {
  push: (line: TranscriptLine) => ParsedTurn[];
  end: () => ParsedTurn | null;
} {
  let current: OpenTurn | null = null;
  let nextIndex = options.firstIndex;
  const linkDomains = options.linkDomains ?? DEFAULT_PREVIEW_DOMAINS;

  const push = ({ offset, text }: TranscriptLine): ParsedTurn[] => {
    const finished: ParsedTurn[] = [];
    handle(offset, text, finished);
    return finished;
  };

  const handle = (offset: number, text: string, finished: ParsedTurn[]): void => {
    if (!text.trim()) return;
    let row: Row;
    try {
      row = JSON.parse(text) as Row;
    } catch {
      return; // an unknown or broken row is skipped, never fatal (§13)
    }
    if (row.isSidechain === true) return;
    if (typeof row.sessionId === 'string' && row.sessionId !== options.sessionId) return;
    const at = typeof row.timestamp === 'string' ? row.timestamp : null;

    if (row.type === 'user') {
      if (row.isMeta === true || row.isCompactSummary === true) return;
      const content = contentBlocks(row);
      if (content === undefined) return;
      const blocks = Array.isArray(content) ? content : [{ type: 'text', text: content }];

      const toolResults = blocks.filter((block) => (block as { type?: unknown })?.type === 'tool_result') as Array<{ tool_use_id?: unknown; content?: unknown }>;
      if (toolResults.length > 0) {
        if (!current) return;
        current.killedLast = false;
        for (const result of toolResults) {
          const id = typeof result.tool_use_id === 'string' ? result.tool_use_id : '';
          current.pending.delete(id);
          if (KILLED_RESULT.test(toolResultText(result))) current.killedLast = true;
          if (current.commitToolIds.has(id)) {
            for (const commit of commitsInOutput(toolResultText(result))) {
              if (!current.commits.some((known) => known.hash === commit.hash)) current.commits.push(commit);
            }
          }
        }
        current.answerSeenLast = false;
        if (at) current.endedAt = at;
        return;
      }

      const typed = blocks.map(blockText).join('\n');
      const hasImage = blocks.some((block) => (block as { type?: unknown })?.type === 'image');
      if (INTERRUPTED.test(typed)) {
        if (current) {
          current.stopped = true;
          if (at) current.endedAt = at;
        }
        return;
      }
      if (NOT_A_PROMPT.test(typed)) {
        if (current && at) current.endedAt = at;
        return;
      }
      const ask = cleanPrompt(typed) || (hasImage ? '[image]' : '');
      if (!ask || !at) return;

      if (current) {
        current.closed = true;
        finished.push(finish(current));
      }
      const anchor = typeof row.uuid === 'string' && row.uuid ? row.uuid : null;
      current = newTurn(nextIndex, offset, at, ask, anchor, linkDomains);
      nextIndex += 1;
      return;
    }

    if (row.type === 'assistant' && current) {
      if (at) current.endedAt = at;
      current.killedLast = false;
      if (row.isApiErrorMessage === true) {
        current.lastError = row.error === 'rate_limit' ? 'limit' : 'error';
        return;
      }
      current.lastError = null;
      const content = contentBlocks(row);
      if (!Array.isArray(content)) return;
      let sawText = false;
      let sawTool = false;
      for (const block of content) {
        const typed = block as { type?: unknown; id?: unknown; name?: unknown; input?: Record<string, unknown> };
        if (typed?.type === 'text') {
          const textBody = blockText(block).trim();
          if (!textBody) continue;
          sawText = true;
          current.lastText = textBody;
          current.linkCollector.add(textBody);
          // Keep the longest reply of the turn (§5.1): a closing line is short.
          if (textBody.length > current.answerLength) {
            current.answer = clip(textBody, ANSWER_MAX);
            current.answerLength = textBody.length;
          }
        } else if (typed?.type === 'tool_use') {
          sawTool = true;
          current.toolCount += 1;
          const name = typeof typed.name === 'string' ? typed.name : '';
          const id = typeof typed.id === 'string' ? typed.id : '';
          if (id) current.pending.set(id, name);
          const input = typed.input ?? {};
          const fileKey = FILE_TOOLS[name];
          const filePath = fileKey ? input[fileKey] : undefined;
          if (typeof filePath === 'string' && filePath) {
            current.fileSet.add(relativeFile(filePath, options.projectPath));
          }
          if (name === 'Bash' && typeof input.command === 'string' && /\bgit\b[^\n]*\bcommit\b/.test(input.command) && id) {
            current.commitToolIds.add(id);
          }
        }
      }
      if (sawTool) current.answerSeenLast = false;
      else if (sawText) current.answerSeenLast = true;
    }
  };

  return {
    push,
    end: () => (current ? finish(current) : null),
  };
}

/** Every turn in `lines` (complete JSONL rows with their byte offsets); the first prompt gets `firstIndex`. */
export function parseTurns(lines: Iterable<TranscriptLine>, options: TurnParserOptions): ParsedTurn[] {
  const parser = createTurnParser(options);
  const turns: ParsedTurn[] = [];
  for (const line of lines) turns.push(...parser.push(line));
  const last = parser.end();
  if (last) turns.push(last);
  return turns;
}
