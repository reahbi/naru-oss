import { LOCAL_COMPUTER_ID } from '@/shared/naruComputer';

/**
 * naru (docs/specs/computer-screen.md): a computer's whole screen, as seen from the page.
 * Each computer says whether its screen can be opened (TailRemote ready) and at which
 * tailnet address. The header's [원격] button opens it; Settings › 컴퓨터 turns it on.
 */

export type ScreenNeed = 'screen-recording' | 'accessibility' | 'network' | 'display';
export type ScreenState = 'unsupported' | 'not-installed' | 'stopped' | 'needs-action' | 'ready';

/** "화면 공유 켜기" on that computer: its server installs and starts the program itself (§9). */
export type ScreenSetup = {
  state: 'idle' | 'working' | 'failed';
  step: 'download' | 'verify' | 'install' | 'start' | null;
  error: 'platform' | 'download' | 'checksum' | 'signature' | 'install' | 'start' | null;
};

export type ScreenStatus = {
  state: ScreenState;
  platform: string;
  url: string | null;
  version: string | null;
  needs: ScreenNeed[];
  /** null: that computer's naru is older and cannot turn it on by itself. */
  setup: ScreenSetup | null;
  /** That Mac can put the settings page for a missing permission on its own screen ([권한 창 열기]). */
  permissionPane: boolean;
  /** naru starts and stops the program with itself on that computer (§13); [끄기] turns it off. */
  on: boolean;
  /** A Mac whose TailRemote still starts by itself at sign-in: the person switches it off once (§13). */
  selfStarts: boolean;
};

const STATES: ScreenState[] = ['unsupported', 'not-installed', 'stopped', 'needs-action', 'ready'];
const NEEDS: ScreenNeed[] = ['screen-recording', 'accessibility', 'network', 'display'];
// Only a tailnet HTTPS page on TailRemote's port is ever opened, whatever the answer says.
const VIEWER_URL = /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net:7443$/i;

const SETUP_STATES: ScreenSetup['state'][] = ['idle', 'working', 'failed'];
const SETUP_STEPS: NonNullable<ScreenSetup['step']>[] = ['download', 'verify', 'install', 'start'];
const SETUP_ERRORS: NonNullable<ScreenSetup['error']>[] = ['platform', 'download', 'checksum', 'signature', 'install', 'start'];

type ScreenAction = 'status' | 'setup' | 'permissions' | 'off' | 'login-items';

function screenPath(computerId: string | null | undefined, action: ScreenAction): string {
  return computerId && computerId !== LOCAL_COMPUTER_ID
    ? `/c/${encodeURIComponent(computerId)}/api/side-view/screen/${action}`
    : `/api/side-view/screen/${action}`;
}

/** The status question's path: this server, or another computer through the hub. */
export function screenStatusPath(computerId: string | null | undefined): string {
  return screenPath(computerId, 'status');
}

/** Where "화면 공유 켜기" is sent (POST): the computer whose screen is to be shared. */
export function screenSetupPath(computerId: string | null | undefined): string {
  return screenPath(computerId, 'setup');
}

/** Where [권한 창 열기] is sent (POST): that Mac opens the settings page on its own screen. */
export function screenPermissionsPath(computerId: string | null | undefined): string {
  return screenPath(computerId, 'permissions');
}

/** Where [끄기] is sent (POST): that computer stops the program and naru no longer starts it. */
export function screenOffPath(computerId: string | null | undefined): string {
  return screenPath(computerId, 'off');
}

/** Where [로그인 항목 열기] is sent (POST): that Mac opens Login Items on its own screen. */
export function screenLoginItemsPath(computerId: string | null | undefined): string {
  return screenPath(computerId, 'login-items');
}

function readScreenSetup(value: unknown): ScreenSetup | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  if (!SETUP_STATES.includes(raw.state as ScreenSetup['state'])) return null;
  return {
    state: raw.state as ScreenSetup['state'],
    step: SETUP_STEPS.find((step) => step === raw.step) ?? null,
    error: SETUP_ERRORS.find((error) => error === raw.error) ?? null,
  };
}

/** Reads the server's answer, trusting nothing in it: an odd answer is "not ready". */
export function readScreenStatus(body: unknown): ScreenStatus | null {
  if (!body || typeof body !== 'object') return null;
  const raw = body as Record<string, unknown>;
  if (!STATES.includes(raw.state as ScreenState)) return null;
  const url = typeof raw.url === 'string' && VIEWER_URL.test(raw.url) ? raw.url : null;
  const needs = Array.isArray(raw.needs) ? NEEDS.filter((need) => (raw.needs as unknown[]).includes(need)) : [];
  let state = raw.state as ScreenState;
  if (state === 'ready' && !url) state = 'needs-action';
  return {
    state,
    platform: typeof raw.platform === 'string' ? raw.platform : '',
    url: state === 'ready' ? url : null,
    version: typeof raw.version === 'string' ? raw.version : null,
    needs: state === 'needs-action' && needs.length === 0 ? ['network'] : needs,
    setup: readScreenSetup(raw.setup),
    permissionPane: state === 'needs-action' && raw.permissionPane === true,
    on: raw.on === true,
    selfStarts: raw.selfStarts === true,
  };
}

/** The one button can do something: the program is missing or stopped and that server can set it up. */
export function canTurnOnScreen(status: ScreenStatus | null): boolean {
  return Boolean(status?.setup) && (status?.state === 'not-installed' || status?.state === 'stopped') && status?.setup?.state !== 'working';
}

/** Mac or Windows, for the words that differ between them. */
export function screenGuideOs(platform: string): 'mac' | 'windows' | null {
  if (platform === 'darwin') return 'mac';
  if (platform === 'win32') return 'windows';
  return null;
}

/**
 * True when the person sits at the very computer whose screen would be shown: naru is open
 * on loopback and the computer is this server's. Showing it would be a screen inside its
 * own picture.
 */
export function watchingOwnScreen(computerId: string | null | undefined, hostname: string = window.location.hostname): boolean {
  const local = !computerId || computerId === LOCAL_COMPUTER_ID;
  return local && ['localhost', '127.0.0.1', '[::1]', '::1'].includes(hostname);
}
