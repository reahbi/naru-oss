'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { programName, checkCommand, isRunning, createWatcher } = require('../plugin/com.naru.deck.sdPlugin/bin/windows');

test('windows: the program name drops folder, quotes and .exe', () => {
  assert.equal(programName('"C:\\Program Files\\WorkApp\\업무프로그램.exe"'), '업무프로그램');
  assert.equal(programName('업무프로그램'), '업무프로그램');
  assert.equal(programName('/Applications/x/Foo.EXE'), 'Foo');
  assert.equal(programName(undefined), '');
});

test('windows: Windows asks tasklist for that image, macOS pgrep', () => {
  assert.deepEqual(checkCommand('업무프로그램', 'win32'), ['tasklist', ['/FO', 'CSV', '/NH', '/FI', 'IMAGENAME eq 업무프로그램.exe']]);
  assert.deepEqual(checkCommand('Foo', 'darwin'), ['pgrep', ['-x', 'Foo']]);
  assert.equal(checkCommand('Foo', 'linux'), null);
});

test('windows: a quoted CSV row means running; the notice (any language) does not', async () => {
  const answer = (stdout, error = null) => (cmd, args, opts, cb) => cb(error, Buffer.from(stdout));
  assert.equal(await isRunning('x', { platform: 'win32', run: answer('\r\n"x.exe","4120","Console","1","52,000 K"\r\n') }), true);
  assert.equal(await isRunning('x', { platform: 'win32', run: answer('정보: 지정된 조건에 맞는 작업이 없습니다.\r\n') }), false);
  assert.equal(await isRunning('x', { platform: 'darwin', run: answer('', Object.assign(new Error('1'), { code: 1 })) }), false);
  assert.equal(await isRunning('x', { platform: 'darwin', run: answer('123\n') }), true);
});

test('windows: the watcher reports each start and stop once, and stops polling with no keys', async () => {
  let up = true;
  const run = (cmd, args, opts, cb) => cb(up ? null : new Error('1'), Buffer.from(''));
  const timers = { ticks: 0, setInterval: () => { timers.ticks += 1; return 1; }, clearInterval: () => { timers.ticks -= 1; } };
  const changes = [];
  const w = createWatcher({ platform: 'darwin', run, timers, onChange: (n, r) => changes.push([n, r]) });
  await w.set(['"C:\\x\\업무프로그램.exe"']);
  assert.equal(w.running('업무프로그램'), true);
  await w.poll();
  up = false;
  await w.poll();
  assert.deepEqual(changes, [['업무프로그램', true], ['업무프로그램', false]]);
  assert.equal(timers.ticks, 1);
  await w.set([]);
  assert.equal(timers.ticks, 0, 'no window keys = no polling');
});
