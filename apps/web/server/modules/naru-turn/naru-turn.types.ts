import type {
  AnyRecord,
  LLMProvider,
  NaruTurnFeatureId,
  NaruTurnLimit,
  NaruTurnOutcome,
  NormalizedMessage,
} from '@/shared/types.js';

/** Run options a resumed or recovered turn carries over (the same keys every runtime records). */
export const CARRIED_RUN_OPTION_KEYS = [
  'permissionMode',
  'toolsSettings',
  'model',
  'effort',
  'naruAuto',
  'naruAutoAttempt',
  'accountId',
  'naruTargetAccountId',
  'naruTargetAccountAlias',
  // naru (2026-12-10, scheduled-messages/schedule-models.ts): a schedule's model for this run only, and the
  // schedule a turn came from — so a resume after the limit keeps both and can hand over to the 2nd model.
  'naruRunModelOnly',
  'naruSchedule',
] as const;

/** What every feature piece knows about the run (docs/specs/naru-turn.md §3.4). */
export type TurnContext = {
  provider: LLMProvider;
  /** The app session id — fixed from the start (dispatchRun and agent.routes always pass it). */
  appSessionId: string;
  userId: number | null;
  cwd: string | null;
  /** The session's project is registered: the secretary hears about its turns. */
  projectRegistered: boolean;
  /** True when Aside MCP tool calls for this run pass through naru's hold-waiting gate proxy. */
  asideGated?: boolean;
  runOptions: AnyRecord;
};

/** One turn inside a run (a run is one turn for every runtime but Claude's held process). */
export type TurnState = {
  index: number;
  kind: 'run' | 'held' | 'steer';
  prompt: string | null;
  voice: boolean;
  startedAt: number;
  /** The assistant's text so far, by the rule in turn-text.ts. */
  text(): string;
  aborted: boolean;
  settled: boolean;
};

export type TurnSettledInfo = { outcome: NaruTurnOutcome; limit: NaruTurnLimit | null; pending: boolean };

/** One feature piece (docs/specs/naru-turn.md §3.5). Every hook is optional and may fail without stopping the turn. */
export interface TurnFeature {
  id: NaruTurnFeatureId;
  /** The runtimes this piece handles. Widening a feature is adding a runtime here. */
  providers: ReadonlySet<LLMProvider>;
  /** Before the run's first turn starts (and before the kit is built): load what the piece needs. */
  prepare?(ctx: TurnContext, turn: TurnState): Promise<void>;
  onTurnStart?(ctx: TurnContext, turn: TurnState): void;
  onMessage?(ctx: TurnContext, turn: TurnState, message: NormalizedMessage): void;
  onTurnSettled?(ctx: TurnContext, turn: TurnState, info: TurnSettledInfo): void | Promise<void>;
  onRunEnd?(ctx: TurnContext, info: { aborted: boolean; error: string | null }): void | Promise<void>;
}
