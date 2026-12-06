import assert from 'node:assert/strict';
import test from 'node:test';

import {
  agyInfoCommand,
  formatAgyCommandResult,
  isAgyScheduleCommand,
  isAgySlashCommand,
} from '@/modules/providers/list/gemini/gemini-runtime.provider.js';
import { CODEX_NATIVE_COMMANDS, createNativeCommandsService, geminiNativeCommands, rememberGeminiAcpCommands } from '@/modules/providers/services/native-commands.service.js';

test('agy information answers become readable text', () => {
  assert.equal(formatAgyCommandResult('model', 'Gemini 3.5 Pro\n'), '**/model**: Gemini 3.5 Pro');
  assert.equal(formatAgyCommandResult('hooks', '   \n'), '**/hooks**\n\n(없음)');
  assert.equal(
    formatAgyCommandResult('usage', 'Gemini Pro\t42%\t1970-01-01T00:00:00Z\nGemini Flash\t3%\t2026-12-01T09:00:00Z'),
    '**/usage**\n\n- Gemini Pro · 42%\n- Gemini Flash · 3% · 2026-12-01T09:00:00Z',
  );
});

test('only a leading /schedule counts as agy\'s schedule command', () => {
  assert.equal(isAgyScheduleCommand('/schedule every 10m check the build'), true);
  assert.equal(isAgyScheduleCommand('  /schedule'), true);
  assert.equal(isAgyScheduleCommand('/scheduled'), false);
  assert.equal(isAgyScheduleCommand('please /schedule this'), false);
  assert.equal(isAgySlashCommand('/model'), true);
  assert.equal(isAgySlashCommand(' /goal ship it'), true);
  assert.equal(isAgySlashCommand('/Users/me/file.txt 읽어 줘'), false);
  assert.equal(isAgySlashCommand('/mattpocock-skills:tdd'), true);
  assert.equal(isAgySlashCommand('hello /model'), false);
});

test('agy\'s information commands are told apart from the ones the model runs', () => {
  assert.equal(agyInfoCommand('/usage'), 'usage');
  assert.equal(agyInfoCommand(' /model '), 'model');
  assert.equal(agyInfoCommand('/model gemini-4-neon'), null, 'with an argument it is a prompt for agy');
  assert.equal(agyInfoCommand('/goal'), null);
  assert.equal(agyInfoCommand('tell me /usage'), null);
});

test('native commands: Gemini fixed list, Claude read once per folder and screen-only ones left out', async () => {
  let reads = 0;
  let clock = 0;
  const service = createNativeCommandsService({
    now: () => clock,
    readClaude: async () => {
      reads += 1;
      return [
        { name: 'goal', description: ' Keep going ', argumentHint: '<goal>' },
        { name: 'color', description: 'Prompt color' },
        { name: 'compact', description: 'Compact' },
      ];
    },
  });
  const before = (await service.list('gemini', null)).map((command) => command.name);
  assert.ok(before.includes('/goal') && before.includes('/usage'), before.join(' '));
  assert.match(geminiNativeCommands().find((command) => command.name === '/schedule')?.description ?? '', /kept by naru/);
  // What agy's ACP server lists replaces the measured list; naru's information commands stay.
  rememberGeminiAcpCommands([{ name: 'goal', description: 'Run until done.' }, { name: 'teamwork', description: 'A team.', input: { hint: '<task>' } }]);
  assert.deepEqual((await service.list('gemini', null)).slice(0, 2), [
    { name: '/goal', description: 'Run until done.' },
    { name: '/teamwork', description: 'A team.', argumentHint: '<task>' },
  ]);
  assert.ok((await service.list('gemini', null)).some((command) => command.name === '/usage'));
  assert.equal(await service.list('codex', '/p'), CODEX_NATIVE_COMMANDS);
  assert.deepEqual(await service.list('cursor', '/p'), []);
  assert.deepEqual(await service.list('claude', null), []);

  const first = await service.list('claude', '/p');
  assert.deepEqual(first, [
    { name: '/goal', description: 'Keep going', argumentHint: '<goal>' },
    { name: '/compact', description: 'Compact' },
  ]);
  await service.list('claude', '/p');
  assert.equal(reads, 1);

  clock = 11 * 60_000; // stale: answers from the cache, refreshes behind
  assert.deepEqual(await service.list('claude', '/p'), first);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reads, 2);
});

test('native commands: a failed Claude read gives an empty list', async () => {
  const service = createNativeCommandsService({ readClaude: async () => { throw new Error('no cli'); } });
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.deepEqual(await service.list('claude', '/p'), []);
  } finally {
    console.warn = warn;
  }
});
