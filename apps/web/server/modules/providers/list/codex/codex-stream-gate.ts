/**
 * naru (codex-parity G8): Codex's answer streamed as it is written
 * (`item/agentMessage/delta`), the way Claude's and Gemini's are.
 *
 * The finished answer (`item/completed`) is what the chat keeps; the chat
 * folds the streamed row into it when the two read the same. So the stream
 * holds back what the finished answer drops:
 * - an answer that is a proposed plan (`<proposed_plan>…`), drawn as a plan
 *   card instead — never streamed;
 * - the memory-citation block Codex puts at the end (`<oai-mem-citation>…`) —
 *   the stream stops where it starts;
 * - a tag still being written at the end of what arrived (`<oai-me`), until it
 *   is clear what it is.
 */

const PLAN_TAG = '<proposed_plan>';
const CITATION_TAG = '<oai-mem-citation>';
/** An unfinished `<…` at the tail is held back only while it is this short. */
const OPEN_TAG_HOLD = 24;

type ItemStream = { all: string; sent: number; stopped: boolean };

export function createCodexStreamGate() {
  const items = new Map<string, ItemStream>();

  const safeEnd = (stream: ItemStream): number => {
    const all = stream.all;
    const lower = all.toLowerCase();
    const head = lower.replace(/^\s+/, '');
    if (head.startsWith(PLAN_TAG)) {
      stream.stopped = true;
      return stream.sent;
    }
    // Could still turn out to be a plan.
    if (head.length < PLAN_TAG.length && PLAN_TAG.startsWith(head)) return stream.sent;
    const citation = lower.indexOf(CITATION_TAG);
    if (citation >= 0) {
      stream.stopped = true;
      return Math.max(stream.sent, citation);
    }
    const open = all.lastIndexOf('<');
    if (open >= 0 && all.indexOf('>', open) < 0 && all.length - open < OPEN_TAG_HOLD) {
      return Math.max(stream.sent, open);
    }
    return all.length;
  };

  return {
    /** The part of the answer `itemId` that can be shown now ('' for none). */
    push(itemId: string, delta: string): string {
      let stream = items.get(itemId);
      if (!stream) {
        stream = { all: '', sent: 0, stopped: false };
        items.set(itemId, stream);
      }
      if (stream.stopped || !delta) return '';
      stream.all += delta;
      const end = safeEnd(stream);
      if (end <= stream.sent) return '';
      const out = stream.all.slice(stream.sent, end);
      stream.sent = end;
      return out;
    },
    /** Forgets `itemId`; whether any of it was streamed (so the stream needs closing). */
    end(itemId: string): boolean {
      const stream = items.get(itemId);
      items.delete(itemId);
      return Boolean(stream && stream.sent > 0);
    },
  };
}
