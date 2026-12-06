// naru desktop (M3, multi-machine §5): the main process gets each computer's
// JWT by trading the Tailscale identity (POST /api/auth/tailscale, no Origin —
// main-process requests send none) and keeps it encrypted with safeStorage.
// Pages never fetch other computers; tabs load their own origin.
import fs from 'node:fs/promises';
import path from 'node:path';

import { net, safeStorage } from 'electron';

export class TokenStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.tokens = new Map();
  }

  async load() {
    try {
      const parsed = JSON.parse(await fs.readFile(this.filePath, 'utf8'));
      for (const [hostId, value] of Object.entries(parsed || {})) {
        try {
          const text = safeStorage.isEncryptionAvailable()
            ? safeStorage.decryptString(Buffer.from(String(value), 'base64'))
            : null;
          if (text) this.tokens.set(hostId, text);
        } catch {
          // a token from another machine or keychain: drop it
        }
      }
    } catch {
      // no file yet
    }
  }

  async persist() {
    if (!safeStorage.isEncryptionAvailable()) return; // never write a JWT in clear
    const out = {};
    for (const [hostId, token] of this.tokens) {
      out[hostId] = safeStorage.encryptString(token).toString('base64');
    }
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await fs.writeFile(this.filePath, JSON.stringify(out), { mode: 0o600 });
  }

  get(hostId) {
    return this.tokens.get(hostId) || null;
  }

  async set(hostId, token) {
    if (!token) return;
    this.tokens.set(hostId, token);
    await this.persist();
  }

  async clear(hostId) {
    this.tokens.delete(hostId);
    await this.persist();
  }
}

/** POST /api/auth/tailscale on a computer's ts.net address. Returns the JWT or null. */
export async function exchangeTailscaleIdentity(baseUrl) {
  if (!baseUrl || !baseUrl.startsWith('https://')) return null;
  try {
    const response = await net.fetch(`${baseUrl}/api/auth/tailscale`, { method: 'POST' });
    if (!response.ok) return null;
    const body = await response.json();
    return typeof body?.token === 'string' ? body.token : null;
  } catch {
    return null;
  }
}

/** True when the token still opens this computer (GET /api/auth/user). */
export async function isTokenValid(baseUrl, token) {
  if (!baseUrl || !token) return false;
  try {
    const response = await net.fetch(`${baseUrl}/api/auth/user`, { headers: { Authorization: `Bearer ${token}` } });
    return response.ok;
  } catch {
    return false;
  }
}
