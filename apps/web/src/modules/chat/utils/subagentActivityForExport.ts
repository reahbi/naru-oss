/**
 * naru (history-loading P0): an exported transcript shows every agent's steps
 * opened, but Claude history no longer carries them — each card reads its own
 * when opened. Export reads them all first, a few at a time.
 */
import { api, readApiJson } from '@/shared/api';
import type { ChatMessage, SubagentActivity } from '@/shared/types';

const PARALLEL_READS = 4;

type SubagentActivityResult = { activity: SubagentActivity[]; activityCount: number };

export async function attachSubagentActivityForExport(
  sessionId: string,
  messages: ChatMessage[],
  read: (sessionId: string, agentId: string) => Promise<SubagentActivityResult | null> = readSubagentActivity,
): Promise<ChatMessage[]> {
  const wanted = messages.filter((message) => (
    message.isSubagentContainer
    && message.subagent?.id
    && !(message.subagentActivity && message.subagentActivity.length > 0)
  ));
  const found = new Map<ChatMessage, SubagentActivityResult>();
  let next = 0;
  const worker = async () => {
    while (next < wanted.length) {
      const message = wanted[next++];
      const result = await read(sessionId, String(message.subagent?.id)).catch(() => null);
      if (result) found.set(message, result);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL_READS, wanted.length) }, worker));

  return messages.map((message) => {
    const result = found.get(message);
    return result && message.subagent
      ? {
        ...message,
        subagentActivity: result.activity,
        subagent: { ...message.subagent, activityCount: result.activityCount },
      }
      : message;
  });
}

async function readSubagentActivity(sessionId: string, agentId: string): Promise<SubagentActivityResult | null> {
  const payload = await readApiJson<{ data: SubagentActivityResult }>(await api.subagentActivity(sessionId, agentId));
  return payload.data ?? null;
}
