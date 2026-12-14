import i18n from '@/modules/i18n/config';
import type { ChatMessage } from '@/shared/types';

export type DeriveNextPromptHintInput = {
  messages: ChatMessage[];
  isLoading: boolean;
  sdkSuggestion?: string | null;
  language?: string;
  enabled?: boolean;
};

const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'edit_file', 'write_file', 'apply_patch']);
const SHELL_TOOLS = new Set(['Bash', 'bash', 'run_command', 'shell', 'exec_command']);
const PLAN_TOOLS = new Set(['ExitPlanMode', 'exit_plan_mode']);

function isKorean(language?: string): boolean {
  return (language || 'ko').toLowerCase().startsWith('ko');
}

function readToolName(message: ChatMessage): string {
  const raw = (message as { toolName?: unknown }).toolName;
  return typeof raw === 'string' ? raw : '';
}

function isToolError(message: ChatMessage): boolean {
  const result = (message as { toolResult?: { isError?: unknown } | null }).toolResult;
  return Boolean(result && result.isError === true);
}

/**
 * naru (T7-1, docs/specs/desktop-ux-upgrades.md): picks a quiet one-line next
 * step shown in an empty composer (`→` or click fills it without sending).
 *
 * Claude provides its own `prompt_suggestion` via the SDK; for Gemini, Codex,
 * or turns where no SDK suggestion arrived, deterministic cues from the last
 * turn fill the gap at zero token cost.
 */
export function deriveNextPromptHint({
  messages,
  isLoading,
  sdkSuggestion,
  language = 'ko',
  enabled = true,
}: DeriveNextPromptHintInput): string | null {
  if (!enabled || isLoading) {
    return null;
  }

  const trimmedSdk = typeof sdkSuggestion === 'string' ? sdkSuggestion.trim() : '';
  if (trimmedSdk) {
    return trimmedSdk;
  }

  if (!messages.length) {
    return null;
  }

  // Inspect only the latest turn (everything after the most recent user prompt).
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.type === 'user') {
      lastUserIdx = i;
      break;
    }
  }
  const tail = lastUserIdx >= 0 ? messages.slice(lastUserIdx + 1) : messages.slice(-12);
  if (!tail.length) {
    return null;
  }

  const ko = isKorean(language);
  let sawPlan = false;
  let sawShellError = false;
  let sawEdit = false;
  let sawCommitMention = false;

  for (const msg of tail) {
    if (msg.isToolUse) {
      const tool = readToolName(msg);
      if (PLAN_TOOLS.has(tool)) sawPlan = true;
      if (EDIT_TOOLS.has(tool)) sawEdit = true;
      if (SHELL_TOOLS.has(tool)) {
        if (isToolError(msg)) sawShellError = true;
        const inputText = typeof msg.toolInput === 'string' ? msg.toolInput : JSON.stringify(msg.toolInput ?? '');
        if (/\bgit\s+commit\b/i.test(inputText)) sawCommitMention = true;
      }
    } else if (msg.type === 'assistant' && typeof msg.content === 'string') {
      if (/\bgit\s+commit\b|\uCEE4\uBC0B\uD588|\uCEE4\uBC0B \uC644\uB8CC|committed\b/i.test(msg.content)) {
        sawCommitMention = true;
      }
    }
  }

  const lng = ko ? 'ko' : 'en';
  if (sawPlan) {
    return i18n.t('chat:input.promptHintPlan', { lng, defaultValue: 'Go ahead with this plan' });
  }
  if (sawShellError) {
    return i18n.t('chat:input.promptHintFixError', { lng, defaultValue: 'Check and fix the failing error' });
  }
  if (sawEdit && !sawCommitMention) {
    return i18n.t('chat:input.promptHintCommit', { lng, defaultValue: 'Review the changes and commit' });
  }
  return null;
}
