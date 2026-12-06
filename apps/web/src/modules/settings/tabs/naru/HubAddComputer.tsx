import { useState } from 'react';
import { Check, Loader2, Monitor, Plus, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { authenticatedFetch } from '@/shared/api';
import { Button, Input } from '@/shared/ui';
import SettingsCard from '@/modules/settings/SettingsCard';

export type AddedComputer = { id: string; name: string; origin: string };
type Discovered = { id: string; name: string; origin: string; hostName: string | null; platform: string | null; added: boolean };
type Discovery = { unavailable: string | null; checked: number; computers: Discovered[]; unfinished: Array<{ origin: string; hostName: string | null }> };
type AddFailure = { message: string; detail?: string };

export const PLATFORM_LABELS: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };

/**
 * naru (M7 → 2026-12-01): find naru on this tailnet and add a computer to this hub,
 * or type its tailnet name. Shared by Settings › Computer and the computer button's
 * "Add a computer" window. The hub tells every open screen afterwards
 * (`hub_computers_changed`), so the sidebar and the computer button update by themselves.
 */
export default function HubAddComputer({ onAdded }: { onAdded?: (computer: AddedComputer) => void }) {
  const { t } = useTranslation('settings');
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AddFailure | null>(null);
  const [discovery, setDiscovery] = useState<Discovery | 'searching' | 'failed' | null>(null);
  const [adding, setAdding] = useState<string | null>(null);

  /** Adds by tailnet name; a failure is shown as the server's plain cause (by code), the technical text under it. */
  const addAddress = async (target: string): Promise<boolean> => {
    setError(null);
    const response = await authenticatedFetch('/api/hub/computers', { method: 'POST', body: JSON.stringify({ address: target }) }).catch(() => null);
    if (!response?.ok) {
      const body = response ? ((await response.json().catch(() => ({}))) as { error?: string; code?: string; detail?: string }) : {};
      const fallback = body.error || t('naru.connections.addFailed');
      setError({
        message: body.code ? t(`naru.connect.errors.${body.code}`, { defaultValue: fallback }) : fallback,
        detail: body.detail,
      });
      return false;
    }
    const body = (await response.json().catch(() => ({}))) as { computer?: { id?: string; name?: string; origin?: string } };
    onAdded?.({ id: body.computer?.id ?? '', name: body.computer?.name ?? '', origin: body.computer?.origin ?? target });
    return true;
  };

  const add = async () => {
    setBusy(true);
    const ok = await addAddress(address.trim());
    setBusy(false);
    if (ok) setAddress('');
  };

  const addDiscovered = async (computer: Discovered) => {
    setAdding(computer.origin);
    const ok = await addAddress(computer.origin);
    setAdding(null);
    if (ok) {
      setDiscovery((previous) => (previous && typeof previous === 'object'
        ? { ...previous, computers: previous.computers.map((c) => (c.origin === computer.origin ? { ...c, added: true } : c)) }
        : previous));
    }
  };

  const discover = async () => {
    setDiscovery('searching');
    setError(null);
    const response = await authenticatedFetch('/api/device-connect/discover').catch(() => null);
    setDiscovery(response?.ok ? ((await response.json()) as Discovery) : 'failed');
  };

  return (
    <>
      <SettingsCard divided>
        <div className="flex flex-wrap items-center gap-3 px-4 py-3">
          <Button size="sm" variant="outline" onClick={() => void discover()} disabled={discovery === 'searching'} data-naru="hub-discover">
            {discovery === 'searching' ? <Loader2 className="animate-spin" /> : <Search />}
            {discovery === 'searching' ? t('naru.connect.searching') : t('naru.connect.discover')}
          </Button>
          {discovery && typeof discovery === 'object' && !discovery.unavailable && (
            <span className="text-xs text-muted-foreground">{t('naru.connect.checkedCount', { count: discovery.checked })}</span>
          )}
        </div>
        {discovery === 'failed' && <div className="px-4 py-3 text-sm text-muted-foreground">{t('naru.connect.discoverFailed')}</div>}
        {discovery && typeof discovery === 'object' && (
          discovery.unavailable ? (
            <div className="px-4 py-3 text-sm text-muted-foreground">{t('naru.connect.discoverUnavailable')}</div>
          ) : discovery.computers.length === 0 && discovery.unfinished.length === 0 ? (
            <div className="px-4 py-3 text-sm text-muted-foreground">{t('naru.connect.discoverNone')}</div>
          ) : (
            <>
              {discovery.computers.map((computer) => (
                <div key={computer.origin} className="flex items-center gap-3 px-4 py-3" data-naru="hub-discovered">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted/60 text-muted-foreground">
                    <Monitor className="h-4 w-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium text-foreground">
                      {computer.name}
                      {computer.platform && PLATFORM_LABELS[computer.platform] && (
                        <span className="ml-2 text-xs font-normal text-muted-foreground">{PLATFORM_LABELS[computer.platform]}</span>
                      )}
                    </div>
                    <div className="truncate text-xs text-muted-foreground">{computer.origin}</div>
                  </div>
                  {computer.added ? (
                    <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground"><Check className="h-3.5 w-3.5" />{t('naru.connect.alreadyAdded')}</span>
                  ) : (
                    <Button size="sm" onClick={() => void addDiscovered(computer)} disabled={adding !== null}>
                      {adding === computer.origin ? <Loader2 className="animate-spin" /> : <Plus />}
                      {adding === computer.origin ? t('naru.connections.adding') : t('naru.connections.add')}
                    </Button>
                  )}
                </div>
              ))}
              {discovery.unfinished.map((peer) => (
                <div key={peer.origin} className="flex items-center gap-3 px-4 py-3" data-naru="hub-discovered-unfinished">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted/40 text-muted-foreground/70">
                    <Monitor className="h-4 w-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm text-foreground">{peer.hostName ?? new URL(peer.origin).hostname.split('.')[0]}</div>
                    <div className="text-xs text-muted-foreground">{t('naru.connect.unfinished')}</div>
                  </div>
                </div>
              ))}
            </>
          )
        )}
        <div className="space-y-2 px-4 py-3">
          <label htmlFor="naru-hub-address" className="text-xs font-medium text-muted-foreground">{t('naru.connect.manual')}</label>
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (address.trim() && !busy) void add();
            }}
          >
            <Input
              id="naru-hub-address"
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              placeholder="desktop-xyz.tail1234.ts.net"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
            />
            <Button type="submit" variant="outline" disabled={!address.trim() || busy}>
              {busy ? t('naru.connections.adding') : t('naru.connections.add')}
            </Button>
          </form>
        </div>
      </SettingsCard>
      {error && (
        <div className="text-sm text-destructive" role="alert" data-naru="hub-add-error">
          <p>{error.message}</p>
          {error.detail && <p className="mt-0.5 break-all text-xs text-muted-foreground">{error.detail}</p>}
        </div>
      )}
    </>
  );
}
