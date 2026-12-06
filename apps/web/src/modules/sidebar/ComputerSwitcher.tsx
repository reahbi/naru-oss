import { useContext, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { ChevronDown, Plus } from 'lucide-react';

import { isMacPlatform } from '@/shared/shortcuts';
import { cn } from '@/shared/utils';
import { computerSeal, syncDesktopComputers, useDesktopComputers } from '@/shared/desktopComputers';
import WebSocketContext from '@/shared/context/WebSocketContext';
import AddComputerDialog from '@/modules/sidebar/AddComputerDialog';

type HubComputersChanged = { kind?: string; added?: Array<{ id: string; origin: string }> };

/**
 * naru (2026-11-27): the computer button that replaces the desktop app's rail
 * of computers. Shows the open computer's seal; the list switches computers,
 * a right-click on one opens the app's menu for it (rename, move, remove), and
 * "Add a computer" opens the two-way add window (ask naru, or do it yourself). Renders nothing outside the
 * desktop app, and while it is on screen the app hides its own rail.
 */
export default function ComputerSwitcher({ t, compact = false }: { t: TFunction; compact?: boolean }) {
  const computers = useDesktopComputers();
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const subscribe = useContext(WebSocketContext)?.subscribe;
  const inApp = Boolean(computers);

  // 2026-12-01: the hub just added a computer (here, in Settings, or by the AI): put it in the
  // app's list too, so it shows in this button without a reload.
  useEffect(() => {
    if (!inApp || !subscribe) return undefined;
    return subscribe((event) => {
      const change = event as HubComputersChanged;
      if (change.kind === 'hub_computers_changed') void syncDesktopComputers(Array.isArray(change.added) ? change.added : []);
    });
  }, [inApp, subscribe]);

  useEffect(() => {
    if (!open) return undefined;
    const close = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  if (!computers?.state) return null;
  const { state, select, menu } = computers;
  const active = state.hosts.find((host) => host.id === state.activeHostId) ?? state.hosts[0];
  if (!active) return null;
  const online = (id: string) => state.status[id]?.online === true;
  const modKey = isMacPlatform() ? '⌘' : 'Ctrl+';
  const activeName = active.caption || active.name;

  return (
    <div ref={rootRef} className="relative" data-naru="computer-switcher">
      <button
        type="button"
        onClick={() => setOpen((previous) => !previous)}
        aria-expanded={open}
        aria-haspopup="menu"
        title={t('computers.switchTitle', { name: activeName, defaultValue: 'Computer: {{name}} · switch' })}
        className={cn(
          'flex items-center gap-1 rounded-lg px-1 py-0.5 text-muted-foreground hover:bg-accent/80 hover:text-foreground',
          open && 'bg-accent text-foreground',
        )}
      >
        <span className="relative flex h-6 w-6 items-center justify-center rounded-[3px] bg-foreground font-heading text-[13px] leading-none text-background">
          {computerSeal(active)}
          <span
            className={cn('absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full border border-background', online(active.id) ? 'bg-emerald-500' : 'bg-muted-foreground')}
            aria-hidden
          />
        </span>
        {!compact && <span className="max-w-[4.5rem] truncate text-[11px]">{activeName}</span>}
        <ChevronDown className="h-3 w-3" aria-hidden />
      </button>
      {open && (
        <div
          role="menu"
          className="absolute left-0 top-full z-50 mt-1 w-64 rounded-lg border border-border bg-popover p-1.5 text-popover-foreground shadow-xl"
        >
          <p className="px-2 pb-1 pt-0.5 text-[11px] font-medium text-muted-foreground">
            {t('computers.title', { defaultValue: 'Switch computer' })}
          </p>
          {state.hosts.map((host, index) => {
            const current = host.id === active.id;
            return (
              <button
                key={host.id}
                type="button"
                role="menuitem"
                data-naru-computer={host.id}
                onClick={() => {
                  setOpen(false);
                  if (!current) select(host.id);
                }}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setOpen(false);
                  menu(host.id);
                }}
                className={cn('flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent', current && 'bg-accent/60')}
              >
                <span
                  className={cn(
                    'flex h-6 w-6 shrink-0 items-center justify-center rounded-[3px] border font-heading text-[13px] leading-none',
                    current ? 'border-foreground bg-foreground text-background' : 'border-muted-foreground/60 text-muted-foreground',
                  )}
                >
                  {computerSeal(host)}
                </span>
                <span className="min-w-0 flex-1 truncate" title={host.name}>{host.caption || host.name}</span>
                <span className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
                  <span className={cn('h-1.5 w-1.5 rounded-full', online(host.id) ? 'bg-emerald-500' : 'bg-muted-foreground/60')} aria-hidden />
                  {online(host.id) ? t('computers.online', { defaultValue: 'On' }) : t('computers.offline', { defaultValue: 'Off' })}
                  {index < 9 && <span className="tabular-nums"> · {modKey}{index + 1}</span>}
                </span>
              </button>
            );
          })}
          <button
            type="button"
            role="menuitem"
            onClick={() => { setOpen(false); setAdding(true); }}
            data-naru="computer-add"
            className="mt-0.5 flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <span className="flex h-6 w-6 items-center justify-center rounded-[3px] border border-dashed border-muted-foreground/60">
              <Plus className="h-3 w-3" aria-hidden />
            </span>
            {t('computers.add', { defaultValue: 'Add a computer' })}
          </button>
          <p className="mt-1 border-t border-border px-2 pt-1.5 text-[11px] leading-snug text-muted-foreground">
            {t('computers.note', { defaultValue: 'Right-click a computer to rename, move or remove it.' })}
          </p>
        </div>
      )}
      {adding && <AddComputerDialog open={adding} onOpenChange={setAdding} />}
    </div>
  );
}
