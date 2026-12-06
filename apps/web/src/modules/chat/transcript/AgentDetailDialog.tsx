import { useTranslation } from 'react-i18next';
import { Bot, Workflow, X } from 'lucide-react';

import type { DiffLine, Project } from '@/shared/types';
import { Dialog, DialogContent, DialogTitle } from '@/shared/ui';
import { SubagentPanel, WorkflowPanel } from '@/modules/chat/tools';
import { MarkdownContent } from '@/modules/chat/tools/ContentRenderers/MarkdownContent';
import { TranscriptSessionContext } from '@/modules/chat/context/TranscriptSessionContext';
import { formatRailElapsed, type AgentRailItem } from '@/modules/chat/utils/agentRail';

type AgentDetailDialogProps = {
  /** The card being looked at, re-read from the panel on every render so a running one stays live. */
  item: AgentRailItem | null;
  elapsed?: number;
  sessionId: string | null;
  onClose: () => void;
  onFileOpen?: (filePath: string, diffInfo?: unknown) => void;
  createDiff?: (oldStr: string, newStr: string) => DiffLine[];
  selectedProject?: Project | null;
};

const noDiff = (): DiffLine[] => [];

/**
 * naru (2026-11-22): what one handed-off piece of work actually did — what it
 * was asked, each step it took, what it answered — in a popup over the chat,
 * from the agent panel's card. It replaced "show in chat", which scrolled the
 * transcript to the launch row and left the reader to find a folded card
 * there (or, for a row on a page not loaded yet, only loaded the history).
 * The body is the transcript's own agent or workflow card, opened, so a
 * running agent's steps keep arriving while the popup is up.
 */
export function AgentDetailDialog({ item, elapsed, sessionId, onClose, onFileOpen, createDiff = noDiff, selectedProject }: AgentDetailDialogProps) {
  const { t } = useTranslation();
  const message = item?.message;
  // Opening a file puts it in the editor beside the chat; the popup would cover it.
  const openFile = onFileOpen
    ? (filePath: string, diffInfo?: unknown) => { onClose(); onFileOpen(filePath, diffInfo); }
    : undefined;
  const Icon = item?.kind === 'workflow' ? Workflow : Bot;

  return (
    <Dialog open={Boolean(item)} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        data-naru="agent-detail"
        className="flex max-h-[85vh] w-[min(48rem,calc(100vw-2rem))] max-w-none flex-col overflow-hidden"
      >
        {item && (
          <>
            <DialogTitle>{item.name}</DialogTitle>
            <header className="flex flex-shrink-0 items-center gap-2 border-b border-border/60 px-4 py-3">
              <Icon className="h-4 w-4 flex-shrink-0 text-purple-600 dark:text-purple-400" aria-hidden />
              <span className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground" title={item.name}>{item.name}</span>
              {elapsed !== undefined && (
                <span className="flex-shrink-0 font-mono text-xs tabular-nums text-muted-foreground">{formatRailElapsed(elapsed)}</span>
              )}
              <button
                type="button"
                data-naru="agent-detail-close"
                onClick={onClose}
                aria-label={t('workflow.rail.closeDetail', 'Close')}
                title={t('workflow.rail.closeDetail', 'Close')}
                className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 text-sm">
              <TranscriptSessionContext.Provider value={{ sessionId }}>
                {message && item.kind === 'workflow' ? (
                  <WorkflowPanel
                    inDialog
                    toolInput={message.toolInput}
                    toolResult={message.toolResult}
                    workflow={message.workflow}
                    taskStatus={message.taskStatus}
                    onFileOpen={openFile}
                    createDiff={createDiff}
                    selectedProject={selectedProject}
                  />
                ) : message ? (
                  <SubagentPanel
                    inDialog
                    toolInput={message.toolInput}
                    toolResult={message.toolResult}
                    subagent={message.subagent}
                    taskStatus={message.taskStatus}
                    activity={message.subagentActivity}
                    cleanResult={item.result ?? ''}
                    onFileOpen={openFile}
                    createDiff={createDiff}
                    selectedProject={selectedProject}
                  />
                ) : (
                  <RailOnlyDetail item={item} />
                )}
              </TranscriptSessionContext.Provider>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Work whose launch row is not on a loaded page (or was launched by one of the
 * session's agents): what the panel itself knows of it.
 */
function RailOnlyDetail({ item }: { item: AgentRailItem }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-3 text-xs">
      {item.prompt && (
        <section className="rounded border border-border/40 bg-muted/40 p-2 text-muted-foreground">
          <h4 className="mb-1 text-[10px] font-semibold text-muted-foreground/70">{t('workflow.rail.taskLabel', 'Task')}</h4>
          <p className="whitespace-pre-wrap break-words">{item.prompt}</p>
        </section>
      )}
      {item.recent.length > 0 && (
        <ol className="flex flex-col gap-px font-mono text-[11px] text-muted-foreground">
          {item.recent.map((step, index) => (
            <li key={index} className="truncate">{step.tool}{step.detail ? ` ${step.detail}` : ''}</li>
          ))}
        </ol>
      )}
      {item.result && (
        <section className="rounded border border-border/40 bg-muted/30 p-2">
          <h4 className="mb-1 text-[10px] font-semibold text-muted-foreground/70">{t('workflow.rail.resultLabel', 'Result')}</h4>
          <MarkdownContent content={item.result} className="prose prose-sm max-w-none dark:prose-invert" />
        </section>
      )}
    </div>
  );
}
