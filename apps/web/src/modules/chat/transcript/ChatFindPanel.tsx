import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronUp, Loader2, Search, X } from 'lucide-react';

import type { ChatMessage } from '@/shared/types';
import { cn } from '@/shared/utils';
import { findInChat, type ChatFindResult } from '@/modules/chat/utils/chatFind';
import { isNaruHiddenToolMessage } from '@/modules/chat/utils/naruHiddenTools';
import type { RevealOptions } from '@/modules/chat/hooks/useChatSessionState';
import { FIND_UI_ATTRIBUTE, useChatFindHighlights } from '@/modules/chat/hooks/useChatFindHighlights';

/** Typing pauses this long before a long conversation is searched again. */
const SEARCH_DEBOUNCE_MS = 120;
/** The list shows this many of the newest hits; Enter keeps going past them. */
const MAX_LISTED = 200;

type ChatFindPanelProps = {
  /** Bumped each time ⌘F is pressed, so a second press puts the cursor back in the box. */
  focusSignal: number;
  onClose: () => void;
  chatMessages: ChatMessage[];
  visibleMessages: ChatMessage[];
  scrollContainerRef: RefObject<HTMLDivElement>;
  turnKeyOf: Map<ChatMessage, string>;
  /** The row a message is drawn in, when it shares one (a run of tool calls). */
  rowTimestampOf?: Map<ChatMessage, ChatMessage['timestamp']>;
  expandedTurns: Set<string>;
  setTurnExpanded: (turnKey: string, want: boolean | 'toggle') => void;
  revealMessage: (message: ChatMessage, options?: RevealOptions) => void;
  loadTranscriptForFind?: () => Promise<boolean>;
  showThinking?: boolean;
  assistantName: string;
};

function formatWhen(timestamp: ChatMessage['timestamp'], locale: string): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  return new Intl.DateTimeFormat(locale, sameDay
    ? { hour: 'numeric', minute: '2-digit' }
    : { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', ...(date.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) },
  ).format(date);
}

/**
 * naru: find in the open conversation (⌘F / Ctrl+F), rendered by
 * ChatMessagesPane at the top right of the transcript. A box, the hit count,
 * older/newer, and the hits listed newest first; picking one scrolls to it,
 * opening its turn line for the moment when the hit is folded behind it.
 */
export default function ChatFindPanel({
  focusSignal,
  onClose,
  chatMessages,
  visibleMessages,
  scrollContainerRef,
  turnKeyOf,
  rowTimestampOf,
  expandedTurns,
  setTurnExpanded,
  revealMessage,
  loadTranscriptForFind,
  showThinking,
  assistantName,
}: ChatFindPanelProps) {
  const { t, i18n } = useTranslation('chat');
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [searchedQuery, setSearchedQuery] = useState('');
  const [loadingAll, setLoadingAll] = useState(Boolean(loadTranscriptForFind));
  const [current, setCurrent] = useState(-1);
  const [pending, setPending] = useState<ChatMessage | null>(null);
  const widenedFor = useRef<ChatMessage | null>(null);
  /** Turns this panel opened to show a hit; folded again when it moves on or closes. */
  const openedByFind = useRef(new Set<string>());
  const [texts] = useState(() => new WeakMap<ChatMessage, { text: string; lower: string }>());

  // The rest of the conversation, once per opening.
  useEffect(() => {
    let cancelled = false;
    if (!loadTranscriptForFind) return undefined;
    void loadTranscriptForFind().finally(() => {
      if (!cancelled) setLoadingAll(false);
    });
    return () => { cancelled = true; };
  }, [loadTranscriptForFind]);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusSignal]);

  useEffect(() => {
    const timer = window.setTimeout(() => setSearchedQuery(query), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query]);

  const searchable = useMemo(
    () => chatMessages.filter((message) => !isNaruHiddenToolMessage(message)),
    [chatMessages],
  );
  const results = useMemo(
    () => findInChat(searchable, searchedQuery, { showThinking, texts }),
    [searchable, searchedQuery, showThinking, texts],
  );

  // A new query starts at the newest hit, where the reader already is. New
  // messages streaming in keep the hit being looked at.
  const lastQuery = useRef('');
  const currentMessage = useRef<ChatMessage | null>(null);
  useEffect(() => {
    if (searchedQuery !== lastQuery.current) {
      lastQuery.current = searchedQuery;
      const next = results.length - 1;
      setCurrent(next);
      currentMessage.current = results[next]?.message ?? null;
      if (next >= 0) setPending(results[next].message);
      return;
    }
    const kept = currentMessage.current ? results.findIndex((result) => result.message === currentMessage.current) : -1;
    setCurrent(kept >= 0 ? kept : results.length - 1);
  }, [results, searchedQuery]);

  const foldTurnsOpenedByFind = useCallback((except?: string) => {
    for (const key of openedByFind.current) {
      if (key === except) continue;
      setTurnExpanded(key, false);
      openedByFind.current.delete(key);
    }
  }, [setTurnExpanded]);

  // Bring the pending hit on screen: widen the window to it, open its turn
  // line if it is folded, then scroll to it.
  const inWindow = useMemo(() => new Set(visibleMessages), [visibleMessages]);
  useEffect(() => {
    if (!pending) return;
    if (!inWindow.has(pending)) {
      if (widenedFor.current !== pending) {
        widenedFor.current = pending;
        revealMessage(pending, { scroll: false });
      }
      return;
    }
    widenedFor.current = null;
    const turnKey = turnKeyOf.get(pending);
    foldTurnsOpenedByFind(turnKey);
    if (turnKey && !expandedTurns.has(turnKey)) {
      setTurnExpanded(turnKey, true);
      openedByFind.current.add(turnKey);
    }
    revealMessage(pending, { hold: true, flash: true, rowTimestamp: rowTimestampOf?.get(pending) });
    setPending(null);
  }, [expandedTurns, foldTurnsOpenedByFind, inWindow, pending, revealMessage, rowTimestampOf, setTurnExpanded, turnKeyOf]);

  const go = useCallback((index: number) => {
    if (results.length === 0) return;
    const next = (index + results.length) % results.length;
    setCurrent(next);
    currentMessage.current = results[next].message;
    setPending(results[next].message);
  }, [results]);

  const close = useCallback(() => {
    foldTurnsOpenedByFind();
    onClose();
  }, [foldTurnsOpenedByFind, onClose]);

  // Esc is also "stop Claude" (a capture listener on the document): while find
  // is open the first Esc only closes it.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [close]);

  const onInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    // Enter walks back in time (up the conversation), Shift+Enter forward.
    go(event.shiftKey ? current + 1 : current - 1);
  };

  const currentResult = current >= 0 ? results[current] : undefined;
  useChatFindHighlights(
    scrollContainerRef,
    searchedQuery,
    currentResult ? String(rowTimestampOf?.get(currentResult.message) ?? currentResult.message.timestamp) : null,
    true,
  );

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  const hasQuery = searchedQuery.trim().length > 0;
  const listed: Array<{ result: ChatFindResult; index: number }> = [];
  for (let index = results.length - 1; index >= 0 && listed.length < MAX_LISTED; index -= 1) {
    listed.push({ result: results[index], index });
  }

  const whoOf = (result: ChatFindResult) => {
    if (result.role === 'user') return t('find.you');
    if (result.role === 'tool') return t('find.tool', { name: result.toolName || '' });
    if (result.role === 'thinking') return t('find.thinking', { name: assistantName });
    return assistantName;
  };

  return (
    <div
      {...{ [FIND_UI_ATTRIBUTE]: '' }}
      role="search"
      className="pointer-events-auto absolute right-0 top-0 z-20 w-[26rem] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-border bg-card text-foreground shadow-xl sm:right-4"
    >
      <div className="flex items-center gap-1 py-1 pl-3 pr-1">
        <Search className="h-4 w-4 flex-none text-muted-foreground" aria-hidden />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onInputKeyDown}
          placeholder={t('find.placeholder')}
          aria-label={t('find.placeholder')}
          autoComplete="off"
          spellCheck={false}
          className="min-w-0 flex-1 bg-transparent px-1.5 py-1.5 text-sm text-foreground outline-none placeholder:text-muted-foreground"
        />
        <span
          className={cn(
            'flex-none whitespace-nowrap px-1 text-xs tabular-nums text-muted-foreground',
            hasQuery && !loadingAll && results.length === 0 && 'text-destructive',
          )}
          aria-live="polite"
        >
          {loadingAll && hasQuery ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-label={t('find.loading')} />
          ) : !hasQuery ? '' : results.length > 0 ? t('find.count', { current: results.length - current, total: results.length }) : t('find.none')}
        </span>
        <button
          type="button"
          onClick={() => go(current - 1)}
          disabled={results.length < 2}
          title={t('find.older')}
          aria-label={t('find.older')}
          className="flex h-7 w-7 flex-none items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-35"
        >
          <ChevronUp className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => go(current + 1)}
          disabled={results.length < 2}
          title={t('find.newer')}
          aria-label={t('find.newer')}
          className="flex h-7 w-7 flex-none items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-35"
        >
          <ChevronDown className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={close}
          title={t('find.close')}
          aria-label={t('find.close')}
          className="flex h-7 w-7 flex-none items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      {listed.length > 0 && (
        <div ref={listRef} className="max-h-[min(19rem,50vh)] overflow-y-auto border-t border-border">
          {listed.map(({ result, index }) => (
            <button
              key={index}
              type="button"
              aria-current={index === current ? 'true' : undefined}
              onClick={() => go(index)}
              className={cn(
                'block w-full border-b border-border/60 px-3 py-2 text-left last:border-b-0 hover:bg-accent',
                index === current && 'bg-accent shadow-[inset_3px_0_0_hsl(var(--primary))]',
              )}
            >
              <span className="block text-[11.5px] text-muted-foreground">
                {whoOf(result)}
                {' · '}
                {formatWhen(result.message.timestamp, i18n.language)}
                {result.count > 1 ? ` · ${t('find.times', { count: result.count })}` : ''}
              </span>
              <span className="block truncate text-[13px]">
                {result.before}
                <mark className="rounded-sm bg-amber-300/60 px-px text-inherit dark:bg-amber-400/35">{result.match}</mark>
                {result.after}
              </span>
            </button>
          ))}
          {results.length > listed.length && (
            <p className="px-3 py-2 text-xs text-muted-foreground">{t('find.more', { count: results.length - listed.length })}</p>
          )}
        </div>
      )}
    </div>
  );
}
