import { useState } from 'react';
import { Filter, Trash2, Wand2, X, Zap } from 'lucide-react';

import { cn } from '@/shared/utils';
import { useTranslation } from 'react-i18next';

import { Button } from '@/shared/ui';
import { mailboxApi, type MailboxView } from '@/modules/mailbox/api';
import { refreshMailbox } from '@/modules/mailbox/mailboxStore';

/**
 * naru (M16, channels.md §3): the channels (통로) behind the mailbox — which
 * project each one feeds, how much it brought and when, and the three things a
 * non-developer does with one: look at its news, ask Claude to change it, remove it.
 * Opening a new channel stays on the sidebar's project button (Claude asks there).
 */

const baseName = (folder: string) => folder.split(/[\\/]/).filter(Boolean).pop() ?? folder;

type Props = {
  view: MailboxView;
  onFilter: (projectPath: string) => void;
  onOpenSession: (sessionId: string) => void;
  time: (iso: string) => string;
};

export default function MailboxChannels({ view, onFilter, onOpenSession, time }: Props) {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  const askClaude = async (channel: MailboxView['channels'][number]) => {
    setBusy(channel.id);
    setFailed(null);
    const started = await mailboxApi.editChat(channel);
    setBusy(null);
    if (started) onOpenSession(started.sessionId);
    else setFailed(channel.id);
  };

  const remove = async (id: string) => {
    setBusy(id);
    setFailed(null);
    const ok = await mailboxApi.removeChannel(id);
    setBusy(null);
    setConfirming(null);
    if (!ok) setFailed(id);
    await refreshMailbox();
  };

  return (
    <div className="mx-auto w-full max-w-3xl border-b border-border px-5 py-3" data-naru-mailbox="channels">
      <p className="mb-2.5 text-xs text-muted-foreground">
        {t('mailbox.channels.hint', { defaultValue: 'Channels are how your sites and apps send news here. To open a new one, hover a project in the sidebar and press its mailbox button.' })}
      </p>
      {view.channels.length === 0 && (
        <p className="py-2 text-sm text-muted-foreground">{t('mailbox.channels.none', { defaultValue: 'No channels yet.' })}</p>
      )}
      <div className="flex flex-col gap-2">
        {view.channels.map((channel) => {
          const items = view.items.filter((item) => item.channelId === channel.id);
          const open = items.filter((item) => item.todo && item.state === 'new').length;
          const last = items.length ? items[items.length - 1].receivedAt : null;
          return (
            <div key={channel.id} className="rounded-md border border-border bg-card px-3 py-2.5" data-naru-mailbox-channel={channel.id}>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                <div className="grid h-7 w-7 flex-shrink-0 place-items-center rounded border-[1.5px] border-red-700/80 font-heading text-sm text-red-700 dark:border-red-400/70 dark:text-red-400">
                  {Array.from(channel.name)[0] ?? '·'}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-foreground">
                    {channel.name}
                    <span className="ml-1.5 font-normal text-muted-foreground">· {baseName(channel.projectPath)}</span>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {items.length === 0
                      ? t('mailbox.channels.noNews', { defaultValue: 'No news yet' })
                      : t('mailbox.channels.stats', { defaultValue: '{{count}} received · {{open}} to do · last {{time}}', count: items.length, open, time: time(last as string) })}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <Button variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs" onClick={() => onFilter(channel.projectPath)}>
                    <Filter className="h-3 w-3" />
                    {t('mailbox.channels.only', { defaultValue: 'Only this project' })}
                  </Button>
                  <Button variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs" disabled={busy === channel.id} onClick={() => void askClaude(channel)} data-naru-mailbox-channel-edit>
                    <Wand2 className="h-3 w-3" />
                    {t('mailbox.channels.edit', { defaultValue: 'Ask Claude to change it' })}
                  </Button>
                  <Button variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs text-red-700 hover:text-red-800 dark:text-red-400" disabled={busy === channel.id} onClick={() => setConfirming(channel.id)}>
                    <Trash2 className="h-3 w-3" />
                    {t('mailbox.channels.remove', { defaultValue: 'Remove' })}
                  </Button>
                </div>
              </div>
              <RuleList view={view} channelId={channel.id} />
              {confirming === channel.id && (
                <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded bg-red-500/10 px-2.5 py-2 text-xs text-foreground">
                  <span className="min-w-0 flex-1">
                    {t('mailbox.channels.removeConfirm', { defaultValue: 'Naru stops receiving from this channel. The app keeps sending until its code is removed; ask Claude to tidy it up.' })}
                  </span>
                  <Button size="sm" variant="destructive" className="h-7 px-2.5 text-xs" disabled={busy === channel.id} onClick={() => void remove(channel.id)}>
                    {t('mailbox.channels.removeYes', { defaultValue: 'Remove channel' })}
                  </Button>
                  <Button size="sm" variant="ghost" className="h-7 px-2.5 text-xs" onClick={() => setConfirming(null)}>
                    {t('mailbox.channels.cancel', { defaultValue: 'Cancel' })}
                  </Button>
                </div>
              )}
              {failed === channel.id && (
                <p className="mt-1.5 text-xs text-red-700 dark:text-red-400">{t('mailbox.failed', { defaultValue: 'That did not work. Try again in a moment.' })}</p>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * M16 3단계 (channels.md §4): this channel's automatic-work rules. Claude makes them in a
 * conversation and they arrive switched off; turning one on is this switch, the user's.
 */
function RuleList({ view, channelId }: { view: MailboxView; channelId: string }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState<string | null>(null);
  const rules = (view.rules ?? []).filter((rule) => rule.channelId === channelId);
  const labelOf = (kind: string) => (kind === '*'
    ? t('mailbox.rules.anyKind', { defaultValue: 'Any news' })
    : view.items.find((item) => item.channelId === channelId && item.kind === kind)?.label ?? kind);
  const act = async (id: string, change: () => Promise<boolean>) => {
    setBusy(id);
    await change();
    await refreshMailbox();
    setBusy(null);
  };
  if (!rules.length) {
    return (
      <p className="mt-2 pl-10 text-xs text-muted-foreground">
        {t('mailbox.rules.none', { defaultValue: 'To have Claude start work by itself when news arrives, say so in a conversation (e.g. "when a correction request comes, collect the notes").' })}
      </p>
    );
  }
  return (
    <div className="mt-2 flex flex-col gap-1 pl-10" data-naru-mailbox-rules>
      {rules.map((rule) => (
        <div key={rule.id} className={cn('flex items-start gap-2 rounded px-2 py-1.5 text-[12.5px]', rule.enabled ? 'bg-blue-500/10' : 'bg-muted/60')} data-naru-mailbox-rule={rule.id} data-enabled={rule.enabled}>
          <Zap className={cn('mt-0.5 h-3.5 w-3.5 flex-shrink-0', rule.enabled ? 'text-blue-700 dark:text-blue-400' : 'text-muted-foreground')} />
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            <span className="mr-1 rounded border border-border bg-card px-1.5 py-px text-[11.5px]">{labelOf(rule.kind)}</span>
            {t('mailbox.rules.then', { defaultValue: 'arrives →' })} <span className="font-medium text-foreground">{rule.instruction}</span>
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={rule.enabled}
            aria-label={t('mailbox.rules.toggle', { defaultValue: 'Start by itself' })}
            title={rule.enabled ? t('mailbox.rules.on', { defaultValue: 'On — starts by itself' }) : t('mailbox.rules.off', { defaultValue: 'Off — turn on to let Claude start by itself' })}
            disabled={busy === rule.id}
            onClick={() => void act(rule.id, () => mailboxApi.setRuleEnabled(rule.id, !rule.enabled))}
            className={cn('relative mt-0.5 h-[18px] w-8 flex-shrink-0 rounded-full border transition-colors', rule.enabled ? 'border-blue-700 bg-blue-700 dark:border-blue-500 dark:bg-blue-500' : 'border-border bg-muted')}
            data-naru-mailbox-rule-switch
          >
            <span className={cn('absolute top-[2px] h-3 w-3 rounded-full transition-all', rule.enabled ? 'left-[15px] bg-white' : 'left-[2px] bg-muted-foreground')} />
          </button>
          <button
            type="button"
            className="mt-0.5 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
            aria-label={t('mailbox.rules.remove', { defaultValue: 'Remove rule' })}
            title={t('mailbox.rules.remove', { defaultValue: 'Remove rule' })}
            disabled={busy === rule.id}
            onClick={() => void act(rule.id, () => mailboxApi.removeRule(rule.id))}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
