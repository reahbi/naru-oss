/**
 * naru (docs/specs/provider-parity.md step 2): turns out of a Codex rollout
 * (`~/.codex/sessions/…/rollout-*.jsonl`), in the same shape the Claude and
 * agy parsers produce, so a Codex conversation reaches the flow view, the
 * morning brief, the summaries, the titles and the secretary's reports.
 *
 * Codex 0.159 writes one turn as (event_msg rows unless noted):
 *
 *   task_started { turn_id }         a turn opens (also a resumed "이어서")
 *   item_completed UserMessage       what the user typed
 *   item_completed AgentMessage      a reply, `phase` commentary or final_answer
 *   item_completed CommandExecution  a shell command, with its output and exit code
 *   item_completed McpToolCall / WebSearch / FileChange   other tool work
 *   patch_apply_end { changes }      the files a patch changed (keys are paths)
 *   error { message }                a failure, the usage limit included
 *   turn_aborted                     the turn was stopped
 *   task_complete                    the turn finished
 *
 * Rows Codex adds for itself (developer instructions, plugin lists, world state,
 * reasoning, token counts) are skipped. The judgement rules are the Claude
 * parser's, shared.
 */
import {
  ANSWER_MAX,
  answerTailOf,
  ASK_MAX,
  clip,
  commitsInOutput,
  endsAsking,
  firstSentence,
  relativeFile,
  riskyAsk,
  type ParsedTurn,
  type TranscriptLine,
  type TurnOutcome,
} from './work-log.parse.js';
import { createLinkCollector, DEFAULT_PREVIEW_DOMAINS, type LinkCollector } from './preview-links.js';

const FILES_MAX = 20;
const COMMITS_MAX = 10;

/** Codex's usage-limit wording (CLI 0.159), as the runtime recognises it. */
const LIMIT_TEXT = /you'?ve (hit|reached) your usage limit|usage limit reached|usage_limit_reached|usage_limit_exceeded/i;

/** Tags naru adds around a prompt (attachments, its own context), not the user's words. */
const NARU_TAGS = /<(files_input|images_input|naru_context)>[\s\S]*?<\/\1>/g;

type Row = Record<string, unknown>;

type OpenTurn = {
  index: number;
  byteStart: number;
  startedAt: string;
  endedAt: string;
  turnId: string | null;
  ask: string;
  answer: string;
  finalAnswer: string;
  lastText: string;
  toolCount: number;
  fileSet: Set<string>;
  commits: Array<{ hash: string; subject: string }>;
  ended: TurnOutcome | null;
  linkCollector: LinkCollector;
};

export type CodexTurnParserOptions = {
  projectPath: string | null;
  firstIndex: number;
  linkDomains?: readonly string[];
  /** How much of the ask and the answer a turn keeps (the work log's 300 · 600; the secretary reads them whole — codex-parity G18). */
  askMax?: number;
  answerMax?: number;
};

const asRecord = (value: unknown): Row | null => (value && typeof value === 'object' && !Array.isArray(value) ? value as Row : null);
const asText = (value: unknown): string => (typeof value === 'string' ? value : '');

/** The text parts of an item's `content` list. */
function contentText(content: unknown): string {
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => asText(asRecord(part)?.text))
    .filter(Boolean)
    .join('\n')
    .trim();
}

/** The user's own words from a prompt naru sent. */
export function readCodexUserRequest(text: string): string {
  return text.replace(NARU_TAGS, ' ').replace(/\s+/g, ' ').trim();
}

function finish(turn: OpenTurn): ParsedTurn {
  const outcome: TurnOutcome = turn.ended ?? 'running';
  const answer = turn.finalAnswer || turn.answer;
  return {
    index: turn.index,
    byteStart: turn.byteStart,
    startedAt: turn.startedAt,
    endedAt: turn.endedAt,
    ask: turn.ask,
    answer,
    preview: firstSentence(answer),
    toolCount: turn.toolCount,
    files: [...turn.fileSet].slice(0, FILES_MAX),
    commits: turn.commits.slice(0, COMMITS_MAX),
    outcome,
    waiting: null,
    asksUser: outcome === 'done' && endsAsking(turn.lastText),
    answerTail: answerTailOf(answer, turn.lastText),
    risky: outcome === 'done' && riskyAsk(turn.lastText),
    anchor: turn.turnId,
    links: turn.linkCollector.links(),
  };
}

/**
 * Reads a Codex rollout one row at a time, keeping only the open turn.
 * `push` returns the turns a row finished; `end` returns the last, open one.
 */
export function createCodexTurnParser(options: CodexTurnParserOptions): {
  push: (line: TranscriptLine) => ParsedTurn[];
  end: () => ParsedTurn | null;
} {
  const linkDomains = options.linkDomains ?? DEFAULT_PREVIEW_DOMAINS;
  const askMax = options.askMax ?? ASK_MAX;
  const answerMax = options.answerMax ?? ANSWER_MAX;
  let current: OpenTurn | null = null;
  let nextIndex = options.firstIndex;

  const open = (byteStart: number, at: string, turnId: string | null): OpenTurn => ({
    index: nextIndex++,
    byteStart,
    startedAt: at,
    endedAt: at,
    turnId,
    ask: '',
    answer: '',
    finalAnswer: '',
    lastText: '',
    toolCount: 0,
    fileSet: new Set<string>(),
    commits: [],
    ended: null,
    linkCollector: createLinkCollector(linkDomains),
  });

  const addFile = (turn: OpenTurn, filePath: string) => {
    if (filePath.trim()) turn.fileSet.add(relativeFile(filePath.trim().replace(/^file:\/\//, ''), options.projectPath));
  };

  const handle = (offset: number, text: string, finished: ParsedTurn[]): void => {
    if (!text.trim()) return;
    let row: Row;
    try {
      row = JSON.parse(text) as Row;
    } catch {
      return; // a broken row never stops the read
    }
    if (row.type !== 'event_msg') return;
    const payload = asRecord(row.payload);
    if (!payload) return;
    const at = asText(row.timestamp) || new Date().toISOString();
    const type = asText(payload.type);

    if (type === 'task_started') {
      if (current) {
        // A turn a new one replaced without finishing was cut off (a server
        // stop before "이어서", a stop the rollout did not record).
        if (current.ended === null) current.ended = 'stopped';
        finished.push(finish(current));
      }
      current = open(offset, at, asText(payload.turn_id) || null);
      return;
    }
    if (!current) return; // rows before the first turn
    current.endedAt = at;

    if (type === 'item_completed') {
      const item = asRecord(payload.item);
      const itemType = asText(item?.type);
      if (!item || itemType === 'Reasoning') return;
      if (itemType === 'UserMessage') {
        // The first prompt of the turn is its ask (a steered message adds no new turn).
        if (!current.ask) current.ask = clip(readCodexUserRequest(contentText(item.content)), askMax);
        return;
      }
      if (itemType === 'AgentMessage') {
        const reply = contentText(item.content);
        if (!reply) return;
        current.lastText = reply;
        current.linkCollector.add(reply);
        if (item.phase === 'final_answer') {
          current.finalAnswer = clip(reply, answerMax);
        } else if (reply.length >= current.answer.length) {
          current.answer = clip(reply, answerMax);
        }
        return;
      }
      current.toolCount += 1;
      if (itemType === 'CommandExecution') {
        const command = Array.isArray(item.command) ? item.command.map(asText).join(' ') : asText(item.command);
        if (/\bgit\s+(-c\s+\S+\s+)*commit\b/.test(command)) {
          current.commits.push(...commitsInOutput(asText(item.aggregated_output) || asText(item.stdout)));
        }
        return;
      }
      if (itemType === 'FileChange') {
        const changes = item.changes;
        if (Array.isArray(changes)) {
          for (const change of changes) addFile(current, asText(asRecord(change)?.path));
        } else {
          for (const filePath of Object.keys(asRecord(changes) ?? {})) addFile(current, filePath);
        }
      }
      return;
    }

    if (type === 'patch_apply_end') {
      for (const filePath of Object.keys(asRecord(payload.changes) ?? {})) addFile(current, filePath);
      return;
    }
    if (type === 'error') {
      current.ended = LIMIT_TEXT.test(asText(payload.message)) ? 'limit' : 'error';
      return;
    }
    if (type === 'turn_aborted') {
      current.ended = 'stopped';
      return;
    }
    if (type === 'task_complete') {
      if (current.ended === null) current.ended = 'done';
      const last = asText(payload.last_agent_message).trim();
      if (last && !current.finalAnswer) {
        current.finalAnswer = clip(last, answerMax);
        current.lastText = last;
      }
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
