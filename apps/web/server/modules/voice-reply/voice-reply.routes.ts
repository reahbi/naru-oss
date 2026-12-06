import express from 'express';

import type { VoiceReplyService } from './voice-reply.service.js';

/** Voice reply endpoints: playback acknowledgement and live status lookup. */
export function createVoiceReplyRouter(service: VoiceReplyService | null): express.Router {
  const router = express.Router();
  router.get('/:speechId/status', async (request, response) => {
    const speechId = String(request.params.speechId);
    if (!/^[\w-]+$/.test(speechId)) {
      response.status(400).json({ status: 'missing' });
      return;
    }
    const status = service ? await service.statusOf(speechId) : 'missing';
    response.json({ status });
  });
  router.post('/:speechId/played', (request, response) => {
    service?.markPlayed(String(request.params.speechId));
    response.json({ ok: true });
  });
  return router;
}
