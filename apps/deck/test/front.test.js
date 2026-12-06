'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { targetOf, windowOf, commandFor, desktopCommand, createFront, DEFAULTS } = require('../plugin/com.naru.deck.sdPlugin/bin/front');

test('front: the target is the path setting without the quotes Elgato writes, else Edge', () => {
  assert.equal(targetOf({ path: '"C:\\Program Files\\App\\app.exe"' }, 'win32'), 'C:\\Program Files\\App\\app.exe');
  assert.equal(targetOf({}, 'win32'), DEFAULTS.win32);
  assert.equal(targetOf({ path: '  ' }, 'darwin'), 'Microsoft Edge');
});

test('front: Windows runs front.ps1 with no console, macOS uses open -a', () => {
  const [cmd, args] = commandFor('C:\\e\\msedge.exe', 'win32');
  assert.equal(cmd, 'powershell.exe');
  assert.match(args[args.indexOf('-File') + 1], /front\.ps1$/);
  assert.equal(args.at(-1), 'C:\\e\\msedge.exe');
  assert.deepEqual(commandFor('Microsoft Edge', 'darwin'), ['open', ['-a', 'Microsoft Edge']]);
  assert.equal(commandFor('x', 'linux'), null);
});

test('front: a press while the last one still runs is dropped', () => {
  const runs = [];
  let child;
  const run = (cmd, args, opts) => { runs.push({ cmd, args, opts }); child = new EventEmitter(); return child; };
  const press = createFront({ platform: 'win32', run });
  assert.equal(press({}), true);
  assert.equal(press({}), false, 'double tap = one window');
  assert.equal(runs[0].opts.windowsHide, true);
  child.emit('close', 0);
  assert.equal(press({}), true);
  assert.equal(runs.length, 2);
});

test('front: a window key only brings forward (-OnlyFront before -Exe), and may name its own target', () => {
  const [, args] = commandFor('업무프로그램', 'win32', { onlyFront: true });
  assert.deepEqual(args.slice(-3), ['-OnlyFront', '-Exe', '업무프로그램']);
  assert.ok(!commandFor('x', 'win32')[1].includes('-OnlyFront'));
  const runs = [];
  const run = (cmd, a) => { runs.push(a); return new EventEmitter(); };
  createFront({ platform: 'win32', run })({ process: '업무프로그램' }, { onlyFront: true, target: '업무프로그램' });
  assert.deepEqual(runs[0].slice(-3), ['-OnlyFront', '-Exe', '업무프로그램']);
});

test('front: the window setting passes one title to front.ps1 (KakaoTalk main window, not a chat room)', () => {
  assert.equal(windowOf({ window: ' 카카오톡 ' }), '카카오톡');
  assert.equal(windowOf({}), '');
  const [, plain] = commandFor('C:\\k\\KakaoTalk.exe', 'win32');
  assert.ok(!plain.includes('-Title'));
  const runs = [];
  const run = (cmd, args) => { runs.push(args); return new EventEmitter(); };
  createFront({ platform: 'win32', run })({ path: 'C:\\k\\KakaoTalk.exe', window: '카카오톡' });
  assert.deepEqual(runs[0].slice(-4), ['-Exe', 'C:\\k\\KakaoTalk.exe', '-Title', '카카오톡']);
});

test('front: the desktop key asks Explorer (desktop.ps1), on its own runner', () => {
  const [cmd, args] = desktopCommand('win32');
  assert.equal(cmd, 'powershell.exe');
  assert.match(args.at(-1), /desktop\.ps1$/);
  assert.equal(desktopCommand('darwin'), null);
  const runs = [];
  const run = (c, a) => { runs.push(a); return new EventEmitter(); };
  assert.equal(createFront({ platform: 'win32', run, commandOf: desktopCommand })({}), true);
  assert.match(runs[0].at(-1), /desktop\.ps1$/);
});
