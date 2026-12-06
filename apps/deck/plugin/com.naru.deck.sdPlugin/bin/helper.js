'use strict';
// The administrator helper (apps/deck/helper, docs/specs/deck.md §9.3), plugin side.
// While an administrator window is in front, Windows drops a normal
// program's typed keys and refuses its window switches. The helper runs as administrator and
// does just two things on request: bring a program's window forward, and Win+D.
// Requests are files in %LOCALAPPDATA%\naru\deck-helper: "<id>.req" in, "<id>.res" out.

const fs = require('fs');
const os = require('os');
const path = require('path');

const ALIVE_MS = 20_000; // the helper touches "alive" at least every 5 s

function helperDir(env = process.env) {
  return path.join(env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'naru', 'deck-helper');
}

function createHelper({ dir = helperDir(), now = () => Date.now(), timeoutMs = 2500, pollMs = 40 } = {}) {
  let seq = 0;
  return {
    /** True when the helper said it was alive in the last 20 s. */
    available() {
      try {
        const at = Date.parse(fs.readFileSync(path.join(dir, 'alive'), 'utf8').trim());
        return Number.isFinite(at) && now() - at < ALIVE_MS;
      } catch {
        return false;
      }
    },
    /** One request line; resolves the helper's one-word answer, or null when it did not answer in time. */
    ask(line) {
      const id = `${Date.now()}-${process.pid}-${(seq += 1)}`;
      const req = path.join(dir, `${id}.req`);
      const res = path.join(dir, `${id}.res`);
      try {
        // Written whole, then renamed, so the helper never reads half a request.
        fs.writeFileSync(path.join(dir, `${id}.tmp`), line, 'utf8');
        fs.renameSync(path.join(dir, `${id}.tmp`), req);
      } catch {
        return Promise.resolve(null);
      }
      const end = Date.now() + timeoutMs;
      return new Promise((resolve) => {
        const check = () => {
          let answer = null;
          try { answer = fs.readFileSync(res, 'utf8').trim(); } catch { /* not yet */ }
          if (answer) {
            try { fs.unlinkSync(res); } catch { /* gone */ }
            resolve(answer);
            return;
          }
          if (Date.now() > end) {
            try { fs.unlinkSync(req); } catch { /* taken meanwhile */ }
            resolve(null);
            return;
          }
          setTimeout(check, pollMs);
        };
        setTimeout(check, pollMs);
      });
    },
  };
}

module.exports = { helperDir, createHelper, ALIVE_MS };
