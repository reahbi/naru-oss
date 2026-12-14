import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

// naru (2026-12-10): on Windows the server turns off agy's own auto-update, whose 15-minute check
// opened a terminal window. load-env.ts runs first in the server, so every agy child inherits it.
const applicationRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..', '..');

async function loadEnvValue(platform: string, preset?: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'naru-agy-env-'));
  try {
    await mkdir(path.join(root, 'server'), { recursive: true });
    const loader = path.join(root, 'server', 'load-env.ts');
    await copyFile(path.join(applicationRoot, 'server', 'load-env.ts'), loader);
    const script = `
Object.defineProperty(process, 'platform', { value: ${JSON.stringify(platform)} });
await import(${JSON.stringify(pathToFileURL(loader).href)});
process.stdout.write('VALUE=' + String(process.env.AGY_CLI_DISABLE_AUTO_UPDATE));
`;
    const runner = path.join(root, 'run.mts');
    await writeFile(runner, script, 'utf8');
    const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_PATH: path.join(root, 'auth.db') };
    delete env.AGY_CLI_DISABLE_AUTO_UPDATE;
    if (preset !== undefined) env.AGY_CLI_DISABLE_AUTO_UPDATE = preset;
    // Plain node strips the types: tsx itself misbehaves once process.platform is faked.
    const out = execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', runner], { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return out.slice(out.indexOf('VALUE=') + 'VALUE='.length);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('Windows: agy auto-update is off, with the exact value agy reads', async () => {
  assert.equal(await loadEnvValue('win32'), 'true');
});

test('Windows: a value already set (e.g. in .env) wins', async () => {
  assert.equal(await loadEnvValue('win32', 'false'), 'false');
});

test('macOS: agy keeps updating itself', async () => {
  assert.equal(await loadEnvValue('darwin'), 'undefined');
});
