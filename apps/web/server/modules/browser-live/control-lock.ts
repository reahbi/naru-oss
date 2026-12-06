/**
 * naru (M13, docs/specs/browser-login.md §6.5): who may drive a live tab
 * (Skyvern's take-control / cede-control). One holder at a time: input from
 * anyone else is dropped, a newer `take` from another device moves control there
 * (the old one becomes view-only), and leaving lets go. While the session's
 * Claude turn is running a person may not take the tab — unless that session is
 * waiting on them for a login (a handoff), in which case Claude has ended its
 * turn on purpose and the tab is theirs, or the viewer is the session's own side
 * view (M17, side-view.md §5.1): then Claude's next browser call waits for them.
 */
export type ControlState = { holder: 'user' | 'agent' | 'none'; by: string | null };

export type TakeContext = {
  /** The session's Claude turn is running right now. */
  agentBusy: boolean;
  /** This viewer opened a handoff that is still waiting for the person. */
  handoffWaiting: boolean;
  /** This viewer is the session's side view on one of its own tabs: taking it pauses Claude's browser calls. */
  pausesAgent?: boolean;
};

export type TakeResult = { ok: true; previous: string | null } | { ok: false; code: 'agent_busy' };

export class ControlLock {
  private holderId: string | null = null;

  get holder(): string | null {
    return this.holderId;
  }

  take(viewerId: string, context: TakeContext): TakeResult {
    if (context.agentBusy && !context.handoffWaiting && !context.pausesAgent) return { ok: false, code: 'agent_busy' };
    const previous = this.holderId && this.holderId !== viewerId ? this.holderId : null;
    this.holderId = viewerId;
    return { ok: true, previous };
  }

  /** Gives control back; true when this viewer was the holder. */
  cede(viewerId: string): boolean {
    if (this.holderId !== viewerId) return false;
    this.holderId = null;
    return true;
  }

  /** Same as cede, for a viewer that disconnected or switched tabs. */
  release(viewerId: string): boolean {
    return this.cede(viewerId);
  }

  /** Whether this viewer's input may reach the page right now. */
  canInput(viewerId: string, context: TakeContext): boolean {
    if (this.holderId !== viewerId) return false;
    return !context.agentBusy || context.handoffWaiting || Boolean(context.pausesAgent);
  }

  state(agentBusy: boolean): ControlState {
    if (this.holderId) return { holder: 'user', by: this.holderId };
    return agentBusy ? { holder: 'agent', by: null } : { holder: 'none', by: null };
  }
}
