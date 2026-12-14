import type { ChatMessage } from '@/shared/types';

/** naru (M4, docs/specs/kanban.md §3): card bookkeeping is not part of the conversation. */
export const NARU_CARD_TOOL = 'mcp__naru__update_card';
/** naru (M5): shown as a file card (tools/naru/SharedFileCard), not hidden. */
export const NARU_SEND_FILE_TOOL = 'mcp__naru__send_file';
/** naru (M5): a voice turn's spoken answer, shown as a play button (voice-reply/VoiceReplyCard). */
export const NARU_SPEAK_TOOL = 'mcp__naru__speak';
/** naru (M13): a login Claude handed to the user, shown as a card (tools/naru/BrowserLoginCard). */
export const NARU_BROWSER_LOGIN_TOOL = 'mcp__naru__request_browser_login';
/** naru: work handed to another AI, shown as a folded card with its live state (transcript/CrossAgents RunAgentCard). */
export const NARU_RUN_AGENT_TOOL = 'mcp__naru__run_agent';

const inputText = (input: unknown): string => {
  if (typeof input === 'string') return input;
  try {
    return JSON.stringify(input ?? '');
  } catch {
    return '';
  }
};

/**
 * Tool rows the chat leaves out: Claude's `update_card` calls and the
 * ToolSearch that loads naru's own tools (update_card, send_file). Live stream and reloaded history both pass
 * through the same message list, so one filter covers both.
 */
export function isNaruHiddenToolMessage(message: ChatMessage): boolean {
  if (!message.isToolUse) return false;
  if (message.toolName === NARU_CARD_TOOL) return true;
  if (message.toolName !== 'ToolSearch') return false;
  const query = inputText(message.toolInput);
  return query.includes('update_card') || query.includes('mcp__naru__');
}
