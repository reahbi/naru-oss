import type express from 'express';

import {
  sessionConversationsSearchService,
  type SessionSearchScope,
} from '@/modules/providers/services/session-conversations-search.service.js';

import { answering } from './hub.health.js';
import { indexFromPayload } from './hub.index.js';
import { listRemoteComputers, type RemoteComputer } from './hub.registry.js';
import { remoteRequest } from './hub.relay.js';
import { withoutHubToken } from './hub.routing.js';
import type { FetchLike } from './hub.tokens.js';

/**
 * naru: merges live conversation/archive SSE search streams from this hub and
 * every answering remote computer.
 *
 * - Requests scoped to one `projectId` are passed through: local projects stay
 *   on the local route and remote projects are relayed 1:1 by `hub.routing.ts`.
 * - Requests with no remote computers answering are passed through directly.
 * - Unauthenticated requests are rejected by `authenticate` before any remote
 *   computer is contacted.
 */

const REMOTE_SEARCH_TIMEOUT_MS = 15_000;

type SearchMiddlewareOptions = {
  fetchImpl?: FetchLike;
  timeoutMs?: number;
};

type TitleHit = {
  sessionId: string;
  provider: string;
  projectId: string | null;
  projectDisplayName: string;
  sessionTitle: string;
  lastActivity: string | null;
  computerId?: string;
  computerName?: string;
};

type ProjectResultHit = {
  projectId: string | null;
  projectName: string;
  projectDisplayName: string;
  computerId?: string;
  computerName?: string;
  sessions: Array<{
    sessionId: string;
    provider: string;
    sessionSummary: string;
    matches: unknown[];
  }>;
};

function readQueryString(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0].trim();
  return '';
}

function parseLimit(raw: string): number | null {
  if (!raw) return 50;
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed)) return null;
  return Math.max(1, Math.min(parsed, 100));
}

function sortTitleResults(items: TitleHit[], query: string, limit: number): TitleHit[] {
  const normalizedQuery = query.toLocaleLowerCase().replace(/\s+/g, ' ');
  const queryWords = normalizedQuery.split(' ').filter(Boolean);
  const rankOf = (title: string): number => {
    const normalized = title.toLocaleLowerCase().replace(/\s+/g, ' ');
    const exact = normalized.indexOf(normalizedQuery);
    if (exact !== -1) return exact;
    const earliest = queryWords.length > 0
      ? Math.min(...queryWords.map((word) => {
          const idx = normalized.indexOf(word);
          return idx === -1 ? 9999 : idx;
        }))
      : 9999;
    return 10_000 + earliest;
  };

  return [...items]
    .sort((left, right) => {
      const rankDiff = rankOf(left.sessionTitle) - rankOf(right.sessionTitle);
      if (rankDiff !== 0) return rankDiff;
      return new Date(right.lastActivity ?? 0).getTime() - new Date(left.lastActivity ?? 0).getTime();
    })
    .slice(0, limit);
}

/** Parses an SSE byte stream into `{ event, data }` frames. */
async function readSseStream(
  body: ReadableStream<Uint8Array>,
  onEvent: (eventName: string, rawData: string) => void,
  signal: AbortSignal,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const abortListener = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener('abort', abortListener, { once: true });

  const flushBlock = (block: string) => {
    const lines = block.split(/\r?\n/);
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith('event:')) {
        eventName = line.slice('event:'.length).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice('data:'.length).trimStart());
      }
    }
    if (dataLines.length > 0) {
      onEvent(eventName, dataLines.join('\n'));
    }
  };

  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let separatorIndex = buffer.search(/\r?\n\r?\n/);
      while (separatorIndex !== -1) {
        const block = buffer.slice(0, separatorIndex);
        const match = buffer.slice(separatorIndex).match(/^\r?\n\r?\n/);
        buffer = buffer.slice(separatorIndex + (match ? match[0].length : 2));
        if (block.trim()) flushBlock(block);
        separatorIndex = buffer.search(/\r?\n\r?\n/);
      }
    }
    if (buffer.trim() && !signal.aborted) {
      flushBlock(buffer);
    }
  } finally {
    signal.removeEventListener('abort', abortListener);
    reader.releaseLock();
  }
}

export function createHubSearchMiddleware(
  authenticate: express.RequestHandler,
  options: SearchMiddlewareOptions = {},
): express.RequestHandler {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? REMOTE_SEARCH_TIMEOUT_MS;

  return (request, response, next) => {
    if (request.method !== 'GET' || request.path !== '/providers/search/sessions') {
      next();
      return;
    }

    // Scoped single-project searches belong to either this computer or one
    // specific remote computer (relayed by hub.routing.ts), not a fan-out.
    if (readQueryString(request.query.projectId)) {
      next();
      return;
    }

    const computers = answering(listRemoteComputers(), fetchImpl);
    if (computers.length === 0) {
      next();
      return;
    }

    const query = readQueryString(request.query.q);
    const limit = parseLimit(readQueryString(request.query.limit));
    if (query.length < 2 || limit === null) {
      // Let the normal provider route produce the standard 400 AppError response.
      next();
      return;
    }

    const scope: SessionSearchScope = readQueryString(request.query.scope) === 'archived' ? 'archived' : 'active';
    const remotePath = withoutHubToken(request.originalUrl);

    authenticate(request, response, () => {
      response.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });

      let closed = false;
      const abortController = new AbortController();
      request.on('close', () => {
        closed = true;
        abortController.abort();
      });

      const writeEvent = (eventName: string, payload: unknown) => {
        if (!closed) {
          response.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
        }
      };

      const titleByKey = new Map<string, TitleHit>();
      const progressBySource = new Map<string, { matches: number; scanned: number; total: number }>();

      const emitTitleResults = () => {
        const merged = sortTitleResults([...titleByKey.values()], query, limit);
        writeEvent('title-results', { titleResults: merged });
      };

      const totals = () => {
        let totalMatches = 0;
        let scannedProjects = 0;
        let totalProjects = 0;
        for (const entry of progressBySource.values()) {
          totalMatches += entry.matches;
          scannedProjects += entry.scanned;
          totalProjects += entry.total;
        }
        return { totalMatches, scannedProjects, totalProjects };
      };

      const runLocal = async (): Promise<boolean> => {
        try {
          await sessionConversationsSearchService.search({
            query,
            limit,
            scope,
            signal: abortController.signal,
            onTitleResults: (rows) => {
              for (const row of rows) {
                titleByKey.set(`local:${row.provider}:${row.sessionId}`, row);
              }
              emitTitleResults();
            },
            onProgress: ({ projectResult, totalMatches, scannedProjects, totalProjects }) => {
              progressBySource.set('local', {
                matches: totalMatches,
                scanned: scannedProjects,
                total: totalProjects,
              });
              const agg = totals();
              if (projectResult) {
                writeEvent('result', {
                  projectResult,
                  ...agg,
                });
              } else {
                writeEvent('progress', agg);
              }
            },
          });
          return true;
        } catch (error) {
          console.error('[hub-search] Local search failed:', error);
          return false;
        }
      };

      const runRemote = async (computer: RemoteComputer): Promise<boolean> => {
        try {
          const upstream = await remoteRequest(
            computer,
            remotePath,
            {
              headers: { Accept: 'text/event-stream' },
              timeoutMs,
              signal: abortController.signal,
            },
            fetchImpl,
          );
          if (!upstream.ok || !upstream.body) {
            return false;
          }

          await readSseStream(
            upstream.body,
            (eventName, rawData) => {
              if (closed || abortController.signal.aborted) return;
              try {
                const data = JSON.parse(rawData) as Record<string, any>;
                if (eventName === 'title-results' && Array.isArray(data.titleResults)) {
                  let changed = false;
                  for (const row of data.titleResults as TitleHit[]) {
                    indexFromPayload(computer.id, row);
                    const tagged: TitleHit = {
                      ...row,
                      computerId: computer.id,
                      computerName: computer.name,
                    };
                    titleByKey.set(`${computer.id}:${row.provider}:${row.sessionId}`, tagged);
                    changed = true;
                  }
                  if (changed) emitTitleResults();
                } else if (eventName === 'result' && data.projectResult) {
                  const pr = data.projectResult as ProjectResultHit;
                  indexFromPayload(computer.id, pr);
                  const taggedProject: ProjectResultHit = {
                    ...pr,
                    computerId: computer.id,
                    computerName: computer.name,
                  };
                  progressBySource.set(computer.id, {
                    matches: Number(data.totalMatches ?? 0),
                    scanned: Number(data.scannedProjects ?? 0),
                    total: Number(data.totalProjects ?? 0),
                  });
                  writeEvent('result', {
                    projectResult: taggedProject,
                    ...totals(),
                  });
                } else if (eventName === 'progress') {
                  progressBySource.set(computer.id, {
                    matches: Number(data.totalMatches ?? 0),
                    scanned: Number(data.scannedProjects ?? 0),
                    total: Number(data.totalProjects ?? 0),
                  });
                  writeEvent('progress', totals());
                }
              } catch {
                // Ignore malformed SSE event from remote
              }
            },
            abortController.signal,
          );
          return true;
        } catch {
          // A remote computer that is offline or timed out never blocks local results.
          return false;
        }
      };

      void Promise.all([runLocal(), ...computers.map((computer) => runRemote(computer))])
        .then((outcomes) => {
          if (closed) return;
          if (outcomes.some(Boolean)) {
            writeEvent('done', {});
          } else {
            writeEvent('error', { error: 'Search failed' });
          }
        })
        .catch(() => {
          if (!closed) writeEvent('error', { error: 'Search failed' });
        })
        .finally(() => {
          if (!closed) response.end();
        });
    });
  };
}
