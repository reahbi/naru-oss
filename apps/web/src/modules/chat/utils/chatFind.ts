import type { ChatMessage } from '@/shared/types';

/**
 * naru: find in the open conversation (⌘F / Ctrl+F).
 *
 * The browser's own find only sees the rows that are rendered — the newest
 * page, and of that only what is near the viewport — so it misses most of a
 * long conversation, and the desktop app has no find at all. This searches the
 * loaded transcript data instead; the pane then reveals the hit (opening a
 * folded turn when it has to) and paints the matches in the rendered rows.
 *
 * A hit is a message: what the user wrote, Claude's words (answers and the
 * narration folded behind a turn line), and a tool call's name and the short
 * parts of its input — a command, a path, a query, an address: what the tool
 * row shows. Bodies (a file Write puts down, an Edit's old and new text) and
 * tool output are left out: they are not on screen, so a hit there could not
 * be shown, and a common word would bury the conversation under them.
 */

export type ChatFindResult = {
  message: ChatMessage;
  /** Who the row is from, for the result list. */
  role: 'user' | 'assistant' | 'tool' | 'thinking';
  toolName?: string;
  /** Text around the first occurrence, for the result list. */
  before: string;
  match: string;
  after: string;
  /** Occurrences in this message. */
  count: number;
};

const SNIPPET_BEFORE = 24;
const SNIPPET_AFTER = 90;
/** Nested tool input deeper than this is not what anyone is looking for. */
const MAX_INPUT_DEPTH = 4;
/** A tool input value longer than this is a body (file content, a patch), not a label. */
const MAX_INPUT_VALUE = 400;

export function normalizeFindQuery(query: string): string {
  return query.trim().toLowerCase();
}

function collectStrings(value: unknown, out: string[], depth: number): void {
  if (depth > MAX_INPUT_DEPTH || value == null) return;
  if (typeof value === 'string') {
    // Tool input often arrives as a JSON string; its values are what shows.
    const trimmed = value.trim();
    if (depth === 0 && (trimmed.startsWith('{') || trimmed.startsWith('['))) {
      try {
        collectStrings(JSON.parse(trimmed), out, depth + 1);
        return;
      } catch {
        // Not JSON after all: the text itself.
      }
    }
    if (value.length <= MAX_INPUT_VALUE) out.push(value);
    return;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return;
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out, depth + 1);
    return;
  }
  if (typeof value === 'object') {
    for (const item of Object.values(value as Record<string, unknown>)) collectStrings(item, out, depth + 1);
  }
}

function roleOf(message: ChatMessage): ChatFindResult['role'] {
  if (message.isToolUse) return 'tool';
  if (message.isThinking) return 'thinking';
  return message.type === 'user' ? 'user' : 'assistant';
}

/** The text a message is found by, or '' when find skips it. */
export function chatFindText(message: ChatMessage, options: { showThinking?: boolean } = {}): string {
  if (message.isToolUse) {
    const parts: string[] = [];
    if (message.toolName) parts.push(message.toolName);
    collectStrings(message.toolInput, parts, 0);
    return parts.join('\n');
  }
  if (message.isThinking) {
    return options.showThinking ? (message.content || message.reasoning || '') : '';
  }
  if (message.type !== 'user' && message.type !== 'assistant' && message.type !== 'error') return '';
  return message.displayText || message.content || '';
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at < 0) return count;
    count += 1;
    from = at + needle.length;
  }
}

/** Whitespace (line breaks in particular) flattened, for a one-line snippet. */
const flatten = (text: string) => text.replace(/\s+/g, ' ');

/**
 * Messages containing `query`, oldest first (transcript order). Matching
 * ignores case. `texts` caches each message's lowered text between keystrokes.
 */
export function findInChat(
  messages: readonly ChatMessage[],
  query: string,
  options: { showThinking?: boolean; texts?: WeakMap<ChatMessage, { text: string; lower: string }> } = {},
): ChatFindResult[] {
  const needle = normalizeFindQuery(query);
  if (!needle) return [];
  const results: ChatFindResult[] = [];

  for (const message of messages) {
    let entry = options.texts?.get(message);
    if (!entry) {
      const text = chatFindText(message, options);
      entry = { text, lower: text.toLowerCase() };
      options.texts?.set(message, entry);
    }
    const at = entry.lower.indexOf(needle);
    if (at < 0) continue;

    const start = Math.max(0, at - SNIPPET_BEFORE);
    const end = at + needle.length;
    results.push({
      message,
      role: roleOf(message),
      toolName: message.isToolUse ? message.toolName : undefined,
      before: (start > 0 ? '…' : '') + flatten(entry.text.slice(start, at)).trimStart(),
      match: entry.text.slice(at, end),
      after: flatten(entry.text.slice(end, end + SNIPPET_AFTER)) + (end + SNIPPET_AFTER < entry.text.length ? '…' : ''),
      count: countOccurrences(entry.lower, needle),
    });
  }

  return results;
}
