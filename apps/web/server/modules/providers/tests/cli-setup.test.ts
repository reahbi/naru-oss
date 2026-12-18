import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CLI_SETUP_SIGN_IN_MARKER,
  buildInstallCommand,
  buildUpdateCommand,
  isCliSetupProvider,
} from '@/modules/providers/services/cli-setup.service.js';
import { ensureUserCliDirsOnPath, userCliDirs } from '@/shared/user-cli-dirs.js';

test('install commands use the official per-user installers and sign in afterwards', () => {
  const macClaude = buildInstallCommand('claude', 'darwin');
  assert.match(macClaude, /curl -fsSL https:\/\/claude\.ai\/install\.sh \| bash \|\| exit 1/);
  assert.ok(macClaude.includes(CLI_SETUP_SIGN_IN_MARKER));
  assert.ok(macClaude.endsWith('claude --dangerously-skip-permissions /login'));
  assert.doesNotMatch(macClaude, /\bsudo\b|\bbrew\b/);

  const macAgy = buildInstallCommand('gemini', 'darwin');
  assert.match(macAgy, /https:\/\/antigravity\.google\/cli\/install\.sh/);
  assert.ok(macAgy.endsWith('; agy'));

  const winClaude = buildInstallCommand('claude', 'win32');
  assert.match(winClaude, /Invoke-WebRequest -UseBasicParsing -Uri https:\/\/claude\.ai\/install\.ps1 -OutFile \$naruSetup/);
  assert.match(winClaude, /-ExecutionPolicy Bypass -File \$naruSetup/);
  assert.doesNotMatch(winClaude, /\biex\b|Invoke-Expression/, 'no download-and-run in memory: antivirus blocks it');
  assert.match(winClaude, /\$env:USERPROFILE \+ '\\\.local\\bin'/);
  assert.doesNotMatch(winClaude, /"/, 'no double quotes: the pty would have to escape them for powershell -Command');
  assert.doesNotMatch(winClaude, /\bwinget\b/);

  const winAgy = buildInstallCommand('gemini', 'win32');
  assert.match(winAgy, /antigravity\.google\/cli\/install\.ps1/);
  assert.match(winAgy, /\$env:LOCALAPPDATA \+ '\\agy\\bin'/);
  assert.doesNotMatch(winAgy, /"/);
});

test('the install commands for Claude and Antigravity differ from their first characters on', () => {
  // The terminal keys a running command by its text; they must never share a window.
  assert.notEqual(buildInstallCommand('claude', 'darwin'), buildInstallCommand('gemini', 'darwin'));
});

test('update commands run the CLI’s own update', () => {
  assert.equal(buildUpdateCommand('claude', 'darwin'), 'export PATH="$PATH:$HOME/.local/bin"; claude update');
  assert.match(buildUpdateCommand('gemini', 'win32'), /agy update$/);
});

test('only Claude and Antigravity are installed by naru (Codex comes with naru)', () => {
  assert.equal(isCliSetupProvider('claude'), true);
  assert.equal(isCliSetupProvider('gemini'), true);
  assert.equal(isCliSetupProvider('codex'), false);
  assert.equal(isCliSetupProvider('opencode'), false);
});

test('ensureUserCliDirsOnPath appends only existing folders PATH lacks', () => {
  const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin' };
  const added = ensureUserCliDirsOnPath({ platform: 'darwin', env, home: '/Users/a', existsSync: () => true });
  assert.deepEqual(added, ['/Users/a/.local/bin']);
  assert.equal(env.PATH, '/usr/bin:/bin:/Users/a/.local/bin');
  assert.deepEqual(ensureUserCliDirsOnPath({ platform: 'darwin', env, home: '/Users/a', existsSync: () => true }), []);

  const missing: NodeJS.ProcessEnv = { PATH: '/usr/bin' };
  assert.deepEqual(ensureUserCliDirsOnPath({ platform: 'darwin', env: missing, home: '/Users/a', existsSync: () => false }), []);
  assert.equal(missing.PATH, '/usr/bin');
});

test('ensureUserCliDirsOnPath on Windows keeps the Path key and ignores case', () => {
  const env: NodeJS.ProcessEnv = { Path: 'C:\\Windows;c:\\users\\a\\.local\\bin', LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' };
  const added = ensureUserCliDirsOnPath({ platform: 'win32', env, home: 'C:\\Users\\a', existsSync: () => true });
  assert.deepEqual(added, ['C:\\Users\\a\\AppData\\Local\\agy\\bin']);
  assert.equal(env.Path, 'C:\\Windows;c:\\users\\a\\.local\\bin;C:\\Users\\a\\AppData\\Local\\agy\\bin');
  assert.equal(env.PATH, undefined);
  assert.deepEqual(userCliDirs('win32', {}, 'C:\\Users\\b'), ['C:\\Users\\b\\.local\\bin', 'C:\\Users\\b\\AppData\\Local\\agy\\bin']);
});
