import { useEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Keyboard, Loader2, Monitor, MonitorPlay, ScreenShare, Settings, X } from 'lucide-react';

import { authenticatedFetch } from '@/shared/api';
import { cn } from '@/shared/utils';
import { usePaletteOps } from '@/modules/command-palette';
import { watchingOwnScreen } from '@/modules/side-view/computerScreen';
import {
  closeComputerScreen,
  focusComputerScreenPopup,
  openComputerScreen,
  remoteScreenBridge,
  remoteShortcutKeys,
  subscribeOpenRemoteScreens,
  type OpenRemoteScreen,
} from '@/modules/side-view/remoteScreen';
import { useScreenShare } from '@/modules/side-view/useScreenShare';

/**
 * naru (docs/specs/computer-screen.md §10, §14): the header's [원격] button, beside the side
 * view's globe. Shows live open-window status on the button and menu, lists computers ready to
 * open, and displays a concise shortcut & Key Lock guide right when picking a computer.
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

function RemoteRow({ computer, sessionId, openItem, onDone, onSettings }: {
  computer: Computer;
  sessionId: string | null;
  openItem: OpenRemoteScreen | null;
  onDone: () => void;
  onSettings: () => void;
}) {
  const { t } = useTranslation('chat');
  const share = useScreenShare(computer.id);
  const state = remoteRowState(share, watchingOwnScreen(computer.id));
  const url = share.status?.url ?? null;
  const opens = state === 'ready' && Boolean(url);
  const leads = state === 'off' || state === 'needs';
  const rowKey = computer.id ?? 'local';

  const statusText = openItem
    ? (openItem.captureMode ? t('naruRemote.state.openCapture') : t('naruRemote.state.open'))
    : t(`naruRemote.state.${state}`);

  return (
    <div className="flex items-center gap-1" data-naru="remote-row-wrap" data-open={openItem ? 'true' : 'false'}>
      <button
        type="button"
        role="menuitem"
        disabled={!opens && !leads && !openItem}
        onClick={() => {
          if (opens && url) {
            openComputerScreen(url, {
              sessionId,
              computerId: computer.id,
              title: t('naruRemote.windowTitle', { name: computer.name }),
              name: computer.name,
              platform: share.status?.platform,
            });
          } else if (openItem) {
            focusComputerScreenPopup(rowKey);
          } else {
            onSettings();
          }
          onDone();
        }}
        className={cn(
          'flex min-w-0 flex-1 items-center gap-2.5 rounded-md px-2 py-2 text-left transition-colors',
          opens || leads || openItem ? 'hover:bg-accent' : 'cursor-default',
        )}
        data-naru="remote-row"
        data-state={state}
      >
        <span
          className={cn(
            'relative flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-muted/60',
            openItem
              ? (openItem.captureMode ? 'bg-amber-500/15 text-amber-500' : 'bg-sky-500/15 text-sky-500')
              : opens
                ? 'text-primary'
                : 'text-muted-foreground',
          )}
        >
          <Monitor className="h-4 w-4" aria-hidden />
          {openItem && (
            <span
              className={cn(
                'absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full ring-2 ring-popover',
                openItem.captureMode ? 'bg-amber-500' : 'bg-sky-500',
              )}
              aria-hidden
            />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className={cn('block truncate text-sm', opens || openItem ? 'font-medium text-foreground' : 'text-muted-foreground')}>
            {computer.name}
          </span>
          <span
            className={cn(
              'block truncate text-[11px]',
              openItem ? (openItem.captureMode ? 'text-amber-600 dark:text-amber-400' : 'text-sky-600 dark:text-sky-400') : 'text-muted-foreground',
            )}
          >
            {statusText}
          </span>
        </span>
        {state === 'checking' || state === 'working' ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-muted-foreground" aria-hidden />
        ) : opens || openItem ? (
          <MonitorPlay className={cn('h-4 w-4 shrink-0', openItem ? 'text-sky-500' : 'text-primary')} aria-hidden />
        ) : null}
      </button>
      {openItem && (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            closeComputerScreen(rowKey);
          }}
          title={t('naruRemote.closeWindow')}
          aria-label={t('naruRemote.closeWindow')}
          data-naru="remote-close"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/15 hover:text-destructive"
        >
          <X className="h-3.5 w-3.5" aria-hidden />
        </button>
      )}
    </div>
  );
}

function RemoteMenu({ sessionId, openItems, place, menuRef, onClose }: {
  sessionId: string | null;
  openItems: OpenRemoteScreen[];
  /** Under the button, right edges aligned (the header clips anything inside it). */
  place: { top: number; right: number };
  menuRef: RefObject<HTMLDivElement>;
  onClose: () => void;
}) {
  const { t } = useTranslation('chat');
  const paletteOps = usePaletteOps();
  const [computers, setComputers] = useState<Computer[] | null>(null);
  const isDesktopApp = Boolean(remoteScreenBridge());
  const keys = remoteShortcutKeys();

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
  const openByKey = new Map(openItems.map((item) => [item.key, item]));

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={t('naruRemote.title')}
      style={{ top: place.top, right: place.right }}
      className="fixed z-[80] w-80 rounded-lg border border-border bg-popover p-1.5 text-popover-foreground shadow-lg"
      data-naru="remote-menu"
    >
      <p className="px-2 pb-1 pt-1 text-xs font-medium text-foreground">{t('naruRemote.title')}</p>
      {computers ? (
        computers.map((computer) => (
          <RemoteRow
            key={computer.id ?? 'local'}
            computer={computer}
            sessionId={sessionId}
            openItem={openByKey.get(computer.id ?? 'local') ?? null}
            onDone={onClose}
            onSettings={toSettings}
          />
        ))
      ) : (
        <div className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          {t('naruRemote.state.checking')}
        </div>
      )}

      {/* Shortcut & Key Lock guide shown right when choosing a computer (§14) */}
      <div className="mt-1.5 rounded-md border border-border/70 bg-muted/40 px-2.5 py-2" data-naru="remote-shortcuts-guide">
        <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-foreground">
          <Keyboard className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
          <span>{t('naruRemote.guide.heading')}</span>
        </div>
        {isDesktopApp ? (
          <div className="space-y-1 text-[11px]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">{t('naruRemote.guide.returnNaru')}</span>
              <kbd className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] text-foreground">{keys.returnNaru}</kbd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">{t('naruRemote.guide.keyLock')}</span>
              <kbd className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] text-foreground">{keys.capture}</kbd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">{t('naruRemote.guide.hangulSwitch')}</span>
              <kbd className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] text-foreground">{keys.hangul}</kbd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">{t('naruRemote.guide.helpWindow')}</span>
              <kbd className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] text-foreground">{keys.guide}</kbd>
            </div>
            <p className="pt-1 text-[10.5px] leading-relaxed text-muted-foreground">{t('naruRemote.guide.keyLockHint')}</p>
          </div>
        ) : (
          <p className="text-[11px] leading-relaxed text-muted-foreground">{t('naruRemote.guide.browserNote')}</p>
        )}
      </div>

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
  const [openItems, setOpenItems] = useState<OpenRemoteScreen[]>([]);
  const [place, setPlace] = useState({ top: 0, right: 0 });
  const rootRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => subscribeOpenRemoteScreens(setOpenItems), []);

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

  const hasOpen = openItems.length > 0;
  const anyCapture = openItems.some((item) => item.captureMode);
  const keys = remoteShortcutKeys();
  const buttonHint = hasOpen
    ? t('naruRemote.hintActive', { names: openItems.map((item) => item.name).join(', '), returnKey: keys.returnNaru })
    : t('naruRemote.hint');

  return (
    <div ref={rootRef} className={cn('relative shrink-0', className)}>
      <button
        type="button"
        onClick={() => {
          const box = rootRef.current?.getBoundingClientRect();
          if (box) setPlace({ top: box.bottom + 6, right: Math.max(8, window.innerWidth - box.right) });
          setOpen((value) => !value);
        }}
        title={buttonHint}
        aria-label={buttonHint}
        aria-haspopup="menu"
        aria-expanded={open}
        data-naru="remote-button"
        data-remote-active={hasOpen ? 'true' : 'false'}
        className={cn(
          'relative flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors',
          open
            ? 'bg-foreground text-background hover:bg-foreground/90'
            : hasOpen
              ? (anyCapture
                ? 'bg-amber-500/15 text-amber-600 hover:bg-amber-500/25 dark:text-amber-400'
                : 'bg-sky-500/15 text-sky-600 hover:bg-sky-500/25 dark:text-sky-400')
              : 'text-muted-foreground hover:bg-accent hover:text-foreground',
        )}
      >
        <ScreenShare className="h-4 w-4" aria-hidden />
        {hasOpen && (
          <span
            data-naru="remote-active-dot"
            className={cn(
              'absolute right-1 top-1 h-2 w-2 rounded-full ring-2 ring-background',
              anyCapture ? 'bg-amber-500' : 'bg-sky-500',
            )}
            aria-hidden
          />
        )}
      </button>
      {open && (
        <RemoteMenu
          sessionId={sessionId}
          openItems={openItems}
          place={place}
          menuRef={menuRef}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}
