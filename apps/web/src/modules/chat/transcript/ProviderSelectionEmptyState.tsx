import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Folder as FolderIcon, GitBranch, Plus, Sparkles, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import type {
  Project,
  ProjectSession,
  LLMProvider,
  ProviderModelActions,
  ProviderModelsDefinition,
} from "@/shared/types";
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogTitle,
  Command,
  CommandInput,
  CommandList,
  CommandEmpty,
  Button,
  LLMProviderLogo,
} from "@/shared/ui";
import { useThemeWords } from "@/shared/context/UiStyleContext";
import ModelGroupList, { type ModelGroup } from "@/modules/chat/composer/ModelGroupList";
import ModelLibraryPanel from "@/modules/chat/modals/ModelLibraryPanel";
import { useWorkspaceCommands } from '@/shared/context/WorkspaceCommandsContext';
import { writeSelectedProvider } from '@/shared/selectedProvider';
import { useUiPreferenceOr } from '@/shared/context/UiPreferencesContext';
import {
  canStartInWorktree,
  isBranchSafeWorktreeName,
  setStartInWorktree,
  setStartInWorktreeName,
  useStartInWorktree,
  useStartInWorktreeExplicit,
  useStartInWorktreeName,
} from '@/shared/startInWorktree';

const PROVIDER_META: { id: LLMProvider; name: string }[] = [
  { id: "claude", name: "Anthropic" },
  { id: "codex", name: "OpenAI" },
  { id: "cursor", name: "Cursor" },
  { id: "opencode", name: "OpenCode" },
  { id: "gemini", name: "Google" },
];

const LOCAL = "local";

/** A native select drawn as one of the chips above the new-chat box. */
function ChipSelect({ id, label, icon, value, options, onChange }: {
  id: string;
  label: string;
  icon: React.ReactNode;
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (value: string) => void;
}) {
  return (
    <div className="relative inline-flex h-8 max-w-full items-center rounded-full border border-border bg-card text-[13px] text-foreground transition-colors hover:bg-accent">
      <span className="pointer-events-none absolute left-3 flex items-center text-muted-foreground">{icon}</span>
      <select
        id={id}
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="h-full max-w-56 cursor-pointer appearance-none truncate rounded-full bg-transparent bg-none pl-8 pr-7 [background-image:none] focus:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2.5 h-3.5 w-3.5 text-muted-foreground" aria-hidden />
    </div>
  );
}

// cmdk's default filter is fuzzy (loose character-subsequence scoring), which
// surfaces unrelated models — e.g. searching "chatgpt" also matched "Fable".
// Require every whitespace-separated search token to appear as a literal
// substring instead, so "claude 4.5" still matches "Anthropic Claude Haiku 4.5"
// but "chatgpt" only matches models that actually contain it.
function modelSearchFilter(value: string, search: string): number {
  const haystack = value.toLowerCase();
  const tokens = search.toLowerCase().split(/\s+/).filter(Boolean);
  return tokens.every((token) => haystack.includes(token)) ? 1 : 0;
}

type ProviderSelectionEmptyStateProps = {
  selectedSession: ProjectSession | null;
  currentSessionId: string | null;
  /** naru: the project a new conversation starts in, shown as a chip. */
  selectedProject?: Project | null;
  provider: LLMProvider;
  setProvider: (next: LLMProvider) => void;
  textareaRef: React.RefObject<HTMLTextAreaElement>;
  providerModels: Record<LLMProvider, string>;
  /** Records the pick as this provider's default and persists it. */
  setProviderModel: (provider: LLMProvider, model: string) => void;
  providerModelCatalog: Partial<Record<LLMProvider, ProviderModelsDefinition>>;
  providerModelActions: ProviderModelActions;
  providerModelsLoading: boolean;
  setInput: React.Dispatch<React.SetStateAction<string>>;
};

function getModelConfig(
  p: LLMProvider,
  catalog: Partial<Record<LLMProvider, ProviderModelsDefinition>>,
): ProviderModelsDefinition {
  const entry = catalog[p];
  return entry ?? { OPTIONS: [], DEFAULT: "" };
}

function getProviderDisplayName(p: LLMProvider) {
  if (p === "claude") return "Claude";
  if (p === "cursor") return "Cursor";
  if (p === "codex") return "Codex";
  if (p === "opencode") return "OpenCode";
  if (p === "gemini") return "Gemini";
  return "Claude";
}

/**
 * Rendered by chat's ChatMessagesPane when a session has no messages yet, so
 * the user can pick a provider, model and permission mode before their first turn.
 */
export default function ProviderSelectionEmptyState({
  selectedSession,
  currentSessionId,
  selectedProject = null,
  provider,
  setProvider,
  textareaRef,
  providerModels,
  setProviderModel,
  providerModelCatalog,
  providerModelActions,
  providerModelsLoading,
  setInput,
}: ProviderSelectionEmptyStateProps) {
  const { t } = useTranslation("chat");
  // The look's words (docs/specs/theming.md §2.4).
  const words = useThemeWords();
  // naru: the next conversation may start in a git worktree of its own.
  const defaultStartInWorktree = useUiPreferenceOr('defaultStartInWorktree', false);
  const startsInWorktree = useStartInWorktree(defaultStartInWorktree);
  const explicitWorktreeOpen = useStartInWorktreeExplicit();
  const worktreeName = useStartInWorktreeName();
  const offersWorktree = canStartInWorktree(selectedProject, provider);
  const showInstallProjectStarter = Boolean(
    selectedProject?.isInstallProject
    && (selectedProject.sessionMeta?.total ?? selectedProject.sessions?.length ?? 0) === 0,
  );
  const worktreeNameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (offersWorktree && startsInWorktree && explicitWorktreeOpen) {
      worktreeNameInputRef.current?.focus();
    }
  }, [explicitWorktreeOpen, offersWorktree, startsInWorktree]);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [modelLibraryOpen, setModelLibraryOpen] = useState(false);

  const [modelSearch, setModelSearch] = useState("");

  /**
   * Opens and closes the picker, clearing the search on the way out.
   *
   * The search box is controlled, so a query left behind comes back with the
   * dialog - and brings every branch open with it, since searching expands
   * them. Reopening would undo the collapsing this picker is built around.
   */
  const setPickerOpen = useCallback((open: boolean) => {
    setDialogOpen(open);
    if (!open) {
      setModelSearch("");
    }
  }, []);

  /** One collapsible branch per provider, in the order the picker lists them. */
  const visibleProviderGroups = useMemo<ModelGroup[]>(
    () => PROVIDER_META.map((meta) => ({
      key: meta.id,
      provider: meta.id,
      name: meta.name,
      models: providerModelCatalog[meta.id]?.OPTIONS ?? [],
    })),
    [providerModelCatalog],
  );

  /**
   * Names of the branches whose built-in models are hidden ("Use only my
   * models" on, with a custom model to show instead). The subtitle names them
   * rather than promising built-in models there.
   */
  const customOnlyGroupNames = useMemo(
    () => PROVIDER_META
      .filter((meta) => {
        const catalog = providerModelCatalog[meta.id];
        return catalog?.CUSTOM_MODELS_ONLY === true && catalog.OPTIONS.some((option) => option.isCustom);
      })
      .map((meta) => meta.name),
    [providerModelCatalog],
  );

  const workspace = useWorkspaceCommands();
  const computerOptions = useMemo(() => {
    const seen = new Map<string, string>([[LOCAL, t("providerSelection.thisComputer", { defaultValue: "This computer" })]]);
    workspace?.projects.forEach((project) => {
      if (project.computerId) seen.set(project.computerId, project.computerName ?? project.computerId);
    });
    return [...seen].map(([value, label]) => ({ value, label }));
  }, [workspace?.projects, t]);

  const currentModel = providerModels[provider];

  const currentModelLabel = useMemo(() => {
    const config = getModelConfig(provider, providerModelCatalog);
    const found = config.OPTIONS.find(
      (o: { value: string; label: string }) => o.value === currentModel,
    );
    return found?.label || currentModel;
  }, [provider, currentModel, providerModelCatalog]);

  const handleModelSelect = useCallback(
    (providerId: LLMProvider, modelValue: string) => {
      setProvider(providerId);
      writeSelectedProvider(providerId);
      setProviderModel(providerId, modelValue);
      setPickerOpen(false);
      setTimeout(() => textareaRef.current?.focus(), 100);
    },
    [setProvider, setProviderModel, setPickerOpen, textareaRef],
  );

  const openModelLibrary = () => {
    setPickerOpen(false);
    setModelLibraryOpen(true);
  };

  const closeModelLibrary = () => {
    setModelLibraryOpen(false);
    setPickerOpen(true);
  };

  if (!selectedSession && !currentSessionId) {
    return (
      <div className="w-full pb-3" data-naru="new-chat-start">
        <div className="w-full">
          <h2 className="mb-3 font-heading text-xl font-semibold tracking-tight text-foreground">
            {words.word("chatEmptyTitle") ?? (words.voice === "sumuk" ? t("providerSelection.sumukTitle", { defaultValue: "What shall we set afloat?" }) : t("providerSelection.title"))}
          </h2>

          <div className="flex flex-wrap items-center gap-2">
          {workspace && selectedProject && (
            <>
              <ChipSelect
                id="new-chat-project"
                label={t("providerSelection.project", { defaultValue: "Project" })}
                icon={<FolderIcon className="h-3.5 w-3.5" aria-hidden />}
                value={selectedProject.projectId}
                onChange={(projectId) => {
                  const next = workspace.projects.find((project) => project.projectId === projectId);
                  if (next) workspace.startNewChat(next);
                }}
                options={workspace.projects
                  .filter((project) => (project.computerId ?? LOCAL) === (selectedProject.computerId ?? LOCAL))
                  .map((project) => ({ value: project.projectId, label: project.displayName }))}
              />
              {offersWorktree && !startsInWorktree && (
                <button
                  type="button"
                  data-naru="new-chat-worktree"
                  onClick={() => setStartInWorktree(true, { explicit: true })}
                  className="inline-flex h-8 max-w-full items-center gap-1.5 rounded-full border border-border bg-card px-3 text-[13px] text-foreground transition-colors hover:bg-accent focus:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <GitBranch className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="truncate">
                    {t("worktree.startNew", { defaultValue: "Work in a new worktree" })}
                  </span>
                </button>
              )}
              {offersWorktree && startsInWorktree && (
                <div
                  data-naru="new-chat-worktree-on"
                  className="inline-flex h-8 max-w-full items-center gap-1.5 rounded-full border border-primary bg-primary/10 pl-3 pr-1 text-[13px] text-foreground"
                >
                  <GitBranch className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
                  <label htmlFor="new-chat-worktree-name" className="shrink-0">
                    {t("worktree.newLabel", { defaultValue: "New worktree" })}
                  </label>
                  <input
                    ref={worktreeNameInputRef}
                    id="new-chat-worktree-name"
                    data-naru="new-chat-worktree-name"
                    type="text"
                    value={worktreeName}
                    maxLength={60}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={t("worktree.namePlaceholder", { defaultValue: "Name (blank = automatic)" })}
                    onChange={(event) => setStartInWorktreeName(event.target.value)}
                    onKeyDown={(event) => {
                      // The name is one field on the way to the request, not a form of its own.
                      if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                        event.preventDefault();
                        textareaRef.current?.focus();
                      } else if (event.key === 'Escape') {
                        event.stopPropagation();
                        setStartInWorktree(false);
                      }
                    }}
                    className="h-6 w-44 min-w-0 rounded-full border border-border bg-background px-2.5 text-[13px] text-foreground placeholder:text-muted-foreground focus:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  />
                  <button
                    type="button"
                    data-naru="new-chat-worktree-off"
                    aria-label={t("worktree.cancel", { defaultValue: "Start without a worktree" })}
                    title={t("worktree.cancel", { defaultValue: "Start without a worktree" })}
                    onClick={() => setStartInWorktree(false)}
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground focus:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden />
                  </button>
                </div>
              )}
              <ChipSelect
                id="new-chat-computer"
                label={t("providerSelection.computer", { defaultValue: "Computer" })}
                icon={<span className="h-2 w-2 rounded-full bg-green-500" aria-hidden />}
                value={selectedProject.computerId ?? LOCAL}
                onChange={(computer) => {
                  const next = workspace.projects.find((project) => (project.computerId ?? LOCAL) === computer);
                  if (next) workspace.startNewChat(next);
                }}
                options={computerOptions}
              />
            </>
          )}
          <Dialog open={dialogOpen} onOpenChange={setPickerOpen}>
            <DialogTrigger asChild>
              <button
                type="button"
                data-naru="new-chat-model"
                className="inline-flex h-8 max-w-full items-center gap-1.5 rounded-full border border-border bg-card px-3 text-[13px] text-foreground transition-colors hover:bg-accent"
              >
                <LLMProviderLogo provider={provider} className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{getProviderDisplayName(provider)} · {currentModelLabel}</span>
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
              </button>
            </DialogTrigger>

            <DialogContent className="max-w-md overflow-hidden p-0">
              <DialogTitle>Model Selector</DialogTitle>
              <div className="flex items-center justify-between gap-3 border-b border-border/60 bg-muted/20 px-4 py-3">
                <div>
                  <p className="text-sm font-semibold text-foreground">
                    {t("providerSelection.chooseModel", {
                      defaultValue: "Choose a model",
                    })}
                  </p>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {customOnlyGroupNames.length > 0
                      ? t("providerSelection.chooseModelDescriptionCustomOnly", {
                        providers: customOnlyGroupNames,
                      })
                      : t("providerSelection.chooseModelDescription", {
                        defaultValue: "Built-in and custom models in one list",
                      })}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={openModelLibrary}
                  className="h-8 shrink-0 rounded-lg px-2.5 text-xs"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t("providerSelection.addModel", { defaultValue: "Add model" })}
                </Button>
              </div>
              <Command filter={modelSearchFilter}>
                <CommandInput
                  value={modelSearch}
                  onValueChange={setModelSearch}
                  placeholder={t("providerSelection.searchModels", {
                    defaultValue: "Search models...",
                  })}
                />
                <CommandList className="max-h-[350px]">
                  <CommandEmpty>
                    {t("providerSelection.noModelsFound", {
                      defaultValue: "No models found.",
                    })}
                  </CommandEmpty>
                  <ModelGroupList
                    groups={visibleProviderGroups}
                    provider={provider}
                    currentModel={currentModel}
                    loading={providerModelsLoading}
                    searching={modelSearch.trim().length > 0}
                    onSelect={handleModelSelect}
                    loadingLabel={t("providerSelection.loadingModels", {
                      defaultValue: "Loading models…",
                    })}
                  />
                </CommandList>
              </Command>
            </DialogContent>
          </Dialog>

          <Dialog
            open={modelLibraryOpen}
            onOpenChange={(open) => {
              if (open) {
                setModelLibraryOpen(true);
              } else {
                closeModelLibrary();
              }
            }}
          >
            <DialogContent className="flex h-[min(90dvh,46rem)] w-[calc(100vw-1rem)] max-w-4xl flex-col overflow-hidden rounded-3xl p-4 sm:p-5">
              <DialogTitle>
                {t("providerSelection.manageModels", {
                  defaultValue: "Manage models",
                })}
              </DialogTitle>
              <ModelLibraryPanel
                initialProvider={provider}
                providerModelCatalog={providerModelCatalog}
                actions={providerModelActions}
                onDone={closeModelLibrary}
              />
            </DialogContent>
          </Dialog>

          </div>

          {offersWorktree && startsInWorktree && (
            <p className="mt-2 text-xs text-muted-foreground" data-naru="new-chat-worktree-hint">
              {t("worktree.switchHint", {
                defaultValue: "Files stay apart from other work. Merge into the original when it is done.",
              })}{' '}
              {/* Which name the branch gets, said before it is made. */}
              {!worktreeName.trim()
                ? t("worktree.nameHintAuto", { defaultValue: "Left blank, it is named after the conversation." })
                : isBranchSafeWorktreeName(worktreeName)
                  ? t("worktree.nameHintBranch", { defaultValue: "The branch gets this name too." })
                  : t("worktree.nameHintDisplayOnly", {
                    defaultValue: "It is shown under this name; the branch is named automatically (letters and digits only would name the branch too).",
                  })}
            </p>
          )}

          {showInstallProjectStarter && (
            <div
              data-naru="install-project-starter"
              className="mt-4 rounded-xl border border-border/70 bg-card/75 px-3.5 py-3 text-left"
            >
              <div className="flex items-start gap-2">
                <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {t("providerSelection.installProjectStarter.description", {
                    defaultValue: "This is the naru folder installed on this computer. Explore its files or ask your AI to tweak naru right here.",
                  })}
                </p>
              </div>
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {(['explore', 'customize', 'doctor'] as const).map((key) => {
                  const prompt = t(`providerSelection.installProjectStarter.prompts.${key}`);
                  return (
                    <button
                      key={key}
                      type="button"
                      data-naru={`install-project-starter-${key}`}
                      onClick={() => {
                        setInput(prompt);
                        setTimeout(() => textareaRef.current?.focus(), 0);
                      }}
                      className="rounded-full border border-border bg-background/80 px-3 py-1 text-xs text-foreground transition-colors hover:bg-accent"
                    >
                      {prompt}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (selectedSession) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="max-w-[34.25rem] px-6 text-center">
          <p className="mb-1.5 text-lg font-semibold text-foreground">
            {t("session.continue.title")}
          </p>
          <p className="text-sm leading-relaxed text-muted-foreground">
            {t("session.continue.description")}
          </p>
        </div>
      </div>
    );
  }

  return null;
}
