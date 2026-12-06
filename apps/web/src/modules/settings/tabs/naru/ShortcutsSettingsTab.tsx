import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRight, RotateCcw, X } from 'lucide-react';

import { Button } from '@/shared/ui';
import { cn } from '@/shared/utils';
import {
  SHORTCUT_GROUPS,
  SHORTCUT_IDS,
  comboFromEvent,
  formatCombo,
  isBrowserOwnedCombo,
  isMacPlatform,
  isShortcutModified,
  pauseShortcuts,
  resetAllShortcuts,
  resetShortcut,
  setShortcut,
  shortcutGroupOf,
  shortcutProblem,
  shortcutYieldsToTerminal,
  useShortcutBindings,
  type ShortcutId,
} from '@/shared/shortcuts';
import SettingsCard from '@/modules/settings/SettingsCard';
import SettingsSection from '@/modules/settings/SettingsSection';
import QuickAskSection from '@/modules/settings/tabs/naru/QuickAskSection';
import type { AgentSettingsProject } from '@/shared/types';

// Sans, not mono: the Mac's ⌘ ⇧ ⌥ glyphs are too small to read in the mono face at this size.
const KEY_CHIP = 'inline-flex h-7 min-w-[2.5rem] items-center justify-center whitespace-nowrap rounded-md border border-border bg-muted/50 px-2 text-[13px] font-medium tracking-wide text-foreground';

/**
 * Keys that are not in the table: listed so this screen is the whole answer to
 * "what can I press?". `wheel` rows are a modifier held while the wheel turns.
 */
function fixedRows(mac: boolean): Array<{ id: string; keys?: string; wheel?: string; hint?: string; desktopOnly?: boolean }> {
  return [
    { id: 'stop', keys: 'Esc' },
    { id: 'wheel', wheel: 'Ctrl', hint: 'wheelHint' },
    { id: 'finishedWheel', wheel: mac ? '⌥' : 'Alt', hint: 'finishedWheelHint' },
    { id: 'quickAsk', keys: mac ? '⌥Space' : 'Alt+Space', desktopOnly: true },
    { id: 'quickVoiceAsk', keys: mac ? '⌥⇧Space' : 'Alt+Shift+Space', desktopOnly: true },
    { id: 'computers', keys: mac ? '⌘1 – ⌘9' : 'Ctrl+1 – Ctrl+9', desktopOnly: true },
  ];
}

/**
 * naru: Settings > Shortcuts. Every key the app answers to, and for the ones
 * in the shortcut table a way to change, remove or restore it. Click the key,
 * press the new one; a key another shortcut already has is refused.
 */
export default function ShortcutsSettingsTab({ projects = [] }: { projects?: AgentSettingsProject[] }) {
  const { t } = useTranslation('settings');
  const bindings = useShortcutBindings();
  const [recording, setRecording] = useState<ShortcutId | null>(null);
  const [error, setError] = useState<{ id: ShortcutId; message: string } | null>(null);
  const mac = isMacPlatform();
  const anyModified = SHORTCUT_IDS.some((id) => isShortcutModified(id));

  // While a row is recording, the next key press is the new key: no shortcut
  // runs, and nothing else on the page sees the key.
  useEffect(() => {
    if (!recording) return undefined;
    const resume = pauseShortcuts();
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (event.code === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
        setRecording(null);
        setError(null);
        return;
      }
      const combo = comboFromEvent(event);
      if (!combo) return;
      const problem = shortcutProblem(recording, combo);
      if (problem) {
        const keys = formatCombo(combo);
        setError({
          id: recording,
          message: problem.kind === 'conflict'
            ? t('naru.shortcuts.errors.conflict', { keys, name: t(`naru.shortcuts.actions.${problem.with}`) })
            : problem.kind === 'reserved'
              ? t('naru.shortcuts.errors.reserved', { keys })
              : t('naru.shortcuts.errors.needs-modifier', { mods: mac ? '⌘ · ⌃ · ⌥' : 'Ctrl · Alt' }),
        });
        return;
      }
      setShortcut(recording, combo);
      setRecording(null);
      setError(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      resume();
    };
  }, [mac, recording, t]);

  const start = (id: ShortcutId) => {
    setError(null);
    setRecording((current) => (current === id ? null : id));
  };

  return (
    <div className="space-y-8" data-naru="shortcuts-settings">
      <SettingsSection title={t('naru.shortcuts.title')} description={t('naru.shortcuts.description')}>
        {anyModified && (
          <Button
            variant="outline"
            size="sm"
            data-naru="shortcuts-reset-all"
            onClick={() => {
              setRecording(null);
              setError(null);
              resetAllShortcuts();
            }}
          >
            <RotateCcw className="h-4 w-4" />
            {t('naru.shortcuts.resetAll')}
          </Button>
        )}
      </SettingsSection>

      {SHORTCUT_GROUPS.map((group) => (
        <SettingsSection key={group} title={t(`naru.shortcuts.groups.${group}`)}>
          <SettingsCard divided>
            {SHORTCUT_IDS.filter((id) => shortcutGroupOf(id) === group).map((id) => {
              const combo = bindings[id];
              const isRecording = recording === id;
              const modified = isShortcutModified(id);
              const hint = t(`naru.shortcuts.hints.${id}`, { defaultValue: '' });
              const notes = [
                isBrowserOwnedCombo(combo) && t('naru.shortcuts.notes.browser'),
                shortcutYieldsToTerminal(id, combo) && t('naru.shortcuts.notes.terminal'),
              ].filter(Boolean);
              return (
                <div key={id} className="flex items-center gap-3 px-4 py-2" data-naru-shortcut={id}>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                      <span className="truncate">{t(`naru.shortcuts.actions.${id}`)}</span>
                      {modified && (
                        <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-normal text-primary">
                          {t('naru.shortcuts.modified')}
                        </span>
                      )}
                    </div>
                    {hint && <div className="mt-0.5 text-xs text-muted-foreground">{hint}</div>}
                    {notes.map((note) => (
                      <div key={String(note)} className="mt-0.5 text-xs text-muted-foreground">{note}</div>
                    ))}
                    {error?.id === id && (
                      <div className="mt-1 text-xs text-destructive" role="alert" data-naru="shortcut-error">{error.message}</div>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {isRecording ? (
                      <>
                        {/* Marked as a layer so the dialog's own Escape leaves this one alone. */}
                        <span data-escape-layer data-naru="shortcut-recording" className={cn(KEY_CHIP, 'border-primary bg-primary/10 text-xs font-normal tracking-normal text-primary')}>
                          {t('naru.shortcuts.press')}
                        </span>
                        <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => start(id)}>
                          {t('naru.shortcuts.cancel')}
                        </Button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => start(id)}
                          title={t('naru.shortcuts.change')}
                          aria-label={`${t(`naru.shortcuts.actions.${id}`)}: ${combo ? formatCombo(combo) : t('naru.shortcuts.none')}. ${t('naru.shortcuts.change')}`}
                          data-naru="shortcut-key"
                          className={cn(KEY_CHIP, 'transition-colors hover:border-primary/60 hover:bg-accent', !combo && 'text-xs font-normal tracking-normal text-muted-foreground')}
                        >
                          {combo ? formatCombo(combo) : t('naru.shortcuts.none')}
                        </button>
                        <Button
                          variant="ghost"
                          size="sm"
                          className={cn('h-7 w-7 p-0 text-muted-foreground', !combo && 'invisible')}
                          onClick={() => {
                            setError(null);
                            setShortcut(id, null);
                          }}
                          title={t('naru.shortcuts.clear')}
                          aria-label={t('naru.shortcuts.clear')}
                          data-naru="shortcut-clear"
                        >
                          <X className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          className={cn('h-7 w-7 p-0 text-muted-foreground', !modified && 'invisible')}
                          onClick={() => {
                            setError(null);
                            resetShortcut(id);
                          }}
                          title={t('naru.shortcuts.reset')}
                          aria-label={t('naru.shortcuts.reset')}
                          data-naru="shortcut-reset"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </SettingsCard>
        </SettingsSection>
      ))}

      <div data-settings-section="quick-ask"><QuickAskSection projects={projects} /></div>

      {/* naru: keys that cannot be changed are reference, so they stay folded. */}
      <details className="group space-y-3" data-naru="shortcuts-fixed">
        <summary className="flex cursor-pointer list-none items-center gap-1 text-sm font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
          <ChevronRight className="h-4 w-4 transition-transform group-open:rotate-90" aria-hidden />
          {t('naru.shortcuts.groups.fixed')}
          <span className="font-normal normal-case tracking-normal">· {fixedRows(mac).length}</span>
        </summary>
        <SettingsCard divided className="mt-3">
          {fixedRows(mac).map((row) => (
            <div key={row.id} className="flex items-center gap-3 px-4 py-2" data-naru-shortcut-fixed={row.id}>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                  <span className="truncate">{t(`naru.shortcuts.fixed.${row.id}`)}</span>
                  {row.desktopOnly && (
                    <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
                      {t('naru.shortcuts.fixed.desktopOnly')}
                    </span>
                  )}
                </div>
                {row.hint && <div className="mt-0.5 text-xs text-muted-foreground">{t(`naru.shortcuts.fixed.${row.hint}`)}</div>}
              </div>
              <span className={cn(KEY_CHIP, 'mr-16 shrink-0 text-muted-foreground', row.wheel && 'text-xs font-normal tracking-normal')}>
                {row.wheel ? t('naru.shortcuts.fixed.wheelWith', { key: row.wheel }) : row.keys}
              </span>
            </div>
          ))}
        </SettingsCard>
      </details>
    </div>
  );
}
