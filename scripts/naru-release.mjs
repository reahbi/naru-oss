#!/usr/bin/env node
// naru release installs: install, update, migrate from a git clone, and the background service
// (docs/specs/update-release.md). Nothing here runs git, npm or a build on the user's computer:
// a release is a prebuilt, signed bundle that is unpacked next to the running one and switched to.
//
//   node scripts/naru-release.mjs install [--root R] [--feed F | --bundle-dir D] [--port 3001]
//        [--label com.claude.naru] [--task naru] [--unit naru] [--no-service] [--no-desktop]
//        [--desktop-dir DIR] [--env-from FILE]
//   node scripts/naru-release.mjs update [--root R] [--asset-file F --manifest-file M --sig-file S] [--force]
//   node scripts/naru-release.mjs migrate --repo <git clone> [--feed F]
//   node scripts/naru-release.mjs service install|uninstall|restart|status [--root R]
//   node scripts/naru-release.mjs status [--root R]
//
// `update` downloads and unpacks the new version, then hands over to the NEW version's own copy of
// this script (`finish`), so a bug in an old updater never blocks the next update. `finish` waits
// until no turn is running, backs up the database, switches `current`, restarts the service and
// checks that the new version answers; if it does not within 3 minutes, it switches back.
// Progress goes to ~/.cloudcli/naru-update.json (Settings > Update reads it) and naru-update.log.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  DEFAULT_FEED, compareVersions, defaultRoot, download, extract, feedUrl, isWindows, layout, loadManifest,
  nodeIn, parseEnv, platformKey, readJson, readText, releaseOf, sha256File, verifyManifest, writeAtomic,
} from './naru-release-lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const thisRepo = path.resolve(here, '..');
const args = process.argv.slice(2);
const command = args[0];
const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const flag = (name) => args.includes(name);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

// ── progress (same file the git updater writes) ────────────────────────────

const dataDir = process.env.NARU_UPDATE_DATA_DIR || path.join(os.homedir(), '.cloudcli');
const stateFile = path.join(dataDir, 'naru-update.json');
const logFile = path.join(dataDir, 'naru-update.log');
let state = null;
const save = (patch = {}) => {
  state = { ...(state ?? {}), ...patch };
  fs.mkdirSync(dataDir, { recursive: true });
  writeAtomic(stateFile, JSON.stringify(state, null, 2));
};
const log = (line) => {
  const stamped = `${new Date().toISOString().slice(0, 19).replace('T', ' ')} ${line}`;
  try { fs.mkdirSync(dataDir, { recursive: true }); fs.appendFileSync(logFile, `${stamped}\n`); } catch { /* best effort */ }
  console.log(stamped);
  if (state) save({ log: [...(state.log ?? []), stamped].slice(-30) });
};
/** Ends the run as failed with a code the screen turns into words (naru.update.errors.<code>). */
const fail = (code, message) => {
  log(`failed (${code}): ${message}`);
  if (state) save({ state: 'failed', errorCode: code, error: message, finishedAt: new Date().toISOString() });
  process.exit(1);
};

// ── install folder ─────────────────────────────────────────────────────────

const rootArg = () => path.resolve(opt('--root', process.env.NARU_RELEASE_ROOT || releaseOf(thisRepo)?.root || defaultRoot()));

/** How this install runs; written at install time. */
function installConfig(root) {
  const saved = readJson(layout(root).installFile) ?? {};
  return {
    feed: process.env.NARU_RELEASE_FEED || saved.feed || DEFAULT_FEED,
    label: saved.label || DEFAULT_LABEL,
    task: saved.task || DEFAULT_TASK,
    unit: saved.unit || DEFAULT_UNIT,
    port: Number(saved.port || 3001),
    home: saved.home || os.homedir(),
    service: saved.service || 'none',
    desktopApp: saved.desktopApp || null,
    pathDirs: saved.pathDirs || [],
    ...saved,
  };
}

// The service's name per OS. Tests on a computer that also runs a real naru set other names.
const DEFAULT_LABEL = process.env.NARU_SERVICE_LABEL || 'com.claude.naru';
const DEFAULT_TASK = process.env.NARU_SERVICE_TASK || 'naru';
const DEFAULT_UNIT = process.env.NARU_SYSTEMD_UNIT || 'naru';

const portOf = (root) => Number(parseEnv(readText(layout(root).envFile)).SERVER_PORT || installConfig(root).port || 3001);
const logsDir = (root) => path.join(root, 'logs');

// ── service: launchd (macOS), Task Scheduler (Windows), systemd --user (Linux), or none ──

function whichDir(name) {
  try {
    const out = execFileSync(isWindows ? 'where' : 'which', [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim().split(/\r?\n/)[0];
    return out ? path.dirname(out) : null;
  } catch { return null; }
}

/** Folders of the AI CLIs, so a service started without a login shell still finds them. */
const aiDirs = () => [...new Set(['claude', 'codex', 'agy', 'gemini'].map(whichDir).filter(Boolean))];

const sh = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`;

function writeUnixRunScript(root, config) {
  const file = path.join(root, 'run-server.sh');
  const extra = config.pathDirs.length ? `${config.pathDirs.map((dir) => dir.replace(/"/g, '\\"')).join(':')}:` : '';
  fs.writeFileSync(file, `#!/bin/bash
# Generated by scripts/naru-release.mjs. Starts the naru version named in "current".
ROOT=${sh(root)}
export HOME=${sh(config.home)}
export HOST=127.0.0.1
export NARU_ENV_FILE="$ROOT/naru.env"
export NARU_RELEASE_ROOT="$ROOT"
export NARU_SUPERVISOR=${sh(config.service === 'none' ? 'none' : config.service)}
export NARU_SERVICE_LABEL=${sh(config.label)}
export NARU_SYSTEMD_UNIT=${sh(config.unit)}
export PATH="${extra}$HOME/.local/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
V="$(head -n1 "$ROOT/current" | tr -d '[:space:]')"
cd "$ROOT/versions/$V/apps/web" || exit 1
"$ROOT/versions/$V/node/bin/node" dist-server/server/index.js &
child=$!
trap 'kill -TERM "$child" 2>/dev/null; wait "$child"; exit 0' TERM INT
wait "$child"
`, { mode: 0o700 });
  return file;
}

function writeWindowsLoop(root, config) {
  const file = path.join(root, 'run-server.ps1');
  const q = (value) => `'${String(value).replace(/'/g, "''")}'`;
  const extra = config.pathDirs.length ? `${config.pathDirs.join(';')};` : '';
  fs.writeFileSync(file, `# Generated by scripts\\naru-release.mjs. Starts the naru version named in "current" and restarts it when it exits.
$root = ${q(root)}
$env:USERPROFILE = ${q(config.home)}
$env:HOME = ${q(config.home)}
$env:HOST = '127.0.0.1'
$env:NARU_ENV_FILE = Join-Path $root 'naru.env'
$env:NARU_RELEASE_ROOT = $root
$env:NARU_SUPERVISOR = 'windows-task'
$env:NARU_SERVICE_TASK = ${q(config.task)}
$env:Path = ${q(extra)} + $env:Path
$logs = Join-Path $root 'logs'
New-Item -ItemType Directory -Force -Path $logs | Out-Null
$pause = Join-Path $root 'update.pause'
while ($true) {
  while ((Test-Path $pause) -and ((Get-Date) - (Get-Item $pause).LastWriteTime).TotalMinutes -lt 15) { Start-Sleep -Seconds 2 }
  $v = (Get-Content (Join-Path $root 'current') -TotalCount 1).Trim()
  $dir = Join-Path $root "versions\\$v"
  Set-Location (Join-Path $dir 'apps\\web')
  Add-Content -Path (Join-Path $logs 'supervisor.log') -Value "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') starting naru $v"
  & (Join-Path $dir 'node\\node.exe') 'dist-server\\server\\index.js' *>> (Join-Path $logs 'server.log')
  Add-Content -Path (Join-Path $logs 'supervisor.log') -Value "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') naru exited ($LASTEXITCODE); restarting in 5s"
  Start-Sleep -Seconds 5
}
`, 'utf8');
  return file;
}

const powershell = (script) => spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '-'], { input: `${script}\n`, encoding: 'utf8', windowsHide: true });

/** Which kind of service this computer can use. */
function serviceKind() {
  if (process.platform === 'darwin') return 'launchd';
  if (isWindows) return 'task';
  const user = spawnSync('systemctl', ['--user', 'show-environment'], { stdio: 'ignore' });
  return user.status === 0 ? 'systemd' : 'none';
}

const plistPath = (config) => path.join(config.home, 'Library', 'LaunchAgents', `${config.label}.plist`);
const unitPath = (config) => path.join(config.home, '.config', 'systemd', 'user', `${config.unit}.service`);

function serviceInstall(root) {
  const config = installConfig(root);
  fs.mkdirSync(logsDir(root), { recursive: true });
  if (config.service === 'launchd') {
    const run = writeUnixRunScript(root, config);
    const plist = plistPath(config);
    fs.mkdirSync(path.dirname(plist), { recursive: true });
    fs.writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${config.label}</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>${run}</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>${path.join(logsDir(root), 'out.log')}</string>
  <key>StandardErrorPath</key><string>${path.join(logsDir(root), 'err.log')}</string>
</dict>
</plist>
`);
    const domain = `gui/${process.getuid()}`;
    spawnSync('launchctl', ['bootout', `${domain}/${config.label}`], { stdio: 'ignore' });
    const boot = spawnSync('launchctl', ['bootstrap', domain, plist], { encoding: 'utf8' });
    if (boot.status !== 0) throw new Error(`launchctl bootstrap: ${(boot.stderr || '').trim()}`);
    return;
  }
  if (config.service === 'task') {
    const loop = writeWindowsLoop(root, config);
    const result = powershell(`
$ErrorActionPreference = 'Stop'
$name = '${config.task.replace(/'/g, "''")}'
Stop-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
$action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument '--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${loop.replace(/'/g, "''")}"'
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $name
`);
    if (result.status !== 0) throw new Error(`scheduled task: ${(result.stderr || result.stdout || '').trim().split(/\r?\n/).slice(-2).join(' | ')}`);
    return;
  }
  if (config.service === 'systemd') {
    const run = writeUnixRunScript(root, config);
    const unit = unitPath(config);
    fs.mkdirSync(path.dirname(unit), { recursive: true });
    fs.writeFileSync(unit, `[Unit]\nDescription=naru server\n\n[Service]\nExecStart=/bin/bash ${run}\nRestart=always\nRestartSec=5\n\n[Install]\nWantedBy=default.target\n`);
    spawnSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' });
    const enable = spawnSync('systemctl', ['--user', 'enable', config.unit], { encoding: 'utf8' });
    if (enable.status !== 0) throw new Error(`systemctl --user enable: ${(enable.stderr || '').trim()}`);
    // restart, not start: a unit of the same name that ran the git install is replaced now.
    const restart = spawnSync('systemctl', ['--user', 'restart', config.unit], { encoding: 'utf8' });
    if (restart.status !== 0) throw new Error(`systemctl --user restart: ${(restart.stderr || '').trim()}`);
    return;
  }
  // No service manager: start the server detached; updates restart it the same way.
  startDetached(root);
}

const psSingleQuote = (value) => `'${String(value).replace(/'/g, "''")}'`;
const winArgQuote = (value) => `"${String(value).replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;

export function buildWindowsHeadlessPsCommand(
  command,
  args,
  cwd,
  systemRoot = process.env.SystemRoot || 'C:\\Windows',
) {
  const conhost = path.win32.join(systemRoot, 'System32', 'conhost.exe');
  const argString = ['--headless', winArgQuote(command), ...args.map(winArgQuote)].join(' ');
  const cwdPart = cwd ? ` -WorkingDirectory ${psSingleQuote(cwd)}` : '';
  return `(Start-Process -FilePath ${psSingleQuote(conhost)} -ArgumentList ${psSingleQuote(argString)}${cwdPart} -WindowStyle Hidden -PassThru).Id`;
}

function spawnHiddenDetached(command, args, options = {}) {
  if (isWindows) {
    const cwd = typeof options.cwd === 'string' ? options.cwd : undefined;
    const psCommand = buildWindowsHeadlessPsCommand(command, args, cwd);
    try {
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '-'], {
        cwd,
        env: options.env ?? process.env,
        input: `${psCommand}\n`,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 15_000,
      }).trim();
      const pid = Number(out.split(/\r?\n/).pop());
      if (Number.isInteger(pid) && pid > 0) return pid;
    } catch { /* fallback below */ }
  }
  const child = spawn(command, args, { ...options, detached: true, windowsHide: true });
  child.unref();
  return child.pid;
}

export function isOtherReleaseUpdateRunning(
  previous,
  {
    pid = process.pid,
    ppid = process.ppid,
    parentPid = Number(process.env.NARU_UPDATE_PARENT),
    runId = process.env.NARU_UPDATE_RUN_ID,
    isAlive = alive,
  } = {},
) {
  if (!previous || (previous.state !== 'running' && previous.state !== 'restarting') || !previous.pid) return false;
  if (previous.pid === pid) return false;
  if (ppid && previous.pid === ppid) return false;
  if (Number.isInteger(parentPid) && parentPid > 0 && previous.pid === parentPid) return false;
  if (runId && previous.runId === runId) return false;
  return Boolean(isAlive(previous.pid));
}

function startDetached(root) {
  const config = installConfig(root);
  if (isWindows) {
    const loop = writeWindowsLoop(root, config);
    spawnHiddenDetached('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', loop], { stdio: 'ignore' });
  } else {
    const out = fs.openSync(path.join(logsDir(root), 'server.log'), 'a');
    const run = writeUnixRunScript(root, config);
    spawn('/bin/bash', [run], { detached: true, stdio: ['ignore', out, out] }).unref();
  }
}

function serviceUninstall(root) {
  const config = installConfig(root);
  if (config.service === 'launchd') {
    spawnSync('launchctl', ['bootout', `gui/${process.getuid()}/${config.label}`], { stdio: 'ignore' });
    fs.rmSync(plistPath(config), { force: true });
  } else if (config.service === 'task') {
    powershell(`Stop-ScheduledTask -TaskName '${config.task}' -ErrorAction SilentlyContinue; Unregister-ScheduledTask -TaskName '${config.task}' -Confirm:$false -ErrorAction SilentlyContinue`);
  } else if (config.service === 'systemd') {
    spawnSync('systemctl', ['--user', 'disable', '--now', config.unit], { stdio: 'ignore' });
    fs.rmSync(unitPath(config), { force: true });
  }
  stopServerProcess(root);
}

/** The pid listening on this install's port (the server), if any. */
function serverPid(root) {
  const port = portOf(root);
  try {
    if (isWindows) {
      const out = powershell(`(Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess`).stdout.trim();
      return Number(out) || null;
    }
    const out = execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split(/\s+/)[0];
    return Number(out) || null;
  } catch { return null; }
}

/** Stops the server and everything it started (Windows: the whole process tree). */
function stopServerProcess(root, pid = Number(process.env.NARU_SERVER_PID) || serverPid(root)) {
  if (!pid || !alive(pid)) return;
  if (isWindows) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  else { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } }
}

async function serviceRestart(root) {
  const config = installConfig(root);
  if (config.service === 'launchd') {
    const result = spawnSync('launchctl', ['kickstart', '-k', `gui/${process.getuid()}/${config.label}`], { encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`launchctl kickstart: ${(result.stderr || '').trim()}`);
  } else if (config.service === 'systemd') {
    const result = spawnSync('systemctl', ['--user', 'restart', '--no-block', config.unit], { encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`systemctl --user restart: ${(result.stderr || '').trim()}`);
  } else if (config.service === 'task') {
    // The task's loop starts the server again as soon as it exits; start the task in case it is not running.
    const pid = Number(process.env.NARU_SERVER_PID) || serverPid(root);
    stopServerProcess(root, pid);
    await waitGone(pid, 20_000);
    powershell(`Start-ScheduledTask -TaskName '${config.task}' -ErrorAction SilentlyContinue`);
  } else {
    const pid = Number(process.env.NARU_SERVER_PID) || serverPid(root);
    stopServerProcess(root, pid);
    await waitGone(pid, 20_000);
    startDetached(root);
  }
}

async function waitGone(pid, ms) {
  const until = Date.now() + ms;
  while (pid && alive(pid) && Date.now() < until) await sleep(250);
}

/** Waits until /health answers with `version` (any version when null). */
async function waitHealthy(root, version, seconds = 180) {
  const port = portOf(root);
  for (let i = 0; i < seconds; i += 1) {
    await sleep(1000);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) });
      if (response.ok) {
        const body = await response.json().catch(() => ({}));
        if (!version || body.version === version) return true;
      }
    } catch { /* starting */ }
  }
  return false;
}

/** Waits until no turn runs and nothing waits for approval (needs the token the server passes). */
async function waitForQuiet(root) {
  const token = process.env.NARU_UPDATE_TOKEN;
  if (!token) return;
  const port = portOf(root);
  const until = Date.now() + Number(process.env.NARU_UPDATE_WAIT_MIN || 24 * 60) * 60_000;
  let said = '';
  for (;;) {
    let status = null;
    let line;
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/computer/status?scope=local`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
      if (response.ok) status = await response.json().catch(() => null);
      if (!status) line = `waiting: cannot read the running turns (HTTP ${response.status})`;
    } catch {
      return; // the server is down: nothing is running
    }
    if (status && !status.runningSessions && !status.pendingApprovals) return;
    line ??= `waiting: ${status.runningSessions} running, ${status.pendingApprovals} waiting for approval`;
    if (Date.now() > until) fail('wait-timeout', 'a turn is still running or waiting after 24 h; press Update again');
    if (line !== said) log(line);
    said = line;
    save({ step: 'waiting' });
    await sleep(Number(process.env.NARU_UPDATE_WAIT_POLL_MS || 5000));
  }
}

// ── one version on disk ────────────────────────────────────────────────────

/** Fetches (or takes the hub's copy of) the manifest and this computer's bundle, and unpacks it next to the others. */
async function fetchAndUnpack(root, { manifestFile, sigFile, assetFile, onProgress } = {}) {
  const config = installConfig(root);
  let manifest;
  if (manifestFile) {
    manifest = verifyManifest(fs.readFileSync(manifestFile), fs.readFileSync(sigFile, 'utf8'));
  } else {
    ({ manifest } = await loadManifest(config.feed));
  }
  const key = platformKey();
  const asset = manifest.assets[key];
  if (!asset) throw Object.assign(new Error(`naru ${manifest.version} has no build for ${key}`), { code: 'no-build' });
  const dirs = layout(root);
  const archive = path.join(dirs.cache, asset.file);
  if (assetFile) {
    fs.mkdirSync(dirs.cache, { recursive: true });
    if ((await sha256File(assetFile)) !== asset.sha256) throw Object.assign(new Error('the file the hub sent does not match the release list'), { code: 'checksum' });
    fs.copyFileSync(assetFile, archive);
  } else {
    await download(feedUrl(config.feed, asset.file), archive, { sha256: asset.sha256, size: asset.size, onProgress });
  }
  const target = dirs.versionDir(manifest.version);
  if (readText(dirs.current) !== manifest.version) {
    const partial = `${target}.partial`;
    extract(archive, partial);
    const info = readJson(path.join(partial, 'release.json'));
    if (info?.version !== manifest.version || info?.platform !== key) {
      fs.rmSync(partial, { recursive: true, force: true });
      throw Object.assign(new Error(`the bundle is ${info?.version ?? '?'} for ${info?.platform ?? '?'}, not ${manifest.version} for ${key}`), { code: 'bad-bundle' });
    }
    fs.rmSync(target, { recursive: true, force: true });
    fs.renameSync(partial, target);
  }
  fs.rmSync(archive, { force: true }); // unpacked; the cache only holds what is being downloaded
  return { manifest, asset, versionDir: target };
}

/** Copies the database aside before a switch (SQLite's own backup, safe while the server writes). */
async function backupDatabase(root, versionDir, label) {
  const env = parseEnv(readText(layout(root).envFile));
  const db = env.DATABASE_PATH || path.join(installConfig(root).home, '.cloudcli', 'auth.db');
  if (!fs.existsSync(db)) return null;
  const dest = path.join(root, 'backups', `auth-${label}-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const Database = createRequire(path.join(versionDir, 'apps', 'web', 'package.json'))('better-sqlite3');
  const source = new Database(db, { readonly: true, fileMustExist: true });
  try { await source.backup(dest); } finally { source.close(); }
  // Keep the last five.
  const all = fs.readdirSync(path.dirname(dest)).filter((name) => name.startsWith('auth-')).sort();
  for (const old of all.slice(0, -5)) fs.rmSync(path.join(path.dirname(dest), old), { force: true });
  return dest;
}

/** Removes versions other than current and previous. */
function cleanupVersions(root) {
  const dirs = layout(root);
  const keep = new Set([readText(dirs.current), readText(dirs.previous)].filter(Boolean));
  for (const name of fs.existsSync(dirs.versions) ? fs.readdirSync(dirs.versions) : []) {
    if (!keep.has(name)) fs.rmSync(path.join(dirs.versions, name), { recursive: true, force: true });
  }
}

// ── desktop app ─────────────────────────────────────────────────────────────

/** Brings the recorded desktop app to the version's app.asar (same Electron) or reports that it needs the whole app. */
async function updateDesktop(root, versionDir) {
  const config = installConfig(root);
  if (!config.desktopApp || process.env.NARU_DESKTOP_UPDATE === '0') return { state: 'none' };
  const bundleAsar = path.join(versionDir, 'desktop', 'app.asar');
  if (!fs.existsSync(bundleAsar)) return { state: 'none' };
  try {
    const desktop = await import(pathToFileURL(path.join(versionDir, 'scripts', 'naru-desktop-update.mjs')).href);
    const app = desktop.findApp({ app: config.desktopApp });
    if (!app) return { state: 'none' };
    const info = readJson(path.join(versionDir, 'release.json'));
    const installed = await desktop.installedElectron(app.electronBinary);
    if (installed && info?.electron && installed !== info.electron) {
      log(`desktop: Electron ${installed} → ${info.electron}: the whole app is replaced`);
      await installDesktopApp(root, info.version, { replace: app });
      return { state: 'updated', wholeApp: true };
    }
    if ((await sha256File(app.asar)) === (await sha256File(bundleAsar))) return { state: 'same' };
    const next = `${app.asar}.new`;
    fs.copyFileSync(bundleAsar, next);
    const wasRunning = app.pids.length > 0;
    if (isWindows) await desktop.stopApp(app, log);
    await desktop.replaceFile(next, app.asar);
    if (wasRunning) {
      if (!isWindows) await desktop.stopApp(app, log);
      desktop.openApp(app, log);
    }
    log('desktop: app updated');
    return { state: 'updated', relaunched: wasRunning };
  } catch (error) {
    log(`desktop: failed: ${error.message}`);
    return { state: 'failed', error: error.message };
  }
}

/** Downloads the desktop app of a version and puts it in place (first install, or a new Electron). */
async function installDesktopApp(root, version, { dir = null, replace = null } = {}) {
  const config = installConfig(root);
  const { manifest } = await loadManifest(config.feed);
  const asset = manifest.desktop?.[platformKey()];
  if (!asset || manifest.version !== version) throw new Error(`no desktop app for ${platformKey()} in naru ${manifest.version}`);
  const file = await download(feedUrl(config.feed, asset.file), path.join(layout(root).cache, asset.file), { sha256: asset.sha256, size: asset.size });
  let appPath;
  try {
    if (process.platform === 'darwin') {
      const targetDir = replace ? path.dirname(replace.appPath) : dir || (canWrite('/Applications') ? '/Applications' : path.join(config.home, 'Applications'));
      appPath = path.join(targetDir, 'naru.app');
      const unpack = path.join(layout(root).cache, 'desktop-unpack');
      fs.rmSync(unpack, { recursive: true, force: true });
      fs.mkdirSync(unpack, { recursive: true });
      execFileSync('ditto', ['-x', '-k', file, unpack]);
      if (replace) {
        const desktop = await import(pathToFileURL(path.join(thisRepo, 'scripts', 'naru-desktop-update.mjs')).href);
        await desktop.stopApp(replace, log);
      }
      fs.mkdirSync(targetDir, { recursive: true });
      fs.rmSync(appPath, { recursive: true, force: true });
      execFileSync('ditto', [path.join(unpack, 'naru.app'), appPath]);
      fs.rmSync(unpack, { recursive: true, force: true });
    } else if (isWindows) {
      const installDir = replace ? replace.appPath : dir || path.join(process.env.LOCALAPPDATA || path.join(config.home, 'AppData', 'Local'), 'Programs', 'naru');
      if (replace) {
        const desktop = await import(pathToFileURL(path.join(thisRepo, 'scripts', 'naru-desktop-update.mjs')).href);
        await desktop.stopApp(replace, log);
      }
      const result = spawnSync(file, ['/S', `/D=${installDir}`], { windowsHide: true, timeout: 10 * 60_000 });
      if (result.status !== 0) throw new Error(`the desktop installer exited ${result.status}`);
      appPath = path.join(installDir, 'naru.exe');
    } else {
      return null;
    }
  } finally {
    fs.rmSync(file, { force: true });
  }
  const saved = readJson(layout(root).installFile) ?? {};
  writeAtomic(layout(root).installFile, JSON.stringify({ ...saved, desktopApp: appPath }, null, 2));
  return appPath;
}

const canWrite = (dir) => {
  try { fs.accessSync(dir, fs.constants.W_OK); return true; } catch { return false; }
};

// ── commands ───────────────────────────────────────────────────────────────

const currentRunId = () => process.env.NARU_UPDATE_RUN_ID || undefined;

function lockOrExit() {
  const previous = readJson(stateFile);
  if (isOtherReleaseUpdateRunning(previous, { runId: currentRunId() })) {
    console.error(`another update is running (pid ${previous.pid})`);
    process.exit(3);
  }
}

async function cmdUpdate() {
  const root = rootArg();
  const dirs = layout(root);
  const from = readText(dirs.current);
  if (!from) { console.error(`${root} is not a naru release install`); process.exit(2); }
  lockOrExit();
  const runId = currentRunId();
  save({ state: 'running', step: 'check', kind: 'release', pid: process.pid, ...(runId ? { runId } : {}), startedAt: new Date().toISOString(), from, to: null, error: null, errorCode: null, log: [], progress: null, desktop: undefined });
  log(`naru update on ${os.hostname()} (${platformKey()}), ${from}`);
  let fetched;
  try {
    if (!flag('--manifest-file')) {
      const { manifest } = await loadManifest(installConfig(root).feed);
      if (compareVersions(manifest.version, from) <= 0 && !flag('--force')) {
        log(`already at ${from} (latest ${manifest.version})`);
        save({ state: 'done', step: 'done', to: from, finishedAt: new Date().toISOString() });
        return;
      }
    }
    save({ step: 'download' });
    fetched = await fetchAndUnpack(root, {
      manifestFile: opt('--manifest-file'),
      sigFile: opt('--sig-file'),
      assetFile: opt('--asset-file'),
      onProgress: (done, total) => save({ progress: { done, total } }),
    });
  } catch (error) {
    fail(error.code || 'download', error.message);
  }
  const to = fetched.manifest.version;
  save({ to, progress: null });
  log(`unpacked naru ${to}`);
  if (to === from && !flag('--force')) {
    save({ state: 'done', step: 'done', finishedAt: new Date().toISOString() });
    return;
  }
  // Hand over to the new version's own updater for the switch.
  const nextNode = nodeIn(fetched.versionDir);
  const nextScript = path.join(fetched.versionDir, 'scripts', 'naru-release.mjs');
  log(`switching with the updater of ${to}`);
  const result = spawnSync(nextNode, [nextScript, 'finish', '--root', root, '--from', from, '--to', to], {
    stdio: process.stdout.isTTY ? 'inherit' : 'ignore', windowsHide: true,
    env: { ...process.env, NARU_UPDATE_PARENT: String(process.pid) },
  });
  process.exit(result.status ?? 1);
}

async function cmdFinish() {
  const root = rootArg();
  const dirs = layout(root);
  const from = opt('--from');
  const to = opt('--to');
  state = readJson(stateFile) ?? { log: [] };
  save({ state: 'running', pid: process.pid, from, to });
  await waitForQuiet(root);
  save({ step: 'backup' });
  try {
    const backup = await backupDatabase(root, dirs.versionDir(to), from);
    if (backup) log(`database copied to ${backup}`);
  } catch (error) {
    fail('backup', `could not copy the database before the switch: ${error.message}`);
  }
  await waitForQuiet(root); // again, in case a turn began during the backup
  writeAtomic(dirs.previous, `${from}\n`);
  writeAtomic(dirs.current, `${to}\n`);
  save({ state: 'restarting', step: 'restart' });
  log(`restart into ${to}`);
  try {
    await serviceRestart(root);
  } catch (error) {
    log(`restart: ${error.message}`);
  }
  if (!(await waitHealthy(root, to))) {
    log(`naru ${to} did not answer within 3 min: going back to ${from}`);
    writeAtomic(dirs.current, `${from}\n`);
    writeAtomic(dirs.previous, `${to}\n`);
    fs.writeFileSync(path.join(dirs.versionDir(to), '.failed'), new Date().toISOString());
    try { await serviceRestart(root); } catch (error) { log(`restart: ${error.message}`); }
    const back = await waitHealthy(root, from);
    fail('rolled-back', back
      ? `naru ${to} did not start, so naru ${from} is running again. Its log: ${path.join(logsDir(root))}`
      : `naru ${to} did not start and naru ${from} did not come back either. Its log: ${path.join(logsDir(root))}`);
  }
  log(`naru ${to} is running`);
  save({ step: 'desktop' });
  const desktop = await updateDesktop(root, dirs.versionDir(to));
  cleanupVersions(root);
  save({ state: 'done', step: 'done', desktop, finishedAt: new Date().toISOString() });
}

async function cmdInstall() {
  const root = rootArg();
  const dirs = layout(root);
  if (readText(dirs.current) && !flag('--reinstall')) {
    console.error(`naru is already installed in ${root} (naru ${readText(dirs.current)}). Use Settings > Update, or --reinstall.`);
    process.exit(2);
  }
  fs.mkdirSync(root, { recursive: true });
  const port = Number(opt('--port', '3001'));
  const service = flag('--no-service') ? 'none' : serviceKind();
  const config = {
    ...(readJson(dirs.installFile) ?? {}),
    feed: opt('--feed', process.env.NARU_RELEASE_FEED || DEFAULT_FEED),
    label: opt('--label', DEFAULT_LABEL),
    task: opt('--task', DEFAULT_TASK),
    unit: opt('--unit', DEFAULT_UNIT),
    port,
    home: os.homedir(),
    service,
    pathDirs: aiDirs(),
    created: new Date().toISOString(),
  };
  writeAtomic(dirs.installFile, JSON.stringify(config, null, 2));
  let version;
  const bundleDir = opt('--bundle-dir');
  if (bundleDir) {
    const info = readJson(path.join(bundleDir, 'release.json'));
    if (!info?.version || info.platform !== platformKey()) throw new Error(`${bundleDir} is not a naru bundle for ${platformKey()}`);
    version = info.version;
    // The installer checked the archive against an unsigned list; check that list's entry against the signed manifest.
    const archiveSha = opt('--archive-sha');
    if (archiveSha) {
      const { manifest } = await loadManifest(config.feed);
      const asset = manifest.assets[platformKey()];
      if (manifest.version !== version || asset?.sha256 !== archiveSha) {
        throw new Error(`the downloaded naru (${version}) is not the one the signed release list names (${manifest.version})`);
      }
      console.log(`naru ${version}: signature checked`);
    }
    fs.mkdirSync(dirs.versions, { recursive: true });
    fs.rmSync(dirs.versionDir(version), { recursive: true, force: true });
    try { fs.renameSync(bundleDir, dirs.versionDir(version)); } catch { fs.cpSync(bundleDir, dirs.versionDir(version), { recursive: true }); }
  } else {
    console.log(`downloading naru from ${config.feed}`);
    let lastPct = -1;
    const fetched = await fetchAndUnpack(root, {
      onProgress: (done, total) => {
        const pct = total ? Math.floor((done / total) * 100) : -1;
        if (pct !== lastPct && pct % 10 === 0) { lastPct = pct; console.log(`  ${pct}%`); }
      },
    });
    version = fetched.manifest.version;
  }
  // Settings that outlive versions.
  if (!fs.existsSync(dirs.envFile)) {
    const from = opt('--env-from');
    const base = from && fs.existsSync(from) ? fs.readFileSync(from, 'utf8') : 'HOST=127.0.0.1\nCLAUDE_TOOL_APPROVAL_TIMEOUT_MS=300000\n';
    const text = /^\s*SERVER_PORT\s*=/m.test(base) ? base : `${base.replace(/\s*$/, '\n')}SERVER_PORT=${port}\n`;
    fs.writeFileSync(dirs.envFile, text, { mode: 0o600 });
  }
  writeAtomic(dirs.current, `${version}\n`);
  console.log(`naru ${version} unpacked in ${dirs.versionDir(version)}`);
  serviceInstall(root);
  console.log(`started (${service === 'none' ? 'no service manager: started in the background' : service})`);
  if (!(await waitHealthy(root, version, 120))) {
    console.error(`naru did not answer on 127.0.0.1:${portOf(root)}; see ${logsDir(root)}`);
    process.exit(1);
  }
  console.log(`naru ${version} is answering on http://127.0.0.1:${portOf(root)}`);
  if (!flag('--no-desktop') && (process.platform === 'darwin' || isWindows)) {
    try {
      const app = await installDesktopApp(root, version, { dir: opt('--desktop-dir') });
      if (app) console.log(`desktop app: ${app}`);
    } catch (error) {
      console.log(`desktop app not installed: ${error.message} (naru still works in a browser at http://127.0.0.1:${portOf(root)})`);
    }
  }
}

/**
 * From a git clone (the way naru was installed before releases) to a release install: the same
 * data (~/.cloudcli), its .env as naru.env, the same service name. The clone is left as it was.
 * If the release does not come up, the clone's own service is put back.
 */
async function cmdMigrate() {
  const repo = path.resolve(opt('--repo', thisRepo));
  const root = rootArg();
  const dirs = layout(root);
  lockOrExit();
  const runId = currentRunId();
  save({ state: 'running', step: 'check', kind: 'migrate', pid: process.pid, ...(runId ? { runId } : {}), startedAt: new Date().toISOString(), from: null, to: null, error: null, errorCode: null, log: [], progress: null });
  log(`naru: moving the git install in ${repo} to a release install in ${root}`);
  if (readText(dirs.current)) fail('already-migrated', `${root} already holds a release install`);
  const oldEnv = path.join(repo, 'apps', 'web', '.env');
  const port = Number(parseEnv(fs.existsSync(oldEnv) ? fs.readFileSync(oldEnv, 'utf8') : '').SERVER_PORT || process.env.SERVER_PORT || 3001);
  const service = serviceKind();
  if (process.platform === 'linux' && spawnSync('systemctl', ['is-active', '--quiet', DEFAULT_UNIT], { stdio: 'ignore' }).status === 0) {
    fail('migrate-failed', `naru runs as the system unit ${DEFAULT_UNIT}, which needs administrator rights to change: run scripts/install.sh by hand, then disable that unit`);
  }
  const config = {
    feed: opt('--feed', process.env.NARU_RELEASE_FEED || DEFAULT_FEED),
    label: opt('--label', DEFAULT_LABEL),
    task: opt('--task', DEFAULT_TASK),
    unit: opt('--unit', DEFAULT_UNIT),
    port,
    home: os.homedir(),
    service,
    pathDirs: aiDirs(),
    migratedFrom: repo,
    created: new Date().toISOString(),
  };
  // The desktop app the clone's updates kept current.
  try {
    const desktop = await import(pathToFileURL(path.join(repo, 'scripts', 'naru-desktop-update.mjs')).href);
    const app = desktop.findApp();
    if (app) config.desktopApp = isWindows ? app.exe : app.appPath;
  } catch { /* no app */ }
  fs.mkdirSync(root, { recursive: true });
  writeAtomic(dirs.installFile, JSON.stringify(config, null, 2));
  let fetched;
  try {
    save({ step: 'download' });
    fetched = await fetchAndUnpack(root, {
      manifestFile: opt('--manifest-file'),
      sigFile: opt('--sig-file'),
      assetFile: opt('--asset-file'),
      onProgress: (done, total) => save({ progress: { done, total } }),
    });
  } catch (error) {
    fail(error.code || 'download', error.message);
  }
  const to = fetched.manifest.version;
  save({ to, progress: null });
  if (!fs.existsSync(dirs.envFile)) {
    const base = fs.existsSync(oldEnv) ? fs.readFileSync(oldEnv, 'utf8') : 'HOST=127.0.0.1\n';
    fs.writeFileSync(dirs.envFile, /^\s*SERVER_PORT\s*=/m.test(base) ? base : `${base.replace(/\s*$/, '\n')}SERVER_PORT=${port}\n`, { mode: 0o600 });
  }
  await waitForQuiet(root);
  save({ step: 'backup' });
  try { await backupDatabase(root, fetched.versionDir, 'git'); } catch (error) { fail('backup', error.message); }
  writeAtomic(dirs.current, `${to}\n`);
  save({ state: 'restarting', step: 'restart' });
  log(`switching the service to naru ${to}`);
  const oldPid = Number(process.env.NARU_SERVER_PID) || serverPid(root);
  // The clone's server was started by hand (no service): stop it, or it keeps the port.
  const oldSupervisor = process.env.NARU_SUPERVISOR;
  try {
    if (!oldSupervisor || oldSupervisor === 'none') {
      stopServerProcess(root, oldPid);
      await waitGone(oldPid, 20_000);
    }
    if (service === 'none') {
      stopServerProcess(root, oldPid);
      await waitGone(oldPid, 20_000);
    } else if (service === 'task') {
      // The clone's loop holds the port: stop it with its task, then register the release loop under the same name.
      powershell(`Stop-ScheduledTask -TaskName '${config.task}' -ErrorAction SilentlyContinue`);
      stopServerProcess(root, oldPid);
      await waitGone(oldPid, 20_000);
    }
    serviceInstall(root); // launchd/systemd: replaces the clone's definition under the same name
  } catch (error) {
    log(`service: ${error.message}`);
  }
  if (!(await waitHealthy(root, to))) {
    log(`naru ${to} did not answer: putting the git install back`);
    fs.rmSync(dirs.current, { force: true });
    try { serviceUninstall(root); } catch { /* best effort */ }
    const restore = process.platform === 'darwin'
      ? spawnSync('/bin/bash', [path.join(repo, 'scripts', 'naru-server-launchd.sh'), 'install'], { encoding: 'utf8' })
      : isWindows
        ? spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(repo, 'scripts', 'naru-server-windows.ps1'), 'install'], { encoding: 'utf8', windowsHide: true })
        : { status: 1 };
    fail('migrate-failed', `naru ${to} did not start, so the previous naru was put back${restore.status === 0 ? '' : ' (start it again by hand)'}. Log: ${logsDir(root)}`);
  }
  fs.writeFileSync(path.join(repo, '.naru-migrated'), `${root}\n`);
  log(`naru ${to} is running from ${root}; the git folder ${repo} is no longer used`);
  save({ step: 'desktop' });
  const desktop = await updateDesktop(root, fetched.versionDir);
  save({ state: 'done', step: 'done', desktop, finishedAt: new Date().toISOString() });
}

async function cmdService() {
  const root = rootArg();
  const action = args[1];
  if (action === 'install') serviceInstall(root);
  else if (action === 'uninstall') serviceUninstall(root);
  else if (action === 'restart') await serviceRestart(root);
  else if (action === 'status') console.log(JSON.stringify({ root, ...installConfig(root), pid: serverPid(root) }, null, 2));
  else { console.error('service install|uninstall|restart|status'); process.exit(2); }
}

function cmdStatus() {
  const root = rootArg();
  const dirs = layout(root);
  const versions = fs.existsSync(dirs.versions) ? fs.readdirSync(dirs.versions) : [];
  console.log(JSON.stringify({ root, current: readText(dirs.current), previous: readText(dirs.previous), versions, config: installConfig(root), port: portOf(root), pid: serverPid(root) }, null, 2));
}

const isMain = () => {
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};

/**
 * Windows: the server is stopped with its whole process tree (taskkill /T), and a process the server
 * started is part of that tree even when detached — the updater stopped itself mid-switch, before the
 * health check (2026-12-17, RM). Started by the server, it starts itself once more and leaves, so its
 * parent is a process that no longer exists and the tree no longer reaches it.
 */
function leaveServerTree() {
  const serverPidFromEnv = Number(process.env.NARU_SERVER_PID);
  if (!isWindows || process.env.NARU_LEFT_TREE || !['update', 'migrate'].includes(command)) return;
  if (!Number.isInteger(serverPidFromEnv) || serverPidFromEnv <= 0) return;
  const runId = process.env.NARU_UPDATE_RUN_ID || randomUUID();
  const childPid = spawnHiddenDetached(process.execPath, process.argv.slice(1), {
    cwd: process.cwd(),
    stdio: 'ignore',
    env: { ...process.env, NARU_LEFT_TREE: '1', NARU_UPDATE_RUN_ID: runId },
  });
  // Settings > Update follows this pid until the new process writes its own.
  // Never clobber progress if the child already started and wrote under the same runId.
  try {
    const previous = readJson(stateFile) ?? {};
    if (previous.runId !== runId) {
      fs.mkdirSync(dataDir, { recursive: true });
      writeAtomic(stateFile, JSON.stringify({ ...previous, state: 'running', step: 'start', pid: childPid, runId }, null, 2));
    }
  } catch { /* best effort */ }
  process.exit(0);
}

if (isMain()) {
  leaveServerTree();
  const commands = { install: cmdInstall, update: cmdUpdate, finish: cmdFinish, migrate: cmdMigrate, service: cmdService, status: cmdStatus };
  if (!commands[command]) {
    console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 14).map((line) => line.replace(/^\/\/ ?/, '')).join('\n'));
    process.exit(command ? 2 : 0);
  }
  try {
    await commands[command]();
  } catch (error) {
    if (state) fail(error.code || 'unexpected', error.message);
    console.error(error.message);
    process.exit(1);
  }
}
