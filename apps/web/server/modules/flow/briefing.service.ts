import { promises as fs } from 'node:fs';
import path from 'node:path';

import { appConfigDb, briefingDb, projectsDb, sessionsDb, workLogDb } from '@/modules/database/index.js';
import type { BriefingRow } from '@/modules/database/index.js';
import { resolveOwnerLanguage } from '@/modules/user/user-language.js';
import { tr } from '@/shared/i18n/index.js';

import {
  composeBriefing,
  isBriefingDue,
  localDate,
  normalizeBriefingSettings,
  scheduledAt,
  BRIEFING_CATCH_UP_MS,
  type BriefingInput,
  type BriefingMine,
  type BriefingProject,
  type BriefingSchedule,
  type BriefingSettings,
} from './briefing.compose.js';
import type { ComputerDigest, OverallDigest, ProjectDigest } from './day-digest.service.js';
import { dayRange, sessionStatus, type BoardSnapshot } from './flow.routes.js';

/**
 * naru (M11, docs/specs/everyday-flow.md §5.9): the morning briefing, made on
 * the hub at the set time (default 08:00).
 *
 * What it says comes from what is already written — the day before's digests
 * (frozen after 04:00 by `closeDay`), every computer's own day (the hub does
 * not merge digests, so it asks each computer for its `/api/flow/digest` and
 * `/api/flow/day`), who is waiting now, what ended overnight and today's
 * schedules. No model is called. The script is spoken once with the same
 * voice as the voice replies and kept as an asset; connected clients hear
 * about it over the websocket (the phone has no FCM).
 */

export type BriefingComputer = { id: string; name: string };

export type BriefingEvent = { kind: 'briefing_ready'; date: string; madeAt: string; asset: string | null; longAsset: string | null };

export type BriefingDependencies = {
  now?: () => number;
  /** Only the hub makes the briefing (it is the one with the voice and every computer in view). */
  isHub: () => boolean;
  remoteComputers: () => BriefingComputer[];
  /** This computer's name (kept as written in the script). */
  localName?: () => string;
  remoteJson: (computer: BriefingComputer, remotePath: string) => Promise<unknown>;
  /** The board card of a session naru ran here (for "내 차례"). */
  boardSnapshot: (sessionId: string) => BoardSnapshot;
  /** Session ids here with a question or approval open right now. */
  awaitingIds: () => string[];
  /** TTS (mp3); null when this computer has no voice backend. */
  synthesize: ((script: string) => Promise<Buffer>) | null;
  assetsDir: string;
  broadcast: (event: BriefingEvent) => void;
  log?: (message: string, detail?: Record<string, unknown>) => void;
};

const SETTINGS_KEY = 'flow.briefing';
const MAX_AUDIO_ATTEMPTS = 3;
const TICK_MS = 30_000;

export function readBriefingSettings(): BriefingSettings {
  try {
    return normalizeBriefingSettings(JSON.parse(appConfigDb.get(SETTINGS_KEY) ?? '{}') as Partial<BriefingSettings>);
  } catch {
    return normalizeBriefingSettings(null);
  }
}

export function writeBriefingSettings(value: Partial<BriefingSettings>): BriefingSettings {
  const next = normalizeBriefingSettings({ ...readBriefingSettings(), ...value });
  appConfigDb.set(SETTINGS_KEY, JSON.stringify(next));
  return next;
}

export const briefingAssetName = (date: string, long = false) => `naru-briefing-${date}${long ? '-long' : ''}.mp3`;

function parse<T>(value: string | null | undefined): T | null {
  try {
    return value ? (JSON.parse(value) as T) : null;
  } catch {
    return null;
  }
}

/** A project folder's last part, from a path of either kind (another computer may be Windows). */
const folderName = (projectPath: string) => projectPath.split(/[\\/]/).filter(Boolean).pop() ?? projectPath;
const localProjectName = (projectPath: string) => projectsDb.getProjectPath(projectPath)?.custom_project_name || path.basename(projectPath) || folderName(projectPath);

const firstSentence = (text: string | null | undefined) => {
  const value = (text ?? '').trim();
  const end = value.search(/[.!?。](\s|$)/);
  return end >= 0 ? value.slice(0, end + 1) : value;
};

/** Rows of another computer's `/api/flow/day`, as far as the briefing reads them. */
type RemoteDayRow = {
  sessionId?: string;
  title?: string | null;
  projectPath?: string | null;
  projectName?: string | null;
  turnCount?: number;
  status?: string;
  waiting?: string | null;
  done?: boolean;
  latest?: { head?: string | null; preview?: string | null; outcome?: string; endedAt?: string } | null;
};

type Gathered = {
  overallSentence: string | null;
  sentences: string[];
  projects: BriefingProject[];
  mine: Map<string, BriefingMine>;
  overnight: Set<string>;
  schedules: BriefingSchedule[];
  offline: string[];
};

export function createMorningBriefing(dependencies: BriefingDependencies) {
  const now = dependencies.now ?? Date.now;
  const log = dependencies.log ?? ((message, detail) => console.log(message, detail ?? ''));
  let running: Promise<BriefingRow | null> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  /** The moments the briefing talks about. */
  function moments(at: number) {
    const date = localDate(at);
    const today = new Date(at);
    const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
    const endOfDay = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1).getTime();
    const yesterday = dayRange(localDate(midnight - 12 * 60 * 60 * 1000))!;
    const todayRange = dayRange(date)!;
    return { date, midnight: new Date(midnight).toISOString(), endOfDay: new Date(endOfDay).toISOString(), nowIso: new Date(at).toISOString(), yesterday, today: todayRange };
  }

  function gatherLocal(at: number, into: Gathered) {
    const m = moments(at);
    const overall = parse<OverallDigest>(workLogDb.getDayDigest('overall', m.yesterday.date)?.data);
    const computer = parse<ComputerDigest>(workLogDb.getDayDigest('computer', m.yesterday.date)?.data);
    // The hub's "오늘 전체" already speaks for every computer; this computer's own day comes next.
    if (overall?.sentence) into.overallSentence = overall.sentence;
    if (computer?.sentence) into.sentences.unshift(computer.sentence);

    const byProject = new Map<string, { activity: number; best: { sessionId: string; turns: number } | null }>();
    for (const span of workLogDb.listSessionsBetween(m.yesterday.from, m.yesterday.to)) {
      const projectPath = sessionsDb.getSessionById(span.session_id)?.project_path ?? span.project_path;
      if (!projectPath) continue;
      const entry = byProject.get(projectPath) ?? { activity: 0, best: null };
      entry.activity += Number(span.turn_count) || 0;
      if (!entry.best || span.turn_count > entry.best.turns) entry.best = { sessionId: span.session_id, turns: span.turn_count };
      byProject.set(projectPath, entry);
    }
    for (const [projectPath, entry] of byProject) {
      const fromComputer = computer?.projects.find((project) => project.projectPath === projectPath)?.line;
      const fromProject = firstSentence(parse<ProjectDigest>(workLogDb.getDayDigest(`project:${projectPath}`, m.yesterday.date)?.data)?.sentence);
      const best = entry.best ? workLogDb.getDigest(entry.best.sessionId) : null;
      const title = entry.best ? sessionsDb.getSessionById(entry.best.sessionId)?.custom_name : null;
      into.projects.push({ name: localProjectName(projectPath), computerName: null, line: fromComputer || fromProject || best?.status_line || best?.title || title || '', activity: entry.activity });
    }

    // 내 차례 ("my turn") = a question or approval open now (everyday-flow §5.3), not a "confirm" at the end of a turn.
    const add = (sessionId: string, kind: BriefingMine['kind']) => {
      if (into.mine.has(`local:${sessionId}`)) return;
      const title = sessionsDb.getSessionById(sessionId)?.custom_name || workLogDb.getDigest(sessionId)?.title || null;
      into.mine.set(`local:${sessionId}`, { title, kind, computerName: null });
    };
    for (const range of [m.yesterday, m.today]) {
      for (const span of workLogDb.listSessionsBetween(range.from, range.to)) {
        const { status, waiting } = sessionStatus(workLogDb.getLastTurn(span.session_id), dependencies.boardSnapshot(span.session_id), at);
        if (status === 'mine' && (waiting === 'question' || waiting === 'approval')) add(span.session_id, waiting);
      }
    }
    for (const sessionId of dependencies.awaitingIds()) {
      add(sessionId, dependencies.boardSnapshot(sessionId)?.waitingKind === 'question' ? 'question' : 'approval');
    }

    for (const span of workLogDb.listSessionsBetween(m.midnight, m.nowIso)) {
      const last = workLogDb.getLastTurn(span.session_id);
      if (last && last.outcome === 'done' && last.ended_at >= m.midnight && last.ended_at <= m.nowIso) into.overnight.add(`local:${span.session_id}`);
    }

    for (const row of briefingDb.listPendingSchedulesBetween(m.nowIso, m.endOfDay)) {
      const options = parse<Record<string, unknown>>(row.options) ?? {};
      // Limit resumes and turn recovery are the server's own rows (rate-limit-resume `naruAuto`), not the user's plans.
      if (typeof options.naruAuto === 'string' && options.naruAuto) continue;
      into.schedules.push({ at: row.scheduled_for, content: row.content, computerName: null });
    }
  }

  async function gatherRemote(computer: BriefingComputer, at: number, into: Gathered, lang: string) {
    const m = moments(at);
    const ask = (remotePath: string) => dependencies.remoteJson(computer, remotePath);
    // build=0 / summarize=0: read what is there, never start a model call over there for this.
    const [digestView, yesterdayDay, todayDay, status, schedules] = await Promise.allSettled([
      ask(`/api/flow/digest?scope=computer&date=${m.yesterday.date}&build=0`),
      ask(`/api/flow/day?date=${m.yesterday.date}&summarize=0`),
      ask(`/api/flow/day?date=${m.today.date}&summarize=0`),
      ask('/api/computer/status?scope=local'),
      ask('/api/scheduled-messages'),
    ]);
    if (digestView.status === 'rejected' && yesterdayDay.status === 'rejected' && todayDay.status === 'rejected') {
      into.offline.push(computer.name);
      return;
    }
    const value = <T>(result: PromiseSettledResult<unknown>): T | null => (result.status === 'fulfilled' ? (result.value as T) : null);
    const digest = value<{ digest?: ComputerDigest | null }>(digestView)?.digest ?? null;
    const yesterdayRows = value<{ sessions?: RemoteDayRow[] }>(yesterdayDay)?.sessions ?? [];
    const todayRows = value<{ sessions?: RemoteDayRow[] }>(todayDay)?.sessions ?? [];
    if (digest?.sentence) into.sentences.push(tr(lang, 'briefing.computerSentence', { name: computer.name, sentence: digest.sentence }));

    const byProject = new Map<string, { name: string; activity: number; best: RemoteDayRow | null }>();
    for (const row of yesterdayRows) {
      const key = row.projectPath ?? row.projectName ?? '';
      if (!key) continue;
      const entry = byProject.get(key) ?? { name: row.projectName || folderName(key), activity: 0, best: null };
      entry.activity += Number(row.turnCount) || 0;
      if (!entry.best || (Number(row.turnCount) || 0) > (Number(entry.best.turnCount) || 0)) entry.best = row;
      byProject.set(key, entry);
    }
    for (const project of digest?.projects ?? []) {
      if (!byProject.has(project.projectPath)) byProject.set(project.projectPath, { name: folderName(project.projectPath), activity: 1, best: null });
    }
    for (const [key, entry] of byProject) {
      const line = digest?.projects.find((project) => project.projectPath === key)?.line || entry.best?.latest?.head || entry.best?.title || '';
      into.projects.push({ name: entry.name, computerName: computer.name, line, activity: entry.activity });
    }

    const titles = new Map<string, string | null>();
    for (const row of [...yesterdayRows, ...todayRows]) {
      if (!row.sessionId) continue;
      titles.set(row.sessionId, row.title ?? null);
      if (row.status === 'mine' && (row.waiting === 'question' || row.waiting === 'approval')) {
        into.mine.set(`${computer.id}:${row.sessionId}`, { title: row.title ?? null, kind: row.waiting, computerName: computer.name });
      }
      if (row.latest?.outcome === 'done' && row.latest.endedAt && row.latest.endedAt >= m.midnight && row.latest.endedAt <= m.nowIso) into.overnight.add(`${computer.id}:${row.sessionId}`);
    }
    for (const sessionId of value<{ sessionsAwaitingApproval?: string[] }>(status)?.sessionsAwaitingApproval ?? []) {
      const key = `${computer.id}:${sessionId}`;
      if (!into.mine.has(key)) into.mine.set(key, { title: titles.get(sessionId) ?? null, kind: null, computerName: computer.name });
    }

    const pending = value<{ data?: Array<{ status?: string; scheduledFor?: string; content?: string; options?: Record<string, unknown> }> }>(schedules)?.data ?? [];
    for (const row of Array.isArray(pending) ? pending : []) {
      if (row.status !== 'pending' || typeof row.scheduledFor !== 'string' || row.scheduledFor < m.nowIso || row.scheduledFor >= m.endOfDay) continue;
      if (typeof row.options?.naruAuto === 'string' && row.options.naruAuto) continue;
      into.schedules.push({ at: row.scheduledFor, content: String(row.content ?? ''), computerName: computer.name });
    }
  }

  /** Everything the script is made from, from this computer and every other one that answers. */
  async function gather(at: number): Promise<BriefingInput> {
    const lang = resolveOwnerLanguage();
    const into: Gathered = { overallSentence: null, sentences: [], projects: [], mine: new Map(), overnight: new Set(), schedules: [], offline: [] };
    gatherLocal(at, into);
    await Promise.all(dependencies.remoteComputers().map((computer) => gatherRemote(computer, at, into, lang).catch(() => { into.offline.push(computer.name); })));
    return {
      date: localDate(at),
      // The overall sentence (when the hub made one) speaks for all; otherwise this computer's first, then the others'.
      yesterdaySentences: into.overallSentence ? [into.overallSentence] : into.sentences,
      projects: into.projects,
      offline: into.offline,
      mine: [...into.mine.values()],
      finishedOvernight: into.overnight.size,
      schedules: into.schedules,
      keepNames: [dependencies.localName?.() ?? '', ...dependencies.remoteComputers().map((computer) => computer.name)].filter(Boolean),
      language: lang,
    };
  }

  async function renderAudio(row: BriefingRow): Promise<BriefingRow> {
    if (!dependencies.synthesize) {
      briefingDb.saveAudio(row.date, { asset: null, longAsset: null, error: 'no voice backend' });
      return briefingDb.get(row.date)!;
    }
    await fs.mkdir(dependencies.assetsDir, { recursive: true });
    const speak = async (script: string, long: boolean) => {
      const name = briefingAssetName(row.date, long);
      await fs.writeFile(path.join(dependencies.assetsDir, name), await dependencies.synthesize!(script));
      return name;
    };
    let asset: string | null = null;
    let longAsset: string | null = null;
    let error: string | null = null;
    try {
      asset = await speak(row.script, false);
      // The long one is "더 자세히": the short one is still worth having when only it worked.
      longAsset = await speak(row.long_script, true).catch((longError) => {
        error = `long: ${String((longError as Error)?.message || longError).slice(0, 200)}`;
        return null;
      });
    } catch (shortError) {
      error = String((shortError as Error)?.message || shortError).slice(0, 200);
    }
    briefingDb.saveAudio(row.date, { asset, longAsset, error });
    return briefingDb.get(row.date)!;
  }

  function announce(row: BriefingRow) {
    dependencies.broadcast({ kind: 'briefing_ready', date: row.date, madeAt: row.made_at, asset: row.asset, longAsset: row.long_asset });
  }

  /** Makes (or makes again) the day's briefing: script, audio, row, signal. One at a time. */
  function build(options: { audio?: boolean } = {}): Promise<BriefingRow | null> {
    if (running) return running;
    running = (async () => {
      const started = now();
      const input = await gather(started);
      const { script, longScript } = composeBriefing(input);
      const madeAt = new Date(now()).toISOString();
      briefingDb.save({ date: input.date, script, long_script: longScript, asset: null, long_asset: null, audio_error: null, audio_attempts: 0, input: JSON.stringify(input), made_at: madeAt });
      let row = briefingDb.get(input.date)!;
      if (options.audio !== false) row = await renderAudio(row);
      announce(row);
      log('[flow] morning briefing made', { date: row.date, chars: row.script.length, longChars: row.long_script.length, asset: row.asset, offline: input.offline, audioError: row.audio_error, ms: now() - started });
      return row;
    })().finally(() => { running = null; });
    return running;
  }

  /** The job: once a minute-ish on the hub; makes today's when due, retries audio that failed. */
  async function tick(): Promise<BriefingRow | null> {
    if (!dependencies.isHub() || running) return null;
    const settings = readBriefingSettings();
    const at = now();
    const date = localDate(at);
    const row = briefingDb.get(date);
    if (isBriefingDue(settings, at, Boolean(row))) return build();
    const inWindow = at >= scheduledAt(settings, at) && at < scheduledAt(settings, at) + BRIEFING_CATCH_UP_MS;
    if (row && !row.asset && dependencies.synthesize && settings.enabled && inWindow && row.audio_attempts < MAX_AUDIO_ATTEMPTS) {
      running = renderAudio(row).then((next) => { if (next.asset) announce(next); return next; }).finally(() => { running = null; });
      return running;
    }
    return null;
  }

  return {
    gather,
    build,
    tick,
    get: (date: string) => briefingDb.get(date),
    isHub: () => dependencies.isHub(),
    start() {
      if (timer) return;
      const run = () => { void tick().catch((error) => log('[flow] morning briefing failed', { error: error instanceof Error ? error.message : String(error) })); };
      timer = setInterval(run, TICK_MS);
      timer.unref?.();
      setTimeout(run, 20_000).unref?.();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

export type MorningBriefing = ReturnType<typeof createMorningBriefing>;
