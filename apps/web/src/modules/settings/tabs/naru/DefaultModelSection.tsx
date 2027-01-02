import { Fragment, useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { defaultClaudeFast } from '@shared/claudeFast';
import { CODEX_SPEEDS, defaultCodexSpeed, type CodexSpeed } from '@shared/codexSpeed';

import { api } from '@/shared/api';
import { PROVIDER_DEFAULT_MODEL_CHANGED_EVENT, PROVIDER_MODELS_CHANGED_EVENT } from '@/shared/constants';
import { PROVIDER_ACCOUNTS_CHANGED_EVENT } from '@/modules/provider-auth/hooks/useProviderAccounts';
import { readNewChatProvider, writeNewChatProvider } from '@/shared/selectedProvider';
import { subscribeToUserPreferences } from '@/shared/userSettings';
import type { LLMProvider, ProviderModelsDefinition } from '@/shared/types';
import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsRow from '@/modules/settings/SettingsRow';
import ComputerOnlyBadge from '@/modules/settings/tabs/naru/ComputerOnlyBadge';
import SettingsSection from '@/modules/settings/SettingsSection';

type ProviderModelsApiResponse = {
  success?: boolean;
  data?: {
    models?: ProviderModelsDefinition;
  };
};

/** The providers this computer can run work with, in the order the picker lists them. */
const PROVIDERS: { id: LLMProvider; name: string }[] = [
  { id: 'claude', name: 'Claude' },
  { id: 'codex', name: 'Codex' },
  { id: 'cursor', name: 'Cursor' },
  { id: 'opencode', name: 'OpenCode' },
  { id: 'gemini', name: 'Gemini' },
];

/**
 * naru: the model each provider's new sessions start on.
 *
 * Settings > Models & agents uses it twice (2026-12-14): `mode="newChat"` sits
 * at the very top, above the per-AI tabs, and shows the AI new chats start on
 * with that AI's model and effort, so switching the AI tab below never changes
 * it. Inside each AI's tab (the default mode) only that AI's own model and
 * effort are shown, for chats started on it from the new-chat screen.
 *
 * The choice is stored on this computer's naru rather than in the browser, so
 * the phone, the desktop app and a browser tab all open new work on the same
 * model — including gateway models, which a project's own
 * `.claude/settings.json` cannot name.
 */
export default function DefaultModelSection({
  providers = PROVIDERS.map(({ id }) => id),
  mode = 'providers',
}: { providers?: LLMProvider[]; mode?: 'newChat' | 'providers' } = {}) {
  const { t } = useTranslation('settings');
  const [catalogs, setCatalogs] = useState<Partial<Record<LLMProvider, ProviderModelsDefinition>>>({});
  const [saving, setSaving] = useState<LLMProvider | null>(null);
  // naru (2026-11-29): the AI a new chat starts on. A preference, so every
  // screen of this user follows it; opening a chat no longer changes it.
  const [newChatProvider, setNewChatProvider] = useState<LLMProvider>(readNewChatProvider);
  useEffect(() => subscribeToUserPreferences(() => setNewChatProvider(readNewChatProvider())), []);

  const loadCatalogs = useCallback(async () => {
    await Promise.all(PROVIDERS.map(async ({ id }) => {
      try {
        const response = await api.providers.models(id);
        const body = (await response.json()) as ProviderModelsApiResponse;
        const models = body.success ? body.data?.models : undefined;
        if (models) {
          setCatalogs((previous) => ({ ...previous, [id]: models }));
        }
      } catch {
        // A provider that cannot answer simply has no row to offer.
      }
    }));
  }, []);

  useEffect(() => {
    void loadCatalogs();
    // The top card and the AI tab below can show the same default: a pick in
    // one reaches the other through the server. A fresh login or account switch
    // also refreshes the model options shown here without reopening Settings.
    const reload = () => { void loadCatalogs(); };
    window.addEventListener(PROVIDER_DEFAULT_MODEL_CHANGED_EVENT, reload);
    window.addEventListener(PROVIDER_MODELS_CHANGED_EVENT, reload);
    window.addEventListener(PROVIDER_ACCOUNTS_CHANGED_EVENT, reload);
    return () => {
      window.removeEventListener(PROVIDER_DEFAULT_MODEL_CHANGED_EVENT, reload);
      window.removeEventListener(PROVIDER_MODELS_CHANGED_EVENT, reload);
      window.removeEventListener(PROVIDER_ACCOUNTS_CHANGED_EVENT, reload);
    };
  }, [loadCatalogs]);

  const saveDefaultModel = async (provider: LLMProvider, model: string) => {
    const previous = catalogs[provider];
    setSaving(provider);
    // Shown as chosen straight away; the server's answer replaces it below.
    setCatalogs((current) => (previous
      ? { ...current, [provider]: { ...previous, DEFAULT: model } }
      : current));
    try {
      const response = await api.providers.setDefaultModel(provider, model);
      const body = (await response.json()) as ProviderModelsApiResponse;
      const models = body.success ? body.data?.models : undefined;
      if (!response.ok || !models) {
        throw new Error('save failed');
      }
      setCatalogs((current) => ({ ...current, [provider]: models }));
      // The open chat reads the default from the server too.
      window.dispatchEvent(new Event(PROVIDER_DEFAULT_MODEL_CHANGED_EVENT));
    } catch {
      setCatalogs((current) => (previous ? { ...current, [provider]: previous } : current));
    } finally {
      setSaving(null);
    }
  };

  // naru (2026-12-11): the effort the default model runs at on "Default".
  const saveDefaultEffort = async (provider: LLMProvider, model: string, effort: string) => {
    const previous = catalogs[provider];
    setSaving(provider);
    setCatalogs((current) => (previous
      ? {
        ...current,
        [provider]: {
          ...previous,
          OPTIONS: previous.OPTIONS.map((option) => (option.value === model && option.effort
            ? { ...option, effort: { ...option.effort, chosen: effort || undefined } }
            : option)),
        },
      }
      : current));
    try {
      const response = await api.providers.setDefaultEffort(provider, model, effort);
      const body = (await response.json()) as ProviderModelsApiResponse;
      const models = body.success ? body.data?.models : undefined;
      if (!response.ok || !models) {
        throw new Error('save failed');
      }
      setCatalogs((current) => ({ ...current, [provider]: models }));
      window.dispatchEvent(new Event(PROVIDER_DEFAULT_MODEL_CHANGED_EVENT));
    } catch {
      setCatalogs((current) => (previous ? { ...current, [provider]: previous } : current));
    } finally {
      setSaving(null);
    }
  };

  // naru: the Codex response speed the default model runs at when a session has not overridden it.
  const saveDefaultSpeed = async (provider: LLMProvider, model: string, speed: CodexSpeed) => {
    const previous = catalogs[provider];
    setSaving(provider);
    setCatalogs((current) => (previous
      ? {
        ...current,
        [provider]: {
          ...previous,
          OPTIONS: previous.OPTIONS.map((option) => (option.value === model && option.codexSpeed
            ? { ...option, codexSpeed: { ...option.codexSpeed, chosen: speed } }
            : option)),
        },
      }
      : current));
    try {
      const response = await api.providers.setDefaultSpeed(provider, model, speed);
      const body = (await response.json()) as ProviderModelsApiResponse;
      const models = body.success ? body.data?.models : undefined;
      if (!response.ok || !models) {
        throw new Error('save failed');
      }
      setCatalogs((current) => ({ ...current, [provider]: models }));
      window.dispatchEvent(new Event(PROVIDER_DEFAULT_MODEL_CHANGED_EVENT));
    } catch {
      setCatalogs((current) => (previous ? { ...current, [provider]: previous } : current));
    } finally {
      setSaving(null);
    }
  };

  // naru: whether the Claude default model starts with Fast mode enabled when a session has not overridden it.
  const saveDefaultClaudeFast = async (model: string, enabled: boolean) => {
    const previous = catalogs.claude;
    setSaving('claude');
    setCatalogs((current) => (previous
      ? {
        ...current,
        claude: {
          ...previous,
          OPTIONS: previous.OPTIONS.map((option) => (option.value === model && option.claudeFast
            ? { ...option, claudeFast: { ...option.claudeFast, chosen: enabled } }
            : option)),
        },
      }
      : current));
    try {
      const response = await api.providers.setDefaultSpeed('claude', model, enabled ? 'fast' : 'default');
      const body = (await response.json()) as ProviderModelsApiResponse;
      const models = body.success ? body.data?.models : undefined;
      if (!response.ok || !models) {
        throw new Error('save failed');
      }
      setCatalogs((current) => ({ ...current, claude: models }));
      window.dispatchEvent(new Event(PROVIDER_DEFAULT_MODEL_CHANGED_EVENT));
    } catch {
      setCatalogs((current) => (previous ? { ...current, claude: previous } : current));
    } finally {
      setSaving(null);
    }
  };

  const selectClassName = 'w-44 touch-manipulation rounded-lg border border-input bg-card p-2.5 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-60 sm:w-56';

  const shown = mode === 'newChat'
    ? PROVIDERS.filter(({ id }) => id === newChatProvider)
    : PROVIDERS.filter(({ id }) => providers.includes(id));

  return (
    <SettingsSection
      badge={<ComputerOnlyBadge group="default-model" />}
      title={t(mode === 'newChat' ? 'naru.work.defaultModelTitle' : 'naru.work.providerModelTitle')}
      description={t(mode === 'newChat' ? 'naru.work.defaultModelDescription' : 'naru.work.providerModelDescription')}
    >
      <SettingsCard divided>
        {mode === 'newChat' && (
          <SettingsRow
            label={t('naru.work.newChatProviderTitle')}
            description={t('naru.work.newChatProviderDescription')}
            className="py-3"
          >
            <select
              value={newChatProvider}
              onChange={(event) => writeNewChatProvider(event.target.value as LLMProvider)}
              aria-label={t('naru.work.newChatProviderTitle')}
              className={selectClassName}
            >
              {PROVIDERS.map(({ id, name }) => (
                <option key={id} value={id}>{name}</option>
              ))}
            </select>
          </SettingsRow>
        )}
        {shown.map(({ id, name }) => {
          const catalog = catalogs[id];
          const options = catalog?.OPTIONS ?? [];
          const selected = catalog?.DEFAULT ?? '';
          const selectedOption = options.find((option) => option.value === selected);
          const effortLevels = selectedOption?.effort?.values ?? [];
          const vendorEffort = selectedOption?.effort?.default;
          const modelName = selectedOption?.label || selected;
          return (
            <Fragment key={id}>
            <SettingsRow
              label={t('naru.work.defaultModelLabel', { provider: name })}
              description={options.length > 0 ? selected : t('naru.work.defaultModelNone')}
              // The chosen model id wraps rather than truncating: at phone width
              // a prefixed id is cut exactly where it answers whether the turn is
              // billed to a gateway or to the Claude subscription.
              className="py-3 [&>div:first-child>div:last-child]:break-all"
            >
              <select
                value={selected}
                disabled={options.length === 0 || saving === id}
                onChange={(event) => void saveDefaultModel(id, event.target.value)}
                aria-label={t('naru.work.defaultModelFor', { provider: name })}
                className={selectClassName}
              >
                {options.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label || option.value}
                  </option>
                ))}
              </select>
            </SettingsRow>
            {effortLevels.length > 0 && (
              <SettingsRow
                label={t('naru.work.defaultEffortLabel', { provider: name })}
                description={t('naru.work.defaultEffortDescription', { model: modelName })}
                className="py-3"
              >
                <select
                  value={selectedOption?.effort?.chosen ?? ''}
                  disabled={saving === id}
                  onChange={(event) => void saveDefaultEffort(id, selected, event.target.value)}
                  aria-label={t('naru.work.defaultEffortFor', { provider: name })}
                  className={selectClassName}
                >
                  <option value="">
                    {vendorEffort
                      ? t('naru.work.defaultEffortVendor', { level: vendorEffort })
                      : t('naru.work.defaultEffortVendorUnknown')}
                  </option>
                  {effortLevels.map((level) => (
                    <option key={level.value} value={level.value}>{level.value}</option>
                  ))}
                </select>
              </SettingsRow>
            )}
            {id === 'claude' && selectedOption && (() => {
              const fastOpt = selectedOption.claudeFast;
              const fastSupported = Boolean(fastOpt);
              const fastEnabled = fastSupported && defaultClaudeFast(fastOpt);
              const statusKey = fastEnabled
                ? 'naru.work.defaultSpeedStatusFast'
                : 'naru.work.defaultSpeedStatusDefault';
              const supportKey = fastSupported
                ? 'naru.work.defaultFastSupportYes'
                : 'naru.work.defaultFastSupportNo';
              const desc = [
                t(statusKey),
                t(supportKey, { model: modelName }),
                ...(fastSupported ? [t('naru.work.defaultSpeedUsage')] : []),
              ].join(' · ');
              const fastLabel = t('naru.work.defaultSpeedOption.priority');
              return (
                <SettingsRow
                  label={t('naru.work.defaultFastLabel', { provider: name })}
                  description={desc}
                  className="py-3"
                >
                  <div
                    role="radiogroup"
                    aria-label={t('naru.work.defaultFastFor', { provider: name })}
                    className="inline-flex flex-wrap gap-1 rounded-lg bg-muted p-0.5"
                    data-naru="claude-default-fast"
                  >
                    {([false, true] as const).map((enabled) => {
                      const supported = !enabled || fastSupported;
                      const checked = fastEnabled === enabled;
                      const label = enabled ? fastLabel : t('naru.work.defaultSpeedOption.default');
                      return (
                        <button
                          key={enabled ? 'fast' : 'default'}
                          type="button"
                          role="radio"
                          aria-checked={checked}
                          disabled={!supported || saving === id}
                          title={!supported ? t('naru.work.defaultFastUnsupportedHint', { model: modelName }) : undefined}
                          onClick={() => {
                            if (supported && !checked) void saveDefaultClaudeFast(selected, enabled);
                          }}
                          className="min-h-8 rounded-md px-2.5 text-xs font-medium transition-colors text-muted-foreground hover:text-foreground aria-checked:bg-background aria-checked:text-foreground aria-checked:shadow-sm disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          {supported ? label : t('naru.work.defaultSpeedUnsupported', { speed: label })}
                        </button>
                      );
                    })}
                  </div>
                </SettingsRow>
              );
            })()}
            {id === 'codex' && selectedOption && (() => {
              const speedOpt = selectedOption.codexSpeed;
              const supportedValues: CodexSpeed[] = speedOpt?.values?.length ? speedOpt.values : ['default'];
              const activeSpeed = defaultCodexSpeed(speedOpt);
              const fastSupported = supportedValues.includes('priority');
              const ultrafastSupported = supportedValues.includes('ultrafast');
              const statusKey = activeSpeed === 'ultrafast'
                ? 'naru.work.defaultSpeedStatusUltrafast'
                : activeSpeed === 'priority'
                  ? 'naru.work.defaultSpeedStatusFast'
                  : 'naru.work.defaultSpeedStatusDefault';
              const supportKey = fastSupported && ultrafastSupported
                ? 'naru.work.defaultSpeedSupportBoth'
                : fastSupported
                  ? 'naru.work.defaultSpeedSupportFastOnly'
                  : ultrafastSupported
                    ? 'naru.work.defaultSpeedSupportUltrafastOnly'
                    : 'naru.work.defaultSpeedSupportNone';
              const desc = [
                t(statusKey),
                t(supportKey, { model: modelName }),
                ...(fastSupported || ultrafastSupported ? [t('naru.work.defaultSpeedUsage')] : []),
              ].join(' · ');
              return (
                <SettingsRow
                  label={t('naru.work.defaultSpeedLabel', { provider: name })}
                  description={desc}
                  className="py-3"
                >
                  <div
                    role="radiogroup"
                    aria-label={t('naru.work.defaultSpeedFor', { provider: name })}
                    className="inline-flex flex-wrap gap-1 rounded-lg bg-muted p-0.5"
                    data-naru="codex-default-speed"
                  >
                    {CODEX_SPEEDS.map((tier) => {
                      const supported = supportedValues.includes(tier);
                      const checked = activeSpeed === tier;
                      const label = t(`naru.work.defaultSpeedOption.${tier}`);
                      return (
                        <button
                          key={tier}
                          type="button"
                          role="radio"
                          aria-checked={checked}
                          disabled={!supported || saving === id}
                          title={!supported ? t('naru.work.defaultSpeedUnsupportedHint', { model: modelName, speed: label }) : undefined}
                          onClick={() => {
                            if (supported && !checked) void saveDefaultSpeed(id, selected, tier);
                          }}
                          className="min-h-8 rounded-md px-2.5 text-xs font-medium transition-colors text-muted-foreground hover:text-foreground aria-checked:bg-background aria-checked:text-foreground aria-checked:shadow-sm disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          {supported ? label : t('naru.work.defaultSpeedUnsupported', { speed: label })}
                        </button>
                      );
                    })}
                  </div>
                </SettingsRow>
              );
            })()}
            </Fragment>
          );
        })}
      </SettingsCard>
    </SettingsSection>
  );
}
