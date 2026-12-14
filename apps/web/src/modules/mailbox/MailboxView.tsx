import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ExternalLink, Mailbox, MessageSquare, MessageSquarePlus, RefreshCw, RotateCcw, Zap } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { safeHttpUrl } from '@/shared/safeUrl';
import { Button } from '@/shared/ui';
import { cn } from '@/shared/utils';
import { isOpen, mailboxApi, type MailboxItem } from '@/modules/mailbox/api';
import MailboxChannels from '@/modules/mailbox/MailboxChannels';
import { refreshMailbox, setMailboxSnapshot, useMailbox, useMailboxFocus } from '@/modules/mailbox/mailboxStore';

/**
 * naru (M16, docs/specs/channels.md §3): the mailbox tab beside the flow. Outside
 * news from every project reads like a conversation, oldest at the top; each
 * to-do has one button that opens a new conversation in its project.
 */

const baseName = (folder: string | null) => (folder ? folder.split(/[\\/]/).filter(Boolean).pop() ?? folder : null);

function dayKey(iso: string): string {
  const date = new Date(iso);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function labelTone(item: MailboxItem): string {
  const label = `${item.label ?? ''} ${item.kind ?? ''}`;
  if (/✕|\bx\b|reject|fail/i.test(label)) return 'bg-red-500/10 text-red-700 dark:text-red-400';
  if (/○|approv|ok\b/i.test(label)) return 'bg-green-500/10 text-green-700 dark:text-green-400';
  if (/request|요청/i.test(label)) return 'bg-amber-500/15 text-amber-700 dark:text-amber-400';
  return 'bg-blue-500/10 text-blue-700 dark:text-blue-400';
}

type Props = {
  onOpenSession: (sessionId: string) => void;
};

export default function MailboxView({ onOpenSession }: Props) {
  const { t, i18n } = useTranslation();
  const view = useMailbox();
  const focus = useMailboxFocus();
  const [filter, setFilter] = useState<string | null>(focus?.projectPath ?? null);
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [failed, setFailed] = useState<Record<string, boolean>>({});
  const [checking, setChecking] = useState(false);
  const [showChannels, setShowChannels] = useState(false);
  const [starting, setStarting] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (focus) setFilter(focus.projectPath);
  }, [focus]);

  const items = useMemo(() => (view?.items ?? []).filter((item) => !filter || item.projectPath === filter), [view, filter]);

  const projects = useMemo(() => {
    const folders = new Map<string, number>();
    for (const channel of view?.channels ?? []) folders.set(channel.projectPath, 0);
    for (const item of view?.items ?? []) {
      if (!item.projectPath) continue;
      folders.set(item.projectPath, (folders.get(item.projectPath) ?? 0) + (isOpen(item) ? 1 : 0));
    }
    return [...folders.entries()].map(([path, open]) => ({ path, name: baseName(path) ?? path, open }));
  }, [view]);

  const openTotal = (view?.items ?? []).filter(isOpen).length;

  // Newest at the bottom, like a conversation: start there and follow new mail.
  const lastId = items.length ? items[items.length - 1].id : null;
  useEffect(() => {
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [lastId, filter]);

  const time = (iso: string) => new Date(iso).toLocaleTimeString(i18n.language, { hour: '2-digit', minute: '2-digit', hour12: false });
  // The time alone only for today: a day divider scrolls out of view, and "11:27" from two weeks ago read as today (2026-12-02).
  const stamp = (iso: string) => {
    const date = new Date(iso);
    const today = new Date();
    if (dayKey(iso) === dayKey(today.toISOString())) return time(iso);
    if (dayKey(iso) === dayKey(new Date(today.getTime() - 86_400_000).toISOString())) return `${t('mailbox.yesterday', { defaultValue: 'Yesterday' })} ${time(iso)}`;
    const day = date.toLocaleDateString(i18n.language, date.getFullYear() === today.getFullYear()
      ? { month: 'long', day: 'numeric' }
      : { year: 'numeric', month: 'long', day: 'numeric' });
    return `${day} ${time(iso)}`;
  };
  const fullStamp = (iso: string) => new Date(iso).toLocaleString(i18n.language, { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
  const dayLabel = (iso: string) => {
    const today = new Date();
    const yesterday = new Date(today.getTime() - 86_400_000);
    if (dayKey(iso) === dayKey(today.toISOString())) return t('mailbox.today', { defaultValue: 'Today' });
    if (dayKey(iso) === dayKey(yesterday.toISOString())) return t('mailbox.yesterday', { defaultValue: 'Yesterday' });
    return new Date(iso).toLocaleDateString(i18n.language, { month: 'long', day: 'numeric', weekday: 'short' });
  };

  const act = async (item: MailboxItem, action: 'start' | 'done' | 'reopen') => {
    setBusy((current) => ({ ...current, [item.id]: true }));
    setFailed((current) => ({ ...current, [item.id]: false }));
    const result = await mailboxApi[action](item.id);
    if (!result) setFailed((current) => ({ ...current, [item.id]: true }));
    else if (action === 'done' && view) {
      setMailboxSnapshot({ ...view, items: view.items.map((row) => (row.id === item.id ? { ...row, state: 'done' } : row)) });
    }
    await refreshMailbox();
    setBusy((current) => ({ ...current, [item.id]: false }));
  };

  const checkNow = async () => {
    setChecking(true);
    await mailboxApi.poll();
    await refreshMailbox();
    setChecking(false);
  };

  if (view && !view.connected) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-muted-foreground" data-naru-mailbox="unconnected">
        <Mailbox className="h-8 w-8" strokeWidth={1.5} />
        <p className="font-heading text-lg text-foreground">{t('mailbox.unconnected.title', { defaultValue: 'The mailbox is not connected yet' })}</p>
        <p className="max-w-md text-sm">{t('mailbox.unconnected.body', { defaultValue: 'Ask Claude to open a channel for a project. News from your sites and apps will collect here.' })}</p>
      </div>
    );
  }

  let lastDay = '';
  return (
    <div className="flex h-full flex-col" data-naru-mailbox="view">
      <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center gap-1.5 border-b border-border px-5 py-2.5">
        <FilterChip active={!filter} onClick={() => setFilter(null)} label={t('mailbox.all', { defaultValue: 'All' })} count={openTotal} />
        {projects.map((project) => (
          <FilterChip key={project.path} active={filter === project.path} onClick={() => setFilter(project.path)} label={project.name} count={project.open} title={project.path} />
        ))}
        <span className="flex-1" />
        {Boolean(view?.rules?.length) && (
          <Button
            variant="ghost"
            size="sm"
            className={cn('h-7 gap-1 px-2 text-xs', view?.autoPaused ? 'text-amber-700 dark:text-amber-400' : 'text-blue-700 dark:text-blue-400')}
            onClick={async () => { await mailboxApi.setAutoPaused(!view?.autoPaused); await refreshMailbox(); }}
            title={view?.autoPaused
              ? t('mailbox.auto.resumeHint', { defaultValue: 'Rules that are switched on start work again' })
              : t('mailbox.auto.pauseHint', { defaultValue: 'Stop every rule at once; news keeps arriving' })}
            data-naru-mailbox-auto={view?.autoPaused ? 'paused' : 'on'}
          >
            <Zap className="h-3.5 w-3.5" />
            {view?.autoPaused ? t('mailbox.auto.paused', { defaultValue: 'Automatic work paused' }) : t('mailbox.auto.on', { defaultValue: 'Automatic work on' })}
          </Button>
        )}
        <span className={cn('text-xs', view?.lastError ? 'text-red-700 dark:text-red-400' : 'text-muted-foreground')} title={view?.lastError ?? undefined}>
          {view?.lastError
            ? t('mailbox.pollError', { defaultValue: 'Could not reach the mailbox' })
            : view?.lastPollAt
              ? t('mailbox.checkedAt', { defaultValue: 'Checked {{time}}', time: stamp(view.lastPollAt) })
              : ''}
        </span>
        <Button
          variant="ghost"
          size="sm"
          className={cn('h-7 gap-1 px-2 text-xs', showChannels ? 'bg-accent text-foreground' : 'text-muted-foreground')}
          onClick={() => setShowChannels((open) => !open)}
          aria-expanded={showChannels}
          data-naru-mailbox-channels-toggle
        >
          <Mailbox className="h-3.5 w-3.5" />
          {t('mailbox.channels.button', { defaultValue: 'Channels {{count}}', count: view?.channels.length ?? 0 })}
          <ChevronDown className={cn('h-3 w-3 transition-transform', showChannels && 'rotate-180')} />
        </Button>
        <Button variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs text-muted-foreground" onClick={() => void checkNow()} disabled={checking}>
          <RefreshCw className={cn('h-3.5 w-3.5', checking && 'animate-spin')} />
          {t('mailbox.checkNow', { defaultValue: 'Check now' })}
        </Button>
      </div>

      {showChannels && view && (
        <MailboxChannels view={view} time={stamp}onOpenSession={onOpenSession} onFilter={(projectPath) => { setFilter(projectPath); setShowChannels(false); }} />
      )}

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-3.5 px-5 py-4">
          {view && filter && !view.channels.some((channel) => channel.projectPath === filter) && (
            <div className="flex flex-col items-center gap-2 py-16 text-center text-muted-foreground" data-naru-mailbox="no-channel">
              <p className="font-heading text-lg text-foreground">{t('mailbox.noChannel.title', { defaultValue: 'No channel for {{name}} yet', name: baseName(filter) })}</p>
              <p className="max-w-md text-sm">{t('mailbox.noChannel.body', { defaultValue: 'Claude looks at the app, asks what should reach you, and connects it.' })}</p>
              <Button
                size="sm"
                className="mt-1 h-8 gap-1.5 px-3 text-[12.5px]"
                disabled={starting}
                onClick={async () => {
                  setStarting(true);
                  const started = await mailboxApi.channelChat(filter);
                  setStarting(false);
                  if (started) onOpenSession(started.sessionId);
                }}
              >
                <Mailbox className="h-3.5 w-3.5" />
                {t('mailbox.button.createShort', { defaultValue: 'Open a channel' })}
              </Button>
            </div>
          )}
          {view && items.length === 0 && (!filter || view.channels.some((channel) => channel.projectPath === filter)) && (
            <div className="flex flex-col items-center gap-1 py-20 text-center text-muted-foreground" data-naru-mailbox="empty">
              <p className="font-heading text-lg text-foreground">{t('mailbox.empty.title', { defaultValue: 'The mailbox is empty' })}</p>
              <p className="text-sm">{t('mailbox.empty.body', { defaultValue: 'News that comes through a channel collects here.' })}</p>
            </div>
          )}
          {items.map((item) => {
            const day = dayKey(item.receivedAt);
            const divider = day !== lastDay ? (
              // Sticky: while scrolling, the day of the rows in view stays at the top.
              <div className="sticky top-0 z-10 -my-1 flex items-center gap-3 bg-background py-1 text-[11.5px] text-muted-foreground" key={`day-${item.id}`} data-naru-mailbox-day>
                <span className="h-px flex-1 bg-border" />
                {dayLabel(item.receivedAt)}
                <span className="h-px flex-1 bg-border" />
              </div>
            ) : null;
            lastDay = day;
            return [divider, (
              <MailboxRow
                key={item.id}
                item={item}
                // When it reached the mailbox: a sender's own clock can be off or made up (2026-11-18: "09:00").
                time={stamp(item.receivedAt)}
                fullTime={fullStamp(item.receivedAt)}
                busy={Boolean(busy[item.id])}
                failed={Boolean(failed[item.id])}
                onAct={(action) => void act(item, action)}
                onOpenSession={onOpenSession}
              />
            )];
          })}
        </div>
      </div>
    </div>
  );
}

function FilterChip({ active, onClick, label, count, title }: { active: boolean; onClick: () => void; label: string; count: number; title?: string }) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[12.5px] transition-colors',
        active ? 'border-foreground bg-foreground text-background' : 'border-border bg-card hover:bg-accent',
      )}
    >
      {label}
      {count > 0 && <span className={cn('text-[11px] tabular-nums', active ? 'opacity-80' : 'text-muted-foreground')}>{count}</span>}
    </button>
  );
}

type RowProps = {
  item: MailboxItem;
  time: string;
  fullTime: string;
  busy: boolean;
  failed: boolean;
  onAct: (action: 'start' | 'done' | 'reopen') => void;
  onOpenSession: (sessionId: string) => void;
};

function MailboxRow({ item, time, fullTime, busy, failed, onAct, onOpenSession }: RowProps) {
  const { t } = useTranslation();
  // A channel that was removed later leaves its news behind with no name (it showed the raw "ch_…" id).
  const source = [baseName(item.projectPath), item.channelName].filter(Boolean).join(' · ') || t('mailbox.removedChannel', { defaultValue: 'Removed channel' });
  const seal = item.channelName ? Array.from(item.channelName)[0] ?? '·' : '·';
  // Only a web address opens (security-hardening B6); anything else shows no link.
  const link = safeHttpUrl(item.link);
  const stateLabel = item.state === 'new'
    ? (item.todo ? <span className="inline-flex items-center gap-1 text-[11.5px] text-red-700 dark:text-red-400"><span className="h-1.5 w-1.5 rounded-full bg-red-600" />{t('mailbox.state.new', { defaultValue: 'New' })}</span> : null)
    : item.state === 'working'
      ? <span className="inline-flex items-center gap-1 text-[11.5px] text-green-700 dark:text-green-400"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-green-600" />{t('mailbox.state.working', { defaultValue: 'Claude is on it' })}</span>
      : <span className="text-[11.5px] text-muted-foreground">{t('mailbox.state.done', { defaultValue: 'Done' })}</span>;

  return (
    <div className="grid grid-cols-[34px_minmax(0,1fr)] gap-2.5" data-naru-mailbox-item={item.id} data-state={item.state}>
      <div className={cn(
        'grid h-[34px] w-[34px] place-items-center rounded-md border-[1.5px] bg-card font-heading text-base',
        item.todo ? 'border-red-700/80 text-red-700 dark:border-red-400/70 dark:text-red-400' : 'border-border text-muted-foreground',
      )}>
        {seal}
      </div>
      <div className="flex min-w-0 flex-col gap-1.5">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs">
          <span className="text-[13px] font-semibold text-foreground">{source}</span>
          <time className="text-[11.5px] text-muted-foreground" dateTime={item.receivedAt} title={fullTime}>{time}</time>
          {stateLabel}
        </div>

        {item.todo ? (
          <div className={cn('flex max-w-[640px] flex-col gap-1.5 rounded-[4px_10px_10px_10px] border border-border bg-card px-3.5 py-2.5', item.state === 'done' && 'opacity-60')}>
            {(item.label || item.kind) && (
              <span className={cn('w-max rounded px-1.5 py-px text-[11.5px] font-medium', labelTone(item))}>{item.label ?? item.kind}</span>
            )}
            <div className="text-sm font-medium text-foreground [overflow-wrap:anywhere]">{item.title}</div>
            {item.body && <div className="whitespace-pre-wrap border-l-2 border-border pl-2.5 text-[13.5px] text-foreground [overflow-wrap:anywhere]">{item.body}</div>}
            {link && (
              <a href={link} target="_blank" rel="noreferrer" className="inline-flex w-max items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
                <ExternalLink className="h-3 w-3" />
                {t('mailbox.openLink', { defaultValue: 'Open where it came from' })}
              </a>
            )}
            {item.state === 'new' && (
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                <Button size="sm" className="h-8 gap-1.5 px-3 text-[12.5px]" disabled={busy} onClick={() => onAct('start')} data-naru-mailbox-start>
                  <MessageSquarePlus className="h-3.5 w-3.5" />
                  {t('mailbox.start', { defaultValue: 'Start a new conversation' })}
                </Button>
                <Button size="sm" variant="outline" className="h-8 gap-1.5 px-3 text-[12.5px]" disabled={busy} onClick={() => onAct('done')}>
                  <Check className="h-3.5 w-3.5" />
                  {t('mailbox.done', { defaultValue: 'Done' })}
                </Button>
                {failed && <span className="text-xs text-red-700 dark:text-red-400">{t('mailbox.failed', { defaultValue: 'That did not work. Try again in a moment.' })}</span>}
              </div>
            )}
            {item.state === 'done' && (
              // Done, but its content can still open a new conversation.
              <div className="flex flex-wrap items-center gap-1">
                <Button size="sm" variant="outline" className="h-7 gap-1 px-2.5 text-xs" disabled={busy} onClick={() => onAct('start')} data-naru-mailbox-start>
                  <MessageSquarePlus className="h-3 w-3" />
                  {t('mailbox.start', { defaultValue: 'Start a new conversation' })}
                </Button>
                {!item.sessionId && (
                  <Button size="sm" variant="ghost" className="h-7 w-max gap-1 px-2 text-xs text-muted-foreground" disabled={busy} onClick={() => onAct('reopen')}>
                    <RotateCcw className="h-3 w-3" />
                    {t('mailbox.reopen', { defaultValue: 'Reopen' })}
                  </Button>
                )}
              </div>
            )}
          </div>
        ) : (
          // A plain notice: one dashed line, its link, and a quiet ✓ to put it away.
          <div className={cn('group/notice flex max-w-[640px] items-center gap-2 rounded-md border border-dashed border-border px-2.5 py-1.5 text-[12.5px] text-muted-foreground', item.state === 'done' && 'opacity-60')}>
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              {/* The label is not repeated when the title already starts with it ("시험" + "[시험] …"). */}
              {item.label && !item.title.startsWith(`[${item.label}]`) && <span className="mr-1.5">{item.label}</span>}
              <span className="font-medium text-foreground">{item.title}</span>
              {item.body && <span className="ml-1.5">{item.body.length > 80 ? `${item.body.slice(0, 80)}…` : item.body}</span>}
            </span>
            {item.state !== 'working' && (
              // Words, not just an icon (2026-11-18: an icon alone was not seen as a button).
              <button type="button" className="inline-flex flex-shrink-0 items-center gap-1 rounded border border-border bg-card px-1.5 py-0.5 text-[11.5px] text-foreground hover:bg-accent" disabled={busy} onClick={() => onAct('start')} title={t('mailbox.startFromNotice', { defaultValue: 'Start a new conversation with this' })} data-naru-mailbox-start>
                <MessageSquarePlus className="h-3 w-3" />
                {t('mailbox.start', { defaultValue: 'Start a new conversation' })}
              </button>
            )}
            {link && (
              <a href={link} target="_blank" rel="noreferrer" className="flex-shrink-0 rounded p-0.5 hover:bg-accent hover:text-foreground" title={t('mailbox.openLink', { defaultValue: 'Open where it came from' })} aria-label={t('mailbox.openLink', { defaultValue: 'Open where it came from' })}>
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
            {item.state === 'new' ? (
              <button type="button" className="flex-shrink-0 rounded p-0.5 opacity-60 hover:bg-accent hover:text-foreground hover:opacity-100 group-hover/notice:opacity-100" disabled={busy} onClick={() => onAct('done')} title={t('mailbox.noticeDone', { defaultValue: 'Seen — put away' })} aria-label={t('mailbox.noticeDone', { defaultValue: 'Seen — put away' })} data-naru-mailbox-notice-done>
                <Check className="h-3.5 w-3.5" />
              </button>
            ) : (
              <Check className="h-3.5 w-3.5 flex-shrink-0 text-green-700 dark:text-green-400" />
            )}
          </div>
        )}

        {item.sessionId && (
          <div className="flex max-w-[640px] items-start gap-1.5 pl-1 text-[12.5px] text-muted-foreground">
            <span className="flex-shrink-0">↳</span>
            {item.ruleId && <Zap className="mt-[3px] h-3 w-3 flex-shrink-0 text-blue-700 dark:text-blue-400" aria-label={t('mailbox.auto.started', { defaultValue: 'Started by a rule' })} />}
            {item.state === 'done' && <Check className="mt-[3px] h-3 w-3 flex-shrink-0 text-green-700 dark:text-green-400" />}
            <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              <span className="text-foreground">「{(item.sessionTitle ?? '').replace(/^⚡\s*/, '')}」</span>
              {item.result ? ` ${item.result}` : item.state === 'working' ? ` ${t('mailbox.inProgress', { defaultValue: 'in progress' })}` : ''}
              <span className="ml-1.5 inline-flex flex-wrap items-center gap-1 align-middle">
                <button type="button" className="inline-flex items-center gap-1 rounded px-1 hover:bg-accent hover:text-foreground" onClick={() => onOpenSession(item.sessionId as string)}>
                  <MessageSquare className="h-3 w-3" />
                  {t('mailbox.openSession', { defaultValue: 'Open conversation' })}
                </button>
                {item.state === 'done' && (
                  <button type="button" className="inline-flex items-center gap-1 rounded px-1 hover:bg-accent hover:text-foreground" disabled={busy} onClick={() => onAct('reopen')}>
                    <RotateCcw className="h-3 w-3" />
                    {t('mailbox.reopen', { defaultValue: 'Reopen' })}
                  </button>
                )}
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
