import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRight } from 'lucide-react';

import type {
  ChatMessage,
  ClaudePermissionSuggestion,
  DiffLine,
  LLMProvider,
  PermissionGrantResult,
  Project,
  ToolGroupItem,
} from '@/shared/types';
import { Markdown } from '@/modules/chat/transcript/Markdown';
import MessageComponent from '@/modules/chat/transcript/MessageComponent';
import { getToolFacts } from '@/modules/chat/utils/turnLine';
import { isToolGroupItem } from '@/modules/chat/utils/toolGrouping';

type TurnStepRowProps = {
  item: ChatMessage | ToolGroupItem;
  prevMessage: ChatMessage | null;
  createDiff: (oldStr: string, newStr: string) => DiffLine[];
  getMessageKey: (message: ChatMessage) => string;
  onFileOpen?: (filePath: string, diffInfo?: unknown) => void;
  onShowSettings?: () => void;
  onGrantToolPermission?: (suggestion: ClaudePermissionSuggestion) => PermissionGrantResult | null | undefined;
  showRawParameters?: boolean;
  showThinking?: boolean;
  selectedProject?: Project | null;
  provider: LLMProvider | string;
};

const STEP_DEFAULTS: Record<string, string> = {
  read: 'Read',
  edit: 'Edited',
  write: 'Created',
  bash: 'Ran a command',
  search: 'Searched',
  web: 'Searched the web',
  agent: 'Helper',
  question: 'Asked',
  todo: 'Updated the to-do list',
  message: 'Sent to another chat',
  page: 'Made a page',
};

const NARRATION_CLASS = 'max-w-none font-serif text-xs text-muted-foreground [&_li]:my-0 [&_p]:my-0';

/** `mcp__server__tool` reads as `tool`; a tool without a §4 verb is told by its own name. */
function shortToolName(toolName: string | undefined): string {
  const name = toolName ?? '';
  return name.split('__').pop() || name;
}

/**
 * One step of an opened turn, one quiet line: "고침 README.md", "명령 실행 ×3".
 *
 * Rendered by ChatMessagesPane for every row folded behind an open TurnLine.
 * The line is only the summary: clicking it draws the same full card the step
 * always had, so nothing about the turn is lost. The user asked for this on
 * 2026-11-09 after comparing naru with Paseo — an opened turn should not look
 * like a terminal.
 */
function TurnStepRow({
  item,
  prevMessage,
  createDiff,
  getMessageKey,
  onFileOpen,
  onShowSettings,
  onGrantToolPermission,
  showRawParameters,
  showThinking,
  selectedProject,
  provider,
}: TurnStepRowProps) {
  const { t } = useTranslation('chat');
  const [open, setOpen] = useState(false);
  const rows = isToolGroupItem(item) ? item.messages : [item];
  const first = rows[0];

  if (!first || (first.isThinking && !showThinking)) return null;

  if (!first.isToolUse && !first.isThinking) {
    return (
      <div className="chat-message ml-5 border-l border-border py-0.5 pl-3" data-naru="turn-step-text" dir="auto">
        <Markdown className={NARRATION_CLASS}>{String(first.content ?? '')}</Markdown>
      </div>
    );
  }

  const last = rows[rows.length - 1];
  const thought = String(first.content ?? '').replace(/\s+/g, ' ').trim();
  const facts = first.isThinking ? null : getToolFacts(last);
  const verb = !facts
    ? t('turnLine.step.thought', { defaultValue: 'Thought' })
    : facts.kind === 'other'
      ? shortToolName(last.toolName)
      : t(`turnLine.step.${facts.kind}`, { defaultValue: STEP_DEFAULTS[facts.kind] });
  const detail = facts ? facts.description || facts.detail : thought;
  const failed = rows.some((row) => row.toolResult?.isError);
  const canOpen = !first.isThinking || thought.length > 0;

  return (
    <div className="chat-message ml-5 border-l border-border pl-3" data-naru="turn-step">
      {!open && rows.map((row) => (
        row.toolId ? <span key={row.toolId} id={`tool-result-${row.toolId}`} className="block scroll-mt-4" /> : null
      ))}
      <button
        type="button"
        data-naru="turn-step-line"
        className="flex min-h-6 w-full min-w-0 items-center gap-2 rounded py-0.5 text-left text-xs text-muted-foreground transition-colors hover:text-foreground disabled:hover:text-muted-foreground"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        disabled={!canOpen}
      >
        <span className="flex-shrink-0 font-medium text-foreground/80">{verb}</span>
        {detail && <span className="min-w-0 truncate">{detail}</span>}
        {rows.length > 1 && <span className="flex-shrink-0 tabular-nums">×{rows.length}</span>}
        {failed && (
          <span className="flex-shrink-0 text-red-600 dark:text-red-400">
            {t('turnLine.step.failed', { defaultValue: 'Failed' })}
          </span>
        )}
        {canOpen && (
          <ChevronRight className={`h-3.5 w-3.5 flex-shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden />
        )}
      </button>
      {open && (
        <div className="mb-2 mt-1 space-y-3" data-naru="turn-step-detail">
          {first.isThinking ? (
            <Markdown className={NARRATION_CLASS}>{String(first.content ?? '')}</Markdown>
          ) : rows.map((row, index) => (
            <MessageComponent
              key={getMessageKey(row)}
              message={row}
              prevMessage={index > 0 ? rows[index - 1] : prevMessage}
              createDiff={createDiff}
              onFileOpen={onFileOpen}
              onShowSettings={onShowSettings}
              onGrantToolPermission={onGrantToolPermission}
              showRawParameters={showRawParameters}
              showThinking={showThinking}
              selectedProject={selectedProject}
              provider={provider}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export default memo(TurnStepRow);
