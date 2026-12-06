// Express router mounted at /api/assets by server/index.ts for uploading and
// serving chat attachments stored in the global ~/.cloudcli/assets folder.
export { default as assetsRoutes } from './assets.routes.js';
// naru (specs/file-transfer.md P2): signed download links are the one asset
// route that cannot go through authenticateToken, so it mounts separately.
export { default as assetsPublicRoutes } from './assets.public.routes.js';
// naru (specs/file-transfer.md P1): keeps the assets folder from growing without end.
export { startAssetsRetention, runAssetsRetention } from './services/assets-retention.service.js';
// naru (M11): the morning briefing hands out signed links to its mp3 the same way (specs/file-transfer.md P2).
export { signAssetLink } from './services/asset-links.service.js';
