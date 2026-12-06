import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

import type { RemoteComputer } from '@/modules/hub/hub.registry.js';
import { resolveOwnerLanguage } from '@/modules/user/user-language.js';
import { tr } from '@/shared/i18n/index.js';

import { discoverNaruPeers, openThisComputer, readDeviceConnectStatus, type DeviceConnectDependencies } from './device-connect.service.js';

/**
 * naru (2026-11-28, naru-kit §6.5 ⑧): "다른 기기 연결" by talking. The user says "집
 * 컴퓨터랑 연결해 줘" and Claude walks the same steps as Settings › Computer — read the
 * state, open this computer on the tailnet, find naru on the other devices, add one —
 * through the same service, with the same refusals (no account, funnel on, another
 * program already served, not loopback). Nothing here runs `tailscale funnel`, and the
 * Tailscale sign-in stays the user's. No SSH: naru servers talk over the tailnet.
 */

export const DEVICE_READ_TOOL_NAMES = ['mcp__naru__devices_status', 'mcp__naru__devices_find'];
export const DEVICE_TOOL_NAMES = [...DEVICE_READ_TOOL_NAMES, 'mcp__naru__devices_open_this_computer', 'mcp__naru__devices_add'];

export const DEVICE_INSTRUCTIONS = [
  'naru devices (connect other devices): naru opens only on this computer until it is shared on the user\'s own Tailscale network; then other computers and the phone can use it, and one always-on computer (the hub) can show every computer\'s work.',
  'When the user wants naru on another computer or phone, or to connect or add a computer (e.g. "connect my home computer", "use naru from my phone", "다른 기기에서 쓰고 싶어"), do it with the devices_* tools — never with SSH or hand-run tailscale commands, and edit naru\'s .env only where a tool\'s what_to_do says so.',
  'Steps: (1) devices_status. (2) If Tailscale is not installed, install it yourself (Windows: winget install --id Tailscale.Tailscale -e --accept-source-agreements --accept-package-agreements; macOS: brew install --cask tailscale-app, or the Mac App Store when Homebrew is missing), then ask the user to open the Tailscale app and sign in, every device with the same account — you never sign in for them — and call devices_status again.',
  'When a step is blocked, pass on the tool\'s reason and what_to_do in plain words; do not investigate with tailscale or other commands, and change nothing the what_to_do does not name.',
  '(3) If this computer is not open yet, say naru restarts for about ten seconds and this chat carries on, then call devices_open_this_computer. If it answers approve, give the user the link and ask them to press allow, then call it again. A refusal comes with a plain reason: tell it and what to do.',
  '(4) To add other computers (on the computer the user keeps on, the hub): devices_find, say what was found by name, ask once, then devices_add. A computer listed as unfinished has naru but is not open yet: ask the user to tell naru on that computer to open it for their devices (or press Open this computer to my devices in Settings › Computer). A computer that is not found needs naru installed there first (README: one line to an AI) and Tailscale signed in.',
  '(5) When done, tell the address to open on other devices (Tailscale signed in there). Never use tailscale funnel. Speak plainly: no ports, folder paths or command names.',
].join(' ');

/** What to do about each refusal, so Claude passes it on instead of investigating. */
const WHAT_TO_DO: Record<string, string> = {
  'install-tailscale': 'Install Tailscale yourself (see the steps), then ask the user to sign in in the Tailscale app.',
  'login-tailscale': 'Ask the user to open the Tailscale app and sign in (same account on every device), then check again.',
  'funnel-on': 'Ask the user to turn Funnel off in the Tailscale app or admin page. Do not touch it yourself.',
  'no-account': 'Ask the user to open naru on this computer and create the account first.',
  'not-loopback': 'Ask the user once; then set HOST=127.0.0.1 in naru\'s apps/web/.env and restart naru.',
  'serve-root-taken': 'Tell the user another program already uses Tailscale sharing on this computer (in_use_by) and ask whether they still need it. Only if they say no: they stop that program or its Tailscale share, then try again. Do not change Tailscale settings yourself.',
  'ts-host-mismatch': 'Ask the user once; then delete the NARU_TS_HOST line in naru\'s apps/web/.env and try again.',
  'platform-mode': 'This kind of install cannot be opened to other devices; tell the user.',
};

export type DeviceToolDependencies = DeviceConnectDependencies & {
  /** The computers this hub already lists (relayed and update-only). */
  added: () => RemoteComputer[];
  /** Adds the computer at a tailnet name to this hub (throws a HubJoinError-like error with toJSON()). */
  add: (address: string) => Promise<RemoteComputer>;
  /** Ends this process so its supervisor starts it again with the new .env. */
  restart: () => void;
  fetchImpl?: typeof fetch;
  /** Delay before a restart, so the tool answer reaches the conversation first. */
  restartDelayMs?: number;
};

let dependencies: DeviceToolDependencies | null = null;
/** Set once by the server entrypoint with the same pieces as /api/device-connect. */
export function setDeviceToolDependencies(next: DeviceToolDependencies | null): void {
  dependencies = next;
}

const ok = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value, null, 1) }] });
const fail = (value: unknown) => ({ content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value, null, 1) }], isError: true });
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What each refusal means, in the user's language. */
const reasonFor = (code: string, lang: unknown): string => {
  const key = `device.reason.${code}`;
  const translated = tr(lang, key);
  return translated === key ? code : translated;
};

export function createDeviceTools(options: { language?: string } = {}) {
  if (!dependencies) return [];
  const deps = dependencies;
  const lang = () => options.language ?? resolveOwnerLanguage();
  return [
    tool(
      'devices_status',
      'Whether naru on this computer can be used from the user\'s other devices: Tailscale installed and signed in, this computer opened on the tailnet, its address, what blocks it, and the computers this hub already shows.',
      {},
      async () => {
        try {
          const status = await readDeviceConnectStatus(deps);
          const l = lang();
          return ok({
            next_step: status.nextStep,
            os: process.platform,
            tailscale: { installed: status.tailscale.installed, state: status.tailscale.backendState },
            signed_in_as: status.loginName,
            this_computer: status.dnsName ? status.dnsName.split('.')[0] : null,
            open_on_my_devices: status.nextStep === 'ready',
            address: status.address,
            blocked_by: status.problems.map((code) => ({ code, reason: reasonFor(code, l), what_to_do: WHAT_TO_DO[code], ...(code === 'serve-root-taken' ? { in_use_by: status.serveRootElsewhere } : {}) })),
            computers_shown_here: deps.added().map((computer) => computer.name),
          });
        } catch (error) {
          return fail(`Could not read the connection state: ${errorText(error)}`);
        }
      },
    ),
    tool(
      'devices_open_this_computer',
      'Open naru on this computer to the user\'s own devices (Tailscale only, never the internet): shares it on the tailnet, records the owner, and restarts naru for about ten seconds when needed — the conversation carries on after. Same as Settings › Computer › Open this computer to my devices. Pressing it again is harmless.',
      {},
      async () => {
        try {
          let restartWanted = false;
          const result = await openThisComputer(deps, () => { restartWanted = true; });
          if (restartWanted) setTimeout(deps.restart, deps.restartDelayMs ?? 3000).unref?.();
          if (result.status === 409) {
            const { code, detail } = result.body;
            return fail({ refused: code, reason: reasonFor(code, lang()), what_to_do: WHAT_TO_DO[code], ...(code === 'serve-root-taken' && detail ? { in_use_by: detail } : {}) });
          }
          if (result.status === 502) return fail({ failed: 'Tailscale could not share this computer', detail: result.body.detail });
          const { state } = result.body;
          const status = state === 'ready' ? await readDeviceConnectStatus(deps).catch(() => null) : null;
          return ok({
            state,
            ...(state === 'approve' ? { approve_link: result.body.approveUrl ?? null, ask: 'Open the link, press allow in Tailscale, then call this tool again.' } : {}),
            ...(state === 'restarting' ? { note: 'naru restarts in a few seconds; this conversation continues afterwards.' } : {}),
            ...(state === 'restart-needed' ? { note: 'naru cannot restart itself here: ask the user to restart the computer or naru.' } : {}),
            ...(status?.address ? { address: status.address } : {}),
          });
        } catch (error) {
          return fail(`Could not open this computer: ${errorText(error)}`);
        }
      },
    ),
    tool(
      'devices_find',
      'Find naru on the user\'s other devices on the same Tailscale network (phones are skipped). Each found computer says whether this hub already shows it; "unfinished" ones have naru but are not opened yet.',
      {},
      async () => {
        try {
          const found = await discoverNaruPeers({ tailscale: deps.tailscale, added: deps.added, fetchImpl: deps.fetchImpl });
          if (found.unavailable) return fail({ unavailable: found.unavailable, reason: reasonFor(found.unavailable, lang()) === found.unavailable ? 'Tailscale is not ready on this computer yet (see devices_status).' : reasonFor(found.unavailable, lang()), what_to_do: WHAT_TO_DO[found.unavailable] });
          return ok({
            checked_devices: found.checked,
            computers: found.computers.map((computer) => ({ name: computer.name, address: computer.origin, os: computer.os, already_shown_here: computer.added })),
            unfinished: found.unfinished.map((peer) => ({ name: peer.hostName, address: peer.origin })),
          });
        } catch (error) {
          return fail(`Could not search the tailnet: ${errorText(error)}`);
        }
      },
    ),
    tool(
      'devices_add',
      'Add another computer to this one (the hub), so its projects, conversations and updates show here. Use an address from devices_find. Ask the user once before adding.',
      { address: z.string().min(3).describe('The computer\'s address from devices_find (https://<name>.<tailnet>.ts.net) or its tailnet name') },
      async (args) => {
        try {
          const computer = await deps.add(args.address);
          return ok({ added: computer.name, address: computer.origin });
        } catch (error) {
          const json = typeof (error as { toJSON?: () => unknown })?.toJSON === 'function' ? (error as { toJSON: () => { error?: string; code?: string } }).toJSON() : null;
          return fail(json ? { reason: json.error, code: json.code } : `Could not add the computer: ${errorText(error)}`);
        }
      },
    ),
  ];
}
