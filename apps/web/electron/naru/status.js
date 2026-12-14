// naru desktop (M3, multi-machine §3): every few seconds, each computer's
// health and what is waiting on it, for the computer button's dot and badge — also for
// computers whose tab was never opened.
const POLL_MS = 5_000;
const QUIET_POLL_MS = 20_000;

export class ComputerStatusPoller {
  constructor({ getHosts, getToken, onUpdate, fetchJson, isQuiet = () => false, shouldAlwaysNotify = () => false }) {
    this.getHosts = getHosts;
    this.getToken = getToken;
    this.onUpdate = onUpdate;
    this.fetchJson = fetchJson;
    this.isQuiet = isQuiet;
    this.shouldAlwaysNotify = shouldAlwaysNotify;
    this.state = new Map(); // hostId -> { online, pendingApprovals, runningSessions }
    this.lastSnapshotJson = null;
    this.timer = null;
    this.stopped = false;
  }

  start() {
    this.stopped = false;
    void this.pollAll().finally(() => this.scheduleNext());
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.timer = null;
  }

  scheduleNext() {
    if (this.stopped) return;
    clearTimeout(this.timer);
    const delay = this.isQuiet() ? QUIET_POLL_MS : POLL_MS;
    this.timer = setTimeout(() => {
      void this.pollAll().finally(() => this.scheduleNext());
    }, delay);
  }

  snapshot() {
    return Object.fromEntries(this.state);
  }

  async pollAll() {
    const hosts = this.getHosts().filter((host) => host.url);
    const activeIds = new Set(hosts.map((host) => host.id));
    for (const id of this.state.keys()) {
      if (!activeIds.has(id)) this.state.delete(id);
    }
    await Promise.all(hosts.map((host) => this.poll(host)));
    const next = this.snapshot();
    const nextJson = JSON.stringify(next);
    if (nextJson !== this.lastSnapshotJson || this.shouldAlwaysNotify()) {
      this.lastSnapshotJson = nextJson;
      this.onUpdate(next);
    }
  }

  async poll(host) {
    // naru (perf-lightweight): when a token is available, query `/api/computer/status?scope=local`
    // directly in 1 roundtrip instead of hitting `/health` first every 5 s. Fall back to `/health`
    // only when there is no token or status fails, so signed-out online hosts still show online.
    const token = await this.getToken(host);
    if (token) {
      const status = await this.fetchJson(`${host.url}/api/computer/status?scope=local`, {
        timeoutMs: 2500,
        headers: { Authorization: `Bearer ${token}` },
      });
      if (status) {
        this.state.set(host.id, {
          online: true,
          pendingApprovals: Number(status.pendingApprovals ?? 0),
          runningSessions: Number(status.runningSessions ?? 0),
        });
        return;
      }
    }
    const health = await this.fetchJson(`${host.url}/health`, { timeoutMs: 2500 });
    if (!health) {
      this.state.set(host.id, { online: false, pendingApprovals: 0, runningSessions: 0 });
      return;
    }
    this.state.set(host.id, { online: true, pendingApprovals: 0, runningSessions: 0 });
  }
}
