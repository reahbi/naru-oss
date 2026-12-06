import { normalizeTsHost } from '@/modules/access-guard/index.js';
import { normalizeRemoteOrigin, type RemoteComputer } from '@/modules/hub/hub.registry.js';
import { parseOwnerLogins } from '@/modules/tailscale-auth/tailscale-auth.service.js';

import { readEnvFile, writeEnvKeys } from './env-file.js';
import type { ServeStatusJson, TailscaleCli, TailscaleStatusJson } from './tailscale-cli.js';

/**
 * naru (naru-kit §6.5 ⑧, "다른 기기 연결"): what stands between this computer
 * and the owner's other devices, as one next step, and the one button that does
 * the README's terminal steps — `tailscale serve --bg <port>` (never funnel),
 * NARU_TS_HOST and NARU_OWNER_LOGINS into apps/web/.env, a restart.
 */

export type DeviceConnectStep = 'install-tailscale' | 'login-tailscale' | 'open-this-computer' | 'restart-needed' | 'ready' | 'funnel-on';

/** Why the button cannot just go ahead. */
export type DeviceConnectProblem = 'no-account' | 'serve-root-taken' | 'ts-host-mismatch' | 'not-loopback' | 'platform-mode';

export type DeviceConnectStatus = {
  nextStep: DeviceConnectStep;
  tailscale: { installed: boolean; backendState: string | null; detail: string | null };
  /** This computer's MagicDNS name (no trailing dot). */
  dnsName: string | null;
  /** The Tailscale login this computer is signed in with. */
  loginName: string | null;
  /** HTTPS certificates are allowed on the tailnet (else `serve` first asks the owner to allow them). */
  httpsEnabled: boolean;
  /** `serve` proxies `/` to this server. */
  serving: boolean;
  /** `serve` proxies `/` to something else (another program, another port). */
  serveRootElsewhere: string | null;
  funnel: boolean;
  /** NARU_TS_HOST / NARU_OWNER_LOGINS as apps/web/.env has them and as this running server read them. */
  envFile: { tsHost: string | null; ownerLogins: string[] };
  running: { tsHost: string | null; ownerLogins: string[] };
  hasAccount: boolean;
  /** The server can restart itself (launchd KeepAlive, the Windows "naru" task loop). */
  canRestart: boolean;
  /** https://<dnsName> once ready. */
  address: string | null;
  problems: DeviceConnectProblem[];
};

export type Supervisor = 'launchd' | 'windows-task' | 'systemd' | null;

export type DeviceConnectDependencies = {
  tailscale: TailscaleCli;
  /** This server's port (SERVER_PORT). */
  port: number;
  /** apps/web/.env */
  envFilePath: string;
  /** The environment this server started with (process.env). */
  env: NodeJS.ProcessEnv;
  hasAccount: () => boolean;
  isPlatform: boolean;
  supervisor: () => Promise<Supervisor>;
};

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function dnsNameOf(json: TailscaleStatusJson | null): string | null {
  const name = json?.Self?.DNSName?.trim().replace(/\.$/, '').toLowerCase();
  return name || null;
}

function loginNameOf(json: TailscaleStatusJson | null): string | null {
  const id = json?.Self?.UserID;
  if (id === undefined || id === null) return null;
  return json?.User?.[String(id)]?.LoginName?.trim() || null;
}

const PROXY_PORT = /^(?:https?(?:\+insecure)?:\/\/)?(?:127\.0\.0\.1|localhost|\[::1\])?:(\d+)\/?$/i;

/** What `serve` does with `/` on this computer's name: this server, something else, or nothing. */
export function readServeRoot(serve: ServeStatusJson | null, dnsName: string | null, port: number): { serving: boolean; elsewhere: string | null; funnel: boolean } {
  const funnel = Boolean(serve?.AllowFunnel && Object.values(serve.AllowFunnel).some(Boolean));
  let serving = false;
  let elsewhere: string | null = null;
  for (const [hostPort, web] of Object.entries(serve?.Web ?? {})) {
    const host = hostPort.replace(/:\d+$/, '').toLowerCase();
    if (dnsName && host !== dnsName) continue;
    const root = web?.Handlers?.['/'];
    if (!root) continue;
    const target = root.Proxy ?? (root.Path ? `path ${root.Path}` : root.Text !== undefined ? 'text' : 'unknown');
    if (Number(PROXY_PORT.exec(root.Proxy ?? '')?.[1]) === port) serving = true;
    else elsewhere = target;
  }
  return { serving, elsewhere: serving ? null : elsewhere, funnel };
}

function envValues(source: Record<string, string | undefined>) {
  return {
    tsHost: normalizeTsHost(source.NARU_TS_HOST) || null,
    ownerLogins: parseOwnerLogins(source.NARU_OWNER_LOGINS),
  };
}

export async function readDeviceConnectStatus(dependencies: DeviceConnectDependencies): Promise<DeviceConnectStatus> {
  const read = await dependencies.tailscale.status();
  const json = read.installed ? read.json : null;
  const dnsName = dnsNameOf(json);
  const loginName = loginNameOf(json);
  const backendState = json?.BackendState ?? null;
  const online = read.installed && backendState === 'Running' && Boolean(dnsName);
  const serve = online ? await dependencies.tailscale.serveStatus() : null;
  const root = readServeRoot(serve, dnsName, dependencies.port);
  const envFile = envValues(readEnvFile(dependencies.envFilePath));
  const running = envValues(dependencies.env);
  const hasAccount = dependencies.hasAccount();
  const login = loginName?.toLowerCase() ?? null;
  const fits = (values: typeof envFile) => Boolean(dnsName && login && values.tsHost === dnsName && values.ownerLogins.includes(login));

  const problems: DeviceConnectProblem[] = [];
  if (!hasAccount) problems.push('no-account');
  if (root.elsewhere) problems.push('serve-root-taken');
  if (dnsName && envFile.tsHost && envFile.tsHost !== dnsName && !fits(running)) problems.push('ts-host-mismatch');
  if (!LOOPBACK.has((dependencies.env.HOST || '127.0.0.1').trim().toLowerCase())) problems.push('not-loopback');
  if (dependencies.isPlatform) problems.push('platform-mode');

  let nextStep: DeviceConnectStep;
  if (!read.installed) nextStep = 'install-tailscale';
  else if (!online) nextStep = 'login-tailscale';
  else if (root.funnel) nextStep = 'funnel-on';
  else if (!root.serving) nextStep = 'open-this-computer';
  else if (fits(running)) nextStep = 'ready';
  else if (fits(envFile)) nextStep = 'restart-needed';
  else nextStep = 'open-this-computer';

  return {
    nextStep,
    tailscale: { installed: read.installed, backendState, detail: read.installed ? read.detail : null },
    dnsName,
    loginName,
    httpsEnabled: Boolean(dnsName && (json?.CertDomains ?? []).some((domain) => domain.toLowerCase() === dnsName)),
    serving: root.serving,
    serveRootElsewhere: root.elsewhere,
    funnel: root.funnel,
    envFile,
    running,
    hasAccount,
    canRestart: Boolean(await dependencies.supervisor()),
    address: nextStep === 'ready' && dnsName ? `https://${dnsName}` : null,
    problems,
  };
}

export type OpenResult =
  | { status: 200; body: { state: 'ready' | 'restarting' | 'restart-needed' | 'approve'; approveUrl?: string | null; wroteEnv: boolean; served: boolean } }
  | { status: 409; body: { state: 'refused'; code: DeviceConnectStep | DeviceConnectProblem; detail?: string } }
  | { status: 502; body: { state: 'failed'; code: 'serve-failed'; detail: string } };

/**
 * The button. Refuses unless Tailscale is up, funnel is off, an account exists
 * and the server listens on loopback only; then shares this server with `serve`
 * if it is not yet, adds the two .env keys if missing, and restarts (through
 * `restart`, which the route runs after answering) when the running server does
 * not have them yet. Pressing it again is harmless.
 */
export async function openThisComputer(dependencies: DeviceConnectDependencies, restart: () => void): Promise<OpenResult> {
  const status = await readDeviceConnectStatus(dependencies);
  const refuse = (code: DeviceConnectStep | DeviceConnectProblem, detail?: string): OpenResult => ({ status: 409, body: { state: 'refused', code, ...(detail ? { detail } : {}) } });
  if (status.nextStep === 'install-tailscale' || status.nextStep === 'login-tailscale' || status.nextStep === 'funnel-on') return refuse(status.nextStep, status.tailscale.detail ?? undefined);
  for (const problem of ['platform-mode', 'no-account', 'not-loopback', 'serve-root-taken', 'ts-host-mismatch'] as const) {
    if (status.problems.includes(problem)) {
      return refuse(problem, problem === 'serve-root-taken' ? status.serveRootElsewhere ?? undefined : problem === 'ts-host-mismatch' ? `${status.envFile.tsHost} ≠ ${status.dnsName}` : undefined);
    }
  }
  const dnsName = status.dnsName as string;
  const loginName = (status.loginName as string | null)?.toLowerCase();
  if (!loginName) return refuse('login-tailscale', 'no Tailscale login on this computer');

  // .env first: harmless before serve, and serve may first wait for the owner to allow HTTPS.
  const updates: Record<string, string> = {};
  if (!status.envFile.tsHost) updates.NARU_TS_HOST = dnsName;
  if (!status.envFile.ownerLogins.includes(loginName)) updates.NARU_OWNER_LOGINS = [...status.envFile.ownerLogins, loginName].join(',');
  const wroteEnv = Object.keys(updates).length > 0 && writeEnvKeys(dependencies.envFilePath, updates);

  let served = false;
  if (!status.serving) {
    const result = await dependencies.tailscale.serve(dependencies.port);
    if (!result.ok && result.approveUrl) return { status: 200, body: { state: 'approve', approveUrl: result.approveUrl, wroteEnv, served } };
    if (!result.ok) return { status: 502, body: { state: 'failed', code: 'serve-failed', detail: result.detail } };
    served = true;
    // serve never turns funnel on, but say so if something else did meanwhile.
    const after = readServeRoot(await dependencies.tailscale.serveStatus(), dnsName, dependencies.port);
    if (after.funnel) return refuse('funnel-on');
  }

  const runningFits = status.running.tsHost === dnsName && status.running.ownerLogins.includes(loginName);
  if (runningFits) return { status: 200, body: { state: 'ready', wroteEnv, served } };
  if (await dependencies.supervisor()) {
    restart();
    return { status: 200, body: { state: 'restarting', wroteEnv, served } };
  }
  return { status: 200, body: { state: 'restart-needed', wroteEnv, served } };
}

export type DiscoveredComputer = {
  id: string;
  name: string;
  origin: string;
  hostName: string | null;
  os: string | null;
  platform: string | null;
  /** Already in this hub's list (relayed or update-only). */
  added: boolean;
};

export type DiscoverResult = {
  /** Set when Tailscale is not ready here: the screen shows the status step instead. */
  unavailable: DeviceConnectStep | null;
  /** Peers asked. */
  checked: number;
  computers: DiscoveredComputer[];
  /** Answered with naru's access-guard refusal: naru is there but "open" was not finished. */
  unfinished: Array<{ origin: string; hostName: string | null }>;
};

const PHONES = new Set(['android', 'ios']);

/**
 * The hub's "find naru on my tailnet": asks every online, untagged peer that
 * is not a phone for `https://<peer>/api/computer` at once, each with a short
 * timeout; a peer that fails is simply not naru.
 */
export async function discoverNaruPeers(
  dependencies: { tailscale: TailscaleCli; fetchImpl?: typeof fetch; added: () => RemoteComputer[]; timeoutMs?: number },
): Promise<DiscoverResult> {
  const read = await dependencies.tailscale.status();
  if (!read.installed) return { unavailable: 'install-tailscale', checked: 0, computers: [], unfinished: [] };
  const json = read.json;
  const self = dnsNameOf(json);
  if (!json || json.BackendState !== 'Running' || !self) return { unavailable: 'login-tailscale', checked: 0, computers: [], unfinished: [] };
  const fetchImpl = dependencies.fetchImpl ?? fetch;
  const timeoutMs = dependencies.timeoutMs ?? 4000;
  const added = dependencies.added();

  const peers = Object.values(json.Peer ?? {})
    .filter((peer) => peer && peer.Online && !(peer.Tags && peer.Tags.length) && !PHONES.has(String(peer.OS ?? '').toLowerCase()))
    .map((peer) => ({ peer, origin: normalizeRemoteOrigin(String(peer.DNSName ?? '').replace(/\.$/, '')) }))
    .filter((entry): entry is { peer: typeof entry.peer; origin: string } => Boolean(entry.origin) && entry.origin !== `https://${self}`);

  const answers = await Promise.all(peers.map(async ({ peer, origin }) => {
    try {
      const response = await fetchImpl(`${origin}/api/computer`, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
      const body = await response.json().catch(() => null) as { id?: unknown; name?: unknown; platform?: unknown; error?: unknown } | null;
      if (response.ok && body && typeof body.id === 'string' && body.id) {
        const computer: DiscoveredComputer = {
          id: body.id,
          name: typeof body.name === 'string' && body.name ? body.name : peer.HostName || new URL(origin).hostname.split('.')[0],
          origin,
          hostName: peer.HostName ?? null,
          os: peer.OS ?? null,
          platform: typeof body.platform === 'string' ? body.platform : null,
          added: added.some((known) => known.id === body.id || known.origin === origin),
        };
        return { kind: 'naru' as const, computer };
      }
      if (response.status === 403 && body?.error === 'Forbidden') return { kind: 'unfinished' as const, origin, hostName: peer.HostName ?? null };
    } catch {
      // not answering, not https, not naru: not one of ours
    }
    return { kind: 'none' as const };
  }));

  return {
    unavailable: null,
    checked: peers.length,
    computers: answers.flatMap((answer) => (answer.kind === 'naru' ? [answer.computer] : [])),
    unfinished: answers.flatMap((answer) => (answer.kind === 'unfinished' ? [{ origin: answer.origin, hostName: answer.hostName }] : [])),
  };
}

/**
 * Whether something starts this server again when it exits: the LaunchAgent
 * (KeepAlive) on a Mac, the "naru" task's loop on Windows. The generated run
 * scripts say so with NARU_SUPERVISOR; older installs are recognised by
 * launchd's XPC_SERVICE_NAME, or on Windows by the "naru" task running. Only
 * the server on the configured port counts (a test server on another port is not restarted).
 */
export async function detectSupervisor({
  platform = process.platform,
  env = process.env,
  port,
  configuredPort,
  windowsTaskRunning,
}: {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  port: number;
  configuredPort: number;
  windowsTaskRunning: () => Promise<boolean>;
}): Promise<Supervisor> {
  // The variables are inherited by everything the server starts (a Claude session, a test server
  // it launches), so the port must be the one the supervised server is configured with too.
  if (port !== configuredPort) return null;
  if (env.NARU_SUPERVISOR === 'launchd' && platform === 'darwin') return 'launchd';
  if (env.NARU_SUPERVISOR === 'windows-task' && platform === 'win32') return 'windows-task';
  if (env.NARU_SUPERVISOR === 'systemd' && platform === 'linux') return 'systemd';
  if (platform === 'darwin' && env.XPC_SERVICE_NAME === 'com.claude.naru') return 'launchd';
  if (platform === 'win32' && await windowsTaskRunning().catch(() => false)) return 'windows-task';
  if (platform === 'linux' && Boolean(env.INVOCATION_ID)) return 'systemd';
  return null;
}
