import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import { findAsideCli, knownAsideLocations } from '@/modules/browser-live/aside-cli.js';

// naru-kit §4.4: whether this computer has the Aside CLI decides Aside-first or naru's browser.

const only = (...files: string[]) => (file: string) => files.includes(file);

test('Aside is found on PATH, then where its installer puts it; nothing found is null', () => {
  const mac = { platform: 'darwin' as const, home: '/Users/me' };
  assert.equal(findAsideCli({ ...mac, env: { PATH: '/usr/bin:/opt/aside/bin' }, exists: only('/opt/aside/bin/aside') }), '/opt/aside/bin/aside');
  // The launchd server's PATH may miss ~/.local/bin: the known places still find it.
  assert.equal(findAsideCli({ ...mac, env: { PATH: '/usr/bin' }, exists: only('/Users/me/.local/bin/aside') }), '/Users/me/.local/bin/aside');
  const app = '/Users/me/.aside/cli/Aside CLI.app/Contents/MacOS/aside';
  assert.equal(findAsideCli({ ...mac, env: { PATH: '/usr/bin' }, exists: only(app) }), app);
  assert.equal(findAsideCli({ ...mac, env: { PATH: '/usr/bin' }, exists: () => false }), null);

  const win = { platform: 'win32' as const, home: 'C:\\Users\\u' };
  const winEnv = { Path: 'C:\\Windows;C:\\Tools', PATHEXT: '.COM;.EXE;.CMD', USERPROFILE: 'C:\\Users\\u' };
  assert.equal(findAsideCli({ ...win, env: winEnv, exists: only('C:\\Tools\\aside.cmd') }), 'C:\\Tools\\aside.cmd');
  assert.equal(findAsideCli({ ...win, env: winEnv, exists: only('C:\\Users\\u\\.local\\bin\\aside.exe') }), 'C:\\Users\\u\\.local\\bin\\aside.exe');
  assert.equal(findAsideCli({ ...win, env: winEnv, exists: () => false }), null);
  assert.deepEqual(knownAsideLocations('win32', { USERPROFILE: 'C:\\Users\\u' }), ['C:\\Users\\u\\.local\\bin\\aside.exe', 'C:\\Users\\u\\.local\\bin\\aside.cmd']);
});

test('NARU_ASIDE_CLI wins: a name is looked up on PATH, a path must exist (a missing one turns Aside off)', () => {
  const base = { platform: 'darwin' as const, home: '/Users/me' };
  const everywhere = () => true;
  assert.equal(findAsideCli({ ...base, env: { NARU_ASIDE_CLI: '/opt/x/aside', PATH: '/usr/bin' }, exists: only('/opt/x/aside') }), '/opt/x/aside');
  assert.equal(findAsideCli({ ...base, env: { NARU_ASIDE_CLI: '/nowhere/aside', PATH: '/usr/bin' }, exists: only('/Users/me/.local/bin/aside', '/usr/bin/aside') }), null);
  assert.equal(findAsideCli({ ...base, env: { NARU_ASIDE_CLI: 'aside-beta', PATH: '/usr/bin' }, exists: everywhere }), path.posix.join('/usr/bin', 'aside-beta'));
});
