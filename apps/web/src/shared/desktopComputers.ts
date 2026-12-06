import { useCallback, useEffect, useState } from 'react';

/**
 * naru (2026-11-27): the desktop app's computers, for the sidebar's computer
 * button that replaces the app's rail. Present only inside the naru desktop
 * app new enough to offer it (host-preload `naruDesktop.computers`); in a
 * browser, or an older app that still draws its rail, there is nothing here.
 */

export type DesktopComputer = {
  id: string;
  name: string;
  url?: string;
  /** One character for the seal ("맥"). */
  seal?: string;
  /** The short name under the seal ("Mac 허브"). */
  caption?: string;
  hub?: boolean;
  localMode?: boolean;
};

export type DesktopComputersState = {
  hosts: DesktopComputer[];
  activeHostId: string;
  status: Record<string, { online?: boolean; pendingApprovals?: number } | undefined>;
};

type ComputersBridge = {
  version: number;
  getState: () => Promise<DesktopComputersState>;
  onState: (callback: (state: DesktopComputersState) => void) => () => void;
  select: (hostId: string) => Promise<void>;
  menu: (hostId: string) => Promise<void>;
  add: () => Promise<void>;
  /** Version 2 (2026-12-01): a computer the page's naru added, into the app's list without switching to it. */
  addAddress?: (address: string) => Promise<{ ok?: boolean; error?: string } | undefined>;
  /** Version 3 (one-list): follow the hub's list now — added, removed, renamed, role changed. */
  refresh?: () => Promise<void>;
};

declare global {
  interface Window {
    naruDesktop?: { computers?: ComputersBridge };
    /** Read by the desktop app: 1 while this page shows its own computer button, so the app hides its rail. */
    __naruComputerSwitcher?: number;
  }
}

const bridge = (): ComputersBridge | null => {
  if (typeof window === 'undefined') return null;
  const computers = window.naruDesktop?.computers;
  return computers && typeof computers.getState === 'function' ? computers : null;
};

/** How many computer buttons are on screen; the flag is up while any is. */
let mounted = 0;

/** The computers the desktop app knows, and how to switch; null outside a desktop app that offers it. */
export function useDesktopComputers() {
  const api = bridge();
  const [state, setState] = useState<DesktopComputersState | null>(null);

  useEffect(() => {
    if (!api) return undefined;
    let alive = true;
    mounted += 1;
    window.__naruComputerSwitcher = 1;
    void api.getState().then((next) => { if (alive) setState(next); }).catch(() => {});
    const stop = api.onState((next) => { if (alive) setState(next); });
    return () => {
      alive = false;
      stop();
      mounted -= 1;
      if (mounted <= 0) {
        mounted = 0;
        window.__naruComputerSwitcher = 0;
      }
    };
  }, [api]);

  const select = useCallback((hostId: string) => { void api?.select(hostId); }, [api]);
  const menu = useCallback((hostId: string) => { void api?.menu(hostId); }, [api]);
  const add = useCallback(() => { void api?.add(); }, [api]);

  if (!api) return null;
  return { state, select, menu, add };
}

/**
 * naru (2026-12-01): puts a computer the page's naru just added (in Settings, by the
 * computer button or by the AI) into the desktop app's list too, so it shows in the
 * computer button without a reload. Only the computers named — one the hub relayed
 * before but the app never listed stays out — and only if the app does not list it
 * yet. Does nothing in a browser or an app older than bridge version 2. An app with
 * version 3 (one-list) instead follows the hub's whole list, removals and roles included.
 */
export async function syncDesktopComputers(computers: Array<{ id: string; origin: string }>): Promise<void> {
  const api = bridge();
  // one-list: an app with version 3 makes its whole list the hub's itself.
  if (api?.refresh) {
    await api.refresh().catch(() => undefined);
    return;
  }
  if (!api?.addAddress || computers.length === 0) return;
  const state = await api.getState().catch(() => null);
  if (!state) return;
  const known = new Set(state.hosts.flatMap((host) => [host.id, host.url ? originOf(host.url) : '']).filter(Boolean));
  for (const computer of computers) {
    if (known.has(computer.id) || known.has(originOf(computer.origin))) continue;
    await api.addAddress(computer.origin).catch(() => undefined);
  }
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

/** The seal a computer shows: its own, else the first letter of its name. */
export const computerSeal = (computer: DesktopComputer): string =>
  computer.seal || [...(computer.name || '?')][0]?.toUpperCase() || '?';
