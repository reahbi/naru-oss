// node --test electron/naru/tests/*.test.js  (plain node: appIcon.js does not import electron)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { AppIconSync, bundlePathFromExec, emptyState, isThemeIcon, planIconChange, windowsShortcutDirs } from '../appIcon.js';

const types = (plan) => plan.actions.map((a) => a.type);
const EXE = 'C:\\Users\\me\\AppData\\Local\\Programs\\naru\\naru.exe';
const ICO_DIR = 'C:\\Users\\me\\AppData\\Local\\naru';
const icoFor = (v) => `${ICO_DIR}\\theme-icon-${v}.ico`;
const mac = (extra = {}) => ({ platform: 'darwin', packaged: true, runtimeVersion: null, mac: { bundleHasCustomIcon: false }, ...extra });
const win = (shortcuts, extra = {}) => ({ platform: 'win32', packaged: true, runtimeVersion: null, win: { shortcuts, iconPath: icoFor }, ...extra });
const DESK = 'C:\\Users\\me\\Desktop\\naru.lnk';
const START = 'C:\\Users\\me\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\naru.lnk';

test('mac: first apply fetches, wears it in the Dock and sets the Finder icon', () => {
  const plan = planIconChange(emptyState(), { ok: true, version: 'abc' }, mac());
  assert.deepEqual(types(plan), ['fetch', 'runtime', 'mac-apply', 'cleanup']);
  assert.deepEqual(plan.state, { version: 'abc', mac: { finderApplied: true }, win: { shortcuts: [] } });
});

test('mac: same version with the icon still on the bundle does nothing', () => {
  const state = { version: 'abc', mac: { finderApplied: true }, win: { shortcuts: [] } };
  const plan = planIconChange(state, { ok: true, version: 'abc' }, mac({ runtimeVersion: 'abc', mac: { bundleHasCustomIcon: true } }));
  assert.deepEqual(plan.actions, []);
  assert.deepEqual(plan.state, state);
});

test('mac: same version after a fresh start only re-wears it in the Dock', () => {
  const state = { version: 'abc', mac: { finderApplied: true }, win: { shortcuts: [] } };
  const plan = planIconChange(state, { ok: true, version: 'abc' }, mac({ mac: { bundleHasCustomIcon: true } }));
  assert.deepEqual(types(plan), ['fetch', 'runtime']);
});

test('mac: a whole-app update wiped the bundle icon → apply again', () => {
  const state = { version: 'abc', mac: { finderApplied: true }, win: { shortcuts: [] } };
  const plan = planIconChange(state, { ok: true, version: 'abc' }, mac({ runtimeVersion: 'abc' }));
  assert.deepEqual(types(plan), ['fetch', 'mac-apply']);
});

test('mac: new version re-applies and drops the old cache', () => {
  const state = { version: 'abc', mac: { finderApplied: true }, win: { shortcuts: [] } };
  const plan = planIconChange(state, { ok: true, version: 'def' }, mac({ runtimeVersion: 'abc', mac: { bundleHasCustomIcon: true } }));
  assert.deepEqual(types(plan), ['fetch', 'runtime', 'mac-apply', 'cleanup']);
  assert.equal(plan.actions.at(-1).keep, 'def');
});

test('mac: back to null removes the Finder icon and resets the Dock', () => {
  const state = { version: 'abc', mac: { finderApplied: true }, win: { shortcuts: [] } };
  const plan = planIconChange(state, { ok: true, version: null }, mac({ runtimeVersion: 'abc', mac: { bundleHasCustomIcon: true } }));
  assert.deepEqual(types(plan), ['runtime', 'mac-remove', 'cleanup']);
  assert.equal(plan.actions[0].version, null);
  assert.deepEqual(plan.state, emptyState());
});

test('mac: null when we never applied leaves a custom icon that is not ours', () => {
  const plan = planIconChange(emptyState(), { ok: true, version: null }, mac({ mac: { bundleHasCustomIcon: true } }));
  assert.deepEqual(plan.actions, []);
});

test('unreachable or older server (404) keeps everything; a fresh process re-wears the cached icon', () => {
  const state = { version: 'abc', mac: { finderApplied: true }, win: { shortcuts: [] } };
  const fresh = planIconChange(state, { ok: false }, mac());
  assert.deepEqual(fresh.actions, [{ type: 'runtime', version: 'abc' }]);
  assert.deepEqual(fresh.state, state);
  assert.deepEqual(planIconChange(state, { ok: false }, mac({ runtimeVersion: 'abc' })).actions, []);
  assert.deepEqual(planIconChange(emptyState(), { ok: false }, mac()).actions, []);
});

test('a version that is not a safe file name is treated as unreadable', () => {
  const plan = planIconChange(emptyState(), { ok: true, version: '../../x' }, mac());
  assert.deepEqual(plan.actions, []);
});

test('dev / linux: only the running icon', () => {
  const dev = planIconChange(emptyState(), { ok: true, version: 'abc' }, mac({ packaged: false }));
  assert.deepEqual(types(dev), ['fetch', 'runtime', 'cleanup']);
  assert.equal(dev.state.mac.finderApplied, false);
  const linux = planIconChange(emptyState(), { ok: true, version: 'abc' }, { platform: 'linux', packaged: true, runtimeVersion: null });
  assert.deepEqual(types(linux), ['fetch', 'runtime', 'cleanup']);
});

test('win: first apply remembers each shortcut original icon', () => {
  const shortcuts = [
    { path: DESK, icon: EXE, iconIndex: 0 },
    { path: START, icon: 'C:\\Users\\me\\AppData\\Local\\naru\\naru.ico', iconIndex: 0 }, // RM's own .ico
  ];
  const plan = planIconChange(emptyState(), { ok: true, version: 'abc' }, win(shortcuts));
  assert.deepEqual(types(plan), ['fetch', 'runtime', 'win-set', 'win-set', 'win-refresh', 'cleanup']);
  assert.equal(plan.actions[2].icon, icoFor('abc'));
  assert.deepEqual(plan.state.win.shortcuts, [
    { path: DESK, originalIcon: EXE, originalIndex: 0 },
    { path: START, originalIcon: 'C:\\Users\\me\\AppData\\Local\\naru\\naru.ico', originalIndex: 0 },
  ]);
});

test('win: same version, shortcuts already ours → nothing', () => {
  const state = { version: 'abc', mac: { finderApplied: false }, win: { shortcuts: [{ path: DESK, originalIcon: EXE, originalIndex: 0 }] } };
  const plan = planIconChange(state, { ok: true, version: 'abc' }, win([{ path: DESK, icon: icoFor('abc'), iconIndex: 0 }], { runtimeVersion: 'abc' }));
  assert.deepEqual(plan.actions, []);
  assert.deepEqual(plan.state, state);
});

test('win: new version keeps the first original, not our older icon', () => {
  const state = { version: 'abc', mac: { finderApplied: false }, win: { shortcuts: [{ path: DESK, originalIcon: EXE, originalIndex: 3 }] } };
  const plan = planIconChange(state, { ok: true, version: 'def' }, win([{ path: DESK, icon: icoFor('abc'), iconIndex: 0 }], { runtimeVersion: 'abc' }));
  assert.deepEqual(types(plan), ['fetch', 'runtime', 'win-set', 'win-refresh', 'cleanup']);
  assert.equal(plan.actions[2].wasOurs, true);
  assert.deepEqual(plan.state.win.shortcuts, [{ path: DESK, originalIcon: EXE, originalIndex: 3 }]);
});

test('win: back to null restores the exact originals', () => {
  const state = {
    version: 'abc',
    mac: { finderApplied: false },
    win: { shortcuts: [{ path: DESK, originalIcon: EXE, originalIndex: 3 }, { path: START, originalIcon: '', originalIndex: 0 }] },
  };
  const now = [{ path: DESK, icon: icoFor('abc'), iconIndex: 0 }, { path: START, icon: icoFor('abc'), iconIndex: 0 }];
  const plan = planIconChange(state, { ok: true, version: null }, win(now, { runtimeVersion: 'abc' }));
  assert.deepEqual(types(plan), ['runtime', 'win-restore', 'win-restore', 'win-refresh', 'cleanup']);
  assert.deepEqual(plan.actions[1], { type: 'win-restore', path: DESK, icon: EXE, iconIndex: 3 });
  assert.deepEqual(plan.actions[2], { type: 'win-restore', path: START, icon: '', iconIndex: 0 });
  assert.deepEqual(plan.state, emptyState());
});

test('win: shortcut list changes — a new pin is added, a deleted one forgotten, one reset by a reinstall re-recorded', () => {
  const PIN = 'C:\\Users\\me\\AppData\\Roaming\\Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar\\naru.lnk';
  const state = {
    version: 'abc',
    mac: { finderApplied: false },
    win: { shortcuts: [{ path: DESK, originalIcon: EXE, originalIndex: 0 }, { path: START, originalIcon: 'old.ico', originalIndex: 1 }] },
  };
  // DESK deleted; START recreated by an installer (wears the exe again); PIN new.
  const now = [{ path: START, icon: EXE, iconIndex: 0 }, { path: PIN, icon: EXE, iconIndex: 0 }];
  const plan = planIconChange(state, { ok: true, version: 'abc' }, win(now, { runtimeVersion: 'abc' }));
  assert.deepEqual(types(plan), ['fetch', 'win-set', 'win-set', 'win-refresh']);
  assert.deepEqual(plan.state.win.shortcuts, [
    { path: START, originalIcon: EXE, originalIndex: 0 },
    { path: PIN, originalIcon: EXE, originalIndex: 0 },
  ]);
});

test('win: our icon on a shortcut we forgot (lost state) goes back to the program icon on null', () => {
  const plan = planIconChange(emptyState(), { ok: true, version: null }, win([{ path: DESK, icon: icoFor('zzz'), iconIndex: 0 }]));
  assert.deepEqual(plan.actions.find((a) => a.type === 'win-restore'), { type: 'win-restore', path: DESK, icon: '', iconIndex: 0 });
});

test('win: paths compare without case', () => {
  const state = { version: 'abc', mac: { finderApplied: false }, win: { shortcuts: [{ path: DESK.toUpperCase(), originalIcon: EXE, originalIndex: 0 }] } };
  const plan = planIconChange(state, { ok: true, version: 'abc' }, win([{ path: DESK, icon: icoFor('abc').toLowerCase(), iconIndex: 0 }], { runtimeVersion: 'abc' }));
  assert.deepEqual(plan.actions, []);
});

test('helpers', () => {
  assert.equal(bundlePathFromExec('/Applications/naru.app/Contents/MacOS/naru'), '/Applications/naru.app');
  assert.equal(bundlePathFromExec('/usr/bin/node'), null);
  assert.equal(isThemeIcon(icoFor('abc')), true);
  assert.equal(isThemeIcon(EXE), false);
  assert.equal(isThemeIcon(''), false);
  const dirs = windowsShortcutDirs({
    desktop: 'C:\\Users\\me\\Desktop',
    env: { PUBLIC: 'C:\\Users\\Public', APPDATA: 'C:\\Users\\me\\AppData\\Roaming', ProgramData: 'C:\\ProgramData' },
  });
  assert.equal(dirs.length, 5);
  assert.ok(dirs.includes('C:\\Users\\me\\AppData\\Roaming\\Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar'));
});

test('start: the cached theme icon is worn before the server answers; none cached leaves naru\'s own', async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-icon-'));
  try {
    const worn = [];
    const window = { isDestroyed: () => false, setIcon: (icon) => worn.push(icon) };
    const sync = new AppIconSync({ platform: 'win32', userData, BrowserWindow: { getAllWindows: () => [window] }, defaultIcons: { win: 'default.ico' } });
    assert.equal(await sync.cachedFile(), null);
    await sync.wearCached();
    assert.deepEqual(worn, []);
    fs.writeFileSync(path.join(userData, 'theme-icon.json'), JSON.stringify({ ...emptyState(), version: 'abc123' }));
    assert.equal(await sync.cachedFile(), null, 'a version whose file is gone is not worn');
    fs.mkdirSync(path.join(userData, 'theme-icon'));
    fs.writeFileSync(path.join(userData, 'theme-icon', 'abc123.ico'), 'ico');
    await sync.wearCached();
    assert.deepEqual(worn, [path.join(userData, 'theme-icon', 'abc123.ico')]);
    assert.equal(sync.runtimeVersion, 'abc123', 'the first refresh does not wear it again');
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
  }
});
