// naru (docs/specs/memory.md §4.6): what the screen reads and the few things a person can do —
// see a project's memories, fix one line, forget, bring back, switch memory off (everywhere or
// for one project), and read what yesterday's tidy did. Every change here is the user's own
// (`by: user`), and open conversations hear about it on their next turn ("[기억 바뀜]").
import express from 'express';

import { isValidName, LIMITS, type Memory, MEMORY_TYPES, slugifyName, textProblem } from './memory.format.js';
import type { MemoryScope, MemoryStore } from './memory.store.js';

export type MemoryRouteDeps = {
  store: MemoryStore;
  settings: () => { enabled: boolean; offProjects: string[] };
  setEnabled: (enabled: boolean) => void;
  setProjectOff: (projectId: string, off: boolean) => void;
  /** The naru project a conversation's memory belongs to (worktree → original), or null. */
  sessionProject: (sessionId: string) => Promise<string | null>;
  /** What the last daily tidy did (or would have, the first week). */
  lastTidy: () => unknown;
  emitChange?: (event: { kind: 'saved' | 'forgotten' | 'restored'; projectId: string | null; name: string }) => void;
  now?: () => Date;
};

/** Rough tokens for a text: Latin ~4 characters a token, Hangul and the rest ~1.5. */
export function estimateTokens(text: string): number {
  let ascii = 0;
  let other = 0;
  for (const ch of text) (ch.charCodeAt(0) < 128 ? (ascii += 1) : (other += 1));
  return Math.round(ascii / 4 + other / 1.5);
}

const view = (m: Memory) => ({
  name: m.name,
  description: m.description,
  body: m.body,
  type: m.meta.type,
  by: m.meta.by,
  source: m.meta.source,
  created: m.meta.created,
  updated: m.meta.updated,
  ...(m.meta.open ? { open: m.meta.open } : {}),
  ...(m.meta.pinned ? { pinned: true } : {}),
  ...(m.meta.cooled ? { cooled: m.meta.cooled } : {}),
  ...(m.meta.forgotten_at ? { forgottenAt: m.meta.forgotten_at } : {}),
  ...(m.meta.replaced_by ? { replacedBy: m.meta.replaced_by } : {}),
  ...(m.meta.reason ? { reason: m.meta.reason } : {}),
});

export function createMemoryRouter(deps: MemoryRouteDeps): express.Router {
  const router = express.Router();
  const scopeOf = (projectId: string, scope: unknown): MemoryScope => (scope === 'global' ? { kind: 'global' } : { kind: 'project', projectId });
  const bad = (res: express.Response, error: string) => res.status(400).json({ error });

  /** One project's memories, the global ones, what a conversation carries, and the switches. */
  router.get('/projects/:projectId', (req, res) => {
    const projectId = req.params.projectId;
    try {
      const scope: MemoryScope = { kind: 'project', projectId };
      const global: MemoryScope = { kind: 'global' };
      const settings = deps.settings();
      const carried = `${deps.store.index(scope).text}\n${deps.store.index(global).text}`;
      res.json({
        projectId,
        enabled: settings.enabled,
        projectOff: settings.offProjects.includes(projectId),
        memories: deps.store.list(scope).map(view),
        forgotten: deps.store.listForgotten(scope).map(view).sort((a, b) => (b.forgottenAt ?? '').localeCompare(a.forgottenAt ?? '')),
        global: deps.store.list(global).map(view),
        globalForgotten: deps.store.listForgotten(global).map(view),
        tokens: estimateTokens(carried),
      });
    } catch (error) {
      bad(res, error instanceof Error ? error.message : String(error));
    }
  });

  /** The project a conversation uses (for the chips and the "기억 n" button). */
  router.get('/sessions/:sessionId', async (req, res) => {
    const projectId = await deps.sessionProject(req.params.sessionId).catch(() => null);
    if (!projectId) return res.json({ projectId: null, count: 0, enabled: deps.settings().enabled });
    const settings = deps.settings();
    res.json({
      projectId,
      count: deps.store.list({ kind: 'project', projectId }).length,
      enabled: settings.enabled && !settings.offProjects.includes(projectId),
    });
  });

  router.post('/projects/:projectId/forget', (req, res) => {
    const { name, scope } = (req.body ?? {}) as { name?: unknown; scope?: unknown };
    if (typeof name !== 'string' || !isValidName(name)) return bad(res, 'name');
    const where = scopeOf(req.params.projectId, scope);
    const gone = deps.store.forget(where, name, { reason: 'user' });
    if (!gone) return res.status(404).json({ error: 'not found' });
    deps.emitChange?.({ kind: 'forgotten', projectId: where.kind === 'project' ? where.projectId : null, name });
    res.json({ ok: true, memory: view(gone) });
  });

  router.post('/projects/:projectId/restore', (req, res) => {
    const { name, scope } = (req.body ?? {}) as { name?: unknown; scope?: unknown };
    if (typeof name !== 'string' || !isValidName(name)) return bad(res, 'name');
    const where = scopeOf(req.params.projectId, scope);
    const back = deps.store.restore(where, name);
    if (!back) return res.status(409).json({ error: 'cannot restore (gone, or the name is taken)' });
    deps.emitChange?.({ kind: 'restored', projectId: where.kind === 'project' ? where.projectId : null, name });
    res.json({ ok: true, memory: view(back) });
  });

  /** "한 줄 고치기": the user rewrites a memory's one-line description (and so owns it). */
  router.patch('/projects/:projectId/memories/:name', (req, res) => {
    const { description, scope } = (req.body ?? {}) as { description?: unknown; scope?: unknown };
    const name = req.params.name;
    if (!isValidName(name)) return bad(res, 'name');
    if (typeof description !== 'string' || !description.trim() || description.length > LIMITS.description) return bad(res, 'description');
    if (textProblem(description)) return bad(res, 'description');
    const where = scopeOf(req.params.projectId, scope);
    const current = deps.store.get(where, name);
    if (!current) return res.status(404).json({ error: 'not found' });
    const saved = deps.store.put(where, { ...current, description: description.trim().replace(/\s+/g, ' '), meta: { ...current.meta, by: 'user' } });
    deps.emitChange?.({ kind: 'saved', projectId: where.kind === 'project' ? where.projectId : null, name });
    res.json({ ok: true, memory: view(saved) });
  });

  /** "[저장]" under a turn where the user asked to remember and nothing was saved (§4.3): the user's own save. */
  router.post('/projects/:projectId/memories', (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const description = typeof b.description === 'string' ? b.description.trim().replace(/\s+/g, ' ') : '';
    const body = typeof b.body === 'string' ? b.body.trim() : '';
    const type = typeof b.type === 'string' && (MEMORY_TYPES as readonly string[]).includes(b.type) ? (b.type as Memory['meta']['type']) : 'feedback';
    if (!description || description.length > LIMITS.description) return bad(res, 'description');
    if (!body || body.length > LIMITS.body) return bad(res, 'body');
    if (textProblem(description, body)) return bad(res, 'unsafe');
    const where = scopeOf(req.params.projectId, b.scope);
    let name = typeof b.name === 'string' && isValidName(b.name) ? b.name : slugifyName(typeof b.name === 'string' ? b.name : description);
    for (let i = 2; deps.store.get(where, name); i += 1) name = `${name.replace(/-\d+$/, '')}-${i}`.slice(0, LIMITS.name);
    const today = (deps.now?.() ?? new Date()).toISOString().slice(0, 10);
    const saved = deps.store.put(where, {
      name,
      description,
      body,
      meta: { type, created: today, updated: today, source: 'naru', by: 'user', ...(typeof b.sessionId === 'string' ? { session: b.sessionId } : {}) },
    });
    deps.emitChange?.({ kind: 'saved', projectId: where.kind === 'project' ? where.projectId : null, name });
    res.json({ ok: true, memory: view(saved) });
  });

  router.put('/settings', (req, res) => {
    const { enabled } = (req.body ?? {}) as { enabled?: unknown };
    if (typeof enabled !== 'boolean') return bad(res, 'enabled');
    deps.setEnabled(enabled);
    res.json(deps.settings());
  });

  router.get('/settings', (_req, res) => res.json(deps.settings()));

  router.put('/projects/:projectId/enabled', (req, res) => {
    const { enabled } = (req.body ?? {}) as { enabled?: unknown };
    if (typeof enabled !== 'boolean') return bad(res, 'enabled');
    deps.setProjectOff(req.params.projectId, !enabled);
    res.json(deps.settings());
  });

  router.get('/tidy/last', (_req, res) => res.json({ lastRun: deps.lastTidy() ?? null }));

  return router;
}
