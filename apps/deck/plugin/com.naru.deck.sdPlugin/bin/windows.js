'use strict';
// Window keys (docs/specs/deck.md §9.2): a key that shows only while its program runs, e.g. a
// desktop work app. Every few seconds it asks the system which of the keys'
// programs run, without a PowerShell start each time:
//   Windows: tasklist /FI "IMAGENAME eq <name>.exe" — CSV rows start with a quote, the
//            "no tasks" notice does not (whatever the language and code page).
//   macOS:   pgrep -x <name>.

const os = require('os');
const { execFile } = require('child_process');

/** The program's name without folder, quotes or .exe ("C:\\x\\업무프로그램.exe" -> 업무프로그램). */
function programName(value) {
  const raw = String(value ?? '').trim().replace(/^"(.*)"$/, '$1').trim();
  return raw.split(/[\\/]/).pop().replace(/\.exe$/i, '');
}

/** [command, args] that succeeds (exit 0 / quoted CSV row) when the program runs. */
function checkCommand(name, platform = process.platform) {
  if (!name) return null;
  if (platform === 'win32') return ['tasklist', ['/FO', 'CSV', '/NH', '/FI', `IMAGENAME eq ${name}.exe`]];
  if (platform === 'darwin') return ['pgrep', ['-x', name]];
  return null;
}

function isRunning(name, { platform = process.platform, run = execFile } = {}) {
  const command = checkCommand(name, platform);
  if (!command) return Promise.resolve(false);
  return new Promise((resolve) => {
    run(command[0], command[1], { windowsHide: true, timeout: 5000, encoding: 'buffer', cwd: os.homedir() }, (error, stdout) => {
      if (platform === 'win32') resolve(!error && Buffer.from(stdout || '').toString('latin1').trimStart().startsWith('"'));
      else resolve(!error);
    });
  });
}

/**
 * Watches the programs of the window keys on the screen. `set(names)` says which to watch;
 * `onChange(name, running)` fires when one starts or stops (and once for each new name).
 */
function createWatcher({ platform = process.platform, run = execFile, every = 3000, onChange = () => {}, timers = { setInterval, clearInterval } } = {}) {
  const state = new Map(); // name -> running (undefined until the first answer)
  let busy = false;
  let timer = null;
  async function poll() {
    if (busy) return;
    busy = true;
    try {
      for (const name of [...state.keys()]) {
        const running = await isRunning(name, { platform, run });
        if (!state.has(name)) continue; // the key went away meanwhile
        if (state.get(name) !== running) { state.set(name, running); onChange(name, running); }
      }
    } finally { busy = false; }
  }
  return {
    set(names) {
      const want = new Set([...names].map(programName).filter(Boolean));
      for (const name of [...state.keys()]) if (!want.has(name)) state.delete(name);
      let added = false;
      for (const name of want) if (!state.has(name)) { state.set(name, undefined); added = true; }
      if (want.size && !timer) timer = timers.setInterval(poll, every);
      if (!want.size && timer) { timers.clearInterval(timer); timer = null; }
      if (added) return poll();
      return Promise.resolve();
    },
    running: (name) => state.get(programName(name)) === true,
    poll,
    stop() { if (timer) timers.clearInterval(timer); timer = null; },
  };
}

module.exports = { programName, checkCommand, isRunning, createWatcher };
