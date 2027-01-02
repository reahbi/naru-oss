import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { defaultClaudeFast, resolveClaudeFast } from '@shared/claudeFast';
import { defaultCodexSpeed, resolveCodexSpeed, type CodexSpeed } from '@shared/codexSpeed';
import { ChevronDown, ChevronRight, Zap } from 'lucide-react';

import type { LLMProvider, ProviderModelOption } from '@/shared/types';
import { LLMProviderLogo } from '@/shared/ui';
import { useFavoriteModels } from '@/shared/favoriteModels';
import { DEFAULT_EFFORT_VALUE } from '@/shared/constants';
import { useComposerMenuAnchor } from '@/modules/chat/hooks/useComposerMenuAnchor';
import { buildAccountWindowSummaries } from '@/modules/chat/composer/planUsageFormat';
import { compactModelLabel } from '@/modules/chat/utils/modelLabel';
import type { ProviderAccountPoolView } from '@/modules/provider-auth/hooks/useProviderAccounts';
import {
  ComposerMenuHeading,
  ComposerMenuItem,
  ComposerMenuSeparator,
  ComposerMenuSurface,
} from '@/modules/chat/composer/ComposerMenuPrimitives';

type EffortOption = NonNullable<ProviderModelOption['effort']>['values'][number];

export type HandoffProviderOption = {
  provider: LLMProvider;
  label: string;
  models: ProviderModelOption[];
};

type ComposerModelMenuProps = {
  /** The active provider, whose starred models ("자주 찾는 모델") are listed without opening the full list. */
  provider?: LLMProvider;
  effort: string;
  codexSpeed?: CodexSpeed;
  onSelectCodexSpeed?: (speed: CodexSpeed) => void;
  claudeFast?: boolean;
  onSelectClaudeFast?: (fast: boolean) => void;
  planLabel?: string | null;
  /** Effort values the active provider/model actually accepts; empty hides the section. */
  effortOptions: EffortOption[];
  onSelectEffort: (effort: string) => void;
  model: string;
  /** Model catalog for the active provider; empty hides the section. */
  modelOptions: ProviderModelOption[];
  onSelectModel: (model: string) => void;
  modelsLoading: boolean;
  /** Multi-account pool for the active provider (shown when 2+ accounts exist). */
  accountPool?: ProviderAccountPoolView | null;
  onSelectAccount?: (accountId: string) => void;
  /** naru (cross-provider handoff): other ready AI providers to continue this session on. */
  handoffProviders?: HandoffProviderOption[];
  onHandoffToProvider?: (provider: LLMProvider, model?: string | null) => void;
  handoffDisabled?: boolean;
  handoffBusy?: boolean;
};

/**
 * Rendered by chat's ChatComposer as the popover for choosing the active
 * provider's model and reasoning effort for the next turn.
 */
function ComposerModelMenu({
  provider,
  effort,
  codexSpeed,
  onSelectCodexSpeed,
  claudeFast,
  onSelectClaudeFast,
  planLabel,
  effortOptions,
  onSelectEffort,
  model,
  modelOptions,
  onSelectModel,
  modelsLoading,
  accountPool = null,
  onSelectAccount,
  handoffProviders = [],
  onHandoffToProvider,
  handoffDisabled = false,
  handoffBusy = false,
}: ComposerModelMenuProps) {
  const { t, i18n } = useTranslation('chat');
  const [isOpen, setIsOpen] = useState(false);
  const [isModelSectionOpen, setIsModelSectionOpen] = useState(false);
  const [expandedHandoffProvider, setExpandedHandoffProvider] = useState<LLMProvider | null>(null);
  const close = useCallback(() => setIsOpen(false), []);
  const { triggerRef, menuRef, anchor, updateAnchor } = useComposerMenuAnchor(isOpen, close);

  // The model list starts collapsed every time the menu opens, the way Codex
  // shows reasoning first and keeps the longer model list one click away.
  useEffect(() => {
    if (!isOpen) {
      setIsModelSectionOpen(false);
      setExpandedHandoffProvider(null);
    }
  }, [isOpen]);

  const resolvedEffortOptions = useMemo<EffortOption[]>(
    () => (effortOptions.length > 0 ? [{ value: DEFAULT_EFFORT_VALUE }, ...effortOptions] : []),
    [effortOptions],
  );

  const selectedModelOption = useMemo(
    () => modelOptions.find((option) => option.value === model) ?? null,
    [model, modelOptions],
  );
  const modelLabel = selectedModelOption?.label || model;
  // naru (2026-12-11): "Default" names the level it actually runs at — the one
  // picked in Settings for this model, else the maker's default.
  const defaultEffortLevel = selectedModelOption?.effort?.chosen ?? selectedModelOption?.effort?.default;
  const defaultEffortLabel = defaultEffortLevel
    ? t('composer.effortDefaultWithLevel', { level: defaultEffortLevel, defaultValue: 'Default ({{level}})' })
    : t('composer.effortDefault', { defaultValue: 'Default' });
  const effortLabel = effort === DEFAULT_EFFORT_VALUE ? defaultEffortLabel : effort;

  const favorites = useFavoriteModels();
  const favoriteOptions = useMemo(
    () => (provider ? favorites[provider] ?? [] : []).flatMap((value) => {
      const option = modelOptions.find((entry) => entry.value === value);
      return option ? [option] : [];
    }),
    [favorites, modelOptions, provider],
  );

  const speeds = provider === 'codex' && onSelectCodexSpeed ? selectedModelOption?.codexSpeed : undefined;
  const showSpeed = Boolean(speeds && speeds.values.length > 1);
  const speed = resolveCodexSpeed(codexSpeed, speeds) ?? (speeds ? defaultCodexSpeed(speeds) : undefined);
  const speedLabel = (value: CodexSpeed) => t(`composer.speed.${value}`);

  const claudeFastOpt = provider === 'claude' && onSelectClaudeFast ? selectedModelOption?.claudeFast : undefined;
  const showClaudeFast = Boolean(claudeFastOpt);
  const claudeFastEnabled = claudeFastOpt
    ? (resolveClaudeFast(claudeFast, claudeFastOpt) ?? defaultClaudeFast(claudeFastOpt))
    : false;

  const hasEffortSection = resolvedEffortOptions.length > 0;
  const hasModelSection = modelOptions.length > 0 || modelsLoading;
  const accounts = accountPool?.accounts ?? [];
  const hasAccountSection = accounts.length >= 2 && Boolean(onSelectAccount);
  const hasHandoffSection = handoffProviders.length > 0 && Boolean(onHandoffToProvider);
  const activeAccount = useMemo(
    () => accounts.find((acc) => acc.active) ?? accounts[0] ?? null,
    [accounts],
  );
  if (!hasEffortSection && !hasModelSection && !hasAccountSection && !hasHandoffSection) {
    return null;
  }

  const triggerLabel = hasModelSection ? modelLabel : effortLabel;
  const ariaLabel = (showSpeed || showClaudeFast) ? t('composer.modelSpeedMenu') : t('composer.modelMenu', {
    defaultValue: 'Select model and reasoning effort',
  });

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          updateAnchor();
          setIsOpen((current) => !current);
        }}
        className="flex h-8 max-w-20 shrink-0 items-center gap-1 rounded-lg border border-border/60 bg-muted/40 px-2 text-xs font-medium text-foreground transition-colors hover:bg-muted sm:max-w-56"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-label={ariaLabel}
        title={ariaLabel}
      >
        <span className="truncate" title={String(triggerLabel)}>{compactModelLabel(String(triggerLabel))}</span>
        {hasModelSection && hasEffortSection && effort !== DEFAULT_EFFORT_VALUE && (
          <span className="hidden shrink-0 capitalize text-muted-foreground sm:inline">· {effortLabel}</span>
        )}
        {showSpeed && speed && speed !== 'default' && (
          <span className="inline-flex shrink-0 items-center gap-0.5 text-primary" title={speedLabel(speed)}>
            <Zap className="size-3" aria-hidden="true" />{speedLabel(speed)}
          </span>
        )}
        {showClaudeFast && claudeFastEnabled && (
          <span className="inline-flex shrink-0 items-center gap-0.5 text-primary" title={speedLabel('priority')}>
            <Zap className="size-3" aria-hidden="true" />{speedLabel('priority')}
          </span>
        )}
        {hasAccountSection && activeAccount && (
          <span className="hidden shrink-0 text-primary/90 sm:inline" data-naru="composer-model-account">
            · {activeAccount.alias}
          </span>
        )}
      </button>

      {isOpen && anchor && createPortal(
        <ComposerMenuSurface anchor={anchor} menuRef={menuRef} ariaLabel={ariaLabel}>
          {hasAccountSection && (
            <>
              <ComposerMenuHeading>
                {t('accountPool.heading', { count: accounts.length })}
              </ComposerMenuHeading>
              {accounts.map((acc) => {
                const nowMs = Date.now();
                const summaries = buildAccountWindowSummaries(acc.usage, nowMs, t, i18n.resolvedLanguage || undefined);
                const summaryParts = summaries.map((entry) =>
                  entry.resetText
                    ? `${entry.short} ${entry.left}% (${entry.resetText})`
                    : `${entry.short} ${entry.left}%`,
                );
                const descParts = [
                  acc.planLabel || null,
                  ...summaryParts,
                  acc.status === 'cooldown' ? t('accountPool.cooldown') : null,
                  acc.pendingSwitch ? t('accountPool.pendingSwitchLong') : null,
                ].filter(Boolean);
                return (
                  <ComposerMenuItem
                    key={acc.id}
                    label={acc.alias}
                    description={descParts.join(' · ') || acc.email || undefined}
                    isSelected={acc.active}
                    onSelect={() => {
                      onSelectAccount?.(acc.id);
                      setIsOpen(false);
                    }}
                  />
                );
              })}
              {(hasEffortSection || hasModelSection) && <ComposerMenuSeparator />}
            </>
          )}
          {showSpeed && speeds && (
            <>
              <div className="px-1.5 py-1.5" data-naru="codex-speed">
                <div className="mb-1.5 flex items-center justify-between gap-4 px-1 text-[11px] font-medium text-muted-foreground">
                  <span>{t('composer.speed.heading')}</span>
                  {planLabel && <span className="truncate">{planLabel}</span>}
                </div>
                <div role="group" aria-label={t('composer.speed.heading')} className="flex gap-0.5 rounded-lg bg-muted p-0.5">
                  {speeds.values.map((value) => (
                    <button
                      type="button"
                      key={value}
                      role="menuitemradio"
                      aria-checked={value === speed}
                      className="min-h-7 flex-1 rounded-md px-2 text-xs font-medium text-muted-foreground hover:text-foreground aria-checked:bg-background aria-checked:text-foreground aria-checked:shadow-sm"
                      onClick={() => {
                        onSelectCodexSpeed?.(value);
                        setIsOpen(false);
                      }}
                    >
                      {speedLabel(value)}
                    </button>
                  ))}
                </div>
                <p className="mt-1.5 px-1 text-[11px] text-muted-foreground">{t('composer.speed.usage')}</p>
              </div>
              <ComposerMenuSeparator />
            </>
          )}
          {showClaudeFast && (
            <>
              <div className="px-1.5 py-1.5" data-naru="claude-fast">
                <div className="mb-1.5 flex items-center justify-between gap-4 px-1 text-[11px] font-medium text-muted-foreground">
                  <span>{t('composer.speed.heading')}</span>
                  {planLabel && <span className="truncate">{planLabel}</span>}
                </div>
                <div role="group" aria-label={t('composer.speed.heading')} className="flex gap-0.5 rounded-lg bg-muted p-0.5">
                  {([false, true] as const).map((enabled) => (
                    <button
                      type="button"
                      key={enabled ? 'fast' : 'default'}
                      role="menuitemradio"
                      aria-checked={claudeFastEnabled === enabled}
                      className="min-h-7 flex-1 rounded-md px-2 text-xs font-medium text-muted-foreground hover:text-foreground aria-checked:bg-background aria-checked:text-foreground aria-checked:shadow-sm"
                      onClick={() => {
                        onSelectClaudeFast?.(enabled);
                        setIsOpen(false);
                      }}
                    >
                      {speedLabel(enabled ? 'priority' : 'default')}
                    </button>
                  ))}
                </div>
                <p className="mt-1.5 px-1 text-[11px] text-muted-foreground">{t('composer.speed.usage')}</p>
              </div>
              <ComposerMenuSeparator />
            </>
          )}
          {hasEffortSection && (
            <>
              <ComposerMenuHeading>
                {t('composer.reasoning', { defaultValue: 'Reasoning' })}
              </ComposerMenuHeading>
              {resolvedEffortOptions.map((option) => (
                <ComposerMenuItem
                  key={option.value}
                  label={option.value === DEFAULT_EFFORT_VALUE ? defaultEffortLabel : option.value}
                  description={option.description}
                  isSelected={option.value === effort}
                  onSelect={() => {
                    onSelectEffort(option.value);
                    setIsOpen(false);
                  }}
                  className="capitalize"
                />
              ))}
            </>
          )}

          {hasModelSection && (
            <>
              {hasEffortSection && <ComposerMenuSeparator />}
              {favoriteOptions.length > 0 && (
                <>
                  <ComposerMenuHeading>
                    {t('composer.favorites', { defaultValue: 'Favorites' })}
                  </ComposerMenuHeading>
                  {favoriteOptions.map((option) => (
                    <ComposerMenuItem
                      key={`favorite-${option.value}`}
                      label={option.label || option.value}
                      isSelected={option.value === model}
                      onSelect={() => {
                        onSelectModel(option.value);
                        setIsOpen(false);
                      }}
                    />
                  ))}
                  <ComposerMenuSeparator />
                </>
              )}
              <ComposerMenuItem
                role="menuitem"
                label={modelLabel}
                isSelected={false}
                onSelect={() => setIsModelSectionOpen((current) => !current)}
                trailing={
                  isModelSectionOpen
                    ? <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
                    : <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
                }
                className="text-muted-foreground"
              />

              {isModelSectionOpen && (
                <>
                  <ComposerMenuHeading>
                    {t('composer.model', { defaultValue: 'Model' })}
                  </ComposerMenuHeading>
                  {modelOptions.length === 0 && modelsLoading && (
                    <p className="px-2.5 py-1.5 text-sm text-muted-foreground">
                      {t('composer.loadingModels', { defaultValue: 'Loading models…' })}
                    </p>
                  )}
                  {modelOptions.map((option) => (
                    <ComposerMenuItem
                      key={option.value}
                      label={option.label || option.value}
                      isSelected={option.value === model}
                      onSelect={() => {
                        onSelectModel(option.value);
                        setIsOpen(false);
                      }}
                    />
                  ))}
                </>
              )}
            </>
          )}

          {hasHandoffSection && (
            <>
              {(hasAccountSection || hasEffortSection || hasModelSection) && <ComposerMenuSeparator />}
              <ComposerMenuHeading>
                {t('sessionHandoff.sectionHeading')}
              </ComposerMenuHeading>
              {handoffBusy && (
                <p className="px-2.5 py-1 text-[11px] text-muted-foreground">
                  {t('sessionHandoff.busyHint')}
                </p>
              )}
              {handoffProviders.map((target) => {
                const isExpanded = expandedHandoffProvider === target.provider;
                const targetFavorites = (favorites[target.provider] ?? []).flatMap((value) => {
                  const found = target.models.find((entry) => entry.value === value);
                  return found ? [found] : [];
                });
                const favoriteSet = new Set(targetFavorites.map((entry) => entry.value));
                const restModels = target.models.filter((entry) => !favoriteSet.has(entry.value));
                const orderedModels = [...targetFavorites, ...restModels];
                return (
                  <div key={`handoff-${target.provider}`} data-naru="composer-handoff-provider" data-provider={target.provider}>
                    <button
                      type="button"
                      role="menuitem"
                      disabled={handoffDisabled}
                      aria-expanded={isExpanded}
                      onClick={() => {
                        if (orderedModels.length === 0) {
                          onHandoffToProvider?.(target.provider, null);
                          setIsOpen(false);
                          return;
                        }
                        setExpandedHandoffProvider((current) => (current === target.provider ? null : target.provider));
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <span aria-hidden="true" className="flex shrink-0 items-center">
                        <LLMProviderLogo provider={target.provider} className="h-3.5 w-3.5" />
                      </span>
                      <span className="min-w-0 flex-1 truncate">{target.label}</span>
                      {orderedModels.length > 0 && (
                        isExpanded
                          ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                          : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                      )}
                    </button>
                    {isExpanded && !handoffDisabled && (
                      <div className="ml-3 border-l border-border/60 pl-1.5">
                        <ComposerMenuItem
                          role="menuitem"
                          label={t('sessionHandoff.continueWithDefault')}
                          isSelected={false}
                          onSelect={() => {
                            onHandoffToProvider?.(target.provider, null);
                            setIsOpen(false);
                          }}
                        />
                        {orderedModels.map((option) => (
                          <ComposerMenuItem
                            key={`handoff-${target.provider}-${option.value}`}
                            role="menuitem"
                            label={option.label || option.value}
                            isSelected={false}
                            onSelect={() => {
                              onHandoffToProvider?.(target.provider, option.value);
                              setIsOpen(false);
                            }}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </>
          )}
        </ComposerMenuSurface>,
        document.body,
      )}
    </>
  );
}

/** Memoized: the composer re-renders on every keystroke and none of this menu's props change while typing. */
export default memo(ComposerModelMenu);
