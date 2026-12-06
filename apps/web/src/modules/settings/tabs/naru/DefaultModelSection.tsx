import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { api } from '@/shared/api';
import { PROVIDER_DEFAULT_MODEL_CHANGED_EVENT } from '@/shared/constants';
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
 * naru: the model each provider's new sessions start on. Settings > Models &
 * agents shows the row of the agent picked there, above its account.
 *
 * The choice is stored on this computer's naru rather than in the browser, so
 * the phone, the desktop app and a browser tab all open new work on the same
 * model — including the Kiro gateway models, which a project's own
 * `.claude/settings.json` cannot name.
 */
export default function DefaultModelSection({ providers = PROVIDERS.map(({ id }) => id) }: { providers?: LLMProvider[] } = {}) {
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

  return (
    <SettingsSection
      badge={<ComputerOnlyBadge group="default-model" />}
      title={t('naru.work.defaultModelTitle')}
      description={t('naru.work.defaultModelDescription')}
    >
      <SettingsCard divided>
        <SettingsRow
          label={t('naru.work.newChatProviderTitle')}
          description={t('naru.work.newChatProviderDescription')}
          className="py-3"
        >
          <select
            value={newChatProvider}
            onChange={(event) => writeNewChatProvider(event.target.value as LLMProvider)}
            aria-label={t('naru.work.newChatProviderTitle')}
            className="w-44 touch-manipulation rounded-lg border border-input bg-card p-2.5 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary sm:w-56"
          >
            {PROVIDERS.map(({ id, name }) => (
              <option key={id} value={id}>{name}</option>
            ))}
          </select>
        </SettingsRow>
        {PROVIDERS.filter(({ id }) => providers.includes(id)).map(({ id, name }) => {
          const catalog = catalogs[id];
          const options = catalog?.OPTIONS ?? [];
          const selected = catalog?.DEFAULT ?? '';
          return (
            <SettingsRow
              key={id}
              label={name}
              description={options.length > 0 ? selected : t('naru.work.defaultModelNone')}
              // The chosen model id wraps rather than truncating: at phone width
              // "kiro-claude/…" is cut exactly where it answers whether the turn is
              // billed to Kiro or to the Claude subscription.
              className="py-3 [&>div:first-child>div:last-child]:break-all"
            >
              <select
                value={selected}
                disabled={options.length === 0 || saving === id}
                onChange={(event) => void saveDefaultModel(id, event.target.value)}
                aria-label={t('naru.work.defaultModelFor', { provider: name })}
                className="w-44 touch-manipulation rounded-lg border border-input bg-card p-2.5 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-60 sm:w-56"
              >
                {options.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label || option.value}
                  </option>
                ))}
              </select>
            </SettingsRow>
          );
        })}
      </SettingsCard>
    </SettingsSection>
  );
}
