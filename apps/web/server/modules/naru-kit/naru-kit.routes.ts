import express, { type Request } from 'express';

import { naruKitBridge } from './naru-kit.bridge.js';

/**
 * naru-kit (docs/specs/naru-turn.md §6): `/api/naru-mcp`, the bridge's way in.
 * Not behind the login: the per-run token is the key. `tailscale serve` also
 * hands remote requests to localhost, so where a request came from proves
 * nothing — a request that went through a proxy (Tailscale's identity header,
 * X-Forwarded-For) or names a non-loopback host is refused before the token is
 * even read.
 */
const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;

export function isLocalBridgeRequest(req: Pick<Request, 'headers'>): boolean {
  const headers = req.headers;
  if (headers['tailscale-user-login'] || headers['x-forwarded-for'] || headers['forwarded']) return false;
  return LOOPBACK_HOST.test(String(headers.host ?? ''));
}

function readToken(req: Request): string {
  const header = String(req.headers.authorization ?? '');
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? '';
}

export function createNaruKitRouter(bridge = naruKitBridge): express.Router {
  const router = express.Router();
  router.use(express.json({ limit: '2mb' }));
  router.use((req, res, next) => {
    if (!isLocalBridgeRequest(req)) {
      res.status(403).json({ error: 'naru tools are only reachable from this computer.' });
      return;
    }
    const run = bridge.find(readToken(req));
    if (!run) {
      res.status(401).json({ error: 'This naru tool session has ended.' });
      return;
    }
    res.locals.kitRun = run;
    next();
  });
  router.post('/tools/list', (_req, res) => {
    res.json({ tools: bridge.list(res.locals.kitRun) });
  });
  router.post('/tools/call', async (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name : '';
    res.json(await bridge.call(res.locals.kitRun, name, req.body?.arguments));
  });
  router.post('/aside/before', async (req, res) => {
    const toolUseId = typeof req.body?.toolUseId === 'string' ? req.body.toolUseId : '';
    const toolName = typeof req.body?.toolName === 'string' ? req.body.toolName : '';
    res.json(await bridge.asideBefore(res.locals.kitRun, { toolUseId, toolName, arguments: req.body?.arguments }));
  });
  router.post('/aside/after', async (req, res) => {
    const toolUseId = typeof req.body?.toolUseId === 'string' ? req.body.toolUseId : '';
    res.json(await bridge.asideAfter(res.locals.kitRun, { toolUseId, response: req.body?.response }));
  });
  return router;
}
