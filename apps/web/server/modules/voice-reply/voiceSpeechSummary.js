// @ts-nocheck
import { koreanizeSpeechTerms } from "./voiceSpeechLexicon.js";

/**
 * The words spoken in place of a link, a shell command and a long path. They follow the language
 * of the answer: a Korean word put into an English answer made the whole script count as Korean,
 * and it then opened with "요약하면,".
 */
const STAND_IN_WORDS = {
  ko: { link: "링크", command: "검증 명령", file: "관련 파일" },
  en: { link: "the link", command: "the check command", file: "a related file" },
};
// Set at the start of each (synchronous) summary, from the whole answer.
let standIn = STAND_IN_WORDS.ko;

export function createSpeechSummaryForTts(text, options = {}) {
  const source = typeof text === "string" ? text : "";
  if (!source.trim()) {
    return "";
  }
  standIn = /[가-힣]/.test(source) ? STAND_IN_WORDS.ko : STAND_IN_WORDS.en;

  const maxInputChars = normalizeMaxInputChars(options.maxInputChars);
  if (maxInputChars <= 0) {
    return "";
  }

  const blocks = collectSpeakableBlocks(source);
  if (blocks.length === 0) {
    return "";
  }

  const charBudget = computeSpeechCharBudget(maxInputChars, { ...options, sourceLength: source.length });
  const fitted = fitSpeechBlocks(prioritizeSpeechBlocks(blocks), charBudget);
  const script = createNaturalSpeechScript(fitted, charBudget, normalizeMaxFacts(options.maxFacts));
  // A Korean TTS voice garbles Latin identifiers, so Korean scripts are spoken
  // through the lexicon. English scripts must stay untouched. The length guard
  // runs after the lexicon because the rewrite changes the character count.
  if (!/[가-힣]/.test(script)) {
    return script;
  }
  return truncateAtSpeechBoundary(koreanizeSpeechTerms(script), charBudget);
}

const DEFAULT_TTS_MAX_INPUT_CHARS = 1800;
const DEFAULT_TTS_SPEED = 1.5;
// This path is the fallback for turns where the model did not author a speech
// script, so it should carry the whole answer rather than trim it to a fixed
// clip length. The old 45s / 6-fact ceilings cut a 1000-character Korean answer
// to about 42% and dropped its closing paragraph regardless of speed.
const DEFAULT_TARGET_MAX_SECONDS = 600;
// Measured, not assumed. melotts KR reads 6.1 chars/sec at 1x (3139 chars ->
// 383.8s at 1.3x; 5900 -> 648s at 1.5x) and macOS `say` Yuna reads 8.5 (1423
// chars -> 128.1s at 1.3x). The previous single constant of 11 matched `say` at
// 1.3x and overstated melotts by 1.8x, so a "45 second" budget really produced
// about 81 seconds of audio.
const DEFAULT_READABLE_CHARS_PER_SECOND_AT_1X = 6.1;
const DEFAULT_MAX_SPEECH_FACTS = 0;
const DEFAULT_MIN_SPEECH_CHARS = 300;
const DEFAULT_SPEECH_LENGTH_RATIO = 1;

function normalizeMaxInputChars(value) {
  const numeric = Number(value ?? DEFAULT_TTS_MAX_INPUT_CHARS);
  if (!Number.isFinite(numeric)) {
    return DEFAULT_TTS_MAX_INPUT_CHARS;
  }
  return Math.max(0, Math.floor(numeric));
}

function computeSpeechCharBudget(maxInputChars, options = {}) {
  const numericSpeed = Number(options.speed ?? DEFAULT_TTS_SPEED);
  const spokenSpeed = Number.isFinite(numericSpeed) && numericSpeed > 0 ? numericSpeed : DEFAULT_TTS_SPEED;
  const seconds = positiveNumber(options.maxSeconds, DEFAULT_TARGET_MAX_SECONDS);
  const charsPerSecond = positiveNumber(options.charsPerSecond, DEFAULT_READABLE_CHARS_PER_SECOND_AT_1X);
  const durationChars = Math.floor(seconds * charsPerSecond * spokenSpeed);
  const ratio = positiveNumber(options.lengthRatio, DEFAULT_SPEECH_LENGTH_RATIO);
  const minChars = positiveNumber(options.minChars, DEFAULT_MIN_SPEECH_CHARS);
  const sourceLength = Math.max(0, Math.floor(Number(options.sourceLength) || 0));
  const proportional = sourceLength > 0 ? Math.max(minChars, Math.ceil(sourceLength * ratio)) : durationChars;
  // maxInputChars is the outermost bound: the provider throws above it, so the
  // minChars floor must never be able to push the budget past it.
  return Math.min(maxInputChars, durationChars, proportional);
}

function normalizeMaxFacts(value) {
  const numeric = Number(value ?? DEFAULT_MAX_SPEECH_FACTS);
  if (!Number.isFinite(numeric) || numeric < 0) {
    return DEFAULT_MAX_SPEECH_FACTS;
  }
  return Math.floor(numeric);
}

function positiveNumber(value, fallback) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : fallback;
}

function collectSpeakableBlocks(text) {
  const blocks = [];
  let currentLines = [];
  let currentHeading = "";
  let inFence = false;
  // A well-formed fence is opaque: nothing inside it is speakable, so there is
  // no escape hatch. A malformed (unclosed) fence is different -- being strict
  // there would silently swallow the whole rest of the answer -- so heading
  // lines may still break out. Deciding up front from the fence count is what
  // lets both hold: previously the escape hatch applied always, and a code block
  // containing e.g. "test: passed" spilled the rest of the block into speech,
  // verified to read an Authorization header aloud.
  const fencesAreBalanced = !endsInsideFence(text);

  for (const rawLine of String(text).split("\n")) {
    const line = rawLine.trim();
    if (!line) {
      flushBlock(blocks, currentLines);
      currentLines = [];
      currentHeading = "";
      continue;
    }

    if (line.startsWith("```")) {
      inFence = !inFence || !/^```\s*$/.test(line);
      continue;
    }

    // Everything inside a fence is skipped, with no escape hatch. A heading-like
    // line used to clear inFence, so a code block containing e.g. "test: passed"
    // spilled the REST of that block into the spoken script -- verified to read
    // out an Authorization header aloud. Code is not speakable either way.
    if (inFence && (fencesAreBalanced || !isSpeechHeadingLine(line))) {
      continue;
    }
    if (inFence) {
      inFence = false;
    }

    if (isNoisySpeechLine(line)) {
      continue;
    }

    if (isSpeechHeadingLine(line)) {
      flushBlock(blocks, currentLines);
      currentLines = [line];
      currentHeading = line;
      continue;
    }

    if (/^(?:[-*]|\d+[.)])\s+/.test(line)) {
      const bulletText = cleanBulletText(line, currentHeading);
      if (bulletText) {
        currentLines.push(bulletText);
      }
      continue;
    }

    currentLines.push(line);
  }

  flushBlock(blocks, currentLines);
  return blocks;
}

// Replays the same toggle the main scan uses and reports whether the text ends
// still inside a fence. Counting fence lines is not enough: two openers and no
// closer ("```log" ... "```diff") is an even count but still malformed.
function endsInsideFence(text) {
  let inFence = false;
  for (const rawLine of String(text).split("\n")) {
    const line = rawLine.trim();
    if (line.startsWith("```")) {
      inFence = !inFence || !/^```\s*$/.test(line);
    }
  }
  return inFence;
}

function flushBlock(blocks, lines) {
  if (lines.length === 0) {
    return;
  }
  const block = normalizeSpeechWhitespace(lines.join(" "));
  if (block) {
    blocks.push(block);
  }
}

function cleanBulletText(line, heading) {
  const text = stripSpeechListMarker(line);
  if (/^(?:misleading|removed|deleted|old|pretend)\b/i.test(text)) {
    return "";
  }
  if (!heading) {
    return cleanSpeakableMarkdown(text);
  }
  if (isCriticalSpeechHeading(heading) || /^[A-Z0-9`]/.test(text)) {
    return cleanSpeakableMarkdown(text);
  }
  if (/^(?:bun|curl|git|node|npm|npx)\b/.test(text)) {
    return cleanSpeakableMarkdown(text);
  }
  return cleanSpeakableMarkdown(text);
}

function isNoisySpeechLine(line) {
  return (
    /^(?:stdout|stderr):/i.test(line) ||
    /^(?:debug|trace|verbose|info|warn|warning|error)\b:?/i.test(line) ||
    /^\[?\d{4}-\d{2}-\d{2}(?:t|\s)/i.test(line) ||
    /^at\s+\S/.test(line) ||
    /^(?:diff --git|index [a-f0-9]|--- |\+\+\+ |@@ )/.test(line) ||
    /^-(?!\s)/.test(line) ||
    /^\+/.test(line) ||
    (line.length > 240 && /[{}[\]]/.test(line))
  );
}

function normalizeSpeechWhitespace(text) {
  return String(text)
    .replace(/[ \t]+/g, " ")
    .replace(/\s+([,.;:])/g, "$1")
    .trim();
}

function prioritizeSpeechBlocks(blocks) {
  const criticalBlocks = blocks.filter(isCriticalSpeechBlock);
  const leadingContext = blocks.slice(0, 1).filter((block) => !isCriticalSpeechBlock(block));
  const importantBlocks = blocks.filter((block) => isImportantSpeechBlock(block) && !isCriticalSpeechBlock(block));
  return dedupeSpeechBlocks([...leadingContext, ...criticalBlocks, ...importantBlocks, ...blocks]);
}

function isSpeechHeadingLine(line) {
  return /^(?:done|completed work|completed|implemented|changed|added|fixed|failure|failed|verification|verified|test|manual qa|risk|next action|cleanup|blocked|remaining):/i.test(
    line
  );
}

function isImportantSpeechBlock(block) {
  return /(?:^|\b)(?:done|completed|implemented|changed|added|fixed|failure|failed|verification|verified|test|manual qa|risk|next action|cleanup|blocked|remaining)(?:\b|:)/i.test(
    block
  );
}

function isCriticalSpeechHeading(line) {
  return /^(?:failure|failed|verification|verified|test|manual qa|risk|blocked|remaining):/i.test(line);
}

function isCriticalSpeechBlock(block) {
  return /(?:^|\b)(?:failure|failed|verification|verified|test|manual qa|risk|blocked|remaining)(?:\b|:)/i.test(block);
}

function dedupeSpeechBlocks(blocks) {
  const selected = [];
  for (const block of blocks) {
    if (!selected.includes(block)) {
      selected.push(block);
    }
  }
  return selected;
}

function fitSpeechBlocks(blocks, charBudget) {
  if (charBudget <= 0) {
    return "";
  }

  const selected = [];
  let currentLength = 0;
  for (const block of blocks) {
    const nextLength = currentLength + block.length + (selected.length > 0 ? 1 : 0);
    if (nextLength <= charBudget) {
      selected.push(block);
      currentLength = nextLength;
      continue;
    }
    if (selected.length === 0) {
      return truncateAtSpeechBoundary(block, charBudget);
    }
  }

  return selected.join("\n");
}

function createNaturalSpeechScript(text, charBudget, maxFacts = DEFAULT_MAX_SPEECH_FACTS) {
  const source = String(text || "").trim();
  if (!source || charBudget <= 0) {
    return "";
  }

  const facts = extractSpeechFacts(source, maxFacts);
  if (facts.length === 0) {
    return truncateAtSpeechBoundary(cleanSpeakableMarkdown(source), charBudget);
  }

  if (facts.length === 1 && isPlainShortSpeech(facts[0])) {
    return truncateAtSpeechBoundary(facts[0], charBudget);
  }

  const hasKorean = facts.some((fact) => /[가-힣]/.test(fact));
  const script = hasKorean
    ? composeKoreanSpeechScript(facts, charBudget, maxFacts)
    : composeEnglishSpeechScript(facts, charBudget, maxFacts);
  return truncateAtSpeechBoundary(script, charBudget);
}

function extractSpeechFacts(text, maxFacts = DEFAULT_MAX_SPEECH_FACTS) {
  const facts = [];
  for (const rawLine of String(text).split(/\n+/)) {
    const cleanedLine = cleanSpeakableMarkdown(rawLine);
    if (!cleanedLine || isNoisySpeechLine(cleanedLine)) {
      continue;
    }
    for (const sentence of splitSpeechSentences(cleanedLine)) {
      const fact = cleanSpeakableMarkdown(sentence);
      if (fact && !facts.includes(fact)) {
        facts.push(fact);
      }
    }
  }
  // 0 means uncapped; the char budget is the real limit.
  return maxFacts > 0 ? facts.slice(0, maxFacts + 2) : facts;
}

function splitSpeechSentences(text) {
  const normalized = normalizeSpeechWhitespace(text);
  if (normalized.length <= 170) {
    return [normalized];
  }
  return normalized
    .split(/(?<=[.!?。！？])\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

function composeKoreanSpeechScript(facts, charBudget, maxFacts) {
  const selected = selectFactsForSpeech(facts, Math.max(0, charBudget - 8), maxFacts);
  if (selected.length === 0) {
    return "";
  }
  const [first, ...rest] = selected;
  return normalizeSpeechWhitespace(`요약하면, ${withoutTerminalPunctuation(first)}. ${rest.join(" ")}`);
}

function composeEnglishSpeechScript(facts, charBudget, maxFacts) {
  const selected = selectFactsForSpeech(facts, Math.max(0, charBudget - 9), maxFacts);
  if (selected.length === 0) {
    return "";
  }
  const [first, ...rest] = selected;
  return normalizeSpeechWhitespace(`Summary: ${withoutTerminalPunctuation(first)}. ${rest.join(" ")}`);
}

function selectFactsForSpeech(facts, charBudget, maxFacts = DEFAULT_MAX_SPEECH_FACTS) {
  const leading = facts.slice(0, 1).filter((fact) => !isCriticalSpeechBlock(fact));
  const critical = facts.filter(isCriticalSpeechBlock);
  const orderedFacts = dedupeSpeechBlocks([...leading, ...critical, ...facts]);
  const selected = [];
  let currentLength = 0;
  const candidates = maxFacts > 0 ? orderedFacts.slice(0, maxFacts) : orderedFacts;
  for (const fact of candidates) {
    const nextLength = currentLength + fact.length + (selected.length > 0 ? 1 : 0);
    if (nextLength > charBudget) {
      if (selected.length === 0) {
        selected.push(truncateAtSpeechBoundary(fact, charBudget));
      }
      break;
    }
    selected.push(fact);
    currentLength = nextLength;
  }
  return selected.filter(Boolean);
}

function cleanSpeakableMarkdown(text) {
  return normalizeSpeechWhitespace(
    stripSpeechListMarker(text)
      .replace(/^#{1,6}\s+/, "")
      .replace(/\[([^\]]+)]\([^)]+\)/g, "$1")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/__([^_]+)__/g, "$1")
      .replace(/`([^`]+)`/g, (_, value) => summarizeInlineCode(value))
      .replace(/\b(?:bun|curl|git|node|npm|npx|python|python3)\b[^\n]{0,180}?\bpassed\b/gi, "focused verification passed")
      .replace(/\b(?:bun|curl|git|node|npm|npx|python|python3)\b[^\n]{0,180}?\bfailed\b/gi, "focused verification failed")
      .replace(/(?:[A-Za-z0-9_.-]+\/){1,}[A-Za-z0-9_.-]+/g, (value) => summarizePathForSpeech(value))
      .replace(/https?:\/\/\S+/g, standIn.link)
      .replace(/\s+([,.;:!?。！？])/g, "$1")
  );
}

function stripSpeechListMarker(text) {
  return String(text)
    .trim()
    .replace(/^(?:[-*]|\d+[.)])\s+/, "")
    .trim();
}

function summarizeInlineCode(value) {
  const text = String(value || "").trim();
  if (!text) {
    return "";
  }
  if (/^(?:bun|curl|git|node|npm|npx|python|python3)\b/.test(text)) {
    return standIn.command;
  }
  if (text.includes("/")) {
    return summarizePathForSpeech(text);
  }
  return text;
}

function summarizePathForSpeech(value) {
  const text = String(value || "").trim();
  const basename = text.split("/").filter(Boolean).pop() || "";
  if (!basename) {
    return standIn.file;
  }
  return basename.length <= 48 ? basename : standIn.file;
}

function isPlainShortSpeech(text) {
  return String(text).length <= 180 && !/[*_`[\]()]|(?:[A-Za-z0-9_.-]+\/){1,}/.test(text);
}

function withoutTerminalPunctuation(text) {
  return String(text).replace(/[.!?。！？]+$/, "").trim();
}

function truncateAtSpeechBoundary(text, charBudget) {
  const source = String(text).trim();
  if (source.length <= charBudget) {
    return source;
  }
  const clipped = source.slice(0, charBudget).trim();
  if (clipped.length <= 40) {
    return clipped;
  }
  const boundary = Math.max(clipped.lastIndexOf(". "), clipped.lastIndexOf("; "), clipped.lastIndexOf("\n"));
  if (boundary >= Math.floor(clipped.length * 0.55)) {
    return clipped.slice(0, boundary + 1).trim();
  }
  return clipped;
}
