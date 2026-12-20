import { useCallback, useEffect, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import SettingsSection from '@/modules/settings/SettingsSection';
import SettingsToggle from '@/modules/settings/SettingsToggle';
import { authenticatedFetch } from '@/shared/api';
import { Button } from '@/shared/ui';

type DictationTerm = {
  term: string;
  heardAs?: string;
  projectId?: string | null;
};

type DictationSettings = {
  removeFillerWords: boolean;
  useProjectNameHint: boolean;
  terms: DictationTerm[];
};

const inputClass =
  'w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring';

/**
 * naru (T2-1, docs/specs/desktop-ux-upgrades.md): composer dictation cleanup
 * controls — minimal leading filler removal, custom spelling/mishearing terms,
 * project-name spacing hint, and a one-line live test input.
 */
export default function DictationWordsSection() {
  const { t } = useTranslation('settings');
  const [settings, setSettings] = useState<DictationSettings>({
    removeFillerWords: true,
    useProjectNameHint: true,
    terms: [],
  });
  const [loaded, setLoaded] = useState(false);
  const [termInput, setTermInput] = useState('');
  const [heardAsInput, setHeardAsInput] = useState('');
  const [previewInput, setPreviewInput] = useState('');
  const [previewOutput, setPreviewOutput] = useState('');

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await authenticatedFetch('/api/voice/dictation-settings');
        if (!res.ok) return;
        const data = (await res.json()) as Partial<DictationSettings>;
        if (!cancelled) {
          setSettings({
            removeFillerWords: data.removeFillerWords !== false,
            useProjectNameHint: data.useProjectNameHint !== false,
            terms: Array.isArray(data.terms) ? data.terms : [],
          });
          setLoaded(true);
        }
      } catch {
        if (!cancelled) setLoaded(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const persist = useCallback(async (next: DictationSettings) => {
    setSettings(next);
    try {
      await authenticatedFetch('/api/voice/dictation-settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(next),
      });
    } catch {
      // Keep UI responsive even if the server is temporarily unreachable.
    }
  }, []);

  const runPreview = useCallback(async (sample: string, active: DictationSettings) => {
    if (!sample.trim()) {
      setPreviewOutput('');
      return;
    }
    try {
      const res = await authenticatedFetch('/api/voice/dictation-settings/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: sample, settings: active }),
      });
      if (!res.ok) return;
      const data = (await res.json()) as { text?: string };
      setPreviewOutput(typeof data.text === 'string' ? data.text : '');
    } catch {
      // Preview is optional.
    }
  }, []);

  useEffect(() => {
    if (!previewInput.trim()) {
      setPreviewOutput('');
      return;
    }
    const timer = window.setTimeout(() => {
      void runPreview(previewInput, settings);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [previewInput, settings, runPreview]);

  const handleAddTerm = () => {
    const term = termInput.trim();
    if (!term) return;
    const heardAs = heardAsInput.trim();
    const next: DictationSettings = {
      ...settings,
      terms: [
        ...settings.terms,
        { term, ...(heardAs ? { heardAs } : {}) },
      ],
    };
    setTermInput('');
    setHeardAsInput('');
    void persist(next);
  };

  const handleRemoveTerm = (index: number) => {
    const next: DictationSettings = {
      ...settings,
      terms: settings.terms.filter((_, i) => i !== index),
    };
    void persist(next);
  };

  if (!loaded) return null;

  return (
    <SettingsSection
      title={t('voiceSettings.dictationWords.title', { defaultValue: 'Words & cleanup' })}
      description={t('voiceSettings.dictationWords.description', {
        defaultValue: 'Cleans up chat dictation automatically with zero AI cost on desktop and phone. Does not affect the voice secretary.',
      })}
    >
      <div className="space-y-4">
        <div className="flex items-center justify-between rounded-lg border border-border p-3">
          <div className="pr-3">
            <div className="text-sm font-medium text-foreground">
              {t('voiceSettings.dictationWords.removeFillers', { defaultValue: 'Remove hesitation fillers' })}
            </div>
            <div className="text-xs text-muted-foreground">
              {t('voiceSettings.dictationWords.removeFillersDesc', {
                defaultValue: 'Drops standalone leading and inline fillers when followed by speech, keeping normal words and short answers intact.',
              })}
            </div>
          </div>
          <SettingsToggle
            checked={settings.removeFillerWords}
            onChange={(value) => void persist({ ...settings, removeFillerWords: value })}
            ariaLabel={t('voiceSettings.dictationWords.removeFillers', { defaultValue: 'Remove hesitation fillers' })}
          />
        </div>

        <div className="flex items-center justify-between rounded-lg border border-border p-3">
          <div className="pr-3">
            <div className="text-sm font-medium text-foreground">
              {t('voiceSettings.dictationWords.projectHint', { defaultValue: 'Use project name as hint' })}
            </div>
            <div className="text-xs text-muted-foreground">
              {t('voiceSettings.dictationWords.projectHintDesc', {
                defaultValue: 'Joins spaced words that match the open project name.',
              })}
            </div>
          </div>
          <SettingsToggle
            checked={settings.useProjectNameHint}
            onChange={(value) => void persist({ ...settings, useProjectNameHint: value })}
            ariaLabel={t('voiceSettings.dictationWords.projectHint', { defaultValue: 'Use project name as hint' })}
          />
        </div>

        <div className="space-y-2 rounded-lg border border-border p-3">
          <div className="text-sm font-medium text-foreground">
            {t('voiceSettings.dictationWords.vocabularyTitle', { defaultValue: 'Custom vocabulary' })}
          </div>
          <p className="text-xs text-muted-foreground">
            {t('voiceSettings.dictationWords.vocabularyDesc', {
              defaultValue: 'Spell technical or project terms the way you want, and optionally map common mishearings.',
            })}
          </p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_auto]">
            <input
              type="text"
              className={inputClass}
              value={termInput}
              onChange={(e) => setTermInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleAddTerm(); } }}
              placeholder={t('voiceSettings.dictationWords.termPlaceholder', { defaultValue: 'Spelling (e.g. worktree)' })}
              data-naru="dictation-term-input"
            />
            <input
              type="text"
              className={inputClass}
              value={heardAsInput}
              onChange={(e) => setHeardAsInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleAddTerm(); } }}
              placeholder={t('voiceSettings.dictationWords.heardAsPlaceholder', { defaultValue: 'Heard as (optional)' })}
              data-naru="dictation-heard-as-input"
            />
            <Button type="button" variant="outline" onClick={handleAddTerm} disabled={!termInput.trim()}>
              <Plus className="mr-1 h-4 w-4" />
              {t('voiceSettings.dictationWords.add', { defaultValue: 'Add' })}
            </Button>
          </div>

          {settings.terms.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1" data-naru="dictation-terms-list">
              {settings.terms.map((entry, index) => (
                <span
                  key={`${entry.term}-${entry.heardAs ?? ''}-${index}`}
                  className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/50 px-2.5 py-1 text-xs text-foreground"
                >
                  <span className="font-medium">{entry.term}</span>
                  {entry.heardAs && (
                    <span className="text-muted-foreground">← {entry.heardAs}</span>
                  )}
                  <button
                    type="button"
                    onClick={() => handleRemoveTerm(index)}
                    className="rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                    aria-label={t('voiceSettings.dictationWords.remove', { defaultValue: 'Remove term' })}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          <div className="border-t border-border/60 pt-3">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-muted-foreground">
                {t('voiceSettings.dictationWords.testLabel', { defaultValue: 'Try a sample line' })}
              </span>
              <input
                type="text"
                className={inputClass}
                value={previewInput}
                onChange={(e) => setPreviewInput(e.target.value)}
                placeholder={t('voiceSettings.dictationWords.testPlaceholder', {
                  defaultValue: 'e.g. um change the work tree settings',
                })}
              />
            </label>
            {previewOutput && (
              <p className="mt-1.5 rounded bg-muted/50 px-2.5 py-1.5 text-xs text-foreground" data-naru="dictation-preview-result">
                → {previewOutput}
              </p>
            )}
          </div>
        </div>
      </div>
    </SettingsSection>
  );
}
