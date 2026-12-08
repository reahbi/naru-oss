import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

// @ts-ignore - ported plain JS (bridge)
import { createSpeechSummaryForTts } from './voiceSpeechSummary.js';
import { pickLocale, type LocaleMap } from '../../../shared/locales.js';

/**
 * naru (M5, FEATURE_MAP "음성 답"): a turn that came in by voice is answered out
 * loud. Claude writes a script for the ear and hands it over with the in-process
 * `speak` tool (never in the reply text, so nothing to filter from the chat); if it
 * does not, the bridge's heuristic summary of the answer is spoken instead. The mp3
 * goes into the attachment store and `speech_ready` tells open tabs to play it; when
 * no tab says it played within a few seconds, a "voice reply ready" push goes out.
 */
export const SPEAK_TOOL = 'mcp__naru__speak';

/**
 * The narration rules are the bridge's wording (`claude-slack:src/core/attachments/inputBuilder.js`,
 * `buildAudiobookScriptInstruction`) — keep them in sync, since the voice people hear in the car
 * comes from that prompt. Only the delivery differs: the bridge appends a marked block to the reply
 * text and strips it, naru takes the script through the in-process `speak` tool instead.
 *
 * naru (2026-11-18): after `speak`, one short line — not nothing. A turn whose last message
 * has no text gets "[Your previous response had no visible output…]" from the CLI, and
 * Claude then writes the whole reply again below the first.
 */
export const VOICE_TURN_INSTRUCTIONS = [
  '[음성 모드] 이번 요청은 음성으로 들어왔고, 답변은 오디오북처럼 낭독됩니다.',
  '먼저 화면용 답변을 평소대로 다 쓰세요 — 사용자는 글을 먼저 보고 소리를 뒤에 듣습니다. 그다음 마지막에 speak 도구를 한 번 불러 낭독 원고(script)를 넘기세요. 원고를 답변 본문에 쓰지 마세요.',
  'speak를 부른 뒤에는 "음성으로도 정리해 드렸어요." 같은 한 줄만 쓰고 턴을 끝내세요. 답변을 다시 정리하면 그 글이 대화 맨 끝에 따로 붙습니다.',
  '원고 작성 규칙',
  '- 요약이 아니라 재서술입니다. 화면 답변을 귀로만 듣고 이해할 수 있게 다시 씁니다.',
  '- 분량은 답변에 비례합니다. 한 줄 확인이면 두세 문장, 조사나 분석 답변이면 그만큼 깁니다.',
  '- 글자 수 상한은 없습니다. 짧게 줄이려 애쓰지 말고, 늘어지지도 않게 내용에 맞는 분량으로 쓰세요.',
  '- 마크다운 기호, 코드블록, 파일 경로, URL을 쓰지 않습니다. 파일 이름은 한국어로 읽는 소리대로 적습니다.',
  '- 구조는 말로 표현합니다. "먼저 결론부터 말씀드리면", "문제가 세 가지인데요, 첫째", "정리하면" 같은 연결어를 씁니다.',
  '- 숫자와 단위는 읽는 대로 적습니다. "8메가바이트", "1.5배", "42퍼센트".',
  '- speak는 음성으로 들어온 이번 요청에만 부릅니다. 같은 대화라도 키보드로 보낸 요청에는 앞에서 음성으로 답했더라도 글로만 답합니다.',
].join('\n');

/**
 * 낭독 원고의 분량(voice-reply-short, 계획 naru-android `docs/plans/2026-11-22-secretary-plan.md` §8 · 사용자 말 31):
 * `current` = 지금 방식(답변에 비례 — 위 지침 그대로, 글자까지), `short` = 핵심 두세 문장. 설정은 비서 설정의 보고 층
 * (`presets.report` · 손잡이 `report` · 상황 “밤”)이고, 폰 · 웹 · 비서 어디서 보낸 음성 턴이든 같이 걸린다.
 */
export type VoiceLength = 'current' | 'short';

/** 지금 방식 지침에서 분량 세 줄만 바꾼다 — 나머지(전달 방식 · 기호 · 숫자 읽기)는 같은 글이다. */
const LENGTH_LINES = [
  '- 요약이 아니라 재서술입니다. 화면 답변을 귀로만 듣고 이해할 수 있게 다시 씁니다.',
  '- 분량은 답변에 비례합니다. 한 줄 확인이면 두세 문장, 조사나 분석 답변이면 그만큼 깁니다.',
  '- 글자 수 상한은 없습니다. 짧게 줄이려 애쓰지 말고, 늘어지지도 않게 내용에 맞는 분량으로 쓰세요.',
];
const SHORT_LINES = [
  '- 짧게: 원고는 핵심 두세 문장입니다(세 문장을 넘지 않습니다). 무엇을 했고, 결과가 어떻고, 남은 게 있는지만 말합니다.',
  '- 화면 답변의 나머지(과정 · 근거 · 목록 · 곁가지 숫자)는 원고에 넣지 않습니다. 사용자는 "자세히"라고 해서 다 듣습니다.',
  '- 사용자가 이번 요청에서 "자세히", "다 읽어 줘"라고 했으면 이번 원고만은 답변에 비례한 분량으로 다시 씁니다.',
];
export const VOICE_TURN_INSTRUCTIONS_SHORT = (() => {
  const lines = VOICE_TURN_INSTRUCTIONS.split('\n');
  const at = lines.indexOf(LENGTH_LINES[0]);
  if (at < 0 || lines[at + 1] !== LENGTH_LINES[1] || lines[at + 2] !== LENGTH_LINES[2]) throw new Error('voice-reply: 분량 줄을 못 찾았다');
  lines.splice(at, 3, ...SHORT_LINES);
  return lines.join('\n');
})();

export const VOICE_TURN_INSTRUCTIONS_EN = [
  '[voice mode] This request arrived by voice, and your answer will be read aloud like an audiobook.',
  'First write your full on-screen reply as usual — the user reads the text first and hears the audio after. Then call the speak tool once at the end with the narration script. Never paste the narration script into your text reply.',
  'After calling speak, write just one short closing line such as "I\'ve also summarized this in voice." and end the turn. Do not repeat your answer below it.',
  'Narration script rules',
  '- Rewrite for the ear, do not over-summarize. Make it easy to understand by listening alone.',
  '- Match the length to the answer: two or three sentences for a quick check, longer for research or analysis.',
  '- There is no strict character cap. Keep it natural and thorough without padding.',
  '- Never use markdown symbols, code blocks, file paths, or URLs. Refer to files and technical terms in plain spoken words.',
  '- Express structure aloud with natural signposts such as "First, the bottom line", "There are three issues — first", and "To wrap up".',
  '- Spell out numbers and units the way they are spoken: "8 megabytes", "1.5 times", "42 percent".',
  '- Only call speak for voice turns. If a later message in the same chat is typed, reply in text only.',
].join('\n');

export const VOICE_TURN_INSTRUCTIONS_SHORT_EN = [
  '[voice mode] This request arrived by voice, and your answer will be read aloud like an audiobook.',
  'First write your full on-screen reply as usual — the user reads the text first and hears the audio after. Then call the speak tool once at the end with the narration script. Never paste the narration script into your text reply.',
  'After calling speak, write just one short closing line such as "I\'ve also summarized this in voice." and end the turn. Do not repeat your answer below it.',
  'Narration script rules',
  '- Keep it brief: two or three key sentences at most (never more than three). Cover only what was done, the outcome, and anything still remaining.',
  '- Leave out step-by-step details, long lists, and secondary numbers — the user can say "read more" or "in detail" to hear everything.',
  '- If the user explicitly asked for full details ("in detail", "read it all") in this message, write a full proportional narration instead.',
  '- Never use markdown symbols, code blocks, file paths, or URLs. Refer to files and technical terms in plain spoken words.',
  '- Express structure aloud with natural signposts such as "First, the bottom line" and "To wrap up".',
  '- Spell out numbers and units the way they are spoken: "8 megabytes", "1.5 times", "42 percent".',
  '- Only call speak for voice turns. If a later message in the same chat is typed, reply in text only.',
].join('\n');

const VOICE_INSTRUCTIONS_BY_LOCALE: LocaleMap<{ current: string; short: string }> = {
  en: { current: VOICE_TURN_INSTRUCTIONS_EN, short: VOICE_TURN_INSTRUCTIONS_SHORT_EN },
  ko: { current: VOICE_TURN_INSTRUCTIONS, short: VOICE_TURN_INSTRUCTIONS_SHORT },
};

export function voiceInstructions(length: VoiceLength, lang: unknown = 'ko'): string {
  const pack = pickLocale(VOICE_INSTRUCTIONS_BY_LOCALE, lang);
  return length === 'short' ? pack.short : pack.current;
}

/**
 * “자세히 · 다 읽어 줘 · 다시 말해 줘” / “in detail · read it all · repeat that” —
 * overrides the short setting for this turn so the user hears the full narration.
 */
const FULL_ASK_BY_LOCALE: LocaleMap<RegExp> = {
  ko: /자세히|자세하게|다\s*읽어|전부\s*읽어|끝까지\s*읽어|길게\s*(?:말|읽|설명)|다시\s*(?:말해|읽어|들려)|전부\s*말해|다\s*말해\s*줘/u,
  en: /\b(?:in\s+detail|full\s+details?|read\s+(?:it\s+)?all|read\s+the\s+whole|read\s+everything|read\s+more|explain\s+in\s+full|say\s+that\s+again|repeat\s+that|read\s+that\s+again)\b/i,
};
export function wantsFull(prompt: unknown): boolean {
  const sample = String(prompt ?? '').slice(0, 2000);
  return Object.values(FULL_ASK_BY_LOCALE).some((re) => Boolean(re?.test(sample)));
}

/** 설정이 고른 분량(index.ts가 비서 설정에 잇는다). 못 읽으면 지금 방식. */
let lengthSource: (() => VoiceLength) | null = null;
export function setVoiceReportLength(source: (() => VoiceLength) | null): void {
  lengthSource = source;
}
export function voiceReportLength(): VoiceLength {
  try {
    return lengthSource?.() === 'short' ? 'short' : 'current';
  } catch {
    return 'current';
  }
}

export const speechAssetName = (speechId: string) => `naru-speech-${speechId}.mp3`;

export type SpeechLookupStatus = 'waiting' | 'pending' | 'ready' | 'failed' | 'cancelled' | 'missing';

export type SpeechEvent =
  // reported: 비서가 이 소리와 같은 원고를 보고로 이미 냈다 — 폰은 다시 틀지 않는다(듣고 싶으면 “다시 읽어”)
  | { kind: 'speech_ready'; sessionId: string; speechId: string; asset: string; source: 'claude' | 'summary'; reported?: true }
  | { kind: 'speech_failed'; sessionId: string; speechId: string; error: string; reason?: 'cancelled' };

export type VoiceReplyDependencies = {
  synthesize: (script: string, language?: string) => Promise<Buffer>;
  assetsDir: string;
  broadcast: (event: SpeechEvent) => void;
  notifyReady: (input: { userId: number | string | null; sessionId: string; speechId: string }) => void;
  ackWaitMs?: number;
  maxScriptChars?: number;
  /** voice-final: 실패하면 같은 번호로 몇 번 더 만드나(기본 2 — 모두 세 번). */
  retries?: number;
  /** 다시 만들기 전 쉬는 시간(기본 3초 — 음성 서버가 막 다시 뜬 때를 넘긴다). */
  retryDelayMs?: number;
  log?: (line: string) => void;
};

/**
 * naru 음성 비서(sec-actions · voice-reply-short): 음성 답을 만들기 시작했다 — 원고와 번호까지. 비서가 보낸 일이면 비서는 이 원고를
 * 그대로 보고로 쓰고(보고 요약 모델 없음), 같은 소리를 두 번 읽지 않게 번호로 맞춘다.
 */
export type SpeechStart = { speechId: string; script: string; source: 'claude' | 'summary' };
export const speechStartListeners = new Set<(sessionId: string, speech: SpeechStart) => void>();

export function createVoiceReplyService(deps: VoiceReplyDependencies) {
  const played = new Set<string>();
  const reported = new Set<string>();
  const ackWaitMs = deps.ackWaitMs ?? 8000;
  const maxChars = deps.maxScriptChars ?? 20_000;
  const retries = Math.max(0, deps.retries ?? 2);
  const retryDelayMs = deps.retryDelayMs ?? 3000;
  const log = deps.log ?? (() => {});
  /** voice-final: 번호마다 다 만들었나 · 끝내 못 만들었나(비서 보고가 기다린다). 오래된 것부터 버린다. */
  const outcomes = new Map<string, Promise<'ready' | 'failed'>>();
  /** naru (2026-12-03): live status of each speechId so cards never spin forever on dropped/expired replies. */
  const statuses = new Map<string, Exclude<SpeechLookupStatus, 'missing'>>();
  const setStatus = (speechId: string, status: Exclude<SpeechLookupStatus, 'missing'>) => {
    statuses.delete(speechId);
    statuses.set(speechId, status);
    if (statuses.size > 500) statuses.delete(statuses.keys().next().value as string);
  };
  /** phone-isolation: 소리 번호 → 세션(시험 폰이 실사용 세션의 소리를 “틀었다”고 해도 S24의 알림을 막지 않게). */
  const sessions = new Map<string, string>();

  /** Starts making the audio and returns at once (TTS takes seconds to minutes). */
  function speak(input: { sessionId: string; userId: number | string | null; script: string; source?: 'claude' | 'summary'; speechId?: string; language?: string }) {
    const speechId = input.speechId ?? randomUUID();
    const asset = speechAssetName(speechId);
    const script = input.script.trim().slice(0, maxChars);
    setStatus(speechId, 'pending');
    sessions.set(speechId, input.sessionId);
    if (sessions.size > 500) sessions.delete(sessions.keys().next().value as string);
    for (const fn of speechStartListeners) {
      try {
        fn(input.sessionId, { speechId, script, source: input.source ?? 'claude' });
      } catch { /* 듣는 쪽 오류는 낭독을 막지 않는다 */ }
    }
    const done = (async (): Promise<'ready' | 'failed'> => {
      // voice-final: 한 번 실패로 끝내지 않는다 — 같은 번호로 다시 만든다(폰은 번호로 거르니 두 번 들리지 않는다).
      let lastError: unknown = null;
      for (let attempt = 0; attempt <= retries; attempt += 1) {
        if (attempt > 0) {
          log(`[voice-reply] ${speechId} 다시 만든다 (${attempt}/${retries}): ${String((lastError as Error)?.message || lastError).slice(0, 120)}`);
          await new Promise((r) => setTimeout(r, retryDelayMs * attempt));
        }
        try {
          const audio = await deps.synthesize(script, input.language);
          await fs.mkdir(deps.assetsDir, { recursive: true });
          await fs.writeFile(path.join(deps.assetsDir, asset), audio);
          setStatus(speechId, 'ready');
          deps.broadcast({ kind: 'speech_ready', sessionId: input.sessionId, speechId, asset, source: input.source ?? 'claude', ...(reported.has(speechId) ? { reported: true as const } : {}) });
          setTimeout(() => {
            if (!played.has(speechId) && !reported.has(speechId)) deps.notifyReady({ userId: input.userId, sessionId: input.sessionId, speechId });
          }, ackWaitMs).unref?.();
          return 'ready';
        } catch (error) {
          lastError = error;
        }
      }
      log(`[voice-reply] ${speechId} 끝내 못 만들었다: ${String((lastError as Error)?.message || lastError).slice(0, 160)}`);
      setStatus(speechId, 'failed');
      deps.broadcast({ kind: 'speech_failed', sessionId: input.sessionId, speechId, error: String((lastError as Error)?.message || lastError).slice(0, 200) });
      return 'failed';
    })();
    outcomes.set(speechId, done);
    if (outcomes.size > 200) outcomes.delete(outcomes.keys().next().value as string);
    return { speechId, asset, done };
  }

  return {
    speak,
    /** Records a held narration before TTS starts (`pending` while the turn wraps up, `waiting` while agents/workflows run). */
    markQueued(speechId: string, state: 'waiting' | 'pending') {
      setStatus(speechId, state);
    },
    /** A held narration was dropped (new user message, turn failed, or run aborted) so clients stop spinning at once. */
    discard(input: { sessionId: string; speechId: string; reason?: string }) {
      setStatus(input.speechId, 'cancelled');
      deps.broadcast({
        kind: 'speech_failed',
        sessionId: input.sessionId,
        speechId: input.speechId,
        error: input.reason ?? 'cancelled',
        reason: 'cancelled',
      });
    },
    /** Current state of a speechId: checks the mp3 on disk first, then live in-memory state, else `missing`. */
    async statusOf(speechId: string): Promise<SpeechLookupStatus> {
      if (!/^[\w-]+$/.test(speechId)) return 'missing';
      try {
        await fs.access(path.join(deps.assetsDir, speechAssetName(speechId)));
        return 'ready';
      } catch { /* not on disk yet or already cleaned up */ }
      const known = statuses.get(speechId);
      if (known && known !== 'ready') return known;
      return 'missing';
    },
    /** A tab played it (or the user opened it); no push needed. */
    markPlayed(speechId: string) {
      played.add(speechId);
      if (played.size > 500) played.delete(played.values().next().value as string);
    },
    /** 그 소리의 세션(모르면 null). */
    sessionOf(speechId: string): string | null {
      return sessions.get(speechId) ?? null;
    },
    /** 탭이 이미 틀었나(비서는 들은 소리를 소리 내 보고하지 않는다). */
    wasPlayed(speechId: string): boolean {
      return played.has(speechId);
    },
    /** 비서가 이 소리의 원고를 보고로 냈다 — `speech_ready`에 `reported`를 싣고, “안 틀었음” 푸시를 보내지 않는다. */
    markReported(speechId: string) {
      reported.add(speechId);
      if (reported.size > 500) reported.delete(reported.values().next().value as string);
    },
    /** voice-final: 그 번호의 소리가 다 됐나(`ready`) · 끝내 못 만들었나(`failed`). 모르는 번호면 null(비서는 기다리지 않는다). */
    whenDone(speechId: string): Promise<'ready' | 'failed'> | null {
      return outcomes.get(speechId) ?? null;
    },
    /** The bridge's fallback when Claude wrote no script. */
    summaryScript(answerText: string): string {
      return createSpeechSummaryForTts(answerText, { maxInputChars: maxChars, speed: 1.3, charsPerSecond: 9.5 }) as string;
    },
  };
}

export type VoiceReplyService = ReturnType<typeof createVoiceReplyService>;
