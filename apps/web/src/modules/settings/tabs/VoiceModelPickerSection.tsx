import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Cloud, Cpu, Sparkles, Trash2 } from 'lucide-react';

import { authenticatedFetch } from '@/shared/api';
import { Badge, Button } from '@/shared/ui';
import { cn } from '@/shared/utils';
import SettingsSection from '@/modules/settings/SettingsSection';

type VoiceModelItem = {
  id: string;
  tier: 'quality' | 'light' | 'cloud';
  name: string;
  sizeMB: number;
  recommended: boolean;
  installed: boolean;
  deletable: boolean;
};

type CatalogResponse = {
  osGroup: string;
  activeId: string;
  models: VoiceModelItem[];
};

/**
 * naru (T2-2): concise 3-model STT selector tailored to this computer's OS & specs
 * (Best quality · Light/fast · Cloud). Avoids overwhelming users with dozens of models.
 */
export default function VoiceModelPickerSection() {
  const { t } = useTranslation('settings');
  const [catalog, setCatalog] = useState<CatalogResponse | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = async () => {
    try {
      const res = await authenticatedFetch('/api/voice/models');
      if (res.ok) setCatalog(await res.json() as CatalogResponse);
    } catch {
      // ignore offline
    }
  };

  useEffect(() => {
    void load();
  }, []);

  if (!catalog) return null;

  const handleSelect = async (id: string) => {
    setBusyId(id);
    try {
      const res = await authenticatedFetch('/api/voice/models/select', {
        method: 'POST',
        body: JSON.stringify({ id }),
      });
      if (res.ok) setCatalog(await res.json() as CatalogResponse);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setBusyId(id);
    try {
      const res = await authenticatedFetch(`/api/voice/models/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (res.ok) {
        const body = await res.json() as { catalog?: CatalogResponse };
        if (body.catalog) setCatalog(body.catalog);
      }
    } finally {
      setBusyId(null);
    }
  };

  const tierIcon = (tier: VoiceModelItem['tier']) => {
    if (tier === 'quality') return Sparkles;
    if (tier === 'light') return Cpu;
    return Cloud;
  };

  return (
    <SettingsSection
      title={t('voiceSettings.models.title', { defaultValue: 'Speech recognition model' })}
      description={t('voiceSettings.models.description', { defaultValue: 'Three recommended choices tuned for this computer (best quality, lightweight, or cloud).' })}
    >
      <div className="space-y-2.5" data-naru="voice-model-picker">
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          {catalog.models.map((model) => {
            const Icon = tierIcon(model.tier);
            const active = catalog.activeId === model.id;
            const sizeLabel = model.sizeMB > 0
              ? (model.sizeMB >= 1000 ? `~${(model.sizeMB / 1000).toFixed(1)} GB` : `~${model.sizeMB} MB`)
              : t('voiceSettings.models.noDownload', { defaultValue: 'No download' });
            return (
              <div
                key={model.id}
                data-naru={`voice-model-${model.id}`}
                className={cn(
                  'flex flex-col justify-between rounded-lg border p-3 transition-colors',
                  active ? 'border-primary bg-primary/5' : 'border-border bg-card',
                )}
              >
                <div>
                  <div className="flex items-center gap-1.5">
                    <Icon className="h-4 w-4 shrink-0 text-primary" aria-hidden />
                    <span className="truncate text-sm font-semibold text-foreground">{model.name}</span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1">
                    <Badge variant={model.recommended ? 'default' : 'secondary'} className="text-[10px]">
                      {t(`voiceSettings.models.tier.${model.tier}`, { defaultValue: model.tier })}
                    </Badge>
                    <span className="text-[11px] text-muted-foreground">{sizeLabel}</span>
                    {model.installed && model.tier !== 'cloud' && (
                      <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                        · {t('voiceSettings.models.installed', { defaultValue: 'Ready' })}
                      </span>
                    )}
                  </div>
                </div>
                <div className="mt-3 flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant={active ? 'secondary' : 'outline'}
                    disabled={active || busyId === model.id}
                    className="h-7 flex-1 gap-1 text-xs"
                    onClick={() => void handleSelect(model.id)}
                  >
                    {active && <Check className="h-3.5 w-3.5" aria-hidden />}
                    {active
                      ? t('voiceSettings.models.active', { defaultValue: 'Selected' })
                      : t('voiceSettings.models.select', { defaultValue: 'Use this' })}
                  </Button>
                  {model.deletable && !active && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
                      disabled={busyId === model.id}
                      onClick={() => void handleDelete(model.id)}
                      title={t('voiceSettings.models.delete', { defaultValue: 'Delete downloaded model' })}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        <p className="text-xs text-muted-foreground">
          {t('voiceSettings.models.sharedNotice', { defaultValue: 'This computer\'s voice model is shared by connected devices using this voice server.' })}
        </p>
      </div>
    </SettingsSection>
  );
}
