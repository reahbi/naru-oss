import { useEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Loader2, Monitor, MonitorPlay, ScreenShare, Settings } from 'lucide-react';

import { authenticatedFetch } from '@/shared/api';
import { cn } from '@/shared/utils';
import { usePaletteOps } from '@/modules/command-palette';
import { watchingOwnScreen } from '@/modules/side-view/computerScreen';
import { openComputerScreen } from '@/modules/side-view/remoteScreen';
import { useScreenShare } from '@/modules/side-view/useScreenShare';

/**
 * naru (docs/specs/computer-screen.md §10): the header's [원격] button, beside the side
 * view's globe. It lists this computer and the connected ones; a press on one whose screen
 * sharing is on opens its whole screen at once. There is no setup here: a computer that is
 * not ready leads to Settings › 컴퓨터, where it is turned on once.
 */

type Computer = { id: string | null; name: string };

export type RemoteRowState = 'checking' | 'ready' | 'own' | 'working' | 'needs' | 'off' | 'unsupported' | 'outdated' | 'unreachable';

/** What a row says and does, from that computer's answer. */
export function remoteRowState(share: Pick<ReturnType<typeof useScreenShare>, 'status' | 'problem' | 'loading' | 'working'>, own: boolean): RemoteRowState {
  const { status } = share;
  if (!status) return share.loading ? 'checking' : share.problem === 'outdated' ? 'outdated' : 'unreachable';
  if (status.state === 'ready') return own ? 'own' : 'ready';
  if (share.working) return 'working';
  if (status.state === 'unsupported') return 'unsupported';
  return status.state === 'needs-action' ? 'needs' : 'off';
}

function RemoteRow({ computer, sessionId, onDone, onSettings }: {
  computer: Computer;
  sessionId: string | null;
  onDone: () => void;
  onSettings: () => void;
}) {
  const { t } = useTranslation('chat');
  const share = useScreenShare(computer.id);
  const state = remoteRowState(share, watchingOwnScreen(computer.id));
  const url = share.status?.url ?? null;
  const opens = state === 'ready' && Boolean(url);
  // Off or half ready: the one place that settles it is Settings › 컴퓨터.
  const leads = state === 'off' || state === 'needs';
  return (
    <button
      type="button"
      role="menuitem"
      disabled={!opens && !leads}
      onClick={() => {
        if (opens && url) openComputerScreen(url, { sessionId, computerId: computer.id, title: t('naruRemote.windowTitle', { name: computer.name }) });
        else onSettings();
        onDone();
      }}
      className={cn(
        'flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-left transition-colors',
        opens || leads ? 'hover:bg-accent' : 'cursor-default',
      )}
      data-naru="remote-row"
      data-state={state}
    >
      <span className={cn('flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-muted/60', opens ? 'text-primary' : 'text-muted-foreground')}>
        <Monitor className="h-4 w-4" aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className={cn('block truncate text-sm', opens ? 'font-medium text-foreground' : 'text-muted-foreground')}>{computer.name}</span>
        <span className="block truncate text-[11px] text-muted-foreground">{t(`naruRemote.state.${state}`)}</span>
      </span>
      {state === 'checking' || state === 'working' ? (
        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-muted-foreground" aria-hidden />
      ) : opens ? (
        <MonitorPlay className="h-4 w-4 shrink-0 text-primary" aria-hidden />
      ) : null}
    </button>
  );
}

function RemoteMenu({ sessionId, place, menuRef, onClose }: {
  sessionId: string | null;
  /** Under the button, right edges aligned (the header clips anything inside it). */
  place: { top: number; right: number };
  menuRef: RefObject<HTMLDivElement>;
  onClose: () => void;
}) {
  const { t } = useTranslation('chat');
  const paletteOps = usePaletteOps();
  const [computers, setComputers] = useState<Computer[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    const json = (path: string) => authenticatedFetch(path).then((response) => (response.ok ? response.json() : null)).catch(() => null);
    void Promise.all([json('/api/computer'), json('/api/hub/computers')]).then(([own, hub]) => {
      if (cancelled) return;
      const others = Array.isArray(hub?.computers) ? (hub.computers as Array<{ id?: unknown; name?: unknown }>) : [];
      setComputers([
        { id: null, name: typeof own?.name === 'string' && own.name ? own.name : t('naruRemote.thisComputer') },
        ...others.filter((item) => typeof item.id === 'string').map((item) => ({ id: item.id as string, name: typeof item.name === 'string' ? item.name : String(item.id) })),
      ]);
    });
    return () => {
      cancelled = true;
    };
  }, [t]);

  const toSettings = () => paletteOps.openSettings('computer');
  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={t('naruRemote.title')}
      style={{ top: place.top, right: place.right }}
      className="fixed z-[80] w-72 rounded-lg border border-border bg-popover p-1.5 text-popover-foreground shadow-lg"
      data-naru="remote-menu"
    >
      <p className="px-2 pb-1 pt-1 text-xs font-medium text-foreground">{t('naruRemote.title')}</p>
      {computers ? (
        computers.map((computer) => (
          <RemoteRow key={computer.id ?? 'local'} computer={computer} sessionId={sessionId} onDone={onClose} onSettings={toSettings} />
        ))
      ) : (
        <div className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          {t('naruRemote.state.checking')}
        </div>
      )}
      <div className="mt-1 border-t border-border px-2 pb-1 pt-2">
        <p className="text-[11px] leading-relaxed text-muted-foreground" data-naru="remote-typing-tip">{t('naruRemote.typingTip')}</p>
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            toSettings();
            onClose();
          }}
          className="mt-1.5 flex items-center gap-1.5 text-[11px] text-muted-foreground hover:text-foreground"
          data-naru="remote-settings"
        >
          <Settings className="h-3 w-3" aria-hidden />
          {t('naruRemote.settings')}
        </button>
      </div>
    </div>,
    document.body,
  );
}

export function RemoteScreenButton({ sessionId, className }: { sessionId: string | null; className?: string }) {
  const { t } = useTranslation('chat');
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState({ top: 0, right: 0 });
  const rootRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!rootRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className={cn('relative shrink-0', className)}>
      <button
        type="button"
        onClick={() => {
          const box = rootRef.current?.getBoundingClientRect();
          if (box) setPlace({ top: box.bottom + 6, right: Math.max(8, window.innerWidth - box.right) });
          setOpen((value) => !value);
        }}
        title={t('naruRemote.hint')}
        aria-label={t('naruRemote.hint')}
        aria-haspopup="menu"
        aria-expanded={open}
        data-naru="remote-button"
        className={cn(
          'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors',
          open ? 'bg-foreground text-background hover:bg-foreground/90' : 'text-muted-foreground hover:bg-accent hover:text-foreground',
        )}
      >
        <ScreenShare className="h-4 w-4" aria-hidden />
      </button>
      {open && <RemoteMenu sessionId={sessionId} place={place} menuRef={menuRef} onClose={() => setOpen(false)} />}
    </div>
  );
}
