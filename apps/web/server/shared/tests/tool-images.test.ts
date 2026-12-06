import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import { ClaudeSessionsProvider } from '@/modules/providers/list/claude/claude-sessions.provider.js';
import { readToolResultImage, splitToolResultImages } from '@/shared/tool-images.js';

// A real 1×1 PNG, so the bytes read back can be compared with what went in.
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const PNG_BYTES = Buffer.from(PNG_BASE64, 'base64');

test('splitToolResultImages takes the data out and describes each picture', () => {
  const content = [
    { type: 'text', text: 'captured' },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_BASE64 } },
    { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: PNG_BASE64 } },
  ];

  const split = splitToolResultImages(JSON.stringify(content));

  assert.deepEqual(split.images, [
    { index: 0, mediaType: 'image/png', bytes: PNG_BYTES.length },
    { index: 1, mediaType: 'image/jpeg', bytes: PNG_BYTES.length },
  ]);
  assert.equal(typeof split.content, 'string');
  assert.ok(!(split.content as string).includes(PNG_BASE64), 'no picture data stays in the row');
  const blocks = JSON.parse(split.content as string);
  assert.equal(blocks[0].text, 'captured', 'text blocks are kept as they were');
  assert.deepEqual(blocks[1].source, { type: 'base64', media_type: 'image/png', omitted: PNG_BYTES.length });
});

test('splitToolResultImages strips an image Read and keeps its size', () => {
  const toolUseResult = {
    type: 'image',
    file: {
      base64: PNG_BASE64,
      type: 'image/png',
      originalSize: 70,
      dimensions: { originalWidth: 1080, originalHeight: 420, displayWidth: 1080, displayHeight: 420 },
    },
  };
  const content = [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_BASE64 } }];

  const split = splitToolResultImages(content, toolUseResult);

  assert.deepEqual(split.images, [{ index: 0, mediaType: 'image/png', bytes: PNG_BYTES.length, width: 1080, height: 420 }]);
  assert.ok(Array.isArray(split.content), 'array content stays an array');
  const file = (split.toolUseResult as { file: Record<string, unknown> }).file;
  assert.equal(file.base64, undefined);
  assert.equal(file.originalSize, 70);
});

test('splitToolResultImages leaves results without pictures alone', () => {
  const text = 'plain output';
  const toolUseResult = { stdout: 'x' };
  const split = splitToolResultImages(text, toolUseResult);
  assert.equal(split.content, text);
  assert.equal(split.toolUseResult, toolUseResult);
  assert.deepEqual(split.images, []);

  const broken = '[{"type":"image"'; // a truncated row must not throw
  assert.equal(splitToolResultImages(broken).content, broken);
});

test('readToolResultImage counts only image blocks', () => {
  const content = [
    { type: 'text', text: 'a' },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_BASE64 } },
  ];
  const image = readToolResultImage(content, 0);
  assert.equal(image?.mediaType, 'image/png');
  assert.deepEqual(image?.data, PNG_BYTES);
  assert.equal(readToolResultImage(content, 1), null);
  assert.equal(readToolResultImage('no blocks', 0), null);
});

test('Claude history ships picture descriptors and readToolImage returns the bytes', { concurrency: false }, async () => {
  const SESSION_ID = 'claude-shots-1';
  const TOOL_ID = 'toolu_read_shot_1';
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'claude-shots-'));
  const previousDatabasePath = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = path.join(tempRoot, 'auth.db');
  await initializeDatabase();

  try {
    const jsonlPath = path.join(tempRoot, `${SESSION_ID}.jsonl`);
    const rows = [
      {
        type: 'user',
        uuid: 'u-0',
        sessionId: SESSION_ID,
        timestamp: '2026-11-13T01:00:00.000Z',
        message: { role: 'user', content: 'look at the screen' },
      },
      {
        type: 'assistant',
        uuid: 'a-1',
        sessionId: SESSION_ID,
        timestamp: '2026-11-13T01:00:01.000Z',
        message: { role: 'assistant', content: [{ type: 'tool_use', id: TOOL_ID, name: 'Read', input: { file_path: '/tmp/shot.png' } }] },
      },
      {
        type: 'user',
        uuid: 'u-2',
        sessionId: SESSION_ID,
        timestamp: '2026-11-13T01:00:02.000Z',
        message: {
          role: 'user',
          content: [{
            type: 'tool_result',
            tool_use_id: TOOL_ID,
            content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_BASE64 } }],
          }],
        },
        toolUseResult: {
          type: 'image',
          file: { base64: PNG_BASE64, type: 'image/png', dimensions: { displayWidth: 1, displayHeight: 1 } },
        },
      },
    ];
    await writeFile(jsonlPath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
    const now = new Date().toISOString();
    sessionsDb.createSession(SESSION_ID, 'claude', tempRoot, 'Shots', now, now, jsonlPath);

    const provider = new ClaudeSessionsProvider();
    const history = await provider.fetchHistory(SESSION_ID, { providerSessionId: SESSION_ID });
    const call = history.messages.find((message) => message.kind === 'tool_use' && message.toolId === TOOL_ID);

    assert.ok(call, 'the Read call is in the transcript');
    assert.deepEqual(call.toolImages, [{ index: 0, mediaType: 'image/png', bytes: PNG_BYTES.length, width: 1, height: 1 }]);
    assert.ok(!JSON.stringify(history.messages).includes(PNG_BASE64), 'history carries no picture data');

    const image = await provider.readToolImage(SESSION_ID, TOOL_ID, 0);
    assert.equal(image?.mediaType, 'image/png');
    assert.deepEqual(image?.data, PNG_BYTES);
    assert.equal(await provider.readToolImage(SESSION_ID, TOOL_ID, 1), null);
    assert.equal(await provider.readToolImage(SESSION_ID, 'toolu_missing', 0), null);

    // The live stream normalizes the same row; it must carry the descriptor too.
    const live = provider.normalizeMessage(rows[2], SESSION_ID);
    const result = live.find((message) => message.kind === 'tool_result');
    assert.equal(result?.toolImages?.length, 1);
    assert.ok(!String(result?.content).includes(PNG_BASE64));
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(tempRoot, { recursive: true, force: true });
  }
});
