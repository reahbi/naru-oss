import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * naru (naru-kit §6.5 ⑧): the few `tailscale` commands the "connect other
 * devices" screen needs — read the status, read what `serve` shares, and share
 * this server on the tailnet with `serve`. There is deliberately no way to run
 * `funnel` (PLAN §8): only `serve` builds a command line that changes anything.
 * The binary is found the way scripts/naru-doctor.mjs does (the app's own CLI
 * first, then PATH), and is run with execFile-style arguments, never a shell.
 */

export type RunResult = {
  code: number | null;
  stdout: string;
  stderr: string;
  /** spawn failed (ENOENT when the binary is not there). */
  error?: NodeJS.ErrnoException | null;
  /** Resolved early because the output matched `resolveWhen`; the command keeps running. */
  early?: boolean;
  timedOut?: boolean;
};

export type RunOptions = {
  timeoutMs?: number;
  /** Resolve as soon as the output so far matches; the process then lives on for `keepAliveMs`. */
  resolveWhen?: (output: string) => boolean;
  keepAliveMs?: number;
};

export type CommandRunner = (file: string, args: string[], options?: RunOptions) => Promise<RunResult>;

export const runCommand: CommandRunner = (file, args, options = {}) => new Promise((resolve) => {
  let stdout = '';
  let stderr = '';
  let settled = false;
  let killTimer: NodeJS.Timeout | null = null;
  const finish = (result: RunResult) => {
    if (settled) return;
    settled = true;
    resolve(result);
  };
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false });
  } catch (error) {
    finish({ code: null, stdout, stderr, error: error as NodeJS.ErrnoException });
    return;
  }
  const timeout = setTimeout(() => {
    child.kill();
    finish({ code: null, stdout, stderr, timedOut: true });
  }, options.timeoutMs ?? 15_000);
  const onOutput = () => {
    if (settled || !options.resolveWhen?.(`${stdout}\n${stderr}`)) return;
    clearTimeout(timeout);
    // Waits for the user (e.g. to allow HTTPS on the tailnet), then finishes on its own.
    killTimer = setTimeout(() => child.kill(), options.keepAliveMs ?? 10 * 60_000);
    killTimer.unref();
    finish({ code: null, stdout, stderr, early: true });
  };
  child.stdout?.on('data', (chunk) => { stdout += String(chunk); onOutput(); });
  child.stderr?.on('data', (chunk) => { stderr += String(chunk); onOutput(); });
  child.on('error', (error) => {
    clearTimeout(timeout);
    finish({ code: null, stdout, stderr, error });
  });
  child.on('close', (code) => {
    clearTimeout(timeout);
    if (killTimer) clearTimeout(killTimer);
    finish({ code, stdout, stderr });
  });
});

/** Where the tailscale CLI can be, in order: the installed app's own binary, then whatever PATH finds. */
export function tailscaleCandidates(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string[] {
  if (platform === 'darwin') return ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', 'tailscale'];
  if (platform === 'win32') return [path.win32.join(env.ProgramFiles || 'C:\\Program Files', 'Tailscale', 'tailscale.exe'), 'tailscale'];
  return ['tailscale'];
}

export type TailscaleStatusJson = {
  BackendState?: string;
  AuthURL?: string;
  CertDomains?: string[] | null;
  Self?: TailscalePeerJson;
  User?: Record<string, { LoginName?: string; DisplayName?: string }> | null;
  Peer?: Record<string, TailscalePeerJson> | null;
};

export type TailscalePeerJson = {
  HostName?: string;
  DNSName?: string;
  OS?: string;
  Online?: boolean;
  Tags?: string[] | null;
  UserID?: number | string;
};

export type ServeStatusJson = {
  TCP?: Record<string, unknown> | null;
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string; Path?: string; Text?: string }> | null }> | null;
  AllowFunnel?: Record<string, boolean> | null;
};

export type TailscaleStatusRead =
  | { installed: false }
  | { installed: true; binary: string; json: TailscaleStatusJson | null; detail: string | null };

export type ServeResult = { ok: true; detail: string } | { ok: false; approveUrl: string | null; detail: string };

export type TailscaleCli = {
  status(): Promise<TailscaleStatusRead>;
  serveStatus(): Promise<ServeStatusJson | null>;
  /** `tailscale serve --bg <port>`: this server on the tailnet only, over https. */
  serve(port: number): Promise<ServeResult>;
};

const APPROVE_URL = /https:\/\/login\.tailscale\.com\/\S+/;

function parseJson<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

export function createTailscaleCli({
  run = runCommand,
  exists = fs.existsSync,
  platform = process.platform,
  env = process.env,
}: { run?: CommandRunner; exists?: (file: string) => boolean; platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv } = {}): TailscaleCli {
  let found: string | null = null;

  /** Runs the first candidate that starts; null when none is installed. */
  const tailscale = async (args: string[], options?: RunOptions): Promise<{ binary: string; result: RunResult } | null> => {
    if (args.includes('funnel')) throw new Error('naru never runs tailscale funnel');
    const candidates = found ? [found] : tailscaleCandidates(platform, env).filter((file) => (!path.isAbsolute(file) && !path.win32.isAbsolute(file)) || exists(file));
    for (const binary of candidates) {
      const result = await run(binary, args, options);
      if (result.error?.code === 'ENOENT') continue;
      found = binary;
      return { binary, result };
    }
    found = null;
    return null;
  };

  return {
    async status() {
      const ran = await tailscale(['status', '--json'], { timeoutMs: 10_000 });
      if (!ran) return { installed: false };
      const json = parseJson<TailscaleStatusJson>(ran.result.stdout);
      const detail = (ran.result.stderr || (json ? '' : ran.result.stdout)).trim().slice(0, 400) || null;
      return { installed: true, binary: ran.binary, json: json && typeof json === 'object' ? json : null, detail };
    },
    async serveStatus() {
      const ran = await tailscale(['serve', 'status', '--json'], { timeoutMs: 10_000 });
      if (!ran || ran.result.code !== 0) return null;
      // Nothing shared prints `{}` (or nothing at all on some versions).
      return ran.result.stdout.trim() ? parseJson<ServeStatusJson>(ran.result.stdout) : {};
    },
    async serve(port) {
      if (!Number.isInteger(port) || port <= 0 || port > 65535) return { ok: false, approveUrl: null, detail: `bad port ${port}` };
      // When HTTPS is not yet allowed on the tailnet, serve prints a login.tailscale.com link and
      // waits until the owner allows it; that link is handed to the screen and serve finishes later.
      const ran = await tailscale(['serve', '--bg', String(port)], { timeoutMs: 30_000, resolveWhen: (output) => APPROVE_URL.test(output) });
      if (!ran) return { ok: false, approveUrl: null, detail: 'tailscale is not installed' };
      const output = `${ran.result.stdout}\n${ran.result.stderr}`.trim();
      if (ran.result.early) return { ok: false, approveUrl: output.match(APPROVE_URL)?.[0] ?? null, detail: output.slice(0, 400) };
      if (ran.result.code === 0) return { ok: true, detail: output.slice(0, 400) };
      return { ok: false, approveUrl: output.match(APPROVE_URL)?.[0] ?? null, detail: (output || (ran.result.timedOut ? 'timed out' : `exit ${ran.result.code}`)).slice(0, 400) };
    },
  };
}

/** Windows: the "naru" Task Scheduler task (scripts/naru-server-windows.ps1) is running its restart loop. */
export async function windowsNaruTaskRunning(run: CommandRunner = runCommand): Promise<boolean> {
  const result = await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', '(Get-ScheduledTask -TaskName naru -ErrorAction SilentlyContinue).State'], { timeoutMs: 15_000 });
  return result.code === 0 && result.stdout.trim() === 'Running';
}
