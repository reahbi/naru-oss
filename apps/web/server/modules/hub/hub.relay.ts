import { Readable } from 'node:stream';
import { createGzip } from 'node:zlib';

import type express from 'express';
import WebSocket from 'ws';

import { markDown, markUp } from './hub.health.js';
import type { RemoteComputer } from './hub.registry.js';
import { forgetRemoteToken, rememberRemoteToken, remoteToken, type FetchLike } from './hub.tokens.js';

/**
 * naru (M7): forwards one request to another computer's naru server as the hub.
 * The caller's Mac JWT has already been checked; it is replaced by the hub's
 * token for that computer. Responses stream through unbuffered (SSE included).
 * The other server's refreshed token is kept on the hub, never handed to the
 * browser (it would replace the browser's Mac token).
 */
const FORWARD_REQUEST_HEADERS = ['content-type', 'accept', 'accept-language', 'range', 'if-none-match', 'if-modified-since'];
const FORWARD_RESPONSE_HEADERS = ['content-type', 'content-disposition', 'cache-control', 'etag', 'last-modified', 'x-content-type-options', 'content-range', 'accept-ranges'];

/**
 * naru (history-loading P1): relayed answers the hub compresses for the screen.
 * The hub's `fetch` asks the other computer for gzip and unpacks it, so without
 * this a long session's history crossed the hub's own hop (phone, other
 * desktops) uncompressed. Only these JSON reads — streams, media and
 * everything else pass through as they are.
 */
const COMPRESSED_RELAY_PATHS = [
  /^\/api\/providers\/sessions\/[^/?]+\/messages(?:\?|$)/,
  /^\/api\/providers\/sessions\/[^/?]+\/subagents\/[^/?]+\/activity(?:\?|$)/,
];

export function shouldCompressRelay(request: express.Request, targetPath: string, upstream: Response): boolean {
  return request.method === 'GET'
    && upstream.status === 200
    && (upstream.headers.get('content-type') || '').includes('application/json')
    && COMPRESSED_RELAY_PATHS.some((pattern) => pattern.test(targetPath))
    && request.acceptsEncodings('gzip', 'identity') === 'gzip';
}

function requestBody(request: express.Request): { body?: RequestInit["body"]; replayable: boolean; duplex?: 'half' } {
  if (request.method === 'GET' || request.method === 'HEAD') return { body: undefined, replayable: true };
  const type = String(request.headers['content-type'] || '');
  if (request.body !== undefined && type.includes('application/json')) {
    return { body: JSON.stringify(request.body), replayable: true };
  }
  if (request.body !== undefined && type.includes('application/x-www-form-urlencoded')) {
    return { body: new URLSearchParams(request.body as Record<string, string>).toString(), replayable: true };
  }
  // Uploads and other raw bodies stream through once.
  return { body: Readable.toWeb(request) as unknown as RequestInit["body"], replayable: false, duplex: 'half' };
}

export async function relayHttp(
  computer: RemoteComputer,
  request: express.Request,
  response: express.Response,
  targetPath: string,
  fetchImpl: FetchLike = fetch,
): Promise<void> {
  const send = async (fresh: boolean) => {
    const token = await remoteToken(computer, { fresh, fetchImpl });
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    for (const name of FORWARD_REQUEST_HEADERS) {
      const value = request.headers[name];
      if (typeof value === 'string') headers[name] = value;
    }
    const { body, duplex } = requestBody(request);
    return fetchImpl(`${computer.origin}${targetPath}`, { method: request.method, headers, body, redirect: 'manual', ...(duplex ? { duplex } : {}) } as RequestInit);
  };
  let upstream: Response;
  try {
    upstream = await send(false);
    if (upstream.status === 401 && requestBody(request).replayable) {
      forgetRemoteToken(computer.id);
      upstream = await send(true);
    }
  } catch (error) {
    markDown(computer.id);
    response.status(502).json({ error: `${computer.name} is not reachable: ${(error as Error)?.message || error}` });
    return;
  }
  markUp(computer.id);
  rememberRemoteToken(computer.id, upstream.headers.get('x-refreshed-token'));
  response.status(upstream.status);
  for (const name of FORWARD_RESPONSE_HEADERS) {
    const value = upstream.headers.get(name);
    if (value) response.setHeader(name, value);
  }
  response.setHeader('X-Naru-Computer', computer.id);
  if (!upstream.body) {
    response.end();
    return;
  }
  if ((upstream.headers.get('content-type') || '').includes('text/event-stream')) response.flushHeaders();
  const stream = Readable.fromWeb(upstream.body as never);
  request.on('close', () => stream.destroy());
  stream.on('error', () => response.end());
  if (shouldCompressRelay(request, targetPath, upstream)) {
    response.setHeader('Content-Encoding', 'gzip');
    response.vary('Accept-Encoding');
    const gzip = createGzip({ level: 6 });
    gzip.on('error', () => response.end());
    stream.pipe(gzip).pipe(response);
    return;
  }
  stream.pipe(response);
}

/**
 * JSON from another computer as the hub (used to gather lists). No answer at all
 * marks the computer down so the next gathers skip it (hub.health.ts); an HTTP
 * error does not — the computer is there, it just said no.
 */
export async function remoteJson<T>(computer: RemoteComputer, path: string, fetchImpl: FetchLike = fetch, timeoutMs = 10_000): Promise<T> {
  const get = async (fresh: boolean) => fetchImpl(`${computer.origin}${path}`, {
    headers: { Authorization: `Bearer ${await remoteToken(computer, { fresh, fetchImpl, timeoutMs })}` },
    // naru (sec-repo): the voice secretary's repository read waits 5 s, not 10.
    signal: AbortSignal.timeout(timeoutMs),
  });
  let response: Response;
  try {
    response = await get(false);
    if (response.status === 401) {
      forgetRemoteToken(computer.id);
      response = await get(true);
    }
  } catch (error) {
    markDown(computer.id);
    throw error;
  }
  markUp(computer.id);
  rememberRemoteToken(computer.id, response.headers.get('x-refreshed-token'));
  if (!response.ok) throw new Error(`${computer.name} ${path}: HTTP ${response.status}`);
  return response.json() as Promise<T>;
}

/** An authorised request from this hub to another computer (any method and body), retried once with a fresh token. */
export async function remoteRequest(computer: RemoteComputer, path: string, init: { method?: string; headers?: Record<string, string>; body?: RequestInit["body"]; timeoutMs?: number; signal?: AbortSignal } = {}, fetchImpl: FetchLike = fetch): Promise<Response> {
  const timeoutSignal = AbortSignal.timeout(init.timeoutMs ?? 10_000);
  const combinedSignal = init.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal;
  const send = async (fresh: boolean) => fetchImpl(`${computer.origin}${path}`, {
    method: init.method ?? 'GET',
    headers: { ...(init.headers ?? {}), Authorization: `Bearer ${await remoteToken(computer, { fresh, fetchImpl })}` },
    body: init.body,
    signal: combinedSignal,
  });
  let response = await send(false);
  if (response.status === 401) {
    forgetRemoteToken(computer.id);
    response = await send(true);
  }
  rememberRemoteToken(computer.id, response.headers.get('x-refreshed-token'));
  return response;
}

/** Opens the hub's own WebSocket to another computer (chat relay, notifications). */
export async function openRemoteSocket(computer: RemoteComputer, path: string): Promise<WebSocket> {
  const token = await remoteToken(computer);
  const url = new URL(path, computer.origin.replace(/^https:/, 'wss:'));
  url.searchParams.set('token', token);
  return new WebSocket(url.toString(), { handshakeTimeout: 15_000 });
}

/** A frame waiting for the upstream socket to open, with its text/binary kind kept. */
type HeldFrame = { data: WebSocket.RawData; isBinary: boolean };

export type RelayOptions = {
  /**
   * naru (M13, browser-login §6.2): binary messages from the computer are live
   * frames where only the newest matters. At most one is on its way to the
   * client; a newer one replaces the one waiting, so a slow phone never makes
   * the hub hold a pile of frames. Text messages pass straight through.
   */
  latestOnlyBinary?: boolean;
};

/**
 * Downstream sender for `latestOnlyBinary`: one binary frame in flight, the
 * newest waiting. The idea is Steel's (steel-dev/steel-browser, Apache-2.0); the
 * code is naru's own.
 */
export function createLatestBinarySender(client: Pick<WebSocket, 'send' | 'readyState'>) {
  let sending = false;
  let waiting: WebSocket.RawData | null = null;
  const stats = { sent: 0, dropped: 0 };
  const write = (data: WebSocket.RawData) => {
    sending = true;
    stats.sent += 1;
    const done = () => {
      sending = false;
      const next = waiting;
      waiting = null;
      if (next !== null && client.readyState === WebSocket.OPEN) write(next);
    };
    try {
      client.send(data, { binary: true }, done);
    } catch {
      done();
    }
  };
  return {
    stats,
    push(data: WebSocket.RawData) {
      if (client.readyState !== WebSocket.OPEN) return;
      if (sending) {
        if (waiting !== null) stats.dropped += 1;
        waiting = data;
        return;
      }
      write(data);
    },
  };
}

/** Pipes a browser socket to the same path on another computer (`/c/:id/ws|shell|plugin-ws/...|browser-live`). */
export async function relayWebSocket(
  client: WebSocket,
  computer: RemoteComputer,
  path: string,
  firstFrames: Array<WebSocket.RawData | HeldFrame> = [],
  options: RelayOptions = {},
): Promise<void> {
  const isHeld = (frame: WebSocket.RawData | HeldFrame): frame is HeldFrame => Boolean(frame && typeof frame === 'object' && 'isBinary' in frame && 'data' in frame);
  // Frames from before the upstream opened keep their kind: a binary one sent as text arrives garbled.
  const queue: HeldFrame[] = firstFrames.map((frame) => (isHeld(frame) ? frame : { data: frame, isBinary: false }));
  const onClientMessage = (data: WebSocket.RawData, isBinary: boolean) => {
    if (upstream?.readyState === WebSocket.OPEN) upstream.send(data, { binary: isBinary });
    else queue.push({ data, isBinary });
  };
  let upstream: WebSocket | null = null;
  client.on('message', onClientMessage);
  try {
    upstream = await openRemoteSocket(computer, path);
  } catch {
    client.close(1011, 'remote unreachable');
    return;
  }
  upstream.on('open', () => {
    for (const frame of queue.splice(0)) upstream?.send(frame.data, { binary: frame.isBinary });
  });
  const latest = options.latestOnlyBinary ? createLatestBinarySender(client) : null;
  upstream.on('message', (data, isBinary) => {
    if (client.readyState !== WebSocket.OPEN) return;
    if (latest && isBinary) latest.push(data);
    else client.send(data, { binary: isBinary });
  });
  const closeBoth = () => {
    if (client.readyState === WebSocket.OPEN) client.close();
    if (upstream && (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING)) upstream.close();
  };
  upstream.on('close', closeBoth);
  upstream.on('error', closeBoth);
  client.on('close', closeBoth);
}
