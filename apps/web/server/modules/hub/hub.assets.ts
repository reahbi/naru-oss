import { existsSync } from 'node:fs';

import type express from 'express';

import { resolveAttachmentAssetFile } from '@/modules/assets/services/image-assets.service.js';

import {
  PROBE_TIMEOUT_MS,
  findAssetOwner,
  forgetAssetOwner,
  rememberOwner,
  rememberedOwner,
} from './hub.asset-owners.js';
import { answering } from './hub.health.js';
import { listRemoteComputers, type RemoteComputer } from './hub.registry.js';
import { relayHttp } from './hub.relay.js';
import { remoteToken } from './hub.tokens.js';

/**
 * naru (M7): files and voice replies of another computer's sessions live in that
 * computer's attachment store. When the hub does not have the asset, it asks the
 * other computers and relays the one that does.
 *
 * naru (specs/file-transfer.md P3): which computer that is gets remembered and
 * the probes run together — see hub.asset-owners.ts for why.
 */
export function createHubAssetsFallback(authenticate: express.RequestHandler): express.RequestHandler {
  const probe = async (computer: RemoteComputer, target: string): Promise<boolean> => {
    try {
      const response = await fetch(`${computer.origin}${target}`, {
        method: 'HEAD',
        headers: { Authorization: `Bearer ${await remoteToken(computer)}` },
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
      return response.ok;
    } catch {
      return false;
    }
  };

  return (request, response, next) => {
    const match = /^\/(files|images)\/([^/]+)$/.exec(request.path);
    // A computer that just failed to answer is not asked (hub.health.ts).
    const computers = answering(listRemoteComputers());
    if (!match || (request.method !== 'GET' && request.method !== 'HEAD') || computers.length === 0) {
      next();
      return;
    }
    const assetName = decodeURIComponent(match[2]);
    const local = resolveAttachmentAssetFile(assetName);
    if (!local || existsSync(local)) {
      next();
      return;
    }
    authenticate(request, response, () => {
      void (async () => {
        const target = `/api/assets/${match[1]}/${match[2]}`;

        const remembered = rememberedOwner(assetName, computers);
        if (remembered) {
          try {
            await relayHttp(remembered, request, response, target);
            return;
          } catch {
            // That computer went away mid-request. Forget it and ask around
            // again — unless the reply had already started, in which case there
            // is nothing left to do with this response.
            forgetAssetOwner(assetName);
            if (response.headersSent) {
              return;
            }
          }
        }

        const owner = await findAssetOwner(computers, (computer) => probe(computer, target));
        if (!owner) {
          next();
          return;
        }
        rememberOwner(assetName, owner.id);
        await relayHttp(owner, request, response, target);
      })();
    });
  };
}
