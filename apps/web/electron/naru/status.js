// naru desktop (M3, multi-machine §3): every few seconds, each computer's
// health and what is waiting on it, for the computer button's dot and badge — also for
// computers whose tab was never opened.
import { fetchJson } from './localServer.js';

const POLL_MS = 5_000;

export class ComputerStatusPoller {
  constructor({ getHosts, getToken, onUpdate }) {
    this.getHosts = getHosts;
    this.getToken = getToken;
    this.onUpdate = onUpdate;
    this.state = new Map(); // hostId -> { online, pendingApprovals, runningSessions }
    this.timer = null;
  }

  start() {
    void this.pollAll();
    this.timer = setInterval(() => void this.pollAll(), POLL_MS);
  }

  stop() {
    clearInterval(this.timer);
  }

  snapshot() {
    return Object.fromEntries(this.state);
  }

  async pollAll() {
    const hosts = this.getHosts().filter((host) => host.url);
    await Promise.all(hosts.map((host) => this.poll(host)));
    this.onUpdate(this.snapshot());
  }

  async poll(host) {
    const health = await fetchJson(`${host.url}/health`, { timeoutMs: 2500 });
    if (!health) {
      this.state.set(host.id, { online: false, pendingApprovals: 0, runningSessions: 0 });
      return;
    }
    const token = await this.getToken(host);
    const status = token
      ? await fetchJson(`${host.url}/api/computer/status?scope=local`, { timeoutMs: 2500, headers: { Authorization: `Bearer ${token}` } })
      : null;
    this.state.set(host.id, {
      online: true,
      pendingApprovals: Number(status?.pendingApprovals ?? 0),
      runningSessions: Number(status?.runningSessions ?? 0),
    });
  }
}
