/**
 * naru (2026-11-28, landing review): the first screen of a new install had no first
 * action — only a saying and "the river is quiet". This card gives one big button
 * (pick a folder to work in), three things to try saying, and a short checklist
 * that ticks itself off. It shows only while the person has no project or has never
 * started a conversation, so an install in daily use never sees it.
 */
import { CheckCircle2, Circle, FolderPlus, MonitorSmartphone } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useProjectCommandState } from '@/modules/project-workspace/context/ProjectsStateContext';
import { OPEN_NEW_PROJECT_EVENT } from '@/shared/naruEvents';
import { Button } from '@/shared/ui';
import { cn } from '@/shared/utils';

type Props = { className?: string };

/** Whether the first-steps card is showing: no folder yet, or no conversation yet. */
export function useFirstSteps() {
  const { projects } = useProjectCommandState();
  const hasProject = projects.length > 0;
  const hasChat = projects.some((project) => (project.sessions?.length ?? 0) > 0 || (project.sessionMeta?.total ?? 0) > 0);
  return { hasProject, hasChat, showing: !(hasProject && hasChat) };
}

export default function FirstStepsCard({ className }: Props) {
  const { t } = useTranslation();
  const { openSettings } = useProjectCommandState();
  const { hasProject, hasChat, showing } = useFirstSteps();
  if (!showing) return null;

  const items = [
    { key: 'folder', done: hasProject },
    { key: 'chat', done: hasChat },
  ];

  return (
    <section
      className={cn('rounded-xl border border-border/80 bg-card/85 p-5 text-left shadow-[0_18px_40px_-28px_hsl(var(--foreground)/0.35)] backdrop-blur-sm', className)}
      data-naru="first-steps"
    >
      <h3 className="text-base font-semibold text-foreground">{t('firstSteps.title')}</h3>
      <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
        {hasProject ? t('firstSteps.introChat') : t('firstSteps.intro')}
      </p>

      {!hasProject && (
        <Button
          size="lg"
          className="mt-4 w-full gap-2"
          data-naru="first-steps-pick-folder"
          onClick={() => window.dispatchEvent(new Event(OPEN_NEW_PROJECT_EVENT))}
        >
          <FolderPlus className="h-5 w-5" />
          {t('firstSteps.pickFolder')}
        </Button>
      )}

      <div className="mt-5">
        <p className="text-xs font-medium text-muted-foreground">{t('firstSteps.examplesTitle')}</p>
        <ul className="mt-2 space-y-1.5">
          {(['files', 'web', 'schedule'] as const).map((key) => (
            <li key={key} className="rounded-lg bg-muted/40 px-3 py-2 text-sm text-foreground">“{t(`firstSteps.examples.${key}`)}”</li>
          ))}
        </ul>
      </div>

      <ol className="mt-5 space-y-2 border-t border-border/60 pt-4">
        {items.map(({ key, done }) => (
          <li key={key} className="flex items-center gap-2 text-sm" data-naru={`first-steps-${key}`} data-done={done}>
            {done ? <CheckCircle2 className="h-4 w-4 text-emerald-600" /> : <Circle className="h-4 w-4 text-muted-foreground" />}
            <span className={cn(done ? 'text-muted-foreground line-through' : 'text-foreground')}>{t(`firstSteps.steps.${key}`)}</span>
          </li>
        ))}
        <li className="flex items-center gap-2 text-sm">
          <MonitorSmartphone className="h-4 w-4 text-muted-foreground" />
          <button type="button" className="text-left text-foreground underline-offset-4 hover:underline" onClick={() => openSettings('connections')} data-naru="first-steps-devices">
            {t('firstSteps.steps.devices')}
          </button>
        </li>
      </ol>
    </section>
  );
}
