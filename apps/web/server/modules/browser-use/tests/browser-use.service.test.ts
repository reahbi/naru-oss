import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { browserUseService, settingsFromStored } from '@/modules/browser-use/browser-use.service.js';
import { appConfigDb, closeConnection, initializeDatabase } from '@/modules/database/index.js';

test('browser monitor list starts empty without agent sessions', async () => {
  const sessions = await browserUseService.listSessions();

  assert.deepEqual(sessions, []);
});

// naru-kit §4.2: the browser tools are on by default where a browser is found; a stored value stays.
test('the browser setting: a stored value is kept, a new install defaults to "a browser was found"', () => {
  let probes = 0;
  const found = () => { probes += 1; return true; };
  const missing = () => false;
  assert.deepEqual(settingsFromStored(null, found), { enabled: true });
  assert.deepEqual(settingsFromStored(undefined, missing), { enabled: false });
  assert.deepEqual(settingsFromStored('', found), { enabled: true });
  probes = 0;
  assert.deepEqual(settingsFromStored('{"enabled":false}', found), { enabled: false }, 'switched off stays off');
  assert.deepEqual(settingsFromStored('{"enabled":true}', missing), { enabled: true }, 'switched on stays on');
  assert.deepEqual(settingsFromStored('{}', found), { enabled: false }, 'a stored value without the flag is off, as before');
  assert.equal(probes, 0, 'nothing is probed when a value is stored');
  assert.deepEqual(settingsFromStored('{not json', missing), { enabled: false });
});

test('a fresh database reads the default from this computer; switching it writes a value that wins', async () => {
  const previous = process.env.DATABASE_PATH;
  const dir = await mkdtemp(path.join(tmpdir(), 'browser-use-settings-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  await initializeDatabase();
  try {
    const status = await browserUseService.getStatus();
    assert.equal(appConfigDb.get('browser_use_settings'), null, 'nothing stored yet');
    assert.equal((await browserUseService.getSettings()).enabled, Boolean(status.chromiumInstalled));
    assert.equal(browserUseService.isEnabled(), Boolean(status.chromiumInstalled));
    assert.equal(status.enabled, Boolean(status.chromiumInstalled));

    await browserUseService.updateSettings({ enabled: false });
    assert.equal(browserUseService.isEnabled(), false);
    assert.equal(appConfigDb.get('browser_use_settings'), '{"enabled":false}');
    await browserUseService.updateSettings({ enabled: true });
    assert.equal(browserUseService.isEnabled(), true);
    await browserUseService.updateSettings({ enabled: false });
    await assert.rejects(browserUseService.createAgentSession({ ownerId: 'conv-1' }), /naru Browser is turned off|나루 브라우저가 꺼져 있어요/);
  } finally {
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previous;
  }
});
