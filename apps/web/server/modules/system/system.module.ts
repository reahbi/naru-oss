import type { Router } from 'express';

import { createSystemRouter } from './system.routes.js';

/**
 * Builds the authenticated system router for the server entrypoint.
 */
export function createSystemModule(): Router {
  return createSystemRouter();
}
