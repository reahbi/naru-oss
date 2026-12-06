import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronUp, MessageSquarePlus, SendHorizontal, X } from 'lucide-react';

import { Button } from '@/shared/ui';
import { cn } from '@/shared/utils';
import { provideComposerExtras, type ComposerSlotProps } from '@/shared/composerExtras';
import {
  editTrayMemo,
  memoTargetLabel,
  removeTrayMemo,
  subscribeTray,
  takeTrayForSend,
  trayMemos,
  useTrayMemos,
  type TrayMemo,
} from '@/modules/side-view/memoTray';

/**
 * naru (M17, docs/specs/side-view.md §15.4): the memo batch above the composer — one
 * chip "메모 N개" with [모두 보내기]; opened, one row per memo (its picture, its words,
 * where it points) to fix the words or drop one. Whatever goes next takes them all.
 */

function MemoRow({ sessionId, memo }: { sessionId: string; memo: TrayMemo }) {
  const { t } = useTranslation('chat');
  const picture = memo.picture;
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(memo.note);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    if (editing) inputRef.current?.focus();
  }, [editing]);
  const save = () => {
    setEditing(false);
    if (value.trim() && value.trim() !== memo.note) editTrayMemo(sessionId, memo.id, value);
    else setValue(memo.note);
  };
  return (
    <li className="flex items-start gap-2 rounded-lg px-1.5 py-1 hover:bg-background/70" data-naru="memo-tray-row">
      <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary text-[11px] font-semibold text-primary-foreground">
        {memo.number}
      </span>
      {picture ? (
        <img src={picture} alt={t('naruSideView.memo.spotAlt', { number: memo.number })} className="h-10 w-14 shrink-0 rounded border border-border object-cover object-left-top" />
      ) : (
        <span className="flex h-10 w-14 shrink-0 items-center justify-center rounded border border-dashed border-border text-[10px] text-muted-foreground">
          {memo.password ? t('naruSideView.memo.masked') : t('naruSideView.memo.noPicture')}
        </span>
      )}
      <div className="min-w-0 flex-1">
        {editing ? (
          <textarea
            ref={inputRef}
            value={value}
            rows={2}
            onChange={(event) => setValue(event.target.value)}
            onBlur={save}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); save(); }
              if (event.key === 'Escape') { event.preventDefault(); setValue(memo.note); setEditing(false); }
            }}
            className="w-full resize-none rounded-md border border-input bg-background px-2 py-1 text-sm outline-none focus:ring-1 focus:ring-primary"
            data-naru="memo-tray-edit"
          />
        ) : (
          <button type="button" className="block w-full text-left text-sm text-foreground" onClick={() => setEditing(true)} title={t('naruSideView.memo.clickToEdit')}>
            <span className="line-clamp-2 break-words">{memo.note}</span>
          </button>
        )}
        <p className="truncate text-xs text-muted-foreground" title={memo.url}>{memoTargetLabel(memo)}</p>
      </div>
      <button
        type="button"
        className="mt-0.5 shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
        onClick={() => removeTrayMemo(sessionId, memo.id)}
        aria-label={t('naruSideView.memo.removeAria', { number: memo.number })}
        title={t('naruSideView.memo.removeTitle')}
        data-naru="memo-tray-remove"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </li>
  );
}

export function MemoTrayChip({ sessionId, onSend, disabled }: ComposerSlotProps) {
  const { t } = useTranslation('chat');
  const memos = useTrayMemos(sessionId);
  const [open, setOpen] = useState(false);
  if (!memos.length) return null;
  return (
    <div className="rounded-xl bg-muted/40 p-1.5" data-naru="memo-tray">
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-1.5 py-1 text-left text-sm hover:bg-background/70"
          aria-expanded={open}
          data-naru="memo-tray-toggle"
        >
          <MessageSquarePlus className="h-4 w-4 shrink-0 text-primary" />
          <span className="shrink-0 font-medium text-foreground">{t('naruSideView.memo.chipTitle', { count: memos.length })}</span>
          <span className={cn('min-w-0 truncate text-xs text-muted-foreground', open && 'hidden')}>
            · {memos.map((memo) => memo.note).join(' · ')}
          </span>
          {open ? <ChevronUp className="ml-auto h-3.5 w-3.5 shrink-0" /> : <ChevronDown className="ml-auto h-3.5 w-3.5 shrink-0" />}
        </button>
        <Button
          type="button"
          size="sm"
          className="h-7 shrink-0 gap-1 px-2.5 text-xs"
          onClick={onSend}
          disabled={disabled}
          title={t('naruSideView.memo.sendAllTitle')}
          data-naru="memo-tray-send"
        >
          <SendHorizontal className="h-3.5 w-3.5" />{t('naruSideView.pane.sendAll')}
        </Button>
      </div>
      {open && (
        <ul className="mt-1 max-h-56 space-y-0.5 overflow-y-auto" data-naru="memo-tray-list">
          {memos.map((memo) => <MemoRow key={memo.id} sessionId={sessionId} memo={memo} />)}
        </ul>
      )}
    </div>
  );
}

provideComposerExtras({
  take: takeTrayForSend,
  count: (sessionId) => trayMemos(sessionId).length,
  subscribe: subscribeTray,
  Slot: MemoTrayChip,
});
