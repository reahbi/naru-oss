import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { test } from 'vitest';

import { normalizedToChatMessages } from '@/modules/chat/hooks/useChatMessages';
import { groupConsecutiveTools, isToolGroupItem, type MessageListItem } from '@/modules/chat/utils/toolGrouping';
import { layoutTurns, TURN_BOUNDARY_TYPE } from '@/modules/chat/utils/turnLine';
import type { NormalizedMessage } from '@/shared/types';

/**
 * naru M14 (docs/specs/same-state.md §6): the same real-turn recordings
 * naru-android replays (`SameStateReplayTest`), through the desktop
 * transcript's own fold. Both screens must end on the same rows, live and
 * after reopening the session from history.
 */
type Step = { t: number; send?: string; frame?: Record<string, unknown> };

const load = (name: string): { steps: Step[]; history: NormalizedMessage[] } =>
  JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'test-fixtures/same-state', `${name}.json`), 'utf8'));

/** Rows a list of messages ends on, as the transcript draws them. */
function rowsOf(messages: NormalizedMessage[]): string[] {
  const items: MessageListItem[] = groupConsecutiveTools(normalizedToChatMessages(messages), false);
  const layout = layoutTurns(items, false);
  const rows: string[] = [];
  items.forEach((item, index) => {
    if (layout.lineBefore.has(index)) rows.push('TURN');
    if (layout.foldedInto.has(index)) return;
    if (isToolGroupItem(item)) {
      rows.push('TOOLS');
      return;
    }
    if (item.type === TURN_BOUNDARY_TYPE) return;
    const content = String(item.content ?? '');
    rows.push(item.type === 'user' ? 'MINE' : content.includes('BG-FINISHED') ? 'REPLY' : `REPLY:${content.slice(0, 12)}`);
  });
  return rows;
}

/** What the desktop shows once the recording has played: the composer's own bubble for each send, then the stream. */
function liveRows(name: string): string[] {
  const messages: NormalizedMessage[] = [];
  for (const step of load(name).steps) {
    if (step.send) {
      messages.push({ id: `local_${step.t}`, kind: 'text', role: 'user', content: step.send, timestamp: new Date(step.t).toISOString(), provider: 'claude', sessionId: 's' } as NormalizedMessage);
    } else if (step.frame && typeof step.frame.seq === 'number') {
      // A steer's echo stands in for the composer bubble; the send above already drew it.
      if (step.frame.kind === 'text' && step.frame.role === 'user' && step.frame.steered) continue;
      messages.push({ timestamp: new Date(step.t).toISOString(), ...step.frame } as unknown as NormalizedMessage);
    }
  }
  return rowsOf(messages);
}

const BG_ONLY_ROWS = ['MINE', 'TURN', 'REPLY:A-DONE', 'MINE', 'REPLY:B-DONE', 'TURN', 'REPLY'];

test('background work only: the turn its result starts does not fold the answers before it away', () => {
  assert.deepEqual(liveRows('bg-only'), BG_ONLY_ROWS);
});

test('a monitor that reports: its answer stays after the first answer', () => {
  assert.deepEqual(liveRows('monitor').filter((row) => row.startsWith('REPLY')), ['REPLY:A-DONE', 'REPLY:MON-SEEN']);
});

test('reopened from history: the same rows as live', () => {
  assert.deepEqual(rowsOf(load('bg-only').history), BG_ONLY_ROWS);
  assert.deepEqual(rowsOf(load('monitor').history).filter((row) => row.startsWith('REPLY')), ['REPLY:A-DONE', 'REPLY:MON-SEEN']);
});

/** The steered bubble as the desktop draws it after the recording has played up to `untilKind` (exclusive). */
function steeredBubble(untilKind: string | null): { awaitingRead?: boolean; steered?: boolean } | undefined {
  const messages: NormalizedMessage[] = [];
  for (const step of load('fg-agent').steps) {
    if (untilKind && step.frame?.kind === untilKind) break;
    // On the desktop the steer's echo is its bubble; only the first, ordinary send draws its own.
    if (step.send && messages.length === 0) {
      messages.push({ id: 'local_first', kind: 'text', role: 'user', content: step.send, timestamp: new Date(step.t).toISOString(), provider: 'claude', sessionId: 's' } as NormalizedMessage);
    } else if (step.frame && typeof step.frame.seq === 'number') {
      messages.push({ timestamp: new Date(step.t).toISOString(), ...step.frame } as unknown as NormalizedMessage);
    }
  }
  return normalizedToChatMessages(messages).find((message) => message.type === 'user' && String(message.content).startsWith('Also reply'));
}

test('a steered message says Claude has yet to read it until the server says it has (same words as the phone)', () => {
  assert.equal(steeredBubble('steer_read')?.awaitingRead, true, 'between the echo and the read: waiting');
  const read = steeredBubble(null);
  assert.equal(read?.awaitingRead, false, 'after steer_read: read');
  assert.equal(read?.steered, true);
});
