// naru (docs/specs/memory.md §4.6): "기억 n" in the chat header and the small window it opens —
// the project's memories (one line each, when, which AI), fix a line, forget, the forgotten ones
// folded at the bottom with 되살리기, and "이 프로젝트에서 기억 끄기".
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BookMarked, ChevronRight, Pencil } from 'lucide-react';

import { Dialog, DialogContent, DialogTitle } from '@/shared/ui';
import { cn } from '@/shared/utils';
import SettingsToggle from '@/modules/settings/SettingsToggle';
import { announceMemoryChanged, MEMORY_CHANGED_EVENT, memoryApi, type MemoryScopeName, type MemoryView, type ProjectMemory } from '@/modules/memory/api';

const actionClass = 'shrink-0 rounded-md border border-border/60 px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50';

/** "약 1천 토큰" style: rounded so it reads as a size, not a bill. */
function tokenWords(tokens: number, t: (key: string, options?: Record<string, unknown>) => string): string {
  if (tokens < 1000) return t('memory.panel.tokensSmall', { count: Math.max(10, Math.round(tokens / 10) * 10), defaultValue: 'about {{count}} tokens' });
  const thousands = Math.round(tokens / 100) / 10;
  return t('memory.panel.tokens', { count: thousands, defaultValue: 'about {{count}}k tokens' });
}

function whoWords(memory: MemoryView, t: (key: string, options?: Record<string, unknown>) => string): string {
  if (memory.by === 'user') return t('memory.panel.byUser', { defaultValue: 'you' });
  const name = memory.source === 'claude-import' || memory.source === 'claude' ? 'Claude'
    : memory.source === 'gemini' ? 'Gemini' : memory.source === 'codex' ? 'Codex' : memory.source;
  return t('memory.panel.byAi', { name, defaultValue: '{{name}}' });
}

function MemoryRow({ memory, projectId, scope, onChanged }: { memory: MemoryView; projectId: string; scope: MemoryScopeName; onChanged: () => void }) {
  const { t } = useTranslation('chat');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(memory.description);
  const [busy, setBusy] = useState(false);
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
      announceMemoryChanged();
      onChanged();
    } catch (error) {
      console.error('[memory] change failed:', error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="group rounded-md px-2 py-1.5 hover:bg-muted/50" data-naru="memory-row" data-name={memory.name}>
      {editing ? (
        <form
          className="flex items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            void run(() => memoryApi.editLine(projectId, memory.name, draft, scope)).then(() => setEditing(false));
          }}
        >
          <input
            autoFocus
            value={draft}
            maxLength={200}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Escape') setEditing(false); }}
            className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-sm text-foreground"
          />
          <button type="submit" className={actionClass} disabled={busy || !draft.trim()}>{t('memory.action.done', { defaultValue: 'Done' })}</button>
        </form>
      ) : (
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <p className="text-sm leading-snug text-foreground">{memory.description}</p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              {memory.updated} · {whoWords(memory, t)}
              {memory.open ? ` · ${t('memory.panel.waiting', { defaultValue: 'waiting for your answer' })}` : ''}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1 opacity-70 group-hover:opacity-100">
            <button type="button" className={actionClass} disabled={busy} onClick={() => { setDraft(memory.description); setEditing(true); }} aria-label={t('memory.action.edit', { defaultValue: 'Edit' })} title={t('memory.action.edit', { defaultValue: 'Edit' })}>
              <Pencil className="h-3 w-3" aria-hidden />
            </button>
            <button type="button" className={actionClass} disabled={busy} onClick={() => void run(() => memoryApi.forget(projectId, memory.name, scope))}>{t('memory.action.forget', { defaultValue: 'Forget' })}</button>
          </div>
        </div>
      )}
    </li>
  );
}

function ForgottenRow({ memory, projectId, scope, onChanged }: { memory: MemoryView; projectId: string; scope: MemoryScopeName; onChanged: () => void }) {
  const { t } = useTranslation('chat');
  const [busy, setBusy] = useState(false);
  return (
    <li className="flex items-start gap-2 rounded-md px-2 py-1.5" data-naru="memory-forgotten-row" data-name={memory.name}>
      <div className="min-w-0 flex-1">
        <p className="text-sm leading-snug text-muted-foreground line-through decoration-muted-foreground/40">{memory.description}</p>
        <p className="mt-0.5 text-[11px] text-muted-foreground">{memory.forgottenAt}</p>
      </div>
      <button
        type="button"
        className={actionClass}
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await memoryApi.restore(projectId, memory.name, scope);
            announceMemoryChanged();
            onChanged();
          } catch (error) {
            console.error('[memory] restore failed:', error);
          } finally {
            setBusy(false);
          }
        }}
      >
        {t('memory.action.restore', { defaultValue: 'Bring back' })}
      </button>
    </li>
  );
}

export function MemoryPanel({ open, onOpenChange, projectId, projectName, data, reload }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  projectName: string;
  data: ProjectMemory | null;
  reload: () => void;
}) {
  const { t } = useTranslation('chat');
  const [showForgotten, setShowForgotten] = useState(false);
  const forgotten = [...(data?.forgotten ?? []).map((m) => ({ m, scope: 'project' as const })), ...(data?.globalForgotten ?? []).map((m) => ({ m, scope: 'global' as const }))];
  const count = data?.memories.length ?? 0;
  const off = data ? !data.enabled || data.projectOff : false;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[80vh] max-w-lg flex-col p-0" aria-describedby="memory-panel-description" data-naru="memory-panel">
        <div className="border-b border-border/60 px-4 py-3">
          <DialogTitle className="not-sr-only flex items-center gap-1.5 text-base font-semibold text-foreground">
            <BookMarked className="h-4 w-4" aria-hidden />
            {t('memory.panel.title', { name: projectName, defaultValue: 'Memory · {{name}}' })}
          </DialogTitle>
          <p id="memory-panel-description" className="mt-0.5 text-xs text-muted-foreground" data-naru="memory-summary">
            {data
              ? t('memory.panel.summary', { count, tokens: tokenWords(data.tokens, t), defaultValue: '{{count}} memories · {{tokens}} per conversation' })
              : t('memory.panel.loading', { defaultValue: 'Loading…' })}
          </p>
          {data && !data.enabled && (
            <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">{t('memory.panel.allOff', { defaultValue: 'Sharing memory between conversations is off in Settings.' })}</p>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
          {data && count === 0 && (
            <p className="px-2 py-6 text-center text-sm text-muted-foreground" data-naru="memory-empty">{t('memory.panel.empty', { defaultValue: 'Say "remember this" in a conversation and it gathers here.' })}</p>
          )}
          {data && count > 0 && (
            <ul className={cn('space-y-0.5', off && 'opacity-60')}>
              {data.memories.map((memory) => <MemoryRow key={memory.name} memory={memory} projectId={projectId} scope="project" onChanged={reload} />)}
            </ul>
          )}
          {data && data.global.length > 0 && (
            <>
              <p className="mt-3 px-2 text-[11px] font-medium text-muted-foreground">{t('memory.panel.global', { defaultValue: 'Every project' })}</p>
              <ul className={cn('space-y-0.5', off && 'opacity-60')}>
                {data.global.map((memory) => <MemoryRow key={`g:${memory.name}`} memory={memory} projectId={projectId} scope="global" onChanged={reload} />)}
              </ul>
            </>
          )}
          {forgotten.length > 0 && (
            <div className="mt-3">
              <button type="button" aria-expanded={showForgotten} onClick={() => setShowForgotten((v) => !v)} className="flex items-center gap-1 px-2 text-[11px] font-medium text-muted-foreground hover:text-foreground" data-naru="memory-forgotten-toggle">
                <ChevronRight className={cn('h-3 w-3 transition-transform', showForgotten && 'rotate-90')} aria-hidden />
                {t('memory.panel.forgotten', { count: forgotten.length, defaultValue: 'Forgotten {{count}}' })}
              </button>
              {showForgotten && (
                <ul className="mt-1 space-y-0.5">
                  {forgotten.map(({ m, scope }) => <ForgottenRow key={`${scope}:${m.name}`} memory={m} projectId={projectId} scope={scope} onChanged={reload} />)}
                </ul>
              )}
            </div>
          )}
        </div>

        {data && (
          <div className="flex items-center justify-between gap-3 border-t border-border/60 px-4 py-2.5">
            <span className="text-xs text-muted-foreground">{t('memory.panel.offProject', { defaultValue: 'Turn memory off in this project' })}</span>
            <SettingsToggle
              checked={data.projectOff}
              ariaLabel={t('memory.panel.offProject', { defaultValue: 'Turn memory off in this project' })}
              onChange={async (value) => {
                await memoryApi.setProjectEnabled(projectId, !value).catch(() => null);
                announceMemoryChanged();
                reload();
              }}
            />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** "기억 n" for the open conversation's project. Hidden when the chat is not in a naru project. */
export default function MemoryButton({ projectId, projectName, className }: { projectId: string | null; projectName: string; className?: string }) {
  const { t } = useTranslation('chat');
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<ProjectMemory | null>(null);

  const reload = useCallback(() => {
    if (!projectId) return;
    memoryApi.project(projectId).then(setData).catch(() => setData(null));
  }, [projectId]);

  useEffect(() => {
    setData(null);
    reload();
    window.addEventListener(MEMORY_CHANGED_EVENT, reload);
    return () => window.removeEventListener(MEMORY_CHANGED_EVENT, reload);
  }, [reload]);
  // A turn may have saved or forgotten something: read again when the window opens.
  useEffect(() => { if (open) reload(); }, [open, reload]);

  if (!projectId || !data) return null;
  const count = data.memories.length;
  const off = !data.enabled || data.projectOff;
  const label = count === 0 ? t('memory.button.empty', { defaultValue: 'Memory' }) : t('memory.button.count', { count, defaultValue: 'Memory {{count}}' });
  const title = off ? t('memory.button.offTitle', { defaultValue: 'Memory is off for this project' }) : t('memory.button.title', { count, defaultValue: '{{count}} memories this project keeps' });

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title={title}
        aria-label={title}
        data-naru="session-memory-chip"
        data-count={count}
        className={cn(
          'relative inline-flex h-6 shrink-0 items-center gap-1 rounded-lg border border-border/60 bg-muted/40 px-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent/80 hover:text-foreground',
          off && 'opacity-60',
          className,
        )}
      >
        <BookMarked className="h-3 w-3" aria-hidden />
        <span className="tabular-nums">{label}</span>
      </button>
      <MemoryPanel open={open} onOpenChange={setOpen} projectId={projectId} projectName={projectName} data={data} reload={reload} />
    </>
  );
}
