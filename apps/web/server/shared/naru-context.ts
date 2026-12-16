/**
 * naru (docs/specs/naru-turn.md §4.6, provider-parity step 3 · 4): text naru puts
 * in front of a prompt for an AI that has no per-conversation instruction slot
 * (agy) or no hook to slip a note in (Codex, Gemini) — naru's instructions and
 * the notes that arrived while the conversation rested. It is wrapped in
 * <naru_context> so every place that shows a transcript back (the chat, the
 * title, the flow, the secretary, search) can take it out again: the user never
 * wrote it.
 */
const NARU_CONTEXT_PATTERN = /\s*<naru_context>[\s\S]*?<\/naru_context>\s*/g;

export function wrapNaruContext(context: string | null | undefined, prompt: string): string {
  const body = (context ?? '').trim();
  return body ? `<naru_context>\n${body}\n</naru_context>\n\n${prompt}` : prompt;
}

export function stripNaruContext(text: string): string {
  if (!text || !text.includes('<naru_context>')) return text;
  return text.replace(NARU_CONTEXT_PATTERN, ' ').trim();
}
