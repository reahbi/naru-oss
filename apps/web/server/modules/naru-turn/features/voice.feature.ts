import type { LLMProvider, NormalizedMessage } from '@/shared/types.js';

import type { TurnContext, TurnFeature } from '../naru-turn.types.js';

import { canonicalToolName } from './tool-names.js';

type VoiceModule = typeof import('@/modules/voice-reply/index.js');
type VoiceTurn = ReturnType<VoiceModule['startVoiceTurn']>;

/**
 * naru-turn (provider-parity step 4): a voice turn for Codex and Gemini — the same
 * voice-reply module Claude uses. Without `speak` it speaks a summary of the
 * answer at the turn's end; `speak` itself reaches these AIs through the kit
 * (`extraFor`), where its handler keeps the script.
 *
 * The voice module reads Claude's raw messages, so the live messages are fed to
 * it in that shape: answer text, and tool calls (which end the progress notes).
 * Deltas (Gemini) are gathered and handed over as one text at the next tool call
 * or the turn's end; a full `text` replaces the deltas before it.
 */
export function createVoiceFeature(providers: Iterable<LLMProvider>, load: () => Promise<VoiceModule> = () => import('@/modules/voice-reply/index.js')) {
  const voices = new WeakMap<TurnContext, { voice: VoiceTurn; deltas: string }>();
  const feed = (entry: { voice: VoiceTurn; deltas: string }, block: Record<string, unknown>) => {
    entry.voice.onMessage({ type: 'assistant', message: { content: [block] } });
  };
  const flush = (entry: { voice: VoiceTurn; deltas: string }) => {
    if (entry.deltas.trim()) feed(entry, { type: 'text', text: entry.deltas });
    entry.deltas = '';
  };
  const feature: TurnFeature & { extraFor(ctx: TurnContext): ReturnType<VoiceTurn['extra']> | null } = {
    id: 'voice',
    providers: new Set(providers),
    async prepare(ctx, turn) {
      const { startVoiceTurn, voiceReply } = await load();
      const voice = startVoiceTurn({
        enabled: turn.voice,
        sessionId: ctx.appSessionId,
        userId: ctx.userId,
        service: voiceReply,
        prompt: turn.prompt,
        outstanding: () => false,
        log: (line: string) => console.log(line),
      });
      voices.set(ctx, { voice, deltas: '' });
    },
    onTurnStart(ctx, turn) {
      if (turn.index > 0) voices.get(ctx)?.voice.rearm(turn.voice);
    },
    onMessage(ctx, _turn, message: NormalizedMessage) {
      const entry = voices.get(ctx);
      if (!entry || message.role === 'user') return;
      if (message.kind === 'stream_delta' && typeof message.content === 'string') {
        entry.deltas += message.content;
      } else if (message.kind === 'text' && typeof message.content === 'string') {
        entry.deltas = '';
        feed(entry, { type: 'text', text: message.content });
      } else if (message.kind === 'tool_use') {
        flush(entry);
        feed(entry, { type: 'tool_use', name: canonicalToolName(message.toolName), input: message.toolInput });
      }
    },
    onTurnSettled(ctx, _turn, info) {
      const entry = voices.get(ctx);
      if (!entry) return;
      flush(entry);
      entry.voice.onResult(info.outcome !== 'done' || Boolean(info.limit));
    },
    onRunEnd(ctx, info) {
      voices.get(ctx)?.voice.onEnd(info.aborted);
      voices.delete(ctx);
    },
    /** `speak` and, on a voice turn, its instructions — for the kit. */
    extraFor(ctx) {
      return voices.get(ctx)?.voice.extra() ?? null;
    },
  };
  return feature;
}
