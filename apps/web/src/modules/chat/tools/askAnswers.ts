/**
 * naru: the answers of a live ask-the-user call. The server folds them into the call's
 * input when it reads a transcript (server/shared/message-unification.ts), but a live
 * turn only has Claude's acknowledgement in the result —
 * `Your questions have been answered: "<question>"="<answer>". …` — so without this the
 * card said "Skipped" right after the person picked, until the chat was reloaded.
 */
export function answersFromResult(result: unknown): Record<string, string> {
  const structured = (result as { toolUseResult?: { answers?: Record<string, unknown> } } | null)?.toolUseResult?.answers;
  if (structured && typeof structured === 'object') {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(structured)) {
      if (typeof v === 'string' && v.trim()) out[k] = v;
    }
    if (Object.keys(out).length > 0) return out;
  }
  const content = (result as { content?: unknown } | null)?.content;
  const text = typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('\n')
      : '';
  if (!text.includes('questions have been answered')) return {};
  const answers: Record<string, string> = {};
  for (const match of text.matchAll(/"([^"]+)"\s*=\s*"([^"]*)"/g)) answers[match[1]] = match[2];
  return answers;
}

/** The call's input with the live answers added, when it carries none of its own. */
export function withLiveAnswers<T>(input: T, result: unknown): T {
  if (!input || typeof input !== 'object' || !Array.isArray((input as { questions?: unknown }).questions)) return input;
  const own = (input as { answers?: Record<string, unknown> }).answers;
  if (own && Object.keys(own).length > 0) return input;
  const answers = answersFromResult(result);
  return Object.keys(answers).length > 0 ? { ...input, answers } : input;
}
