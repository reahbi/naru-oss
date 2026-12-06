import { useState } from 'react';
import { Check, Copy, Hand, MessageSquare, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { setPendingQuickAsk } from '@/modules/command-palette';
import { DeviceConnectSection, HubAddComputer, type AddedComputer } from '@/modules/settings';
import { useSidebarCommands } from '@/modules/sidebar/sidebarCommands';
import { LOCAL_COMPUTER_ID } from '@/shared/naruComputer';
import { resolveQuickAskProject, useQuickAskProjectId } from '@/shared/quickAskTarget';
import type { Project } from '@/shared/types';
import { Button, Dialog, DialogContent, DialogTitle } from '@/shared/ui';
import { cn, copyTextToClipboard } from '@/shared/utils';

/** Default English install line; UI uses `t('addComputer.installLine')` so each locale copies its own guide. */
export const INSTALL_LINE = 'Clone https://github.com/reahbi/naru-oss into ~/naru and install naru on this computer following INSTALL.md inside it.';

type Way = 'ai' | 'self' | null;

function lastActivity(project: Project): number {
  let latest = 0;
  for (const session of project.sessions ?? []) {
    const at = Date.parse(session.lastActivity || session.updated_at || session.created_at || session.createdAt || '');
    if (Number.isFinite(at) && at > latest) latest = at;
  }
  return latest;
}

/**
 * Where "ask naru" talks: a project on this computer (the connect tools act on the
 * computer the chat runs on, so never another computer's project) — the quick-ask
 * one, else the open one, else the one used last. Null when this computer has none.
 */
export function connectChatProject(projects: Project[], selected: Project | null, storedQuickAskId: string | null): Project | null {
  const local = projects.filter((project) => !project.computerId || project.computerId === LOCAL_COMPUTER_ID);
  const configured = resolveQuickAskProject(local, storedQuickAskId);
  if (configured) return configured;
  if (selected && local.some((project) => project.projectId === selected.projectId)) return selected;
  let best: Project | null = null;
  for (const project of local) {
    if (!best || lastActivity(project) > lastActivity(best)) best = project;
  }
  return best;
}

/**
 * naru (2026-12-01): the computer button's "Add a computer". Two ways from one place:
 * ask naru (a new chat that runs the connect tools — only the Tailscale sign-in is the
 * user's), or do it yourself with the same steps as buttons. Adding needs no project
 * and no reload: the hub tells every screen, and the computer button picks it up.
 */
export default function AddComputerDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useTranslation('sidebar');
  const commands = useSidebarCommands();
  const [quickAskId] = useQuickAskProjectId();
  const [way, setWay] = useState<Way>(null);
  const [copied, setCopied] = useState(false);
  const [added, setAdded] = useState<AddedComputer[]>([]);

  const chatProject = commands ? connectChatProject(commands.projects ?? [], commands.selectedProject ?? null, quickAskId) : null;

  const close = (next: boolean) => {
    onOpenChange(next);
    if (!next) {
      setWay(null);
      setAdded([]);
    }
  };

  const installLine = t('addComputer.installLine');

  const askNaru = () => {
    if (!commands || !chatProject) return;
    setPendingQuickAsk(chatProject.projectId, t('addComputer.ai.prompt'));
    commands.onNewSession(chatProject);
    close(false);
  };

  const copyInstallLine = async () => {
    if (await copyTextToClipboard(installLine)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const choice = (value: Exclude<Way, null>, icon: React.ReactNode, title: string, body: string, badge?: string) => (
    <button
      type="button"
      onClick={() => setWay(value)}
      aria-pressed={way === value}
      data-naru={`add-computer-${value}`}
      className={cn(
        'flex min-w-0 flex-1 flex-col gap-1.5 rounded-lg border p-3 text-left transition-colors hover:bg-accent/60',
        way === value ? 'border-foreground bg-accent/40' : 'border-border',
      )}
    >
      <span className="flex items-center gap-2 text-sm font-medium text-foreground">
        {icon}
        {title}
        {badge && <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">{badge}</span>}
      </span>
      <span className="text-xs leading-relaxed text-muted-foreground">{body}</span>
    </button>
  );

  const step = (number: number, title: string, children: React.ReactNode) => (
    <li className="flex gap-3">
      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-border text-[11px] tabular-nums text-muted-foreground">{number}</span>
      <div className="min-w-0 flex-1 space-y-2">
        <p className="text-sm font-medium text-foreground">{title}</p>
        {children}
      </div>
    </li>
  );

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[85vh] w-[min(40rem,calc(100vw-2rem))] max-w-none overflow-y-auto p-5" data-naru="add-computer-dialog">
        <DialogTitle className="not-sr-only text-base font-semibold text-foreground">
          {t('addComputer.title')}
        </DialogTitle>
        <p className="mt-1.5 text-sm text-muted-foreground">
          {t('addComputer.lead')}
        </p>
        <p className="mt-2 flex items-start gap-1.5 text-xs leading-relaxed text-muted-foreground">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />
          {t('addComputer.safety')}
        </p>

        <div className="mt-4 flex flex-col gap-2 sm:flex-row">
          {choice(
            'ai',
            <MessageSquare className="h-4 w-4" aria-hidden />,
            t('addComputer.ai.title'),
            t('addComputer.ai.body'),
            t('addComputer.recommended'),
          )}
          {choice(
            'self',
            <Hand className="h-4 w-4" aria-hidden />,
            t('addComputer.self.title'),
            t('addComputer.self.body'),
          )}
        </div>

        {way === 'ai' && (
          <div className="mt-4 space-y-3 rounded-lg border border-border p-4" data-naru="add-computer-ai-panel">
            <p className="text-sm text-foreground">
              {t('addComputer.ai.explain')}
            </p>
            <p className="text-xs text-muted-foreground">
              {t('addComputer.ai.otherComputer')}
            </p>
            {chatProject ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" onClick={askNaru} data-naru="add-computer-ask">
                  <MessageSquare />
                  {t('addComputer.ai.start')}
                </Button>
                <span className="text-xs text-muted-foreground">
                  {t('addComputer.ai.where', { project: chatProject.displayName || chatProject.name })}
                </span>
              </div>
            ) : (
              <p className="text-sm text-amber-700 dark:text-amber-400">
                {t('addComputer.ai.noProject')}
              </p>
            )}
          </div>
        )}

        {way === 'self' && (
          <ol className="mt-4 space-y-5" data-naru="add-computer-self-panel">
            {step(1, t('addComputer.self.step1'), <DeviceConnectSection bare />)}
            {step(
              2,
              t('addComputer.self.step2'),
              <div className="space-y-2 text-xs leading-relaxed text-muted-foreground">
                <p>{t('addComputer.self.step2Install')}</p>
                <div className="flex items-start gap-2 rounded-md border border-border bg-muted/40 p-2">
                  <span className="min-w-0 flex-1 break-all text-foreground">{installLine}</span>
                  <Button size="sm" variant="ghost" className="h-7 shrink-0 px-2" onClick={() => void copyInstallLine()} data-naru="add-computer-copy-install">
                    {copied ? <Check /> : <Copy />}
                    {copied ? t('addComputer.copied') : t('addComputer.copy')}
                  </Button>
                </div>
                <p>{t('addComputer.self.step2Open')}</p>
              </div>,
            )}
            {step(
              3,
              t('addComputer.self.step3'),
              <div className="space-y-2">
                <HubAddComputer onAdded={(computer) => setAdded((previous) => [...previous.filter((c) => c.origin !== computer.origin), computer])} />
                {added.length > 0 && (
                  <p className="flex items-center gap-1.5 text-sm text-emerald-700 dark:text-emerald-400" role="status" data-naru="add-computer-added">
                    <Check className="h-4 w-4" aria-hidden />
                    {t('addComputer.added', {
                      names: added.map((c) => c.name || c.origin.replace(/^https?:\/\//, '').split('.')[0]).join(', '),
                    })}
                  </p>
                )}
              </div>,
            )}
          </ol>
        )}
      </DialogContent>
    </Dialog>
  );
}
