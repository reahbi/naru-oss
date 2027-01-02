import type { CodexSpeed } from '@shared/codexSpeed';
import {
  expireAuthSession,
  getStoredAuthToken,
  storeAuthToken,
} from '@/shared/authToken';
import { LOCAL_COMPUTER_ID } from '@/shared/naruComputer';
import type { LLMProvider, ScheduleModelChoice, ScheduleModelSettings, ScheduleRepeatRule } from '@/shared/types';
import { readVoiceConfig, voiceConfigHeaders } from '@/shared/voiceConfig';

// Headers are a plain record rather than the full `HeadersInit` union so the
// defaults below can be merged with a caller's headers by spreading.
export type ApiRequestOptions = Omit<RequestInit, 'headers'> & {
  headers?: Record<string, string>;
};

// Utility function for authenticated API calls
export const authenticatedFetch = (
  url: string,
  options: ApiRequestOptions = {},
): Promise<Response> => {
  const token = getStoredAuthToken();

  const defaultHeaders: Record<string, string> = {};

  // Only set Content-Type for non-FormData requests
  if (!(options.body instanceof FormData)) {
    defaultHeaders['Content-Type'] = 'application/json';
  }

  if (token) {
    defaultHeaders['Authorization'] = `Bearer ${token}`;
  }

  return fetch(url, {
    ...options,
    // Every response here can carry X-Refreshed-Token or X-Auth-Error, and a
    // served-from-cache response replays the headers it was stored with. Those
    // headers describe one moment in one session, so they must never be reused:
    // a stale X-Refreshed-Token overwrote the current token with an expired one
    // on every start, which then got discarded as expired.
    cache: 'no-store',
    headers: {
      ...defaultHeaders,
      ...options.headers,
    },
  }).then((response) => {
    const refreshedToken = response.headers.get('X-Refreshed-Token');
    if (refreshedToken) {
      storeAuthToken(refreshedToken);
    }
    // Belt and braces for any path that still reaches a cached response: only a
    // real rejection ends the session. Note that a revalidated response surfaces
    // its stored status (typically 200), not the 304 from the wire, so the
    // header alone says nothing about the current request.
    if (response.status === 401 && response.headers.get('X-Auth-Error')) {
      expireAuthSession();
    }
    return response;
  });
};

/**
 * naru (specs/file-transfer.md P0): fetches one stored asset so the browser is
 * actually allowed to keep it.
 *
 * `authenticatedFetch` forces `cache: 'no-store'` for a good reason — a cached
 * response replays the `X-Refreshed-Token` it was stored with, and a stale one
 * used to overwrite the live token on every start. Stored assets are the one
 * case where caching is the whole point: the name is unique per upload so the
 * bytes behind it never change, and the route answers a revalidation with a
 * 304. So this path lets the HTTP cache do its work and never reads the token
 * headers; the assets route drops `X-Refreshed-Token` for the same reason, so a
 * stale one is never stored in the first place.
 *
 * Only immutable `~/.cloudcli/assets` entries go through here. Workspace files
 * change in place, so they stay on `authenticatedFetch`.
 */
export const assetFetch = (url: string, options: ApiRequestOptions = {}): Promise<Response> => {
  const token = getStoredAuthToken();
  return fetch(url, {
    ...options,
    cache: 'default',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    },
  });
};

// ─── Request helpers ────────────────────────────────────────────────────────
// Every endpoint below goes through these so verb, JSON encoding and query
// serialization stay consistent across the whole frontend.

type QueryValue = string | number | boolean | null | undefined;

// Serializes a query object into `?a=1&b=2` (or an empty string). Empty and
// `false` values are dropped so optional flags can be passed unconditionally.
const query = (params: Record<string, QueryValue>): string => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === null || value === undefined || value === '' || value === false) {
      continue;
    }
    search.set(key, String(value));
  }
  const serialized = search.toString();
  return serialized ? `?${serialized}` : '';
};

/**
 * Reads a `{ success, error, details }` envelope response, throwing the server's
 * message when the request failed.
 *
 * Endpoints return a bare Response, so call sites unwrap it themselves. Most do
 * so in ways that differ deliberately (bare casts where the caller inspects the
 * payload, abort-aware reads in the git panel); this is the shared form for
 * callers that want a failed request to throw.
 */
export class ApiRequestError extends Error {
  readonly code?: string;
  readonly details?: unknown;
  readonly status: number;

  constructor(message: string, options: { code?: string; details?: unknown; status: number }) {
    super(message);
    this.name = 'ApiRequestError';
    this.code = options.code;
    this.details = options.details;
    this.status = options.status;
  }
}

/**
 * Reads a `{ success, error, details }` envelope response, throwing an
 * ApiRequestError carrying the server's machine-readable error code when one
 * is present. Accepts both legacy string envelopes (`error: 'message'`) and
 * the structured AppError envelope (`error: { code, message, details }`).
 */
export async function readApiJson<T>(response: Response): Promise<T> {
  const data = await response.json();
  if (!response.ok || data.success === false) {
    const raw = data.error ?? data.details;
    const payload = raw && typeof raw === 'object' ? raw : {};
    const message = (typeof raw === 'string' ? raw : payload?.message) || data.details || `Request failed (${response.status})`;
    throw new ApiRequestError(message, {
      code: typeof payload?.code === 'string' ? payload.code : undefined,
      details: payload?.details ?? data.details,
      status: response.status,
    });
  }
  return data as T;
}

/**
 * Picks the server's human-readable message out of a failed response body, or
 * null when it carries none. Accepts the legacy string envelope
 * (`error: 'message'`), the structured AppError envelope
 * (`error: { code, message, details }`) and a top-level `message`.
 *
 * The non-throwing counterpart of readApiJson, used by the auth and onboarding
 * screens because they show their own localized message when the server gives
 * none, by the plugins context for failed plugin list, install, update,
 * uninstall and toggle calls, which all answer with the structured envelope,
 * and by the chat drafts store to say why the server refused a queued message.
 */
export function readApiErrorMessage(body: unknown): string | null {
  if (!body || typeof body !== 'object') {
    return null;
  }

  const { error, message } = body as { error?: unknown; message?: unknown };
  const candidates = [
    error && typeof error === 'object' ? (error as { message?: unknown }).message : error,
    message,
  ];
  // The body is unchecked JSON: anything but a non-blank string is skipped, as
  // an object rendered as a React child throws and unmounts the screen.
  const readable = candidates.find(
    (candidate): candidate is string => typeof candidate === 'string' && candidate.trim() !== '',
  );
  return readable ?? null;
}

const get = (url: string, options: ApiRequestOptions = {}) => authenticatedFetch(url, options);

const withBody =
  (method: string) =>
    (url: string, body?: unknown, options: ApiRequestOptions = {}) =>
      authenticatedFetch(url, {
        method,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        ...options,
      });

type ScheduleTimingBody = {
  content: string;
  scheduledFor?: string;
  repeatEveryMinutes?: number;
  repeat?: ScheduleRepeatRule;
  maxRuns?: number | null;
  sessionMode?: 'same' | 'fresh';
  worktreeEnabled?: boolean;
};

const post = withBody('POST');
const put = withBody('PUT');
const patch = withBody('PATCH');
const del = withBody('DELETE');

// ─── URL builders ───────────────────────────────────────────────────────────
// Exported for the consumers that cannot go through `authenticatedFetch`:
// `EventSource` and `XMLHttpRequest` need a bare URL.

/**
 * Persisted messages for one session. Omitting `limit` requests the whole
 * transcript; passing one always pairs it with an explicit offset so automatic
 * refreshes can never accidentally become an unbounded transcript request.
 */
export const sessionMessagesUrl = (
  sessionId: string,
  { limit = null, offset = 0 }: { limit?: number | null; offset?: number } = {},
): string => {
  const base = `/api/providers/sessions/${encodeURIComponent(sessionId)}/messages`;
  return limit === null || limit === undefined
    ? base
    : `${base}${query({ limit, offset: offset ?? 0 })}`;
};

const fileContentPath = (projectId: string, filePath: string) =>
  `/api/file-tree/projects/${projectId}/files/content${query({ path: filePath })}`;

const pluginAssetPath = (pluginName: string, assetFile: string) =>
  `/api/plugins/${encodeURIComponent(pluginName)}/assets/${encodeURIComponent(assetFile)}`;

// ─── API endpoints ──────────────────────────────────────────────────────────
// Every `/api/...` path the frontend talks to is declared here; components
// import a named method instead of assembling URLs of their own.

export const api = {
  // Auth endpoints (no token required)
  auth: {
    status: () => fetch('/api/auth/status'),
    login: (username: string, password: string) => fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    }),
    register: (username: string, password: string) => fetch('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    }),
    // naru (M3): sign in with this device's Tailscale identity (owner only, via tailscale serve).
    tailscale: () => fetch('/api/auth/tailscale', { method: 'POST' }),
    // naru (2026-12-04): direct localhost auto-login when password lock is off.
    local: () => fetch('/api/auth/local', { method: 'POST' }),
    // naru (2026-12-04): single-user password-only unlock.
    unlock: (password: string) => fetch('/api/auth/unlock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    }),
    lockSettings: () => get('/api/auth/lock'),
    updateLockSettings: (payload: Record<string, unknown>) => put('/api/auth/lock', payload),
    refresh: () => post('/api/auth/refresh'),
    user: () => get('/api/auth/user'),
  },

  // Protected endpoints
  // config endpoint removed - no longer needed (frontend uses window.location)
  // After the projectName → projectId migration the path/query identifier is
  // the DB-assigned `projectId`; parameter names reflect that for clarity.
  projects: () => get('/api/projects'),
  archivedProjects: () => get('/api/projects/archived'),
  projectSessions: (
    projectId: string,
    { limit = 20, offset = 0 }: { limit?: number; offset?: number } = {},
    options: ApiRequestOptions = {},
  ) =>
    get(
      `/api/projects/${encodeURIComponent(projectId)}/sessions${query({ limit, offset })}`,
      options,
    ),
  renameProject: (projectId: string, displayName: string) =>
    put(`/api/projects/${projectId}/rename`, { displayName }),
  restoreProject: (projectId: string) =>
    post(`/api/projects/${encodeURIComponent(projectId)}/restore`),
  // `hardDelete` => server `?force=true` (remove DB row + Claude *.jsonl + sessions rows for path).
  deleteProject: (projectId: string, hardDelete = false) =>
    del(`/api/projects/${projectId}${query({ force: hardDelete })}`),
  createProject: (projectData: unknown) => post('/api/projects/create-project', projectData),
  projectImportCandidates: (options?: { includeRegistered?: boolean }) =>
    get(`/api/projects/import-candidates${query({ includeRegistered: options?.includeRegistered ? 1 : undefined })}`),
  importProjectHistory: (payload: {
    providers: string[];
    projectPaths: string[];
    mode?: 'replace' | 'merge';
  }) => post('/api/projects/import-history', payload),
  migrateLegacyProjectStars: (projectIds: string[]) =>
    post('/api/projects/migrate-legacy-stars', { projectIds }),
  toggleProjectStar: (projectId: string) =>
    post(`/api/projects/${encodeURIComponent(projectId)}/toggle-star`),
  // A clone is two requests: the details (GitHub token included) go in this
  // POST body, and the returned `cloneId` is all the progress stream's URL
  // carries — URLs land in access logs, proxy logs and browser history.
  startProjectClone: (cloneRequest: {
    path: string;
    githubUrl: string;
    githubTokenId: number | null;
    newGithubToken: string | null;
    useConnectedGithub?: boolean;
  }) => post('/api/projects/clone', cloneRequest),
  // EventSource cannot send an Authorization header, so the token rides along as
  // a query parameter on the streaming endpoints below.
  cloneProjectProgressUrl: ({ cloneId }: { cloneId: string }) =>
    `/api/projects/clone-progress${query({ cloneId, token: getStoredAuthToken() })}`,
  // naru: `scope: 'archived'` searches the sessions hidden from the active
  // lists, which is what makes the Archive tab's search as useful as the
  // Conversations one. Optional `projectId` narrows the scan to one project.
  searchConversationsUrl: (
    searchQuery: string,
    limit = 50,
    scope: 'active' | 'archived' = 'active',
    projectId?: string | null,
  ) =>
    `/api/providers/search/sessions${query({
      q: searchQuery,
      limit,
      scope: scope === 'archived' ? 'archived' : undefined,
      projectId: projectId || undefined,
      token: getStoredAuthToken(),
    })}`,

  // Session endpoints. Provider/project metadata are resolved by the backend
  // from the session id.
  // Session deletion mirrors project deletion:
  // - default: archive only (`isArchived = 1`)
  // - hardDelete: remove the row and, by default, its persisted transcript file
  deleteSession: (sessionId: string, hardDelete = false) =>
    del(`/api/providers/sessions/${sessionId}${query({ force: hardDelete })}`),
  getArchivedSessions: () => get('/api/providers/sessions/archived'),
  // Resolves one session (by app id or provider-native id) to its metadata and
  // owning project — used when a /session/<id> URL isn't in loaded payloads.
  sessionDetails: (sessionId: string) =>
    get(`/api/providers/sessions/${encodeURIComponent(sessionId)}`),
  runningSessions: () => get('/api/providers/sessions/running'),
  recentConversations: ({ limit = 40, offset = 0 }: { limit?: number; offset?: number } = {}) =>
    get(`/api/providers/sessions/recent${query({ limit, offset })}`),
  providerSessionId: (sessionId: string) =>
    get(`/api/providers/sessions/${encodeURIComponent(sessionId)}/provider-id`),
  restoreSession: (sessionId: string) => post(`/api/providers/sessions/${sessionId}/restore`),
  // Creates an independent session holding this one's conversation up to
  // `upToAnchorId` (all of it when omitted). The source is left untouched.
  forkSession: (sessionId: string, body: { upToAnchorId?: string; title?: string } = {}) =>
    post(`/api/providers/sessions/${encodeURIComponent(sessionId)}/fork`, body),
  // naru (cross-provider session handoff): continues this conversation on another AI provider.
  handoffSession: (
    sessionId: string,
    body: { targetProvider: LLMProvider; model?: string | null; effort?: string | null },
  ) => post(`/api/providers/sessions/${encodeURIComponent(sessionId)}/handoff`, body),
  getSessionHandoff: (sessionId: string) =>
    get(`/api/providers/sessions/${encodeURIComponent(sessionId)}/handoff`),
  renameSession: (sessionId: string, summary: string) =>
    put(`/api/providers/sessions/${sessionId}`, { summary }),
  // What one agent of a workflow run did, read from its transcript on demand
  // when its row in the workflow card is opened.
  // naru (history-loading P0): what one spawned agent did, read from its
  // transcript when its card is opened — Claude history no longer carries it.
  subagentActivity: (sessionId: string, agentId: string) =>
    get(`/api/providers/sessions/${encodeURIComponent(sessionId)}/subagents/${encodeURIComponent(agentId)}/activity`),
  // naru (cross-model-subagents): work this conversation handed other AIs with run_agent (its agent-rail cards).
  crossAgents: (sessionId: string) =>
    get(`/api/providers/sessions/${encodeURIComponent(sessionId)}/cross-agents`),
  stopCrossAgent: (sessionId: string, runId: string) =>
    post(`/api/providers/sessions/${encodeURIComponent(sessionId)}/cross-agents/${encodeURIComponent(runId)}/stop`),
  deleteCrossAgentBranch: (sessionId: string, runId: string) =>
    del(`/api/providers/sessions/${encodeURIComponent(sessionId)}/cross-agents/${encodeURIComponent(runId)}/branch`),
  // naru (T7-3): ephemeral `[잠깐 묻기]` side chat.
  sideChat: {
    ask: (sessionId: string, question: string, sideSessionId?: string | null) =>
      post(`/api/providers/sessions/${encodeURIComponent(sessionId)}/side-chat/ask`, {
        question,
        ...(sideSessionId ? { sideSessionId } : {}),
      }),
    promote: (sessionId: string, sideSessionId: string) =>
      post(`/api/providers/sessions/${encodeURIComponent(sessionId)}/side-chat/${encodeURIComponent(sideSessionId)}/promote`, {}),
    close: (sessionId: string, sideSessionId: string) =>
      del(`/api/providers/sessions/${encodeURIComponent(sessionId)}/side-chat/${encodeURIComponent(sideSessionId)}`),
  },
  workflowAgentActivity: (sessionId: string, runId: string, agentId: string) =>
    get(`/api/providers/sessions/${encodeURIComponent(sessionId)}/workflows/${encodeURIComponent(runId)}/agents/${encodeURIComponent(agentId)}`),

  // Scheduled messages: send a message to a session at a future time.
  scheduledMessages: {
    list: (sessionId?: string) =>
      get(`/api/scheduled-messages${sessionId ? query({ sessionId }) : ''}`),
    // naru (M11): with `repeat` and no `scheduledFor`, the server picks the rule's next time.
    // naru (2026-12-10): `modelChoice` is a model picked for the schedule; left out, Settings › Schedules decides.
    create: (body: { sessionId: string; content: string; scheduledFor?: string; options?: unknown; repeatEveryMinutes?: number; repeat?: ScheduleRepeatRule; modelChoice?: ScheduleModelChoice | null }) =>
      post('/api/scheduled-messages', body),
    // naru (schedule screen): a schedule in a new conversation of a project (the hub routes it by `projectPath`).
    createInNewChat: (body: ScheduleTimingBody & { projectPath: string; title?: string; modelChoice?: ScheduleModelChoice | null }) =>
      post('/api/scheduled-messages/new-chat', body),
    // `modelChoice`: undefined keeps the schedule's model, null goes back to the conversation's.
    update: (id: string, body: ScheduleTimingBody & { options?: unknown; modelChoice?: ScheduleModelChoice | null }) =>
      patch(`/api/scheduled-messages/${encodeURIComponent(id)}`, body),
    // naru (2026-12-10): Settings › Schedules — the 1st and 2nd model.
    settings: () => get('/api/scheduled-messages/settings'),
    saveSettings: (body: ScheduleModelSettings) => put('/api/scheduled-messages/settings', body),
    setPaused: (id: string, paused: boolean) =>
      post(`/api/scheduled-messages/${encodeURIComponent(id)}/pause`, { paused }),
    runs: (id: string, limit = 15) =>
      get(`/api/scheduled-messages/${encodeURIComponent(id)}/runs${query({ limit })}`),
    runNow: (id: string) =>
      post(`/api/scheduled-messages/${encodeURIComponent(id)}/run-now`, {}),
    cancel: (id: string) => del(`/api/scheduled-messages/${encodeURIComponent(id)}`),
  },

  // Workspace file tree
  readFile: (projectId: string, filePath: string) =>
    get(`/api/file-tree/projects/${projectId}/file${query({ filePath })}`),
  // Raw bytes for a workspace file. The endpoint requires the auth header, so
  // media call sites fetch a blob through here instead of using a bare `src`.
  readFileBlob: (projectId: string, filePath: string, options: ApiRequestOptions = {}) =>
    get(fileContentPath(projectId, filePath), options),
  saveFile: (projectId: string, filePath: string, content: string) =>
    put(`/api/file-tree/projects/${projectId}/file`, { filePath, content }),
  getFiles: (projectId: string, options: ApiRequestOptions = {}) =>
    get(`/api/file-tree/projects/${projectId}/files${query({ respectGitignore: true })}`, options),
  getDirectory: (
    projectId: string,
    params: { path?: string; limit?: number; offset?: number; respectGitignore?: boolean } = {},
    options: ApiRequestOptions = {},
  ) =>
    get(
      `/api/file-tree/projects/${projectId}/directory${query({
        path: params.path,
        limit: params.limit,
        offset: params.offset,
        respectGitignore: params.respectGitignore ?? true,
      })}`,
      options,
    ),
  searchFiles: (
    projectId: string,
    params: { q?: string; type?: 'all' | 'file' | 'directory'; limit?: number; respectGitignore?: boolean } = {},
    options: ApiRequestOptions = {},
  ) =>
    get(
      `/api/file-tree/projects/${projectId}/search${query({
        q: params.q,
        type: params.type,
        limit: params.limit,
        respectGitignore: params.respectGitignore ?? true,
      })}`,
      options,
    ),

  // File operations
  createFile: (
    projectId: string,
    { path, type, name }: { path: string; type: string; name: string },
  ) => post(`/api/file-tree/projects/${projectId}/files/create`, { path, type, name }),

  renameFile: (projectId: string, { oldPath, newName }: { oldPath: string; newName: string }) =>
    put(`/api/file-tree/projects/${projectId}/files/rename`, { oldPath, newName }),

  deleteFile: (projectId: string, { path, type }: { path: string; type: string }) =>
    del(`/api/file-tree/projects/${projectId}/files`, { path, type }),

  // Uploads with a progress bar go through XMLHttpRequest, which needs the URL.
  uploadFilesUrl: (projectId: string) =>
    `/api/file-tree/projects/${encodeURIComponent(projectId)}/files/upload`,

  // Browse filesystem for project suggestions
  browseFilesystem: (dirPath: string | null = null) =>
    get(`/api/file-tree/browse-filesystem${query({ path: dirPath })}`),

  createFolder: (folderPath: string) => post('/api/file-tree/create-folder', { path: folderPath }),

  // naru (specs/git-project-add.md): per-computer GitHub auth, repo listing, Git project creation and remote linking.
  github: {
    status: () => get('/api/github/status'),
    startDeviceLogin: () => post('/api/github/auth/device/start', {}),
    deviceLoginStatus: (loginId: string) =>
      get(`/api/github/auth/device/status${query({ loginId })}`),
    cancelDeviceLogin: (loginId: string) =>
      post('/api/github/auth/device/cancel', { loginId }),
    connectToken: (token: string, name?: string) =>
      post('/api/github/auth/token', { token, ...(name ? { name } : {}) }),
    logout: () => post('/api/github/auth/logout', {}),
    installTools: (tools?: Array<'git' | 'gh'>) =>
      post('/api/github/install-tools', tools ? { tools } : {}),
    installToolsStatus: (jobId: string) =>
      get(`/api/github/install-tools/status${query({ jobId })}`),
    repos: (q = '', limit = 50) =>
      get(`/api/github/repos${query({ q: q || undefined, limit })}`),
    localRepos: () => get('/api/github/local-repos'),
    createProject: (payload: {
      parentPath?: string;
      name: string;
      gitInit?: boolean;
      createRemote?: boolean;
      visibility?: 'private' | 'public';
      description?: string;
      initialCommit?: boolean;
    }) => post('/api/github/create-project', payload),
    linkRemote: (payload: {
      projectId: string;
      mode: 'create' | 'existing';
      repoName?: string;
      visibility?: 'private' | 'public';
      description?: string;
      remoteUrl?: string;
      push?: boolean;
      overwrite?: boolean;
    }) => post('/api/github/link-remote', payload),
  },

  // Git endpoints. The `project` param carries the DB projectId post-migration.
  git: {
    status: (projectId: string, options: ApiRequestOptions = {}) =>
      get(`/api/git/status${query({ project: projectId })}`, options),
    diff: (projectId: string, filePath: string, options: ApiRequestOptions = {}) =>
      get(`/api/git/diff${query({ project: projectId, file: filePath })}`, options),
    commitDiff: (projectId: string, commit: string) =>
      get(`/api/git/commit-diff${query({ project: projectId, commit })}`),
    fileWithDiff: (projectId: string, filePath: string) =>
      get(`/api/git/file-with-diff${query({ project: projectId, file: filePath })}`),
    branches: (projectId: string, options: ApiRequestOptions = {}) =>
      get(`/api/git/branches${query({ project: projectId })}`, options),
    branchDiff: (projectId: string, base: string, options: ApiRequestOptions = {}) =>
      get(`/api/git/branch-diff${query({ project: projectId, base })}`, options),
    // `oldPath` is the pre-rename path of a renamed file so the server can diff the rename itself.
    branchDiffFile: (
      projectId: string,
      base: string,
      filePath: string,
      oldPath?: string,
      options: ApiRequestOptions = {},
    ) => get(`/api/git/branch-diff/file${query({ project: projectId, base, file: filePath, oldPath })}`, options),
    remoteStatus: (projectId: string) =>
      get(`/api/git/remote-status${query({ project: projectId })}`),
    commits: (
      projectId: string,
      { limit }: { limit?: number } = {},
      options: ApiRequestOptions = {},
    ) => get(`/api/git/commits${query({ project: projectId, limit })}`, options),
    checkout: (projectId: string, branch: string) =>
      post('/api/git/checkout', { project: projectId, branch }),
    createBranch: (projectId: string, branch: string) =>
      post('/api/git/create-branch', { project: projectId, branch }),
    deleteBranch: (projectId: string, branch: string, force = false) =>
      post('/api/git/delete-branch', { project: projectId, branch, force }),
    deleteBranches: (projectId: string, branches: string[], force = false) =>
      post('/api/git/delete-branches', { project: projectId, branches, force }),
    fetch: (projectId: string, options: { prune?: boolean } = {}) =>
      post('/api/git/fetch', { project: projectId, ...(options.prune ? { prune: true } : {}) }),
    pull: (projectId: string) => post('/api/git/pull', { project: projectId }),
    push: (projectId: string) => post('/api/git/push', { project: projectId }),
    publish: (projectId: string, branch: string) =>
      post('/api/git/publish', { project: projectId, branch }),
    discard: (projectId: string, file: string) =>
      post('/api/git/discard', { project: projectId, file }),
    deleteUntracked: (projectId: string, file: string) =>
      post('/api/git/delete-untracked', { project: projectId, file }),
    stage: (projectId: string, files: string[]) =>
      post('/api/git/stage', { project: projectId, files }),
    unstage: (projectId: string, files: string[]) =>
      post('/api/git/unstage', { project: projectId, files }),
    commit: (projectId: string, message: string, files: string[]) =>
      post('/api/git/commit', { project: projectId, message, files }),
    initialCommit: (projectId: string) => post('/api/git/initial-commit', { project: projectId }),
    init: (projectId: string) => post('/api/git/init', { project: projectId }),
    revertLocalCommit: (projectId: string) =>
      post('/api/git/revert-local-commit', { project: projectId }),
    generateCommitMessage: (projectId: string, files: string[], provider: string) =>
      post('/api/git/generate-commit-message', { project: projectId, files, provider }),
  },

  worktrees: {
    list: (projectId: string) => get(`/api/worktrees${query({ project: projectId })}`),
    create: (
      projectId: string,
      { branch, baseBranch }: { branch: string; baseBranch: string | null },
    ) => post('/api/worktrees/create', { project: projectId, branch, baseBranch }),
    /** Registers an existing worktree as a project; `displayName` only names one not registered yet (naru). */
    open: (projectId: string, worktreePath: string, displayName?: string) =>
      post('/api/worktrees/open', { project: projectId, worktreePath, ...(displayName ? { displayName } : {}) }),
    merge: (
      projectId: string,
      worktreePath: string,
      options: { squash?: boolean; message?: string; removeAfterMerge?: boolean },
    ) => post('/api/worktrees/merge', { project: projectId, worktreePath, ...options }),
    remove: (
      projectId: string,
      worktreePath: string,
      options: { force?: boolean; deleteBranch?: boolean },
    ) => post('/api/worktrees/remove', { project: projectId, worktreePath, ...options }),
    /** naru: a worktree for a new conversation, under `name` when the person typed one; the server names the rest. */
    start: (projectId: string, label: string, name?: string) =>
      post('/api/worktrees/start', { project: projectId, label, ...(name ? { name } : {}) }),
    /** naru: continues a copy of a conversation in a worktree of its own. */
    forkSession: (sessionId: string) => post('/api/worktrees/fork-session', { sessionId }),
    /** naru: where a worktree project stands against the original checkout. */
    status: (projectId: string) => get(`/api/worktrees/status${query({ project: projectId })}`),
  },

  // Provider (coding agent) endpoints — models, capabilities, sessions, MCP, skills.
  providers: {
    capabilities: () => get('/api/providers/capabilities'),
    authStatus: (provider: string) =>
      get(`/api/providers/${encodeURIComponent(provider)}/auth/status`),
    /** naru (ai-cli-install): the install / update commands for this computer. */
    setup: (provider: string) =>
      get(`/api/providers/${encodeURIComponent(provider)}/setup`),
    claudeSettingsPermissions: () => get('/api/providers/claude/settings-permissions'),

    models: (provider: string) => get(`/api/providers/${provider}/models`),
    createModel: (provider: string, input: unknown) =>
      post(`/api/providers/${provider}/models`, input),
    updateModel: (provider: string, recordId: string | number, input: unknown) =>
      patch(`/api/providers/${provider}/models/${recordId}`, input),
    deleteModel: (provider: string, recordId: string | number) =>
      del(`/api/providers/${provider}/models/${recordId}`),
    setCustomModelsOnly: (provider: string, enabled: boolean) =>
      put(`/api/providers/${provider}/models/custom-only`, { enabled }),
    /** The model this provider's new sessions start on, stored on this computer's naru. */
    setDefaultModel: (provider: string, model: string) =>
      put(`/api/providers/${provider}/models/default`, { model }),
    /** naru: the effort a model runs at on "Default"; '' goes back to the maker's default. */
    setDefaultEffort: (provider: string, model: string, effort: string) =>
      put(`/api/providers/${provider}/models/default-effort`, { model, effort }),
    /** naru: the response speed a model starts on (Codex: default/priority/ultrafast, Claude: default/fast); '' resets to the CLI default. */
    setDefaultSpeed: (provider: string, model: string, speed: string) =>
      put(`/api/providers/${provider}/models/default-speed`, { model, speed }),

    createSession: (payload: {
      /**
       * naru: a project the hub already knows on the computer this session
       * belongs to. A worktree made a moment ago is a folder the hub has not
       * listed yet, so it cannot tell from `projectPath` whose it is; the id
       * of the repository it was made from routes the request there. The
       * server that creates the session ignores it.
       */
      repositoryProjectId?: string;
      provider: string;
      projectPath: string;
      initialMessage?: unknown;
    }) => post('/api/providers/sessions', payload),
    sessionMessages: (
      sessionId: string,
      pagination: { limit?: number | null; offset?: number } = {},
      options: ApiRequestOptions = {},
    ) => get(sessionMessagesUrl(sessionId, pagination), options),
    sessionTokenUsage: (sessionId: string) =>
      get(`/api/providers/sessions/${encodeURIComponent(sessionId)}/token-usage`),
    sessionWorkspace: (sessionId: string) =>
      get(`/api/providers/sessions/${encodeURIComponent(sessionId)}/workspace`),
    sessionActiveModel: (provider: string, sessionId: string) =>
      get(`/api/providers/${provider}/sessions/${encodeURIComponent(sessionId)}/active-model`),
    setSessionActiveModel: (
      provider: string,
      sessionId: string,
      model: string,
      codexSpeed?: CodexSpeed,
      claudeFast?: boolean,
    ) =>
      post(`/api/providers/${provider}/sessions/${encodeURIComponent(sessionId)}/active-model`, {
        model,
        ...(codexSpeed ? { codexSpeed } : {}),
        ...(typeof claudeFast === 'boolean' ? { claudeFast } : {}),
      }),
    setSessionActiveEffort: (provider: string, sessionId: string, effort: string) =>
      post(`/api/providers/${provider}/sessions/${encodeURIComponent(sessionId)}/active-effort`, {
        effort,
      }),

    mcpServers: (
      provider: string,
      { scope, workspacePath }: { scope: string; workspacePath?: string },
    ) => get(`/api/providers/${provider}/mcp/servers${query({ scope, workspacePath })}`),
    saveMcpServer: (provider: string, payload: unknown) =>
      post(`/api/providers/${provider}/mcp/servers`, payload),
    deleteMcpServer: (
      provider: string,
      serverName: string,
      { scope, workspacePath }: { scope: string; workspacePath?: string },
    ) =>
      del(
        `/api/providers/${provider}/mcp/servers/${encodeURIComponent(serverName)}${query({ scope, workspacePath })}`,
      ),
    saveGlobalMcpServer: (payload: unknown) => post('/api/providers/mcp/servers/global', payload),

    skills: (provider: string, { workspacePath }: { workspacePath?: string } = {}) =>
      get(`/api/providers/${encodeURIComponent(provider)}/skills${query({ workspacePath })}`),
    // naru (native-commands.md): the AI's own `/` commands (Claude from its SDK, Gemini's print-mode ones).
    nativeCommands: (provider: string, { workspacePath }: { workspacePath?: string } = {}) =>
      get(`/api/providers/${encodeURIComponent(provider)}/native-commands${query({ workspacePath })}`),
    saveSkills: (provider: string, payload: unknown) =>
      post(`/api/providers/${provider}/skills`, payload),
  },

  // Slash commands
  commands: {
    // `projectPath` stays optional: a workspace without a resolved path omits
    // the field entirely, which is what the server expects.
    list: (projectPath: string | undefined) => post('/api/commands/list', { projectPath }),
    execute: (payload: unknown) => post('/api/commands/execute', payload),
  },

  // Chat attachments, stored globally under ~/.cloudcli/assets
  assets: {
    // naru (M7): a project on another computer stores its attachments there (through the
    // hub's /c/<id> relay), so that computer's Claude can read the path it gets.
    // naru (specs/file-transfer.md P3): XMLHttpRequest needs the URL rather than
    // a fetch, because it is the only way to watch upload progress.
    uploadFilesUrl: (computerId?: string) => (computerId && computerId !== LOCAL_COMPUTER_ID
      ? `/c/${encodeURIComponent(computerId)}/api/assets/files`
      : '/api/assets/files'),
    uploadFiles: (formData: FormData, computerId?: string) =>
      authenticatedFetch(computerId && computerId !== LOCAL_COMPUTER_ID
        ? `/c/${encodeURIComponent(computerId)}/api/assets/files`
        : '/api/assets/files', {
        method: 'POST',
        headers: {}, // Let browser set Content-Type for FormData
        body: formData,
      }),
    // Both go through assetFetch, not `get`: these are the immutable entries the
    // browser is meant to cache (P0).
    file: (storedName: string) => assetFetch(`/api/assets/files/${encodeURIComponent(storedName)}`),
    image: (filename: string, options: ApiRequestOptions = {}) =>
      assetFetch(`/api/assets/images/${encodeURIComponent(filename)}`, options),
  },

  // User endpoints
  user: {
    gitConfig: () => get('/api/user/git-config'),
    updateGitConfig: (gitName: string, gitEmail: string) =>
      post('/api/user/git-config', { gitName, gitEmail }),
    onboardingStatus: () => get('/api/user/onboarding-status'),
    completeOnboarding: () => post('/api/user/complete-onboarding'),

    // Preferences and chat drafts live server-side so they follow the user
    // from one device to another. `savePreferences` is a merge-patch: only the
    // keys it is given are written.
    preferences: () => get('/api/user/preferences'),
    savePreferences: (updates: Record<string, unknown>) =>
      patch('/api/user/preferences', updates),
    // naru (one-settings): this desktop app keeps its own settings, or goes back to the shared ones.
    separatePreferences: (separate: boolean) =>
      post('/api/user/preferences/separate', { separate }),
    drafts: () => get('/api/user/drafts'),
    // Without `queuedMessage` only the text is written; the stored queued
    // message is left as it is.
    saveDraft: (scope: string, draft: { text: string; queuedMessage?: unknown }) =>
      put('/api/user/drafts', { scope, ...draft }),
    // Appends to the scope's queued message on the server and returns the
    // message that is now queued.
    appendQueuedMessage: (scope: string, queuedMessage: unknown) =>
      post('/api/user/drafts/queued-message', { scope, queuedMessage }),
    clearQueuedMessage: (scope: string) => del('/api/user/drafts/queued-message', { scope }),
  },

  // Server-side settings: API keys, stored credentials, notifications, web push
  settings: {
    apiKeys: () => get('/api/settings/api-keys'),
    createApiKey: (keyName: string) => post('/api/settings/api-keys', { keyName }),
    deleteApiKey: (keyId: string) => del(`/api/settings/api-keys/${keyId}`),
    toggleApiKey: (keyId: string, isActive: boolean) =>
      patch(`/api/settings/api-keys/${keyId}/toggle`, { isActive }),

    credentials: (type: string) => get(`/api/settings/credentials${query({ type })}`),
    createCredential: (payload: {
      credentialName: string;
      credentialType: string;
      credentialValue: string;
      description?: string;
    }) => post('/api/settings/credentials', payload),
    deleteCredential: (credentialId: string) => del(`/api/settings/credentials/${credentialId}`),
    toggleCredential: (credentialId: string, isActive: boolean) =>
      patch(`/api/settings/credentials/${credentialId}/toggle`, { isActive }),

    notificationPreferences: () => get('/api/settings/notification-preferences'),
    saveNotificationPreferences: (preferences: unknown) =>
      put('/api/settings/notification-preferences', preferences),

    push: {
      vapidPublicKey: () => get('/api/settings/push/vapid-public-key'),
      subscribe: (subscription: { endpoint?: string; keys?: unknown }) =>
        post('/api/settings/push/subscribe', subscription),
      unsubscribe: (endpoint: string) => post('/api/settings/push/unsubscribe', { endpoint }),
    },
  },

  plugins: {
    list: () => get('/api/plugins'),
    install: (url: string) => post('/api/plugins/install', { url }),
    uninstall: (name: string) => del(`/api/plugins/${encodeURIComponent(name)}`),
    update: (name: string) => post(`/api/plugins/${encodeURIComponent(name)}/update`),
    toggle: (name: string, enabled: boolean) =>
      put(`/api/plugins/${encodeURIComponent(name)}/enable`, { enabled }),
    // Plugin bundles/icons are fetched with auth headers and handed to the
    // browser as blobs, so a bare asset URL is never requested unauthenticated.
    asset: (pluginName: string, assetFile: string) => get(pluginAssetPath(pluginName, assetFile)),
    // Exposed so the icon cache can key on the resolved asset path.
    assetUrl: pluginAssetPath,
    rpc: (pluginName: string, method: string, path: string, body?: unknown) =>
      authenticatedFetch(
        `/api/plugins/${encodeURIComponent(pluginName)}/rpc/${String(path).replace(/^\//, '')}`,
        {
          method: method || 'GET',
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        },
      ),
  },

  browserUse: {
    status: () => get('/api/browser-use/status'),
    settings: () => get('/api/browser-use/settings'),
    saveSettings: (settings: unknown) => put('/api/browser-use/settings', settings),
    sessions: () => get('/api/browser-use/sessions'),
    stopSession: (sessionId: string) => post(`/api/browser-use/sessions/${sessionId}/stop`),
    deleteSession: (sessionId: string) => del(`/api/browser-use/sessions/${sessionId}`),
    sendInput: (sessionId: string, input: unknown) => post(`/api/browser-use/sessions/${sessionId}/input`, input),
    installRuntime: () => post('/api/browser-use/runtime/install'),
  },

  voice: {
    health: () => get('/api/voice/health'),
    // naru (2026-12-09): "speak to type" install on this computer (first-run step, Settings › Voice).
    setup: () => get('/api/voice/setup'),
    installSetup: () => post('/api/voice/setup/install'),
    transcribe: (formData: FormData, headers: Record<string, string> = {}) =>
      authenticatedFetch('/api/voice/transcribe', {
        method: 'POST',
        headers,
        body: formData,
      }),
    tts: (text: string, options: ApiRequestOptions = {}) => post('/api/voice/tts', { text }, options),
  },

  sideViewComments: {
    list: (sessionId: string, url?: string, status: 'open' | 'resolved' | 'all' = 'all') =>
      get(`/api/side-view/sessions/${encodeURIComponent(sessionId)}/comments${query({ url: url || undefined, status })}`),
    create: (sessionId: string, body: { url: string; note: string; selector?: string | null; xPct?: number | null; yPct?: number | null }) =>
      post(`/api/side-view/sessions/${encodeURIComponent(sessionId)}/comments`, body),
    update: (sessionId: string, commentId: string, body: { note?: string; reply?: string | null; status?: 'open' | 'resolved' }) =>
      patch(`/api/side-view/sessions/${encodeURIComponent(sessionId)}/comments/${encodeURIComponent(commentId)}`, body),
    remove: (sessionId: string, commentId: string) =>
      del(`/api/side-view/sessions/${encodeURIComponent(sessionId)}/comments/${encodeURIComponent(commentId)}`),
  },

  phoneScreen: {
    status: () => get('/api/side-view/phone/status'),
    setEnabled: (enabled: boolean) => put('/api/side-view/phone/enabled', { enabled }),
    bootAvd: (avdName: string) => post('/api/side-view/phone/avd/boot', { avdName }),
    stopAvd: (serial: string) => post('/api/side-view/phone/avd/stop', { serial }),
    frame: (serial: string) => get(`/api/side-view/phone/${encodeURIComponent(serial)}/frame`),
    input: (serial: string, payload: Record<string, unknown>) =>
      post(`/api/side-view/phone/${encodeURIComponent(serial)}/input`, payload),
  },
};

// ---------------------------

//----------------- VOICE TRANSCRIPTION AND SPEECH ------------

/**
 * Builds a URL against the user's own OpenAI-compatible voice endpoint. Private to the
 * voice helpers below, which bypass the naru proxy when a base URL is configured.
 */
function voiceDirectUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/$/, '')}${path}`;
}

/**
 * Serializes the active voice configuration so callers can detect a settings change and
 * drop cached synthesized audio.
 */
export function voiceConfigSignature(): string {
  return JSON.stringify(readVoiceConfig());
}

/**
 * Transcribes recorded audio, posting directly to the user's configured OpenAI-compatible
 * endpoint when one is set and otherwise going through the naru voice proxy.
 */
export function transcribeVoice(
  blob: Blob,
  filename: string,
  context?: { source?: string; projectId?: string | null; projectName?: string | null },
): Promise<Response> {
  const config = readVoiceConfig();
  const body = new FormData();

  if (config.baseUrl.trim()) {
    body.append('file', blob, filename);
    body.append('model', config.sttModel || 'whisper-1');
    return fetch(voiceDirectUrl(config.baseUrl.trim(), '/audio/transcriptions'), {
      method: 'POST',
      headers: config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {},
      body,
    });
  }

  body.append('audio', blob, filename);
  const headers: Record<string, string> = {
    ...voiceConfigHeaders(),
    'x-voice-source': context?.source || 'composer',
  };
  if (context?.projectId) headers['x-voice-project-id'] = context.projectId;
  if (context?.projectName) headers['x-voice-project-name'] = encodeURIComponent(context.projectName);
  return api.voice.transcribe(body, headers);
}

/**
 * Synthesizes speech for the given text, using the user's configured OpenAI-compatible
 * endpoint when one is set and otherwise the naru voice proxy.
 */
export function synthesizeVoice(text: string, signal: AbortSignal): Promise<Response> {
  const config = readVoiceConfig();

  if (config.baseUrl.trim()) {
    return fetch(voiceDirectUrl(config.baseUrl.trim(), '/audio/speech'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: config.ttsModel || 'tts-1',
        voice: config.ttsVoice || 'alloy',
        input: text,
        ...(config.ttsFormat.trim() ? { response_format: config.ttsFormat.trim() } : {}),
      }),
      signal,
    });
  }

  return api.voice.tts(text, { headers: voiceConfigHeaders(), signal });
}
