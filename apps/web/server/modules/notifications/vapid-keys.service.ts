// @ts-nocheck -- web-push does not provide declarations in this project.
import webPush from 'web-push';

import { vapidKeysDb } from '../database/index.js';

let cachedKeys = null;

function ensureVapidKeys() {
  if (cachedKeys) return cachedKeys;

  // Preserve existing push subscriptions: read the latest stored pair, only generate when absent.
  const existing = vapidKeysDb.getVapidKeys();
  if (existing) {
    cachedKeys = existing;
    return cachedKeys;
  }

  const keys = webPush.generateVAPIDKeys();
  vapidKeysDb.createVapidKeys(keys.publicKey, keys.privateKey);
  cachedKeys = keys;
  return cachedKeys;
}

function getPublicKey() {
  return ensureVapidKeys().publicKey;
}

function configureWebPush() {
  const keys = ensureVapidKeys();
  webPush.setVapidDetails(
    'mailto:noreply@naru.local',
    keys.publicKey,
    keys.privateKey
  );
  console.log('Web Push notifications configured');
}

export { ensureVapidKeys, getPublicKey, configureWebPush };
