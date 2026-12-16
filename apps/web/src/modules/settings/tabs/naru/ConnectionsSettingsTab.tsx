import { useCallback, useEffect, useState } from 'react';
import { Monitor, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { authenticatedFetch } from '@/shared/api';
import { Button } from '@/shared/ui';
import { cn } from '@/shared/utils';
import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsSection from '@/modules/settings/SettingsSection';
import SettingsToggle from '@/modules/settings/SettingsToggle';

import DeviceConnectSection from './DeviceConnectSection';
import HubAddComputer, { PLATFORM_LABELS } from '@/modules/settings/tabs/naru/HubAddComputer';
import ScreenShareSection from '@/modules/settings/tabs/naru/ScreenShareSection';

type RemoteComputer = { id: string; name: string; origin: string };
/** one-list: 'work' shows its projects here and on every computer button; 'access' only connects and gets updates. */
type ListedComputer = RemoteComputer & { role: 'work' | 'access' };
type Probe = { reachable: boolean; platform?: string; version?: string };

/** Asks the computer who it is through this hub's relay (/c/<id>/...), so "connected" means it answers now. */
async function probe(id: string): Promise<Probe> {
  try {
    const response = await authenticatedFetch(`/c/${encodeURIComponent(id)}/api/computer`, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return { reachable: false };
    const body = (await response.json()) as { platform?: string; version?: string };
    return { reachable: true, platform: body.platform, version: body.version };
  } catch {
    return { reachable: false };
  }
}

function ComputerStatus({ probe: result, className }: { probe: Probe | undefined; className?: string }) {
  const { t } = useTranslation('settings');
  return (
    <span className={cn('flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground', className)} data-naru="hub-computer-status">
      <span className={cn('h-2 w-2 rounded-full', !result ? 'animate-pulse bg-muted-foreground/40' : result.reachable ? 'bg-emerald-500' : 'bg-red-500')} aria-hidden />
      {!result
        ? t('naru.connections.checking')
        : result.reachable
          ? [t('naru.connections.connected'), PLATFORM_LABELS[result.platform ?? ''], result.version].filter(Boolean).join(' · ')
          : t('naru.connections.offline')}
    </span>
  );
}

/**
 * naru (M7): the other computers this one shows as a hub — their projects,
 * sessions, cards and "Finished" rows appear here as if they were local.
 * Same as `scripts/naru-hub.mjs add|remove`.
 */
export default function ConnectionsSettingsTab() {
  const { t } = useTranslation('settings');
  const [computers, setComputers] = useState<ListedComputer[] | null>(null);
  const [roleBusy, setRoleBusy] = useState<string | null>(null);
  const [roleError, setRoleError] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [probes, setProbes] = useState<Record<string, Probe>>({});

  const load = useCallback(async () => {
    const response = await authenticatedFetch('/api/hub/computers').catch(() => null);
    if (!response?.ok) {
      setComputers([]);
      return;
    }
    const body = (await response.json()) as { computers?: RemoteComputer[]; updateOnly?: RemoteComputer[] };
    const working = Array.isArray(body.computers) ? body.computers : [];
    const accessOnly = (Array.isArray(body.updateOnly) ? body.updateOnly : []).filter((c) => !working.some((w) => w.id === c.id));
    setComputers([
      ...working.map((computer) => ({ ...computer, role: 'work' as const })),
      ...accessOnly.map((computer) => ({ ...computer, role: 'access' as const })),
    ]);
    setProbes({});
    // Only working computers are relayed, so only they can be asked through this hub.
    for (const computer of working) {
      void probe(computer.id).then((result) => setProbes((previous) => ({ ...previous, [computer.id]: result })));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const remove = async (id: string) => {
    setConfirmId(null);
    await authenticatedFetch(`/api/hub/computers/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => null);
    await load();
  };

  const setRole = async (computer: ListedComputer, accessOnly: boolean) => {
    setRoleBusy(computer.id);
    setRoleError(null);
    const response = await authenticatedFetch(`/api/hub/computers/${encodeURIComponent(computer.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: accessOnly ? 'access' : 'work' }),
    }).catch(() => null);
    if (!response?.ok) {
      const body = (await response?.json().catch(() => null)) as { error?: string } | null;
      setRoleError(body?.error || t('naru.connections.roleFailed', { name: computer.name }));
    }
    setRoleBusy(null);
    await load();
  };

  return (
    <div className="space-y-8">
      <DeviceConnectSection />

      <SettingsSection title={t('naru.connections.title')} description={t('naru.connections.description')}>
        <SettingsCard divided>
          {computers === null ? (
            <div className="px-4 py-4 text-sm text-muted-foreground">…</div>
          ) : computers.length === 0 ? (
            <div className="px-4 py-4 text-sm text-muted-foreground">{t('naru.connections.empty')}</div>
          ) : (
            computers.map((computer) => (
              <div key={computer.id} className="flex items-center gap-3 px-4 py-3" data-naru="hub-computer">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted/60 text-muted-foreground">
                  <Monitor className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium text-foreground">{computer.name}</div>
                  <div className="truncate text-xs text-muted-foreground">{computer.origin}</div>
                  {/* Under the name on phones, beside it on wider screens. */}
                  {computer.role === 'work' ? <ComputerStatus probe={probes[computer.id]} className="mt-1 sm:hidden" /> : null}
                </div>
                {computer.role === 'work' ? (
                  <ComputerStatus probe={probes[computer.id]} className="hidden sm:flex" />
                ) : (
                  <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline" data-naru="hub-computer-access">{t('naru.connections.accessOnlyNote')}</span>
                )}
                <label className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground" title={t('naru.connections.accessOnlyHelp')}>
                  {t('naru.connections.accessOnly')}
                  <SettingsToggle
                    checked={computer.role === 'access'}
                    disabled={roleBusy !== null}
                    onChange={(next) => void setRole(computer, next)}
                    ariaLabel={t('naru.connections.accessOnlyFor', { name: computer.name })}
                  />
                </label>
                {confirmId === computer.id ? (
                  <Button size="sm" variant="destructive" onClick={() => void remove(computer.id)}>
                    {t('naru.connections.confirmRemove')}
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-8 w-8 p-0 text-muted-foreground hover:text-destructive"
                    onClick={() => setConfirmId(computer.id)}
                    aria-label={t('naru.connections.remove', { name: computer.name })}
                    title={t('naru.connections.remove', { name: computer.name })}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                )}
              </div>
            ))
          )}
        </SettingsCard>
        {roleError ? <p className="mt-2 text-xs text-destructive" role="alert">{roleError}</p> : null}
      </SettingsSection>

      <SettingsSection title={t('naru.connections.addTitle')} description={t('naru.connect.addDescription')}>
        <HubAddComputer onAdded={() => void load()} />
      </SettingsSection>

      {/* Only working computers are relayed, so only they can be asked and set up from here. */}
      <ScreenShareSection computers={(computers ?? []).filter((computer) => computer.role === 'work')} />
    </div>
  );
}
