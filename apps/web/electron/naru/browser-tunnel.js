// naru desktop (M17, docs/specs/side-view.md §15.5): the browser pane's own proxy.
// One SOCKS5 server on 127.0.0.1 per target computer. Its partition sends every
// connection here (`proxyRules: socks5://…` + `<-loopback>`, because Chromium
// otherwise never proxies localhost and a PAC script cannot change that — R0 §15.9).
// Loopback destinations go through the naru server of the conversation's computer
// (`/side-view-tunnel?port=N`, one WebSocket per TCP connection); everything else is
// connected from this computer directly, as a normal browser would.
import net from 'node:net';

import WebSocket from 'ws';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);
export const isLoopbackHost = (host) => LOOPBACK.has(String(host).toLowerCase()) || /\.localhost$/i.test(String(host)) || /^127\./.test(String(host));

const REPLY = { ok: 0, failure: 1, refused: 5 };
const reply = (code) => Buffer.from([5, code, 0, 1, 0, 0, 0, 0, 0, 0]);
/** Same values as server/modules/side-view/side-view.tunnel.ts. */
const TUNNEL_READY = 'ok';
const TUNNEL_REFUSED = 4404;
const HIGH_WATER = 4 * 1024 * 1024;

/** Parses a SOCKS5 CONNECT request: { host, port } or null. */
export function parseConnect(buffer) {
  if (buffer.length < 7 || buffer[0] !== 5 || buffer[1] !== 1) return null;
  const atyp = buffer[3];
  let host;
  let offset;
  if (atyp === 1) {
    if (buffer.length < 10) return null;
    host = [...buffer.subarray(4, 8)].join('.');
    offset = 8;
  } else if (atyp === 3) {
    const length = buffer[4];
    if (buffer.length < 5 + length + 2) return null;
    host = buffer.subarray(5, 5 + length).toString('utf8');
    offset = 5 + length;
  } else if (atyp === 4) {
    if (buffer.length < 22) return null;
    const words = [];
    for (let i = 0; i < 8; i += 1) words.push(buffer.readUInt16BE(4 + i * 2).toString(16));
    host = words.join(':').replace(/(^|:)0(:0)+(:|$)/, '::');
    offset = 20;
  } else {
    return null;
  }
  return { host, port: buffer.readUInt16BE(offset) };
}

/**
 * @param {object} options
 * @param {() => Promise<{ url: string, token: string | null } | null>} options.target
 *   The tunnel's WebSocket URL (`wss://<host>[/c/<id>]/side-view-tunnel`) and the naru token, read per connection.
 * @param {(line: string) => void} [options.log]
 */
export async function startBrowserTunnel({ target, log = () => {} }) {
  let opened = 0;
  const sockets = new Set();
  const server = net.createServer((client) => {
    sockets.add(client);
    client.on('close', () => sockets.delete(client));
    client.on('error', () => client.destroy());
    client.once('data', (hello) => {
      if (hello[0] !== 5) return client.destroy();
      client.write(Buffer.from([5, 0])); // no authentication (the listener is 127.0.0.1 only)
      client.once('data', (request) => {
        const dest = parseConnect(request);
        if (!dest) {
          client.end(reply(REPLY.failure));
          return;
        }
        if (isLoopbackHost(dest.host)) void viaTunnel(client, dest);
        else direct(client, dest);
      });
    });
  });

  function direct(client, { host, port }) {
    const upstream = net.connect({ host, port });
    upstream.once('connect', () => {
      client.write(reply(REPLY.ok));
      client.pipe(upstream);
      upstream.pipe(client);
    });
    upstream.on('error', () => {
      if (client.writable) client.end(reply(REPLY.refused));
    });
    client.on('close', () => upstream.destroy());
  }

  function viaTunnel(client, { port }) {
    return pipeThroughTunnel(client, port, {
      id: ++opened,
      target,
      log,
      ready: () => client.write(reply(REPLY.ok)),
      failed: (refused) => { if (client.writable) client.end(reply(refused ? REPLY.refused : REPLY.failure)); },
    });
  }

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    close() {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}

/**
 * Carries one TCP connection to `localhost:<port>` on the tunnel's computer: one
 * WebSocket to `<target>/side-view-tunnel?port=N`, bytes piped both ways once the
 * server says the far connection is up (`ready`), `failed(refused)` otherwise.
 */
async function pipeThroughTunnel(client, port, { id, target, log, ready: onReady, failed }) {
  const where = await target().catch(() => null);
  if (!where?.url || client.destroyed) {
    failed(false);
    return;
  }
  const url = `${where.url}?port=${port}${where.token ? `&token=${encodeURIComponent(where.token)}` : ''}`;
  const ws = new WebSocket(url, { perMessageDeflate: false });
  let ready = false;
  const held = [];
  const fromClient = (chunk) => {
    if (ready && ws.readyState === WebSocket.OPEN) ws.send(chunk);
    else held.push(chunk);
  };
  ws.on('message', (data, isBinary) => {
    if (!isBinary) {
      if (!ready && String(data) === TUNNEL_READY) {
        ready = true;
        onReady();
        for (const chunk of held.splice(0)) ws.send(chunk);
        client.on('data', fromClient);
      }
      return;
    }
    if (!client.writable) return;
    const flushed = client.write(data);
    if (!flushed) {
      ws.pause();
      client.once('drain', () => ws.resume());
    }
  });
  ws.on('close', (code) => {
    if (!ready) {
      log(`[browser-tunnel] #${id} :${port} ${code === TUNNEL_REFUSED ? 'refused' : `closed ${code}`}`);
      failed(code === TUNNEL_REFUSED);
      return;
    }
    client.end();
  });
  ws.on('error', (error) => {
    log(`[browser-tunnel] #${id} :${port} ${error.message}`);
    if (!ready) failed(false);
    else client.destroy();
  });
  // Data before READY waits in `held`; nothing is lost.
  client.on('data', (chunk) => { if (!ready) held.push(chunk); });
  client.on('close', () => ws.close());
  // Toward the server: slow down when the socket has a lot queued.
  const watch = setInterval(() => {
    if (ws.readyState !== WebSocket.OPEN) return clearInterval(watch);
    if (ws.bufferedAmount > HIGH_WATER) client.pause();
    else if (client.isPaused()) client.resume();
  }, 50);
  ws.on('close', () => clearInterval(watch));
}

/**
 * The port of a sign-in link's localhost return address (`redirect_uri=http://localhost:N/…`),
 * or null. agy, Codex and Gemini CLI wait for the browser there; Claude's address is not local.
 */
export function loopbackRedirectPort(link) {
  try {
    const params = new URL(link).searchParams;
    const back = new URL(params.get('redirect_uri') || params.get('redirect_url') || '');
    if (back.protocol !== 'http:' || !isLoopbackHost(back.hostname)) return null;
    const port = Number(back.port || 80);
    return port > 0 && port < 65536 ? port : null;
  } catch {
    return null;
  }
}

/**
 * Listens on this computer's `localhost:<port>` (127.0.0.1 and ::1) and carries each
 * connection to the same port on the tunnel's computer — a sign-in's return address,
 * so the browser here finishes a CLI login running there. Rejects when the port is taken
 * on both addresses.
 */
export async function startPortForward({ port, target, log = () => {} }) {
  let opened = 0;
  const sockets = new Set();
  const servers = [];
  const forward = {
    port,
    /** Called with each connection the browser makes (naru closes the forward after it). */
    onConnection: null,
    close() {
      for (const socket of sockets) socket.destroy();
      for (const server of servers) server.close();
    },
  };
  const onConnection = (client) => {
    sockets.add(client);
    client.on('close', () => sockets.delete(client));
    client.on('error', () => client.destroy());
    void pipeThroughTunnel(client, port, { id: ++opened, target, log, ready: () => {}, failed: () => client.destroy() });
    forward.onConnection?.(client);
  };
  const listen = (host) => new Promise((resolve, reject) => {
    const server = net.createServer(onConnection);
    server.once('error', reject);
    server.listen({ port, host, exclusive: true }, () => { servers.push(server); resolve(); });
  });
  // 127.0.0.1 must be ours (another program there would get the browser's return);
  // ::1 too where the computer has it, since browsers try it for "localhost".
  await listen('127.0.0.1');
  await listen('::1').catch((error) => log(`[browser-tunnel] :${port} not on ::1 (${error.code || error.message})`));
  return forward;
}
