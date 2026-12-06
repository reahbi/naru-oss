import { memo, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { ArrowUpRight, Check, ChevronRight, Square, Workflow } from 'lucide-react';

import type { LLMProvider } from '@/shared/types';
import { LLMProviderLogo } from '@/shared/ui';
import type { FlowTurn } from '@/modules/flow';
import type { TurnInfo } from '@/modules/chat/utils/turnLine';
import { turnLineText } from '@/modules/chat/utils/turnLineText';
import { effectiveTurnState, linkHost, turnChips, TURN_KIND_DEFAULTS } from '@/modules/chat/utils/flowTurnMatch';

/** Ticks once a second while the turn runs; idle otherwise. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

type TurnLineProps = {
  turn: TurnInfo;
  expanded: boolean;
  onToggle: (turnKey: string) => void;
  /** Draw Claude's name above the line, when it is the first thing of the reply. */
  showHeader: boolean;
  provider: LLMProvider | string;
  /** M11 §5.7: the work log's turn — its summary title, stopped outcome and preview links. */
  flow?: FlowTurn | null;
  /** M11 §5.7: "흐름에서 보기" — the flow tab, on this session and turn. */
  onShowInFlow?: (turn: TurnInfo, flow: FlowTurn | null) => void;
};

/**
 * naru M11 §5.1: the single line a turn's tool calls fold behind.
 *
 * Rendered by chat's ChatMessagesPane where the turn's first tool call was.
 * Clicking it shows today's tool rows in place; the answer text around them
 * never folds.
 */
function TurnLine({ turn, expanded, onToggle, showHeader, provider, flow = null, onShowInFlow }: TurnLineProps) {
  const { t } = useTranslation('chat');
  const state = effectiveTurnState(turn, flow);
  const now = useNow(state === 'running');
  const text = turnLineText({ ...turn, state }, t, now);
  // §5.7: once the summarizer has named the turn, the line starts with its kind and title.
  const head = state !== 'running' && flow?.head ? flow.head : null;
  const kind = head && flow?.kind
    ? t(`turnLine.kind.${flow.kind}`, { defaultValue: TURN_KIND_DEFAULTS[flow.kind] ?? flow.kind })
    : null;
  const chips = turnChips(flow);
  const toggleLabel = expanded
    ? t('turnLine.hide', { defaultValue: 'Hide the steps' })
    : t('turnLine.show', { defaultValue: 'Show the steps' });
  const flowLabel = t('turnLine.showInFlow', { defaultValue: 'Show in flow' });
  const mark = state === 'running' ? (
    <span className="h-2 w-2 animate-pulse rounded-full bg-amber-500" />
  ) : state === 'stopped' ? (
    <Square className="h-3 w-3 fill-current text-muted-foreground" />
  ) : (
    <Check className="h-4 w-4 text-green-600 dark:text-green-400" />
  );

  return (
    <div className="chat-message turn-line px-3 sm:px-0" data-message-timestamp={turn.timestamp || undefined} data-turn-anchor={turn.anchorId || undefined}>
      {showHeader && (
        <div className="mb-2 flex items-center space-x-3">
          <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full p-1 text-sm text-foreground">
            <LLMProviderLogo provider={provider} className="h-full w-full" />
          </div>
          <div className="text-sm font-medium text-gray-900 dark:text-white">
            {providerName(provider, t)}
          </div>
        </div>
      )}
      <div className="group flex items-center gap-1 rounded-md bg-muted/40 transition-colors hover:bg-muted/70 dark:bg-muted/20 dark:hover:bg-muted/30">
        <button
          type="button"
          data-naru="turn-line"
          data-turn-state={state}
          data-turn-key={turn.key}
          className="flex min-h-9 min-w-0 flex-1 items-center gap-2 px-3 py-1.5 text-left"
          onClick={() => onToggle(turn.key)}
          aria-expanded={expanded}
          title={toggleLabel}
        >
          {head ? (
            <>
              <span className="min-w-0 truncate text-sm text-foreground" data-naru="turn-title">
                {kind && <span className="text-muted-foreground">{kind} · </span>}
                {head}
              </span>
              <span className="flex-shrink-0 text-sm text-muted-foreground" aria-hidden>—</span>
              <span className="flex h-4 w-4 flex-shrink-0 items-center justify-center" aria-hidden>{mark}</span>
              <span className="flex-shrink-0 whitespace-nowrap text-sm text-muted-foreground group-hover:text-foreground">
                {text}
              </span>
              <span className="flex-1" />
            </>
          ) : (
            <>
              <span className="flex h-4 w-4 flex-shrink-0 items-center justify-center" aria-hidden>{mark}</span>
              <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground group-hover:text-foreground">
                {text}
              </span>
            </>
          )}
          <ChevronRight
            className={`h-4 w-4 flex-shrink-0 text-muted-foreground transition-transform ${expanded ? 'rotate-90' : ''}`}
            aria-hidden
          />
          <span className="sr-only">{toggleLabel}</span>
        </button>
        {onShowInFlow && (
          <button
            type="button"
            data-naru="turn-show-in-flow"
            className="mr-1 flex h-7 w-7 flex-shrink-0 items-center justify-center rounded text-muted-foreground opacity-60 transition-opacity hover:bg-muted hover:text-foreground hover:opacity-100 focus-visible:opacity-100 group-hover:opacity-100"
            onClick={() => onShowInFlow(turn, flow)}
            title={flowLabel}
            aria-label={flowLabel}
          >
            <Workflow className="h-3.5 w-3.5" aria-hidden />
          </button>
        )}
      </div>
      {chips.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1.5" data-naru="turn-chips">
          {chips.map((link) => (
            <a
              key={link}
              href={link}
              target="_blank"
              rel="noopener noreferrer"
              data-naru="turn-chip"
              title={link}
              className="inline-flex max-w-full items-center gap-1 rounded-full border border-border bg-card px-2.5 py-1 text-[13px] text-foreground transition-colors hover:bg-accent"
            >
              <span>{t('turnLine.openPreview', { defaultValue: 'Open preview' })}</span>
              <ArrowUpRight className="h-3.5 w-3.5 flex-shrink-0" aria-hidden />
              <span className="min-w-0 truncate text-muted-foreground">{linkHost(link)}</span>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

function providerName(provider: LLMProvider | string, t: TFunction): string {
  if (provider === 'cursor') return t('messageTypes.cursor');
  if (provider === 'codex') return t('messageTypes.codex');
  if (provider === 'opencode') return t('messageTypes.opencode', { defaultValue: 'OpenCode' });
  if (provider === 'gemini') return t('messageTypes.gemini', { defaultValue: 'Gemini' });
  return t('messageTypes.claude');
}

/**
 * The pane rebuilds turn objects on every stream tick; a line only has to
 * redraw when what it says or how it looks changed. A running line redraws
 * itself on its own clock.
 */
function sameLine(prev: TurnLineProps, next: TurnLineProps): boolean {
  const a = prev.turn;
  const b = next.turn;
  return prev.expanded === next.expanded
    && prev.onToggle === next.onToggle
    && prev.flow === next.flow
    && prev.onShowInFlow === next.onShowInFlow
    && a.anchorId === b.anchorId
    && prev.showHeader === next.showHeader
    && prev.provider === next.provider
    && a.key === b.key
    && a.state === b.state
    && a.startedAt === b.startedAt
    && a.endedAt === b.endedAt
    && a.lastTool === b.lastTool
    && a.lastTool?.toolInput === b.lastTool?.toolInput
    && a.timestamp === b.timestamp
    && JSON.stringify(a.counts) === JSON.stringify(b.counts);
}

export default memo(TurnLine, sameLine);
