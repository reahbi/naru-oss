import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { loadMcpConfig } from '@/modules/providers/list/claude/claude-runtime.provider.js';

test('loadMcpConfig caches ~/.claude.json by mtime+size and refreshes immediately when the file changes', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'naru-claude-mcp-cache-'));
  const prevHome = process.env.HOME;
  const origReadFile = fs.readFile;
  let reads = 0;

  try {
    process.env.HOME = dir;
    const cfgPath = path.join(dir, '.claude.json');
    await fs.writeFile(cfgPath, JSON.stringify({
      mcpServers: { globalA: { command: 'node', args: ['a.js'] } },
      claudeProjects: {
        '/proj/x': { mcpServers: { projX: { command: 'node', args: ['x.js'] } } },
      },
    }), 'utf8');

    (fs as { readFile: typeof fs.readFile }).readFile = (async (p: Parameters<typeof fs.readFile>[0], ...rest: unknown[]) => {
      if (String(p) === cfgPath) reads += 1;
      return (origReadFile as (...a: unknown[]) => Promise<unknown>).call(fs, p, ...rest);
    }) as typeof fs.readFile;

    const first = await loadMcpConfig('/proj/x');
    assert.deepEqual(Object.keys(first ?? {}).sort(), ['globalA', 'projX']);
    assert.equal(reads, 1);

    // Subsequent calls with same or different cwd reuse the parsed cache (0 extra reads).
    const second = await loadMcpConfig('/proj/x');
    const other = await loadMcpConfig('/proj/y');
    assert.deepEqual(Object.keys(second ?? {}).sort(), ['globalA', 'projX']);
    assert.deepEqual(Object.keys(other ?? {}).sort(), ['globalA']);
    assert.equal(reads, 1);

    // Modifying the file invalidates the cache immediately.
    await fs.writeFile(cfgPath, JSON.stringify({
      mcpServers: { globalB: { command: 'node', args: ['b.js'] } },
    }), 'utf8');
    const updated = await loadMcpConfig('/proj/x');
    assert.deepEqual(Object.keys(updated ?? {}), ['globalB']);
    assert.equal(reads, 2);
  } finally {
    (fs as { readFile: typeof fs.readFile }).readFile = origReadFile;
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    await fs.rm(dir, { recursive: true, force: true });
  }
});
