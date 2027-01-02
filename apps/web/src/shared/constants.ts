import {
  Bell,
  Bot,
  CalendarClock,
  Download,
  GitBranch,
  Info,
  Keyboard,
  MessageSquare,
  Mic,
  Monitor,
  Paintbrush, Palette,
  Puzzle,
  Shield,
  Waves,
} from 'lucide-react';
import type { ComponentType } from 'react';

import type { FileStatusCode, LLMProvider, McpProvider, McpScope, McpTransport, SettingsMainTab, SettingsTabGroup } from '@/shared/types';
import type { UserPreferenceKey } from '@/shared/userSettings';

/** The four buckets the git changes view sorts working-tree files into. */
type GitStatusFileGroup = 'modified' | 'added' | 'deleted' | 'untracked';

//----------------- BRANDING ------------

/**
 * Font stack used to render the naru wordmark consistently wherever the brand name
 * appears as text. Apply it inline so the wordmark does not inherit a themed font.
 */
export const NARU_WORDMARK_FONT_FAMILY =
  'ui-sans-serif, system-ui, sans-serif, Apple Color Emoji, Segoe UI Emoji, Segoe UI Symbol, Noto Color Emoji';

// ---------------------------

//----------------- APPLICATION VERSION ------------

/**
 * Version of the installed package, baked into the client bundle at build time.
 * Compare it with the version reported by `/health` to detect a package that was
 * updated without restarting the server. Empty outside a Vite build (for example
 * under the `tsx` test runner), where no build-time value is injected.
 */
export const APP_VERSION: string = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '';

// ---------------------------

//----------------- SETTINGS NAVIGATION ------------

/** Shape of one entry in `SETTINGS_MAIN_TABS`; only that constant needs it. */
type SettingsMainTabMeta = {
  id: SettingsMainTab;
  group: SettingsTabGroup;
  /** Key in the `settings` namespace. */
  labelKey: string;
  keywords: string;
  icon: ComponentType<{ className?: string }>;
};

/** naru: the sidebar headings, in order (key in the `settings` namespace: `tabGroups.<id>`). */
export const SETTINGS_TAB_GROUPS: SettingsTabGroup[] = ['computers', 'work', 'screen', 'more'];

/**
 * The ordered list of top-level settings tabs. The settings sidebar renders it directly and
 * the command palette turns each entry into an "open settings" command, so both stay in sync.
 * naru (2026-11-13): 15 tabs regrouped into 12 under four headings; the old ids still open
 * the right place through `resolveSettingsTarget`.
 */
export const SETTINGS_MAIN_TABS: SettingsMainTabMeta[] = [
  { id: 'computer', group: 'computers', labelKey: 'mainTabs.computer', keywords: 'computer computers hub connect tailnet name screen share remote 화면 공유 원격', icon: Monitor },
  { id: 'update', group: 'computers', labelKey: 'mainTabs.update', keywords: 'update version upgrade', icon: Download },
  { id: 'security', group: 'computers', labelKey: 'mainTabs.security', keywords: 'security lock password pin 보안 잠금 비밀번호', icon: Shield },
  { id: 'agents', group: 'work', labelKey: 'mainTabs.agents', keywords: 'agents model default claude codex cursor opencode gemini account permissions mcp skills', icon: Bot },
  { id: 'flow', group: 'work', labelKey: 'mainTabs.flow', keywords: 'flow summary briefing morning finished archive preview', icon: Waves },
  // naru (2026-12-10, specs/everyday-flow.md §5.4.1): the 1st and 2nd model schedules run on.
  { id: 'schedules', group: 'work', labelKey: 'mainTabs.schedules', keywords: 'schedule schedules later repeat model fallback 예약 반복 모델 1차 2차', icon: CalendarClock },
  { id: 'notifications', group: 'work', labelKey: 'mainTabs.notifications', keywords: 'notifications alerts push sound', icon: Bell },
  { id: 'appearance', group: 'screen', labelKey: 'mainTabs.appearance', keywords: 'appearance theme dark light language sidebar editor', icon: Palette },
  // naru (docs/specs/theming.md §3.1): the look — built-in themes and the user's own packs.
  { id: 'theme', group: 'screen', labelKey: 'mainTabs.theme', keywords: 'theme look style colour color picture character ink wash pack 테마 수묵', icon: Paintbrush },
  { id: 'chat', group: 'screen', labelKey: 'mainTabs.chat', keywords: 'chat width font thinking ctrl enter', icon: MessageSquare },
  { id: 'shortcuts', group: 'screen', labelKey: 'mainTabs.shortcuts', keywords: 'shortcuts keys keyboard quick ask', icon: Keyboard },
  { id: 'voice', group: 'screen', labelKey: 'mainTabs.voice', keywords: 'voice microphone speech', icon: Mic },
  { id: 'git', group: 'more', labelKey: 'mainTabs.git', keywords: 'git github commits api tokens keys', icon: GitBranch },
  { id: 'plugins', group: 'more', labelKey: 'mainTabs.plugins', keywords: 'plugins extensions browser', icon: Puzzle },
  { id: 'about', group: 'more', labelKey: 'mainTabs.about', keywords: 'about version info', icon: Info },
];

// ---------------------------

//----------------- CHAT REASONING EFFORT ------------

/**
 * Sentinel effort value meaning "use whatever the model defaults to". The composer's model
 * menu renders it as the first choice and the provider state treats it as "no explicit effort".
 */
export const DEFAULT_EFFORT_VALUE = 'default';

/**
 * naru: fired on `window` when Settings records a different default model.
 *
 * The default lives on this computer's naru server, so an open chat has to read
 * the catalog again rather than trust what it loaded when the page opened.
 */
export const PROVIDER_DEFAULT_MODEL_CHANGED_EVENT = 'naru:provider-default-model-changed';

/**
 * naru: fired on `window` when a provider's available model catalog may have
 * changed (e.g. after signing into a different account or upgrading a plan).
 */
export const PROVIDER_MODELS_CHANGED_EVENT = 'naru:provider-models-changed';

export function notifyProviderModelsChanged(provider?: string): void {
  if (typeof window === 'undefined') {
    return;
  }
  window.dispatchEvent(new CustomEvent(PROVIDER_MODELS_CHANGED_EVENT, { detail: { provider } }));
}

// ---------------------------

//----------------- FILE UPLOAD LIMITS ------------

/** Largest single file the upload endpoint accepts, in megabytes. Source of truth for the two derived limits below. */
export const MAX_FILE_UPLOAD_SIZE_MB = 10 * 1024;

/** `MAX_FILE_UPLOAD_SIZE_MB` in bytes, for comparing against `File.size` before uploading. */
export const MAX_FILE_UPLOAD_SIZE_BYTES = MAX_FILE_UPLOAD_SIZE_MB * 1024 * 1024;

/** Human-readable form of the size limit, shown in the file tree header and in upload errors. */
export const MAX_FILE_UPLOAD_SIZE_LABEL = `${MAX_FILE_UPLOAD_SIZE_MB / 1024}GB`;

/**
 * Chat attachments share the file tree's ceiling: one number for "a file the user
 * hands naru", whichever surface it arrives on — the composer on a phone or the
 * naru app. The composer used to stop at 10MB, which refused an ordinary debug
 * APK (~30MB) from the phone. Keep in step with `ATTACHMENT_MAX_BYTES` in
 * server/modules/assets/assets.routes.ts, which enforces it.
 */
export const MAX_ATTACHMENT_SIZE_BYTES = MAX_FILE_UPLOAD_SIZE_BYTES;

/** Human-readable form of {@link MAX_ATTACHMENT_SIZE_BYTES}, shown in composer upload errors. */
export const MAX_ATTACHMENT_SIZE_LABEL = MAX_FILE_UPLOAD_SIZE_LABEL;

/** Most attachments one message may carry; matches the upload route's `files` cap. */
export const MAX_ATTACHMENT_COUNT = 10;

// ---------------------------

//----------------- GIT CHANGE GROUPS ------------

/** Shape of one entry in `FILE_STATUS_GROUPS`; only that constant needs it. */
type GitStatusGroupEntry = {
  key: GitStatusFileGroup;
  status: FileStatusCode;
};

/**
 * The order in which the git changes view groups files, and the status code each group holds.
 * Both the change list and the status-grouping helper iterate it so the two stay aligned.
 */
export const FILE_STATUS_GROUPS: GitStatusGroupEntry[] = [
  { key: 'modified', status: 'M' },
  { key: 'added', status: 'A' },
  { key: 'deleted', status: 'D' },
  { key: 'untracked', status: 'U' },
];

// ---------------------------

//----------------- MCP SERVER CAPABILITIES ------------

/** Display name for each provider that can host MCP servers, used in headings and buttons. */
export const MCP_PROVIDER_NAMES: Record<McpProvider, string> = {
  claude: 'Claude',
  cursor: 'Cursor',
  codex: 'Codex',
  opencode: 'OpenCode',
  gemini: 'Gemini',
};

/** Scopes each provider can install an MCP server into; drives the scope selector and validation. */
export const MCP_SUPPORTED_SCOPES: Record<McpProvider, McpScope[]> = {
  claude: ['user', 'project', 'local'],
  cursor: ['user', 'project'],
  codex: ['user', 'project'],
  opencode: ['user', 'project'],
  // naru (specs/gemini-agy.md A-5): agy reads only the user's mcp_config.json.
  gemini: ['user'],
};

/** Transports each provider can talk to an MCP server over; drives the transport selector and validation. */
export const MCP_SUPPORTED_TRANSPORTS: Record<McpProvider, McpTransport[]> = {
  claude: ['stdio', 'http', 'sse'],
  cursor: ['stdio', 'http'],
  codex: ['stdio', 'http'],
  opencode: ['stdio', 'http'],
  // naru: `agy mcp add --type` takes stdio or http only.
  gemini: ['stdio', 'http'],
};

/** Transports offered when configuring a global (provider-agnostic) MCP server. */
export const MCP_GLOBAL_SUPPORTED_TRANSPORTS: McpTransport[] = ['stdio', 'http'];

/** Whether a provider honours an MCP server's working-directory setting; the form hides the field when it does not. */
export const MCP_SUPPORTS_WORKING_DIRECTORY: Record<McpProvider, boolean> = {
  claude: false,
  cursor: false,
  codex: true,
  opencode: false,
  gemini: true,
};

// ---------------------------

//----------------- QUICK SETTINGS PANEL ROWS ------------

/**
 * Class list for one row in the quick settings panel. Shared so plain rows and the clickable
 * toggle row (which appends `cursor-pointer`) stay visually identical.
 */
export const SETTING_ROW_CLASS =
  'flex items-center justify-between p-3 rounded-lg bg-muted/60 hover:bg-accent transition-colors border border-transparent hover:border-border';

// ---------------------------

//----------------- TERMINAL TIMING ------------

/**
 * Delay before the terminal is measured and fitted after it is attached. Gives the browser one
 * layout pass so the initial fit and the resize message sent to the backend use real dimensions.
 */
export const TERMINAL_INIT_DELAY_MS = 100;

// ---------------------------

//----------------- CODE EDITOR DISPLAY SETTINGS ------------

/**
 * The four localStorage keys the code-editor display settings used to live
 * under, kept only so `userSettings` can migrate an existing install onto the
 * stored `codeEditorSettings` preference. Nothing writes them any more.
 */
export const CODE_EDITOR_STORAGE_KEYS = {
  wordWrap: 'codeEditorWordWrap',
  showMinimap: 'codeEditorShowMinimap',
  lineNumbers: 'codeEditorLineNumbers',
  fontSize: 'codeEditorFontSize',
} as const;

/**
 * Values applied when a code-editor setting has never been written. These are
 * the editor's own historical defaults; the settings dialog used to carry its
 * own copy with a different fontSize, so merely opening it rewrote the user's
 * editor font.
 */
export const CODE_EDITOR_DEFAULTS = {
  wordWrap: false,
  showMinimap: true,
  lineNumbers: true,
  fontSize: '12',
} as const;


// ---------------------------

//----------------- PROVIDER TOOL SETTINGS STORAGE ------------

/**
 * Per-provider preference key holding that provider's tool-permission
 * settings, sent with every `chat.send`.
 *
 * `opencode` intentionally maps to its own key even though no settings UI
 * writes it yet: without the entry the lookup would fall through to Claude's
 * key and OpenCode sessions would silently inherit Claude's `skipPermissions`.
 */
export const PROVIDER_PERMISSION_PREFERENCE_KEYS: Record<LLMProvider, UserPreferenceKey> = {
  claude: 'claudePermissions',
  cursor: 'cursorPermissions',
  codex: 'codexPermissions',
  opencode: 'opencodePermissions',
  gemini: 'geminiPermissions',
};

// ---------------------------

//----------------- KEYBOARD ESCAPE LAYERS ------------

/**
 * Matches an open layer that dismisses itself on Escape: a menu, a modal
 * dialog, or any overlay marked with `data-escape-layer`. Page-wide Escape
 * handlers (closing the code editor, stopping a running chat turn) check for it
 * with `document.querySelector` and step aside while one is open, so dismissing
 * the layer is all that Escape does. (upstream #1791)
 */
export const ESCAPE_LAYER_SELECTOR = '[data-escape-layer], [aria-modal="true"], [role="menu"]';
