import { type ReactNode } from 'react';
import { AlertCircle, Folder, MessageSquare, RotateCcw, Search } from 'lucide-react';
import type { TFunction } from 'i18next';

import { LLMProviderLogo } from '@/shared/ui';
import type { ConversationSearchResults, LLMProvider, SearchProgress } from '@/shared/types';
import { formatCompactAge } from '@/modules/sidebar/utils/sidebarProjectFormatting';

function HighlightedSnippet({ snippet, highlights }: { snippet: string; highlights: { start: number; end: number }[] }) {
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const h of highlights) {
    if (h.start > cursor) {
      parts.push(snippet.slice(cursor, h.start));
    }
    parts.push(
      <mark key={h.start} className="rounded-sm bg-yellow-200 px-0.5 text-foreground dark:bg-yellow-800">
        {snippet.slice(h.start, h.end)}
      </mark>
    );
    cursor = h.end;
  }
  if (cursor < snippet.length) {
    parts.push(snippet.slice(cursor));
  }
  return (
    <span className="min-w-0 flex-1 break-words text-xs leading-relaxed text-muted-foreground">
      {parts}
    </span>
  );
}

type SidebarSearchResultsProps = {
  conversationResults: ConversationSearchResults | null;
  isSearching: boolean;
  searchError?: boolean;
  onRetrySearch?: () => void;
  searchProgress: SearchProgress | null;
  currentTime: Date;
  onConversationResultClick: (
    projectId: string | null,
    sessionId: string,
    provider: LLMProvider | string,
    messageTimestamp?: string | null,
    messageSnippet?: string | null,
  ) => void;
  /**
   * Whether the session-title matches are rendered here.
   *
   * The Archive tab lists them itself, with the restore and delete controls
   * that only make sense there, and takes just the content matches from this
   * component.
   */
  includeTitleResults?: boolean;
  /** Withheld by a caller that renders its own list above these results and owns the empty case. */
  showEmptyState?: boolean;
  t: TFunction;
};

/**
 * The streamed results of a session search: titles first, then the messages
 * they were found in.
 *
 * Shared by the Conversations and Archive tabs — the two search the same way
 * over disjoint halves of the sessions (naru), and the first cut of the archive
 * search copied this markup, which is how two views end up drifting one fix at
 * a time.
 */
export default function SidebarSearchResults({
  conversationResults,
  isSearching,
  searchError = false,
  onRetrySearch,
  searchProgress,
  currentTime,
  onConversationResultClick,
  includeTitleResults = true,
  showEmptyState = true,
  t,
}: SidebarSearchResultsProps) {
  const titleResults = includeTitleResults ? conversationResults?.titleResults ?? [] : [];
  const hasSearchResults = Boolean(
    conversationResults
    && (titleResults.length > 0 || conversationResults.results.length > 0),
  );

  const errorBanner = searchError ? (
    <div
      role="alert"
      data-naru="search-error"
      className="mx-2 rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-3 text-center"
    >
      <div className="mx-auto mb-1.5 flex h-8 w-8 items-center justify-center rounded-lg bg-destructive/10 text-destructive">
        <AlertCircle className="h-4 w-4" />
      </div>
      <p className="text-xs font-medium text-foreground">
        {t('search.errorTitle', 'Search failed')}
      </p>
      <p className="mt-0.5 text-[11px] text-muted-foreground">
        {t('search.errorDescription', 'Please try again in a moment')}
      </p>
      {onRetrySearch && (
        <button
          type="button"
          onClick={onRetrySearch}
          className="mt-2 inline-flex items-center gap-1 rounded-md border border-border/70 bg-background px-2.5 py-1 text-[11px] font-medium text-foreground transition-colors hover:bg-accent"
        >
          <RotateCcw className="h-3 w-3" />
          {t('search.retry', 'Try again')}
        </button>
      )}
    </div>
  ) : null;

  return (
    <>
      {isSearching && !conversationResults ? (
        <div className="px-4 py-12 text-center md:py-8">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-lg bg-muted md:mb-3">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-muted-foreground border-t-transparent" />
          </div>
          <p className="text-sm text-muted-foreground">{t('search.searching')}</p>
          {searchProgress && (
            <p className="mt-1 text-xs text-muted-foreground/60">
              {t('search.projectsScanned', { count: searchProgress.scannedProjects })}/{searchProgress.totalProjects}
            </p>
          )}
        </div>
      ) : !isSearching && searchError && !hasSearchResults ? (
        <div className="py-4">{errorBanner}</div>
      ) : !isSearching && conversationResults && !hasSearchResults ? (
        !showEmptyState ? null : (
        <div className="px-4 py-12 text-center md:py-8">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-lg bg-muted md:mb-3">
            <Search className="h-6 w-6 text-muted-foreground" />
          </div>
          <h3 className="mb-2 text-base font-medium text-foreground md:mb-1">{t('search.noResults')}</h3>
          <p className="text-sm text-muted-foreground">{t('search.tryDifferentQuery')}</p>
          </div>
        )
      ) : conversationResults && (hasSearchResults || isSearching) ? (
        <div className="space-y-4 px-2" aria-live="polite">
          {errorBanner}
          {titleResults.length > 0 && (
            <section className="space-y-1" aria-labelledby="session-title-results-heading">
              <div className="flex items-center justify-between px-1 py-0.5">
                <h3
                  id="session-title-results-heading"
                  className="text-[11px] font-medium text-muted-foreground"
                >
                  {t('search.sessionTitles', 'Session')}
                </h3>
                <span className="text-[10px] tabular-nums text-muted-foreground/70">
                  {titleResults.length}
                </span>
              </div>

              {titleResults.map((session) => {
                const age = formatCompactAge(session.lastActivity, currentTime);

                return (
                  <button
                    key={`${session.computerId ?? 'local'}-${session.provider}-${session.sessionId}`}
                    type="button"
                    className="group flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-2 text-left transition-colors hover:bg-accent/60"
                    onClick={() => onConversationResultClick(
                      session.projectId,
                      session.sessionId,
                      session.provider,
                    )}
                  >
                    <span className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md bg-muted/60">
                      <LLMProviderLogo provider={session.provider} className="h-3.5 w-3.5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-normal leading-4 text-foreground">
                        {session.sessionTitle}
                      </span>
                      <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[10px] leading-3 text-muted-foreground">
                        <span className="truncate">{session.projectDisplayName}</span>
                        {session.computerName && (
                          <span className="flex-shrink-0 rounded bg-muted px-1 py-0.5 text-[9px] text-muted-foreground">
                            {session.computerName}
                          </span>
                        )}
                        {age && (
                          <>
                            <span className="flex-shrink-0 text-muted-foreground/40">·</span>
                            <time className="flex-shrink-0 tabular-nums" dateTime={session.lastActivity ?? undefined}>
                              {age}
                            </time>
                          </>
                        )}
                      </span>
                    </span>
                  </button>
                );
              })}
            </section>
          )}

          {(conversationResults.results.length > 0 || isSearching) && (
            <section className="space-y-3" aria-labelledby="conversation-content-results-heading">
              <div className="flex items-center justify-between px-1 py-0.5">
                <h3
                  id="conversation-content-results-heading"
                  className="text-[11px] font-medium text-muted-foreground"
                >
                  {t('search.conversationContents', 'Conversation contents')}
                </h3>
                <span className="text-[10px] tabular-nums text-muted-foreground/70">
                  {t('search.matches', { count: conversationResults.totalMatches })}
                </span>
              </div>

              {isSearching && searchProgress && (
                <div className="space-y-1.5 px-1">
                  <div className="flex items-center justify-end gap-1.5">
                    <div className="h-3 w-3 animate-spin rounded-full border-[1.5px] border-muted-foreground/40 border-t-primary" />
                    <p className="text-[10px] text-muted-foreground/60">
                      {searchProgress.scannedProjects}/{searchProgress.totalProjects}
                    </p>
                  </div>
                  <div className="h-0.5 overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-primary/60 transition-all duration-300"
                      style={{
                        width: `${searchProgress.totalProjects > 0
                          ? Math.round((searchProgress.scannedProjects / searchProgress.totalProjects) * 100)
                          : 0}%`,
                      }}
                    />
                  </div>
                </div>
              )}

              {conversationResults.results.map((projectResult) => (
                <div
                  key={`${projectResult.computerId ?? 'local'}:${projectResult.projectId ?? projectResult.projectName}`}
                  className="space-y-1"
                >
                  <div className="flex items-center gap-1.5 px-1 py-1">
                    <Folder className="h-3 w-3 flex-shrink-0 text-muted-foreground" />
                    <span className="truncate text-xs font-normal text-foreground">
                      {projectResult.projectDisplayName}
                    </span>
                    {projectResult.computerName && (
                      <span className="flex-shrink-0 rounded bg-muted px-1 py-0.5 text-[9px] text-muted-foreground">
                        {projectResult.computerName}
                      </span>
                    )}
                  </div>
                  {projectResult.sessions.map((session) => {
                    const provider = session.provider || session.matches[0]?.provider || 'claude';
                    return (
                      <div
                        key={`${projectResult.computerId ?? 'local'}-${projectResult.projectId ?? projectResult.projectName}-${session.sessionId}`}
                        className="rounded-md px-1 py-1"
                      >
                        <button
                          type="button"
                          className="mb-1 flex w-full items-center gap-1.5 rounded px-1 py-1 text-left transition-colors hover:bg-accent/50"
                          onClick={() => onConversationResultClick(
                            projectResult.projectId,
                            session.sessionId,
                            provider,
                            session.matches[0]?.timestamp,
                            session.matches[0]?.snippet,
                          )}
                        >
                          <MessageSquare className="h-3 w-3 flex-shrink-0 text-primary" />
                          <span className="truncate text-xs font-normal text-foreground">
                            {session.sessionSummary}
                          </span>
                          {session.provider && session.provider !== 'claude' && (
                            <span className="flex-shrink-0 rounded bg-muted px-1 py-0.5 text-[9px] uppercase text-muted-foreground">
                              {session.provider}
                            </span>
                          )}
                        </button>
                        <div className="space-y-0.5 pl-3">
                          {session.matches.map((match, idx) => (
                            <button
                              key={idx}
                              type="button"
                              data-naru-search-match={`${session.sessionId}:${idx}`}
                              className="flex w-full items-start gap-1 rounded px-1.5 py-1 text-left transition-colors hover:bg-accent/50"
                              onClick={() => onConversationResultClick(
                                projectResult.projectId,
                                session.sessionId,
                                match.provider || provider,
                                match.timestamp,
                                match.snippet,
                              )}
                            >
                              <span className="mt-0.5 flex-shrink-0 text-[10px] font-normal uppercase text-muted-foreground/60">
                                {match.role === 'user' ? 'U' : 'A'}
                              </span>
                              <HighlightedSnippet
                                snippet={match.snippet}
                                highlights={match.highlights}
                              />
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))}
            </section>
          )}
        </div>
      ) : null}
    </>
  );
}
