import { isRegisteredProjectPath } from '@/modules/board/board.instance.js';
import type {
  AnyRecord,
  LLMProvider,
  NaruTurnFeatureId,
  NaruTurnLimit,
  NaruTurnOutcome,
  NaruKitBag,
  NaruTurnSignals,
  NormalizedMessage,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
} from '@/shared/types.js';
import { normalizeProjectPath } from '@/shared/utils.js';

import { createInflightFeature } from './features/inflight.feature.js';
import { createLimitResumeFeature } from './features/limit-resume.feature.js';
import { createSettledFeature } from './features/settled.feature.js';
import { createSideViewFeature } from './features/side-view.feature.js';
import { createMemoryFeature } from '@/modules/memory/memory.feature.js';
import { createVoiceFeature } from './features/voice.feature.js';
import { CARRIED_RUN_OPTION_KEYS, type TurnContext, type TurnFeature, type TurnState } from './naru-turn.types.js';
import { createTurnText } from './turn-text.js';

/**
 * naru (docs/specs/naru-turn.md): the turn skeleton.
 *
 * Every conversation run passes `provider-runtime.service.run`; the skeleton
 * wraps it so naru's features are written once instead of inside each runtime.
 * A runtime sends normalized messages as before (the skeleton reads them through
 * a writer proxy) and, when it knows something the messages do not show, calls
 * `context.turn.settled` / `started`. A runtime whose run is one turn needs
 * neither: the skeleton ends the turn from the run's result.
 *
 * A feature piece names the runtimes it handles. When no piece handles a
 * runtime (Claude, until docs/specs/naru-turn.md T5), the run goes straight to
 * the runtime with nothing wrapped.
 */

const NOOP_SIGNALS: NaruTurnSignals = {
  started: () => ({ preface: null }),
  settled: () => {},
};
const HANDLES_NOTHING = { handles: () => false };

type RunState = {
  ctx: TurnContext;
  turn: TurnState & { textSink: ReturnType<typeof createTurnText> };
  lastComplete: NormalizedMessage | null;
};

export type NaruTurnRunInput<T> = {
  provider: LLMProvider;
  command: string;
  options: AnyRecord;
  writer: ProviderRuntimeWriter;
  context: ProviderRuntimeContext;
  invoke: (writer: ProviderRuntimeWriter, context: ProviderRuntimeContext) => Promise<T>;
};

/** Builds the naru kit for a run and closes it when the run ends (docs/specs/naru-turn.md §6). */
export type NaruTurnKit = {
  providers: ReadonlySet<LLMProvider>;
  open(input: { ctx: TurnContext; writer: ProviderRuntimeWriter; options: AnyRecord }): Promise<{ bag: NaruKitBag; close(): void } | null>;
};

/**
 * The text that goes in front of this turn's prompt (docs/specs/naru-turn.md §4.6):
 * notes other conversations left while this one rested. `delivered` runs once the
 * turn got going (its first message), so a run that fails at once keeps them.
 */
export type NaruTurnPreface = {
  providers: ReadonlySet<LLMProvider>;
  take(ctx: TurnContext): Promise<{ text: string; delivered(): void } | null>;
};

export type NaruTurnRunnerDependencies = {
  features: TurnFeature[];
  kit?: NaruTurnKit;
  preface?: NaruTurnPreface;
  isRegistered?: (projectPath: string | null) => boolean;
  now?: () => number;
};

const warn = (what: string, error: unknown) => console.warn(`[naru-turn] ${what} failed:`, (error as Error)?.message || error);

function readUserId(writer: ProviderRuntimeWriter): number | null {
  const value = Number(writer?.userId);
  return Number.isInteger(value) ? value : null;
}

function readCarriedOptions(options: AnyRecord): AnyRecord {
  const carried: AnyRecord = {};
  for (const key of CARRIED_RUN_OPTION_KEYS) {
    if (options[key] !== undefined) carried[key] = options[key];
  }
  return carried;
}

function parseMessage(data: unknown): NormalizedMessage | null {
  if (data && typeof data === 'object') return data as NormalizedMessage;
  if (typeof data === 'string') {
    try {
      const parsed: unknown = JSON.parse(data);
      return parsed && typeof parsed === 'object' ? parsed as NormalizedMessage : null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * The writer the runtime gets: `send` is read by the feature pieces first;
 * everything else (`setSessionId`, `userId`, `isWebSocketWriter`,
 * `updateWebSocket`, …) is the original writer's, so a runtime cannot tell.
 */
function proxyWriter(writer: ProviderRuntimeWriter, onSend: (message: NormalizedMessage) => void): ProviderRuntimeWriter {
  return new Proxy(writer, {
    get(target, property) {
      if (property === 'send') {
        return (data: unknown) => {
          const message = parseMessage(data);
          if (message) {
            try {
              onSend(message);
            } catch (error) {
              warn('message hook', error);
            }
          }
          return target.send(data);
        };
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}

/** How a turn the runtime did not end itself ended, read from the run's result. */
function outcomeFromRun(turn: TurnState, error: unknown, lastComplete: NormalizedMessage | null): NaruTurnOutcome {
  if (turn.aborted) return 'aborted';
  if (error) return 'failed';
  if (!lastComplete) return 'failed';
  if ((lastComplete as { aborted?: boolean }).aborted) return 'aborted';
  const exitCode = (lastComplete as { exitCode?: number | null }).exitCode;
  return exitCode === 0 || exitCode === undefined || exitCode === null ? 'done' : 'failed';
}

export function createNaruTurnRunner(dependencies: NaruTurnRunnerDependencies) {
  const isRegistered = dependencies.isRegistered ?? ((projectPath: string | null) => isRegisteredProjectPath(projectPath));
  const now = dependencies.now ?? Date.now;
  const openRuns = new Map<string, RunState>();
  // Set while the server stops: no turn end is recorded from then on.
  let frozen = false;

  const featuresFor = (provider: LLMProvider) => dependencies.features.filter((feature) => feature.providers.has(provider));

  return {
    /**
     * Marks the session's open turn as stopped by the user. The chat service
     * writes the aborted `complete` straight to the run's writer, so the
     * skeleton never sees it; this mark is how it knows.
     */
    markAborted(sessionId: string): void {
      const state = openRuns.get(sessionId);
      if (state && !state.turn.settled) state.turn.aborted = true;
    },

    /**
     * The server is stopping: runs the runtimes are about to kill must not
     * clear their in-flight records or report a failure — they resume with
     * "이어서" after the restart.
     */
    freeze(): void {
      frozen = true;
    },

    /** Test helper: runs still open. */
    openSessionIds(): string[] {
      return [...openRuns.keys()];
    },

    async run<T>(input: NaruTurnRunInput<T>): Promise<T> {
      const { provider, command, options, writer, context, invoke } = input;
      const features = featuresFor(provider);
      const appSessionId = typeof options?.sessionId === 'string' ? options.sessionId : null;
      const kit = dependencies.kit?.providers.has(provider) ? dependencies.kit : null;
      const prefaceSource = dependencies.preface?.providers.has(provider) ? dependencies.preface : null;
      if (options?.naruPurpose !== 'chat' || !appSessionId || (features.length === 0 && !kit && !prefaceSource)) {
        return invoke(writer, { ...context, turn: NOOP_SIGNALS, naru: HANDLES_NOTHING });
      }

      const cwd = typeof options.cwd === 'string' ? options.cwd : (typeof options.projectPath === 'string' ? options.projectPath : null);
      let projectRegistered = false;
      try {
        projectRegistered = isRegistered(cwd ? normalizeProjectPath(cwd) : null);
      } catch (error) {
        warn('project lookup', error);
      }
      const ctx: TurnContext = {
        provider,
        appSessionId,
        userId: readUserId(writer),
        cwd,
        projectRegistered,
        runOptions: readCarriedOptions(options),
      };
      const newTurn = (index: number, kind: TurnState['kind'], prompt: string | null, voice: boolean) => {
        const textSink = createTurnText();
        return { index, kind, prompt, voice, startedAt: now(), text: () => textSink.text(), aborted: false, settled: false, textSink };
      };
      const state: RunState = {
        ctx,
        turn: newTurn(0, 'run', command, options.naruVoiceTurn === true),
        lastComplete: null,
      };
      openRuns.set(appSessionId, state);

      // Feature hooks run in order, one settle after another, never in parallel.
      // A turn start waits for the previous turn's settle hooks when they are
      // still running, and runs at once otherwise (before the turn's messages).
      let chain: Promise<void> = Promise.resolve();
      let settlesRunning = 0;
      const each = (what: string, call: (feature: TurnFeature) => void) => {
        for (const feature of features) {
          try {
            call(feature);
          } catch (error) {
            warn(`${feature.id} ${what}`, error);
          }
        }
      };
      const settle = (turn: RunState['turn'], outcome: NaruTurnOutcome, limit: NaruTurnLimit | null, pending: boolean) => {
        if (turn.settled || frozen) return;
        turn.settled = true;
        const info = { outcome: turn.aborted && outcome !== 'silent' ? 'aborted' as const : outcome, limit: limit?.stopped ? limit : null, pending };
        settlesRunning += 1;
        console.log(`[naru-turn] ${provider} turn ended`, {
          sessionId: appSessionId, turn: turn.index, outcome: info.outcome, limit: Boolean(info.limit), registered: ctx.projectRegistered,
        });
        chain = chain.then(async () => {
          for (const feature of features) {
            try {
              await feature.onTurnSettled?.(ctx, turn, info);
            } catch (error) {
              warn(`${feature.id} settle`, error);
            }
          }
        }).finally(() => { settlesRunning -= 1; });
      };
      const startTurn = (turn: RunState['turn']) => {
        const start = () => each('turn start', (feature) => feature.onTurnStart?.(ctx, turn));
        if (settlesRunning === 0) start();
        else chain = chain.then(start);
      };

      const signals: NaruTurnSignals = {
        started(info) {
          const previous = state.turn;
          state.turn = newTurn(previous.index + 1, info.kind, info.prompt, info.voice);
          startTurn(state.turn);
          return { preface: null };
        },
        settled(info) {
          settle(state.turn, info.outcome, info.limit ?? null, info.pending === true);
        },
      };
      const handled = new Set(features.map((feature) => feature.id));
      let preface: { text: string; delivered(): void } | null = null;
      const proxied = proxyWriter(writer, (message) => {
        // A held process (Claude) runs another turn after one ended — a background
        // task reporting back: its first answer row opens that turn (the card turn's rule).
        if (state.turn.settled && !frozen && message.role !== 'user'
          && (message.kind === 'text' || message.kind === 'stream_delta' || message.kind === 'tool_use' || message.kind === 'thinking')) {
          const previous = state.turn;
          state.turn = newTurn(previous.index + 1, 'held', null, false);
          startTurn(state.turn);
        }
        if (preface) {
          const done = preface;
          preface = null;
          try {
            done.delivered();
          } catch (deliveredError) {
            warn('preface delivered', deliveredError);
          }
        }
        if (message.kind === 'complete') state.lastComplete = message;
        state.turn.textSink.push(message);
        each('message', (feature) => feature.onMessage?.(ctx, state.turn, message));
      });

      for (const feature of features) {
        try {
          await feature.prepare?.(ctx, state.turn);
        } catch (prepareError) {
          warn(`${feature.id} prepare`, prepareError);
        }
      }
      startTurn(state.turn);
      let error: unknown = null;
      let openedKit: { bag: NaruKitBag; close(): void } | null = null;
      try {
        if (kit) {
          try {
            openedKit = await kit.open({ ctx, writer: proxied, options });
          } catch (kitError) {
            warn('kit', kitError);
          }
        }
        if (prefaceSource) {
          try {
            preface = await prefaceSource.take(ctx);
          } catch (prefaceError) {
            warn('preface', prefaceError);
          }
        }
        const prefaceText = preface?.text ?? null;
        return await invoke(proxied, {
          ...context,
          turn: signals,
          naru: {
            handles: (id: NaruTurnFeatureId) => handled.has(id) || (id === 'kit' && Boolean(openedKit)) || (id === 'preface' && Boolean(prefaceSource)),
            kit: openedKit?.bag ?? null,
            preface: prefaceText,
            declinePreface: () => {
              preface = null;
            },
          },
        });
      } catch (caught) {
        error = caught;
        throw caught;
      } finally {
        // A runtime whose run is one turn leaves the ending to the skeleton.
        settle(state.turn, outcomeFromRun(state.turn, error, state.lastComplete), null, false);
        await chain;
        const aborted = state.turn.aborted;
        const errorText = error ? ((error as Error)?.message || String(error)) : null;
        // While the server stops, the run's end is not recorded (see freeze).
        for (const feature of frozen ? [] : features) {
          try {
            await feature.onRunEnd?.(ctx, { aborted, error: errorText });
          } catch (hookError) {
            warn(`${feature.id} run end`, hookError);
          }
        }
        try {
          openedKit?.close();
        } catch (closeError) {
          warn('kit close', closeError);
        }
        if (openRuns.get(appSessionId) === state) openRuns.delete(appSessionId);
      }
    },
  };
}

/**
 * The pieces and the runtimes they handle (docs/specs/naru-turn.md §4, T2).
 * Claude joins each list one piece at a time in T5, when its own copy is removed.
 */
const SKELETON_PROVIDERS: LLMProvider[] = ['codex', 'gemini'];
/** T5: the pieces Claude has moved onto, one at a time (its own copy removed in the same change). */
const WITH_CLAUDE: LLMProvider[] = [...SKELETON_PROVIDERS, 'claude'];

/**
 * The kit for Codex and Gemini: naru's tools behind a per-run token on the
 * naru-mcp bridge, and the instructions. Loaded lazily — the tool modules
 * reach back into the providers that load this one.
 */
const KIT_PROVIDERS: LLMProvider[] = ['codex', 'gemini'];
// The voice turn lives in a feature piece; its `speak` tool joins the kit.
const voiceFeature = createVoiceFeature(['codex', 'gemini']);
const naruKit: NaruTurnKit = {
  providers: new Set(KIT_PROVIDERS),
  async open({ ctx, writer, options }) {
    const [{ buildNaruKit, naruKitBridge }, { resolveAgySendFileCommand }] = await Promise.all([
      import('@/modules/naru-kit/index.js'),
      import('@/modules/providers/list/gemini/gemini-send-file-mcp.js'),
    ]);
    const command = resolveAgySendFileCommand();
    if (!command) return null;
    const voiceExtra = voiceFeature.extraFor(ctx);
    // Aside: wrap `aside mcp` with naru's hold-waiting gate proxy when available so Codex & Gemini
    // pause while a person holds one of this conversation's Aside tabs (matching Claude's PreToolUse hook).
    const [{ asideCliPath }, { resolveAsideMcpProxyCommand }] = await Promise.all([
      import('@/modules/browser-live/aside-cli.js'),
      import('@/modules/browser-live/aside-mcp-proxy.js'),
    ]);
    const asidePath = asideCliPath();
    const asideProxy = asidePath ? resolveAsideMcpProxyCommand() : null;
    const kit = await buildNaruKit({
      provider: ctx.provider,
      cwd: ctx.cwd,
      appSessionId: () => ctx.appSessionId,
      userId: ctx.userId,
      runOptions: ctx.runOptions,
      aside: Boolean(asidePath),
      extraTools: voiceExtra?.tools ?? [],
      extraToolNames: voiceExtra?.toolNames ?? [],
      // Voice turn instructions are per-turn (not persisted into the session's
      // system prompt) and travel in `notesPreface` so keyboard turns never
      // inherit an earlier turn's [voice mode] block and prompt caches stay intact.
      extraInstructions: [],
    });
    const effectivePermissionMode = typeof options.permissionMode === 'string' ? options.permissionMode : 'default';
    const token = naruKitBridge.open({
      provider: ctx.provider,
      appSessionId: ctx.appSessionId,
      cwd: ctx.cwd,
      tools: kit.tools,
      autoAllowNames: kit.autoAllowNames,
      alwaysAskNames: kit.alwaysAskNames,
      isAutoAllowedCall: kit.isAutoAllowedCall,
      writer,
      permissionMode: effectivePermissionMode,
      // Plan mode must remain read-only even when the global skip-permissions switch is on.
      skipPermissions: effectivePermissionMode !== 'plan'
        && Boolean((options.toolsSettings as { skipPermissions?: boolean } | undefined)?.skipPermissions),
    });
    const port = process.env.SERVER_PORT || process.env.PORT || '3001';
    const bridgeUrl = `http://127.0.0.1:${port}/api/naru-mcp`;
    const asideBag = asidePath
      ? (asideProxy
        ? {
          command: asideProxy.command,
          args: asideProxy.args,
          env: {
            NARU_ASIDE_BIN: asidePath,
            NARU_ASIDE_ARGS: JSON.stringify(['mcp']),
            NARU_MCP_URL: bridgeUrl,
            NARU_MCP_TOKEN: token,
          },
          gated: true,
        }
        : { command: asidePath, args: ['mcp'] })
      : null;
    ctx.asideGated = Boolean(asideBag?.gated);
    return {
      bag: {
        instructions: kit.instructions.join('\n\n'),
        bridge: {
          command: command.command,
          args: command.args,
          env: { NARU_MCP_URL: bridgeUrl, NARU_MCP_TOKEN: token },
        },
        aside: asideBag,
      },
      close: () => naruKitBridge.close(token),
    };
  },
};

/** Notes that arrived while a Codex or Gemini conversation rested, memory changes, and pending cross-provider handoff context (Claude gets these from its UserPromptSubmit hooks). */
const notesPreface: NaruTurnPreface = {
  providers: new Set(KIT_PROVIDERS),
  async take(ctx) {
    const [{ peerNotesDb }, { renderNotes }, { takeMemoryChanges }, { sessionHandoffService }, { currentTurnPrompt }] = await Promise.all([
      import('@/modules/database/index.js'),
      import('@/modules/peer-notes/peer-notes.service.js'),
      import('@/modules/memory/memory.hooks.js'),
      import('@/modules/providers/services/session-handoff.service.js'),
      import('@/modules/memory/memory.turns.js'),
    ]);
    const notes = peerNotesDb.pendingFor(ctx.appSessionId);
    // naru (docs/specs/memory.md §4.2): memories another conversation saved or forgot since this one began.
    // v2: plus the searched memories that match this turn's user message (memory feature noted it at turn start).
    const memory = takeMemoryChanges(ctx.appSessionId, currentTurnPrompt(ctx.appSessionId));
    // naru (cross-provider session handoff): context carried from another AI on the first turn.
    const handoff = await sessionHandoffService.awaitPendingHandoff(ctx.appSessionId);
    // Per-turn voice instructions live in the turn preface rather than the
    // session's persistent system prompt (avoids leaking [voice mode] onto later
    // keyboard turns and avoids duplicating systemPrompt.append on agy resume).
    const voiceInstructions = voiceFeature.extraFor(ctx)?.instructions ?? [];
    if (!notes.length && !memory && !handoff && !voiceInstructions.length) return null;
    return {
      text: [
        handoff?.text ?? null,
        notes.length ? renderNotes(notes) : null,
        memory?.text ?? null,
        ...voiceInstructions,
      ].filter(Boolean).join('\n\n'),
      delivered: () => {
        if (notes.length) peerNotesDb.markDelivered(notes.map((note) => note.id));
        memory?.delivered();
        handoff?.delivered();
      },
    };
  },
};

export const naruTurns = createNaruTurnRunner({
  kit: naruKit,
  preface: notesPreface,
  // Order matters on settle: limit resume, then the secretary's report, then
  // the in-flight record (Claude's order).
  features: [
    createLimitResumeFeature(WITH_CLAUDE),
    voiceFeature,
    createSettledFeature(WITH_CLAUDE),
    createInflightFeature(WITH_CLAUDE),
    createSideViewFeature(SKELETON_PROVIDERS),
    // naru (docs/specs/memory.md §4.3): the user's message and outside reads, for the memory tools.
    createMemoryFeature(WITH_CLAUDE),
  ],
});
