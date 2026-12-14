import path from 'node:path';

import { projectsDb, readProjectDiscovery, sessionsDb } from '@/modules/database/index.js';
import { readSessionFlows, type SessionFlow } from '@/modules/flow/session-flow.js';
import { generateDisplayName } from '@/modules/projects/index.js';
import { sessionWorkspaceService } from '@/modules/providers/index.js';
import { connectedClients, WS_OPEN_STATE } from '@/modules/websocket/services/websocket-state.service.js';
import type { SessionUpsertedEvent, SessionsArchivedEvent } from '@/shared/types.js';

/**
 * The single producer of the `session_upserted` delta.
 *
 * The event carries everything a sidebar needs to upsert a session in place
 * (its summary plus the owning project's metadata), so clients never refetch
 * the whole project list because one transcript changed on disk.
 *
 * It used to be built in two places — the on-disk sessions watcher and the
 * chat run registry — and only the registry's copy set `providerSessionId`.
 * That field is how the client notices a row it is showing has been merged
 * into its canonical app-session row, so a merge announced by any other path
 * left a stale duplicate in the sidebar. One builder, one shape.
 */
function withFlow(sessionId: string): { flow?: SessionFlow } {
  const flow = readSessionFlows([sessionId]).get(sessionId);
  return flow ? { flow } : {};
}

/**
 * naru: the worktree the session works in. Always present (null when none), so
 * a row that came back to its project folder loses its tag on the next delta.
 */
async function readWorkTree(sessionId: string): Promise<SessionUpsertedEvent['session']['workTree']> {
  try {
    return (await sessionWorkspaceService.getSessionWorkTrees([sessionId])).get(sessionId) ?? null;
  } catch {
    return null;
  }
}

async function buildSessionUpsertedEvent(
  sessionIdOrProviderSessionId: string,
): Promise<SessionUpsertedEvent | null> {
  // Resolving by provider id first covers the watcher, which only ever sees
  // the id written in the transcript. For a row where the two ids are equal
  // — legacy rows, and any session indexed from disk before its mapping
  // existed — both lookups land on the same row anyway.
  const row = sessionsDb.getSessionByProviderSessionId(sessionIdOrProviderSessionId)
    ?? sessionsDb.getSessionById(sessionIdOrProviderSessionId);
  // naru: a draft (no message yet) is in no list, so it is not announced either.
  // naru (cross-model-subagents): nor a conversation another one handed work with run_agent — it is a card in its parent.
  if (!row || row.isArchived || row.is_draft || row.subagent_parent_session_id) {
    return null;
  }

  const projectPath = row.project_path;
  const project = projectPath ? projectsDb.getProjectPath(projectPath) : null;
  // naru (M3): a session in a folder the user never added (say, a terminal
  // run) does not push itself into the sidebar.
  if (readProjectDiscovery() === 'registered' && !(project && Number(project.isRegistered) === 1)) {
    return null;
  }
  const displayName = project?.custom_project_name?.trim()
    ? project.custom_project_name
    : await generateDisplayName(path.basename(projectPath ?? '') || (projectPath ?? ''), projectPath);

  return {
    kind: 'session_upserted',
    sessionId: row.session_id,
    providerSessionId: row.provider_session_id ?? null,
    // The column is a plain TEXT and typed as `string` on the row, but only
    // provider adapters ever write it.
    provider: row.provider as SessionUpsertedEvent['provider'],
    session: {
      id: row.session_id,
      summary: row.custom_name || '',
      messageCount: 0,
      lastActivity: row.updated_at ?? row.created_at ?? new Date().toISOString(),
      // naru (M11, everyday-flow §5.2): the turn reached the work log first (sessions watcher), so the line is current.
      ...withFlow(row.session_id),
      workTree: await readWorkTree(row.session_id),
    },
    project: project
      ? {
        projectId: project.project_id,
        path: project.project_path,
        fullPath: project.project_path,
        displayName,
        isStarred: Boolean(project.isStarred),
      }
      : null,
    timestamp: new Date().toISOString(),
  };
}

function sendToConnectedClients(payloads: string[]): void {
  if (payloads.length === 0) {
    return;
  }

  connectedClients.forEach((client) => {
    if (client.readyState === WS_OPEN_STATE) {
      for (const payload of payloads) {
        client.send(payload);
      }
    }
  });
}

/** Announces one session. Used by the chat run registry when a run reports its provider-native id. */
export async function broadcastSessionUpserted(sessionIdOrProviderSessionId: string): Promise<void> {
  const event = await buildSessionUpsertedEvent(sessionIdOrProviderSessionId);
  if (event) {
    sendToConnectedClients([JSON.stringify(event)]);
  }
}

/**
 * Announces a batch of sessions. Used by the providers module's sessions
 * watcher, whose debounced flush can carry dozens of ids at once — the client
 * set is walked once for the whole batch rather than once per session.
 */
export async function broadcastSessionUpsertedBatch(
  sessionIds: Iterable<string>,
): Promise<void> {
  const payloads: string[] = [];
  for (const sessionId of sessionIds) {
    const event = await buildSessionUpsertedEvent(sessionId);
    if (event) {
      payloads.push(JSON.stringify(event));
    }
  }

  sendToConnectedClients(payloads);
}

/**
 * naru: announces sessions that have just been archived.
 *
 * Archiving is the opposite of an upsert — the row has to leave the sidebar —
 * and nothing else tells a client about it, so an open window would keep
 * showing a session the idle sweep hid minutes ago.
 */
export function broadcastSessionsArchived(
  sessionIds: string[],
  reason: SessionsArchivedEvent['reason'],
): void {
  if (sessionIds.length === 0) {
    return;
  }

  const event: SessionsArchivedEvent = {
    kind: 'sessions_archived',
    sessionIds,
    reason,
    timestamp: new Date().toISOString(),
  };

  sendToConnectedClients([JSON.stringify(event)]);
}

/**
 * naru (history-loading §11 L2): asks every open screen to fetch the project
 * list again. The hub sends it when another computer that its last sidebar
 * list went out without answers again — the list is otherwise kept only by
 * per-session deltas, so that computer's projects stayed missing until a
 * reload.
 */
export function broadcastProjectsRefresh(computerId: string): void {
  sendToConnectedClients([JSON.stringify({
    kind: 'projects_refresh',
    computerId,
    timestamp: new Date().toISOString(),
  })]);
}

/** @internal Exported for the broadcast tests, which assert the payload shape directly. */
export { buildSessionUpsertedEvent };
