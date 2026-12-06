/**
 * naru mailbox (docs/specs/channels.md §2.1).
 *
 * A web app or site posts outside news here with its channel's send key; the
 * naru hub, which never opens a port to the internet (PLAN D6), calls out every
 * minute to fetch what arrived and then acknowledges it so it is deleted.
 *
 *   POST /in/:channel            send key  → store one message (same dedupe = once)
 *   GET  /out?after=&limit=      naru key  → messages after a sequence number
 *   POST /ack {upto}             naru key  → delete everything up to that number
 *   GET  /admin/channels         naru key  → list channels
 *   POST /admin/channels {name}  naru key  → new channel + its send key (shown once)
 *   POST /admin/channels/:id/rotate        → new send key
 *   DELETE /admin/channels/:id             → remove channel and its waiting messages
 */

export interface Env {
  DB: D1Database;
  NARU_KEY?: string;
}

const MAX_BODY = 64 * 1024;
const MAX_OUT = 100;
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
const fail = (status: number, error: string) => json({ ok: false, error }, status);

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function randomToken(bytes: number): string {
  const raw = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...raw)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function bearer(req: Request): string {
  const header = req.headers.get('authorization') ?? '';
  return header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
}

/** Constant-time compare of two hex digests of equal length. */
function sameHash(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function isNaru(req: Request, env: Env): Promise<boolean> {
  const given = bearer(req);
  if (!env.NARU_KEY || !given) return false;
  return sameHash(await sha256(given), await sha256(env.NARU_KEY));
}

async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  const text = await req.text();
  if (text.length > MAX_BODY) return null;
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function receive(req: Request, env: Env, channelId: string): Promise<Response> {
  const key = bearer(req);
  if (!key) return fail(401, 'missing send key');
  const channel = await env.DB.prepare('SELECT send_key_hash FROM channels WHERE id = ?').bind(channelId).first<{ send_key_hash: string }>();
  if (!channel || !sameHash(await sha256(key), channel.send_key_hash)) return fail(401, 'wrong channel or key');
  const length = Number(req.headers.get('content-length') ?? '0');
  if (length > MAX_BODY) return fail(413, 'message too large');
  const body = await readJson(req);
  if (!body) return fail(400, 'body must be a JSON object up to 64KB');
  if (typeof body.title !== 'string' || !body.title.trim()) return fail(400, 'title is required');
  const dedupe = typeof body.dedupe === 'string' && body.dedupe.trim() ? body.dedupe.trim().slice(0, 200) : crypto.randomUUID();
  const result = await env.DB.prepare(
    'INSERT OR IGNORE INTO messages (channel_id, dedupe, body, received_at) VALUES (?, ?, ?, ?)',
  ).bind(channelId, dedupe, JSON.stringify(body), Date.now()).run();
  return json({ ok: true, duplicate: result.meta.changes === 0 }, 202);
}

async function out(url: URL, env: Env): Promise<Response> {
  const after = Math.max(0, Number(url.searchParams.get('after') ?? '0') || 0);
  const limit = Math.min(MAX_OUT, Math.max(1, Number(url.searchParams.get('limit') ?? MAX_OUT) || MAX_OUT));
  const rows = await env.DB.prepare(
    'SELECT seq, channel_id, body, received_at FROM messages WHERE seq > ? ORDER BY seq LIMIT ?',
  ).bind(after, limit).all<{ seq: number; channel_id: string; body: string; received_at: number }>();
  const messages = (rows.results ?? []).map((row) => ({
    seq: row.seq,
    channel: row.channel_id,
    receivedAt: row.received_at,
    message: JSON.parse(row.body),
  }));
  return json({ ok: true, messages });
}

async function admin(req: Request, env: Env, url: URL, origin: string): Promise<Response> {
  const rest = url.pathname.replace(/^\/admin\/channels\/?/, '');
  if (!rest && req.method === 'GET') {
    const rows = await env.DB.prepare(
      'SELECT c.id, c.name, c.created_at, (SELECT COUNT(*) FROM messages m WHERE m.channel_id = c.id) AS waiting FROM channels c ORDER BY c.created_at',
    ).all();
    return json({ ok: true, channels: rows.results ?? [] });
  }
  if (!rest && req.method === 'POST') {
    const body = (await readJson(req)) ?? {};
    const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 80) : 'channel';
    const id = `ch_${randomToken(9)}`;
    const key = randomToken(32);
    await env.DB.prepare('INSERT INTO channels (id, name, send_key_hash, created_at) VALUES (?, ?, ?, ?)')
      .bind(id, name, await sha256(key), Date.now()).run();
    return json({ ok: true, id, name, key, url: `${origin}/in/${id}` }, 201);
  }
  const rotate = rest.match(/^(ch_[A-Za-z0-9_-]+)\/rotate$/);
  if (rotate && req.method === 'POST') {
    const key = randomToken(32);
    const result = await env.DB.prepare('UPDATE channels SET send_key_hash = ? WHERE id = ?').bind(await sha256(key), rotate[1]).run();
    if (result.meta.changes === 0) return fail(404, 'no such channel');
    return json({ ok: true, id: rotate[1], key, url: `${origin}/in/${rotate[1]}` });
  }
  const one = rest.match(/^(ch_[A-Za-z0-9_-]+)$/);
  if (one && req.method === 'DELETE') {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM messages WHERE channel_id = ?').bind(one[1]),
      env.DB.prepare('DELETE FROM channels WHERE id = ?').bind(one[1]),
    ]);
    return json({ ok: true });
  }
  return fail(404, 'not found');
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    try {
      if (url.pathname === '/health') return json({ ok: true, service: 'naru-post', version: 1 });
      const inbound = url.pathname.match(/^\/in\/(ch_[A-Za-z0-9_-]+)$/);
      if (inbound) return req.method === 'POST' ? receive(req, env, inbound[1]) : fail(405, 'use POST');
      if (!(await isNaru(req, env))) return fail(401, 'naru key required');
      if (url.pathname === '/out' && req.method === 'GET') return out(url, env);
      if (url.pathname === '/ack' && req.method === 'POST') {
        const body = (await readJson(req)) ?? {};
        const upto = Number(body.upto);
        if (!Number.isSafeInteger(upto) || upto < 0) return fail(400, 'upto must be a sequence number');
        const result = await env.DB.prepare('DELETE FROM messages WHERE seq <= ?').bind(upto).run();
        return json({ ok: true, deleted: result.meta.changes });
      }
      if (url.pathname.startsWith('/admin/channels')) return admin(req, env, url, url.origin);
      return fail(404, 'not found');
    } catch (error) {
      console.error('naru-post', error);
      return fail(500, 'internal error');
    }
  },
  async scheduled(_event: ScheduledController, env: Env): Promise<void> {
    await env.DB.prepare('DELETE FROM messages WHERE received_at < ?').bind(Date.now() - KEEP_MS).run();
  },
};
