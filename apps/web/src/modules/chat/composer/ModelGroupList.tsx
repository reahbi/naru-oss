import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, ChevronDown, ChevronRight, Star } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { LLMProvider, ProviderModelOption } from "@/shared/types";
import { Badge, CommandGroup, CommandItem, LLMProviderLogo } from "@/shared/ui";
import { cn } from "@/shared/utils";
import { isFavoriteModel, toggleFavoriteModel, useFavoriteModels } from "@/shared/favoriteModels";

/**
 * One branch of the model picker.
 *
 * `provider` is what selecting a model in this branch sets, kept separate from
 * the branch itself so a branch does not have to be a provider.
 */
export type ModelGroup = {
  key: string;
  provider: LLMProvider;
  name: string;
  models: ProviderModelOption[];
};

type ModelGroupListProps = {
  groups: ModelGroup[];
  provider: LLMProvider;
  currentModel: string;
  loading: boolean;
  /** While searching, every branch is shown open — a hit inside a collapsed one would be invisible. */
  searching: boolean;
  onSelect: (provider: LLMProvider, model: string) => void;
  loadingLabel: string;
};

const STORAGE_KEY = "model-groups-collapsed";

/**
 * naru: the star on a model row. Clicking it must not pick the model, so the
 * click stops here before cmdk's item sees it.
 */
function FavoriteStar({ provider, model, starred, label }: {
  provider: LLMProvider;
  model: string;
  starred: boolean;
  label: string;
}) {
  return (
    <button
      type="button"
      data-naru="model-favorite-star"
      aria-pressed={starred}
      aria-label={label}
      title={label}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        toggleFavoriteModel(provider, model);
      }}
      className={cn(
        "flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-background/80 focus:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        starred
          ? "text-amber-500"
          : "text-muted-foreground/50 opacity-0 hover:text-foreground group-hover/model:opacity-100 group-data-[selected=true]/model:opacity-100 focus-visible:opacity-100",
      )}
    >
      <Star className="h-3.5 w-3.5" fill={starred ? "currentColor" : "none"} aria-hidden />
    </button>
  );
}

function readCollapsed(): string[] {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    const parsed = stored ? JSON.parse(stored) : [];
    return Array.isArray(parsed) ? parsed.filter((key) => typeof key === "string") : [];
  } catch {
    return [];
  }
}

export default function ModelGroupList({
  groups,
  provider,
  currentModel,
  loading,
  searching,
  onSelect,
  loadingLabel,
}: ModelGroupListProps) {
  const { t } = useTranslation("chat");
  const favorites = useFavoriteModels();
  const [collapsedKeys, setCollapsedKeys] = useState<string[]>(readCollapsed);
  const collapsed = useMemo(() => new Set(collapsedKeys), [collapsedKeys]);

  const toggle = useCallback((key: string) => {
    setCollapsedKeys((previous) => (previous.includes(key)
      ? previous.filter((entry) => entry !== key)
      : [...previous, key]));
  }, []);

  // Persisted from an effect, not from the updater: React may run an updater
  // more than once or throw its result away, and only committed state should
  // reach storage.
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(collapsedKeys));
    } catch {
      // A closed branch is a convenience; not being able to remember it is no reason to fail.
    }
  }, [collapsedKeys]);

  // naru: "자주 찾는 모델" — the starred models of every provider, in the
  // order the picker lists providers. Hidden while searching: the hits below
  // already include them, and listing a model twice reads as two models.
  const favoriteRows = useMemo(
    () => groups.flatMap((group) => (favorites[group.provider] ?? []).flatMap((value) => {
      const model = group.models.find((option) => option.value === value);
      return model ? [{ group, model }] : [];
    })),
    [favorites, groups],
  );
  // Make the account's available speeds discoverable before committing to a model.
  const speedNames = (model: ProviderModelOption) => model.codexSpeed?.values
    .filter((speed) => speed !== 'default')
    .map((speed) => t(`composer.speed.${speed}`))
    .join(' · ') ?? '';
  const speedHint = (model: ProviderModelOption) => {
    const names = speedNames(model);
    return names ? <span className="shrink-0 text-[11px] text-muted-foreground">{names}</span> : null;
  };
  const addLabel = t("providerSelection.favoriteAdd", { defaultValue: "Add to favorites" });
  const removeLabel = t("providerSelection.favoriteRemove", { defaultValue: "Remove from favorites" });

  return (
    <>
      {!searching && (
        <CommandGroup
          data-naru="model-favorites"
          className="[&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider"
          heading={
            <span className="flex w-full items-center gap-1.5">
              <Star className="h-3 w-3 shrink-0 text-amber-500" fill="currentColor" aria-hidden />
              {t("providerSelection.favorites", { defaultValue: "Favorites" })}
            </span>
          }
        >
          {favoriteRows.length === 0 ? (
            /* cmdk drops a group with no items, so the hint is an (inert) item. */
            <CommandItem
              value="favorites-hint"
              disabled
              className="ml-4 border-l border-border/40 pl-4 text-[11px] text-muted-foreground data-[disabled=true]:opacity-100"
            >
              {t("providerSelection.favoritesHint", {
                defaultValue: "Star a model below to keep it here.",
              })}
            </CommandItem>
          ) : favoriteRows.map(({ group, model }) => {
            const isSelected = provider === group.provider && currentModel === model.value;
            return (
              <CommandItem
                key={`favorite-${group.key}-${model.value}`}
                value={`favorite ${group.key} ${model.value}`}
                onSelect={() => onSelect(group.provider, model.value)}
                className="group/model ml-4 border-l border-border/40 pl-4"
              >
                <LLMProviderLogo provider={group.provider} className="h-3.5 w-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{model.label}</span>
                {speedHint(model)}
                {isSelected && <Check className="h-4 w-4 shrink-0 text-primary" />}
                <FavoriteStar provider={group.provider} model={model.value} starred label={removeLabel} />
              </CommandItem>
            );
          })}
        </CommandGroup>
      )}

      {groups.map((group, index) => {
        const isCollapsed = collapsed.has(group.key) && !searching;

        return (
          <CommandGroup
            key={group.key}
            className={
              index > 0 || !searching
                ? "border-t border-border/40 [&_[cmdk-group-heading]]:mt-1 [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider"
                : "[&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider"
            }
            heading={
              <button
                type="button"
                onClick={() => toggle(group.key)}
                className="flex w-full items-center gap-1.5 text-left hover:text-foreground"
                aria-expanded={!isCollapsed}
              >
                {isCollapsed ? (
                  <ChevronRight className="h-3 w-3 shrink-0" />
                ) : (
                  <ChevronDown className="h-3 w-3 shrink-0" />
                )}
                <LLMProviderLogo provider={group.provider} className="h-3.5 w-3.5 shrink-0" />
                {group.name}
                <span className="ml-auto text-[10px] font-normal normal-case tracking-normal text-muted-foreground">
                  {group.models.length}
                </span>
              </button>
            }
          >
            {group.models.length === 0 && loading ? (
              <CommandItem disabled className="ml-4 border-l border-border/40 pl-4 text-muted-foreground">
                {loadingLabel}
              </CommandItem>
            ) : null}

            {/*
              A collapsed branch still needs one item: cmdk hides a group whose
              items are all gone, and a vanished heading cannot be clicked open
              again. This row doubles as that click target.
            */}
            {isCollapsed && group.models.length > 0 ? (
              <CommandItem
                value={`${group.name} show`}
                onSelect={() => toggle(group.key)}
                className="ml-4 border-l border-border/40 pl-4 text-[11px] text-muted-foreground"
              >
                {group.models.length} hidden — click to show
              </CommandItem>
            ) : null}

            {!isCollapsed && group.models.map((model) => {
              const isSelected = provider === group.provider && currentModel === model.value;
              const starred = isFavoriteModel(favorites, group.provider, model.value);

              return (
                <CommandItem
                  key={`${group.key}-${model.value}`}
                  value={`${group.name} ${model.label} ${model.description || ""} ${speedNames(model)}`}
                  onSelect={() => onSelect(group.provider, model.value)}
                  className="group/model ml-4 border-l border-border/40 pl-4"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="truncate">{model.label}</span>
                      {model.isCustom && (
                        <Badge className="h-4 shrink-0 rounded-full px-1.5 text-[8px]">Custom</Badge>
                      )}
                    </div>
                    {model.label !== model.value && (
                      <div className="truncate font-mono text-[10px] text-muted-foreground">
                        {model.value}
                      </div>
                    )}
                  </div>
                  {speedHint(model)}
                  {isSelected && <Check className="ml-auto h-4 w-4 shrink-0 text-primary" />}
                  <FavoriteStar
                    provider={group.provider}
                    model={model.value}
                    starred={starred}
                    label={starred ? removeLabel : addLabel}
                  />
                </CommandItem>
              );
            })}
          </CommandGroup>
        );
      })}
    </>
  );
}
