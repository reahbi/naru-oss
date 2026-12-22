import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { buildWindowsHeadlessPsCommand as buildServiceHeadlessPs } from '@/modules/naru-update/naru-update.service.js';
import { resolveCodexSpawnSpec } from '@/modules/providers/list/codex/codex-app-server.run.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '..', '..', '..');
const repoRoot = path.resolve(webRoot, '..', '..');

const POSIX_ONLY_COMMANDS = [
  '/usr/bin/security',
  'launchctl',
  'systemctl',
  'ditto',
  'open',
  'ps',
  'lsof',
  '/bin/bash',
  '/bin/sh',
  'pkill',
];

// Intentional visible GUI launches on Windows (not console popups).
const INTENTIONAL_VISIBLE_GUI_ALLOWLIST = new Set([
  'apps/web/server/modules/side-view/computer-screen.setup.ts',
]);

function walkSourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', 'dist-server', '.git', 'tests'].includes(entry.name)) continue;
    if (/\.test\.(ts|js|mjs|cjs)$/.test(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkSourceFiles(full, acc);
    else if (/\.(ts|js|mjs|cjs)$/.test(entry.name)) acc.push(full);
  }
  return acc;
}

test('windows-hide: detached updater launches Windows commands through Start-Process conhost --headless', async () => {
  const serviceCmd = buildServiceHeadlessPs(
    'C:\\Program Files\\nodejs\\node.exe',
    ['scripts\\naru-update.mjs', '--ref', 'origin/main'],
    'C:\\Users\\demo\\naru',
    'C:\\Windows',
  );
  assert.match(serviceCmd, /Start-Process -FilePath 'C:\\Windows\\System32\\conhost\.exe'/);
  assert.match(serviceCmd, /-ArgumentList '--headless "C:\\Program Files\\nodejs\\node\.exe" "scripts\\naru-update\.mjs" "--ref" "origin\/main"'/);
  assert.match(serviceCmd, /-WorkingDirectory 'C:\\Users\\demo\\naru'/);
  assert.match(serviceCmd, /-WindowStyle Hidden -PassThru\)\.Id$/);

  /* eslint-disable @typescript-eslint/no-explicit-any */
  const updater: any = await import(pathToFileURL(path.join(repoRoot, 'scripts', 'naru-update.mjs')).href);
  const updaterCmd = updater.buildWindowsHeadlessPsCommand('C:\\node\\node.exe', ['a.mjs'], 'D:\\repo', 'D:\\Windows');
  assert.match(updaterCmd, /Start-Process -FilePath 'D:\\Windows\\System32\\conhost\.exe'/);
  assert.match(updaterCmd, /-WorkingDirectory 'D:\\repo'/);
  assert.match(updaterCmd, /-WindowStyle Hidden -PassThru\)\.Id$/);

  const release: any = await import(pathToFileURL(path.join(repoRoot, 'scripts', 'naru-release.mjs')).href);
  const releaseCmd = release.buildWindowsHeadlessPsCommand('C:\\Program Files\\nodejs\\node.exe', ['scripts\\naru-release.mjs', 'update'], 'C:\\naru', 'C:\\Windows');
  assert.match(releaseCmd, /Start-Process -FilePath 'C:\\Windows\\System32\\conhost\.exe'/);
  assert.match(releaseCmd, /-ArgumentList '--headless "C:\\Program Files\\nodejs\\node\.exe" "scripts\\naru-release\.mjs" "update"'/);
  assert.match(releaseCmd, /-WindowStyle Hidden -PassThru\)\.Id$/);
});

test('windows-hide: updater single-instance lock ignores its own conhost wrapper ppid and runId', async () => {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const updater: any = await import(pathToFileURL(path.join(repoRoot, 'scripts', 'naru-update.mjs')).href);
  const release: any = await import(pathToFileURL(path.join(repoRoot, 'scripts', 'naru-release.mjs')).href);
  const alwaysAlive = () => true;

  for (const check of [updater.isOtherUpdateRunning, release.isOtherReleaseUpdateRunning]) {
    // Own conhost.exe wrapper PID (ppid) must NOT look like another running update.
    assert.equal(check({ state: 'running', step: 'start', pid: 25780 }, { pid: 16228, ppid: 25780, isAlive: alwaysAlive }), false);
    // Matching runId placeholder must NOT look like another running update even if PID differs.
    assert.equal(check({ state: 'running', step: 'start', pid: 99999, runId: 'run-abc' }, { pid: 16228, ppid: 1, runId: 'run-abc', isAlive: alwaysAlive }), false);
    // Parent updater handing over (--resume / finish) must NOT look like another running update.
    assert.equal(check({ state: 'running', pid: 4444 }, { pid: 16228, ppid: 1, parentPid: 4444, isAlive: alwaysAlive }), false);
    // An unrelated live PID with a different runId MUST still block concurrent updates.
    assert.equal(check({ state: 'running', pid: 8888, runId: 'run-other' }, { pid: 16228, ppid: 25780, runId: 'run-abc', isAlive: alwaysAlive }), true);
    // A dead unrelated PID does not block.
    assert.equal(check({ state: 'running', pid: 8888 }, { pid: 16228, ppid: 25780, isAlive: () => false }), false);
  }
  assert.equal(release.isOtherReleaseUpdateRunning({ state: 'restarting', pid: 8888 }, { pid: 16228, ppid: 25780, isAlive: alwaysAlive }), true);
});

test('windows-hide: updater invokes npm-cli.js directly via node on Windows to avoid cmd.exe', async () => {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const updater: any = await import(pathToFileURL(path.join(repoRoot, 'scripts', 'naru-update.mjs')).href);
  const direct = updater.resolveNpmInvocation('C:\\Program Files\\nodejs\\node.exe', ['run', 'build:client'], {
    platform: 'win32',
    existsSync: (p: string) => p.endsWith('npm-cli.js'),
  });
  assert.equal(direct.command, 'C:\\Program Files\\nodejs\\node.exe');
  assert.equal(direct.shell, false);
  assert.equal(direct.args[0].endsWith(path.join('node_modules', 'npm', 'bin', 'npm-cli.js')), true);
  assert.deepEqual(direct.args.slice(1), ['run', 'build:client']);

  const fallback = updater.resolveNpmInvocation('C:\\Program Files\\nodejs\\node.exe', ['ci'], {
    platform: 'win32',
    existsSync: () => false,
  });
  assert.equal(fallback.shell, true);
  assert.match(fallback.command, /npm\.cmd"$/);
});

test('windows-hide: Codex resolves native binary directly on Windows and current host', () => {
  const winSpec = resolveCodexSpawnSpec(['app-server'], { PATH: 'C:\\Windows', OSC7577_TOKEN: 'drop-me', CODEX_MANAGED_BY_BUN: '1' }, {
    platform: 'win32',
    arch: 'x64',
    launcherPath: 'C:\\naru\\node_modules\\@openai\\codex\\bin\\codex.js',
    resolvePackageJson: () => 'C:\\naru\\node_modules\\@openai\\codex-win32-x64\\package.json',
    existsSync: (target) => target === 'C:\\naru\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe',
  });
  assert.equal(winSpec.command, 'C:\\naru\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe');
  assert.deepEqual(winSpec.args, ['app-server']);
  assert.equal(winSpec.env.CODEX_MANAGED_BY_NPM, '1');
  assert.equal(winSpec.env.CODEX_MANAGED_BY_BUN, undefined);
  assert.equal(winSpec.env.OSC7577_TOKEN, undefined);
  assert.equal(winSpec.env.CODEX_MANAGED_PACKAGE_ROOT, 'C:\\naru\\node_modules\\@openai\\codex');

  const fallback = resolveCodexSpawnSpec(['app-server'], { PATH: 'C:\\Windows' }, {
    platform: 'win32',
    arch: 'x64',
    launcherPath: 'C:\\naru\\node_modules\\@openai\\codex\\bin\\codex.js',
    existsSync: () => false,
  });
  assert.equal(fallback.command, process.execPath);
  assert.deepEqual(fallback.args, ['C:\\naru\\node_modules\\@openai\\codex\\bin\\codex.js', 'app-server']);

  // Live check on this host: bundled @openai/codex resolves straight to the native binary and runs.
  const hostSpec = resolveCodexSpawnSpec(['--version']);
  assert.notEqual(hostSpec.command, process.execPath, 'bundled Codex should resolve to the native binary rather than codex.js');
  const versionOut = execFileSync(hostSpec.command, hostSpec.args, { env: hostSpec.env, encoding: 'utf8', windowsHide: true }).trim();
  assert.match(versionOut, /codex/i);
});

test('windows-hide: every non-POSIX child_process spawn in server modules sets windowsHide: true', () => {
  const files = walkSourceFiles(path.join(webRoot, 'server'));
  const violations: string[] = [];

  for (const file of files) {
    const rel = path.relative(repoRoot, file).replace(/\\/g, '/');
    if (INTENTIONAL_VISIBLE_GUI_ALLOWLIST.has(rel)) continue;
    const text = fs.readFileSync(file, 'utf8');
    if (!/child_process|cross-spawn/.test(text)) continue;
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^\s*(import |export |\/\/|\*)/.test(line)) continue;
      if (!/\b(?:spawn|spawnSync|execFile|execFileSync|execSync|crossSpawn|nodeSpawn)\s*\(/.test(line)) continue;
      if (/\bfunction\s+(?:spawn|exec)/.test(line) || /\.\s*exec\s*\(/.test(line) || /promisify\(/.test(line) || /typeof\s+/.test(line)) continue;
      // Forwarded thin wrapper (callers pass options including windowsHide).
      if (/nodeSpawn\(command,\s*args,\s*options\)/.test(line)) continue;
      const ctx = lines.slice(i, Math.min(lines.length, i + 12)).join(' ');
      if (POSIX_ONLY_COMMANDS.some((cmd) => ctx.includes(`'${cmd}'`) || ctx.includes(`"${cmd}"`))) continue;
      if (!/windowsHide\s*:\s*true/.test(ctx)) {
        violations.push(`${rel}:${i + 1}: ${line.trim()}`);
      }
    }
  }

  assert.deepEqual(violations, [], `Missing windowsHide: true in:\n${violations.join('\n')}`);
});
