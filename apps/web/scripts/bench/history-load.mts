/**
 * naru: measures how long a Claude session's history takes to read and what
 * the history payload is made of (docs/specs/history-loading.md §3).
 *
 * Read-only. Run it against a COPY of the server database so the live server
 * is not touched:
 *
 *   sqlite3 -readonly ~/.cloudcli/auth.db ".backup '/tmp/naru-bench.db'"
 *   cd apps/web && DATABASE_PATH=/tmp/naru-bench.db \
 *     node --expose-gc --max-old-space-size=8192 --import tsx/esm \
 *     scripts/bench/history-load.mts <appSessionId> [...]
 *
 * Per session it prints: full read time (no cache — the provider reader
 * directly), rows, heap kept after GC (what the history cache would hold),
 * total / last-20 / worst-150-row JSON size and its gzip size, and the
 * biggest fields (subagentTools, toolUseResult keys).
 */
import { gzipSync } from 'node:zlib';

import { ClaudeSessionsProvider } from '@/modules/providers/list/claude/claude-sessions.provider.js';
import { sessionsDb } from '@/modules/database/index.js';

type Row = Record<string, any>;

const gc = (globalThis as { gc?: () => void }).gc ?? (() => undefined);
const mb = (bytes: number) => `${(bytes / 1048576).toFixed(2)}MB`;
const kb = (bytes: number) => `${Math.round(bytes / 1024)}KB`;
const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value ?? null));

const provider = new ClaudeSessionsProvider({ getLiveRunStartTime: () => null as never });
const kept: unknown[] = [];

for (const sessionId of process.argv.slice(2)) {
  const session = sessionsDb.getSessionById(sessionId) as Row | null;
  if (!session) {
    console.log(`${sessionId}: not in this database`);
    continue;
  }
  const options = {
    limit: null,
    offset: 0,
    providerSessionId: session.provider_session_id ?? sessionId,
    projectPath: session.project_path ?? '',
  };

  gc();
  const heapBefore = process.memoryUsage().heapUsed;
  const startedAt = performance.now();
  const full = await provider.fetchHistory(sessionId, options);
  const readMs = performance.now() - startedAt;
  kept.push(full);
  gc();
  const heapKept = process.memoryUsage().heapUsed - heapBefore;

  const messages = full.messages as Row[];
  const fields = new Map<string, number>();
  const add = (key: string, bytes: number) => fields.set(key, (fields.get(key) ?? 0) + bytes);
  for (const message of messages) {
    if (message.subagentTools) add('subagentTools', size(message.subagentTools));
    if (message.toolResult?.content) add('toolResult.content', size(message.toolResult.content));
    if (message.toolInput) add('toolInput', size(message.toolInput));
    const extra = message.toolResult?.toolUseResult;
    if (extra && typeof extra === 'object') {
      for (const [key, value] of Object.entries(extra)) add(`toolUseResult.${message.toolName}.${key}`, size(value));
    }
  }

  let worst = Buffer.alloc(0);
  for (let start = 0; start + 150 <= messages.length; start += 25) {
    const page = Buffer.from(JSON.stringify(messages.slice(start, start + 150)));
    if (page.length > worst.length) worst = page;
  }

  const total = size(messages);
  console.log(`\n${sessionId.slice(0, 8)} ${session.custom_name ?? ''}`);
  console.log(`  read ${Math.round(readMs)}ms · rows ${full.total} · heap kept ${mb(heapKept)}`);
  console.log(`  all ${mb(total)} (gzip ${mb(gzipSync(JSON.stringify(messages)).length)}) · last 20 ${kb(size(messages.slice(-20)))} · worst 150 ${mb(worst.length)} (gzip ${mb(gzipSync(worst).length)})`);
  console.log(`  biggest: ${[...fields].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([key, bytes]) => `${key}=${mb(bytes)}`).join(' · ')}`);
}
