import express from 'express';

import type { BriefingRow } from '@/modules/database/index.js';
import { signAssetLink } from '@/modules/assets/index.js';

import { localDate, nextScheduledAt, type BriefingInput } from './briefing.compose.js';
import { readBriefingSettings, writeBriefingSettings, type MorningBriefing } from './briefing.service.js';

/**
 * naru (M11, docs/specs/everyday-flow.md §5.9), mounted at /api/flow/briefing:
 *
 * GET  /?date=YYYY-MM-DD    that day's briefing (today when absent): script, long script, audio, made_at; 404 when none
 * POST /rebuild             make today's again now (tests, "다시 만들기"); { audio: false } skips the voice. Hub only
 * GET  /settings | PUT /settings   { enabled, time: 'HH:MM' } (+ isHub, nextAt on read)
 *
 * `audioUrl` is the authenticated asset path (`/api/assets/files/<name>`, what
 * the phone already fetches voice replies with); `audioLink` is a signed link
 * good for a few minutes (specs/file-transfer.md P2) for a plain <audio src>.
 */
export function presentBriefing(row: BriefingRow, now = Date.now()) {
  const url = (name: string | null) => (name ? `/api/assets/files/${encodeURIComponent(name)}` : null);
  const link = (name: string | null) => (name ? signAssetLink(name, now) : null);
  return {
    date: row.date,
    script: row.script,
    longScript: row.long_script,
    madeAt: row.made_at,
    asset: row.asset,
    longAsset: row.long_asset,
    audioUrl: url(row.asset),
    longAudioUrl: url(row.long_asset),
    audioLink: link(row.asset),
    longAudioLink: link(row.long_asset),
    audioError: row.audio_error,
  };
}

/** How long the flow tab's "어제 정리" read is reused (it asks every other computer). */
const VIEW_TTL_MS = 60_000;

export function createBriefingRouter(briefing: MorningBriefing, now: () => number = Date.now): express.Router {
  const router = express.Router();

  /**
   * GET /view — the flow tab's "어제 정리" ("yesterday's summary"; 2026-12-02: without the Android app the morning
   * briefing had no effect, so the flow shows the day before's briefing beside that day's work). The same material
   * the spoken briefing is made of, as data for the screen, read now (no model call,
   * nothing saved — the 08:00 job is left as it is), plus today's audio when it was made.
   */
  let viewCache: { at: number; date: string; madeAt: string | null; body: unknown } | null = null;
  let viewRunning: Promise<unknown> | null = null;
  router.get('/view', async (request, response) => {
    const at = now();
    const date = localDate(at);
    const fresh = request.query.fresh === '1';
    // A briefing made (or made again) since the last read is new material, whatever the age.
    const madeAt = briefing.get(date)?.made_at ?? null;
    if (!fresh && viewCache && viewCache.date === date && viewCache.madeAt === madeAt && at - viewCache.at < VIEW_TTL_MS) {
      response.json(viewCache.body);
      return;
    }
    try {
      viewRunning ??= (async () => {
        // Once the day's briefing is made, what it was made from answers at once (asking a
        // computer that is off takes seconds); before that, or when asked to, it is read now.
        const row = briefing.get(date);
        let saved: BriefingInput | null = null;
        if (row?.input && !fresh) {
          try { saved = JSON.parse(row.input) as BriefingInput; } catch { saved = null; }
        }
        const input = saved ?? await briefing.gather(at);
        const yesterday = new Date(at);
        yesterday.setDate(yesterday.getDate() - 1);
        const body = {
          date,
          yesterday: localDate(yesterday.getTime()),
          readAt: saved && row ? row.made_at : new Date(at).toISOString(),
          yesterdaySentences: input.yesterdaySentences,
          projects: [...input.projects].sort((a, b) => b.activity - a.activity),
          offline: input.offline,
          mine: input.mine,
          finishedOvernight: input.finishedOvernight,
          // The 08:00 list may hold ones that have gone by since.
          schedules: input.schedules.filter((item) => Date.parse(item.at) >= at).sort((a, b) => a.at.localeCompare(b.at)),
          briefing: row ? presentBriefing(row, at) : null,
        };
        viewCache = { at, date, madeAt: row?.made_at ?? null, body };
        return body;
      })().finally(() => { viewRunning = null; });
      response.json(await viewRunning);
    } catch (error) {
      response.status(502).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  router.get('/', (request, response) => {
    const date = typeof request.query.date === 'string' && request.query.date ? request.query.date : localDate(now());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      response.status(400).json({ error: 'date must be YYYY-MM-DD' });
      return;
    }
    const row = briefing.get(date);
    if (!row) {
      response.status(404).json({ error: 'No briefing for that day', date });
      return;
    }
    response.json(presentBriefing(row, now()));
  });

  router.post('/rebuild', express.json(), async (request, response) => {
    if (!briefing.isHub()) {
      response.status(409).json({ error: 'The morning briefing is made on the hub' });
      return;
    }
    try {
      const row = await briefing.build({ audio: request.body?.audio !== false });
      if (!row) {
        response.status(502).json({ error: 'Briefing was not made' });
        return;
      }
      response.json(presentBriefing(row, now()));
    } catch (error) {
      response.status(502).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  const presentSettings = () => {
    const settings = readBriefingSettings();
    return { ...settings, isHub: briefing.isHub(), nextAt: new Date(nextScheduledAt(settings, now())).toISOString() };
  };

  router.get('/settings', (_request, response) => {
    response.json(presentSettings());
  });

  router.put('/settings', express.json(), (request, response) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    writeBriefingSettings({
      ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
      ...(typeof body.time === 'string' ? { time: body.time } : {}),
    });
    response.json(presentSettings());
  });

  return router;
}
