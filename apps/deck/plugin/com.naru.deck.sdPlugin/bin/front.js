'use strict';
// "Open or bring forward" key (docs/specs/deck.md §9.1): Elgato's own Open action starts the
// program every time, so a browser key opened a new window on each press. This one brings the
// program's most recent window forward when it is open, and starts it only when it is not (or
// when that window is already in front — a second press still gives a new window).
//   Windows: front.ps1 (Win32 window search + the foreground trick), no console window. The `window`
//   setting limits it to one window title (KakaoTalk's main window "카카오톡", not the last chat room).
//   macOS:   `open -a` already does exactly this.
// Window keys (§9.2) pass onlyFront: bring the program forward, never start it.

const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const DEFAULTS = {
  win32: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  darwin: 'Microsoft Edge',
};

/** The program a key opens: its `path` setting (quotes as Elgato's Open action writes them), else Edge. */
function targetOf(settings, platform = process.platform) {
  const raw = typeof settings?.path === 'string' ? settings.path.trim().replace(/^"(.*)"$/, '$1').trim() : '';
  return raw || DEFAULTS[platform] || '';
}

/** The window title a key is limited to (`window` setting), or '' for the program's most recent window. */
function windowOf(settings) {
  return typeof settings?.window === 'string' ? settings.window.trim() : '';
}

/** [command, args] for one press, or null when this platform has no way to do it. */
function commandFor(target, platform = process.platform, { onlyFront = false, title = '' } = {}) {
  if (!target) return null;
  if (platform === 'win32') {
    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'front.ps1')];
    if (onlyFront) args.push('-OnlyFront');
    args.push('-Exe', target);
    if (title) args.push('-Title', title);
    return ['powershell.exe', args];
  }
  // `open -a` on a running program only brings it forward; the caller presses only while it runs.
  if (platform === 'darwin') return ['open', ['-a', target]];
  return null;
}

/**
 * Show the desktop the way Win+D does, but through Explorer (Shell.Application.ToggleDesktop):
 * Elgato's own hotkey sends Win+D as typed keys, and Windows drops typed keys from a normal
 * program while an administrator window is in front.
 */
function desktopCommand(platform = process.platform) {
  if (platform === 'win32') return ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'desktop.ps1')]];
  return null;
}

/**
 * Runs one press; a press while the previous one still runs is dropped (a double tap is not two windows).
 * On Windows, when the administrator helper is running (§9.3), switching windows and Win+D go
 * through it; starting a program never does (that stays here, with normal rights). Without the
 * helper, or when it does not answer, the old way (front.ps1 / desktop.ps1) runs.
 */
function createFront({ platform = process.platform, run = spawn, log = () => {}, commandOf, helper = null } = {}) {
  let busy = false;
  const runCommand = (command, exe, done) => {
    let out = '';
    // Not the plugin folder: a program started from here would keep it as its current folder,
    // and Windows then refuses to move that folder when Elgato updates the plugin.
    const child = run(command[0], command[1], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], cwd: os.homedir() });
    child.stdout?.on('data', (d) => { out += d; });
    child.stderr?.on('data', (d) => { out += d; });
    const finish = (code) => { log('front', exe, code, out.trim().slice(0, 200)); done(); };
    child.on('error', (error) => finish(String(error)));
    child.on('close', finish);
  };
  return function press(settings, { onlyFront = false, target } = {}) {
    if (busy) return false;
    const exe = commandOf ? 'desktop' : target || targetOf(settings, platform);
    const title = commandOf ? '' : windowOf(settings);
    const command = commandOf ? commandOf(platform) : commandFor(exe, platform, { onlyFront, title });
    if (!command) { log('front: nothing to open on', platform); return false; }
    busy = true;
    const release = () => { busy = false; };
    if (platform === 'win32' && helper?.available()) {
      helper.ask(commandOf ? 'desktop' : ['front', exe, title].join('\t')).then((answer) => {
        log('front', exe, 'helper', answer ?? 'no answer');
        // No window to bring forward: an app key starts the program here (normal rights).
        if (answer === null || (answer === 'none' && !onlyFront && !commandOf)) runCommand(command, exe, release);
        else release();
      });
      return true;
    }
    runCommand(command, exe, release);
    return true;
  };
}

module.exports = { targetOf, windowOf, commandFor, desktopCommand, createFront, DEFAULTS };
