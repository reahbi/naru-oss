/**
 * naru (docs/specs/codex-parity.md G3): the Git panel's "AI commit message", from any of the three AIs.
 *
 * It used to run a whole chat turn and read an old message shape (`claude-response`) no runtime
 * sends any more, so every AI fell back to "chore: update files". Now it is one tool-free question
 * through the background AI's one-shot path (one-shot.service): the AI the panel names — Claude,
 * Codex or Gemini — or, for any other name (Cursor …), the background AI order (Settings › 새 대화 기본 AI
 * first, then the next signed-in one if the first fails). A light model each, a time limit, and the
 * old cleanup and fallback message.
 */
import type { OneShotRunner } from '@/modules/providers/services/one-shot.service.js';
import type { LLMProvider } from '@/shared/types.js';

export type CommitMessageAi = 'claude' | 'gemini' | 'codex';
const AIS: readonly CommitMessageAi[] = ['claude', 'gemini', 'codex'];
const isAi = (value: unknown): value is CommitMessageAi => typeof value === 'string' && (AIS as readonly string[]).includes(value);

/** The light model of each AI (the flow summary's), overridable like the summary's. */
export const COMMIT_MESSAGE_MODELS: Record<CommitMessageAi, string> = {
  claude: 'claude-haiku-5-5',
  gemini: 'gemini-4-neon-low',
  codex: 'gpt-6.2-sol',
};
export const COMMIT_MESSAGE_TIMEOUT_MS = 90_000;
const DIFF_MAX = 4000;

export const COMMIT_MESSAGE_SYSTEM = 'You write git commit messages. You get a list of changed files and their diffs and answer with the commit message only — no tools, no markdown, no code blocks, no explanation.';

export function commitMessagePrompt(files: string[], diffContext: string): string {
  return `Generate a conventional commit message for these changes.

REQUIREMENTS:
- Format: type(scope): subject
- Include body explaining what changed and why
- Types: feat, fix, docs, style, refactor, perf, test, build, ci, chore
- Subject under 50 chars, body wrapped at 72 chars
- Focus on user-facing changes, not implementation details
- Consider what's being added AND removed
- Return ONLY the commit message (no markdown, explanations, or code blocks)

FILES CHANGED:
${files.map((f) => `- ${f}`).join('\n')}

DIFFS:
${diffContext.substring(0, DIFF_MAX)}

Generate the commit message:`;
}

/**
 * Cleans the AI-generated commit message by removing markdown, code blocks, and extra formatting.
 */
export function cleanCommitMessage(text: string): string {
  if (!text || !text.trim()) return '';
  let cleaned = text.trim();
  // Remove markdown code blocks
  cleaned = cleaned.replace(/```[a-z]*\n/g, '');
  cleaned = cleaned.replace(/```/g, '');
  // Remove markdown headers
  cleaned = cleaned.replace(/^#+\s*/gm, '');
  // Remove leading/trailing quotes
  cleaned = cleaned.replace(/^["']|["']$/g, '');
  // Keep subject + body; just fold extra blank lines
  cleaned = cleaned.replace(/\n{3,}/g, '\n\n');
  // Remove any explanatory text before the actual commit message
  const conventionalCommitMatch = cleaned.match(/(feat|fix|docs|style|refactor|perf|test|build|ci|chore)(\(.+?\))?:.+/s);
  if (conventionalCommitMatch) cleaned = cleaned.substring(cleaned.indexOf(conventionalCommitMatch[0]));
  return cleaned.trim();
}

export const fallbackCommitMessage = (count: number) => `chore: update ${count} file${count !== 1 ? 's' : ''}`;

export type CommitMessageDeps = {
  runOneShot: OneShotRunner;
  /** The background AI order, best first (aux-health); used when the panel names no AI that can answer here. */
  auxOrder: () => CommitMessageAi[];
  /** Records how each AI did (aux-health); tests may leave it out. */
  health?: { failure(provider: string, error: unknown): void; success(provider: string): void };
  timeoutMs?: number;
  log?: (line: string) => void;
};

/** The AIs to ask, in order: the one the panel names, else the first two of the background order. */
export function commitMessageAis(provider: unknown, auxOrder: () => CommitMessageAi[]): CommitMessageAi[] {
  if (isAi(provider)) return [provider];
  const order = auxOrder().filter(isAi);
  return (order.length ? order : ['claude' as const]).slice(0, 2);
}

const modelFor = (ai: CommitMessageAi) => {
  const fromEnv = process.env[`GIT_COMMIT_MESSAGE_${ai.toUpperCase()}_MODEL`]?.trim();
  return fromEnv || COMMIT_MESSAGE_MODELS[ai];
};

/** Asks an AI for the message; any failure (or an empty answer) gives the fallback message. */
export async function generateCommitMessage(
  input: { files: string[]; diffContext: string; provider: unknown },
  deps: CommitMessageDeps,
): Promise<{ message: string; provider: CommitMessageAi | null }> {
  const prompt = commitMessagePrompt(input.files, input.diffContext);
  const log = deps.log ?? ((line: string) => console.warn(line));
  for (const ai of commitMessageAis(input.provider, deps.auxOrder)) {
    try {
      const answer = await deps.runOneShot({
        provider: ai as LLMProvider,
        model: modelFor(ai),
        ...(ai === 'codex' ? { effort: 'low', serviceTier: 'fast' as const } : {}),
        system: COMMIT_MESSAGE_SYSTEM,
        prompt,
        timeoutMs: deps.timeoutMs ?? COMMIT_MESSAGE_TIMEOUT_MS,
      });
      deps.health?.success(ai);
      const message = cleanCommitMessage(answer.text);
      if (message) return { message, provider: ai };
      log(`[git] ${ai} gave no usable commit message`);
    } catch (error) {
      deps.health?.failure(ai, error);
      log(`[git] commit message from ${ai} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { message: fallbackCommitMessage(input.files.length), provider: null };
}
