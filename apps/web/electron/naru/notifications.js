// naru desktop (M3, multi-machine §6): one /desktop-notifications socket per
// computer in hosts.json, from the main process (no Origin header). Each
// notification becomes an OS notification; clicking opens that computer's tab
// on the session. The device id is fixed per install (no cloud account).
import os from 'node:os';

import { Notification, net } from 'electron';
import WebSocket from 'ws';

const RECONNECT_MIN_MS = 2_000;
const RECONNECT_MAX_MS = 60_000;

export class DesktopNotifications {
  constructor({ deviceId, appVersion, getToken, onOpenSession, onEvent }) {
    this.deviceId = deviceId;
    this.appVersion = appVersion;
    this.getToken = getToken;
    this.onOpenSession = onOpenSession;
    this.onEvent = onEvent || (() => {});
    this.connections = new Map(); // hostId -> { ws, url, retryMs, timer, enabled }
  }

  /** Keeps exactly one socket per given host ({ id, name, url }). */
  sync(hosts) {
    const wanted = new Map(hosts.filter((host) => host.url).map((host) => [host.id, host]));
    for (const [hostId, connection] of this.connections) {
      const host = wanted.get(hostId);
      if (!host || host.url !== connection.url) {
        this.close(hostId);
      }
    }
    for (const host of wanted.values()) {
      if (!this.connections.has(host.id)) {
        this.connect(host);
      }
    }
  }

  close(hostId) {
    const connection = this.connections.get(hostId);
    if (!connection) return;
    clearTimeout(connection.timer);
    connection.closed = true;
    try { connection.ws?.close(); } catch { /* already gone */ }
    this.connections.delete(hostId);
  }

  closeAll() {
    for (const hostId of [...this.connections.keys()]) this.close(hostId);
  }

  async enableEndpoint(host, token) {
    try {
      await net.fetch(`${host.url}/api/notifications/endpoints/current`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel: 'desktop', endpointId: this.deviceId, label: `naru desktop · ${os.hostname()}`, enabled: true }),
      });
    } catch {
      // retried on the next connect
    }
  }

  connect(host) {
    const connection = { url: host.url, retryMs: RECONNECT_MIN_MS, ws: null, timer: null, closed: false };
    this.connections.set(host.id, connection);
    const open = async () => {
      if (connection.closed) return;
      const token = await this.getToken(host);
      if (!token) {
        this.scheduleRetry(host, connection);
        return;
      }
      if (!connection.endpointEnabled) {
        await this.enableEndpoint(host, token);
        connection.endpointEnabled = true;
      }
      const wsUrl = `${host.url.replace(/^http/, 'ws')}/desktop-notifications?token=${encodeURIComponent(token)}`;
      const ws = new WebSocket(wsUrl);
      connection.ws = ws;
      ws.on('open', () => {
        connection.retryMs = RECONNECT_MIN_MS;
        ws.send(JSON.stringify({ type: 'register', deviceId: this.deviceId, label: `naru desktop · ${os.hostname()}`, platform: process.platform, appVersion: this.appVersion }));
        this.onEvent({ hostId: host.id, type: 'connected' });
      });
      ws.on('message', (raw) => this.handleMessage(host, ws, raw));
      ws.on('close', () => {
        this.onEvent({ hostId: host.id, type: 'disconnected' });
        this.scheduleRetry(host, connection);
      });
      ws.on('error', () => { /* close follows */ });
    };
    connection.reopen = open;
    void open();
  }

  scheduleRetry(host, connection) {
    if (connection.closed) return;
    clearTimeout(connection.timer);
    connection.timer = setTimeout(() => void connection.reopen(), connection.retryMs);
    connection.retryMs = Math.min(connection.retryMs * 2, RECONNECT_MAX_MS);
  }

  handleMessage(host, ws, raw) {
    let message;
    try {
      message = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (message?.type !== 'notification') return;
    const payload = message.payload || {};
    try { ws.send(JSON.stringify({ type: 'notification_ack', id: message.id })); } catch { /* closing */ }
    this.onEvent({ hostId: host.id, type: 'notification', payload });
    if (!Notification.isSupported()) return;
    const notification = new Notification({
      title: `${host.name} · ${payload.title || 'naru'}`,
      body: payload.body || '',
      silent: false,
    });
    notification.on('click', () => this.onOpenSession(host.id, payload.data?.sessionId || null));
    notification.show();
  }
}
