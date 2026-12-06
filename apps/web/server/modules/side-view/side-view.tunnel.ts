// naru (M17, docs/specs/side-view.md §15.5): the localhost tunnel behind the desktop
// app's real browser pane. The pane's own SOCKS proxy (electron/naru/browser-tunnel.js)
// opens one socket here per TCP connection to `localhost:<port>`; this computer
// connects to its own loopback and pipes bytes both ways. Reached as
// `/side-view-tunnel?port=N`, or `/c/<computerId>/side-view-tunnel?port=N` through
// the hub. The WebSocket server's verifyClient has already checked the naru login.
import net from 'node:net';

import { WebSocket, type RawData } from 'ws';

/** A text frame telling the pane the TCP connection is up; anything before it is not sent on. */
export const TUNNEL_READY = 'ok';
/** Close codes the pane maps to a SOCKS reply (refused → the browser shows "connection refused"). */
export const TUNNEL_CLOSE = { badPort: 4400, refused: 4404 } as const;

/** Above this many unsent bytes toward the pane, stop reading the local socket for a moment. */
const HIGH_WATER = 4 * 1024 * 1024;

export type TunnelOptions = {
  /** Ports never reached through the tunnel (naru's own server: a loopback request must not skip its login). */
  blockedPorts: number[];
  connect?: (port: number, host: string) => net.Socket;
  log?: (line: string) => void;
};

export function parseTunnelPort(url: string | undefined, blockedPorts: number[]): number | null {
  const raw = new URL(url ?? '/', 'http://localhost').searchParams.get('port') ?? '';
  if (!/^\d{1,5}$/.test(raw)) return null;
  const port = Number(raw);
  if (port < 1 || port > 65535 || blockedPorts.includes(port)) return null;
  return port;
}

/** Connects to 127.0.0.1, then ::1 (Vite and others may listen on only one of them). */
function connectLoopback(port: number, connect: NonNullable<TunnelOptions['connect']>): Promise<net.Socket> {
  const attempt = (host: string) => new Promise<net.Socket>((resolve, reject) => {
    const socket = connect(port, host);
    const fail = (error: Error) => { socket.destroy(); reject(error); };
    socket.once('error', fail);
    socket.once('connect', () => { socket.off('error', fail); resolve(socket); });
  });
  return attempt('127.0.0.1').catch(() => attempt('::1'));
}

let opened = 0;
let live = 0;

export function handleSideViewTunnel(ws: WebSocket, url: string | undefined, options: TunnelOptions): void {
  const connect = options.connect ?? ((port: number, host: string) => net.connect({ port, host }));
  const port = parseTunnelPort(url, options.blockedPorts);
  if (!port) {
    ws.close(TUNNEL_CLOSE.badPort, 'port');
    return;
  }
  const id = ++opened;
  const startedAt = Date.now();
  let up = 0;
  let down = 0;
  let socket: net.Socket | null = null;
  let closed = false;
  // Bytes the pane sent before the local connection was up.
  const early: Buffer[] = [];
  const onMessage = (data: RawData, isBinary: boolean) => {
    if (!isBinary) return;
    const chunk = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
    up += chunk.length;
    if (socket) socket.write(chunk);
    else early.push(chunk);
  };
  ws.on('message', onMessage);
  const finish = () => {
    if (closed) return;
    closed = true;
    if (socket) live -= 1;
    socket?.destroy();
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close();
    options.log?.(`[side-view tunnel] #${id} :${port} closed after ${Date.now() - startedAt}ms up=${up} down=${down} (open ${live})`);
  };
  ws.on('close', finish);
  ws.on('error', finish);

  connectLoopback(port, connect).then((connected) => {
    if (closed) {
      connected.destroy();
      return;
    }
    socket = connected;
    live += 1;
    socket.setNoDelay(true);
    for (const chunk of early.splice(0)) socket.write(chunk);
    ws.send(TUNNEL_READY);
    socket.on('data', (chunk: Buffer) => {
      down += chunk.length;
      ws.send(chunk, { binary: true });
      if (ws.bufferedAmount > HIGH_WATER && socket && !socket.isPaused()) {
        socket.pause();
        const resume = () => {
          if (closed || !socket) return;
          if (ws.bufferedAmount > HIGH_WATER / 4) setTimeout(resume, 20);
          else socket.resume();
        };
        setTimeout(resume, 20);
      }
    });
    socket.on('end', finish);
    socket.on('close', finish);
    socket.on('error', finish);
  }).catch(() => {
    if (closed) return;
    closed = true;
    ws.close(TUNNEL_CLOSE.refused, 'refused');
  });
}
