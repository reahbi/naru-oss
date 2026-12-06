/**
 * naru (2026-11-22, specs/gemini-agy.md C-1): turns out of an Antigravity CLI
 * (`agy`) transcript, in the same shape the Claude parser produces.
 *
 * The work log is what the flow view, the morning brief, the summaries, the
 * session titles, "my turn", the deck and the voice assistant all read. Only
 * Claude conversations ever reached it, so a Gemini conversation was missing
 * from every one of those screens. agy's transcript holds the same facts in
 * its own shape:
 *
 *   USER_INPUT (USER_EXPLICIT)  the user's prompt, wrapped in <USER_REQUEST>
 *   PLANNER_RESPONSE            the model's thinking, its tool calls, its reply
 *   GENERIC (MODEL)             one tool's output, in call order
 *   SYSTEM_MESSAGE              agy's own notes (skipped)
 *
 * The judgement rules (what counts as a reply's first sentence, whether it
 * hands the turn back, which commits a command made) are shared with the
 * Claude parser so both providers read the same way on screen.
 */
import {
  ANSWER_MAX,
  answerTailOf,
  ASK_MAX,
  riskyAsk,
  clip,
  commitsInOutput,
  endsAsking,
  firstSentence,
  relativeFile,
  type ParsedTurn,
  type TranscriptLine,
  type TurnOutcome,
  type TurnWaiting,
} from './work-log.parse.js';
import { createLinkCollector, DEFAULT_PREVIEW_DOMAINS, type LinkCollector } from './preview-links.js';
import { stripNaruContext } from '@/shared/naru-context.js';

const FILES_MAX = 20;
const COMMITS_MAX = 10;

/** agy tools that change a file, and where each keeps the path. */
const FILE_TOOLS: Record<string, string[]> = {
  write_file: ['Path', 'TargetFile', 'path'],
  edit_file: ['Path', 'TargetFile', 'path'],
  multi_replace_file_content: ['Path', 'TargetFile', 'path'],
  replace_file_content: ['Path', 'TargetFile', 'path'],
  sed_file: ['Path', 'TargetFile', 'path'],
  notebook_edit: ['Path', 'NotebookPath', 'path'],
};

/** agy asks through a tool rather than a message; both hand the turn back. */
const QUESTION_TOOLS = new Set(['ask_question']);
const APPROVAL_TOOLS = new Set(['ask_permission', 'ask_custom_permission']);

/** The quota wall, as agy words it. */
const LIMIT_TEXT = /(quota|usage)\s+(exhausted|limit)|limit reached|resource[_ ]exhausted/i;

type AgyRow = Record<string, unknown>;

/** agy writes a tool argument as a JSON-encoded string; the plain value is wanted. */
function readArgument(value: unknown): unknown {
  if (typeof value !== 'string') {
    return value;
  }
  const trimmed = value.trim();
  if (!trimmed || !/^["[{]/.test(trimmed)) {
    return value;
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

/** The user's own words, without the metadata agy wraps around them. */
export function readAgyUserRequest(content: string): string {
  const match = content.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  const text = match
    ? stripNaruContext(match[1])
    : stripNaruContext(content)
      .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
      .replace(/<USER_SETTINGS(?:_CHANGE)?>[\s\S]*?<\/USER_SETTINGS(?:_CHANGE)?>/gi, '');
  return text.replace(/\s+/g, ' ').trim();
}

type OpenTurn = {
  index: number;
  byteStart: number;
  startedAt: string;
  endedAt: string;
  ask: string;
  answer: string;
  answerLength: number;
  lastText: string;
  answerSeenLast: boolean;
  toolCount: number;
  fileSet: Set<string>;
  commits: Array<{ hash: string; subject: string }>;
  /** Tool calls in order, so a result can be matched to the call that made it. */
  pendingTools: Array<{ name: string; isCommit: boolean }>;
  waiting: TurnWaiting;
  limitHit: boolean;
  linkCollector: LinkCollector;
};

export type AgyTurnParserOptions = {
  projectPath: string | null;
  firstIndex: number;
  linkDomains?: readonly string[];
};

function finish(turn: OpenTurn): ParsedTurn {
  let outcome: TurnOutcome;
  if (turn.limitHit) {
    outcome = 'limit';
  } else if (turn.waiting) {
    outcome = 'running';
  } else {
    // agy ends every finished turn with a reply; anything else is still going.
    outcome = turn.answerSeenLast ? 'done' : 'running';
  }

  return {
    index: turn.index,
    byteStart: turn.byteStart,
    startedAt: turn.startedAt,
    endedAt: turn.endedAt,
    ask: turn.ask,
    answer: turn.answer,
    preview: firstSentence(turn.answer),
    toolCount: turn.toolCount,
    files: [...turn.fileSet].slice(0, FILES_MAX),
    commits: turn.commits.slice(0, COMMITS_MAX),
    outcome,
    waiting: turn.waiting,
    asksUser: outcome === 'done' && endsAsking(turn.lastText),
    answerTail: answerTailOf(turn.answer, turn.lastText),
    risky: outcome === 'done' && riskyAsk(turn.lastText),
    anchor: `agy_step_${turn.index}`,
    links: turn.linkCollector.links(),
  };
}

/**
 * Reads an agy transcript one row at a time, keeping only the open turn.
 * `push` returns the turns a row finished; `end` returns the last, open one.
 */
export function createAgyTurnParser(options: AgyTurnParserOptions): {
  push: (line: TranscriptLine) => ParsedTurn[];
  end: () => ParsedTurn | null;
} {
  const linkDomains = options.linkDomains ?? DEFAULT_PREVIEW_DOMAINS;
  let current: OpenTurn | null = null;
  let nextIndex = options.firstIndex;

  const startTurn = (byteStart: number, at: string, ask: string, stepIndex: number): OpenTurn => ({
    index: Number.isFinite(stepIndex) ? stepIndex : nextIndex,
    byteStart,
    startedAt: at,
    endedAt: at,
    ask: clip(ask, ASK_MAX),
    answer: '',
    answerLength: 0,
    lastText: '',
    answerSeenLast: false,
    toolCount: 0,
    fileSet: new Set<string>(),
    commits: [],
    pendingTools: [],
    waiting: null,
    limitHit: false,
    linkCollector: createLinkCollector(linkDomains),
  });

  const handle = (offset: number, text: string, finished: ParsedTurn[]): void => {
    if (!text.trim()) {
      return;
    }
    let row: AgyRow;
    try {
      row = JSON.parse(text) as AgyRow;
    } catch {
      return; // a broken row never stops the read
    }

    const type = typeof row.type === 'string' ? row.type : '';
    const at = typeof row.created_at === 'string' ? row.created_at : null;
    const stepIndex = Number(row.step_index);

    if (type === 'USER_INPUT') {
      // agy also records its own prompts (a summary, a follow-up); only what
      // the user typed starts a turn.
      if (row.source !== 'USER_EXPLICIT') {
        return;
      }
      const ask = readAgyUserRequest(typeof row.content === 'string' ? row.content : '');
      if (!ask) {
        return;
      }
      if (current) {
        finished.push(finish(current));
      }
      current = startTurn(offset, at ?? new Date().toISOString(), ask, stepIndex);
      nextIndex = current.index + 1;
      return;
    }

    if (!current) {
      return; // rows before the first prompt (a resumed conversation's tail)
    }
    if (at) {
      current.endedAt = at;
    }

    if (type === 'PLANNER_RESPONSE') {
      const calls = Array.isArray(row.tool_calls) ? row.tool_calls : [];
      for (const rawCall of calls) {
        const call = (rawCall ?? {}) as { name?: unknown; args?: unknown };
        const name = typeof call.name === 'string' ? call.name : '';
        const args = (readArgument(call.args) ?? {}) as Record<string, unknown>;
        const commandLine = String(readArgument(args.CommandLine) ?? readArgument(args.Command) ?? '');
        current.toolCount += 1;
        // A commit is known from the command that was run; its hash and subject
        // only appear in the output that comes back.
        current.pendingTools.push({ name, isCommit: name === 'run_command' && /\bgit\s+commit\b/.test(commandLine) });

        const keys = FILE_TOOLS[name];
        if (keys) {
          for (const key of keys) {
            const value = readArgument(args[key]);
            if (typeof value === 'string' && value.trim()) {
              current.fileSet.add(relativeFile(value.trim(), options.projectPath));
              break;
            }
          }
        }

        if (QUESTION_TOOLS.has(name)) {
          current.waiting = 'question';
        } else if (APPROVAL_TOOLS.has(name)) {
          current.waiting = 'approval';
        }
      }

      const reply = typeof row.content === 'string' ? row.content.trim() : '';
      if (reply) {
        current.answerSeenLast = true;
        current.lastText = reply;
        current.linkCollector.add(reply);
        if (reply.length >= current.answerLength) {
          current.answerLength = reply.length;
          current.answer = clip(reply, ANSWER_MAX);
        }
      } else if (calls.length > 0) {
        current.answerSeenLast = false;
      }
      return;
    }

    if (type === 'GENERIC' && row.source === 'MODEL') {
      const output = typeof row.content === 'string' ? row.content : '';
      const call = current.pendingTools.shift();
      if (current.pendingTools.length === 0 && (current.waiting === 'question' || current.waiting === 'approval')) {
        // The question was answered, so the turn is running again.
        current.waiting = null;
      }
      if (call?.isCommit) {
        current.commits.push(...commitsInOutput(output));
      }
      if (row.status === 'ERROR' && LIMIT_TEXT.test(output)) {
        current.limitHit = true;
      }
      return;
    }

    if (type === 'SYSTEM_MESSAGE' && typeof row.content === 'string' && LIMIT_TEXT.test(row.content)) {
      current.limitHit = true;
    }
  };

  return {
    push: ({ offset, text }: TranscriptLine): ParsedTurn[] => {
      const finished: ParsedTurn[] = [];
      handle(offset, text, finished);
      return finished;
    },
    end: (): ParsedTurn | null => (current ? finish(current) : null),
  };
}
