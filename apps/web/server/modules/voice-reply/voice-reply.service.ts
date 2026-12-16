import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

// @ts-ignore - ported plain JS (bridge)
import { createSpeechSummaryForTts } from './voiceSpeechSummary.js';
import { pickLocale, type LocaleMap } from '../../../shared/locales.js';

/**
 * naru (M5, FEATURE_MAP "음성 답" ("voice reply")): a turn that came in by voice is answered out
 * loud. Claude writes a script for the ear and hands it over with the in-process
 * `speak` tool (never in the reply text, so nothing to filter from the chat); if it
 * does not, a heuristic summary of the answer is spoken instead. The mp3
 * goes into the attachment store and `speech_ready` tells open tabs to play it; when
 * no tab says it played within a few seconds, a "voice reply ready" push goes out.
 */
export const SPEAK_TOOL = 'mcp__naru__speak';

/**
 * The narration rules for the voice people hear in the car. Claude hands the script to the
 * in-process `speak` tool.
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
 * The length of the narration script (voice-reply-short):
 * `current` = the way it is now (in proportion to the answer: the instructions above as they are, to the letter), `short` = two or three key sentences.
 * The setting is the report layer of the secretary settings (`presets.report`, the handle `report`, the situation “밤” ("night")), and it applies to
 * a voice turn wherever it was sent from: the phone, the web or the secretary.
 */
export type VoiceLength = 'current' | 'short';

/** Only the three length lines of the current instructions are replaced; the rest (delivery, symbols, how numbers are read) is the same text. */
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
/** The short wording of one language: its full wording with the three length lines swapped, so the two never drift apart. */
function shortInstructions(full: string, lengthLines: readonly string[], shortLines: readonly string[]): string {
  const lines = full.split('\n');
  const at = lines.indexOf(lengthLines[0]);
  if (at < 0 || lines[at + 1] !== lengthLines[1] || lines[at + 2] !== lengthLines[2]) throw new Error('voice-reply: the length lines were not found in the voice instructions');
  lines.splice(at, 3, ...shortLines);
  return lines.join('\n');
}

export const VOICE_TURN_INSTRUCTIONS_SHORT = shortInstructions(VOICE_TURN_INSTRUCTIONS, LENGTH_LINES, SHORT_LINES);

/** The English wording says what the Korean one says, line for line. */
const LENGTH_LINES_EN = [
  '- It is a retelling, not a summary. Rewrite the on-screen answer so that it can be understood by ear alone.',
  '- Its length follows the answer: two or three sentences for a one-line confirmation, and as long as it takes for research or analysis.',
  '- There is no character limit. Do not strain to cut it short and do not let it drag; write as much as the content needs.',
];
const SHORT_LINES_EN = [
  '- Keep it short: the script is two or three key sentences (never more than three). Say only what you did, how it came out, and whether anything is left.',
  '- Leave the rest of the on-screen answer (the steps, the reasoning, lists, side numbers) out of the script. The user says "in detail" to hear all of it.',
  '- If the user said "in detail" or "read it all" in this request, write this one script at a length that follows the answer.',
];

export const VOICE_TURN_INSTRUCTIONS_EN = [
  '[voice mode] This request came in by voice, and your answer is read aloud like an audiobook.',
  'First write the on-screen answer in full, as usual — the user reads the text first and hears the audio after. Then, at the very end, call the speak tool once and hand it the narration script. Do not write the script in the answer itself.',
  'After calling speak, write a single line such as "I\'ve also summarized this in voice." and end the turn. If you sum the answer up again, that text is added as a separate block at the very end of the conversation.',
  'How to write the script',
  ...LENGTH_LINES_EN,
  '- No Markdown symbols, code blocks, file paths or URLs. Write a file name the way it is said aloud.',
  '- Put the structure into words, with connecting phrases such as "First, the conclusion", "There are three problems; first" and "To sum up".',
  '- Write numbers and units the way they are read: "8 megabytes", "1.5 times", "42 percent".',
  '- Call speak only for this request, which came in by voice. In the same conversation, a request sent from the keyboard gets a text answer only, even if you answered by voice before.',
].join('\n');

export const VOICE_TURN_INSTRUCTIONS_SHORT_EN = shortInstructions(VOICE_TURN_INSTRUCTIONS_EN, LENGTH_LINES_EN, SHORT_LINES_EN);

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

/** The length the setting chose (index.ts wires it to the secretary settings). When it cannot be read: the current way. */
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
  // reported: the secretary already gave the same script as this audio in its report, so the phone does not play it again (“다시 읽어” ("read it again") plays it)
  | { kind: 'speech_ready'; sessionId: string; speechId: string; asset: string; source: 'claude' | 'summary'; reported?: true }
  | { kind: 'speech_failed'; sessionId: string; speechId: string; error: string; reason?: 'cancelled' };

export type VoiceReplyDependencies = {
  synthesize: (script: string, language?: string) => Promise<Buffer>;
  assetsDir: string;
  broadcast: (event: SpeechEvent) => void;
  notifyReady: (input: { userId: number | string | null; sessionId: string; speechId: string }) => void;
  ackWaitMs?: number;
  maxScriptChars?: number;
  /** voice-final: how many more times a failed one is made under the same id (default 2: three tries in all). */
  retries?: number;
  /** The pause before making it again (default 3 seconds, long enough for a voice server that has just restarted). */
  retryDelayMs?: number;
  log?: (line: string) => void;
};

/**
 * naru voice secretary (sec-actions, voice-reply-short): a voice reply started being made; its script and id are passed along. For work the
 * secretary sent, the secretary uses this script as its report as is (no report-summary model), matched by id so the same audio is not read twice.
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
  /** voice-final: per id, whether it was made or could not be made in the end (the secretary's report waits on it). The oldest are dropped first. */
  const outcomes = new Map<string, Promise<'ready' | 'failed'>>();
  /** naru (2026-12-03): live status of each speechId so cards never spin forever on dropped/expired replies. */
  const statuses = new Map<string, Exclude<SpeechLookupStatus, 'missing'>>();
  const setStatus = (speechId: string, status: Exclude<SpeechLookupStatus, 'missing'>) => {
    statuses.delete(speechId);
    statuses.set(speechId, status);
    if (statuses.size > 500) statuses.delete(statuses.keys().next().value as string);
  };
  /**
   * phone-isolation: speech id → session (so that a sandbox phone saying it “played” a real session's audio does not suppress the notification on a
   * phone in real use).
   */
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
      } catch { /* a listener's error does not stop the narration */ }
    }
    const done = (async (): Promise<'ready' | 'failed'> => {
      // voice-final: one failure is not the end; it is made again under the same id (the phone filters by id, so it is not heard twice).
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
    /** The session of that audio (null when unknown). */
    sessionOf(speechId: string): string | null {
      return sessions.get(speechId) ?? null;
    },
    /** Whether a tab already played it (the secretary does not report aloud audio that was already heard). */
    wasPlayed(speechId: string): boolean {
      return played.has(speechId);
    },
    /** The secretary gave this audio's script as its report: `speech_ready` carries `reported`, and the "not played" push is not sent. */
    markReported(speechId: string) {
      reported.add(speechId);
      if (reported.size > 500) reported.delete(reported.values().next().value as string);
    },
    /** voice-final: whether the audio of that id is done (`ready`) or could not be made (`failed`). null for an unknown id (the secretary does not wait). */
    whenDone(speechId: string): Promise<'ready' | 'failed'> | null {
      return outcomes.get(speechId) ?? null;
    },
    /** The fallback when Claude wrote no script. */
    summaryScript(answerText: string): string {
      return createSpeechSummaryForTts(answerText, { maxInputChars: maxChars, speed: 1.3, charsPerSecond: 9.5 }) as string;
    },
  };
}

export type VoiceReplyService = ReturnType<typeof createVoiceReplyService>;
