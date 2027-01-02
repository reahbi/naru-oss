/**
 * naru (2026-12-10): the words people use for an AI or a model — “소넷”, “제미나이 네온”, “codex” — and
 * how one becomes a model of this computer's list. The voice secretary hears them in “…(으)로” (“안티그레이비티
 * 네온으로 작업 시작해 줘”, secretary.spoken-model.ts); a schedule takes them as the model the user named for
 * the work (“내일 8시에 소넷으로 정리해 줘”, scheduled-messages/schedule-models.ts).
 *
 * Only the AI family and a model word are recognised. Turning the word into a real value (`gemini-4-neon`)
 * happens against the computer's own model list ([matchModel]), so a list that changes needs no table edit.
 *
 * Everything here is a pure function.
 */

export type ModelProvider = 'claude' | 'codex' | 'gemini' | 'cursor' | 'opencode';

export const PROVIDER_SAY: Record<ModelProvider, string> = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', cursor: 'Cursor', opencode: 'OpenCode' };

/** Words for an AI family. naru runs the Antigravity CLI (agy) under the family name `gemini` (docs/specs/gemini-agy.md). */
export const PROVIDER_WORDS: Array<{ provider: ModelProvider; words: string[] }> = [
  { provider: 'gemini', words: ['안티\\s?그레이비티', '안티\\s?그래비티', '앤티\\s?그레이비티', '앤티\\s?그래비티', 'anti\\s?gravity', 'agy', '제미나이', '제미니', 'gemini'] },
  { provider: 'codex', words: ['코덱스', 'codex', '챗\\s?지피티', '챗\\s?gpt', 'chat\\s?gpt', '지피티', 'gpt'] },
  { provider: 'claude', words: ['클로드', 'claude'] },
  { provider: 'cursor', words: ['커서', 'cursor'] },
  { provider: 'opencode', words: ['오픈\\s?코드', 'open\\s?code'] },
];

/** Model word → (the word looked up in the list, the family when none was named, the name read back). */
export const MODEL_WORDS: Array<{ token: string; provider: ModelProvider; say: string; words: string[] }> = [
  { token: 'neon', provider: 'gemini', say: 'Neon', words: ['네온', 'neon'] },
  { token: 'carbon', provider: 'gemini', say: 'Carbon', words: ['카본', 'carbon'] },
  { token: 'hydrogen', provider: 'gemini', say: 'Hydrogen', words: ['하이드로젠', '하이드로겐', 'hydrogen'] },
  { token: 'argon', provider: 'gemini', say: 'Argon', words: ['아르곤', 'argon'] },
  { token: 'opus', provider: 'claude', say: 'Opus', words: ['오퍼스', '오푸스', '오프스', 'opus'] },
  { token: 'sonnet', provider: 'claude', say: 'Sonnet', words: ['소넷', '쏘넷', 'sonnet'] },
  { token: 'haiku', provider: 'claude', say: 'Haiku', words: ['하이쿠', 'haiku'] },
  { token: 'fable', provider: 'claude', say: 'Fable', words: ['페이블', 'fable'] },
  { token: 'mythos', provider: 'claude', say: 'Mythos', words: ['미토스', '미소스', '미쏘스', 'mythos'] },
  { token: 'astra', provider: 'codex', say: 'Astra', words: ['아스트라', 'astra'] },
  { token: 'sol', provider: 'codex', say: 'Sol', words: ['sol'] },
  { token: 'terra', provider: 'codex', say: 'Terra', words: ['테라', 'terra'] },
  { token: 'luna', provider: 'codex', say: 'Luna', words: ['루나', 'luna'] },
  { token: 'composer', provider: 'cursor', say: 'Composer', words: ['컴포저', 'composer'] },
  { token: 'grok', provider: 'cursor', say: 'Grok', words: ['그록', 'grok'] },
  { token: 'kimi', provider: 'cursor', say: 'Kimi', words: ['키미', 'kimi'] },
  { token: 'deepseek', provider: 'opencode', say: 'DeepSeek', words: ['딥\\s?시크', 'deep\\s?seek'] },
  { token: 'glm', provider: 'opencode', say: 'GLM', words: ['지엘엠', 'glm'] },
];

export const alternation = (xs: string[]) => xs.join('|');
export const PROVIDER_PATTERN = alternation(PROVIDER_WORDS.flatMap((p) => p.words));
export const MODEL_PATTERN = alternation(MODEL_WORDS.flatMap((m) => m.words));

/** The AI family a text starts with. */
export function providerOf(text: string): ModelProvider | null {
  for (const p of PROVIDER_WORDS) if (new RegExp(`^(?:${alternation(p.words)})`, 'i').test(text)) return p.provider;
  return null;
}

/** Korean “솔” only counts as Codex Sol when a Codex/GPT family word was already named (“솔로” alone is music/solo). */
const CODEX_SOL_KO: (typeof MODEL_WORDS)[number] = { token: 'sol', provider: 'codex', say: 'Sol', words: ['솔'] };

/** The first model word anywhere in a text. */
export function modelWordOf(text: string, provider?: ModelProvider | null): (typeof MODEL_WORDS)[number] | null {
  for (const m of MODEL_WORDS) if (new RegExp(`(?:${alternation(m.words)})`, 'i').test(text)) return m;
  if (provider === 'codex' && /(?:^|\s|[0-9])솔(?![가-힣])/.test(text.trim())) return CODEX_SOL_KO;
  return null;
}

export type NamedModel = {
  provider: ModelProvider;
  /** The model word (lowercase English, looked up in the list's values and names); null: the family's default model. */
  token: string | null;
  /** The name read back (“Gemini Neon”). */
  say: string;
};

/** Word boundary: not after a Hangul syllable, a Latin letter or a digit (“스커서” is not “커서”). */
const BOUNDARY = '(?<![가-힣a-z0-9])';
const FAMILY_RE = new RegExp(`${BOUNDARY}(?:${PROVIDER_PATTERN})`, 'i');

/**
 * The AI and model a short text names, as a person writes it for a schedule or a setting:
 * “sonnet”, “Claude Sonnet”, “제미나이 네온”, “codex”. Unlike the secretary's spoken form it needs
 * no “(으)로”. Null when it names neither a family nor a model word.
 */
export function namedModel(text: string | null | undefined): NamedModel | null {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  const family = raw.match(FAMILY_RE);
  const named = family ? providerOf(family[0]) : null;
  const rest = family ? `${raw.slice(0, family.index)} ${raw.slice((family.index ?? 0) + family[0].length)}` : raw;
  const model = modelWordOf(rest, named);
  const provider = named ?? model?.provider ?? null;
  if (!provider) return null;
  const say = model ? `${PROVIDER_SAY[named ?? model.provider]} ${model.say}` : PROVIDER_SAY[provider];
  return { provider, token: model?.token ?? null, say };
}

/**
 * The model value in one family's list that a word names: among the values and names that contain it, the
 * `preferred` one when it is among them (the default model the user chose — “오퍼스” then means their
 * `opus[1m]`), else the first in list order. Orchestrator bundles (`gemini-pro-orchestrator-neon`) come last:
 * what was said is a model. Null when nothing matches.
 */
export function matchModel(
  options: Array<{ value: string; label?: string | null }>,
  token: string | null,
  preferred?: string | null,
): string | null {
  if (!token) return null;
  const t = token.toLowerCase();
  const hits = options.filter((o) => `${o.value} ${o.label ?? ''}`.toLowerCase().includes(t));
  if (preferred && hits.some((o) => o.value === preferred)) return preferred;
  const plain = hits.filter((o) => !/orchestrator/i.test(`${o.value} ${o.label ?? ''}`));
  return (plain[0] ?? hits[0])?.value ?? null;
}
