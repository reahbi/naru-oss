// naru (docs/specs/memory.md §4.3): the rules a save or a forget must pass, decided by code.

/**
 * The user asked for this turn's memory change: their own message (never the AI's words) says
 * remember / forget / from now on. Spec §4.3 also lists "바꿔"; alone it is too common
 * ("이 색 바꿔") to mark a save as the user's, so it counts only next to 기억 · 앞으로.
 */
const USER_COMMAND_RE = /기억|잊어|잊지\s*마|잊으|앞으로(?:는)?|remember|forget|from now on|keep in mind|don'?t forget|memorize/i;

export function isUserCommand(prompt: string | null | undefined): boolean {
  return typeof prompt === 'string' && USER_COMMAND_RE.test(userWordsOnly(prompt));
}

/**
 * What the person typed, without what they pasted (outside text: a pasted page saying
 * "remember…" is not the user's command), naru's wrapped context, or code blocks (§4.3 · §5.3).
 * The mailbox's fenced outside text goes too (security-hardening B5): `<naru-external>` from
 * older conversations and `<naru-external-9f3a2c1b>` with its random tail. A fence whose end
 * was cut off (a clipped first message) takes the rest of the text with it.
 */
export function userWordsOnly(text: string): string {
  return String(text ?? '')
    .replace(/<pasted_content[^>]*>[\s\S]*?<\/pasted_content[^>]*>/gi, ' ')
    .replace(/<naru_context>[\s\S]*?<\/naru_context>/gi, ' ')
    .replace(/<naru-external(-[0-9a-z]+)?(?=[\s>])[^>]*>[\s\S]*?<\/naru-external\1\s*>/gi, ' ')
    .replace(/<naru-external(?:-[0-9a-z]+)?(?=[\s>])[^>]*>[\s\S]*$/i, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Tools whose result is text from outside (§4.3, §10 critical item 2): the web, a browser, the mailbox,
 * any MCP server that is not naru's own. One such result marks the whole conversation.
 */
const OUTSIDE_TOOL_RE = /(?:^|[_\W])(?:web|fetch|browser|browse|url|http|aside|chrome|mailbox|slack|gmail|notion|drive|youtube|reddit|playwright|puppeteer)(?:$|[_\W])/i;

export function isOutsideTool(canonicalName: string): boolean {
  const name = canonicalName || '';
  if (/^mcp__naru__/.test(name)) return /^mcp__naru__(?:browser_|mailbox_|phone_)/.test(name);
  if (/^mcp__/.test(name)) return true;
  return OUTSIDE_TOOL_RE.test(name) || /^(?:WebFetch|WebSearch)$/.test(name);
}

/**
 * A progress log (§4.3): what shipped, finished or was fixed, with dates or commits, and no rule,
 * reason, trap or open question. Those belong in docs/STATUS.md and git.
 */
const DONE_RE = /완료|끝냈|끝남|고쳤|고침|출시|배포|합쳤|머지|커밋|올렸|shipped|merged|released|deployed|fixed|done|completed|committed/i;
const DATE_OR_COMMIT_RE = /\b\d{4}-\d{2}-\d{2}\b|\b[0-9a-f]{7,40}\b|\bv\d+\.\d+/i;
const KEEP_RE = /why:|how to apply|이유|때문|함정|주의|말 것|하지 말|안 된다|않는다|금지|항상|매번|반드시|대신|기다림|물어|never|always|must|avoid|because|instead|don'?t|do not|trap|pitfall|waiting/i;

export function looksLikeProgressLog(description: string, body: string): boolean {
  const text = `${description}\n${body}`;
  return DONE_RE.test(text) && DATE_OR_COMMIT_RE.test(text) && !KEEP_RE.test(text);
}

/** Core words: letters/digits runs of 2+ (Hangul included), lower-cased, minus a few fillers. */
const STOP = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'not', 'use', 'when', '것', '수', '때', '등', '및', '그', '이', '저']);
function coreWords(text: string): Set<string> {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [];
  return new Set(words.filter((w) => !STOP.has(w)));
}

/** Share of the smaller set's core words found in the other (0..1). */
export function overlap(a: string, b: string): number {
  const x = coreWords(a);
  const y = coreWords(b);
  if (x.size < 3 || y.size < 3) return 0;
  const [small, big] = x.size <= y.size ? [x, y] : [y, x];
  // Korean particles and endings ride on the word ("링크를", "커밋하면"): a word counts when the
  // other side has it or a word starting with it (2+ characters either way).
  const bigList = [...big];
  const has = (w: string) => big.has(w) || bigList.some((v) => (v.length > w.length ? v.startsWith(w) : w.startsWith(v)));
  let hit = 0;
  for (const w of small) if (has(w)) hit += 1;
  return hit / small.size;
}

export const OVERLAP_LIMIT = 0.8;
