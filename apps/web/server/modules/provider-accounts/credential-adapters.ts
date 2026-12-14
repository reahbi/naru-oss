import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { readObjectRecord, readOptionalString } from '@/shared/utils.js';

import type {
  ClaudeCredentialSnapshot,
  GeminiCredentialSnapshot,
  ManagedProviderId,
  ProviderCredentialSnapshot,
} from './account-pool.types.js';

export type KeychainAdapter = {
  read(service: string, account?: string): string | null;
  write(service: string, account: string | undefined, value: string): boolean;
  remove?(service: string, account?: string): boolean;
};

export type CredentialAdapter = {
  captureCurrent(): Promise<ProviderCredentialSnapshot | null>;
  applySnapshot(snapshot: ProviderCredentialSnapshot): Promise<void>;
  /**
   * Detaches ONLY the local active credentials (never calls server-side `/logout`
   * revoke endpoints) so a fresh OAuth sign-in can start for a second account
   * while the backed-up first account's token stays valid in the vault.
   */
  clearActiveLocal(): Promise<void>;
};

export type CredentialAdapterDeps = {
  homedir?: () => string;
  platform?: NodeJS.Platform;
  keychain?: KeychainAdapter;
};

function readTextIfExists(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

/**
 * Decodes credential strings returned by OS keychains or token files:
 *  - `go-keyring-base64:<b64>` (used by `agy` / `zalando/go-keyring` on macOS)
 *  - hex-encoded UTF-8 (macOS `security -w` when a value contains newlines/non-ASCII)
 *  - plain JSON or base64-encoded JSON
 */
export function decodeKeyringJson(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw || !raw.trim()) return null;
  let text = raw.trim();
  if (text.startsWith('go-keyring-base64:')) {
    try {
      text = Buffer.from(text.slice('go-keyring-base64:'.length), 'base64').toString('utf8').trim();
    } catch {
      return null;
    }
  } else if (/^[0-9a-fA-F]+$/.test(text) && text.length % 2 === 0 && text.length >= 4) {
    try {
      const hexDecoded = Buffer.from(text, 'hex').toString('utf8').trim();
      if (hexDecoded.startsWith('{') || hexDecoded.startsWith('go-keyring-base64:')) {
        return decodeKeyringJson(hexDecoded);
      }
    } catch {
      // Fall through to plain JSON attempt.
    }
  }

  try {
    return readObjectRecord(JSON.parse(text));
  } catch {
    try {
      const b64 = Buffer.from(text, 'base64').toString('utf8').trim();
      if (b64.startsWith('{')) {
        return readObjectRecord(JSON.parse(b64));
      }
    } catch {
      return null;
    }
    return null;
  }
}

function parseEmailFromJwt(token: string | null | undefined): string | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = readObjectRecord(JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')));
    return readOptionalString(payload?.email) ?? null;
  } catch {
    return null;
  }
}

export function extractEmailFromGeminiPayload(raw: string | null | undefined): string | null {
  const parsed = decodeKeyringJson(raw);
  if (!parsed) return null;
  const token = readObjectRecord(parsed.token);
  return (
    readOptionalString(parsed.id_token_email)
    ?? readOptionalString(parsed.email)
    ?? readOptionalString(parsed.user_email)
    ?? readOptionalString(token?.email)
    ?? parseEmailFromJwt(readOptionalString(parsed.id_token) ?? readOptionalString(token?.id_token))
    ?? null
  );
}

function writeTextAtomic(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.naru-tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(tmpPath, 0o600);
    } catch {
      // Ignore chmod failures on non-POSIX filesystems.
    }
  }
  fs.renameSync(tmpPath, filePath);
}

/**
 * OS keychain helper for macOS (`security`) and Windows (Credential Manager
 * via PowerShell). Linux uses file-based credential files so it returns null.
 */
function isHexEncodedKeyringSecret(value: string): boolean {
  if (!/^[0-9a-fA-F]+$/.test(value) || value.length < 4 || value.length % 2 !== 0) {
    return false;
  }
  try {
    const decoded = Buffer.from(value, 'hex').toString('utf8').trim();
    return decoded.startsWith('{') || decoded.startsWith('go-keyring-base64:');
  } catch {
    return false;
  }
}

function removeFileIfExists(filePath: string): void {
  try {
    fs.rmSync(filePath, { force: true });
  } catch {
    // Best-effort cleanup of stale sibling credential files.
  }
}

export function createOsKeychainAdapter(platform: NodeJS.Platform = process.platform): KeychainAdapter {
  if (platform === 'darwin') {
    return {
      read(service, account) {
        try {
          const args = ['find-generic-password', '-s', service];
          if (account) args.push('-a', account);
          args.push('-w');
          const out = execFileSync('/usr/bin/security', args, {
            encoding: 'utf8',
            timeout: 4_000,
            stdio: ['ignore', 'pipe', 'ignore'],
          });
          return out.replace(/\r?\n$/, '');
        } catch {
          return null;
        }
      },
      write(service, account, value) {
        try {
          const args = ['add-generic-password', '-U', '-s', service];
          args.push('-a', account || os.userInfo().username || 'default');
          // macOS `security find-generic-password -w` prints hex for values containing
          // newlines or non-ASCII bytes; restore those raw bytes with `-X` instead of `-w`.
          if (isHexEncodedKeyringSecret(value)) {
            args.push('-X', value);
          } else {
            args.push('-w', value);
          }
          execFileSync('/usr/bin/security', args, {
            timeout: 4_000,
            stdio: ['ignore', 'ignore', 'ignore'],
          });
          return true;
        } catch {
          return false;
        }
      },
      remove(service, account) {
        try {
          const args = ['delete-generic-password', '-s', service];
          if (account) args.push('-a', account);
          execFileSync('/usr/bin/security', args, {
            timeout: 4_000,
            stdio: ['ignore', 'ignore', 'ignore'],
          });
          return true;
        } catch {
          return false;
        }
      },
    };
  }

  return {
    read: () => null,
    write: () => false,
    remove: () => false,
  };
}

function parseEmailFromGoogleAccounts(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const parsed = readObjectRecord(JSON.parse(raw));
    return readOptionalString(parsed?.active) ?? null;
  } catch {
    return null;
  }
}

function parseEmailFromClaudeJson(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const parsed = readObjectRecord(JSON.parse(raw));
    const oauthAccount = readObjectRecord(parsed?.oauthAccount);
    return (
      readOptionalString(oauthAccount?.emailAddress)
      ?? readOptionalString(oauthAccount?.email)
      ?? readOptionalString(parsed?.email)
      ?? null
    );
  } catch {
    return null;
  }
}

function parseEmailFromClaudeCreds(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const parsed = readObjectRecord(JSON.parse(raw));
    return readOptionalString(parsed?.email) ?? readOptionalString(parsed?.user) ?? null;
  } catch {
    return null;
  }
}

export function createGeminiCredentialAdapter(deps: CredentialAdapterDeps = {}): CredentialAdapter {
  const homedir = deps.homedir ?? os.homedir;
  const platform = deps.platform ?? process.platform;
  const keychain = deps.keychain ?? createOsKeychainAdapter(platform);

  const geminiDir = () => path.join(homedir(), '.gemini');
  const oauthPath = () => path.join(geminiDir(), 'oauth_creds.json');
  const agyTokenPath = () => path.join(geminiDir(), 'antigravity-cli', 'antigravity-oauth-token');
  const googleAccountsPath = () => path.join(geminiDir(), 'google_accounts.json');
  const settingsPath = () => path.join(geminiDir(), 'settings.json');

  return {
    async captureCurrent(): Promise<GeminiCredentialSnapshot | null> {
      const keychainSecret = keychain.read('gemini', 'antigravity');
      const oauthCredsRaw = readTextIfExists(oauthPath());
      const antigravityTokenRaw = readTextIfExists(agyTokenPath());
      const googleAccountsRaw = readTextIfExists(googleAccountsPath());

      let settingsAuthType: string | null = null;
      const settingsRaw = readTextIfExists(settingsPath());
      if (settingsRaw) {
        try {
          const parsed = readObjectRecord(JSON.parse(settingsRaw));
          const auth = readObjectRecord(readObjectRecord(parsed?.security)?.auth);
          settingsAuthType = readOptionalString(auth?.selectedType) ?? null;
        } catch {
          settingsAuthType = null;
        }
      }

      if (!keychainSecret && !oauthCredsRaw && !antigravityTokenRaw) {
        return null;
      }

      // `agy` stores the live signed-in email in its OS keychain payload (`id_token_email`),
      // whereas `~/.gemini/google_accounts.json` is legacy gemini-cli state that `agy` does
      // not update when switching accounts. Always prefer the live keychain/token email first!
      const email = extractEmailFromGeminiPayload(keychainSecret)
        ?? extractEmailFromGeminiPayload(antigravityTokenRaw)
        ?? extractEmailFromGeminiPayload(oauthCredsRaw)
        ?? parseEmailFromGoogleAccounts(googleAccountsRaw);
      return {
        provider: 'gemini',
        email,
        keychainSecret,
        oauthCredsRaw,
        antigravityTokenRaw,
        googleAccountsRaw,
        settingsAuthType,
        capturedAt: new Date().toISOString(),
      };
    },

    async applySnapshot(snapshot: ProviderCredentialSnapshot): Promise<void> {
      if (snapshot.provider !== 'gemini') {
        throw new Error('Invalid credential snapshot for gemini');
      }

      let wroteAnyToken = false;
      if (snapshot.keychainSecret) {
        const written = keychain.write('gemini', 'antigravity', snapshot.keychainSecret);
        if (written) {
          wroteAnyToken = true;
        } else if (platform === 'darwin') {
          throw new Error('Failed to write Gemini credentials to macOS Keychain.');
        }
      } else {
        keychain.remove?.('gemini', 'antigravity');
      }
      if (snapshot.oauthCredsRaw) {
        writeTextAtomic(oauthPath(), snapshot.oauthCredsRaw);
        wroteAnyToken = true;
      } else {
        removeFileIfExists(oauthPath());
      }
      if (snapshot.antigravityTokenRaw) {
        writeTextAtomic(agyTokenPath(), snapshot.antigravityTokenRaw);
        wroteAnyToken = true;
      } else {
        removeFileIfExists(agyTokenPath());
      }
      if (!wroteAnyToken) {
        throw new Error('Could not apply Gemini credentials on this computer.');
      }
      if (snapshot.email) {
        const existingRaw = readTextIfExists(googleAccountsPath());
        let existing: Record<string, unknown> = {};
        try {
          existing = (existingRaw ? JSON.parse(existingRaw) : {}) as Record<string, unknown>;
        } catch {
          existing = {};
        }
        writeTextAtomic(
          googleAccountsPath(),
          JSON.stringify({ ...existing, active: snapshot.email }, null, 2),
        );
      } else if (snapshot.googleAccountsRaw) {
        writeTextAtomic(googleAccountsPath(), snapshot.googleAccountsRaw);
      }
      if (snapshot.settingsAuthType) {
        const existingRaw = readTextIfExists(settingsPath());
        let existing: Record<string, unknown> = {};
        try {
          existing = (existingRaw ? JSON.parse(existingRaw) : {}) as Record<string, unknown>;
        } catch {
          existing = {};
        }
        const security = readObjectRecord(existing.security) ?? {};
        const auth = readObjectRecord(security.auth) ?? {};
        writeTextAtomic(
          settingsPath(),
          JSON.stringify({
            ...existing,
            security: {
              ...security,
              auth: { ...auth, selectedType: snapshot.settingsAuthType },
            },
          }, null, 2),
        );
      }
    },

    async clearActiveLocal(): Promise<void> {
      keychain.remove?.('gemini', 'antigravity');
      for (const p of [oauthPath(), agyTokenPath()]) {
        try { fs.rmSync(p, { force: true }); } catch { /* ignore */ }
      }
      const existingRaw = readTextIfExists(googleAccountsPath());
      if (existingRaw) {
        try {
          const existing = JSON.parse(existingRaw) as Record<string, unknown>;
          writeTextAtomic(googleAccountsPath(), JSON.stringify({ ...existing, active: '' }, null, 2));
        } catch {
          // Ignore malformed google_accounts.json.
        }
      }
    },
  };
}

export function createClaudeCredentialAdapter(deps: CredentialAdapterDeps = {}): CredentialAdapter {
  const homedir = deps.homedir ?? os.homedir;
  const platform = deps.platform ?? process.platform;
  const keychain = deps.keychain ?? createOsKeychainAdapter(platform);

  const claudeDir = () => path.join(homedir(), '.claude');
  const credentialsFilePath = () => path.join(claudeDir(), '.credentials.json');
  const claudeJsonPath = () => path.join(homedir(), '.claude.json');

  return {
    async captureCurrent(): Promise<ClaudeCredentialSnapshot | null> {
      const keychainSecret = keychain.read('Claude Code-credentials');
      const credentialsFileRaw = readTextIfExists(credentialsFilePath());
      const claudeJsonRaw = readTextIfExists(claudeJsonPath());

      let oauthAccountRaw: string | null = null;
      if (claudeJsonRaw) {
        try {
          const parsed = readObjectRecord(JSON.parse(claudeJsonRaw));
          if (parsed?.oauthAccount && typeof parsed.oauthAccount === 'object') {
            oauthAccountRaw = JSON.stringify(parsed.oauthAccount);
          }
        } catch {
          oauthAccountRaw = null;
        }
      }

      if (!keychainSecret && !credentialsFileRaw) {
        return null;
      }

      const email = parseEmailFromClaudeJson(claudeJsonRaw)
        ?? parseEmailFromClaudeCreds(credentialsFileRaw)
        ?? parseEmailFromClaudeCreds(keychainSecret);

      return {
        provider: 'claude',
        email,
        keychainSecret,
        credentialsFileRaw,
        oauthAccountRaw,
        capturedAt: new Date().toISOString(),
      };
    },

    async applySnapshot(snapshot: ProviderCredentialSnapshot): Promise<void> {
      if (snapshot.provider !== 'claude') {
        throw new Error('Invalid credential snapshot for claude');
      }

      const secretPayload = snapshot.keychainSecret ?? snapshot.credentialsFileRaw;
      let wroteAnyToken = false;
      if (secretPayload) {
        const written = keychain.write('Claude Code-credentials', undefined, secretPayload);
        if (written) {
          wroteAnyToken = true;
        } else if (platform === 'darwin' && !snapshot.credentialsFileRaw) {
          throw new Error('Failed to write Claude credentials to macOS Keychain.');
        }
      }
      if (snapshot.credentialsFileRaw) {
        writeTextAtomic(credentialsFilePath(), snapshot.credentialsFileRaw);
        wroteAnyToken = true;
      } else if (snapshot.keychainSecret && platform !== 'darwin') {
        writeTextAtomic(credentialsFilePath(), snapshot.keychainSecret);
        wroteAnyToken = true;
      } else {
        removeFileIfExists(credentialsFilePath());
      }
      if (!wroteAnyToken) {
        throw new Error('Could not apply Claude credentials on this computer.');
      }

      if (snapshot.oauthAccountRaw) {
        const existingRaw = readTextIfExists(claudeJsonPath());
        let existing: Record<string, unknown> = {};
        try {
          existing = (existingRaw ? JSON.parse(existingRaw) : {}) as Record<string, unknown>;
        } catch {
          existing = {};
        }
        try {
          const parsedAccount = JSON.parse(snapshot.oauthAccountRaw) as Record<string, unknown>;
          writeTextAtomic(
            claudeJsonPath(),
            JSON.stringify({ ...existing, oauthAccount: parsedAccount }, null, 2),
          );
        } catch {
          // Skip malformed oauthAccount metadata.
        }
      }
    },

    async clearActiveLocal(): Promise<void> {
      keychain.remove?.('Claude Code-credentials');
      try { fs.rmSync(credentialsFilePath(), { force: true }); } catch { /* ignore */ }
      const existingRaw = readTextIfExists(claudeJsonPath());
      if (existingRaw) {
        try {
          const existing = JSON.parse(existingRaw) as Record<string, unknown>;
          if ('oauthAccount' in existing) {
            const next = { ...existing };
            delete next.oauthAccount;
            writeTextAtomic(claudeJsonPath(), JSON.stringify(next, null, 2));
          }
        } catch {
          // Ignore malformed .claude.json.
        }
      }
    },
  };
}

export function createDefaultCredentialAdapters(
  deps: CredentialAdapterDeps = {},
): Record<ManagedProviderId, CredentialAdapter> {
  return {
    gemini: createGeminiCredentialAdapter(deps),
    claude: createClaudeCredentialAdapter(deps),
  };
}
