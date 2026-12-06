import { readFile, access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import spawn from 'cross-spawn';

import {
  parseAgyModelsOutput,
  queryAgyModelsOutput,
} from '@/modules/providers/list/gemini/gemini-models.provider.js';
import {
  createOsKeychainAdapter,
  extractEmailFromGeminiPayload,
} from '@/modules/provider-accounts/credential-adapters.js';
import { resolveGeminiCliPath, withCliDirOnPath } from '@/shared/gemini-cli-path.js';
import type { IProviderAuth } from '@/shared/interfaces.js';
import type { ProviderAuthStatus } from '@/shared/types.js';
import { readObjectRecord, stripAnsiSequences } from '@/shared/utils.js';

export type GeminiProviderAuthDependencies = {
  homedir?: () => string;
};

type AgySignIn = {
  method: 'adc' | 'agy_cli';
  email: string | null;
};

export class GeminiProviderAuth implements IProviderAuth {
  private readonly dependencies: GeminiProviderAuthDependencies;

  constructor(dependencies: GeminiProviderAuthDependencies = {}) {
    this.dependencies = dependencies;
  }

  private getHomeDir(): string {
    return (this.dependencies.homedir ?? os.homedir)();
  }

  /**
   * Checks whether the Antigravity CLI (`agy`) is available on this host.
   */
  private checkInstalled(cliPath: string): boolean {
    try {
      const result = spawn.sync(cliPath, ['--version'], {
        stdio: 'ignore',
        timeout: 15_000,
        windowsHide: true,
        env: withCliDirOnPath(process.env, cliPath),
      });
      return !result.error && result.status === 0;
    } catch {
      return false;
    }
  }

  private async readJsonFile(filePath: string): Promise<Record<string, unknown> | null> {
    try {
      return readObjectRecord(JSON.parse(await readFile(filePath, 'utf8')));
    } catch {
      return null;
    }
  }

  private async isAdcEnabled(): Promise<boolean> {
    if (process.env.AGY_ADC_AUTH === 'true' || process.env.AGY_ADC_AUTH === '1') {
      return true;
    }

    const config = await this.readJsonFile(
      path.join(this.getHomeDir(), '.gemini', 'config', 'config.json'),
    );
    return config?.enableAdc === true;
  }

  /**
   * The login agy already holds, read from its own files.
   *
   * naru (2026-11-22, specs/gemini-agy.md B-3): the first port decided "signed
   * in" by running `agy models`, a network call that takes ~2.6s and reports
   * "not signed in" whenever the connection is down, and it could only label the
   * account "Antigravity Account". agy writes the chosen login type to
   * `~/.gemini/settings.json`, its token to `oauth_creds.json` and the signed-in
   * address to `google_accounts.json`, so those answer both questions offline.
   */
  private async readSignIn(): Promise<AgySignIn | null> {
    if (await this.isAdcEnabled()) {
      return { method: 'adc', email: 'Google Cloud ADC' };
    }

    const geminiDir = path.join(this.getHomeDir(), '.gemini');
    const settings = await this.readJsonFile(path.join(geminiDir, 'settings.json'));
    const auth = readObjectRecord(readObjectRecord(settings?.security)?.auth);
    const selectedType = typeof auth?.selectedType === 'string' ? auth.selectedType.trim() : '';

    // Prefer the live `agy` OS keychain login (`id_token_email`) over legacy
    // `~/.gemini/google_accounts.json`, which `agy` does not update on account switch.
    let keychainEmail: string | null = null;
    if (!this.dependencies.homedir) {
      const keychainRaw = createOsKeychainAdapter().read('gemini', 'antigravity');
      if (keychainRaw) {
        keychainEmail = extractEmailFromGeminiPayload(keychainRaw) ?? 'Antigravity Account';
      }
    }
    if (keychainEmail) {
      return { method: 'agy_cli', email: keychainEmail };
    }

    if (!selectedType) {
      return null;
    }

    const accounts = await this.readJsonFile(path.join(geminiDir, 'google_accounts.json'));
    const activeAccount = typeof accounts?.active === 'string' && accounts.active.trim()
      ? accounts.active.trim()
      : null;

    const hasToken = await access(path.join(geminiDir, 'oauth_creds.json'))
      .then(() => true)
      .catch(() => false);
    if (!hasToken && !activeAccount) {
      return null;
    }

    return { method: 'agy_cli', email: activeAccount ?? 'Antigravity Account' };
  }

  /**
   * Returns Antigravity CLI (`agy`) installation and authentication status from
   * agy's own login files, falling back to asking the CLI (`agy models`) when
   * those files say nothing.
   */
  async getStatus(): Promise<ProviderAuthStatus> {
    const cliPath = resolveGeminiCliPath(process.env.AGY_PATH);
    const installed = this.checkInstalled(cliPath);

    if (!installed) {
      return {
        installed: false,
        provider: 'gemini',
        authenticated: false,
        email: null,
        method: null,
        error: 'Antigravity CLI (agy) is not installed',
      };
    }

    const signIn = await this.readSignIn();
    if (signIn) {
      return {
        installed: true,
        provider: 'gemini',
        authenticated: true,
        email: signIn.email,
        method: signIn.method,
      };
    }

    const modelsQuery = await queryAgyModelsOutput(cliPath);
    const models = parseAgyModelsOutput(modelsQuery.stdout);
    if (models.length > 0) {
      return {
        installed: true,
        provider: 'gemini',
        authenticated: true,
        email: 'Antigravity Account',
        method: 'agy_cli',
      };
    }

    const combined = stripAnsiSequences(`${modelsQuery.stdout}\n${modelsQuery.stderr}`).trim();
    const needsSignIn = /please sign in|authentication required|not signed in|sign in/i.test(combined);

    return {
      installed: true,
      provider: 'gemini',
      authenticated: false,
      email: null,
      method: null,
      error: needsSignIn
        ? 'Not signed in. Click Login (runs `agy`) to sign in with Google.'
        : 'Antigravity CLI is not authenticated',
    };
  }
}
