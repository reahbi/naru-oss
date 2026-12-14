import { randomUUID } from 'node:crypto';

import { getConnection, sessionHandoffsDb, sessionsDb } from '@/modules/database/index.js';
import { createTurnText } from '@/modules/naru-turn/turn-text.js';
import { providerRuntimeService } from '@/modules/providers/services/provider-runtime.service.js';
import { sessionsService } from '@/modules/providers/services/sessions.service.js';
import { buildHandoffContext } from '@/modules/providers/services/session-handoff.service.js';
import { broadcastSessionUpserted, chatRunRegistry, runDetachedChatTurn } from '@/modules/websocket/index.js';
import type { LLMProvider, NormalizedMessage } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

/**
 * naru (T7-3): `[잠깐 묻기]` ephemeral side chat.
 *
 * Uses the existing 28K `buildHandoffContext` snapshot so Claude, Gemini, and Codex all work
 * identically — even while the parent conversation is actively running a turn.
 * Hidden from sidebar/flow/deck/notifications via `subagent_parent_session_id`, deleted together
 * with its transcript file on close, or promoted to a full conversation with 1 click.
 */

const SIDE_CHAT_PREFIX = '[naru:side-chat]';

export async function createOrReuseSideChat(parentSessionId: string, existingSideId?: string | null): Promise<string> {
  if (existingSideId) {
    const existing = sessionsDb.getSessionById(existingSideId);
    if (existing && existing.subagent_parent_session_id === parentSessionId) {
      return existingSideId;
    }
  }
  const parent = sessionsDb.getSessionById(parentSessionId);
  if (!parent || !parent.project_path) {
    throw new AppError('Parent conversation not found.', { code: 'SESSION_NOT_FOUND', statusCode: 404 });
  }
  const provider = (parent.provider || 'claude') as LLMProvider;
  const history = await sessionsService
    .fetchHistory(parentSessionId, { limit: 180, offset: 0 })
    .catch(() => ({ messages: [] as NormalizedMessage[] }));
  const priorHandoff = sessionHandoffsDb.getBySessionId(parentSessionId);
  const built = buildHandoffContext({
    sourceProvider: provider,
    sourceModel: parent.model ?? null,
    sourceTitle: parent.custom_name?.trim() || null,
    projectPath: parent.project_path,
    messages: history.messages,
    priorHandoffContext: priorHandoff?.context_text ?? null,
  });

  const sideId = randomUUID();
  const title = parent.custom_name?.trim() ? `Side · ${parent.custom_name.trim().slice(0, 40)}` : 'Side chat';
  sessionsDb.createAppSession(sideId, provider, parent.project_path, title, false, parentSessionId);
  if (parent.model) sessionsDb.setSessionModel(sideId, parent.model);

  const sideContext = [
    `${SIDE_CHAT_PREFIX} Quick side question from the user while reviewing another conversation.`,
    'Answer concisely and directly. Do not modify files or run destructive commands unless explicitly asked.',
    '',
    built.contextText,
  ].join('\n');

  sessionHandoffsDb.create({
    session_id: sideId,
    source_session_id: parentSessionId,
    source_provider: provider,
    source_model: parent.model ?? null,
    source_title: parent.custom_name?.trim() || null,
    target_provider: provider,
    target_model: parent.model ?? null,
    context_text: sideContext,
    preview_text: built.previewText,
    turn_count: built.turnCount,
  });

  return sideId;
}

export async function askSideChatQuestion(input: {
  parentSessionId: string;
  sideSessionId?: string | null;
  userId: number;
  question: string;
}): Promise<{ sideSessionId: string; answer: string }> {
  const trimmed = input.question.trim();
  if (!trimmed) {
    throw new AppError('Question cannot be empty.', { code: 'QUESTION_REQUIRED', statusCode: 400 });
  }
  const sideSessionId = await createOrReuseSideChat(input.parentSessionId, input.sideSessionId);
  const sideSession = sessionsDb.getSessionById(sideSessionId);
  const result = await runDetachedChatTurn(
    {
      sessionId: sideSessionId,
      userId: input.userId,
      content: trimmed,
      options: {
        permissionMode: 'plan',
        ...(sideSession?.model ? { model: sideSession.model } : {}),
      },
    },
    { runtime: providerRuntimeService },
  );
  if (!result.started || result.error) {
    throw new AppError(result.error || 'Could not answer the side question.', {
      code: 'SIDE_CHAT_FAILED',
      statusCode: 500,
    });
  }

  const events = chatRunRegistry.replayEvents(sideSessionId, 0);
  const text = createTurnText();
  for (const event of events) {
    text.push(event);
  }
  const answer = text.text().trim() || '(no response)';
  return { sideSessionId, answer };
}

/** Promotes an ephemeral side chat into a full visible conversation in the sidebar. */
export async function promoteSideChat(parentSessionId: string, sideSessionId: string): Promise<{ sessionId: string }> {
  const row = sessionsDb.getSessionById(sideSessionId);
  if (!row || row.subagent_parent_session_id !== parentSessionId) {
    throw new AppError('Side chat not found.', { code: 'SIDE_CHAT_NOT_FOUND', statusCode: 404 });
  }
  getConnection()
    .prepare('UPDATE sessions SET subagent_parent_session_id = NULL WHERE session_id = ?')
    .run(sideSessionId);
  await broadcastSessionUpserted(sideSessionId);
  return { sessionId: sideSessionId };
}

/** Closes an ephemeral side chat and deletes both its DB row and on-disk transcript file. */
export async function closeSideChat(parentSessionId: string, sideSessionId: string): Promise<{ closed: boolean }> {
  const row = sessionsDb.getSessionById(sideSessionId);
  if (!row || row.subagent_parent_session_id !== parentSessionId) {
    return { closed: false };
  }
  try {
    getConnection().prepare('DELETE FROM naru_session_handoffs WHERE session_id = ?').run(sideSessionId);
  } catch {
    // Best-effort handoff row cleanup.
  }
  await sessionsService
    .deleteOrArchiveSessionById(sideSessionId, { force: true, deletedFromDisk: true })
    .catch(() => {
      try {
        getConnection().prepare('DELETE FROM sessions WHERE session_id = ?').run(sideSessionId);
      } catch { /* ignore */ }
    });
  return { closed: true };
}
