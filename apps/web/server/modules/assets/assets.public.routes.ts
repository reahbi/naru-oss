import express from 'express';

import { serveStoredAsset } from '@/modules/assets/assets.serve.js';
import { verifyAssetLink } from '@/modules/assets/services/asset-links.service.js';

/**
 * naru (specs/file-transfer.md P2, decision §7 (c)): the one asset route that
 * does not go through `authenticateToken`.
 *
 * A browser downloading a file natively cannot send an Authorization header, so
 * the link carries its own proof instead: an HMAC over the asset name and an
 * expiry, signed with the server's JWT secret. The session token is never put
 * in a URL. A link is good for one asset name and a few minutes.
 *
 * Mounted before the authenticated assets router, and it only ever answers
 * `/d/:filename` — everything else falls through to the normal, authenticated
 * routes.
 */
const router = express.Router();

router.get('/d/:filename', (req, res) => {
  if (!verifyAssetLink(req.params.filename, req.query.exp, req.query.sig)) {
    // Deliberately the same answer for a forged, a mangled and an expired link.
    res.status(403).json({ error: 'Link is not valid or has expired' });
    return;
  }
  void serveStoredAsset(req, res, { inline: false });
});

export default router;
