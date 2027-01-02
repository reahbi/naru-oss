import type { LLMProvider, NormalizedMessage } from '@/shared/types.js';

import type { TurnContext, TurnFeature } from '../naru-turn.types.js';

import { canonicalToolName } from './tool-names.js';

type SideViewModule = typeof import('@/modules/side-view/index.js');
type Tracker = ReturnType<SideViewModule['createSideViewMessageTracker']>;

/**
 * naru-turn (provider-parity step 4): the side view follows the Aside tabs a Codex
 * or Gemini turn opens — the tracker Claude's hooks use, fed from the live
 * messages. Without a blocking hook a call cannot wait for a person holding a
 * tab, so it is followed, not held back (naru Chrome calls go through the naru
 * bridge, which does wait). A command's running output repeats its result row;
 * only the result after the call stopped running ends it.
 */
export function createSideViewFeature(providers: Iterable<LLMProvider>, load: () => Promise<SideViewModule> = () => import('@/modules/side-view/index.js')) {
  const trackers = new WeakMap<TurnContext, { tracker: Tracker; running: Map<string, boolean> }>();
  const feature: TurnFeature = {
    id: 'sideView',
    providers: new Set(providers),
    async prepare(ctx) {
      const { createSideViewMessageTracker } = await load();
      trackers.set(ctx, { tracker: createSideViewMessageTracker(ctx.appSessionId, ctx.cwd), running: new Map() });
    },
    onTurnStart(ctx, turn) {
      if (turn.index > 0) trackers.get(ctx)?.tracker.newTurn();
    },
    onMessage(ctx, _turn, message: NormalizedMessage) {
      const entry = trackers.get(ctx);
      const toolId = typeof message.toolId === 'string' ? message.toolId : null;
      if (!entry || !toolId) return;
      if (message.kind === 'tool_use') {
        const canonical = canonicalToolName(message.toolName);
        // Aside MCP calls already went through naru's hold-waiting gate proxy (before/after).
        if (ctx.asideGated && canonical.startsWith('mcp__aside__')) return;
        entry.running.set(toolId, (message as { status?: unknown }).status === 'in_progress');
        entry.tracker.onToolUse(toolId, canonical, message.toolInput);
      } else if (message.kind === 'tool_result' && entry.running.get(toolId) !== true) {
        entry.running.delete(toolId);
        void entry.tracker.onToolResult(toolId, message.toolResult ?? message.content);
      }
    },
    onTurnSettled(ctx) {
      trackers.get(ctx)?.tracker.turnEnd?.();
    },
    onRunEnd(ctx) {
      trackers.get(ctx)?.tracker.turnEnd?.();
    },
  };
  return feature;
}
