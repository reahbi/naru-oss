import { randomUUID } from 'node:crypto';

import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

import { resolveUserLanguage } from '@/modules/user/user-language.js';
import { SPEAK_TOOL, voiceInstructions, voiceReportLength, wantsFull, type VoiceLength, type VoiceReplyService } from './voice-reply.service.js';

/**
 * One turn's voice wiring (claude-runtime): when the message came in by voice,
 * adds the `speak` tool and its instructions, watches whether Claude used it,
 * and at the end speaks a summary of the answer if it did not.
 *
 * naru (2026-11-18): one voice message is spoken once. The CLI keeps the process
 * open for background work and runs each `<task-notification>` as a turn of its
 * own; those turns did not come in by voice, so the first `result` closes the
 * voice turn (only `rearm(true)` — a new voice message — opens it again). Before,
 * every agent finishing spoke the whole session's text again from the top
 * (measured 2026-11-17: one voice message, seven spoken summaries, 1.1 → 4.7 MB).
 *
 * naru (voice-reply-short): the script's length follows the setting (`current` — the instructions
 * as they were, word for word — or `short`, two or three sentences). A turn that asks for the
 * whole thing (“자세히 · 다 읽어 줘 · 다시 말해 줘”, the phone's “이 답 들어보기” too) gets the
 * current length whatever the setting.
 *
 * naru (voice-final, decided 2026-11-25): **the audio is made once, when the work has completely finished.** Before, it started
 * being made the moment `speak` was called: a turn stopped after that was still made to the end, two calls made two, and it was
 * made from the answer of that moment even while work was still running behind it (background agents and commands). Now `speak`
 * only holds the script (the last one wins, there is one id), and the audio is made when the turn ends normally **and nothing is
 * running behind it**. If work remains, the turns in which that work reports back are waited for: a script given again in such a
 * turn is used, else a summary of the last turn's answer text, else the held script. On failure or a stop nothing is made. If the
 * person sends a new message while it waits (`rearm`), what was held is dropped; that message takes over.
 */
/** Tools called after the screen answer that do not break the text before them (voice-text-first). */
const QUIET_TOOLS = new Set(['mcp__naru__send_file']);

export function startVoiceTurn(input: {
  enabled: boolean;
  sessionId: string | null | undefined;
  userId: number | string | null;
  service: VoiceReplyService | null;
  /** The user's message (to hear “자세히”). */
  prompt?: string | null;
  /** The setting; defaults to the one index.ts wired (secretary settings). */
  length?: () => VoiceLength;
  /** voice-final: whether this session still has work running behind it (the runtime's background-work tracking). Unknown counts as none. */
  outstanding?: () => boolean;
  /** Optional explicit UI locale for this voice turn (defaults to user's saved language). */
  language?: string;
  newId?: () => string;
  log?: (line: string) => void;
}) {
  let active = Boolean(input.enabled && input.sessionId && input.service);
  const length: VoiceLength = wantsFull(input.prompt) ? 'current' : (input.length ?? voiceReportLength)() === 'short' ? 'short' : 'current';
  const newId = input.newId ?? randomUUID;
  const log = input.log ?? (() => {});
  const outstanding = () => {
    try {
      return input.outstanding?.() === true;
    } catch {
      return false;
    }
  };
  // Text since the last tool call: the final answer, not the progress notes
  // written between tool calls (the summary covers the reply, never the work log).
  let answer = '';
  let earlier = '';
  /** Whether `speak` was called in this turn. */
  let spokeThisTurn = false;
  /**
   * voice-text-first: the text written just before `speak` was called (quiet tools such as send_file are skipped). This decides whether the screen
   * has an answer.
   * When onMessage sees the speak call first it is captured there; when it has not yet, `screen` (the text written so far) is used.
   */
  let screen = '';
  let screenAtSpeak: string | null = null;
  /** The held script (the last one); one id per voice turn. */
  let held: { speechId: string; script: string } | null = null;
  /** The voice turn has ended and work running behind it is being waited for. */
  let waiting = false;

  const resetTurn = () => {
    answer = '';
    earlier = '';
    spokeThisTurn = false;
    screen = '';
    screenAtSpeak = null;
  };
  const close = () => {
    active = false;
    waiting = false;
    held = null;
    resetTurn();
  };
  const sessionId = () => input.sessionId as string;

  /** Makes it now: a script given again > a summary of the last turn's answer > the held script. null when there is nothing to make. */
  const lang = input.language ?? resolveUserLanguage(typeof input.userId === 'number' ? input.userId : null);
  const make = (reply: string) => {
    const keep = held;
    const fresh = spokeThisTurn;
    const wasWaiting = waiting;
    close();
    if (keep && (fresh || !wasWaiting || !reply)) {
      return input.service!.speak({ sessionId: sessionId(), userId: input.userId, script: keep.script, source: 'claude', speechId: keep.speechId, language: lang });
    }
    // A script was handed over but nothing is held: it is not replaced with a fallback summary (as before).
    if (fresh && !keep) return null;
    if (!reply) return null;
    const script = input.service!.summaryScript(reply);
    if (!script.trim()) return null;
    return input.service!.speak({ sessionId: sessionId(), userId: input.userId, script, source: 'summary', language: lang, ...(keep ? { speechId: keep.speechId } : {}) });
  };

  return {
    get active() {
      return active;
    },
    /** voice-final: the voice turn has ended and it is waiting for the work behind it to finish. */
    get waiting() {
      return waiting;
    },
    /** The script length this process was told to write. */
    get length() {
      return length;
    },
    extra() {
      // voice-text-first (2026-11-29): `speak` is always attached, also outside a voice turn. After an earlier voice answer in the conversation,
      // Claude followed that pattern on a turn sent by keyboard too: it handed over only a script and wrote no text answer. Without the tool
      // it got only a "No such tool" error, took what it had written in the script as answered, and the screen stayed empty (ten times,
      // 11-24 to 11-29). Now the tool answers on the spot with "write it all as text". Whether it is a voice turn is checked at call time
      // (`active`: a keyboard message to the same process turns it off with `rearm(false)`). The instructions are attached to voice turns only.
      const speak = tool(
        'speak',
        'Voice turns only — when this message came in by voice (the system prompt has [voice mode] or [음성 모드] for it): give the user the spoken version of the answer you already wrote on screen (a natural narration script for TTS in the same language as your reply). Call once, at the end. A typed message gets no voice: answer it in text and do not call this.',
        { script: z.string().min(1).describe('The narration, written for the ear') },
        async (args) => {
          const before = (screenAtSpeak ?? screen).trim();
          screenAtSpeak = null;
          // No screen answer: there is only a script and no text, or just a one-line progress note before it.
          const noScreen = before.length < Math.min(40, args.script.length / 5);
          // A later turn of the same process that did not come in by voice (see `rearm`), or a process that started on a typed message.
          if (!active) {
            const next = noScreen
              ? 'This message was typed, not spoken, so no voice is made and this narration is discarded. Your answer is not on screen yet: write the full answer as text now, as you normally would, then end the turn. Do not mention voice.'
              : 'This message was typed, not spoken, so no voice is made. Your text answer above stands — end the turn without mentioning voice.';
            return { content: [{ type: 'text', text: JSON.stringify({ queued: false, reason: 'not a voice turn', next }) }] };
          }
          // voice-final: it is only held. Calling again changes just the script (the id stays; there is one audio).
          const speechId = held?.speechId ?? newId();
          held = { speechId, script: args.script };
          spokeThisTurn = true;
          const busy = outstanding();
          input.service?.markQueued?.(speechId, busy ? 'waiting' : 'pending');
          // voice-text-first: the user reads the text first and hears the audio after it. A script that came without text makes Claude write the text
          // now (the script is held).
          const next = noScreen
            ? 'Narration kept. Your answer is not on screen yet — the user reads the text first and hears the voice after it. Write the full screen answer now, as you normally would (do not call speak again unless the narration changes), then end the turn.'
            : busy
              ? 'Background work is still running, so the voice is made once, when all of it has finished. When that work reports back and you write the final answer, call speak again with the final narration (it replaces this one). Now write one short line and end the turn.'
              : lang === 'ko'
                ? 'Write one short line (e.g. "음성으로도 정리해 드렸어요.") and end the turn. Do not restate your reply.'
                : 'Write one short line (e.g. "I\'ve also summarized this in voice.") and end the turn. Do not restate your reply.';
          // naru: a recap written after this call lands below the reply as its own
          // message (seen in English, 2026-11-01) — say so at the moment it happens.
          return { content: [{ type: 'text', text: JSON.stringify({ queued: true, speechId, ...(busy && !noScreen ? { waitingForBackgroundWork: true } : {}), ...(noScreen ? { screenAnswerMissing: true } : {}), next }) }] };
        },
        // naru (2026-11-18): never deferred behind tool search. Deferred, Claude
        // had to load it first and in long turns skipped it, so the fallback was
        // spoken instead (11-17: 7 of 9 voice replies, 11-18: 3 of 3).
        { alwaysLoad: true },
      );
      return { tools: [speak], toolNames: [SPEAK_TOOL], instructions: active ? [voiceInstructions(length, lang)] : [] };
    },
    onMessage(message: Record<string, any>) {
      if (message?.type !== 'assistant' || message.parent_tool_use_id) return;
      for (const block of Array.isArray(message.message?.content) ? message.message.content : []) {
        if (block?.type === 'text' && typeof block.text === 'string') {
          screen += `${block.text}\n`;
          if (active) answer += `${block.text}\n`;
        }
        if (block?.type === 'tool_use') {
          // voice-text-first: screen text is counted on keyboard turns too (speak looks at it when it chooses "write it all as text"). A quiet tool
          // does not break the text.
          if (block.name === SPEAK_TOOL) screenAtSpeak = screen;
          else if (!QUIET_TOOLS.has(block.name)) screen = '';
          if (!active) continue;
          // A script was handed over: even if the tool did not receive it (a late turn, a cut connection) it is not replaced with a fallback summary.
          if (block.name === SPEAK_TOOL) spokeThisTurn = true;
          if (answer.trim()) earlier = answer;
          answer = '';
        }
      }
    },
    /**
     * naru: a new turn in the same process (a message sent while background
     * work held it open) — voice or not by that message. The `speak` tool only
     * exists when the process started on a voice turn; without it the summary
     * below still speaks the answer.
     *
     * voice-final: the audio that was waiting is dropped; the person said something new, so that message's turn takes over.
     */
    rearm(enabled: boolean) {
      const dropped = held;
      if (waiting || held) log(`[voice-reply] ${sessionId()} 새 말이 와서 기다리던 소리를 버린다`);
      close();
      if (dropped) input.service?.discard?.({ sessionId: sessionId(), speechId: dropped.speechId, reason: 'replaced by a new message' });
      active = Boolean(enabled && input.sessionId && input.service);
    },
    /**
     * The turn ended. On failure nothing is made. If work is still running behind it, it waits (this is called again at the end of the turn in which
     * that work reports back).
     * When everything has finished, it is made now, once.
     */
    onResult(isError: boolean) {
      if (!active) {
        resetTurn();
        return null;
      }
      // A reply that ends on a tool call (e.g. a question card) speaks the text before it.
      const reply = answer.trim() || earlier.trim();
      if (isError) {
        const dropped = held;
        if (waiting || held) log(`[voice-reply] ${sessionId()} 턴이 실패해 소리를 만들지 않는다`);
        close();
        if (dropped) input.service?.discard?.({ sessionId: sessionId(), speechId: dropped.speechId, reason: 'turn failed' });
        return null;
      }
      if (outstanding()) {
        if (!waiting) log(`[voice-reply] ${sessionId()} 뒤에서 도는 일이 남아 소리를 미룬다`);
        waiting = true;
        if (held) input.service?.markQueued?.(held.speechId, 'waiting');
        resetTurn();
        return null;
      }
      return make(reply);
    },
    /**
     * voice-final: the process ended (closed because the limit for waiting on the work behind it ran out, or stopped, or died). If audio was waiting:
     * unless it was a stop, it is made now from what was held (no more turns will come). After a stop it is dropped.
     */
    onEnd(aborted: boolean) {
      if (!active || !waiting) {
        const dropped = held;
        close();
        if (dropped) input.service?.discard?.({ sessionId: sessionId(), speechId: dropped.speechId, reason: aborted ? 'aborted' : 'ended before result' });
        return null;
      }
      if (aborted) {
        const dropped = held;
        log(`[voice-reply] ${sessionId()} 멈춰서 기다리던 소리를 버린다`);
        close();
        if (dropped) input.service?.discard?.({ sessionId: sessionId(), speechId: dropped.speechId, reason: 'aborted' });
        return null;
      }
      log(`[voice-reply] ${sessionId()} 프로세스가 닫혀 기다리던 소리를 지금 만든다`);
      return make('');
    },
  };
}
