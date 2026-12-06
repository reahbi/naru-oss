import type { ChatMessage, DiffLine } from '@/shared/types';
import { parseToolPayload, summarizeDiff } from '@/modules/chat/utils/messageTransforms';
import { getToolFacts } from '@/modules/chat/utils/turnLine';

/** One file the loaded part of a conversation changed, for the card beside the chat. */
export type ChangedFile = {
  path: string;
  name: string;
  /** Lines added and removed; null when the tool does not say (a patch). */
  added: number | null;
  removed: number | null;
};

type CreateDiff = (oldStr: string, newStr: string) => DiffLine[];
type Delta = { added: number; removed: number } | null;

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

function measure(message: ChatMessage, createDiff: CreateDiff): Delta {
  const input = (parseToolPayload(message.toolInput) ?? {}) as Record<string, unknown>;
  const pairs: Array<[string, string]> = [];
  if (message.toolName === 'Write') pairs.push(['', str(input.content)]);
  else if (message.toolName === 'Edit') pairs.push([str(input.old_string), str(input.new_string)]);
  else if (message.toolName === 'MultiEdit' && Array.isArray(input.edits)) {
    for (const edit of input.edits as Array<Record<string, unknown>>) {
      pairs.push([str(edit.old_string), str(edit.new_string)]);
    }
  }
  if (pairs.length === 0) return null;
  return pairs.reduce<{ added: number; removed: number }>((total, [before, after]) => {
    const stats = summarizeDiff(createDiff(before, after));
    return { added: total.added + stats.added, removed: total.removed + stats.removed };
  }, { added: 0, removed: 0 });
}

// A transcript is re-read every stream tick; a diff is only worth computing once per edit.
const deltas = new WeakMap<ChatMessage, { input: unknown; delta: Delta }>();

function deltaOf(message: ChatMessage, createDiff: CreateDiff): Delta {
  const cached = deltas.get(message);
  if (cached && cached.input === message.toolInput) return cached.delta;
  const delta = measure(message, createDiff);
  deltas.set(message, { input: message.toolInput, delta });
  return delta;
}

/**
 * The files this conversation changed, most recently changed first. Refused or
 * failed edits changed nothing. Only what the screen has loaded is counted, so
 * a very long conversation may list fewer files than it touched.
 */
export function listChangedFiles(messages: ChatMessage[], createDiff: CreateDiff): ChangedFile[] {
  const files = new Map<string, ChangedFile>();
  for (const message of messages) {
    if (!message.isToolUse || message.toolResult?.isError) continue;
    const facts = getToolFacts(message);
    if (facts.kind !== 'edit' && facts.kind !== 'write') continue;
    const paths = [...facts.files, ...facts.createdFiles];
    const delta = paths.length === 1 ? deltaOf(message, createDiff) : null;
    for (const path of paths) {
      const previous = files.get(path);
      files.delete(path);
      files.set(path, {
        path,
        name: path.split(/[\\/]/).filter(Boolean).pop() ?? path,
        added: delta && (previous === undefined || previous.added !== null) ? (previous?.added ?? 0) + delta.added : null,
        removed: delta && (previous === undefined || previous.removed !== null) ? (previous?.removed ?? 0) + delta.removed : null,
      });
    }
  }
  return [...files.values()].reverse();
}
