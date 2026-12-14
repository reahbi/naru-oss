import * as React from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { defaultFilter } from 'cmdk';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  ChevronRight,
  FileText,
  GitCommit,
  GitMerge,
  Folder,
  Loader2,
  MessageSquare,
  MessageSquarePlus,
  Mic,
  RefreshCw,
  Send,
  Settings,
  Square,
  SunMoon,
  X,
} from 'lucide-react';

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  Dialog,
  DialogContent,
  DialogTitle,
} from '@/shared/ui';
import { useTheme } from '@/shared/context/ThemeContext';
import { useUiPreferenceOr } from '@/shared/context/UiPreferencesContext';
import { usePaletteOps } from '@/modules/command-palette/context/PaletteOpsContext';
import { SETTINGS_MAIN_TABS } from '@/shared/constants';
import { useShortcut, useShortcutLabel } from '@/shared/shortcuts';
import { useVoiceAvailable } from '@/modules/chat/hooks/useVoiceAvailable';
import { useVoiceInput } from '@/modules/chat/hooks/useVoiceInput';
import { useVoiceRecordingKeys } from '@/modules/chat/hooks/useVoiceRecordingKeys';
import VoiceRecordingBar from '@/modules/chat/composer/VoiceRecordingBar';
import type { AppTab, Project } from '@/shared/types';
import { useSessionsSource } from '@/modules/command-palette/hooks/useSessionsSource';
import { useFilesSource } from '@/modules/command-palette/hooks/useFilesSource';
import { useCommitsSource } from '@/modules/command-palette/hooks/useCommitsSource';
import { useSessionMessageSearch } from '@/modules/command-palette/hooks/useSessionMessageSearch';
import { useBranchesSource } from '@/modules/command-palette/hooks/useBranchesSource';
import { useRecentSessionsSource } from '@/modules/command-palette/hooks/useRecentSessionsSource';
import { useGitActions } from '@/modules/command-palette/hooks/useGitActions';
import ComputerChip from '@/modules/hub/ComputerChip';
import { QUICK_ASK_EVENT, setPendingQuickAsk } from '@/modules/command-palette/quickAsk';
import {
  hasActiveChatSnapshotReceiver,
  setPendingWindowSnapshot,
  takePendingWindowSnapshot,
  WINDOW_SNAPSHOT_EVENT,
  type WindowSnapshotPayload,
} from '@/modules/command-palette/windowSnapshot';
import { resolveQuickAskProject, useQuickAskProjectId } from '@/shared/quickAskTarget';

type Page = 'actions' | 'files' | 'sessions' | 'commits' | 'branches';

// cmdk values of the quick-ask rows: always kept while typing, the configured
// project first and the open project right under it.
const QUICK_SEND_VALUE = 'naru-quick-send';
const QUICK_SEND_OPEN_VALUE = 'naru-quick-send-open';

/** What the desktop app sends with Alt+Space or Alt+Shift+Space (electron/naru/main.js). */
type QuickAskRequest = { toggle?: boolean; voice?: boolean; toggleVoice?: boolean; at?: number };
type WindowWithQuickAsk = Window & { __naruQuickAsk?: QuickAskRequest };
// A request older than this was for a page load the user has given up on.
const QUICK_ASK_PENDING_MS = 20_000;

function quickAskFilter(value: string, search: string, keywords?: string[]) {
  if (value === QUICK_SEND_VALUE) return 1;
  if (value === QUICK_SEND_OPEN_VALUE) return 0.999;
  return defaultFilter(value, search, keywords);
}

function projectActivity(project: Project): number {
  let latest = 0;
  for (const session of project.sessions ?? []) {
    const at = Date.parse(session.lastActivity || session.updated_at || session.created_at || session.createdAt || '');
    if (Number.isFinite(at) && at > latest) latest = at;
  }
  return latest;
}

/** naru: where a quick-ask goes — the project set in Settings (default "search"), else the open project, else the one used last on this computer. */
function quickAskProject(selected: Project | null, projects: Project[], storedProjectId: string | null): Project | null {
  const configured = resolveQuickAskProject(projects, storedProjectId);
  if (configured) return configured;
  if (selected) return selected;
  const local = projects.filter((project) => !project.computerId);
  const pool = local.length > 0 ? local : projects;
  let best: Project | null = null;
  for (const project of pool) {
    if (!best || projectActivity(project) > projectActivity(best)) best = project;
  }
  return best;
}

type CommandPaletteProps = {
  selectedProject: Project | null;
  onStartNewChat: (project: Project) => void;
  onOpenSettings: (tab?: string) => void;
  onShowTab?: (tab: AppTab) => void;
  /** naru (M3): every project on this computer and how to open one. */
  projects?: Project[];
  onSelectProject?: (project: Project) => void;
};

const NAV_TABS: Array<{ id: AppTab; labelKey: string; keywords: string }> = [
  { id: 'chat', labelKey: 'commandPalette.navChat', keywords: 'chat messages conversation' },
  { id: 'files', labelKey: 'commandPalette.navFiles', keywords: 'files file tree explorer' },
  { id: 'shell', labelKey: 'commandPalette.navShell', keywords: 'shell terminal console' },
  { id: 'git', labelKey: 'commandPalette.navGit', keywords: 'git diff branches' },
  { id: 'tasks', labelKey: 'commandPalette.navTasks', keywords: 'tasks taskmaster' },
];

/** Rendered by the project-workspace module to search projects, sessions, files, branches and commits and run their actions. */
function CommandPalette({
  selectedProject,
  onStartNewChat,
  onOpenSettings,
  onShowTab,
  projects = [],
  onSelectProject,
}: CommandPaletteProps) {
  const { t } = useTranslation();
  const [open, setOpen] = React.useState(false);
  // naru: opened by the desktop app's Alt+Space — typing then Enter sends to a new chat.
  const [quick, setQuick] = React.useState(false);
  const [quickAskProjectId] = useQuickAskProjectId();
  const [search, setSearch] = React.useState('');
  const [pages, setPages] = React.useState<Page[]>([]);
  const { toggleDarkMode } = useTheme();
  const navigate = useNavigate();
  const ops = usePaletteOps();

  const page = pages.at(-1);
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const searchRef = React.useRef(search);
  searchRef.current = search;

  // naru: Cmd/Ctrl+K by default; the key comes from the shortcut table (Settings > Shortcuts).
  useShortcut('commandPalette', () => {
    setQuick(false);
    setOpen((prev) => !prev);
  });

  const voiceEnabled = useUiPreferenceOr('voiceEnabled', true);
  const voiceAvailable = useVoiceAvailable();
  const voiceShortcutLabel = useShortcutLabel('voiceInput');
  const [voiceError, setVoiceError] = React.useState<string | null>(null);
  const voiceErrorTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const showVoiceError = React.useCallback((msg: string) => {
    setVoiceError(msg);
    if (voiceErrorTimer.current) clearTimeout(voiceErrorTimer.current);
    voiceErrorTimer.current = setTimeout(() => setVoiceError(null), 4000);
  }, []);
  React.useEffect(() => () => {
    if (voiceErrorTimer.current) clearTimeout(voiceErrorTimer.current);
  }, []);

  const quickProject = quick ? quickAskProject(selectedProject, projects, quickAskProjectId) : null;
  const quickProjectRef = React.useRef<Project | null>(quickProject);
  quickProjectRef.current = quickProject;
  const sendQuickAskRef = React.useRef<(target: Project | null, textOverride?: string) => void>(() => undefined);

  const handlePaletteVoiceTranscript = React.useCallback((text: string, send?: boolean) => {
    const base = searchRef.current.trim();
    const next = base ? `${base} ${text}` : text;
    if (send && quickRef.current && quickProjectRef.current) {
      sendQuickAskRef.current(quickProjectRef.current, next);
      return;
    }
    setSearch(next);
    window.setTimeout(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }, 0);
  }, []);

  const {
    state: voiceState,
    elapsedSec: voiceElapsedSec,
    start: voiceStart,
    toggle: voiceToggle,
    stop: voiceStop,
    cancel: voiceCancel,
  } = useVoiceInput(handlePaletteVoiceTranscript, showVoiceError);

  const voiceStateRef = React.useRef(voiceState);
  voiceStateRef.current = voiceState;
  const voiceAvailableRef = React.useRef(voiceAvailable);
  voiceAvailableRef.current = voiceAvailable;
  const voiceEnabledRef = React.useRef(voiceEnabled);
  voiceEnabledRef.current = voiceEnabled;
  const pendingVoiceStartRef = React.useRef(false);

  const triggerPaletteVoice = React.useCallback((mode: 'toggle' | 'start' = 'toggle') => {
    if (!voiceAvailableRef.current) {
      showVoiceError(
        voiceEnabledRef.current
          ? t('voice.unavailableBackend', { ns: 'chat', defaultValue: 'Voice server is not connected. Check Settings › Voice.' })
          : t('voice.disabledInSettings', { ns: 'chat', defaultValue: 'Turn on Voice in Settings › Voice.' }),
      );
      return;
    }
    if (mode === 'start') {
      void voiceStart();
      return;
    }
    voiceToggle();
  }, [showVoiceError, t, voiceStart, voiceToggle]);

  // While the palette is open, Alt+M / ⌥M dictates into the palette instead of the chat behind it.
  useShortcut('voiceInput', () => {
    triggerPaletteVoice('toggle');
  }, open);

  useVoiceRecordingKeys({
    recording: open && voiceState === 'recording',
    onConfirmSend: () => voiceStop({ send: Boolean(quick && quickProject) }),
    onCancel: voiceCancel,
  });

  const quickRef = React.useRef(false);
  React.useEffect(() => {
    quickRef.current = open && quick;
  }, [open, quick]);
  React.useEffect(() => {
    // A second Alt+Space while naru is in front and the quick box is up closes it;
    // from another app (`toggle: false`) it always opens. Alt+Shift+Space opens in
    // quick-ask mode and starts recording right away (or stops & inserts if already recording).
    const handleQuickAsk = (event: Event) => {
      const detail = (event as CustomEvent<QuickAskRequest | null>).detail;
      const pending = (window as WindowWithQuickAsk).__naruQuickAsk;
      if (pending && pending === detail) (window as WindowWithQuickAsk).__naruQuickAsk = undefined;
      if (detail?.voice) {
        if (quickRef.current && voiceStateRef.current === 'recording' && detail.toggleVoice !== false) {
          voiceStop({ send: false });
          return;
        }
        setPages([]);
        setQuick(true);
        setOpen(true);
        pendingVoiceStartRef.current = true;
        if (quickRef.current) {
          pendingVoiceStartRef.current = false;
          triggerPaletteVoice('start');
        }
        return;
      }
      const toggle = detail?.toggle !== false;
      if (toggle && quickRef.current) {
        setOpen(false);
        return;
      }
      setSearch('');
      setPages([]);
      setQuick(true);
      setOpen(true);
    };
    window.addEventListener(QUICK_ASK_EVENT, handleQuickAsk);
    // The desktop app may have asked before this page (or its projects) had
    // loaded: it leaves the request on the window, picked up here once.
    const pending = (window as WindowWithQuickAsk).__naruQuickAsk;
    if (pending && Date.now() - (pending.at ?? 0) < QUICK_ASK_PENDING_MS) {
      handleQuickAsk(new CustomEvent(QUICK_ASK_EVENT, { detail: { ...pending, toggle: false } }));
      (window as WindowWithQuickAsk).__naruQuickAsk = undefined;
    }
    return () => window.removeEventListener(QUICK_ASK_EVENT, handleQuickAsk);
  }, [triggerPaletteVoice, voiceStop]);

  // naru (T1 SnapShots): if a window capture arrives while no chat view is open
  // (e.g. Flow/Home), route to the most recent local project (or quick-ask project)
  // in a new chat so ChatInterface attaches the image on mount.
  React.useEffect(() => {
    const routeSnapshot = (payload: WindowSnapshotPayload | null | undefined) => {
      if (!payload || hasActiveChatSnapshotReceiver()) return;
      const fallback = selectedProject
        || (() => {
          const local = projects.filter((p) => !p.computerId);
          const pool = local.length > 0 ? local : projects;
          let latest: Project | null = null;
          for (const p of pool) {
            if (!latest || projectActivity(p) > projectActivity(latest)) latest = p;
          }
          return latest;
        })()
        || quickProject;
      if (!fallback) return;
      setPendingWindowSnapshot(payload);
      onStartNewChat(fallback);
    };
    const handleSnapshot = (event: Event) => {
      routeSnapshot((event as CustomEvent<WindowSnapshotPayload | null>).detail);
    };
    window.addEventListener(WINDOW_SNAPSHOT_EVENT, handleSnapshot);
    if (!hasActiveChatSnapshotReceiver()) {
      const pending = takePendingWindowSnapshot();
      if (pending) routeSnapshot(pending);
    }
    return () => window.removeEventListener(WINDOW_SNAPSHOT_EVENT, handleSnapshot);
  }, [selectedProject, projects, quickProject, onStartNewChat]);

  React.useEffect(() => {
    if (!open || !pendingVoiceStartRef.current) return;
    pendingVoiceStartRef.current = false;
    triggerPaletteVoice('start');
  }, [open, triggerPaletteVoice]);

  // Reset once the box closes (not on mount: a pending quick ask may have just opened it).
  const wasOpenRef = React.useRef(false);
  React.useEffect(() => {
    if (wasOpenRef.current && !open) {
      pendingVoiceStartRef.current = false;
      voiceCancel();
      setVoiceError(null);
      setSearch('');
      setPages([]);
      setQuick(false);
    }
    wasOpenRef.current = open;
  }, [open, voiceCancel]);

  const projectId = selectedProject?.projectId;

  const showActions = !page || page === 'actions';
  const showSessions = !page || page === 'sessions';
  const showFiles = !page || page === 'files';
  const showCommits = !page || page === 'commits';
  const showBranches = !page || page === 'branches' || page === 'actions';

  const sessions = useSessionsSource(projectId, open && showSessions);
  // naru (M3): any project or recent session on this computer within three keys.
  const recentSessions = useRecentSessionsSource(open && !page);
  const messageMatches = useSessionMessageSearch(projectId, search, open && showSessions);
  const files = useFilesSource(projectId, open && showFiles);
  const commits = useCommitsSource(projectId, open && showCommits);
  const branches = useBranchesSource(projectId, open && showBranches);
  const git = useGitActions(projectId);

  const sessionRows = React.useMemo(() => {
    if (!showSessions) return [];
    type Row = { id: string; label: string; provider?: string; snippet?: string };
    const byId = new Map<string, Row>();
    for (const s of sessions) {
      byId.set(s.id, { id: s.id, label: s.label, provider: s.provider });
    }
    for (const m of messageMatches) {
      const existing = byId.get(m.sessionId);
      if (existing) {
        existing.snippet = m.snippet;
      } else {
        byId.set(m.sessionId, {
          id: m.sessionId,
          label: m.label,
          provider: m.provider,
          snippet: m.snippet,
        });
      }
    }
    return Array.from(byId.values());
  }, [sessions, messageMatches, showSessions]);

  const run = React.useCallback((fn: () => void) => {
    setOpen(false);
    fn();
  }, []);

  const pushPage = React.useCallback((next: Page) => {
    setSearch('');
    setPages((prev) => [...prev, next]);
  }, []);

  const popPage = React.useCallback(() => {
    setSearch('');
    setPages((prev) => prev.slice(0, -1));
  }, []);

  const handleKeyDown = React.useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Backspace' && !search && pages.length > 0) {
      e.preventDefault();
      popPage();
    }
  }, [search, pages.length, popPage]);

  const startNewChatDisabled = !selectedProject;
  // The open project, offered right under the configured one when they differ.
  const quickOpenProject = quick && selectedProject && selectedProject.projectId !== quickProject?.projectId
    ? selectedProject
    : null;
  const quickText = search.trim();
  const sendQuickAsk = (target: Project | null, textOverride?: string) => {
    const text = (textOverride ?? quickText).trim();
    if (!target || !text) return;
    setPendingQuickAsk(target.projectId, text);
    run(() => onStartNewChat(target));
  };
  sendQuickAskRef.current = sendQuickAsk;
  const browseLimit = 5;
  const filesShown = page === 'files' ? files : files.slice(0, browseLimit);
  const commitsShown = page === 'commits' ? commits : commits.slice(0, browseLimit);
  const sessionsShown = page === 'sessions' ? sessionRows : sessionRows.slice(0, browseLimit);
  const branchesShown = page === 'branches' ? branches : branches.slice(0, browseLimit);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-w-xl overflow-hidden p-0">
        <DialogTitle>{t('commandPalette.title')}</DialogTitle>
        <Command
          label={t('commandPalette.title')}
          onKeyDown={handleKeyDown}
          filter={quick ? quickAskFilter : undefined}
        >
          {page && (
            <div className="flex items-center gap-2 border-b px-3 py-2">
              <span className="inline-flex items-center gap-1 rounded-md bg-accent px-2 py-0.5 text-xs font-medium text-accent-foreground">
                {t(`commandPalette.pages.${page}`)}
                <button
                  type="button"
                  onClick={popPage}
                  aria-label={t('commandPalette.backToAll')}
                  className="ml-0.5 rounded-sm opacity-70 hover:opacity-100"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
              <span className="text-xs text-muted-foreground">{t('commandPalette.backspaceHint')}</span>
            </div>
          )}
          <CommandInput
            ref={inputRef}
            placeholder={page
              ? t('commandPalette.searchPage', { page: t(`commandPalette.pages.${page}`).toLowerCase() })
              : quick
                ? t('commandPalette.quickAskPlaceholder', { defaultValue: 'Ask in a new chat, or search…' })
                : t('commandPalette.searchAnything')}
            value={search}
            onValueChange={setSearch}
            trailing={voiceAvailable ? (
              <button
                type="button"
                data-naru="palette-voice-button"
                onClick={(e) => {
                  e.preventDefault();
                  triggerPaletteVoice('toggle');
                }}
                title={(() => {
                  const base = voiceState === 'recording'
                    ? t('voice.stopRecording', { ns: 'chat' })
                    : t('voice.input', { ns: 'chat' });
                  return voiceShortcutLabel ? `${base} (${voiceShortcutLabel})` : base;
                })()}
                aria-label={voiceState === 'recording'
                  ? t('voice.stopRecording', { ns: 'chat' })
                  : t('voice.input', { ns: 'chat' })}
                className="ml-2 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                {voiceState === 'recording' ? (
                  <Square className="h-3.5 w-3.5 text-red-500" />
                ) : voiceState === 'transcribing' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Mic className="h-4 w-4" />
                )}
              </button>
            ) : undefined}
          />
          {voiceState !== 'idle' && (
            <VoiceRecordingBar
              state={voiceState}
              elapsedSec={voiceElapsedSec}
              onCancel={voiceCancel}
              shortcutLabel={voiceShortcutLabel}
              canDirectSend={Boolean(quick && quickProject)}
              compact
            />
          )}
          {voiceError && (
            <div
              data-naru="palette-voice-error"
              role="alert"
              className="border-b border-border bg-red-500/10 px-3 py-1.5 text-xs text-red-600 dark:text-red-400"
            >
              {voiceError}
            </div>
          )}
          <CommandList>
            <CommandEmpty>{t('commandPalette.noResults')}</CommandEmpty>
            {quick && !page && quickText && (
              <CommandGroup heading={t('commandPalette.groupQuickAsk', { defaultValue: 'New chat' })}>
                <CommandItem value={QUICK_SEND_VALUE} disabled={!quickProject} onSelect={() => sendQuickAsk(quickProject)}>
                  <Send className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="flex-1 truncate">
                    {quickProject
                      ? t('commandPalette.quickAskSend', { defaultValue: 'Send to a new chat in {{project}}', project: quickProject.displayName })
                      : t('commandPalette.selectProjectFirst')}
                  </span>
                  {quickProject && <ComputerChip name={quickProject.computerName} />}
                  <span className="text-xs text-muted-foreground">Enter</span>
                </CommandItem>
                {quickOpenProject && (
                  <CommandItem value={QUICK_SEND_OPEN_VALUE} onSelect={() => sendQuickAsk(quickOpenProject)}>
                    <Send className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="flex-1 truncate">
                      {t('commandPalette.quickAskSend', { defaultValue: 'Send to a new chat in {{project}}', project: quickOpenProject.displayName })}
                    </span>
                    <ComputerChip name={quickOpenProject.computerName} />
                  </CommandItem>
                )}
              </CommandGroup>
            )}
            {!page && onSelectProject && projects.length > 0 && (
              <CommandGroup heading={t('commandPalette.groupProjects', { defaultValue: 'Projects' })}>
                {projects.map((project) => (
                  <CommandItem
                    key={`project:${project.projectId}`}
                    value={`project ${project.displayName} ${project.fullPath} ${project.section ?? ''} ${project.computerName ?? ''}`}
                    onSelect={() => run(() => onSelectProject(project))}
                  >
                    <Folder className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="flex-1 truncate">{project.displayName}</span>
                    <ComputerChip name={project.computerName} />
                    {project.section && <span className="text-xs text-muted-foreground">{project.section}</span>}
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            {!page && recentSessions.length > 0 && (
              <CommandGroup heading={t('commandPalette.groupRecentSessions', { defaultValue: 'Recent sessions' })}>
                {recentSessions.map((session) => (
                  <CommandItem
                    key={`recent:${session.id}`}
                    value={`recent ${session.label} ${session.projectName} ${session.computerName ?? ''} ${session.id}`}
                    onSelect={() => run(() => navigate(`/session/${session.id}`))}
                  >
                    <MessageSquare className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="flex-1 truncate">{session.label}</span>
                    <ComputerChip name={session.computerName} />
                    <span className="max-w-[40%] truncate text-xs text-muted-foreground">{session.projectName}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}

            {showActions && (
              <CommandGroup heading={t('commandPalette.groupActions')}>
                <CommandItem
                  value={`${t('commandPalette.startNewChat')} new chat`}
                  disabled={startNewChatDisabled}
                  onSelect={() => {
                    if (!selectedProject) return;
                    run(() => onStartNewChat(selectedProject));
                  }}
                >
                  <MessageSquarePlus className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="flex-1">{t('commandPalette.startNewChat')}</span>
                  {startNewChatDisabled && (
                    <span className="text-xs text-muted-foreground">{t('commandPalette.selectProjectFirst')}</span>
                  )}
                </CommandItem>
                <CommandItem value={`${t('commandPalette.openSettings')} settings`} onSelect={() => run(() => onOpenSettings())}>
                  <Settings className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="flex-1">{t('commandPalette.openSettings')}</span>
                </CommandItem>
                <CommandItem value={`${t('commandPalette.toggleTheme')} dark light mode`} onSelect={() => run(toggleDarkMode)}>
                  <SunMoon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="flex-1">{t('commandPalette.toggleTheme')}</span>
                </CommandItem>
              </CommandGroup>
            )}

            {showActions && (
              <CommandGroup heading={t('commandPalette.groupNavigate')}>
                {NAV_TABS.map((tab) => (
                  <CommandItem
                    key={tab.id as string}
                    value={`${t(tab.labelKey)} ${tab.keywords}`}
                    onSelect={() => run(() => onShowTab?.(tab.id))}
                  >
                    <span className="flex-1">{t(tab.labelKey)}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}

            {showActions && projectId && (
              <CommandGroup heading={t('commandPalette.groupGit')}>
                <CommandItem
                  value={`${t('commandPalette.gitFetch')} fetch remote`}
                  onSelect={() => run(() => { void git.fetch(); onShowTab?.('git'); })}
                >
                  <RefreshCw className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="flex-1">{t('commandPalette.gitFetch')}</span>
                </CommandItem>
                <CommandItem
                  value={`${t('commandPalette.gitPull')} pull merge upstream`}
                  onSelect={() => run(() => { void git.pull(); onShowTab?.('git'); })}
                >
                  <ArrowDownToLine className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="flex-1">{t('commandPalette.gitPull')}</span>
                </CommandItem>
                <CommandItem
                  value={`${t('commandPalette.gitPush')} push origin remote`}
                  onSelect={() => run(() => { void git.push(); onShowTab?.('git'); })}
                >
                  <ArrowUpFromLine className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="flex-1">{t('commandPalette.gitPush')}</span>
                </CommandItem>
              </CommandGroup>
            )}

            {showActions && (
              <CommandGroup heading={t('commandPalette.groupSettings')}>
                {SETTINGS_MAIN_TABS.map(({ id, labelKey, keywords, icon: Icon }) => {
                  const label = t(labelKey, { ns: 'settings' });
                  const text = t('commandPalette.settingsItem', { label });
                  return (
                    <CommandItem
                      key={id}
                      // The shown text too, so "설정" finds these in Korean.
                      value={`Settings ${text} ${keywords}`}
                      onSelect={() => run(() => onOpenSettings(id))}
                    >
                      <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                      <span className="flex-1">{text}</span>
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            )}

            {showSessions && projectId && sessionsShown.length > 0 && (
              <CommandGroup heading={t('commandPalette.groupSessions')}>
                {sessionsShown.map((s) => (
                  <CommandItem
                    key={s.id}
                    value={`${s.label} ${s.snippet ?? ''} ${s.id}`.trim()}
                    onSelect={() => run(() => navigate(`/session/${s.id}`))}
                  >
                    <MessageSquare className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate">{s.label}</span>
                      {s.snippet && (
                        <span className="truncate text-xs text-muted-foreground">{s.snippet}</span>
                      )}
                    </div>
                    {s.provider && (
                      <span className="text-xs text-muted-foreground">{s.provider}</span>
                    )}
                  </CommandItem>
                ))}
                {!page && sessionRows.length > browseLimit && (
                  <BrowseAllItem label={t('commandPalette.browseAllSessions', { count: sessionRows.length })} onSelect={() => pushPage('sessions')} />
                )}
              </CommandGroup>
            )}

            {showFiles && projectId && filesShown.length > 0 && (
              <CommandGroup heading={t('commandPalette.groupFiles')}>
                {filesShown.map((f) => (
                  <CommandItem
                    key={f.path}
                    value={f.path}
                    onSelect={() => run(() => ops.openFile(f.path))}
                  >
                    <FileText className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="flex-1 truncate">{f.name}</span>
                    <span className="truncate text-xs text-muted-foreground">{f.path}</span>
                  </CommandItem>
                ))}
                {!page && files.length > browseLimit && (
                  <BrowseAllItem label={t('commandPalette.browseAllFiles', { count: files.length })} onSelect={() => pushPage('files')} />
                )}
              </CommandGroup>
            )}

            {showCommits && projectId && commitsShown.length > 0 && (
              <CommandGroup heading={t('commandPalette.groupCommits')}>
                {commitsShown.map((c) => (
                  <CommandItem
                    key={c.hash}
                    value={`${c.message} ${c.author} ${c.shortHash}`}
                    onSelect={() => run(() => onShowTab?.('git'))}
                  >
                    <GitCommit className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="font-mono text-xs text-muted-foreground">{c.shortHash}</span>
                    <span className="flex-1 truncate">{c.message}</span>
                    <span className="truncate text-xs text-muted-foreground">{c.author}</span>
                  </CommandItem>
                ))}
                {!page && commits.length > browseLimit && (
                  <BrowseAllItem label={t('commandPalette.browseAllCommits', { count: commits.length })} onSelect={() => pushPage('commits')} />
                )}
              </CommandGroup>
            )}

            {showBranches && projectId && branchesShown.length > 0 && (
              <CommandGroup heading={t('commandPalette.groupBranches')}>
                {branchesShown.map((b) => (
                  <CommandItem
                    key={`branch-${b.name}`}
                    value={b.name}
                    onSelect={() => run(() => { void git.checkout(b.name); onShowTab?.('git'); })}
                  >
                    <GitMerge className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="flex-1 truncate">{t('commandPalette.switchTo', { name: b.name })}</span>
                  </CommandItem>
                ))}
                {!page && branches.length > browseLimit && (
                  <BrowseAllItem label={t('commandPalette.browseAllBranches', { count: branches.length })} onSelect={() => pushPage('branches')} />
                )}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}

export default React.memo(CommandPalette);

function BrowseAllItem({ label, onSelect }: { label: string; onSelect: () => void }) {
  return (
    <CommandItem value={label} onSelect={onSelect}>
      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="flex-1 text-muted-foreground">{label}</span>
    </CommandItem>
  );
}
