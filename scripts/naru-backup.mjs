#!/usr/bin/env node
// naru database backup (M6, MILESTONES "백업 확인"). Mac has no Time Machine target and
// Windows has no File History set up, so naru copies its own database every day.
//   node scripts/naru-backup.mjs                 back up now (SQLite online backup, safe while the server runs)
//   node scripts/naru-backup.mjs verify <file>   integrity check + row counts of a backup
//   node scripts/naru-backup.mjs install         run it daily at 04:30 (Mac LaunchAgent / Windows Task Scheduler)
//   node scripts/naru-backup.mjs uninstall
// Keeps the newest 14. The database holds the login, push keys and work cards, so the
// folder is owner-only. Restore: stop the server, copy a backup over DATABASE_PATH
// (~/.cloudcli/auth.db), start it (docs/STATUS.md "백업").
// It also mirrors Claude's conversation history (~/.claude/projects, the JSONL files)
// into <backups>/claude-projects: changed files are copied, nothing is ever deleted
// there, so a session removed or truncated by mistake can be copied back. Same disk —
// it guards against mistakes, not a dead disk.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const web = path.join(repo, 'apps', 'web');
const Database = createRequire(path.join(web, 'package.json'))('better-sqlite3');
const isMac = process.platform === 'darwin';
const isWin = process.platform === 'win32';
const KEEP = 14;
const backupDir = process.env.NARU_BACKUP_DIR || (isMac
  ? path.join(os.homedir(), 'Library', 'Application Support', 'naru', 'backups')
  : path.join(process.env.LOCALAPPDATA || os.homedir(), 'naru', 'backups'));
const envPath = path.join(web, '.env');
const envDb = fs.existsSync(envPath) ? (fs.readFileSync(envPath, 'utf8').match(/^DATABASE_PATH=(.+)$/m) || [])[1] : null;
const dbPath = process.env.DATABASE_PATH || envDb || path.join(os.homedir(), '.cloudcli', 'auth.db');
const claudeProjects = path.join(os.homedir(), '.claude', 'projects');

function verify(file) {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const integrity = db.pragma('integrity_check', { simple: true });
    const count = (table) => { try { return db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n; } catch { return null; } };
    return { integrity, users: count('users'), projects: count('projects'), sessions: count('sessions'), cards: count('board_cards'), schedules: count('scheduled_messages') };
  } finally {
    db.close();
  }
}

/** Copies new or changed files from `from` into `to` (size or mtime differs). Never deletes. */
function mirror(from, to) {
  const stats = { files: 0, copied: 0, bytes: 0 };
  if (!fs.existsSync(from)) return stats;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const source = path.join(dir, entry.name);
      const target = path.join(to, path.relative(from, source));
      if (entry.isDirectory()) { walk(source); continue; }
      if (!entry.isFile()) continue;
      stats.files += 1;
      const src = fs.statSync(source);
      const dst = fs.existsSync(target) ? fs.statSync(target) : null;
      // utimes keeps whole milliseconds, so compare with a little slack.
      if (dst && dst.size === src.size && Math.abs(dst.mtimeMs - src.mtimeMs) < 2) continue;
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      fs.copyFileSync(source, target);
      fs.utimesSync(target, src.atime, src.mtime);
      stats.copied += 1;
      stats.bytes += src.size;
    }
  };
  walk(from);
  return stats;
}

async function backup() {
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  if (!isWin) fs.chmodSync(backupDir, 0o700);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const target = path.join(backupDir, `auth-${stamp}.db`);
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    await db.backup(target);
  } finally {
    db.close();
  }
  if (!isWin) fs.chmodSync(target, 0o600);
  const result = verify(target);
  if (result.integrity !== 'ok') throw new Error(`backup failed its integrity check: ${result.integrity}`);
  const old = fs.readdirSync(backupDir).filter((f) => /^auth-.*\.db$/.test(f)).sort().reverse().slice(KEEP);
  for (const f of old) fs.rmSync(path.join(backupDir, f));
  const history = mirror(claudeProjects, path.join(backupDir, 'claude-projects'));
  console.log(JSON.stringify({ backup: target, ...result, removed: old.length, claudeProjects: history }));
}

function install() {
  const node = process.execPath;
  const script = fileURLToPath(import.meta.url);
  if (isMac) {
    const label = 'com.claude.naru.backup';
    const support = path.join(os.homedir(), 'Library', 'Application Support', 'naru');
    const run = path.join(support, 'run-backup.sh');
    const plist = path.join(os.homedir(), 'Library', 'LaunchAgents', `${label}.plist`);
    const logs = path.join(os.homedir(), 'Library', 'Logs', 'naru');
    fs.mkdirSync(support, { recursive: true });
    fs.mkdirSync(logs, { recursive: true });
    // /bin/bash runs node as a child, like the server, so the Documents (TCC) grant applies.
    fs.writeFileSync(run, `#!/bin/bash\n# Generated by scripts/naru-backup.mjs install.\n"${node}" "${script}"\n`, { mode: 0o700 });
    fs.writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>${run}</string></array>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>4</integer><key>Minute</key><integer>30</integer></dict>
  <key>StandardOutPath</key><string>${path.join(logs, 'backup.log')}</string>
  <key>StandardErrorPath</key><string>${path.join(logs, 'backup.log')}</string>
</dict>
</plist>
`);
    const domain = `gui/${process.getuid()}`;
    try { execFileSync('launchctl', ['bootout', `${domain}/${label}`], { stdio: 'ignore' }); } catch { /* not loaded */ }
    execFileSync('launchctl', ['bootstrap', domain, plist]);
    console.log(`installed ${label} (daily 04:30)`);
  } else if (isWin) {
    // conhost --headless gives node a console nobody sees, like the server task (naru-server-windows.ps1):
    // started straight from the task, node.exe opened a terminal window every morning (2026-12-10, d3).
    const command = `$a = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument '--headless "${node}" "${script}"'; $t = New-ScheduledTaskTrigger -Daily -At 4:30am; $s = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries; Register-ScheduledTask -TaskName 'naru-backup' -Action $a -Trigger $t -Settings $s -Force | Out-Null; 'installed naru-backup (daily 04:30)'`;
    console.log(execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', windowsHide: true }).trim());
  } else {
    throw new Error('install is for macOS and Windows; use cron elsewhere');
  }
}

function uninstall() {
  if (isMac) {
    const label = 'com.claude.naru.backup';
    try { execFileSync('launchctl', ['bootout', `gui/${process.getuid()}/${label}`], { stdio: 'ignore' }); } catch { /* not loaded */ }
    fs.rmSync(path.join(os.homedir(), 'Library', 'LaunchAgents', `${label}.plist`), { force: true });
  } else if (isWin) {
    execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', "Unregister-ScheduledTask -TaskName 'naru-backup' -Confirm:$false"], { windowsHide: true });
  }
  console.log('removed');
}

const [command, file] = process.argv.slice(2);
if (!command) await backup();
else if (command === 'verify') console.log(JSON.stringify(verify(file)));
else if (command === 'install') install();
else if (command === 'uninstall') uninstall();
else { console.error('usage: naru-backup.mjs [verify <file> | install | uninstall]'); process.exit(2); }
