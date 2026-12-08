'use strict';
// naru deck (docs/specs/deck-universal.md §1.3, D1b-2):
// Per-device draw scheduler.
// - 'per-key' devices flush immediately (0 ms latency).
// - 'page-batch' devices (e.g. Ulanzi D200) coalesce rapid state updates into a
//   single debounced flush so USB page writes never pile up.

const DEFAULT_BATCH_MS = 60;

function createDrawScheduler({ batchMs = DEFAULT_BATCH_MS, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const timers = new Map(); // deviceId -> timer handle

  function schedule(deviceId, transport, fn) {
    if (transport !== 'page-batch') {
      cancel(deviceId);
      fn();
      return;
    }
    cancel(deviceId);
    const handle = setTimer(() => {
      timers.delete(deviceId);
      fn();
    }, batchMs);
    timers.set(deviceId, handle);
  }

  function flushNow(deviceId, fn) {
    cancel(deviceId);
    fn();
  }

  function cancel(deviceId) {
    const prev = timers.get(deviceId);
    if (prev !== undefined) {
      clearTimer(prev);
      timers.delete(deviceId);
    }
  }

  function clearAll() {
    for (const handle of timers.values()) clearTimer(handle);
    timers.clear();
  }

  return { schedule, flushNow, cancel, clearAll, pendingCount: () => timers.size };
}

module.exports = { createDrawScheduler, DEFAULT_BATCH_MS };
