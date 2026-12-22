import express from 'express';

import { sessionsDb } from '@/modules/database/index.js';
import {
  bootAvdEmulator,
  capturePhoneFrame,
  isPhoneScreenEnabled,
  listAndroidDevices,
  pressPhoneButton,
  rotatePhone,
  setPhoneScreenEnabled,
  stopAvdEmulator,
  swipePhone,
  tapPhone,
  typePhoneText,
} from './android-device.service.js';
import { getComputerScreenStatus } from './computer-screen.service.js';
import { computerScreenSetupState, openLoginItemsPane, openScreenPermissionPane, screenPermissionPane, startComputerScreenSetup } from './computer-screen.setup.js';
import { ensureScreenHostRunning, realScreenHostDeps, screenHostStarting, screenShareOn, turnScreenShareOff } from './computer-screen.lifecycle.js';
import { pageCommentsDb, type PageCommentStatus } from './page-comments.db.js';
import { browserReadiness, lastScene, navigateBrowserTab, openBrowserTab, prepareBrowser, readSideView, readSideViewChecked, writeSideView } from './side-view.service.js';

/**
 * naru (M17, docs/specs/side-view.md §5.1): the side view's state per session. The
 * path names the session, so the hub relays a request about another computer's
 * session there (hub.routing.ts).
 *
 *   GET /api/side-view/sessions/:sessionId          { view, tabs, lastScene }  (closed tabs noticed first)
 *   GET /api/side-view/sessions/:sessionId/last-scene   image/jpeg — the last still of the worked-on tab (memory only)
 *   PUT /api/side-view/sessions/:sessionId/view     { open, width?, tab?, follow? }
 *   GET  /api/side-view/sessions/:sessionId/browser            naru Chrome readiness on the session's computer
 *   POST /api/side-view/sessions/:sessionId/browser/prepare    Settings > Browser on + runtime install (once)
 *   POST /api/side-view/sessions/:sessionId/browser            { url? } open a naru Chrome tab the conversation owns
 *   POST /api/side-view/sessions/:sessionId/browser/navigate   { tab, url? | back? | reload? }
 */
const ID = /^[A-Za-z0-9_-]{1,128}$/;
// Aside tabs are CDP target ids (hex); naru Chrome tabs are naru's own `t` + 12 hex.
const TAB = /^(?:[A-Fa-f0-9]{16,64}|t[0-9a-f]{12})$/;

export function createSideViewRouter(): express.Router {
  const router = express.Router();

  router.param('sessionId', (request, response, next, value) => {
    if (!ID.test(String(value))) {
      response.status(400).json({ error: 'Bad session id' });
      return;
    }
    next();
  });

  router.get('/sessions/:sessionId', async (request, response) => {
    response.json(await readSideViewChecked(request.params.sessionId));
  });

  router.get('/sessions/:sessionId/last-scene', (request, response) => {
    const scene = lastScene(request.params.sessionId);
    if (!scene) {
      response.status(404).json({ error: 'No picture' });
      return;
    }
    response.setHeader('Content-Type', 'image/jpeg');
    response.setHeader('Cache-Control', 'no-store');
    response.send(scene.jpeg);
  });

  const fail = (response: express.Response, error: unknown) => {
    const status = Number((error as { status?: number }).status) || 500;
    response.status(status).json({ error: (error as Error)?.message || String(error) });
  };

  router.get('/sessions/:sessionId/browser', async (_request, response) => {
    try {
      response.json(await browserReadiness());
    } catch (error) {
      fail(response, error);
    }
  });

  router.post('/sessions/:sessionId/browser/prepare', async (_request, response) => {
    try {
      response.json(await prepareBrowser());
    } catch (error) {
      fail(response, error);
    }
  });

  router.post('/sessions/:sessionId/browser/navigate', async (request, response) => {
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>;
    const tab = typeof body.tab === 'string' && TAB.test(body.tab) ? body.tab : null;
    const url = typeof body.url === 'string' && body.url.trim() && body.url.length <= 4000 ? body.url : null;
    if (!tab || (!url && body.back !== true && body.reload !== true)) {
      response.status(400).json({ error: 'tab and url, back or reload are required' });
      return;
    }
    try {
      response.json(await navigateBrowserTab(request.params.sessionId, tab, { url, back: body.back === true, reload: body.reload === true }));
    } catch (error) {
      fail(response, error);
    }
  });

  router.post('/sessions/:sessionId/browser', async (request, response) => {
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>;
    const url = typeof body.url === 'string' && body.url.trim() && body.url.length <= 4000 ? body.url : null;
    try {
      response.json(await openBrowserTab(request.params.sessionId, url));
    } catch (error) {
      fail(response, error);
    }
  });

  router.put('/sessions/:sessionId/view', (request, response) => {
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>;
    if (typeof body.open !== 'boolean') {
      response.status(400).json({ error: 'open must be true or false' });
      return;
    }
    const width = typeof body.width === 'number' && Number.isFinite(body.width) ? Math.round(Math.min(4000, Math.max(200, body.width))) : null;
    const tab = typeof body.tab === 'string' && TAB.test(body.tab) ? (body.tab.startsWith('t') ? body.tab : body.tab.toUpperCase()) : null;
    const follow = body.follow !== false;
    writeSideView(request.params.sessionId, { open: body.open, width, tab, follow });
    response.json(readSideView(request.params.sessionId));
  });

  // naru (T3c): persistent page comments anchored per project URL.
  router.get('/sessions/:sessionId/comments', (request, response) => {
    const session = sessionsDb.getSessionById(request.params.sessionId);
    if (!session?.project_path) {
      response.json({ data: [] });
      return;
    }
    const url = typeof request.query.url === 'string' && request.query.url.trim() ? request.query.url.trim() : null;
    const rawStatus = typeof request.query.status === 'string' ? request.query.status : 'all';
    const status = rawStatus === 'open' || rawStatus === 'resolved' ? rawStatus : 'all';
    response.json({ data: pageCommentsDb.list({ projectPath: session.project_path, url, status }) });
  });

  router.post('/sessions/:sessionId/comments', (request, response) => {
    const session = sessionsDb.getSessionById(request.params.sessionId);
    if (!session?.project_path) {
      response.status(404).json({ error: 'Session project not found' });
      return;
    }
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>;
    const url = typeof body.url === 'string' ? body.url.trim() : '';
    const note = typeof body.note === 'string' ? body.note.trim() : '';
    if (!url || !note) {
      response.status(400).json({ error: 'url and note are required' });
      return;
    }
    const created = pageCommentsDb.create({
      projectPath: session.project_path,
      sessionId: request.params.sessionId,
      url,
      selector: typeof body.selector === 'string' ? body.selector : null,
      xPct: typeof body.xPct === 'number' ? body.xPct : null,
      yPct: typeof body.yPct === 'number' ? body.yPct : null,
      note,
    });
    response.status(201).json({ data: created });
  });

  router.patch('/sessions/:sessionId/comments/:commentId', (request, response) => {
    const session = sessionsDb.getSessionById(request.params.sessionId);
    const existing = pageCommentsDb.get(request.params.commentId);
    if (!session?.project_path || !existing || existing.project_path !== session.project_path) {
      response.status(404).json({ error: 'Comment not found' });
      return;
    }
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>;
    const updated = pageCommentsDb.update(existing.id, {
      ...(typeof body.note === 'string' ? { note: body.note } : {}),
      ...(body.reply === null || typeof body.reply === 'string' ? { reply: body.reply as string | null } : {}),
      ...(body.status === 'open' || body.status === 'resolved' ? { status: body.status as PageCommentStatus } : {}),
    });
    response.json({ data: updated });
  });

  router.delete('/sessions/:sessionId/comments/:commentId', (request, response) => {
    const session = sessionsDb.getSessionById(request.params.sessionId);
    const existing = pageCommentsDb.get(request.params.commentId);
    if (!session?.project_path || !existing || existing.project_path !== session.project_path) {
      response.status(404).json({ error: 'Comment not found' });
      return;
    }
    pageCommentsDb.remove(existing.id);
    response.json({ deleted: true });
  });

  // naru (specs/computer-screen.md): whether this computer's own screen can be opened from the
  // header's [Remote] button (TailRemote ready), or what is still missing. The page asks each
  // computer through the hub relay (/c/<id>/api/side-view/screen/status).
  const screenAnswer = async () => {
    const status = await getComputerScreenStatus();
    // permissionPane: this Mac can put the settings page for what is missing on its own screen.
    // on: naru starts and stops the program with itself on this computer (§13).
    const on = await screenShareOn(realScreenHostDeps()).catch(() => false);
    // Not running although on (it crashed, someone quit it): start it again now, in the background;
    // the pages ask again in a few seconds. No timer does this (§13).
    if (on && status.state === 'stopped' && computerScreenSetupState().state !== 'working') {
      void ensureScreenHostRunning();
    }
    const setup = computerScreenSetupState();
    // Started by naru just now: shown like [켜기]'s last step, so the pages keep asking until it answers.
    const shownSetup = setup.state === 'idle' && on && status.state === 'stopped' && screenHostStarting()
      ? { state: 'working' as const, step: 'start' as const, error: null }
      : setup;
    return { ...status, on, setup: shownSetup, permissionPane: Boolean(screenPermissionPane(status)) };
  };
  router.get('/screen/status', async (_request, response) => {
    try {
      response.setHeader('Cache-Control', 'no-store');
      response.json(await screenAnswer());
    } catch (error) {
      fail(response, error);
    }
  });

  // [Open the permission page] (§10): opens the macOS settings page for the permission still missing, on
  // this Mac's own screen. The switch itself is the person's.
  router.post('/screen/permissions', async (_request, response) => {
    try {
      const opened = await openScreenPermissionPane();
      response.setHeader('Cache-Control', 'no-store');
      response.json({ ...(await screenAnswer()), opened });
    } catch (error) {
      fail(response, error);
    }
  });

  // [끄기] (§13): sharing off for this computer — the program stops now and naru no longer starts it.
  router.post('/screen/off', async (_request, response) => {
    try {
      await turnScreenShareOff();
      response.setHeader('Cache-Control', 'no-store');
      response.json(await screenAnswer());
    } catch (error) {
      fail(response, error);
    }
  });

  // (§13) A Mac where TailRemote still starts itself at sign-in: open Login Items on its screen.
  router.post('/screen/login-items', async (_request, response) => {
    try {
      const opened = await openLoginItemsPane();
      response.setHeader('Cache-Control', 'no-store');
      response.json({ ...(await screenAnswer()), opened });
    } catch (error) {
      fail(response, error);
    }
  });

  // "Turn on screen sharing" (§9): this computer installs and starts TailRemote itself. The answer comes
  // at once; the pages ask /screen/status until the setup is over.
  router.post('/screen/setup', async (_request, response) => {
    try {
      startComputerScreenSetup();
      response.setHeader('Cache-Control', 'no-store');
      response.json(await screenAnswer());
    } catch (error) {
      fail(response, error);
    }
  });

  // naru (T6): Android phone / AVD emulator screen streaming & control routes.
  router.get('/phone/status', async (_request, response) => {
    try {
      const enabled = isPhoneScreenEnabled();
      if (!enabled) {
        response.json({ enabled: false, adbAvailable: true, emulatorAvailable: false, devices: [] });
        return;
      }
      const list = await listAndroidDevices();
      response.json({ enabled: true, ...list });
    } catch (error) {
      fail(response, error);
    }
  });

  router.put('/phone/enabled', (request, response) => {
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>;
    const enabled = setPhoneScreenEnabled(Boolean(body.enabled));
    response.json({ enabled });
  });

  router.post('/phone/avd/boot', (request, response) => {
    if (!isPhoneScreenEnabled()) {
      response.status(403).json({ error: 'Phone screen is turned off' });
      return;
    }
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>;
    const result = bootAvdEmulator(String(body.avdName ?? ''));
    if (!result.ok) {
      response.status(400).json({ error: result.error });
      return;
    }
    response.json({ booted: true });
  });

  router.post('/phone/avd/stop', async (request, response) => {
    if (!isPhoneScreenEnabled()) {
      response.status(403).json({ error: 'Phone screen is turned off' });
      return;
    }
    try {
      const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>;
      await stopAvdEmulator(String(body.serial ?? ''));
      response.json({ stopped: true });
    } catch (error) {
      fail(response, error);
    }
  });

  router.get('/phone/:serial/frame', async (request, response) => {
    if (!isPhoneScreenEnabled()) {
      response.status(403).json({ error: 'Phone screen is turned off' });
      return;
    }
    try {
      const frame = await capturePhoneFrame(request.params.serial);
      response.setHeader('Content-Type', frame.mimeType);
      response.setHeader('Cache-Control', 'no-store');
      response.send(frame.buffer);
    } catch (error) {
      fail(response, error);
    }
  });

  router.post('/phone/:serial/input', async (request, response) => {
    if (!isPhoneScreenEnabled()) {
      response.status(403).json({ error: 'Phone screen is turned off' });
      return;
    }
    try {
      const serial = request.params.serial;
      const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>;
      const kind = String(body.kind ?? '');
      if (kind === 'tap') {
        await tapPhone(serial, Number(body.x), Number(body.y));
      } else if (kind === 'swipe') {
        await swipePhone(serial, Number(body.x1), Number(body.y1), Number(body.x2), Number(body.y2), Number(body.durationMs) || 260);
      } else if (kind === 'button') {
        await pressPhoneButton(serial, String(body.button ?? ''));
      } else if (kind === 'type') {
        await typePhoneText(serial, String(body.text ?? ''));
      } else if (kind === 'rotate') {
        await rotatePhone(serial, body.orientation === 'landscape' ? 'landscape' : 'portrait');
      } else {
        response.status(400).json({ error: 'Unknown input kind' });
        return;
      }
      response.json({ ok: true });
    } catch (error) {
      fail(response, error);
    }
  });

  return router;
}
