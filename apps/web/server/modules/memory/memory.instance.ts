// naru (docs/specs/memory.md): the one memory store this server uses, and what the turns read.
import { appConfigDb, memorySnapshotsDb, projectsDb } from '@/modules/database/index.js';
import { readLinkedWorktree } from '@/shared/utils.js';

import { createMemoryConversations, matchProject } from './memory.conversation.js';
import { createMemoryStore } from './memory.store.js';

export const memoryStore = createMemoryStore();

/** Settings keys (§4.6): one switch for everything, and projects where it is off. */
export const MEMORY_ENABLED_KEY = 'memory.enabled';
export const MEMORY_OFF_PROJECTS_KEY = 'memory.offProjects';
/** v2 layers (memory v2 plan, step 5): off until the imported memories are sorted. */
export const MEMORY_LAYERS_KEY = 'memory.layers';

export function memoryLayersOn(_projectId: string | null): boolean {
  if (process.env.NARU_MEMORY_LAYERS === '1') return true;
  try {
    return appConfigDb.get(MEMORY_LAYERS_KEY) === 'true';
  } catch {
    return false;
  }
}

export function readMemorySettings(): { enabled: boolean; offProjects: string[] } {
  let enabled = true;
  let offProjects: string[] = [];
  try {
    enabled = appConfigDb.get(MEMORY_ENABLED_KEY) !== 'false';
    const raw = appConfigDb.get(MEMORY_OFF_PROJECTS_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    offProjects = Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch { /* defaults */ }
  return { enabled, offProjects };
}

export function memoryEnabledFor(projectId: string | null): boolean {
  const settings = readMemorySettings();
  return settings.enabled && !(projectId && settings.offProjects.includes(projectId));
}

/** Registered naru projects (archived ones too): id + folder. */
export function registeredProjects(): { projectId: string; projectPath: string }[] {
  return [...projectsDb.getProjectPaths(), ...projectsDb.getArchivedProjectPaths().filter((row) => row.isRegistered === 1)]
    .map((row) => ({ projectId: row.project_id, projectPath: row.project_path }));
}

/** The naru project a conversation's folder belongs to; a worktree conversation uses its original's memory (§4.1). */
export async function resolveMemoryProject(cwd: string | null | undefined): Promise<string | null> {
  if (!cwd) return null;
  const linked = await readLinkedWorktree(cwd).catch(() => null);
  try {
    return matchProject(linked?.mainRoot ?? cwd, registeredProjects());
  } catch {
    return null;
  }
}

export const memoryConversations = createMemoryConversations({
  store: memoryStore,
  snapshots: memorySnapshotsDb,
  resolveProject: resolveMemoryProject,
  enabled: memoryEnabledFor,
  layers: memoryLayersOn,
});

/**
 * What one turn gets (§4.2 · §4.3): the conversation's fixed index and the three tools, for any
 * provider. Empty outside a naru project, or with memory switched off there.
 */
export async function buildMemoryKit(input: { provider: string; cwd: string | null | undefined; appSessionId: () => string | null }) {
  const [{ createMemoryTools, createMemorySearchTool, MEMORY_TOOL_INSTRUCTIONS, MEMORY_TOOL_NAMES }, { currentTurnPrompt }] = await Promise.all([
    import('./memory.tools.js'),
    import('./memory.turns.js'),
  ]);
  const projectId = await resolveMemoryProject(input.cwd);
  if (!projectId || !memoryEnabledFor(projectId)) {
    return {
      instructions: [] as string[],
      tools: [] as ReturnType<typeof createMemoryTools>,
      gatewayTools: [] as ReturnType<typeof createMemorySearchTool>[],
      toolNames: [] as string[],
    };
  }
  const index = await memoryConversations.instructionsFor({ appSessionId: input.appSessionId(), cwd: input.cwd });
  const toolCtx = {
    store: memoryStore,
    conversations: memoryConversations,
    appSessionId: input.appSessionId,
    provider: input.provider,
    projectId,
    turnPrompt: () => currentTurnPrompt(input.appSessionId()),
    outside: (sessionId: string) => memorySnapshotsDb.outside(sessionId),
  };
  const tools = createMemoryTools(toolCtx);
  return {
    instructions: [...(index ? [index] : []), MEMORY_TOOL_INSTRUCTIONS],
    tools,
    gatewayTools: [createMemorySearchTool(toolCtx)],
    toolNames: MEMORY_TOOL_NAMES.map((name) => `mcp__naru__${name}`),
  };
}

// ── daily tidy (§5): material from naru's own records ──

/** How often each memory was opened in a conversation (memory_read, and later the [기억: …] tags). */
const USAGE_STATE = 'usage';
type Usage = Record<string, Record<string, { uses: number; last: string }>>;
let usageListening = false;
export function trackMemoryUsage(): void {
  if (usageListening) return;
  usageListening = true;
  void import('./memory.turns.js').then(({ memoryEvents }) => {
    memoryEvents.on('event', (event: { kind: string; projectId: string | null; name: string }) => {
      if (event.kind !== 'read' && event.kind !== 'cited') return;
      const key = event.projectId ?? 'global';
      try {
        const usage = memoryStore.readState<Usage>(USAGE_STATE) as Usage;
        const entry = usage[key]?.[event.name] ?? { uses: 0, last: '' };
        usage[key] = { ...(usage[key] ?? {}), [event.name]: { uses: entry.uses + 1, last: new Date().toISOString().slice(0, 10) } };
        memoryStore.writeState(USAGE_STATE, usage);
      } catch { /* counting never fails a tool */ }
    });
  });
}
export const readMemoryUsage = (): Usage => memoryStore.readState<Usage>(USAGE_STATE) as Usage;

/** The user's own words in a project's conversations since `sinceIso` (work log: all three AIs), newest first. */
export async function projectUserLines(projectId: string, sinceIso: string): Promise<{ day: string; text: string }[]> {
  const [{ workLogDb }, { userWordsOnly }, { localDay }] = await Promise.all([
    import('@/modules/database/index.js'),
    import('./memory.policy.js'),
    import('./memory.store.js'),
  ]);
  const until = new Date().toISOString();
  const byPath = new Map<string, string | null>();
  const lines: { at: string; day: string; text: string }[] = [];
  for (const span of workLogDb.listSessionsBetween(sinceIso, until)) {
    const folder = span.project_path ?? '';
    if (!folder) continue;
    if (!byPath.has(folder)) byPath.set(folder, await resolveMemoryProject(folder));
    if (byPath.get(folder) !== projectId) continue;
    for (const turn of workLogDb.listTurnsBetween(span.session_id, sinceIso, until)) {
      if (turn.started_at < sinceIso) continue;
      const text = userWordsOnly(turn.ask ?? '');
      if (text) lines.push({ at: turn.started_at, day: localDay(new Date(turn.started_at)), text });
    }
  }
  return lines.sort((a, b) => b.at.localeCompare(a.at)).map(({ day, text }) => ({ day, text }));
}

/** Commit titles in a project folder since `sinceIso`, newest first (none without git). */
export async function projectCommitTitles(projectPath: string, sinceIso: string): Promise<string[]> {
  const { execFile } = await import('node:child_process');
  return new Promise((resolve) => {
    execFile('git', ['-C', projectPath, 'log', `--since=${sinceIso}`, '--no-merges', '--format=%s', '-n', '30'], { timeout: 15_000, windowsHide: true }, (error, stdout) => {
      resolve(error ? [] : String(stdout).split('\n').map((line) => line.trim()).filter(Boolean));
    });
  });
}

/**
 * Codex for the tidy, when the summary model (Claude, then Gemini) cannot run (§5.2): one
 * `codex exec` in a read-only sandbox, ephemeral, with the strict answer schema.
 */
export async function runTidyWithCodex(prompt: string, job: { system: string; schema: Record<string, unknown> }): Promise<{ output: unknown; route: string }> {
  const [{ spawn }, fsMod, osMod, pathMod, { strictSchema, withoutNulls }, { resolveCodexSpawnSpec }] = await Promise.all([
    import('node:child_process'),
    import('node:fs'),
    import('node:os'),
    import('node:path'),
    import('./memory.tidy.js'),
    import('@/modules/providers/list/codex/codex-app-server.run.js'),
  ]);
  const dir = fsMod.mkdtempSync(pathMod.join(osMod.tmpdir(), 'naru-memory-tidy-'));
  try {
    const schemaFile = pathMod.join(dir, 'schema.json');
    const outFile = pathMod.join(dir, 'last.txt');
    fsMod.writeFileSync(schemaFile, JSON.stringify(strictSchema(job.schema)));
    const model = process.env.NARU_MEMORY_TIDY_CODEX_MODEL || 'gpt-6.2-sol';
    // stdin closed: `codex exec` reads a piped stdin as more prompt and then writes no answer.
    await new Promise<void>((resolve, reject) => {
      // codex-parity G25: the Codex bundled with naru, as conversations use — PATH may have
      // none, and on Windows a bare `codex` (a .cmd shim) does not start without a shell.
      const spec = resolveCodexSpawnSpec(['exec', '-m', model, '-c', 'model_reasoning_effort="low"', '-c', 'service_tier="fast"', '-s', 'read-only', '--skip-git-repo-check', '--ephemeral', '--output-schema', schemaFile, '-o', outFile, `${job.system}\n\n${prompt}`], process.env);
      const child = spawn(spec.command, spec.args,
        { cwd: dir, env: spec.env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      let stderr = '';
      child.stderr?.on('data', (chunk) => { stderr = (stderr + String(chunk)).slice(-2000); });
      const timer = setTimeout(() => child.kill(), 300_000);
      child.on('error', (error) => { clearTimeout(timer); reject(error); });
      child.on('exit', (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error(`codex exec ended with ${code}: ${stderr.trim().split('\n').slice(-1)[0] ?? ''}`));
      });
    });
    return { output: withoutNulls(JSON.parse(fsMod.readFileSync(outFile, 'utf8'))), route: 'codex' };
  } finally {
    fsMod.rmSync(dir, { recursive: true, force: true });
  }
}

// ── the screen's switches (§4.6) ──
export function setMemoryEnabled(enabled: boolean): void {
  appConfigDb.set(MEMORY_ENABLED_KEY, enabled ? 'true' : 'false');
}
export function setMemoryProjectOff(projectId: string, off: boolean): void {
  const current = new Set(readMemorySettings().offProjects);
  if (off) current.add(projectId);
  else current.delete(projectId);
  appConfigDb.set(MEMORY_OFF_PROJECTS_KEY, JSON.stringify([...current]));
}

/** The project a conversation's memory belongs to: its snapshot, else its folder. */
export async function sessionMemoryProject(sessionId: string): Promise<string | null> {
  const kept = memoryConversations.projectOf(sessionId);
  if (kept) return kept;
  const { sessionsDb } = await import('@/modules/database/index.js');
  return resolveMemoryProject(sessionsDb.getSessionById(sessionId)?.project_path ?? null);
}
