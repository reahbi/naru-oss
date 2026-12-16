import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

import { peerNotesDb, sessionsDb } from '@/modules/database/index.js';

import { isWorkRequest, noteFromSendMessage, workFromSendMessage } from './peer-notes.service.js';

/**
 * naru-kit (provider-parity step 3): Claude reaches other naru conversations
 * through its own `SendMessage` / `ListAgents` (claude-tools.md §2). Codex and
 * Gemini have neither, so naru gives them two tools on the same note and
 * hand-off rules: a plain message to a conversation is kept as a note it reads
 * on its next turn; a message starting with [일], or sent to naru:new/<project>,
 * starts that conversation on the work.
 */
export const PEER_TOOL_INSTRUCTIONS = [
  'naru conversations: list_conversations names the other naru conversations on this computer (naru:… names).',
  'send_to_conversation leaves a message for one; it is kept as a note it reads on its next turn (it is not woken).',
  'When the user asks you to hand work over to another conversation, start the message with [work] (or [일]) — naru then starts that conversation on it right away (or after its current turn).',
  'To start a new conversation in a registered project, send to "naru:new/<project folder name>" (also with the task as the message).',
  'After handing work over, do not wait for it; end your turn.',
].join(' ');

const LISTED = 15;

const text = (value: string, isError = false) => ({ content: [{ type: 'text' as const, text: value }], ...(isError ? { isError: true } : {}) });

/** The words a hook answer carries back to the model; Claude's tool names become these tools'. */
function readHookAnswer(answer: unknown): string | null {
  const output = (answer as { hookSpecificOutput?: { permissionDecisionReason?: unknown } } | null)?.hookSpecificOutput;
  const reason = typeof output?.permissionDecisionReason === 'string' ? output.permissionDecisionReason : null;
  return reason ? reason.replace(/SendMessage/g, 'send_to_conversation') : null;
}

export function createPeerTools(context: { appSessionId: () => string | null; userId: number | null }) {
  return [
    tool(
      'list_conversations',
      'List the other naru conversations on this computer (most recent first), with the naru:… name to send to.',
      {},
      async () => {
        const self = context.appSessionId();
        const rows = peerNotesDb.recentClaudeSessions(LISTED + 1, true).filter((row) => row.session_id !== self).slice(0, LISTED);
        if (!rows.length) return text('No other naru conversations in registered projects on this computer.');
        return text(rows.map((row) => {
          const name = sessionsDb.getSessionNameInfo(row.session_id)?.name?.trim() || row.custom_name?.trim() || '';
          const project = row.project_path ? row.project_path.split(/[\\/]/).pop() : '';
          return `naru:${row.session_id.slice(0, 8)}${name ? ` "${name.slice(0, 60)}"` : ''}${project ? ` (${project})` : ''} · ${row.provider ?? 'claude'} · last active ${row.updated_at ?? '?'}`;
        }).join('\n'));
      },
    ),
    tool(
      'send_to_conversation',
      'Send a message to another naru conversation (a note it reads next time), or hand it work by starting the message with [work] (or [일]); naru:new/<project> starts a new conversation.',
      {
        to: z.string().min(1).describe('The naru:… name from list_conversations, or naru:new/<project folder name>'),
        message: z.string().min(1).describe('The note, or the task starting with [work] (or [일])'),
        summary: z.string().optional().describe('A few words on what it is about'),
      },
      async (args) => {
        const input = { to: args.to.startsWith('naru:') ? args.to : `naru:${args.to}`, message: args.message, summary: args.summary };
        const sender = { appSessionId: context.appSessionId(), providerSessionId: null, userId: context.userId };
        // There is no live Claude process to hand a message to here: every target is a note or work.
        const answer = isWorkRequest(input)
          ? await workFromSendMessage(input, sender, { livePeers: [] })
          : noteFromSendMessage(input, sender, { livePeers: [] });
        const said = readHookAnswer(answer);
        if (said) return text(said, !said.startsWith('Done'));
        const known = sessionsDb.getSessionById(context.appSessionId() ?? '') ? '' : ' (this conversation is not known to naru)';
        return text(`Not sent: no naru conversation matches "${args.to}"${known}. Use a name from list_conversations.`, true);
      },
    ),
  ];
}
