import WebSocket from 'ws';

import { userDb } from '@/modules/database/index.js';
import { resendNotificationPayload } from '@/modules/notifications/index.js';

import { invalidateRemoteStatusCache } from './hub.aggregate.js';
import { indexFromPayload } from './hub.index.js';
import { listRemoteComputers, type RemoteComputer } from './hub.registry.js';
import { openRemoteSocket, remoteJson } from './hub.relay.js';
import { remoteToken } from './hub.tokens.js';

/**
 * naru (M7, multi-machine §8 "웹 푸시" ("web push")): the phone subscribes to the Mac only, so
 * the hub listens to every other computer's notifications as a desktop device of
 * its own and sends them on with the Mac's web push. A tap opens /session/<id>,
 * which the hub relays.
 *
 * naru (2026-11-25): the phone app (naru-android) does not use web push — it
 * holds the hub's `/desktop-notifications` socket, and only the hub's. Sending
 * on through web push alone meant a conversation on another computer finishing (or
 * asking for approval) never reached the phone. The desktop channel is used too,
 * limited to android devices: desktop apps connect to each computer directly,
 * so they would otherwise get every such notification twice.
 */
export const HUB_RELAY_CHANNELS = ['webPush', 'desktop'];
export const HUB_RELAY_DESKTOP_PLATFORMS = ['android'];
const sockets = new Map<string, { socket: WebSocket | null; timer: NodeJS.Timeout | null; stopped: boolean }>();

async function enableHubEndpoint(computer: RemoteComputer, deviceId: string) {
  const token = await remoteToken(computer);
  await fetch(`${computer.origin}/api/notifications/endpoints/current`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ channel: 'desktop', endpointId: deviceId, label: 'naru hub (Mac)', enabled: true }),
    signal: AbortSignal.timeout(10_000),
  });
}

function listen(computer: RemoteComputer, deviceId: string) {
  const state = sockets.get(computer.id) ?? { socket: null, timer: null, stopped: false };
  sockets.set(computer.id, state);
  const retry = (ms: number) => {
    if (state.stopped) return;
    state.timer = setTimeout(() => listen(computer, deviceId), ms);
    state.timer.unref();
  };
  void (async () => {
    try {
      await enableHubEndpoint(computer, deviceId);
      const socket = await openRemoteSocket(computer, '/desktop-notifications');
      state.socket = socket;
      socket.on('open', () => socket.send(JSON.stringify({ type: 'register', deviceId, label: 'naru hub (Mac)', platform: process.platform, appVersion: 'hub' })));
      socket.on('message', (raw) => {
        let message: { type?: string; id?: string; payload?: { title?: string; body?: string; data?: Record<string, unknown> } };
        try {
          message = JSON.parse(String(raw));
        } catch {
          return;
        }
        if (message.type !== 'notification' || !message.payload) return;
        invalidateRemoteStatusCache(computer.id);
        try { socket.send(JSON.stringify({ type: 'notification_ack', id: message.id })); } catch { /* closing */ }
        const owner = userDb.getFirstUser()?.id;
        if (!owner) return;
        const payload = message.payload;
        indexFromPayload(computer.id, payload.data ?? {});
        resendNotificationPayload(owner, {
          title: `${computer.name} · ${payload.title || 'naru'}`,
          body: payload.body || '',
          data: { ...(payload.data ?? {}), computerId: computer.id, tag: `${computer.id}:${String(payload.data?.tag ?? payload.data?.sessionId ?? 'naru')}` },
        }, { channels: HUB_RELAY_CHANNELS, desktopPlatforms: HUB_RELAY_DESKTOP_PLATFORMS } as never);
      });
      socket.on('close', () => { invalidateRemoteStatusCache(computer.id); retry(5000); });
      socket.on('error', () => socket.close());
    } catch {
      retry(15_000);
    }
  })();
}

export function startHubNotifications(deviceId: string) {
  for (const computer of listRemoteComputers()) {
    if (!sockets.has(computer.id)) listen(computer, deviceId);
  }
}

export function stopHubNotifications(computerId: string) {
  const state = sockets.get(computerId);
  if (!state) return;
  state.stopped = true;
  if (state.timer) clearTimeout(state.timer);
  state.socket?.close();
  sockets.delete(computerId);
}

export function hubNotificationStatus(computerId: string): boolean {
  return sockets.get(computerId)?.socket?.readyState === WebSocket.OPEN;
}

/** Fills the id index at startup so a pushed /session/<id> opens before the sidebar loads. */
export async function warmHubIndex() {
  for (const computer of listRemoteComputers()) {
    try {
      const { indexRemoteProjects } = await import('./hub.index.js');
      indexRemoteProjects(computer, await remoteJson<Array<Record<string, unknown>>>(computer, '/api/projects'));
    } catch { /* offline */ }
  }
}
