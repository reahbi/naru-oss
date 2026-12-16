import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import { findKnownFolders, parseShellFolders, type KnownFolderEnvironment } from '@/modules/file-tree/known-folders.js';

function environment(overrides: Partial<KnownFolderEnvironment> & { directories: string[] }): KnownFolderEnvironment {
  const existing = new Set(overrides.directories);
  return {
    platform: 'darwin',
    homePath: '/Users/me',
    env: {},
    isDirectory: async (candidate) => existing.has(candidate),
    readShellFolders: async () => null,
    readUserDirs: async () => null,
    ...overrides,
  };
}

test('mac: home, desktop, downloads and documents under the home folder', async () => {
  const places = await findKnownFolders(environment({
    directories: ['/Users/me/Desktop', '/Users/me/Downloads', '/Users/me/Documents'],
  }));
  assert.deepEqual(places, [
    { id: 'home', path: '/Users/me' },
    { id: 'desktop', path: path.join('/Users/me', 'Desktop') },
    { id: 'downloads', path: path.join('/Users/me', 'Downloads') },
    { id: 'documents', path: path.join('/Users/me', 'Documents') },
  ]);
});

test('a place that does not exist is left out', async () => {
  const places = await findKnownFolders(environment({ directories: ['/Users/me/Downloads'] }));
  assert.deepEqual(places.map((place) => place.id), ['home', 'downloads']);
});

test('windows: the registry wins, so a desktop moved into OneDrive is found', async () => {
  const output = [
    'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders',
    '    Desktop    REG_EXPAND_SZ    %OneDrive%\\Desktop',
    '    Personal    REG_EXPAND_SZ    %USERPROFILE%\\Documents',
    '    {374DE290-123F-4565-9164-39C4925E467B}    REG_EXPAND_SZ    %USERPROFILE%\\Downloads',
    '',
  ].join('\r\n');
  const parsed = parseShellFolders(output);
  assert.equal(parsed.get('desktop'), '%OneDrive%\\Desktop');

  const places = await findKnownFolders(environment({
    platform: 'win32',
    homePath: 'C:\\Users\\me',
    env: { USERPROFILE: 'C:\\Users\\me', OneDrive: 'C:\\Users\\me\\OneDrive' },
    readShellFolders: async () => output,
    // The old desktop folder still exists, but Windows no longer uses it.
    directories: ['C:\\Users\\me\\Desktop', 'C:\\Users\\me\\OneDrive\\Desktop', 'C:\\Users\\me\\Downloads', 'C:\\Users\\me\\Documents'],
  }));
  assert.deepEqual(places.find((place) => place.id === 'desktop'), { id: 'desktop', path: 'C:\\Users\\me\\OneDrive\\Desktop' });
  assert.deepEqual(places.find((place) => place.id === 'downloads'), { id: 'downloads', path: 'C:\\Users\\me\\Downloads' });
});

test('windows without the registry: a Korean OneDrive desktop is still found', async () => {
  const oneDriveDesktop = path.join('C:\\Users\\me\\OneDrive', '바탕 화면');
  const places = await findKnownFolders(environment({
    platform: 'win32',
    homePath: 'C:\\Users\\me',
    env: { OneDrive: 'C:\\Users\\me\\OneDrive' },
    readShellFolders: async () => { throw new Error('reg failed'); },
    directories: [oneDriveDesktop],
  }));
  assert.deepEqual(places.find((place) => place.id === 'desktop'), { id: 'desktop', path: oneDriveDesktop });
});

test('linux: user-dirs.dirs names such as 바탕화면 are used', async () => {
  const places = await findKnownFolders(environment({
    platform: 'linux',
    homePath: '/home/me',
    readUserDirs: async () => 'XDG_DESKTOP_DIR="$HOME/바탕화면"\nXDG_DOWNLOAD_DIR="$HOME/다운로드"\nXDG_DOCUMENTS_DIR="$HOME"\n',
    directories: ['/home/me/바탕화면', '/home/me/다운로드'],
  }));
  assert.deepEqual(places, [
    { id: 'home', path: '/home/me' },
    { id: 'desktop', path: '/home/me/바탕화면' },
    { id: 'downloads', path: '/home/me/다운로드' },
  ]);
});
