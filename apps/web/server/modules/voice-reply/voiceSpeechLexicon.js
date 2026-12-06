// Ported from claude-slack `d2b2572` (src/core/turns/voiceSpeechLexicon.js) for naru M5 — unchanged except this header.
// @ts-nocheck
/**
 * Rewrites Latin-script developer jargon into spoken Korean.
 *
 * A Korean TTS voice mangles Latin tokens (identifiers, acronyms, units), so a
 * Korean speech script must not carry them. Replacements run in a fixed order:
 * the most structural patterns (timestamps, filenames, constants) resolve before
 * the plain-word lexicon, so a term inside an identifier is never rewritten twice.
 */

const TIME_OF_DAY_PATTERN = /\b(\d{1,2}):(\d{2})(?::(\d{2}))?\b/g;
const UPPER_SNAKE_PATTERN = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g;
const FILE_NAME_PATTERN = /\b[\w.-]+\.([A-Za-z0-9]{1,8})\b/g;
const IDENTIFIER_PATTERN = /\b[a-z]+(?:[A-Z][a-z0-9]*)+\b|\b[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)+\b/g;
const BYTE_SIZE_PATTERN = /\b(\d+(?:\.\d+)?)\s?(KB|MB|GB|kb|mb|gb)\b/g;
const MILLISECOND_PATTERN = /\b(\d+(?:\.\d+)?)\s?ms\b/g;
const SECONDS_PATTERN = /\b(\d+(?:\.\d+)?)\s?(?:s|sec|secs)\b/g;
const MULTIPLIER_PATTERN = /\b(\d+(?:\.\d+)?)\s?x\b/gi;
const DASH_PATTERN = /\s[—–]\s/g;
// A command line must collapse as one unit; word-by-word replacement turns
// "bun run verify" into "실행 도구 실행 검증".
const COMMAND_LINE_PATTERN =
  /\b(?:bun|npm|npx|node|yarn|pnpm|git|curl|python3?|sqlite3?)\s+[\w./:@-]+(?:\s+[\w./:@=-]+)*/gi;

const FILE_KIND_BY_EXTENSION = new Map([
  ["js", "코드 파일"],
  ["mjs", "코드 파일"],
  ["cjs", "코드 파일"],
  ["ts", "코드 파일"],
  ["tsx", "코드 파일"],
  ["jsx", "코드 파일"],
  ["py", "코드 파일"],
  ["sh", "실행 스크립트"],
  ["json", "설정 파일"],
  ["env", "설정 파일"],
  ["yml", "설정 파일"],
  ["yaml", "설정 파일"],
  ["toml", "설정 파일"],
  ["md", "문서 파일"],
  ["txt", "문서 파일"],
  ["pdf", "문서 파일"],
  ["sqlite", "데이터베이스 파일"],
  ["db", "데이터베이스 파일"],
  ["log", "로그 파일"],
  ["mp3", "음성 파일"],
  ["ogg", "음성 파일"],
  ["wav", "음성 파일"],
  ["m4a", "음성 파일"],
  ["opus", "음성 파일"],
  ["bin", "모델 파일"],
  ["png", "이미지 파일"],
  ["jpg", "이미지 파일"],
  ["jpeg", "이미지 파일"],
  ["gif", "이미지 파일"],
  ["csv", "표 파일"],
  ["zip", "압축 파일"],
  ["tar", "압축 파일"],
  ["gz", "압축 파일"]
]);

/**
 * Ordered so that multi-word phrases win over their single-word members.
 * Keys are matched case-insensitively on word boundaries.
 */
const SPOKEN_TERMS = [
  ["pull request", "코드 반영 요청"],
  ["voice message", "음성 메시지"],
  ["environment variable", "설정값"],
  ["working tree", "작업 중인 코드"],
  ["focused verification", "핵심 검증"],
  ["type check", "타입 검사"],
  ["typecheck", "타입 검사"],
  ["stack trace", "오류 추적 기록"],
  ["round trip", "왕복"],
  ["round-trip", "왕복"],
  ["dry run", "예행 실행"],
  ["rate limit", "요청 제한"],
  ["merge conflict", "병합 충돌"],
  ["edge case", "예외 상황"],
  ["breaking change", "호환성 깨지는 변경"],
  ["readme", "설명 문서"],
  ["env", "환경 설정"],
  ["footer", "하단 영역"],
  ["header", "상단 영역"],
  ["sources", "출처"],
  ["source", "출처"],
  ["response", "응답"],
  ["request", "요청"],
  ["example", "예시"],
  ["exit", "종료 코드"],
  ["mp3", "음성 파일"],
  ["wav", "음성 파일"],
  ["ogg", "음성 파일"],
  ["khz", "킬로헤르츠"],
  ["js", "자바스크립트"],
  ["brew", "패키지 관리자"],
  ["latency", "지연 시간"],
  ["throughput", "처리량"],
  ["stt", "음성 인식"],
  ["tts", "음성 합성"],
  ["asr", "음성 인식"],
  ["whisper", "음성 인식 모델"],
  ["ffmpeg", "오디오 변환 도구"],
  ["atempo", "배속 처리"],
  ["transcription", "받아쓰기"],
  ["transcript", "받아쓴 내용"],
  ["transcribe", "받아쓰기"],
  ["transcribed", "받아쓰기 완료"],
  ["pid", "프로세스 번호"],
  ["cli", "명령줄 도구"],
  ["api", "연동 규격"],
  ["sdk", "개발 도구"],
  ["mcp", "도구 연동 규격"],
  ["url", "주소"],
  ["repo", "저장소"],
  ["repository", "저장소"],
  ["commit", "변경 저장"],
  ["branch", "작업 갈래"],
  ["merge", "병합"],
  ["rebase", "이력 재정렬"],
  ["diff", "변경 내역"],
  ["patch", "수정본"],
  ["rollback", "복구"],
  ["revert", "복구"],
  ["deploy", "배포"],
  ["deployment", "배포"],
  ["build", "빌드"],
  ["lint", "코드 점검"],
  ["linter", "코드 점검 도구"],
  ["test", "테스트"],
  ["tests", "테스트"],
  ["passed", "통과"],
  ["passing", "통과"],
  ["pass", "통과"],
  ["failed", "실패"],
  ["failing", "실패"],
  ["failure", "실패"],
  ["fail", "실패"],
  ["verify", "검증"],
  ["verified", "검증 완료"],
  ["verification", "검증"],
  ["clear", "정리"],
  ["reset", "초기화"],
  ["retry", "재시도"],
  ["fetch", "조회"],
  ["parse", "해석"],
  ["render", "표시"],
  ["install", "설치"],
  ["update", "갱신"],
  ["upgrade", "업그레이드"],
  ["migrate", "이전"],
  ["migration", "이전 작업"],
  ["validate", "검사"],
  ["sanitize", "정제"],
  ["debug", "문제 추적"],
  ["refactor", "구조 정리"],
  ["config", "설정"],
  ["configuration", "설정"],
  ["configured", "설정 완료"],
  ["setting", "설정"],
  ["settings", "설정"],
  ["default", "기본값"],
  ["timeout", "시간 초과"],
  ["cache", "임시 저장소"],
  ["queue", "대기열"],
  ["thread", "대화 갈래"],
  ["channel", "채널"],
  ["session", "세션"],
  ["bridge", "연결 프로그램"],
  ["runtime", "실행 환경"],
  ["restart", "재시작"],
  ["reboot", "재시작"],
  ["process", "프로세스"],
  ["server", "서버"],
  ["client", "클라이언트"],
  ["provider", "공급 모듈"],
  ["handler", "처리 모듈"],
  ["helper", "보조 모듈"],
  ["module", "모듈"],
  ["function", "함수"],
  ["parameter", "설정 항목"],
  ["payload", "전달 내용"],
  ["schema", "데이터 형식"],
  ["logs", "기록"],
  ["log", "기록"],
  ["stdout", "표준 출력"],
  ["stderr", "오류 출력"],
  ["fallback", "대체 경로"],
  ["baseline", "기준선"],
  ["snapshot", "현재 상태 사본"],
  ["upstream", "원본 저장소"],
  ["downstream", "하위 사용처"],
  ["enabled", "켜짐"],
  ["disabled", "꺼짐"],
  ["true", "참"],
  ["false", "거짓"],
  ["null", "빈 값"],
  ["ok", "정상"],
  ["run", "실행"],
  ["bun", "실행 도구"],
  ["npm", "패키지 도구"],
  ["npx", "패키지 도구"],
  ["node", "실행 도구"],
  ["git", "형상 관리 도구"],
  ["curl", "요청 도구"],
  ["python", "파이썬"],
  ["python3", "파이썬"],
  ["sqlite", "데이터베이스"],
  ["discord", "디스코드"],
  ["claude", "클로드"]
];

/** Dotted product names must resolve before the filename pattern claims them. */
const PRODUCT_TERMS = [
  ["whisper.cpp", "음성 인식 엔진"],
  ["node.js", "실행 환경"],
  ["next.js", "웹 프레임워크"]
];

/** English section headings Claude emits in summaries. */
const HEADING_TERMS = [
  ["completed work", "완료한 작업"],
  ["manual qa", "직접 확인"],
  ["next action", "다음 할 일"],
  ["remaining", "남은 일"],
  ["cleanup", "정리할 것"],
  ["blocked", "막힌 부분"],
  ["risk", "주의할 점"],
  ["done", "완료"],
  ["implemented", "구현함"],
  ["changed", "변경함"],
  ["added", "추가함"],
  ["fixed", "고침"]
];

// A Korean particle attaches straight onto a Latin word ("rollback이"), so the
// trailing guard rejects only word characters, never Hangul.
const COMPILED_TERMS = [...PRODUCT_TERMS, ...HEADING_TERMS, ...SPOKEN_TERMS].map(([term, spoken]) => [
  new RegExp(`(?<![\\w가-힣])${escapeRegExp(term)}(?!\\w)`, "gi"),
  spoken
]);

const COMPILED_PRODUCT_TERMS = PRODUCT_TERMS.map(([term, spoken]) => [
  new RegExp(`(?<![\\w가-힣])${escapeRegExp(term)}(?!\\w)`, "gi"),
  spoken
]);

// Every substitution is fenced so the particle pass can tell a noun this module
// produced from ordinary Korean. Without the fence a global rule rewrites real
// words that merely end in a particle syllable ("효과" -> "효와", "있는" -> "있은").
const MARK_START = "\u0002";
const MARK_END = "\u0003";

function marked(spoken) {
  return `${MARK_START}${spoken}${MARK_END}`;
}

/**
 * @param {string} text Korean speech script that may still contain Latin jargon.
 * @returns {string} Script safe to hand to a Korean TTS voice.
 */
export function koreanizeSpeechTerms(text) {
  const source = typeof text === "string" ? text : "";
  if (!source.trim()) {
    return "";
  }

  let result = source.replace(new RegExp(`[${MARK_START}${MARK_END}]`, "g"), "").replace(DASH_PATTERN, ", ");

  for (const [pattern, spoken] of COMPILED_PRODUCT_TERMS) {
    result = result.replace(pattern, marked(spoken));
  }

  result = result
    .replace(COMMAND_LINE_PATTERN, marked("검증 명령"))
    .replace(TIME_OF_DAY_PATTERN, spokenTimeOfDay)
    .replace(BYTE_SIZE_PATTERN, spokenByteSize)
    .replace(MILLISECOND_PATTERN, `$1${marked("밀리초")}`)
    .replace(SECONDS_PATTERN, `$1${marked("초")}`)
    .replace(MULTIPLIER_PATTERN, `$1${marked("배")}`)
    .replace(UPPER_SNAKE_PATTERN, marked("설정값"))
    .replace(FILE_NAME_PATTERN, spokenFileName)
    .replace(IDENTIFIER_PATTERN, marked("관련 코드"));

  for (const [pattern, spoken] of COMPILED_TERMS) {
    result = result.replace(pattern, marked(spoken));
  }

  // Unknown Latin words are left alone: they are usually product or screen names,
  // and replacing them with a generic noun loses more than it gains. Particles are
  // fixed after collapsing, because merging "코드 파일과 코드 파일" into a plural
  // changes the noun the particle has to agree with.
  return unmark(fixKoreanParticles(collapseSpeechSpacing(result)));
}

function unmark(text) {
  return String(text)
    .replace(new RegExp(`[${MARK_START}${MARK_END}]`, "g"), "")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

const HANGUL_BASE = 0xac00;
const HANGUL_LAST = 0xd7a3;
const JONGSEONG_COUNT = 28;

/** particle -> [form after a final consonant, form after a vowel] */
const PARTICLE_PAIRS = new Map([
  ["이", ["이", "가"]],
  ["가", ["이", "가"]],
  ["은", ["은", "는"]],
  ["는", ["은", "는"]],
  ["을", ["을", "를"]],
  ["를", ["을", "를"]],
  ["과", ["과", "와"]],
  ["와", ["과", "와"]],
  ["으로", ["으로", "로"]],
  ["로", ["으로", "로"]]
]);

const MARKED_NOUN_PARTICLE_PATTERN = new RegExp(
  `${MARK_START}([^${MARK_END}]*)${MARK_END}(으로|로|이|가|은|는|을|를|과|와)(?![가-힣])`,
  "g"
);

/**
 * Replacing a Latin noun with a Korean one can leave the wrong particle behind
 * ("코드 파일가"). Only a particle that directly follows a noun this module
 * produced is corrected — ordinary Korean words ending in the same syllable
 * ("효과", "있는") are never touched.
 */
function fixKoreanParticles(text) {
  return String(text).replace(MARKED_NOUN_PARTICLE_PATTERN, (match, noun, particle) => {
    const lastSyllable = noun.slice(-1);
    if (!isHangulSyllable(lastSyllable)) {
      return match;
    }
    return `${MARK_START}${noun}${MARK_END}${agreeingParticle(particle, lastSyllable)}`;
  });
}

function agreeingParticle(particle, lastSyllable) {
  const pair = PARTICLE_PAIRS.get(particle);
  if (!pair) {
    return particle;
  }
  const [withFinal, withoutFinal] = pair;
  return hasFinalConsonant(lastSyllable) ? withFinal : withoutFinal;
}

function isHangulSyllable(syllable) {
  const code = syllable.codePointAt(0);
  return code >= HANGUL_BASE && code <= HANGUL_LAST;
}

function hasFinalConsonant(syllable) {
  const code = syllable.codePointAt(0);
  if (code < HANGUL_BASE || code > HANGUL_LAST) {
    return false;
  }
  return (code - HANGUL_BASE) % JONGSEONG_COUNT !== 0;
}

function spokenTimeOfDay(match, hour, minute) {
  const numericHour = Number(hour);
  const numericMinute = Number(minute);
  if (!Number.isFinite(numericHour) || numericHour > 23 || numericMinute > 59) {
    return match;
  }
  return `${numericHour}시 ${marked(`${numericMinute}분`)}`;
}

function spokenByteSize(match, amount, unit) {
  const spokenUnit = { kb: "킬로바이트", mb: "메가바이트", gb: "기가바이트" }[String(unit).toLowerCase()];
  return spokenUnit ? `${amount}${marked(spokenUnit)}` : match;
}

function spokenFileName(match, extension) {
  const kind = FILE_KIND_BY_EXTENSION.get(String(extension).toLowerCase());
  return kind ? marked(kind) : match;
}

/** Generic nouns the lexicon substitutes in; distinct sources can collide on one. */
const GENERIC_NOUNS = "관련 코드|설정값|관련 파일|검증 명령|[가-힣]+ 파일|실행 스크립트";
const FENCED_NOUN = `${MARK_START}(${GENERIC_NOUNS})${MARK_END}`;

// Adjacent substitutions with no connector are a stutter, so one mention is kept.
const REPEATED_NOUN_PATTERN = new RegExp(`${FENCED_NOUN}(?:\\s+${MARK_START}\\1${MARK_END})+`, "g");
// Two different filenames both become "코드 파일". Listed with a connector they are
// still two things, so they collapse into a single plural mention.
const CONJOINED_NOUN_PATTERN = new RegExp(`${FENCED_NOUN}(?:\\s*(?:과|와|,)\\s*${MARK_START}\\1${MARK_END})+`, "g");

function collapseSpeechSpacing(text) {
  return String(text)
    .replace(REPEATED_NOUN_PATTERN, `${MARK_START}$1${MARK_END}`)
    .replace(CONJOINED_NOUN_PATTERN, `${MARK_START}$1들${MARK_END}`)
    .replace(new RegExp(`${MARK_START}설정값${MARK_END}\\s*값`, "g"), marked("설정값"))
    // "config.json 파일" already carries 파일 in its replacement ("설정 파일 파일").
    .replace(new RegExp(`(${MARK_START}[가-힣]+ 파일${MARK_END})\\s+파일`, "g"), "$1")
    // Blocks joined without a separator run sentences together ("확인할게.로직은").
    .replace(/([.!?])(?=[가-힣])/g, "$1 ")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/([,.])\1+/g, "$1")
    .replace(/,\s*\./g, ".")
    .trim();
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
