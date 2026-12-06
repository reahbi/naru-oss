import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ClaudeForkProvider, restoreForkedTimestamps } from '@/modules/providers/list/claude/claude-fork.provider.js';

// naru (2026-11-04): a fork must not stretch the last copied turn to the moment
// of the fork. The SDK stamps its last copied row with "now"; the provider puts
// the source row's time back.

const SOURCE_ID = '11111111-1111-4111-8111-111111111111';
const USER_UUID = '22222222-2222-4222-8222-222222222222';
const ANSWER_UUID = '33333333-3333-4333-8333-333333333333';
const LATER_UUID = '44444444-4444-4444-8444-444444444444';
const LATER_ANSWER_UUID = '55555555-5555-4555-8555-555555555555';

function sourceRows(cwd: string) {
  const base = { sessionId: SOURCE_ID, cwd, isSidechain: false, userType: 'external', version: '2.1.0' };
  return [
    { ...base, type: 'user', uuid: USER_UUID, parentUuid: null, timestamp: '2026-11-04T06:48:22.015Z', message: { role: 'user', content: '첫 질문' } },
    { ...base, type: 'assistant', uuid: ANSWER_UUID, parentUuid: USER_UUID, timestamp: '2026-11-04T06:48:24.800Z', message: { id: 'msg_1', role: 'assistant', model: 'claude-haiku-4-5', content: [{ type: 'text', text: '첫 답' }] } },
    { ...base, type: 'user', uuid: LATER_UUID, parentUuid: ANSWER_UUID, timestamp: '2026-11-04T06:50:00.000Z', message: { role: 'user', content: '둘째 질문' } },
    { ...base, type: 'assistant', uuid: LATER_ANSWER_UUID, parentUuid: LATER_UUID, timestamp: '2026-11-04T06:50:03.000Z', message: { id: 'msg_2', role: 'assistant', model: 'claude-haiku-4-5', content: [{ type: 'text', text: '둘째 답' }] } },
  ];
}

const toJsonl = (rows: unknown[]) => `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`;
const readRows = async (file: string) => (await readFile(file, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line));

test('restoreForkedTimestamps puts back the source time of every copied row and leaves the rest', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'fork-ts-'));
  try {
    const source = path.join(directory, 'source.jsonl');
    const forked = path.join(directory, 'fork.jsonl');
    await writeFile(source, toJsonl(sourceRows(directory)), 'utf8');
    await writeFile(forked, `${toJsonl([
      { type: 'user', uuid: 'a', timestamp: '2026-11-04T06:48:22.015Z', forkedFrom: { sessionId: SOURCE_ID, messageUuid: USER_UUID } },
      { type: 'assistant', uuid: 'b', timestamp: '2026-11-04T06:52:48.010Z', forkedFrom: { sessionId: SOURCE_ID, messageUuid: ANSWER_UUID } },
      { type: 'custom-title', customTitle: 'x (fork)', timestamp: '2026-11-04T06:52:48.010Z' },
    ])}not json\n`, 'utf8');

    assert.equal(await restoreForkedTimestamps(forked, source), 1);
    const text = await readFile(forked, 'utf8');
    assert.ok(text.includes('\nnot json\n'), 'a line that is not JSON is kept as is');
    const rows = text.split('\n').filter((line) => line.startsWith('{')).map((line) => JSON.parse(line));
    assert.equal(rows[0].timestamp, '2026-11-04T06:48:22.015Z');
    assert.equal(rows[1].timestamp, '2026-11-04T06:48:24.800Z');
    assert.deepEqual(Object.keys(rows[1]), ['type', 'uuid', 'timestamp', 'forkedFrom'], 'key order is kept');
    assert.equal(rows[2].timestamp, '2026-11-04T06:52:48.010Z', 'the title row is not a copy');

    // Nothing left to fix: the file is not rewritten.
    assert.equal(await restoreForkedTimestamps(forked, source), 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('a real SDK fork up to an anchor keeps the anchor answer at its original time', async () => {
  const configDir = await mkdtemp(path.join(os.tmpdir(), 'fork-ts-config-'));
  // Real path: on a Mac the temp folder sits behind /var -> /private/var, and the SDK resolves it.
  const cwd = await realpath(await mkdtemp(path.join(os.tmpdir(), 'fork-ts-cwd-')));
  const previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = configDir;
  try {
    // The folder name the SDK looks under: every non-alphanumeric becomes '-'.
    const projectDir = path.join(configDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
    await mkdir(projectDir, { recursive: true });
    const sourcePath = path.join(projectDir, `${SOURCE_ID}.jsonl`);
    await writeFile(sourcePath, toJsonl(sourceRows(cwd)), 'utf8');

    const started = Date.now();
    const forked = await new ClaudeForkProvider().forkSession({
      providerSessionId: SOURCE_ID,
      jsonlPath: sourcePath,
      projectPath: cwd,
      upToAnchorId: ANSWER_UUID,
      title: 'probe (fork)',
    });

    const rows = await readRows(forked.jsonlPath);
    const copies = rows.filter((row) => row.forkedFrom);
    assert.deepEqual(copies.map((row) => row.forkedFrom.messageUuid), [USER_UUID, ANSWER_UUID], 'copied up to the anchor, inclusive');
    assert.deepEqual(copies.map((row) => row.timestamp), ['2026-11-04T06:48:22.015Z', '2026-11-04T06:48:24.800Z']);
    // The turn now measures 2.8 s, not "request → moment of the fork".
    assert.equal(Date.parse(copies[1].timestamp) - Date.parse(copies[0].timestamp), 2785);
    assert.ok(copies.every((row) => Date.parse(row.timestamp) < started));
    // The source is untouched.
    assert.deepEqual(await readRows(sourcePath), sourceRows(cwd));
  } finally {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = previous;
    await rm(configDir, { recursive: true, force: true });
    await rm(cwd, { recursive: true, force: true });
  }
});
