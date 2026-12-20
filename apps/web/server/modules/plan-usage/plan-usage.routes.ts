import express from 'express';

import {
  buildPlanUsageOverview,
  type OverviewRefreshTarget,
  type PlanUsageOverviewDeps,
} from './plan-usage.overview.js';
import type { PlanUsageService } from './plan-usage.service.js';

const OVERVIEW_REFRESH_TARGETS = new Set<OverviewRefreshTarget>(['claude', 'gemini', 'codex', 'gateway']);

function parseTargetProvider(raw: unknown): OverviewRefreshTarget | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().toLowerCase() as OverviewRefreshTarget;
  return OVERVIEW_REFRESH_TARGETS.has(normalized) ? normalized : null;
}

/**
 * GET / — this computer's plan usage (Claude by default, or `?provider=gemini|codex`).
 * GET /overview — aggregated usage and paid-plan status across Claude, Gemini, and Codex.
 * The screen adds `sessionId` or `projectPath` only so the Mac hub relays the
 * ask to the computer that runs that session (hub.routing.ts); this computer
 * ignores them.
 */
export function createPlanUsageRouter(
  defaultService: PlanUsageService,
  servicesByProvider: Partial<Record<string, PlanUsageService>> = {},
  overviewOverrides: Partial<Omit<PlanUsageOverviewDeps, 'services'>> = {},
): express.Router {
  const router = express.Router();

  router.get('/overview', async (request, response, next) => {
    try {
      const fallbackUnavailable: PlanUsageService = {
        record: () => false,
        recordModelWindow: () => false,
        getCached: () => null,
        markStale: () => {},
        reset: () => {},
        refreshInBackground: async () => {},
        refreshNow: async () => ({ available: false, usage: null, reason: 'unknown' }),
        recordFromQuery: async () => false,
        get: async () => ({ available: false, usage: null, reason: 'unknown' }),
      };

      const refresh = request.query.refresh === '1' || request.query.refresh === 'true';
      const afterTurn = request.query.afterTurn === '1' || request.query.afterTurn === 'true';
      const waitForInFlight = request.query.wait === '1' || request.query.wait === 'true';
      const targetProvider = parseTargetProvider(request.query.provider);

      const overview = await buildPlanUsageOverview(
        {
          services: {
            claude: defaultService,
            gemini: servicesByProvider.gemini ?? fallbackUnavailable,
            codex: servicesByProvider.codex ?? fallbackUnavailable,
          },
          ...overviewOverrides,
        },
        { refresh, targetProvider, afterTurn, waitForInFlight },
      );

      response.json(overview);
    } catch (error) {
      next(error);
    }
  });

  router.get('/', async (request, response, next) => {
    try {
      const rawProvider = typeof request.query.provider === 'string'
        ? request.query.provider.trim().toLowerCase()
        : '';
      const service = !rawProvider || rawProvider === 'claude'
        ? defaultService
        : servicesByProvider[rawProvider];

      if (!service) {
        response.json({ available: false, usage: null, reason: 'unknown' });
        return;
      }

      const waitForInFlight = request.query.afterTurn === '1' || request.query.afterTurn === 'true';
      response.json(await service.get({ waitForInFlight }));
    } catch (error) {
      next(error);
    }
  });
  return router;
}
