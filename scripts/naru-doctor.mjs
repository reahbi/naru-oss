#!/usr/bin/env node
// naru doctor (M6): checks this computer's naru setup and prints what to fix.
//   node scripts/naru-doctor.mjs            (Mac or Windows; exit code 1 when something failed)
// Checks: server up and bound to 127.0.0.1 only, the service (launchd / Task Scheduler),
// sleep off, Tailscale running, `tailscale serve` tailnet-only with no funnel, .env
// (HOST, no VITE_IS_PLATFORM), Claude login, voice backend, recent database backup and
// conversation-history mirror, (Mac hub) a phone subscribed to web push, and the side browser
// (a browser to drive, playwright-core, the browser tools switched on; advisory).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isMac = process.platform === 'darwin';
const isWin = process.platform === 'win32';
const results = [];
// advisory: shown with ⚠ but not counted as a failure (good to have, not needed for a first single-computer install).
const check = (name, ok, detail, fix, advisory = false) => results.push({ name, ok, detail, fix, advisory });
const run = (cmd, args, opts = {}) => {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000, ...opts });
  } catch (error) {
    return error.stdout ? String(error.stdout) : null;
  }
};
const powershell = (script) => run('powershell', ['-NoProfile', '-NonInteractive', '-Command', script]);
const readEnv = () => {
  const file = path.join(repo, 'apps', 'web', '.env');
  if (!fs.existsSync(file)) return {};
  return Object.fromEntries(fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
};
const env = readEnv();
const webRequire = createRequire(path.join(repo, 'apps', 'web', 'package.json'));
const dbPath = env.DATABASE_PATH || path.join(os.homedir(), '.cloudcli', 'auth.db');
// Opens naru's database read-only for one query; null when it cannot be read.
const readDb = (query) => {
  try {
    const Database = webRequire('better-sqlite3');
    const db = new Database(dbPath, { readonly: true, fileMustExist: true });
    try { return query(db); } finally { db.close(); }
  } catch {
    return null;
  }
};

// 1. server
const port = Number(env.SERVER_PORT || 3001);
let health = null;
try {
  health = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(5000) }).then((r) => r.status);
} catch { /* down */ }
check('server answers on 127.0.0.1', health === 200, health ? `HTTP ${health}` : 'no answer', isMac ? 'launchctl kickstart -k gui/$(id -u)/com.claude.naru' : 'schtasks /Run /TN naru');

const listeners = isMac
  ? (run('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN']) || '').split('\n').slice(1).map((l) => l.trim().split(/\s+/)[8]).filter(Boolean)
  : isWin ? (powershell(`(Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue).LocalAddress`) || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
const openToAll = listeners.some((a) => /^\*|0\.0\.0\.0|^\[?::\]?(:|$)/.test(a));
check('server is not open to the network', listeners.length > 0 && !openToAll, listeners.join(', ') || 'not listening', 'set HOST=127.0.0.1 in apps/web/.env and restart');
check('.env: HOST=127.0.0.1 and VITE_IS_PLATFORM off', (env.HOST ?? '127.0.0.1') === '127.0.0.1' && !env.VITE_IS_PLATFORM, `HOST=${env.HOST ?? '(unset: 127.0.0.1)'}${env.VITE_IS_PLATFORM ? ', VITE_IS_PLATFORM set' : ''}`, 'HOST=127.0.0.1, remove VITE_IS_PLATFORM (it turns auth off)');

// 2. service
if (isMac) {
  const job = run('launchctl', ['print', `gui/${process.getuid()}/com.claude.naru`]) || '';
  check('service com.claude.naru (launchd)', /state = running/.test(job), (job.match(/state = \w+/) || ['not loaded'])[0], 'scripts/naru-server-launchd.sh install');
} else if (isWin) {
  const state = (powershell('(Get-ScheduledTask -TaskName naru -ErrorAction SilentlyContinue).State') || '').trim();
  check('service "naru" (Task Scheduler)', state === 'Running', state || 'missing', 'scripts\\naru-server-windows.ps1 install');
}

// 3. sleep
if (isMac) {
  const pm = run('pmset', ['-g']) || '';
  const sleep = (pm.match(/^\s*sleep\s+(\d+)/m) || [])[1];
  check('Mac does not sleep', sleep === '0', `sleep ${sleep ?? '?'}`, 'sudo pmset -a sleep 0 (or System Settings > Energy: prevent sleep)', true);
} else if (isWin) {
  const q = powershell('powercfg /q SCHEME_CURRENT SUB_SLEEP STANDBYIDLE') || '';
  const ac = (q.match(/(?:AC|교류)[^:]*:\s*0x([0-9a-f]+)/i) || [])[1];
  check('Windows does not sleep on AC', ac !== undefined && parseInt(ac, 16) === 0, ac === undefined ? 'unknown' : `standby after ${parseInt(ac, 16)} s`, 'powercfg /change standby-timeout-ac 0', true);
}

// 4. tailscale
const tsApp = isMac ? '/Applications/Tailscale.app/Contents/MacOS/Tailscale' : isWin ? 'C:\\Program Files\\Tailscale\\tailscale.exe' : null;
const tsBin = tsApp && fs.existsSync(tsApp) ? tsApp : 'tailscale';
// Tailscale is only needed to reach naru from other devices: until NARU_TS_HOST is set, its checks are advisory.
const tsWanted = Boolean(env.NARU_TS_HOST);
const tsStatus = (() => { try { return JSON.parse(run(tsBin, ['status', '--json']) || 'null'); } catch { return null; } })();
check('Tailscale running and online', tsStatus?.BackendState === 'Running' && tsStatus?.Self?.Online !== false, tsStatus ? `${tsStatus.BackendState}, ${tsStatus.Self?.DNSName ?? ''}` : 'no answer', 'open Tailscale and log in', !tsWanted);
const serve = (() => { try { return JSON.parse(run(tsBin, ['serve', 'status', '--json']) || 'null'); } catch { return null; } })();
const funnel = serve && serve.AllowFunnel && Object.values(serve.AllowFunnel).some(Boolean);
check('tailscale funnel is off', !funnel, funnel ? 'FUNNEL ON — naru is reachable from the internet' : 'off', `${isWin ? 'tailscale' : tsBin} funnel reset`);
const handlers = serve?.Web ? Object.values(serve.Web).flatMap((web) => Object.entries(web.Handlers || {}).map(([p, h]) => `${p}->${h.Proxy}`)) : [];
check('tailscale serve proxies to the local server', handlers.some((h) => h.startsWith('/->') && h.includes(`127.0.0.1:${port}`)), handlers.join(', ') || 'none', `${isWin ? 'tailscale' : tsBin} serve --bg ${port}`, !tsWanted);

// 5. AI CLI availability (at least one of Claude Code, Codex, or Gemini agy)
const claudeBin = env.CLAUDE_CLI_PATH || process.env.CLAUDE_CLI_PATH || 'claude';
const agyBin = env.AGY_PATH || process.env.AGY_PATH || 'agy';
const runCli = (bin, args) => run(isWin && /\s/.test(bin) ? `"${bin}"` : bin, args, { shell: isWin });
const claudeAuth = (() => { try { return JSON.parse(runCli(claudeBin, ['auth', 'status', '--json']) || 'null'); } catch { return null; } })();
const claudeOk = claudeAuth?.loggedIn === true;
const codexVer = (runCli('codex', ['--version']) || '').trim().split(/\r?\n/)[0] || '';
const agyVer = (runCli(agyBin, ['--version']) || '').trim().split(/\r?\n/)[0] || '';
const readyAis = [
  ...(claudeOk ? ['Claude Code (logged in)'] : []),
  ...(codexVer ? [`Codex (${codexVer})`] : []),
  ...(agyVer ? [`Gemini (${agyVer})`] : []),
];
const aiDetail = readyAis.length
  ? readyAis.join(', ')
  : claudeAuth ? 'Claude Code logged out; no Codex or Gemini CLI found' : 'none found (claude / codex / agy)';
check('at least one AI CLI ready (Claude, Codex, or Gemini)', readyAis.length > 0, aiDetail, 'sign in to Claude Code (`claude auth login`), or install Codex / Gemini (`agy`)');
if (claudeAuth && !claudeOk && readyAis.length > 0) {
  check('Claude Code logged in', false, 'installed but logged out', 'claude auth login', true);
}

// 6. voice backend
if (env.VOICE_API_BASE_URL) {
  let voice = null;
  try {
    voice = await fetch(`${env.VOICE_API_BASE_URL.replace(/\/v1\/?$/, '')}/health`, { signal: AbortSignal.timeout(8000) }).then((r) => r.status);
  } catch { /* down */ }
  check('voice backend answers', voice === 200, `${env.VOICE_API_BASE_URL} -> ${voice ?? 'no answer'}`, isMac ? 'scripts/naru-voice-launchd.sh install' : isWin ? 'scripts\\naru-voice-windows.ps1 install (or status)' : 'check the voice backend in apps/web/.env');
}

// 7. backup
const backupDir = process.env.NARU_BACKUP_DIR || (isMac ? path.join(os.homedir(), 'Library', 'Application Support', 'naru', 'backups') : path.join(process.env.LOCALAPPDATA || os.homedir(), 'naru', 'backups'));
const backups = fs.existsSync(backupDir) ? fs.readdirSync(backupDir).filter((f) => f.endsWith('.db')).map((f) => fs.statSync(path.join(backupDir, f)).mtimeMs) : [];
const newest = backups.length ? Math.max(...backups) : 0;
const ageH = newest ? (Date.now() - newest) / 3_600_000 : Infinity;
check('database backup in the last 26 hours', ageH < 26, newest ? `${ageH.toFixed(1)} h ago, ${backups.length} kept in ${backupDir}` : `none in ${backupDir}`, 'node scripts/naru-backup.mjs (and install its daily schedule)', true);
const historyMirror = path.join(backupDir, 'claude-projects');
check('conversation history (~/.claude/projects) mirrored', fs.existsSync(historyMirror), fs.existsSync(historyMirror) ? historyMirror : 'no mirror yet', 'node scripts/naru-backup.mjs', true);

// 8. push notifications (only advisory once Tailscale remote access is configured on a Mac hub)
if (isMac && tsWanted) {
  const subscriptions = readDb((db) => db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get().n);
  check('a device is subscribed to push notifications', subscriptions > 0, subscriptions === null ? 'database not readable' : `${subscriptions} subscription(s)`, 'Settings > Notifications > Enable notifications', true);
}

// 9. side browser (naru-kit §4.6). Advisory: naru runs without it, Claude just has no browser of its own.
// Same search order as the server (naru-chrome.runtime.ts): NARU_CHROME_PATH, Chrome, Edge, Playwright Chromium.
let playwright = null;
let playwrightVersion = null;
try {
  playwright = webRequire('playwright-core');
  playwrightVersion = webRequire('playwright-core/package.json').version;
} catch { /* not installed */ }
check('Playwright (playwright-core) installed', Boolean(playwright), playwright ? `playwright-core ${playwrightVersion}` : 'missing', 'cd apps/web && npm install', true);
const home = os.homedir();
const browserCandidates = [
  ...[env.NARU_CHROME_PATH || process.env.NARU_CHROME_PATH].filter(Boolean).map((file) => ['NARU_CHROME_PATH', file]),
  ...(isMac ? [
    ['Chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
    ['Chrome', path.join(home, 'Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome')],
    ['Edge', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
    ['Edge', path.join(home, 'Applications', 'Microsoft Edge.app', 'Contents', 'MacOS', 'Microsoft Edge')],
  ] : isWin ? [
    ...[process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean).map((base) => ['Chrome', path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe')]),
    ...[process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)']].filter(Boolean).map((base) => ['Edge', path.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe')]),
  ] : [
    ['Chrome', '/usr/bin/google-chrome'], ['Chrome', '/usr/bin/google-chrome-stable'], ['Chrome', '/opt/google/chrome/chrome'],
    ['Edge', '/usr/bin/microsoft-edge'], ['Edge', '/usr/bin/microsoft-edge-stable'], ['Edge', '/opt/microsoft/msedge/msedge'],
  ]),
  ...(() => { try { return [['Playwright Chromium', playwright?.chromium?.executablePath?.()]].filter(([, file]) => file); } catch { return []; } })(),
];
const browser = browserCandidates.find(([, file]) => fs.existsSync(file));
check('a browser for the side browser (Chrome, Edge or Chromium)', Boolean(browser), browser ? `${browser[0]}: ${browser[1]}` : 'none found', isWin ? 'install Google Chrome (or repair Microsoft Edge)' : 'install Google Chrome or Microsoft Edge, or: cd apps/web && npx playwright-core install chromium', true);
// A stored value wins; without one the server switches the tools on when it finds a browser.
const storedBrowser = readDb((db) => db.prepare('SELECT value FROM app_config WHERE key = ?').get('browser_use_settings')?.value ?? '');
const browserOn = storedBrowser === null ? null : storedBrowser === '' ? Boolean(browser) : (() => { try { return JSON.parse(storedBrowser).enabled === true; } catch { return Boolean(browser); } })();
check('browser tools switched on', browserOn === true, browserOn === null ? 'database not readable' : `${browserOn ? 'on' : 'off'}${storedBrowser === '' ? ' (default)' : ''}`, 'naru Settings > Plugins > Browser: switch it on', true);

// report
let failed = 0;
for (const r of results) {
  if (!r.ok && !r.advisory) failed += 1;
  console.log(`${r.ok ? '✓' : r.advisory ? '⚠' : '✗'} ${r.name} — ${r.detail}${r.ok ? '' : `\n    fix: ${r.fix}`}`);
}
console.log(failed ? `\n${failed} problem(s).` : '\nall good.');
process.exit(failed ? 1 : 0);
