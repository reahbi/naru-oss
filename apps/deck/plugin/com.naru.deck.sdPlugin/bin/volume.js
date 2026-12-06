'use strict';
// Knob 4 = the system volume (docs/specs/deck.md §8), on the user's own screen and the naru screen.
//   Windows: volume.ps1 stays running (Core Audio over COM); one line in, one "vol <level> <muted>" out.
//   macOS:   osascript per change.
// A turn moves a target at once (the strip shows it); the device follows at most every SEND_MS,
// so a fast spin is a few writes, not one per tick.

const path = require('path');
const { spawn, execFile } = require('child_process');

const STEP = 2;
const SEND_MS = 60;

function createVolume({ platform = process.platform, run = spawn, exec = execFile, log = () => {}, onChange = () => {} } = {}) {
  let state = null; // { level, muted }
  let target = null;
  let shown = null; // the level last shown, used for the next tick until the device's answer settles
  let shownAt = 0;
  let timer = null;
  let ps = null;
  let buf = '';

  const accept = (line) => {
    const m = /^vol (\d+) ([01])/.exec(line.trim());
    if (m) { state = { level: Number(m[1]), muted: m[2] === '1' }; onChange(state); }
    else if (line.trim()) log('volume', line.trim().slice(0, 160));
  };

  function windows(command) {
    if (!ps || ps.exitCode !== null || ps.killed) {
      ps = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'volume.ps1')], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      buf = '';
      ps.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { accept(buf.slice(0, i)); buf = buf.slice(i + 1); } });
      ps.stderr.on('data', (d) => log('volume stderr', String(d).trim().slice(0, 160)));
      ps.on('error', (error) => { log('volume', String(error)); ps = null; });
      ps.on('exit', () => { ps = null; });
    }
    ps.stdin.write(`${command}\n`);
  }

  function mac(command, value) {
    const script = command === 'set' ? `set volume output volume ${value} without output muted`
      : command === 'mute' ? 'set volume output muted not (output muted of (get volume settings))' : '';
    const read = 'set s to get volume settings\nreturn ((output volume of s) as text) & " " & ((output muted of s) as text)';
    exec('osascript', ['-e', `${script}\n${read}`], (error, out) => {
      if (error) { log('volume', String(error).slice(0, 160)); return; }
      const [level, muted] = String(out).trim().split(' ');
      accept(`vol ${Number(level) || 0} ${muted === 'true' ? 1 : 0}`);
    });
  }

  function send(command, value) {
    if (platform === 'win32') windows(value === undefined ? command : `${command} ${value}`);
    else if (platform === 'darwin') mac(command, value);
    else log('volume: no system volume on', platform);
  }

  return {
    get state() { return state; },
    /** Reads the current level (call once at start; answers come through onChange). */
    refresh() { send('get'); },
    /** One knob turn of `ticks`; returns the level to show now. */
    turn(ticks) {
      const recent = Date.now() - shownAt < 1500 ? shown : null;
      const from = target ?? recent ?? state?.level ?? 50;
      target = Math.max(0, Math.min(100, from + Math.sign(ticks) * Math.max(1, Math.abs(ticks)) * STEP));
      shown = target;
      shownAt = Date.now();
      if (!timer) {
        timer = setTimeout(() => { timer = null; const v = target; target = null; send('set', v); }, SEND_MS);
      }
      return target;
    },
    toggleMute() { send('mute'); },
    close() { try { ps?.stdin.end(); ps?.kill(); } catch { /* gone */ } },
  };
}

module.exports = { createVolume, STEP, SEND_MS };
