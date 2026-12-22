import { Loader2, Monitor } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/shared/ui';
import { cn } from '@/shared/utils';
import { canTurnOnScreen, screenGuideOs, type ScreenStatus } from '@/modules/side-view/computerScreen';
import { useScreenShare, type ScreenShareProblem } from '@/modules/side-view/useScreenShare';

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** One plain sentence about where that computer's screen sharing stands. */
export function screenShareSentence(
  t: Translate,
  { status, problem, loading, working }: { status: ScreenStatus | null; problem: ScreenShareProblem | null; loading: boolean; working: boolean },
): string {
  const os = status ? screenGuideOs(status.platform) : null;
  if (!status) {
    if (loading) return t('naru.screenShare.checking');
    return problem === 'outdated' ? t('naru.screenShare.outdated') : t('naru.screenShare.unreachable');
  }
  if (status.state === 'unsupported') return t('naru.screenShare.unsupported');
  if (status.state === 'ready') return t('naru.screenShare.ready');
  if (working) {
    const step = status.setup?.step ?? 'download';
    return step === 'install' && os === 'windows' ? t('naru.screenShare.step.installWindows') : t(`naru.screenShare.step.${step}`);
  }
  if (status.state === 'needs-action') {
    const needs = status.needs.map((need) => t(`naru.screenShare.need.${need}`)).join(' · ');
    const hint = status.needs.some((need) => need === 'screen-recording' || need === 'accessibility')
      ? t(status.permissionPane ? 'naru.screenShare.needHintMacPane' : 'naru.screenShare.needHintMac')
      : status.needs.includes('network')
        ? t('naru.screenShare.needHintNetwork')
        : t('naru.screenShare.needHintDisplay');
    return `${t('naru.screenShare.needs', { needs })} ${hint}`;
  }
  if (status.setup?.state === 'failed' && status.setup.error) {
    const error = status.setup.error;
    return error === 'install' && os === 'windows' ? t('naru.screenShare.error.installWindows') : t(`naru.screenShare.error.${error}`);
  }
  return status.setup ? t('naru.screenShare.off') : t('naru.screenShare.offOutdated');
}

/**
 * naru (docs/specs/computer-screen.md §9, §13): one computer's screen sharing in a list — its
 * state in a sentence and its buttons: [켜기] while it is off, [권한 창 열기] while a Mac still
 * waits for a person to allow it, [끄기] while naru runs it, and [로그인 항목 열기] on a Mac whose
 * program still starts by itself at sign-in. Used by Settings › 컴퓨터 (this computer and each connected
 * one) and the first-run step.
 */
export default function ScreenShareRow({ computerId, name }: { computerId: string | null; name: string }) {
  const { t } = useTranslation('settings');
  const share = useScreenShare(computerId);
  const { status, working } = share;
  const ready = status?.state === 'ready';
  const failed = !working && status?.setup?.state === 'failed';
  // Off is offered wherever the program runs under naru (also while a Mac still waits for a permission).
  const canTurnOff = !working && Boolean(status?.on) && (status?.state === 'ready' || status?.state === 'needs-action');
  const state = !status ? (share.loading ? 'checking' : share.problem ?? 'unreachable') : working ? 'working' : failed ? 'failed' : status.state;

  return (
    <div className="flex items-center gap-3 px-4 py-3" data-naru="screen-share-row" data-state={state}>
      <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted/60', ready ? 'text-primary' : 'text-muted-foreground')}>
        <Monitor className="h-4 w-4" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium text-foreground">{name}</div>
        <div className={cn('text-xs', failed ? 'text-destructive' : 'text-muted-foreground')} data-naru="screen-share-sentence">
          {screenShareSentence(t, share)}
        </div>
        {status?.selfStarts && !working ? (
          <div className="mt-1 text-xs text-muted-foreground" data-naru="screen-share-self-starts">
            {t('naru.screenShare.selfStarts')}{' '}
            <button type="button" className="text-primary underline-offset-2 hover:underline" onClick={() => void share.openLoginItems()} data-naru="screen-share-open-login-items">
              {t('naru.screenShare.openLoginItems')}
            </button>
          </div>
        ) : null}
      </div>
      {working ? (
        <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" aria-hidden />
      ) : ready ? (
        <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
          <span className="h-2 w-2 rounded-full bg-emerald-500" aria-hidden />
          {t('naru.screenShare.on')}
        </span>
      ) : canTurnOnScreen(status) ? (
        <Button size="sm" variant={failed ? 'outline' : 'default'} onClick={() => void share.turnOn()} data-naru="screen-share-turn-on">
          {failed ? t('naru.screenShare.retry') : t('naru.screenShare.turnOn')}
        </Button>
      ) : status?.permissionPane ? (
        <Button size="sm" variant="outline" className="shrink-0" onClick={() => void share.openPermissions()} data-naru="screen-share-open-permissions">
          {t('naru.screenShare.openPermissions')}
        </Button>
      ) : null}
      {canTurnOff ? (
        <Button size="sm" variant="ghost" className="shrink-0 text-muted-foreground" onClick={() => void share.turnOff()} data-naru="screen-share-turn-off">
          {t('naru.screenShare.turnOff')}
        </Button>
      ) : null}
    </div>
  );
}
