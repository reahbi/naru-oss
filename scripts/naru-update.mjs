#!/usr/bin/env node
// Update this computer's naru (its git clone) and restart the server on it.
// The server starts this in the background from Settings > Update; it also works by hand.
//
//   node scripts/naru-update.mjs --ref origin/main [--fetch]   fast-forward to a ref of this clone (the hub)
//   node scripts/naru-update.mjs --bundle <file>               fast-forward to the commits in a bundle the hub sent
//   node scripts/naru-update.mjs --ref HEAD                    no new code: rebuild the screen and restart
//   ... --code-only                                            stop after the fast-forward (tests)
//   ... --wait-only                                            then only wait for running turns (tests)
//   ... --now                                                  by hand: restart without waiting for running turns
//                                                              (by hand the script cannot see them; Settings > Update can)
//
// Steps: code (fast-forward only) → `npm ci` when package-lock.json changed → wait until no turn
// is running and nothing waits for approval (NARU_UPDATE_TOKEN, max 24 h) → `npm run build:client`
// → restart (Mac: launchctl kickstart, Windows: stop the server, Linux: systemd restart / stop server)
// → the desktop app (scripts/naru-desktop-update.mjs: a new app.asar when the app's code changed,
// and the app reopened if it was open). An update reaches every part of naru, the app included.
// The screen is built after the wait: building it is what puts it in front of the user, and an
// old server behind a new screen for the whole wait made computers look half updated (2026-11-22).
// Progress goes to ~/.cloudcli/naru-update.json (the screen reads it) and ~/.cloudcli/naru-update.log.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

const psSingleQuote = (value) => `'${String(value).replace(/'/g, "''")}'`;
const winArgQuote = (value) => `"${String(value).replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;

/**
 * Windows: launches a detached process inside `conhost.exe --headless` via PowerShell
 * `Start-Process -WindowStyle Hidden -PassThru` so the process and every grandchild it spawns
 * (`git`, `npm ci`, lifecycle scripts, `vite`, `esbuild`, `powershell`) inherit one invisible
 * console instead of popping up new terminal windows.
 */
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
  if (process.platform === 'win32') {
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

/**
 * Whether `naru-update.json` belongs to a different, still-live update run.
 * On Windows, `Start-Process conhost.exe --headless` returns the conhost wrapper's PID (this
 * process's `ppid`), not node's PID; matching `ppid` or `runId` prevents the updater from
 * mistaking its own wrapper/placeholder for another running update and exiting with code 3.
 */
export function isOtherUpdateRunning(
  previous,
  {
    pid = process.pid,
    ppid = process.ppid,
    parentPid = Number(process.env.NARU_UPDATE_PARENT),
    runId = process.env.NARU_UPDATE_RUN_ID,
    isAlive = alive,
  } = {},
) {
  if (!previous || previous.state !== 'running' || !previous.pid) return false;
  if (previous.pid === pid) return false;
  if (ppid && previous.pid === ppid) return false;
  if (Number.isInteger(parentPid) && parentPid > 0 && previous.pid === parentPid) return false;
  if (runId && previous.runId === runId) return false;
  return Boolean(isAlive(previous.pid));
}

/**
 * Resolves how to invoke npm without going through `cmd.exe` on Windows when possible:
 * running `node.exe <nodeDir>/node_modules/npm/bin/npm-cli.js` avoids the extra shell layer.
 */
export function resolveNpmInvocation(nodeExecPath, args, { platform = process.platform, existsSync = fs.existsSync } = {}) {
  const nodeDir = path.dirname(nodeExecPath);
  if (platform === 'win32') {
    const npmCli = path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js');
    if (existsSync(npmCli)) {
      return { command: nodeExecPath, args: [npmCli, ...args], shell: false };
    }
    return { command: `"${path.join(nodeDir, 'npm.cmd')}"`, args, shell: true };
  }
  const npmBin = path.join(nodeDir, 'npm');
  return { command: existsSync(npmBin) ? npmBin : 'npm', args, shell: false };
}

/**
 * Restarts naru on Linux: prefers user or system systemd (`--no-block` so the
 * command returns before systemd stops this cgroup), and falls back to SIGTERM
 * on the running server PID when a supervisor (Restart=always) owns it.
 */
/**
 * naru (2026-12-18): whether `node_modules` was installed from this very `package-lock.json`.
 * The update used to install only when the lock changed between the old and new commit, so a
 * lock that arrived another way (a merge made in the folder before the update — "code: already
 * at …") left old packages running: the bundled Codex stayed 0.156.1 under a 0.178.0 lock.
 * After every install the lock's hash is kept beside the packages; a missing or different
 * stamp means "install". The first update after this change installs once.
 */
const DEPS_STAMP = '.naru-deps-lock.sha256';
export function lockHash(webDir) {
  try {
    return createHash('sha256').update(fs.readFileSync(path.join(webDir, 'package-lock.json'))).digest('hex');
  } catch {
    return null;
  }
}
export function depsMatchLock(webDir) {
  const hash = lockHash(webDir);
  if (!hash) return true; // no lock to compare with: nothing to say
  try {
    return fs.readFileSync(path.join(webDir, 'node_modules', DEPS_STAMP), 'utf8').trim() === hash;
  } catch {
    return false;
  }
}
export function writeDepsStamp(webDir) {
  const hash = lockHash(webDir);
  if (!hash) return;
  try {
    fs.writeFileSync(path.join(webDir, 'node_modules', DEPS_STAMP), `${hash}\n`);
  } catch {
    /* no node_modules: nothing installed to vouch for */
  }
}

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
  // Windows: stopping the server stops its whole process tree (taskkill /T), which reached this script
  // too (the server started it, or wrapped it in conhost --headless). Started by the server, start
  // once more in a fresh headless console and leave: the new copy's parent no longer exists, so the
  // server's tree no longer reaches it, while every grandchild inherits an invisible console.
  const serverPidFromEnv = Number(process.env.NARU_SERVER_PID);
  if (process.platform === 'win32' && !process.env.NARU_LEFT_TREE && !process.argv.includes('--resume') && Number.isInteger(serverPidFromEnv) && serverPidFromEnv > 0) {
    const runId = process.env.NARU_UPDATE_RUN_ID || randomUUID();
    const childPid = spawnHiddenDetached(process.execPath, process.argv.slice(1), {
      cwd: process.cwd(),
      stdio: 'ignore',
      env: { ...process.env, NARU_LEFT_TREE: '1', NARU_UPDATE_RUN_ID: runId },
    });
    try {
      const dir = process.env.NARU_UPDATE_DATA_DIR || path.join(os.homedir(), '.cloudcli');
      const file = path.join(dir, 'naru-update.json');
      fs.mkdirSync(dir, { recursive: true });
      let existing = null;
      try { existing = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* fresh */ }
      if (existing?.runId !== runId) {
        fs.writeFileSync(file, JSON.stringify({ state: 'running', step: 'start', pid: childPid, runId, startedAt: new Date().toISOString(), log: [] }, null, 2));
      }
    } catch { /* best effort */ }
    process.exit(0);
  }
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

  const runId = process.env.NARU_UPDATE_RUN_ID || undefined;
  fs.mkdirSync(dataDir, { recursive: true });
  let state = { state: 'running', step: 'start', pid: process.pid, ...(runId ? { runId } : {}), startedAt: new Date().toISOString(), from: null, to: null, error: null, log: [] };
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
  // `code` is a word the screen turns into a sentence (naru.update.errors.<code>); `message` is the detail.
  const fail = (code, message) => {
    if (message === undefined) { message = code; code = 'unexpected'; }
    log(`failed (${code}): ${message}`);
    try { fs.rmSync(pauseFile, { force: true }); } catch { /* best effort */ }
    save({ state: 'failed', errorCode: code, error: message, finishedAt: new Date().toISOString() });
    process.exit(1);
  };
  // The server starts this script detached, so it has no console: on Windows every child below needs
  // windowsHide, or Windows opens a terminal window for each git, npm and powershell it runs
  // (2026-12-10, Windows hosts: several windows flashed on every update).
  // Windows: a clone made from an admin shell belongs to Administrators; mark it safe for this unelevated run.
  const git = (...gitArgs) => execFileSync('git', ['-c', `safe.directory=${repo.replace(/\\/g, '/')}`, ...gitArgs], { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();
  const run = (label, command, commandArgs, cwd = web) => {
    log(`${label}: ${command} ${commandArgs.join(' ')}`);
    const invocation = command === 'npm'
      ? resolveNpmInvocation(process.execPath, commandArgs)
      : { command: isWindows ? `"${command}"` : command, args: commandArgs, shell: isWindows };
    const result = spawnSync(invocation.command, invocation.args, { cwd, env, encoding: 'utf8', shell: invocation.shell, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
    const tail = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim().split(/\r?\n/).slice(-8).join(' | ');
    if (result.status !== 0) fail(label === 'deps' ? 'deps' : label === 'build' ? 'build' : 'unexpected', `${label} exited ${result.status ?? result.error?.message}: ${tail}`);
    log(`${label}: ok`);
  };

  // Windows: the server and everything it started (terminal-tab consoles, resident AI programs).
  // Stopping node alone left children holding files in node_modules, so npm ci could not replace them.
  const killTree = (pid) => {
    if (!pid || !alive(pid)) return;
    if (isWindows) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } }
  };
  const waitGone = async (pid, ms = 20_000) => {
    const until = Date.now() + ms;
    while (pid && alive(pid) && Date.now() < until) await sleep(250);
  };

  /**
   * Which service manager keeps this server running. The server passes NARU_SUPERVISOR from its run
   * script (launchd / windows-task); a server started by hand (`npm run server:dev`, a terminal) has none.
   */
  const supervisor = () => {
    const named = process.env.NARU_SUPERVISOR;
    if (named && named !== 'none') return named;
    if (named === 'none') return null;
    if (process.platform === 'darwin') {
      return spawnSync('launchctl', ['print', `gui/${process.getuid()}/${process.env.NARU_SERVICE_LABEL || 'com.claude.naru'}`], { stdio: 'ignore' }).status === 0 && !process.env.NARU_SERVER_ARGV ? 'launchd' : null;
    }
    return process.platform === 'linux' ? 'systemd?' : null;
  };

  /** No service manager: stop the server and start it again exactly as it was started. */
  const respawnServer = async () => {
    let argv;
    try { argv = JSON.parse(process.env.NARU_SERVER_ARGV || 'null'); } catch { argv = null; }
    if (!Array.isArray(argv) || argv.length < 2) {
      fail('no-service', 'this naru was not started by a service, and the way it was started is unknown — start it again by hand');
    }
    const pid = Number(process.env.NARU_SERVER_PID);
    killTree(pid);
    await waitGone(pid);
    const logPath = path.join(dataDir, 'naru-server.log');
    const childEnv = { ...process.env };
    for (const name of ['NARU_UPDATE_TOKEN', 'NARU_SERVER_PID', 'NARU_SERVER_ARGV', 'NARU_SERVER_CWD', 'NARU_UPDATE_PARENT']) delete childEnv[name];
    if (isWindows) {
      const psRun = `& ${psSingleQuote(argv[0])} ${argv.slice(1).map(psSingleQuote).join(' ')} *>> ${psSingleQuote(logPath)}`;
      spawnHiddenDetached('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psRun], {
        cwd: process.env.NARU_SERVER_CWD || web,
        env: childEnv,
        stdio: 'ignore',
      });
    } else {
      const out = fs.openSync(logPath, 'a');
      spawn(argv[0], argv.slice(1), { cwd: process.env.NARU_SERVER_CWD || web, env: childEnv, detached: true, stdio: ['ignore', out, out], windowsHide: true }).unref();
    }
    log(`started the server again (no service manager; output in ${logPath})`);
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

  // `respawn`: when there is no service manager to start it again, this script does (after the build).
  const stopServer = async ({ respawn = true } = {}) => {
    const managedBy = supervisor();
    try {
      if (!managedBy || (managedBy === 'systemd?' && respawn && !restartLinuxPossible())) {
        if (respawn) await respawnServer();
        else { killTree(Number(process.env.NARU_SERVER_PID)); await waitGone(Number(process.env.NARU_SERVER_PID)); }
        return;
      }
      if (process.platform === 'darwin') {
        execFileSync('launchctl', ['kickstart', '-k', `gui/${process.getuid()}/${process.env.NARU_SERVICE_LABEL || 'com.claude.naru'}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      } else if (isWindows) {
        // The server that started this update passes its own pid. Stopping it directly works even
        // when netstat does not list its port (DESKTOP-ABC1234, 2026-11-15: twice "done" while the
        // old server kept running). Once it is gone (a restart earlier in this run), ask the port.
        const serverPid = Number(process.env.NARU_SERVER_PID);
        if (Number.isInteger(serverPid) && serverPid > 0 && alive(serverPid)) {
          killTree(serverPid);
          log(`stopped the server (pid ${serverPid})`);
          return;
        }
        stopWindowsListener(port);
      } else if (process.platform === 'linux') {
        const outcome = restartLinux({ env, onLog: log, onFail: (message) => fail('restart', message) });
        if (outcome === 'signaled') process.exit(0);
      } else {
        fail('restart', 'restart is for macOS, Windows, and Linux');
      }
    } catch (error) {
      const detail = String(error?.stderr || error?.message || error).trim().split(/\r?\n/).slice(-3).join(' | ');
      fail('restart', `restart failed: ${detail}`);
    }
  };
  // Linux without an active naru unit and without a supervising process: this script restarts it.
  const restartLinuxPossible = () => {
    const unit = process.env.NARU_SYSTEMD_UNIT || 'naru';
    const active = (scope) => spawnSync('systemctl', [...scope, 'is-active', '--quiet', unit], { stdio: 'ignore' }).status === 0;
    return active(['--user']) || active([]) || Boolean(process.env.INVOCATION_ID);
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
      if (Date.now() > until) fail('wait-timeout', `a turn is still running or waiting after ${Math.round(WAIT_MIN / 60)} h; the new code is in place — press Update again to restart`);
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

  /**
   * The screen from the commit, not from files another session left half edited in this folder
   * (the hub's folder is shared; 2026-12-12 a stale file nearly dropped a feature from the hub's
   * screen). A clean folder builds in place; otherwise in a throwaway worktree of HEAD.
   */
  const buildScreen = () => {
    const dirty = git('status', '--porcelain', '--untracked-files=no', '--', 'apps/web');
    if (!dirty) {
      run('build', npm, ['run', 'build:client']);
      return;
    }
    log(`build: ${dirty.split(/\r?\n/).length} file(s) changed in this folder are left out; the screen is built from the commit`);
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-build-'));
    const tree = path.join(temp, 'tree');
    try {
      git('worktree', 'add', '--detach', '--quiet', tree, 'HEAD');
      fs.symlinkSync(path.join(web, 'node_modules'), path.join(tree, 'apps', 'web', 'node_modules'), isWindows ? 'junction' : 'dir');
      run('build', npm, ['run', 'build:client'], path.join(tree, 'apps', 'web'));
      // Assets first, index.html last: the server reads index.html per request.
      const built = path.join(tree, 'apps', 'web', 'dist');
      for (const name of fs.readdirSync(built)) if (name !== 'index.html') fs.cpSync(path.join(built, name), path.join(web, 'dist', name), { recursive: true, force: true });
      fs.copyFileSync(path.join(built, 'index.html'), path.join(web, 'dist', 'index.html'));
    } finally {
      try { fs.rmSync(path.join(tree, 'apps', 'web', 'node_modules'), { force: true }); } catch { /* best effort */ }
      try { git('worktree', 'remove', '--force', tree); } catch { /* best effort */ }
      fs.rmSync(temp, { recursive: true, force: true });
    }
  };

  // One update at a time.
  try {
    const previous = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    if (isOtherUpdateRunning(previous, { runId })) {
      console.error(`another update is running (pid ${previous.pid})`);
      process.exit(3);
    }
  } catch { /* no earlier update */ }

  const resumeFrom = option('--resume');
  if (resumeFrom) {
    // The new copy of this script, started by the old one right after the fast-forward.
    try { state = { ...JSON.parse(fs.readFileSync(stateFile, 'utf8')), pid: process.pid }; } catch { /* fresh */ }
  }
  save();
  if (!resumeFrom) log(`naru update on ${os.hostname()} (${process.platform}), node ${process.version}`);

  // By hand there is no token to see running turns: restarting would cut them off. Say so instead.
  const finishing = !args.includes('--code-only') && !args.includes('--wait-only');
  if (finishing && !process.env.NARU_UPDATE_TOKEN && !args.includes('--now')) {
    let up = false;
    try { up = (await fetch(`${base}/health`, { signal: AbortSignal.timeout(2000) })).ok; } catch { /* down */ }
    if (up) fail('manual', 'naru is running and this script cannot see whether a chat is in progress: use Settings › Update, or add --now to restart right away');
  }
  // Before touching anything: can this script start the server again afterwards?
  if (finishing && !resumeFrom) {
    const managedBy = supervisor();
    const canRespawn = Boolean(process.env.NARU_SERVER_ARGV);
    if ((!managedBy || (managedBy === 'systemd?' && !restartLinuxPossible())) && !canRespawn) {
      fail('no-service', 'naru is not run by a service here and was started some other way, so it could not be started again after the update: install the service (see INSTALL.md) or update from Settings › Update');
    }
  }

  // 1. code
  save({ step: 'code', kind: 'git' });
  const from = resumeFrom || git('rev-parse', 'HEAD');
  save({ from });
  if (!resumeFrom) try {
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
        fail('own-commits', `this clone has commits that ${target.slice(0, 7)} does not (${from.slice(0, 7)}); update it by hand`);
      }
      try {
        git('merge', '--ff-only', '--quiet', target);
      } catch (error) {
        const detail = String(error.stderr || error.message).trim();
        if (/would be overwritten|untracked working tree files/i.test(detail)) {
          const files = detail.split(/\r?\n/).filter((line) => /^\s+\S/.test(line)).map((line) => line.trim()).slice(0, 5);
          fail('dirty', `files changed in this folder would be overwritten: ${files.join(', ') || detail.split(/\r?\n/).pop()}`);
        }
        throw error;
      }
      log(`code: ${from.slice(0, 7)} → ${target.slice(0, 7)}`);
      // A computer without GitHub access never fetches origin: what the hub sent is its latest.
      if (bundle) git('update-ref', 'refs/remotes/origin/main', target);
    } else {
      log(`code: already at ${from.slice(0, 7)}`);
    }
  } catch (error) {
    fail('git', `git: ${String(error.stderr || error.message).trim().split(/\r?\n/).slice(-3).join(' | ')}`);
  }
  const to = git('rev-parse', 'HEAD');
  save({ to });
  // The rest is done by the copy of this script that came with the new code, so a fix to it
  // applies to this very update (2026-12-17: an old script kept repeating its own failure).
  const selfPath = fileURLToPath(import.meta.url);
  if (!resumeFrom && from !== to && finishing && git('diff', '--name-only', from, to, '--', 'scripts/naru-update.mjs')) {
    log('continuing with the updated update script');
    const result = spawnSync(process.execPath, [selfPath, ...args.filter((arg, i) => !['--bundle', '--ref'].includes(args[i - 1]) && !['--bundle', '--ref', '--fetch'].includes(arg)), '--resume', from], {
      cwd: repo, env: { ...env, NARU_UPDATE_PARENT: String(process.pid) }, stdio: process.stdout.isTTY ? 'inherit' : 'ignore', windowsHide: true,
    });
    process.exit(result.status ?? 1);
  }
  if (args.includes('--code-only') || args.includes('--wait-only')) {
    if (args.includes('--wait-only')) await waitForQuiet();
    save({ state: 'done', step: 'done', finishedAt: new Date().toISOString() });
    process.exit(0);
  }

  // 2. dependencies, 3. screen
  const changed = from === to ? [] : git('diff', '--name-only', from, to).split(/\r?\n/);
  const lockMoved = changed.some((file) => file === 'apps/web/package-lock.json' || file === 'apps/web/package.json');
  const depsChanged = lockMoved || !depsMatchLock(web);
  if (depsChanged && !lockMoved) log('deps: the installed packages were not installed from this package-lock.json');
  const npm = 'npm';
  if (depsChanged && isWindows) {
    // Native modules are locked while the server runs on Windows: stop it first, after running turns end.
    await waitForQuiet();
    fs.writeFileSync(pauseFile, String(process.pid));
    save({ step: 'deps' });
    log('deps: stopping the server for npm ci');
    await stopServer({ respawn: false });
    await sleep(2000);
    run('deps', npm, ['ci', '--no-audit', '--no-fund', '--include=dev']);
    writeDepsStamp(web);
    save({ step: 'build' });
    buildScreen();
    save({ state: 'restarting', step: 'restart' });
    fs.rmSync(pauseFile, { force: true });
    // No task loop to start it again: this script does.
    if (!supervisor()) await respawnServer();
  } else {
    // 4. once nothing is going on: the packages (they are replaced under the running server), the
    // screen, then the restart (again if a turn began during the build)
    await waitForQuiet();
    if (depsChanged) {
      save({ step: 'deps' });
      run('deps', npm, ['ci', '--no-audit', '--no-fund', '--include=dev']);
      writeDepsStamp(web);
    }
    save({ step: 'build' });
    buildScreen();
    await waitForQuiet();
    save({ state: 'restarting', step: 'restart' });
    log('restart');
    await stopServer();
  }
  if (!(await waitForServer(180))) {
    const unit = process.env.NARU_SYSTEMD_UNIT || 'naru';
    fail('no-restart', process.platform === 'darwin'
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
