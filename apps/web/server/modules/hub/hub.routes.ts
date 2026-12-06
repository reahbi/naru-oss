import express from 'express';

import { HubJoinError, joinRemoteComputer } from './hub.join.js';
import { findRemoteComputer, listRemoteComputers, listUpdateOnlyComputers, saveRemoteComputers, saveUpdateOnlyComputers } from './hub.registry.js';
import { relayHttp } from './hub.relay.js';
import { withoutHubToken } from './hub.routing.js';
import { forgetRemoteToken } from './hub.tokens.js';
import { hubNotificationStatus, startHubNotifications, stopHubNotifications } from './hub.notify.js';

/**
 * Adds the computer at `address` (its tailnet name) to this hub's lists, replacing an
 * older entry for the same computer. Shared by Settings › Computer and the AI's
 * devices_add tool. Throws HubJoinError (a plain Korean cause) when it cannot.
 */
export async function addComputerToHub(address: string, { updateOnly = false, getDeviceId }: { updateOnly?: boolean; getDeviceId: () => string }) {
  const computer = await joinRemoteComputer(address);
  const { origin } = computer;
  const others = (list: typeof computer[]) => list.filter((c) => c.id !== computer.id && c.origin !== origin);
  if (updateOnly) {
    saveRemoteComputers(others(listRemoteComputers()));
    stopHubNotifications(computer.id);
    saveUpdateOnlyComputers([...others(listUpdateOnlyComputers()), computer]);
  } else {
    saveUpdateOnlyComputers(others(listUpdateOnlyComputers()));
    saveRemoteComputers([...others(listRemoteComputers()), computer]);
    startHubNotifications(getDeviceId());
  }
  return computer;
}

/**
 * /api/hub/computers   the other computers this Mac relays (list, add by ts.net name, remove);
 *                      { address, updateOnly: true } adds one that only gets Settings > Update
 * /c/:computerId/...   explicit relay of any path to one computer (REST/SSE; /ws etc. in the WS server)
 */
export function createHubAdminRouter(getDeviceId: () => string): express.Router {
  const router = express.Router();
  router.get('/computers', (_request, response) => {
    response.json({
      computers: listRemoteComputers().map((computer) => ({ ...computer, notifications: hubNotificationStatus(computer.id) })),
      updateOnly: listUpdateOnlyComputers(),
    });
  });
  router.post('/computers', async (request, response) => {
    try {
      const computer = await addComputerToHub(String(request.body?.address ?? ''), { updateOnly: request.body?.updateOnly === true, getDeviceId });
      response.status(201).json({ computer });
    } catch (error) {
      // naru-kit §6.5 ⑧: a plain Korean cause in `error`, what happened in `detail`.
      const failure = error instanceof HubJoinError ? error : new HubJoinError('failed', (error as Error)?.message || String(error));
      console.warn('[naru] hub: could not add a computer:', failure.code, failure.detail);
      response.status(failure.httpStatus).json(failure.toJSON());
    }
  });
  // one-list (2026-12-01): a computer's role — 'work' (its projects show here, relayed) or
  // 'access' (only connects and gets updates; not on any computer button). Joins again,
  // so a computer moved to 'work' gets a fresh relay token.
  router.patch('/computers/:id', async (request, response) => {
    const id = String(request.params.id);
    const role = request.body?.role;
    if (role !== 'work' && role !== 'access') {
      response.status(400).json({ error: 'role must be work or access' });
      return;
    }
    const computer = [...listRemoteComputers(), ...listUpdateOnlyComputers()].find((entry) => entry.id === id);
    if (!computer) {
      response.status(404).json({ error: 'Unknown computer' });
      return;
    }
    try {
      const moved = await addComputerToHub(computer.origin, { updateOnly: role === 'access', getDeviceId });
      response.json({ computer: moved, role });
    } catch (error) {
      const failure = error instanceof HubJoinError ? error : new HubJoinError('failed', (error as Error)?.message || String(error));
      response.status(failure.httpStatus).json(failure.toJSON());
    }
  });
  router.delete('/computers/:id', (request, response) => {
    const id = String(request.params.id);
    saveRemoteComputers(listRemoteComputers().filter((computer) => computer.id !== id));
    saveUpdateOnlyComputers(listUpdateOnlyComputers().filter((computer) => computer.id !== id));
    forgetRemoteToken(id);
    stopHubNotifications(id);
    response.json({ ok: true });
  });
  return router;
}

export function createHubRelayRouter(): express.Router {
  const router = express.Router({ mergeParams: true });
  router.use((request, response) => {
    const computer = findRemoteComputer(String((request.params as Record<string, string>).computerId));
    if (!computer) {
      response.status(404).json({ error: 'Unknown computer' });
      return;
    }
    void relayHttp(computer, request, response, withoutHubToken(request.url));
  });
  return router;
}
