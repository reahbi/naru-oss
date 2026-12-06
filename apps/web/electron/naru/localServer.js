// naru desktop (M3, multi-machine §6): the app never runs a server itself.
// The OS keeps it running (macOS LaunchAgent com.claude.naru, Windows task
// "naru"); if it is not answering, ask the OS to start it and wait.
import { execFile } from 'node:child_process';
import os from 'node:os';

import { net } from 'electron';

// NARU_DESKTOP_LOCAL_URL is only for scripts/e2e (a test server in place of this computer's own).
export const LOCAL_HTTP_URL = process.env.NARU_DESKTOP_LOCAL_URL || 'http://localhost:3001';

export async function fetchJson(url, { timeoutMs = 2000, headers, method, body } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await net.fetch(url, { signal: controller.signal, headers, method, body });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function isServerUp(baseUrl, timeoutMs = 2000) {
  return Boolean(await fetchJson(`${baseUrl}/health`, { timeoutMs }));
}

function run(command, args) {
  return new Promise((resolve) => {
    execFile(command, args, { windowsHide: true }, (error) => resolve(!error));
  });
}

/** Asks the OS to start the naru server, then waits up to `timeoutMs` for it. */
export async function startLocalServer(timeoutMs = 30_000) {
  if (process.platform === 'darwin') {
    await run('launchctl', ['kickstart', `gui/${os.userInfo().uid}/com.claude.naru`]);
  } else if (process.platform === 'win32') {
    await run('schtasks', ['/Run', '/TN', 'naru']);
  }
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await isServerUp(LOCAL_HTTP_URL, 1500)) return true;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return false;
}

/**
 * Where to open the local computer (multi-machine §11-1): its own ts.net
 * origin when that answers within two seconds, else localhost ("local mode").
 */
export async function resolveLocalUrl({ forceLocal = false } = {}) {
  if (!(await isServerUp(LOCAL_HTTP_URL))) {
    await startLocalServer();
  }
  const info = await fetchJson(`${LOCAL_HTTP_URL}/api/computer`);
  if (info?.tsHost && !forceLocal) {
    const tsUrl = `https://${info.tsHost}`;
    if (await isServerUp(tsUrl, 2000)) {
      return { url: tsUrl, localMode: false, info };
    }
  }
  return { url: LOCAL_HTTP_URL, localMode: true, info };
}
