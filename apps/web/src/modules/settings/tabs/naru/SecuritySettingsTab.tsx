import { Check, Loader2, Lock, Shield, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useAuth } from '@/modules/auth';
import type { LockMode } from '@/modules/auth/context/AuthContext';
import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsSection from '@/modules/settings/SettingsSection';
import { api, readApiErrorMessage } from '@/shared/api';
import { Button } from '@/shared/ui';

type SecuritySettingsTabProps = {
  onLocked?: () => void;
};

type LockSettingsPayload = {
  mode: LockMode;
  idleMinutes: 15 | 30 | 60;
  allowTailscaleBypass: boolean;
  hasPassword: boolean;
  bootId?: string;
};

const LOCK_MODE_CHOICES: Array<{ id: LockMode; titleKey: string; descKey: string }> = [
  { id: 'none', titleKey: 'security.modes.none.title', descKey: 'security.modes.none.desc' },
  { id: 'on_open', titleKey: 'security.modes.onOpen.title', descKey: 'security.modes.onOpen.desc' },
  { id: 'on_boot', titleKey: 'security.modes.onBoot.title', descKey: 'security.modes.onBoot.desc' },
  { id: 'idle', titleKey: 'security.modes.idle.title', descKey: 'security.modes.idle.desc' },
];

const IDLE_MINUTE_OPTIONS: Array<15 | 30 | 60> = [15, 30, 60];

/**
 * naru (2026-12-04): Settings › Security.
 *
 * Local password lock is off by default so a fresh install opens straight into
 * naru on localhost. Users who share a computer or want an extra gate can turn
 * on password-only lock here (no username needed) and pick when it locks.
 */
export default function SecuritySettingsTab({ onLocked }: SecuritySettingsTabProps) {
  const { t } = useTranslation('settings');
  const { lockPolicy, lockNow, applyLockPolicy } = useAuth();

  const [loading, setLoading] = useState(true);
  const [saved, setSaved] = useState<LockSettingsPayload>({
    mode: lockPolicy.mode,
    idleMinutes: lockPolicy.idleMinutes,
    allowTailscaleBypass: lockPolicy.allowTailscaleBypass,
    hasPassword: lockPolicy.hasPassword,
    bootId: lockPolicy.bootId ?? undefined,
  });

  const [mode, setMode] = useState<LockMode>(lockPolicy.mode);
  const [idleMinutes, setIdleMinutes] = useState<15 | 30 | 60>(lockPolicy.idleMinutes);
  const [allowTailscaleBypass, setAllowTailscaleBypass] = useState<boolean>(lockPolicy.allowTailscaleBypass);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showChangePassword, setShowChangePassword] = useState(false);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await api.auth.lockSettings();
      if (!response.ok) {
        return;
      }
      const data = (await response.json()) as Partial<LockSettingsPayload>;
      const next: LockSettingsPayload = {
        mode: data.mode ?? 'none',
        idleMinutes: data.idleMinutes ?? 30,
        allowTailscaleBypass: data.allowTailscaleBypass !== false,
        hasPassword: Boolean(data.hasPassword),
        bootId: data.bootId,
      };
      setSaved(next);
      setMode(next.mode);
      setIdleMinutes(next.idleMinutes);
      setAllowTailscaleBypass(next.allowTailscaleBypass);
      applyLockPolicy({ ...next, bootId: next.bootId ?? null });
    } catch {
      // Keep current AuthContext snapshot on transient errors.
    } finally {
      setLoading(false);
    }
  }, [applyLockPolicy]);

  useEffect(() => {
    void load();
  }, [load]);

  const turningOnFirstTime = !saved.hasPassword && mode !== 'none';
  const turningOff = saved.hasPassword && mode === 'none';
  const relaxingTailscale = saved.hasPassword && !saved.allowTailscaleBypass && allowTailscaleBypass;
  const changingPassword = saved.hasPassword && mode !== 'none' && showChangePassword;
  const needsCurrentPassword = turningOff || changingPassword || relaxingTailscale;
  const needsNewPassword = turningOnFirstTime || changingPassword;

  const hasChanges = (
    mode !== saved.mode
    || (mode === 'idle' && idleMinutes !== saved.idleMinutes)
    || (mode !== 'none' && allowTailscaleBypass !== saved.allowTailscaleBypass)
    || changingPassword
  );

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    setMessage('');

    if (needsCurrentPassword && !currentPassword) {
      setError(t('security.errors.currentPasswordRequired'));
      return;
    }

    if (needsNewPassword) {
      if (newPassword.length < 4) {
        setError(t('security.errors.passwordTooShort'));
        return;
      }
      if (newPassword !== confirmPassword) {
        setError(t('security.errors.passwordMismatch'));
        return;
      }
    }

    setSaving(true);
    try {
      const response = await api.auth.updateLockSettings({
        mode,
        idleMinutes,
        allowTailscaleBypass,
        ...(needsCurrentPassword ? { currentPassword } : {}),
        ...(needsNewPassword ? { newPassword } : {}),
      });
      const payload = (await response.json().catch(() => null)) as (Partial<LockSettingsPayload> & { error?: unknown }) | null;
      if (!response.ok) {
        setError(readApiErrorMessage(payload) ?? t('security.errors.saveFailed'));
        return;
      }

      const next: LockSettingsPayload = {
        mode: payload?.mode ?? mode,
        idleMinutes: payload?.idleMinutes ?? idleMinutes,
        allowTailscaleBypass: payload?.allowTailscaleBypass !== false,
        hasPassword: Boolean(payload?.hasPassword),
        bootId: payload?.bootId ?? saved.bootId,
      };
      setSaved(next);
      setMode(next.mode);
      setIdleMinutes(next.idleMinutes);
      setAllowTailscaleBypass(next.allowTailscaleBypass);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setShowChangePassword(false);
      applyLockPolicy({ ...next, bootId: next.bootId ?? null });
      setMessage(t('security.saved'));
    } catch {
      setError(t('security.errors.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const handleLockNow = () => {
    onLocked?.();
    lockNow();
  };

  const choices = saved.mode === 'manual'
    ? [
      ...LOCK_MODE_CHOICES,
      { id: 'manual' as const, titleKey: 'security.modes.manual.title', descKey: 'security.modes.manual.desc' },
    ]
    : LOCK_MODE_CHOICES;

  return (
    <div className="space-y-6" data-naru="security-settings">
      <SettingsSection
        title={t('security.title')}
        description={t('security.description')}
      >
        <SettingsCard>
          <div className="flex flex-wrap items-center justify-between gap-3" data-naru="security-status">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-full bg-secondary text-foreground">
                {saved.hasPassword ? <Lock className="h-4 w-4" /> : <ShieldCheck className="h-4 w-4" />}
              </div>
              <div>
                <p className="text-sm font-medium text-foreground">
                  {saved.hasPassword ? t('security.status.locked') : t('security.status.unlocked')}
                </p>
                <p className="text-xs text-muted-foreground">
                  {saved.hasPassword ? t('security.status.lockedDesc') : t('security.status.unlockedDesc')}
                </p>
              </div>
            </div>

            {saved.hasPassword && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleLockNow}
                data-naru="security-lock-now"
              >
                <Lock className="mr-1.5 h-3.5 w-3.5" />
                {t('security.lockNow')}
              </Button>
            )}
          </div>
        </SettingsCard>

        <SettingsCard>
          {loading ? (
            <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              {t('security.loading')}
            </div>
          ) : (
            <form onSubmit={handleSave} className="space-y-5">
              <div className="space-y-2">
                <p className="text-sm font-medium text-foreground">{t('security.whenLabel')}</p>
                <div className="space-y-2">
                  {choices.map((choice) => {
                    const selected = mode === choice.id;
                    return (
                      <label
                        key={choice.id}
                        data-naru={`security-mode-${choice.id}`}
                        className={`flex cursor-pointer items-start gap-3 rounded-xl border px-3.5 py-2.5 transition-colors ${
                          selected
                            ? 'border-primary/60 bg-accent/40'
                            : 'border-border/80 bg-background/40 hover:bg-accent/20'
                        }`}
                      >
                        <input
                          type="radio"
                          name="lock-mode"
                          value={choice.id}
                          checked={selected}
                          onChange={() => {
                            setMode(choice.id);
                            setError('');
                            setMessage('');
                          }}
                          className="mt-1 accent-primary"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-medium text-foreground">{t(choice.titleKey)}</span>
                          <span className="block text-xs text-muted-foreground">{t(choice.descKey)}</span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {mode === 'idle' && (
                <div className="flex items-center justify-between gap-3 rounded-xl border border-border/70 bg-background/40 px-3.5 py-2.5">
                  <div>
                    <p className="text-sm font-medium text-foreground">{t('security.idleMinutesLabel')}</p>
                    <p className="text-xs text-muted-foreground">{t('security.idleMinutesDesc')}</p>
                  </div>
                  <select
                    value={idleMinutes}
                    onChange={(event) => setIdleMinutes(Number(event.target.value) as 15 | 30 | 60)}
                    className="rounded-lg border border-border bg-card px-2.5 py-1.5 text-sm text-foreground"
                    data-naru="security-idle-minutes"
                  >
                    {IDLE_MINUTE_OPTIONS.map((mins) => (
                      <option key={mins} value={mins}>
                        {t('security.minutesOption', { count: mins })}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {mode !== 'none' && (
                <label className="flex cursor-pointer items-start justify-between gap-3 rounded-xl border border-border/70 bg-background/40 px-3.5 py-2.5">
                  <div>
                    <span className="block text-sm font-medium text-foreground">{t('security.tailscaleBypassLabel')}</span>
                    <span className="block text-xs text-muted-foreground">{t('security.tailscaleBypassDesc')}</span>
                  </div>
                  <input
                    type="checkbox"
                    checked={allowTailscaleBypass}
                    onChange={(event) => setAllowTailscaleBypass(event.target.checked)}
                    className="mt-1 h-4 w-4 accent-primary"
                    data-naru="security-tailscale-bypass"
                  />
                </label>
              )}

              {saved.hasPassword && mode !== 'none' && (
                <div>
                  <button
                    type="button"
                    onClick={() => {
                      setShowChangePassword((prev) => !prev);
                      setError('');
                      setMessage('');
                    }}
                    className="text-xs font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground"
                  >
                    {showChangePassword ? t('security.cancelChangePassword') : t('security.changePassword')}
                  </button>
                </div>
              )}

              {needsCurrentPassword && (
                <div>
                  <label htmlFor="security-current-password" className="mb-1.5 block text-xs font-medium text-foreground">
                    {t('security.currentPassword')}
                  </label>
                  <input
                    id="security-current-password"
                    type="password"
                    autoComplete="current-password"
                    value={currentPassword}
                    onChange={(event) => setCurrentPassword(event.target.value)}
                    placeholder={t('security.currentPasswordPlaceholder')}
                    className="w-full rounded-xl border border-border bg-background/60 px-3.5 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25"
                  />
                </div>
              )}

              {needsNewPassword && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="security-new-password" className="mb-1.5 block text-xs font-medium text-foreground">
                      {t('security.newPassword')}
                    </label>
                    <input
                      id="security-new-password"
                      type="password"
                      autoComplete="new-password"
                      value={newPassword}
                      onChange={(event) => setNewPassword(event.target.value)}
                      placeholder={t('security.newPasswordPlaceholder')}
                      className="w-full rounded-xl border border-border bg-background/60 px-3.5 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25"
                    />
                  </div>
                  <div>
                    <label htmlFor="security-confirm-password" className="mb-1.5 block text-xs font-medium text-foreground">
                      {t('security.confirmPassword')}
                    </label>
                    <input
                      id="security-confirm-password"
                      type="password"
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(event) => setConfirmPassword(event.target.value)}
                      placeholder={t('security.confirmPasswordPlaceholder')}
                      className="w-full rounded-xl border border-border bg-background/60 px-3.5 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25"
                    />
                  </div>
                </div>
              )}

              {error && (
                <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  {error}
                </p>
              )}

              {message && (
                <p className="flex items-center gap-1.5 text-xs text-foreground/80">
                  <Check className="h-3.5 w-3.5" />
                  {message}
                </p>
              )}

              <div className="flex justify-end">
                <Button type="submit" size="sm" disabled={saving || !hasChanges} data-naru="security-save">
                  {saving ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
                  {t('security.save')}
                </Button>
              </div>
            </form>
          )}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('security.localNoteTitle')}>
        <SettingsCard>
          <div className="flex items-start gap-3 text-xs leading-relaxed text-muted-foreground">
            <Shield className="mt-0.5 h-4 w-4 flex-shrink-0 text-foreground/70" />
            <p>{t('security.localNoteBody')}</p>
          </div>
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}
