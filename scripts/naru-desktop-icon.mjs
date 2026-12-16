#!/usr/bin/env node
// Replaces the icon of the *installed* naru desktop app in place, so a brand
// change reaches the dock/taskbar without rebuilding and reinstalling the app.
//
//   node scripts/naru-desktop-icon.mjs [--app <path>] [--dry-run]
//
// macOS: swaps Contents/Resources/icon.icns and re-seals the ad-hoc signature.
// Windows: rewrites the icon resources of naru.exe with rcedit (electron-builder
// leaves a copy in its cache), which needs the app closed — the exe is locked
// while it runs. Run it, then sign out/in or restart Explorer to drop the old
// icon from the shell cache.
//
// ⚠ On a computer running Bitdefender this can cost you the app: an Electron
// binary rewritten in place is a textbook AV heuristic, and on one Windows PC (2026-10-27)
// Bitdefender quarantined naru.exe mid-write and then blocked every attempt to
// put any file back at that exact path, installer included. So it patches a
// copy in TEMP first and only installs the copy once the size checks out, and
// on such a computer the right move is to rebuild the installer there
// (`npm run desktop:naru:dist:win`), which bakes the icon in at build time.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const assetsDir = path.join(rootDir, 'apps', 'web', 'electron', 'assets');

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const appArg = args.includes('--app') ? args[args.indexOf('--app') + 1] : null;

const exists = async (target) => {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
};

const firstExisting = async (candidates) => {
  for (const candidate of candidates) {
    if (await exists(candidate)) return candidate;
  }
  return null;
};

async function patchMac() {
  const app = appArg ?? await firstExisting([
    '/Applications/naru.app',
    path.join(os.homedir(), 'Applications', 'naru.app'),
  ]);
  if (!app) throw new Error('naru.app not found (pass --app <path>)');

  const target = path.join(app, 'Contents', 'Resources', 'icon.icns');
  const source = path.join(assetsDir, 'logo-macos.icns');
  console.log(`icon  ${source}\napp   ${app}`);
  if (dryRun) return;

  await fs.copyFile(source, target);
  // The app is ad-hoc signed; replacing a resource breaks the seal, so re-sign.
  await run('codesign', ['--force', '--sign', '-', app]);
  await fs.utimes(app, new Date(), new Date());
  const lsregister = '/System/Library/Frameworks/CoreServices.framework/Versions/A/Frameworks/LaunchServices.framework/Versions/A/Support/lsregister';
  await run(lsregister, ['-f', app]).catch(() => null);
  await run('killall', ['Dock']).catch(() => null);
  console.log('done — the Dock was restarted so it picks the new icon up');
}

async function patchWindows() {
  const localAppData = process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local');
  const app = appArg ?? await firstExisting([
    path.join(localAppData, 'Programs', 'naru', 'naru.exe'),
    path.join(process.env['ProgramFiles'] ?? 'C:\\Program Files', 'naru', 'naru.exe'),
  ]);
  if (!app) throw new Error('naru.exe not found (pass --app <path>)');

  const cache = path.join(localAppData, 'electron-builder', 'Cache', 'winCodeSign');
  const versions = await fs.readdir(cache).catch(() => []);
  const rcedit = await firstExisting(versions.map((v) => path.join(cache, v, 'rcedit-x64.exe')));
  if (!rcedit) throw new Error(`rcedit not found under ${cache} — build the app once on this computer, or pass it by hand`);

  const icon = path.join(assetsDir, 'logo-windows.ico');
  console.log(`icon   ${icon}\napp    ${app}\nrcedit ${rcedit}`);
  if (dryRun) return;

  const running = await run('powershell', ['-NoProfile', '-Command', "(Get-Process naru -ErrorAction SilentlyContinue | Measure-Object).Count"]).catch(() => ({ stdout: '0' }));
  if (Number(running.stdout.trim()) > 0) {
    throw new Error('naru.exe is running — close the desktop app first, the exe is locked while it runs');
  }

  // Patch a copy: a rewrite in place leaves a truncated exe if anything (an AV
  // minifilter, say) interrupts it, and then the app is gone.
  const staged = path.join(os.tmpdir(), 'naru-icon-patch.exe');
  await fs.copyFile(app, staged);
  await run(rcedit, [staged, '--set-icon', icon]);
  const before = (await fs.stat(app)).size;
  const after = (await fs.stat(staged)).size;
  if (after < before * 0.9) throw new Error(`patched exe looks truncated (${after} of ${before} bytes) — leaving the app alone`);
  await fs.copyFile(staged, app);
  await fs.rm(staged, { force: true });
  // Drops the stale icon out of the shell's cache.
  await refreshWindowsShell(app);
  console.log('done — the desktop and Start menu shortcuts point at the exe, so they follow it');
}

/**
 * The shortcuts point at the exe and inherit its icon, but the shell caches the
 * old one per size. Re-saving each .lnk, clearing iconcache*.db and restarting
 * Explorer is what actually makes the desktop and Start menu catch up.
 */
async function refreshWindowsShell(exe) {
  const script = [
    '$sh = New-Object -ComObject WScript.Shell',
    `$exe = '${exe}'`,
    "$dirs = @([Environment]::GetFolderPath('Desktop'), (Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs'), (Join-Path $env:APPDATA 'Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar'))",
    "foreach ($d in $dirs) { if (-not (Test-Path $d)) { continue }",
    "  Get-ChildItem $d -Filter '*.lnk' -Recurse -ErrorAction SilentlyContinue | Where-Object { $_.Name -like '*naru*' } | ForEach-Object {",
    "    $s = $sh.CreateShortcut($_.FullName); $s.IconLocation = \"$exe,0\"; $s.Save() } }",
    "Start-Process -FilePath 'ie4uinit.exe' -ArgumentList '-show' -WindowStyle Hidden -ErrorAction SilentlyContinue",
    'Stop-Process -Name explorer -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 2',
    "Get-ChildItem (Join-Path $env:LOCALAPPDATA 'Microsoft\\Windows\\Explorer') -Filter 'iconcache*.db' -Force -ErrorAction SilentlyContinue | ForEach-Object { Remove-Item $_.FullName -Force -ErrorAction SilentlyContinue }",
    'Start-Sleep -Seconds 1',
    'if (-not (Get-Process explorer -ErrorAction SilentlyContinue)) { Start-Process explorer.exe }',
  ].join('\n');
  await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', script]).catch((error) => {
    console.log(`shortcut refresh failed (${error.message}) — sign out and back in instead`);
  });
}

if (process.platform === 'darwin') await patchMac();
else if (process.platform === 'win32') await patchWindows();
else throw new Error(`unsupported platform: ${process.platform}`);
