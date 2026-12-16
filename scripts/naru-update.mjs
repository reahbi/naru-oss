#!/usr/bin/env node
// Update this computer's naru (its git clone) and restart the server on it.
// The server starts this in the background from Settings > Update; it also works by hand.
//
//   node scripts/naru-update.mjs --ref origin/main [--fetch]   fast-forward to a ref of this clone (the hub)
//   node scripts/naru-update.mjs --bundle <file>               fast-forward to the commits in a bundle the hub sent
//   node scripts/naru-update.mjs --ref HEAD                    no new code: rebuild the screen and restart
//   ... --code-only                                            stop after the fast-forward (tests)
//   ... --wait-only                                            then only wait for running turns (tests)
//
// Steps: code (fast-forward only) → `npm ci` when package-lock.json changed → wait until no turn
// is running and nothing waits for approval (NARU_UPDATE_TOKEN, max 24 h) → `npm run build:client`
// → restart (Mac: launchctl kickstart, Windows: stop the server, Linux: systemd restart / stop server)
// → the desktop app (scripts/naru-desktop-update.mjs: a new app.asar when the app's code changed,
// and the app reopened if it was open). An update reaches every part of naru, the app included.
// The screen is built after the wait: building it is what puts it in front of the user, and an
// old server behind a new screen for the whole wait made computers look half updated (2026-11-22).
// Progress goes to ~/.cloudcli/naru-update.json (the screen reads it) and ~/.cloudcli/naru-update.log.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

/**
 * Restarts naru on Linux: prefers user or system systemd (`--no-block` so the
 * command returns before systemd stops this cgroup), and falls back to SIGTERM
 * on the running server PID when a supervisor (Restart=always) owns it.
 */
export function restartLinux({
  unit = process.env.NARU_SYSTEMD_UNIT || 'naru',
  uid = process.getuid?.(),
  serverPid = Number(process.env.NARU_SERVER_PID),
  env: runEnv = process.env,
  spawn = spawnSync,
  isAlive = alive,
  kill = (pid, signal) => process.kill(pid, signal),
  onLog = () => {},
  onFail = (message) => { throw new Error(message); },
} = {}) {
  const active = (scopeArgs) => spawn('systemctl', [...scopeArgs, 'is-active', '--quiet', unit], { env: runEnv, stdio: 'ignore', windowsHide: true }).status === 0;
  const tryRestart = (command, commandArgs, label) => {
    const result = spawn(command, commandArgs, { env: runEnv, encoding: 'utf8', windowsHide: true });
    if (result.status === 0) {
      onLog(`restart: ${label}`);
      return 'ok';
    }
    // When this updater runs inside naru.service's cgroup, systemd's stop can signal it mid-restart:
    // keep state='restarting' instead of marking the update failed (readRun turns it into done once back).
    if (result.signal === 'SIGTERM') return 'signaled';
    const tail = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim().split(/\r?\n/).slice(-2).join(' | ');
    return `${command} ${commandArgs.join(' ')} exited ${result.status ?? result.error?.message}${tail ? `: ${tail}` : ''}`;
  };

  let lastError = null;
  if (active(['--user'])) {
    const outcome = tryRestart('systemctl', ['--user', 'restart', '--no-block', unit], `systemd --user ${unit}`);
    if (outcome === 'ok' || outcome === 'signaled') return outcome;
    lastError = outcome;
  }
  const systemActive = active([]);
  if (systemActive) {
    const outcome = uid === 0
      ? tryRestart('systemctl', ['restart', '--no-block', unit], `systemd ${unit}`)
      : tryRestart('sudo', ['-n', 'systemctl', 'restart', '--no-block', unit], `systemd ${unit}`);
    if (outcome === 'ok' || outcome === 'signaled') return outcome;
    lastError = outcome;
  }
  if (Number.isInteger(serverPid) && serverPid > 0 && isAlive(serverPid) && (systemActive || runEnv.INVOCATION_ID || runEnv.NARU_SUPERVISOR)) {
    kill(serverPid, 'SIGTERM');
    onLog(`stopped the server (pid ${serverPid})`);
    return 'ok';
  }
  return onFail(lastError || `restart on Linux needs an active systemd unit (${unit}) or a supervising process manager`);
}

async function main() {
  const args = process.argv.slice(2);
  const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const web = path.join(repo, 'apps', 'web');
  const dataDir = process.env.NARU_UPDATE_DATA_DIR || path.join(os.homedir(), '.cloudcli');
  const stateFile = path.join(dataDir, 'naru-update.json');
  const logFile = path.join(dataDir, 'naru-update.log');
  // Read by the Windows task loop: while it exists the loop does not start the server.
  const pauseFile = path.join(dataDir, 'naru-update.pause');
  const port = process.env.SERVER_PORT || '3001';
  const base = `http://127.0.0.1:${port}`;
  const nodeDir = path.dirname(process.execPath);
  const isWindows = process.platform === 'win32';
  const env = { ...process.env, PATH: `${nodeDir}${path.delimiter}${process.env.PATH ?? ''}`, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  fs.mkdirSync(dataDir, { recursive: true });
  let state = { state: 'running', step: 'start', pid: process.pid, startedAt: new Date().toISOString(), from: null, to: null, error: null, log: [] };
  const save = (patch = {}) => {
    state = { ...state, ...patch };
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
  };
  const log = (line) => {
    const stamped = `${new Date().toISOString().slice(0, 19).replace('T', ' ')} ${line}`;
    fs.appendFileSync(logFile, `${stamped}\n`);
    console.log(stamped);
    save({ log: [...state.log, stamped].slice(-30) });
  };
  const fail = (message) => {
    log(`failed: ${message}`);
    try { fs.rmSync(pauseFile, { force: true }); } catch { /* best effort */ }
    save({ state: 'failed', error: message, finishedAt: new Date().toISOString() });
    process.exit(1);
  };
  // The server starts this script detached, so it has no console: on Windows every child below needs
  // windowsHide, or Windows opens a terminal window for each git, npm and powershell it runs
  // (2026-12-10, Windows hosts: several windows flashed on every update).
  // Windows: a clone made from an admin shell belongs to Administrators; mark it safe for this unelevated run.
  const git = (...gitArgs) => execFileSync('git', ['-c', `safe.directory=${repo.replace(/\\/g, '/')}`, ...gitArgs], { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();
  const run = (label, command, commandArgs, cwd = web) => {
    log(`${label}: ${command} ${commandArgs.join(' ')}`);
    // npm is a .cmd on Windows, which only starts through a shell. cmd.exe splits the command on
    // spaces, so quote it: Node from the MSI lives in C:\Program Files\nodejs, where the
    // unquoted path failed with "'C:\Program' is not recognized". The args here have no spaces.
    const result = spawnSync(isWindows ? `"${command}"` : command, commandArgs, { cwd, env, encoding: 'utf8', shell: isWindows, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
    const tail = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim().split(/\r?\n/).slice(-8).join(' | ');
    if (result.status !== 0) fail(`${label} exited ${result.status ?? result.error?.message}: ${tail}`);
    log(`${label}: ok`);
  };

  // Windows: stop whatever listens on the port. Get-NetTCPConnection sometimes
  // returns nothing for a port that is listening (DESKTOP-ABC1234, 2026-11-02:
  // the update built the new code, then its restart stopped nothing), so netstat
  // is asked too. Its state column is localized; a listening row is the one whose
  // remote end is 0.0.0.0:0. Nothing listening is not an error: the server may
  // already be down (Windows, 2026-11-03: a restart a moment earlier made the update's
  // "stop the server for npm ci" fail, and the update died holding the pause file).
  // A server bound to 127.0.0.1 lists its remote end as 127.0.0.1:0, not 0.0.0.0:0
  // (DESKTOP-ABC1234, 2026-11-15: the update said "done" while the old server kept running).
  const stopWindowsListener = (listenPort) => execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `
$ids = @(Get-NetTCPConnection -LocalPort ${listenPort} -State Listen -ErrorAction SilentlyContinue | ForEach-Object { $_.OwningProcess })
if ($ids.Count -eq 0) { $ids = @(netstat -ano -p TCP | Select-String '^\\s*TCP\\s+\\S+:${listenPort}\\s+\\S+:0\\s' | ForEach-Object { ($_.Line.Trim() -split '\\s+')[-1] } | Where-Object { $_ -ne '0' }) }
if ($ids.Count -eq 0) { 'nothing listens on port ${listenPort}'; exit 0 }
$ids | Select-Object -Unique | ForEach-Object { Stop-Process -Id $_ -Force }
`], { windowsHide: true });

  const stopServer = () => {
    try {
      if (process.platform === 'darwin') {
        execFileSync('launchctl', ['kickstart', '-k', `gui/${process.getuid()}/com.claude.naru`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      } else if (isWindows) {
        // The server that started this update passes its own pid. Stopping it directly works even
        // when netstat does not list its port (DESKTOP-ABC1234, 2026-11-15: twice "done" while the
        // old server kept running). Once it is gone (a restart earlier in this run), ask the port.
        const serverPid = Number(process.env.NARU_SERVER_PID);
        if (Number.isInteger(serverPid) && serverPid > 0 && alive(serverPid)) {
          process.kill(serverPid);
          log(`stopped the server (pid ${serverPid})`);
          return;
        }
        stopWindowsListener(port);
      } else if (process.platform === 'linux') {
        const outcome = restartLinux({ env, onLog: log, onFail: fail });
        if (outcome === 'signaled') process.exit(0);
      } else {
        fail('restart is for macOS, Windows, and Linux');
      }
    } catch (error) {
      const detail = String(error?.stderr || error?.message || error).trim().split(/\r?\n/).slice(-3).join(' | ');
      fail(`restart failed: ${detail}`);
    }
  };

  // Restarts once the running turns end, however long they take (2026-11-22: a 30 min limit left
  // the hub and another computer on the old naru after one click). 24 h is only a backstop for a stuck turn.
  const WAIT_MIN = Number(process.env.NARU_UPDATE_WAIT_MIN || 24 * 60);
  const WAIT_POLL_MS = Number(process.env.NARU_UPDATE_WAIT_POLL_MS || 5000);
  const waitForQuiet = async () => {
    const token = process.env.NARU_UPDATE_TOKEN;
    if (!token) return;
    const until = Date.now() + WAIT_MIN * 60_000;
    let said = '';
    for (;;) {
      let status = null;
      let line;
      try {
        // scope=local: on the hub the plain status also counts the other computers.
        const response = await fetch(`${base}/api/computer/status?scope=local`, { headers: { authorization: `Bearer ${token}` } });
        // A refused or broken answer is not "nothing is running": keep waiting rather than cut a turn.
        if (response.ok) status = await response.json().catch(() => null);
        if (!status) line = `waiting: cannot read the running turns (HTTP ${response.status})`;
      } catch {
        return; // the server is down or restarting: nothing is running
      }
      if (status && !status.runningSessions && !status.pendingApprovals) return;
      line ??= `waiting: ${status.runningSessions} running, ${status.pendingApprovals} waiting for approval`;
      if (Date.now() > until) fail(`a turn is still running or waiting after ${Math.round(WAIT_MIN / 60)} h; the new code is in place — press Update again to restart`);
      if (line !== said) log(line);
      said = line;
      save({ step: 'waiting' });
      await sleep(WAIT_POLL_MS);
    }
  };

  const waitForServer = async (seconds) => {
    for (let i = 0; i < seconds; i += 1) {
      await sleep(1000);
      try {
        if ((await fetch(`${base}/health`)).ok) return true;
      } catch { /* starting */ }
    }
    return false;
  };

  // One update at a time.
  try {
    const previous = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    if (previous.state === 'running' && previous.pid && previous.pid !== process.pid) {
      try {
        process.kill(previous.pid, 0);
        console.error(`another update is running (pid ${previous.pid})`);
        process.exit(3);
      } catch { /* that process is gone */ }
    }
  } catch { /* no earlier update */ }

  save();
  log(`naru update on ${os.hostname()} (${process.platform}), node ${process.version}`);

  // 1. code
  save({ step: 'code' });
  const from = git('rev-parse', 'HEAD');
  save({ from });
  try {
    const bundle = option('--bundle');
    let target;
    if (bundle) {
      git('fetch', '--quiet', bundle, '+refs/remotes/origin/main:refs/naru/update');
      target = git('rev-parse', 'refs/naru/update');
    } else {
      const ref = option('--ref') || 'origin/main';
      if (args.includes('--fetch')) git('fetch', '--quiet', 'origin');
      target = git('rev-parse', ref);
    }
    if (target !== from) {
      try {
        git('merge-base', '--is-ancestor', from, target);
      } catch {
        fail(`this clone has commits that ${target.slice(0, 7)} does not (${from.slice(0, 7)}); update it by hand`);
      }
      git('merge', '--ff-only', '--quiet', target);
      log(`code: ${from.slice(0, 7)} → ${target.slice(0, 7)}`);
      // A computer without GitHub access never fetches origin: what the hub sent is its latest.
      if (bundle) git('update-ref', 'refs/remotes/origin/main', target);
    } else {
      log(`code: already at ${from.slice(0, 7)}`);
    }
  } catch (error) {
    fail(`git: ${String(error.stderr || error.message).trim().split(/\r?\n/).slice(-3).join(' | ')}`);
  }
  const to = git('rev-parse', 'HEAD');
  save({ to });
  if (args.includes('--code-only') || args.includes('--wait-only')) {
    if (args.includes('--wait-only')) await waitForQuiet();
    save({ state: 'done', step: 'done', finishedAt: new Date().toISOString() });
    process.exit(0);
  }

  // 2. dependencies, 3. screen
  const changed = from === to ? [] : git('diff', '--name-only', from, to).split(/\r?\n/);
  const depsChanged = changed.some((file) => file === 'apps/web/package-lock.json' || file === 'apps/web/package.json');
  const npm = path.join(nodeDir, isWindows ? 'npm.cmd' : 'npm');
  if (depsChanged && isWindows) {
    // Native modules are locked while the server runs on Windows: stop it first, after running turns end.
    await waitForQuiet();
    fs.writeFileSync(pauseFile, String(process.pid));
    save({ step: 'deps' });
    log('deps: stopping the server for npm ci');
    stopServer();
    await sleep(2000);
    run('deps', npm, ['ci', '--no-audit', '--no-fund', '--include=dev']);
    save({ step: 'build' });
    run('build', npm, ['run', 'build:client']);
    save({ state: 'restarting', step: 'restart' });
    fs.rmSync(pauseFile, { force: true });
  } else {
    if (depsChanged) {
      save({ step: 'deps' });
      run('deps', npm, ['ci', '--no-audit', '--no-fund', '--include=dev']);
    }
    // 4. once nothing is going on: the screen, then the restart (again if a turn began during the build)
    await waitForQuiet();
    save({ step: 'build' });
    run('build', npm, ['run', 'build:client']);
    await waitForQuiet();
    save({ state: 'restarting', step: 'restart' });
    log('restart');
    stopServer();
  }
  if (!(await waitForServer(180))) {
    const unit = process.env.NARU_SYSTEMD_UNIT || 'naru';
    fail(process.platform === 'darwin'
      ? 'the server did not come back within 3 min — on a Mac a pending privacy prompt can hold it (System Settings > Privacy, or see ~/Library/Logs/naru/err.log)'
      : isWindows
        ? 'the server did not come back within 3 min — see %LOCALAPPDATA%\\naru\\logs\\server.log'
        : `the server did not come back within 3 min — see journalctl -u ${unit}`);
  }
  // 5. the desktop app. Run as its own process from the new code on disk: this script is the one
  // that was on disk when the update started. A failure here leaves the server updated and says so.
  save({ step: 'desktop', desktop: { state: 'running', at: new Date().toISOString() } });
  const desktopScript = path.join(repo, 'scripts', 'naru-desktop-update.mjs');
  let desktop = { state: 'none' };
  if (fs.existsSync(desktopScript)) {
    const result = spawnSync(process.execPath, [desktopScript, '--json'], { cwd: repo, env, encoding: 'utf8', windowsHide: true, timeout: 20 * 60_000, maxBuffer: 64 * 1024 * 1024 });
    const lines = `${result.stdout ?? ''}`.split(/\r?\n/);
    for (const line of lines) if (line.startsWith('desktop:')) log(line);
    const answer = lines.find((line) => line.startsWith('RESULT '));
    try {
      desktop = answer ? JSON.parse(answer.slice('RESULT '.length)) : { state: 'failed', error: `exited ${result.status ?? result.error?.message}: ${`${result.stderr ?? ''}`.trim().split(/\r?\n/).slice(-2).join(' | ')}` };
    } catch {
      desktop = { state: 'failed', error: 'unreadable answer' };
    }
    if (!answer) log(`desktop: failed: ${desktop.error}`);
  }
  save({ desktop });
  log(`done: naru ${to.slice(0, 7)} is running`);
  save({ state: 'done', step: 'done', finishedAt: new Date().toISOString() });
}

const isMain = () => {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
};

if (isMain()) {
  await main();
}
