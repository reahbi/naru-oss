#!/usr/bin/env node
// Restart this computer's naru server (M6 "drain restart").
//   <password> | node scripts/naru-restart.mjs --drain [--timeout 30]
//       waits until no turn is running and nothing waits for approval, then restarts
//   node scripts/naru-restart.mjs            restart now (interrupted turns are resumed by turn recovery)
// The password comes on stdin only (Mac: security find-generic-password -s naru -a <account> -w |).
// Mac: launchctl kickstart -k (LaunchAgent com.claude.naru). Windows: stops the server
// process; the "naru" task's loop starts it again in 5 s.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

import { restartLinux } from './naru-update.mjs';
// The login name: NARU_USER, else NARU_USER= in apps/web/.env, else 'admin'.
const envUser = (() => { try { return /^NARU_USER=(.+)$/m.exec(fs.readFileSync(new URL('../apps/web/.env', import.meta.url), 'utf8'))?.[1].trim(); } catch { return undefined; } })();

const args = process.argv.slice(2);
const drain = args.includes('--drain');
const timeoutMin = Number(args[args.indexOf('--timeout') + 1]) || 30;
const base = `http://127.0.0.1:${process.env.SERVER_PORT || 3001}`;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Windows: stop whatever listens on the port. Get-NetTCPConnection sometimes
// returns nothing for a port that is listening (DESKTOP-ABC1234, 2026-11-02:
// the update built the new code, then its restart stopped nothing), so netstat
// is asked too. Its state column is localized; a listening row is the one whose
// remote end is 0.0.0.0:0. Nothing listening is not an error: the server may
// already be down (2026-11-03, on a Windows PC: a restart a moment earlier made the update's
// "stop the server for npm ci" fail, and the update died holding the pause file).
const stopWindowsListener = (listenPort) => execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `
$ids = @(Get-NetTCPConnection -LocalPort ${listenPort} -State Listen -ErrorAction SilentlyContinue | ForEach-Object { $_.OwningProcess })
if ($ids.Count -eq 0) { $ids = @(netstat -ano -p TCP | Select-String '^\\s*TCP\\s+\\S+:${listenPort}\\s+0\\.0\\.0\\.0:0\\s' | ForEach-Object { ($_.Line.Trim() -split '\\s+')[-1] }) }
if ($ids.Count -eq 0) { 'nothing listens on port ${listenPort}'; exit 0 }
$ids | Select-Object -Unique | ForEach-Object { Stop-Process -Id $_ -Force }
`], { windowsHide: true });

if (drain) {
  const password = await new Promise((resolve) => { let d = ''; process.stdin.on('data', (c) => { d += c; }).on('end', () => resolve(d.trim())); });
  const { token } = await (await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: process.env.NARU_USER || envUser || 'admin', password }) })).json();
  if (!token) { console.error('login failed'); process.exit(1); }
  const until = Date.now() + timeoutMin * 60_000;
  for (;;) {
    const status = await (await fetch(`${base}/api/computer/status`, { headers: { authorization: `Bearer ${token}` } })).json();
    if (!status.runningSessions && !status.pendingApprovals) { log('idle — restarting'); break; }
    if (Date.now() > until) { console.error(`still busy after ${timeoutMin} min (running ${status.runningSessions}, waiting ${status.pendingApprovals}); not restarting`); process.exit(2); }
    log(`waiting: ${status.runningSessions} running, ${status.pendingApprovals} waiting for approval`);
    await sleep(5000);
  }
}

if (process.platform === 'darwin') {
  execFileSync('launchctl', ['kickstart', '-k', `gui/${process.getuid()}/${process.env.NARU_SERVICE_LABEL || 'com.claude.naru'}`], { windowsHide: true });
} else if (process.platform === 'win32') {
  stopWindowsListener(process.env.SERVER_PORT || 3001);
} else if (process.platform === 'linux') {
  restartLinux({ onLog: (line) => log(line), onFail: (message) => { console.error(message); process.exit(2); } });
} else {
  console.error('restart is for macOS, Windows, and Linux'); process.exit(2);
}
for (let i = 0; i < 60; i += 1) {
  await sleep(1000);
  try {
    if ((await fetch(`${base}/health`)).ok) { log('server is back'); process.exit(0); }
  } catch { /* starting */ }
}
console.error('server did not come back within 60 s'); process.exit(1);
