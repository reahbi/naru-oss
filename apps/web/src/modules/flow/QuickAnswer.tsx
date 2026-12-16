import { useEffect, useState } from 'react';
import { ArrowRight, Check, Send } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/shared/ui';
import { cn } from '@/shared/utils';
import { flowApi, type FlowDaySession, type PendingView } from '@/modules/flow/api';
import { rowKind } from '@/modules/flow/layout';

/**
 * naru (2026-11-29, answering from the flow): [답하기] opens this under the row instead of
 * the chat. A pick question shows its options, a tool asks allow / deny, a plan "go
 * ahead", and a question the last turn asked in words takes a short reply that starts
 * the next turn. Several questions at once, or a computer on older code, go to the chat.
 */

type Phase = 'loading' | 'ready' | 'sending' | 'sent';

export function SentNote() {
  const { t } = useTranslation();
  return (
    <div data-naru="flow-quick" data-phase="sent" onClick={(event) => event.stopPropagation()} className="mt-2 flex items-center gap-2 text-[13.5px] font-semibold text-emerald-700 dark:text-emerald-300">
      <Check className="h-4 w-4" />{t('flow.quick.sent', { defaultValue: 'Sent — the work carries on.' })}
    </div>
  );
}

export default function QuickAnswer({ session, onOpenSession, onSent, compact = false }: { session: FlowDaySession; onOpenSession: (sessionId: string) => void; onSent?: () => void; compact?: boolean }) {
  const { t } = useTranslation();
  const kind = rowKind(session);
  const [phase, setPhase] = useState<Phase>(kind === 'mine' ? 'loading' : 'ready');
  const [pending, setPending] = useState<PendingView | null>(null);
  const [oldServer, setOldServer] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (kind !== 'mine') return undefined;
    let cancelled = false;
    void flowApi.pending(session.sessionId).then((result) => {
      if (cancelled) return;
      if (!result) setOldServer(true);
      setPending(result?.pending[0] ?? null);
      setPhase('ready');
    });
    return () => { cancelled = true; };
  }, [kind, session.sessionId]);

  const done = (result: { ok: boolean; error: string | null }) => {
    if (result.ok) {
      setPhase('sent');
      onSent?.();
      return;
    }
    setPhase('ready');
    setError(result.error || t('flow.quick.failed', { defaultValue: 'Could not send it. Try again, or answer in the chat.' }));
  };
  const answer = (body: { choices?: string[]; text?: string; allow?: boolean }) => {
    if (!pending) return;
    setError(null);
    setPhase('sending');
    void flowApi.answer(session.sessionId, { requestId: pending.requestId, ...body }).then(done);
  };
  const reply = () => {
    const content = text.trim();
    if (!content) return;
    setError(null);
    setPhase('sending');
    void flowApi.reply(session.sessionId, content).then(done);
  };
  const busy = phase === 'sending';
  const toChat = (
    <button type="button" data-naru="flow-quick-chat" onClick={() => onOpenSession(session.sessionId)} className="inline-flex items-center gap-1 text-[12.5px] text-muted-foreground hover:text-foreground">
      {t('flow.quick.inChat', { defaultValue: 'See it in the chat' })}<ArrowRight className="h-3 w-3" />
    </button>
  );

  if (phase === 'sent') return <SentNote />;
  if (phase === 'loading') {
    return <div data-naru="flow-quick" data-phase="loading" onClick={(event) => event.stopPropagation()} className="mt-2 text-[13px] text-muted-foreground">{t('flow.panel.loading', { defaultValue: 'Loading…' })}</div>;
  }

  // What to show: the runtime's request when there is one, else a reply box (a worded question,
  // or a "your turn" whose request is gone because the server restarted).
  const replyBox = (
    <form className="flex items-center gap-2" onSubmit={(event) => { event.preventDefault(); reply(); }}>
      <input
        data-naru="flow-quick-input"
        value={text}
        onChange={(event) => setText(event.target.value)}
        disabled={busy}
        placeholder={pending?.kind === 'pick' ? t('flow.quick.own', { defaultValue: 'Or write your own answer' }) : t('flow.quick.placeholder', { defaultValue: 'Write the answer' })}
        className="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-[14px] outline-none focus:border-ring"
      />
      <Button type="submit" size="sm" disabled={busy || !text.trim()} className="h-9 shrink-0 gap-1 px-3 text-[13px] font-semibold [&_svg]:size-3.5">
        <Send />{t('flow.quick.send', { defaultValue: 'Send' })}
      </Button>
    </form>
  );

  let body: React.ReactNode;
  if (oldServer) {
    body = (
      <Button size="sm" className="h-8 gap-1 text-[13px]" onClick={() => onOpenSession(session.sessionId)}>
        {t('flow.panel.answerInChat', { defaultValue: 'Answer in the chat' })}<ArrowRight />
      </Button>
    );
  } else if (pending?.kind === 'pick') {
    const own = text.trim();
    body = (
      <>
        {!compact && <p className="text-[14px] font-semibold text-foreground">{pending.question}</p>}
        <div className="flex flex-wrap gap-1.5" data-naru="flow-quick-options">
          {pending.options.map((option) => {
            const on = picked.includes(option.label);
            return (
              <Button
                key={option.label}
                size="sm"
                variant="outline"
                disabled={busy}
                title={option.description ?? undefined}
                data-naru="flow-quick-option"
                onClick={() => {
                  if (!pending.multi) { answer({ choices: [option.label] }); return; }
                  setPicked((previous) => (on ? previous.filter((label) => label !== option.label) : [...previous, option.label]));
                }}
                className={cn('h-9 px-3 text-[13.5px]', on && 'border-foreground bg-accent')}
              >
                {option.label}
              </Button>
            );
          })}
        </div>
        <form className="flex items-center gap-2" onSubmit={(event) => { event.preventDefault(); if (own || picked.length) answer({ choices: picked, text: own }); }}>
          <input
            data-naru="flow-quick-input"
            value={text}
            onChange={(event) => setText(event.target.value)}
            disabled={busy}
            placeholder={t('flow.quick.own', { defaultValue: 'Or write your own answer' })}
            className="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-[14px] outline-none focus:border-ring"
          />
          {(pending.multi || own) && (
            <Button type="submit" size="sm" disabled={busy || (!own && !picked.length)} className="h-9 shrink-0 gap-1 px-3 text-[13px] font-semibold [&_svg]:size-3.5"><Send />{t('flow.quick.send', { defaultValue: 'Send' })}</Button>
          )}
        </form>
      </>
    );
  } else if (pending?.kind === 'approval') {
    body = (
      <>
        <p className="text-[13.5px] text-foreground/85">
          {t('flow.quick.approve', { tool: pending.toolName, defaultValue: 'May it use {{tool}}?' })}
          {pending.summary && <code className="ml-1.5 break-all rounded bg-muted px-1.5 py-0.5 text-[12.5px]">{pending.summary}</code>}
        </p>
        <div className="flex gap-1.5">
          <Button size="sm" disabled={busy} className="h-9 px-4 text-[13.5px] font-semibold" data-naru="flow-quick-allow" onClick={() => answer({ allow: true })}>{t('flow.quick.allow', { defaultValue: 'Allow' })}</Button>
          <Button size="sm" variant="outline" disabled={busy} className="h-9 px-4 text-[13.5px]" onClick={() => answer({ allow: false })}>{t('flow.quick.deny', { defaultValue: 'Deny' })}</Button>
        </div>
      </>
    );
  } else if (pending?.kind === 'plan') {
    body = (
      <>
        {pending.summary && <p className="text-[13.5px] text-foreground/85">{t('flow.quick.plan', { defaultValue: 'Plan' })} · {pending.summary}</p>}
        <div className="flex gap-1.5">
          <Button size="sm" disabled={busy} className="h-9 px-4 text-[13.5px] font-semibold" data-naru="flow-quick-allow" onClick={() => answer({ allow: true })}>{t('flow.quick.goAhead', { defaultValue: 'Go ahead with the plan' })}</Button>
          <Button size="sm" variant="outline" className="h-9 px-4 text-[13.5px]" onClick={() => onOpenSession(session.sessionId)}>{t('flow.quick.readPlan', { defaultValue: 'Read it in the chat' })}</Button>
        </div>
      </>
    );
  } else if (pending?.kind === 'chat') {
    body = (
      <Button size="sm" className="h-8 gap-1 text-[13px]" onClick={() => onOpenSession(session.sessionId)}>
        {t('flow.quick.many', { defaultValue: 'Several questions — answer in the chat' })}<ArrowRight />
      </Button>
    );
  } else {
    body = replyBox;
  }

  return (
    <div
      data-naru="flow-quick"
      data-kind={pending?.kind ?? 'reply'}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
      className="mt-2 space-y-2"
    >
      {body}
      {error && <p className="text-[12.5px] text-destructive">{error}</p>}
      {!oldServer && pending?.kind !== 'chat' && toChat}
    </div>
  );
}
