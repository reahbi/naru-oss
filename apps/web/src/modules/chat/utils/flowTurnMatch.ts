import type { FlowTurn } from '@/modules/flow';
import type { TurnInfo, TurnState } from '@/modules/chat/utils/turnLine';

/**
 * naru (M11, everyday-flow §5.7): the chat's turns meet the work log's.
 *
 * A chat turn starts at the user's message, whose transcript uuid
 * (`transcriptAnchorId`) is what the work log keeps as the turn's `anchor`, so
 * the match is exact. A message sent live has no anchor until the transcript is
 * read again at the end of the run — it simply has no flow turn until then.
 */
export function indexFlowTurns(turns: FlowTurn[] | null | undefined): Map<string, FlowTurn> {
  const byAnchor = new Map<string, FlowTurn>();
  for (const turn of turns ?? []) {
    if (turn.anchor) byAnchor.set(turn.anchor, turn);
  }
  return byAnchor;
}

export function flowTurnFor(turn: TurnInfo, byAnchor: Map<string, FlowTurn>): FlowTurn | null {
  return turn.anchorId ? byAnchor.get(turn.anchorId) ?? null : null;
}

/**
 * What the line shows. naru's Stop leaves nothing in the transcript the screen
 * could read (the CLI dies first), so after a reload only the work log knows a
 * turn was stopped. A running turn is the live state and wins.
 */
export function effectiveTurnState(turn: TurnInfo, flow: FlowTurn | null): TurnState {
  if (turn.state === 'running') return 'running';
  if (flow?.outcome === 'stopped') return 'stopped';
  return turn.state;
}

/** §5.8: at most two chips under a line. */
export const TURN_CHIPS_MAX = 2;

export function turnChips(flow: FlowTurn | null): string[] {
  return (flow?.links ?? []).slice(0, TURN_CHIPS_MAX);
}

/** "naru-demo.pages.dev", "mac.tail1234.ts.net:3001" — the chip's second word. */
export function linkHost(link: string): string {
  try {
    return new URL(link).host;
  } catch {
    return link;
  }
}

/** The summarizer's kinds (summarizer.prompt.ts) as the turn line names them (§4). */
export const TURN_KIND_DEFAULTS: Record<string, string> = {
  design: 'Design',
  build: 'Build',
  verify: 'Check',
  research: 'Research',
  answer: 'Answer',
  deploy: 'Deploy',
};
