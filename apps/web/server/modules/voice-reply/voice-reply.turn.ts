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
 * naru (voice-final, 2026-11-25 사용자 결정): **소리는 작업이 완전히 끝났을 때 한 번만 만든다.** 전에는 `speak`를 부른
 * 그 자리에서 만들기 시작해, 그 뒤에 멈춘 턴도 끝까지 만들고, 두 번 부르면 두 개를 만들고, 뒤에서 도는 일(백그라운드
 * 에이전트 · 명령)이 남아 있어도 그때의 답으로 만들었다. 이제 `speak`는 원고를 맡아만 두고(마지막 것이 이긴다, 번호는
 * 하나), 턴이 정상으로 끝나고 **뒤에서 도는 일도 없을 때** 만든다. 일이 남았으면 그 일이 알리러 오는 턴들을 기다린다 —
 * 그 턴에서 다시 부른 원고가 있으면 그것을, 없으면 마지막 턴의 답 글 요약을, 그도 없으면 맡아 둔 원고를. 실패 · 멈춤이면
 * 만들지 않는다. 기다리는 사이 사람이 새 말을 보내면(`rearm`) 맡아 둔 것은 버린다 — 그 말이 맡는다.
 */
/** 화면 답 뒤에 붙여 부르는 도구 — 그 앞의 글이 끊기지 않는다(voice-text-first). */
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
  /** voice-final: 이 세션에 뒤에서 도는 일이 아직 있나(런타임의 백그라운드 작업 추적). 모르면 없다고 본다. */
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
  // written between tool calls (the bridge summarises the reply, never the work log).
  let answer = '';
  let earlier = '';
  /** 이번 턴에 `speak`를 불렀나. */
  let spokeThisTurn = false;
  /**
   * voice-text-first: `speak`를 부르기 바로 앞에 쓴 글(send_file 같은 조용한 도구는 건너뛴다). 화면에 답이 있나를 이걸로 본다.
   * onMessage가 speak 호출을 먼저 보면 거기서 잡아 두고, 아직 못 봤으면 `screen`(지금까지 쓴 글)을 쓴다.
   */
  let screen = '';
  let screenAtSpeak: string | null = null;
  /** 맡아 둔 원고(마지막 것) — 번호는 음성 턴 하나에 하나. */
  let held: { speechId: string; script: string } | null = null;
  /** 음성 턴은 끝났고 뒤에서 도는 일을 기다린다. */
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

  /** 지금 만든다 — 다시 부른 원고 > 마지막 턴 답 요약 > 맡아 둔 원고. 만들 것이 없으면 null. */
  const lang = input.language ?? resolveUserLanguage(typeof input.userId === 'number' ? input.userId : null);
  const make = (reply: string) => {
    const keep = held;
    const fresh = spokeThisTurn;
    const wasWaiting = waiting;
    close();
    if (keep && (fresh || !wasWaiting || !reply)) {
      return input.service!.speak({ sessionId: sessionId(), userId: input.userId, script: keep.script, source: 'claude', speechId: keep.speechId, language: lang });
    }
    // 원고를 넘겼는데 맡은 것이 없다 — 대체 요약으로 덮지 않는다(전과 같다).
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
    /** voice-final: 음성 턴이 끝났고 뒤에서 도는 일이 끝나기를 기다리는 중. */
    get waiting() {
      return waiting;
    },
    /** The script length this process was told to write. */
    get length() {
      return length;
    },
    extra() {
      // voice-text-first (2026-11-29): `speak`는 음성 턴이 아니어도 늘 붙여 둔다. 앞 대화에서 음성으로 답했으면 Claude가 키보드로
      // 보낸 턴에도 그 꼴을 따라 원고만 넘기고 글 답을 안 썼다 — 도구가 없으면 "No such tool" 오류만 받고 원고에 쓴 것을 답한
      // 것으로 여겨 화면이 비었다(11-24~29 열 번). 이제 그 자리에서 "글로 다 써라"를 돌려준다. 음성 턴인지는 부를 때 본다
      // (`active` — 같은 프로세스에 키보드 말이 오면 `rearm(false)`로 꺼진다). 지침은 음성 턴에만 붙는다.
      const speak = tool(
        'speak',
        'Voice turns only — when this message came in by voice (the system prompt has [voice mode] or [음성 모드] for it): give the user the spoken version of the answer you already wrote on screen (a natural narration script for TTS in the same language as your reply). Call once, at the end. A typed message gets no voice: answer it in text and do not call this.',
        { script: z.string().min(1).describe('The narration, written for the ear') },
        async (args) => {
          const before = (screenAtSpeak ?? screen).trim();
          screenAtSpeak = null;
          // 화면 답이 없다 — 원고만 있고 글이 없거나, 앞에 진행 메모 한 줄뿐이다.
          const noScreen = before.length < Math.min(40, args.script.length / 5);
          // A later turn of the same process that did not come in by voice (see `rearm`), or a process that started on a typed message.
          if (!active) {
            const next = noScreen
              ? 'This message was typed, not spoken, so no voice is made and this narration is discarded. Your answer is not on screen yet: write the full answer as text now, as you normally would, then end the turn. Do not mention voice.'
              : 'This message was typed, not spoken, so no voice is made. Your text answer above stands — end the turn without mentioning voice.';
            return { content: [{ type: 'text', text: JSON.stringify({ queued: false, reason: 'not a voice turn', next }) }] };
          }
          // voice-final: 맡아만 둔다. 다시 부르면 원고만 바뀐다(번호는 그대로 — 소리는 하나).
          const speechId = held?.speechId ?? newId();
          held = { speechId, script: args.script };
          spokeThisTurn = true;
          const busy = outstanding();
          input.service?.markQueued?.(speechId, busy ? 'waiting' : 'pending');
          // voice-text-first: 사용자는 글을 먼저 보고 소리를 뒤에 듣는다. 글 없이 원고만 왔으면 지금 글을 쓰게 한다(원고는 맡아 둔다).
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
          // voice-text-first: 화면 글은 키보드 턴에도 센다(speak가 "글로 다 써라"를 고를 때 본다). 조용한 도구는 글을 끊지 않는다.
          if (block.name === SPEAK_TOOL) screenAtSpeak = screen;
          else if (!QUIET_TOOLS.has(block.name)) screen = '';
          if (!active) continue;
          // 원고를 넘겼다 — 도구가 원고를 못 받았어도(늦게 온 턴 · 끊김) 대체 요약으로 덮지 않는다.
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
     * voice-final: 기다리던 소리는 버린다 — 사람이 새 말을 했으니 그 말의 턴이 맡는다.
     */
    rearm(enabled: boolean) {
      const dropped = held;
      if (waiting || held) log(`[voice-reply] ${sessionId()} 새 말이 와서 기다리던 소리를 버린다`);
      close();
      if (dropped) input.service?.discard?.({ sessionId: sessionId(), speechId: dropped.speechId, reason: 'replaced by a new message' });
      active = Boolean(enabled && input.sessionId && input.service);
    },
    /**
     * The turn ended. 실패면 만들지 않는다. 뒤에서 도는 일이 남았으면 기다린다(그 일이 알리러 오는 턴의 끝에 다시 온다).
     * 다 끝났으면 지금 한 번 만든다.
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
     * voice-final: 프로세스가 끝났다(뒤의 일을 기다리던 시한이 차서 닫혔거나, 멈췄거나, 죽었다). 기다리던 소리가 있으면 —
     * 멈춘 것이 아니면 맡아 둔 것으로 지금 만든다(더 올 턴이 없다). 멈췄으면 버린다.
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
