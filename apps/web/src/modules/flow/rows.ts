import type { FlowDaySession } from '@/modules/flow/api';
import { rowKind, type RowKind } from '@/modules/flow/layout';

/**
 * naru (2026-11-10, flow river map): what a row says and in which colour — shared by
 * the map, the lists and the panel. Plain values, kept out of the component files.
 */

/** The word in front of a row's line, in its status colour (none for a quiet row). */
export const ROW_TONE: Record<RowKind, string> = {
  mine: 'text-orange-700 dark:text-orange-300',
  decide: 'text-orange-700 dark:text-orange-300',
  running: 'text-blue-700 dark:text-blue-300',
  limit: 'text-amber-700 dark:text-amber-300',
  scheduled: 'text-violet-700 dark:text-violet-300',
  idle: 'text-muted-foreground',
};

/**
 * A line worth showing: at least two letters or digits. A summary or preview can be a
 * fragment of markup (seen 2026-11-10: `"">`), which says nothing on the map.
 */
const readable = (text: string | null | undefined): string => {
  const line = (text ?? '').trim();
  return (line.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 2 ? line : '';
};

/** What a row says under its title: the question for a row that waits on you, else the latest turn. */
export function rowLine(session: FlowDaySession, kind: RowKind = rowKind(session)): string {
  const latest = session.latest;
  const first = (...candidates: Array<string | null | undefined>) => candidates.map(readable).find(Boolean) ?? '';
  if (kind === 'mine' || kind === 'decide') return first(session.waitingFor, latest?.preview, latest?.head);
  // A running turn has no summary yet and its reply may be a few words: what it was asked says more.
  if (kind === 'running') return first(latest?.ask, latest?.head, latest?.preview);
  return first(latest?.head, latest?.preview);
}


export { FRESH_DONE_MS, isFreshDone } from '@/modules/flow/layout';
