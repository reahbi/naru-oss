import type { Server as HttpServer } from 'node:http';

import { WebSocket, WebSocketServer, type VerifyClientCallbackSync } from 'ws';

import { guardWebSocketVerifyClient, type AccessPolicy } from '@/modules/access-guard/index.js';
import { handleChatConnection } from '@/modules/websocket/services/chat-websocket.service.js';
import { verifyWebSocketClient } from '@/modules/websocket/services/websocket-auth.service.js';
import { handlePluginWsProxy } from '@/modules/websocket/services/plugin-websocket-proxy.service.js';
import { handleShellConnection } from '@/modules/websocket/services/shell-websocket.service.js';
import { handleDesktopNotificationsConnection } from '@/modules/notifications/index.js';
import type { AuthenticatedWebSocketRequest } from '@/shared/types.js';
import { findRemoteComputer, listRemoteComputers, ownerOfPath, relayWebSocket } from '@/modules/hub/index.js';
import { handleBrowserLiveConnection, type BrowserLiveDependencies } from '@/modules/browser-live/index.js';
import { handleSecretaryConnection, secretaryStreamDeps } from '@/modules/secretary/index.js';
import { deviceSockets } from '@/modules/devices/index.js';
import { handleSideViewTunnel } from '@/modules/side-view/side-view.tunnel.js';
import { handlePaneLink } from '@/modules/side-view/side-view.pane-link.js';
import type { RawData } from 'ws';

type WebSocketServerDependencies = {
  accessPolicy: AccessPolicy;
  verifyClient: Parameters<typeof verifyWebSocketClient>[1];
  chat: Parameters<typeof handleChatConnection>[2];
  shell: Parameters<typeof handleShellConnection>[1];
  getPluginPort: Parameters<typeof handlePluginWsProxy>[2];
  /** naru (M13): the live browser tab view. */
  browserLive?: BrowserLiveDependencies;
};

/**
 * Used by this module's websocket gateway to keep active transports alive and
 * close half-open connections so their route-specific clients can reconnect.
 */
export function attachWebSocketHeartbeat(
  ws: WebSocket,
  intervalMs = 30_000,
  scheduler = {
    setInterval,
    clearInterval,
  },
): () => void {
  let isAlive = true;
  let stopped = false;

  const markAlive = () => {
    isAlive = true;
  };

  const stopHeartbeat = () => {
    if (stopped) {
      return;
    }

    stopped = true;
    scheduler.clearInterval(heartbeat);
    ws.off('pong', markAlive);
    ws.off('close', stopHeartbeat);
    ws.off('error', stopHeartbeat);
  };

  ws.on('pong', markAlive);
  ws.on('close', stopHeartbeat);
  ws.on('error', stopHeartbeat);

  const heartbeat = scheduler.setInterval(() => {
    if (ws.readyState !== WebSocket.OPEN) {
      return;
    }

    // A socket that did not answer the previous ping is half-open from the
    // server's perspective. Terminating it emits close and lets clients resume.
    if (!isAlive) {
      stopHeartbeat();
      ws.terminate();
      return;
    }

    isAlive = false;
    try {
      ws.ping();
    } catch {
      stopHeartbeat();
      ws.terminate();
    }
  }, intervalMs);

  return stopHeartbeat;
}

/**
 * Creates and wires the server-wide websocket gateway used for chat, shell, and
 * plugin proxy routes. Exported through the websocket module for server startup.
 */
export function createWebSocketServer(
  server: HttpServer,
  dependencies: WebSocketServerDependencies
): WebSocketServer {
  const wss = new WebSocketServer({
    server,
    verifyClient: guardWebSocketVerifyClient(dependencies.accessPolicy, (
      info: Parameters<VerifyClientCallbackSync<AuthenticatedWebSocketRequest>>[0]
    ) => verifyWebSocketClient(info, dependencies.verifyClient)),
  });

  wss.on('connection', (ws, request) => {
    attachWebSocketHeartbeat(ws);

    const incomingRequest = request as AuthenticatedWebSocketRequest;
    // naru sec-devices: sockets attached with a device token are held per device; revoking on the hub closes them
    deviceSockets.track((incomingRequest.user as { deviceId?: string } | undefined)?.deviceId ?? null, ws);
    const url = incomingRequest.url ?? '/';
    const pathname = new URL(url, 'http://localhost').pathname;

    if (pathname === '/shell') {
      if (listRemoteComputers().length === 0) {
        handleShellConnection(ws, dependencies.shell);
        return;
      }
      // naru (M7): a shell for another computer's project runs there. Frames are
      // held until `init` (which names the project folder; resizes may come first),
      // then go, in order, to the local shell or the owning computer.
      const held: Array<{ data: RawData; isBinary: boolean }> = [];
      let decided = false;
      const decide = (projectPath: string) => {
        decided = true;
        ws.off('message', hold);
        clearTimeout(timer);
        const owner = projectPath ? ownerOfPath(projectPath) : null;
        const computer = owner ? findRemoteComputer(owner) : null;
        if (computer) {
          void relayWebSocket(ws, computer, '/shell', held);
          return;
        }
        handleShellConnection(ws, dependencies.shell);
        for (const frame of held) ws.emit('message', frame.data, frame.isBinary);
      };
      const hold = (data: RawData, isBinary: boolean) => {
        if (decided) return;
        held.push({ data, isBinary });
        let message: { type?: string; projectPath?: string } | null = null;
        try {
          message = JSON.parse(data.toString());
        } catch { /* not JSON */ }
        if (message?.type === 'init' || held.length > 50) decide(String(message?.projectPath ?? ''));
      };
      const timer = setTimeout(() => { if (!decided) decide(''); }, 10_000);
      ws.on('message', hold);
      return;
    }

    if (pathname === '/ws') {
      handleChatConnection(ws, incomingRequest, dependencies.chat);
      return;
    }

    // naru (M13, browser-login §6.5): a live view of this computer's browser tab.
    if (pathname === '/browser-live') {
      handleBrowserLiveConnection(ws, incomingRequest, dependencies.browserLive ?? { isAgentBusy: () => false });
      return;
    }

    // naru voice secretary (docs/specs/secretary.md §소리 줄기, "audio stream"): while the person speaks, audio is sent up, and sentences and chunks of
    // the secretary's voice come back.
    if (pathname === '/secretary') {
      handleSecretaryConnection(ws, secretaryStreamDeps, incomingRequest);
      return;
    }

    // naru (M17 §15.5): the desktop app's browser pane reaching this computer's localhost.
    if (pathname === '/side-view-tunnel') {
      handleSideViewTunnel(ws, url, {
        blockedPorts: [Number.parseInt(process.env.SERVER_PORT || '3001', 10)],
        log: process.env.NARU_TUNNEL_LOG === '1' ? (line) => console.log(line) : undefined,
      });
      return;
    }

    // naru (M17 §15.6): the desktop app lends this conversation's browser pane to Claude's tools.
    if (pathname === '/side-view-pane') {
      handlePaneLink(ws, url, process.env.NARU_TUNNEL_LOG === '1' ? (line) => console.log(line) : undefined);
      return;
    }

    if (pathname === '/desktop-notifications') {
      handleDesktopNotificationsConnection(ws, incomingRequest);
      return;
    }

    if (pathname.startsWith('/plugin-ws/')) {
      handlePluginWsProxy(ws, pathname, dependencies.getPluginPort);
      return;
    }

    // naru (M7): /c/:computerId/<ws|shell|plugin-ws/...> — the same socket on another
    // computer, through the hub (the hub's token there; the browser's was checked above).
    const hubMatch = /^\/c\/([^/]+)(\/.*)$/.exec(pathname);
    if (hubMatch) {
      const computer = findRemoteComputer(decodeURIComponent(hubMatch[1]));
      if (!computer) {
        ws.close(1008, 'unknown computer');
        return;
      }
      const search = new URL(url, 'http://localhost').searchParams;
      search.delete('token');
      const query = search.toString();
      // naru (M13): live browser frames keep only the newest one for a slow viewer.
      void relayWebSocket(ws, computer, `${hubMatch[2]}${query ? `?${query}` : ''}`, [], { latestOnlyBinary: hubMatch[2] === '/browser-live' });
      return;
    }

    console.log('[WARN] Unknown WebSocket path:', pathname);
    ws.close();
  });

  return wss;
}
