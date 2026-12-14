// naru (docs/specs/memory.md §4.6): memory in the conversation, where it happened.
//  - "기억 참고: …" under an answer that used memories ([기억: …] line, or memory_read)
//  - "기억함: …" / "잊음: …" for memory_save / memory_forget, with 잊기 / 되살리기 right there
//  - "기억에 저장되지 않았어요 · 저장" when the AI was not allowed to save on its own
// Small, like the Codex memory footnote; they never fold into a turn's steps.
import { memo, useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BookmarkCheck, BookMarked, BookmarkMinus, BookmarkX, ChevronRight, Loader2 } from 'lucide-react';

import { cn } from '@/shared/utils';
import { announceMemoryChanged, memoryApi, type MemoryView } from '@/modules/memory/api';

import { NARU_MEMORY_FORGET_TOOL, NARU_MEMORY_READ_TOOL } from '@/modules/memory/memoryTools';

export { NARU_MEMORY_TOOLS } from '@/modules/memory/memoryTools';

const chipClass = 'inline-flex max-w-full items-center gap-1.5 rounded-md border border-border/50 bg-muted/40 px-2 py-1 text-[11px] text-muted-foreground';
const actionClass = 'shrink-0 rounded px-1.5 py-px text-[11px] text-primary transition-colors hover:bg-primary/10 disabled:opacity-50';

const textOf = (value: unknown): string => {
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (Array.isArray(parsed)) return parsed.map((part) => (part as { text?: string })?.text ?? '').join('');
    } catch { /* plain text */ }
    return value;
  }
  if (Array.isArray(value)) return value.map((part) => (part as { text?: string })?.text ?? '').join('');
  return '';
};

/** The words a memory tool answered with (MCP text blocks, maybe serialized). */
export function memoryToolResultText(toolResult: unknown): string {
  const r = toolResult as { content?: unknown; isError?: boolean } | null;
  return textOf(r?.content ?? r).trim();
}

function inputOf(toolInput: unknown): Record<string, unknown> {
  if (toolInput && typeof toolInput === 'object') return toolInput as Record<string, unknown>;
  if (typeof toolInput === 'string') {
    try {
      return JSON.parse(toolInput) as Record<string, unknown>;
    } catch { /* not JSON */ }
  }
  return {};
}

type Busy = 'idle' | 'busy' | 'done' | 'failed';

function useAction() {
  const [state, setState] = useState<Busy>('idle');
  const run = useCallback(async (action: () => Promise<unknown>) => {
    setState('busy');
    try {
      await action();
      setState('done');
      announceMemoryChanged();
    } catch {
      setState('failed');
    }
  }, []);
  return { state, run };
}

/** Under an answer: the memories it said it used. Opens to their one-line descriptions, each with 잊기. */
export const MemoryUsedChips = memo(({ names, projectId }: { names: string[]; projectId: string | null }) => {
  const { t } = useTranslation('chat');
  const [open, setOpen] = useState(false);
  const [found, setFound] = useState<Record<string, { memory: MemoryView; scope: 'project' | 'global' } | null> | null>(null);
  const [gone, setGone] = useState<Set<string>>(new Set());
  if (!names.length) return null;

  const toggle = async () => {
    const next = !open;
    setOpen(next);
    if (next && !found && projectId) {
      try {
        const data = await memoryApi.project(projectId);
        const pick = (name: string) => {
          const own = data.memories.find((m) => m.name === name);
          if (own) return { memory: own, scope: 'project' as const };
          const shared = data.global.find((m) => m.name === name);
          return shared ? { memory: shared, scope: 'global' as const } : null;
        };
        setFound(Object.fromEntries(names.map((name) => [name, pick(name)])));
      } catch {
        setFound({});
      }
    }
  };

  const forget = async (name: string) => {
    const hit = found?.[name];
    if (!projectId || !hit) return;
    await memoryApi.forget(projectId, name, hit.scope).catch(() => null);
    setGone((prev) => new Set(prev).add(name));
    announceMemoryChanged();
  };

  return (
    <div className="mt-2" data-naru="memory-used">
      <button type="button" aria-expanded={open} onClick={() => void toggle()} className={cn(chipClass, 'transition-colors hover:text-foreground')}>
        <BookMarked className="h-3 w-3 shrink-0" aria-hidden />
        <span className="truncate">{t('memory.chip.used', { names: names.join(' · '), defaultValue: 'Memory used: {{names}}' })}</span>
        <ChevronRight className={cn('h-3 w-3 shrink-0 transition-transform duration-150', open && 'rotate-90')} aria-hidden />
      </button>
      {open && (
        <ul className="mt-1 space-y-1 border-l border-border/60 pl-2.5">
          {names.map((name) => {
            const memory = found?.[name]?.memory;
            return (
              <li key={name} className="flex items-center gap-2 text-[11px] leading-snug">
                <span className={cn('min-w-0 text-muted-foreground', gone.has(name) && 'line-through opacity-60')}>
                  {memory ? memory.description : found ? t('memory.chip.missing', { name, defaultValue: '{{name}} (no longer there)' }) : name}
                </span>
                {memory && projectId && !gone.has(name) && (
                  <button type="button" className={actionClass} onClick={() => void forget(name)}>{t('memory.action.forget', { defaultValue: 'Forget' })}</button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
});
MemoryUsedChips.displayName = 'MemoryUsedChips';

/** One memory tool call as a chip (the tool row itself is never shown). */
export function MemoryToolCard({ toolName, toolInput, toolResult, projectId, sessionId }: {
  toolName: string;
  toolInput: unknown;
  toolResult: unknown;
  projectId: string | null;
  sessionId?: string | null;
}) {
  const { t } = useTranslation('chat');
  const input = inputOf(toolInput);
  const name = typeof input.name === 'string' ? input.name : '';
  const description = typeof input.description === 'string' ? input.description : name;
  const scope = input.scope === 'global' ? 'global' : 'project';
  const result = memoryToolResultText(toolResult);
  const pending = !toolResult;
  const failed = Boolean((toolResult as { isError?: boolean } | null)?.isError) || /^Not (saved|forgotten)/.test(result) || /^No memory/.test(result);
  const action = useAction();

  if (toolName === NARU_MEMORY_READ_TOOL) {
    if (!name) return null;
    return (
      <div className="my-1" data-naru="memory-read">
        <span className={chipClass}>
          <BookMarked className="h-3 w-3 shrink-0" aria-hidden />
          <span className="truncate">{t('memory.chip.used', { names: name, defaultValue: 'Memory used: {{names}}' })}</span>
        </span>
      </div>
    );
  }

  if (toolName === NARU_MEMORY_FORGET_TOOL) {
    if (failed) return null;
    return (
      <div className="my-1" data-naru="memory-forgotten">
        <span className={chipClass}>
          {pending ? <Loader2 className="h-3 w-3 shrink-0 animate-spin" aria-hidden /> : <BookmarkMinus className="h-3 w-3 shrink-0" aria-hidden />}
          <span className="truncate">{t('memory.chip.forgotten', { name, defaultValue: 'Forgot: {{name}}' })}</span>
          {!pending && projectId && action.state !== 'done' && (
            <button type="button" className={actionClass} disabled={action.state === 'busy'} onClick={() => void action.run(() => memoryApi.restore(projectId, name, scope))}>
              {t('memory.action.restore', { defaultValue: 'Bring back' })}
            </button>
          )}
          {action.state === 'done' && <span>{t('memory.chip.restored', { defaultValue: 'brought back' })}</span>}
        </span>
      </div>
    );
  }

  // memory_save
  if (failed) {
    // Refused for a reason the AI fixes itself (a secret, a progress log …): it says so in its answer.
    const userCanSave = /read text from outside/.test(result);
    if (!userCanSave) return null;
    return (
      <div className="my-1" data-naru="memory-not-saved">
        <span className={chipClass}>
          <BookmarkX className="h-3 w-3 shrink-0" aria-hidden />
          <span className="truncate">{t('memory.chip.notSaved', { defaultValue: 'Not saved to memory' })}</span>
          {projectId && action.state !== 'done' && (
            <button
              type="button"
              className={actionClass}
              disabled={action.state === 'busy'}
              title={description}
              onClick={() => void action.run(() => memoryApi.save(projectId, {
                name,
                description,
                body: typeof input.body === 'string' ? input.body : description,
                type: typeof input.type === 'string' ? input.type : undefined,
                scope,
                sessionId: sessionId ?? null,
              }))}
            >
              {t('memory.action.save', { defaultValue: 'Save' })}
            </button>
          )}
          {action.state === 'done' && <span>{t('memory.chip.savedByYou', { defaultValue: 'saved' })}</span>}
        </span>
      </div>
    );
  }
  return (
    <div className="my-1" data-naru="memory-saved">
      <span className={chipClass} title={description}>
        {pending ? <Loader2 className="h-3 w-3 shrink-0 animate-spin" aria-hidden /> : <BookmarkCheck className="h-3 w-3 shrink-0" aria-hidden />}
        <span className={cn('truncate', action.state === 'done' && 'line-through opacity-60')}>{t('memory.chip.saved', { name: description, defaultValue: 'Remembered: {{name}}' })}</span>
        {!pending && projectId && action.state !== 'done' && (
          <button type="button" className={actionClass} disabled={action.state === 'busy'} onClick={() => void action.run(() => memoryApi.forget(projectId, name, scope))}>
            {t('memory.action.forget', { defaultValue: 'Forget' })}
          </button>
        )}
      </span>
    </div>
  );
}
