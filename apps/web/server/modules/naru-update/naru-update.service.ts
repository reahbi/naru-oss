import { execFile, execFileSync, spawn, type SpawnOptions } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { createReleaseSource, readReleaseInfo, type ReleaseSource } from './naru-update.release.js';

/**
 * naru: which naru commit runs on this computer, and updating it (Settings >
 * Update). naru's version is the git commit of this clone, not the CloudCLI
 * package version. The hub fetches GitHub; the other computers have no GitHub
 * access and get the missing commits from the hub as a git bundle. The work
 * itself (fast-forward, npm ci when the lockfile changed, build, wait for
 * running turns, restart) is scripts/naru-update.mjs, started detached.
 */

const exec = promisify(execFile);
// Never let git or Git Credential Manager ask for a login (a hidden server has no one to answer).
const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };

export type CommitInfo = { commit: string; date: string; subject: string };
export type UpdateRun = {
  state: 'running' | 'restarting' | 'done' | 'failed';
  step?: string;
  pid?: number;
  /** Identifies one update launch so a Windows conhost.exe wrapper PID does not lock out its own child. */
  runId?: string;
  from?: string | null;
  to?: string | null;
  error?: string | null;
  startedAt?: string;
  finishedAt?: string;
  log?: string[];
  /** The desktop app step (scripts/naru-desktop-update.mjs); missing when an older update script ran. */
  desktop?: { state: string; error?: string; app?: string | null; at?: string } | null;
  /** Why it failed, as a word the screen turns into a sentence (naru.update.errors.<code>). */
  errorCode?: string | null;
  /** 'release' (scripts/naru-release.mjs), 'migrate' (git clone → release install) or a git update. */
  kind?: string;
  /** Download progress of a release update. */
  progress?: { done: number; total: number | null } | null;
};

/**
 * How this computer gets new versions:
 * - release: a release install (versions/<v>/), updated from the signed release feed
 * - dev:     a git clone that follows the hub's committed main (the maintainer's own computers,
 *            NARU_UPDATE_CHANNEL=dev on the hub; the computers under it get its commits as bundles)
 * - git:     a git clone that follows its origin/main (open-source installs from before releases;
 *            one cloned from the public repository moves to a release install on its next update)
 */
export type UpdateChannel = 'release' | 'dev' | 'git';
export type NaruVersion = CommitInfo & {
  /** The commit this server process started from; differs from `commit` until it restarts. */
  runningCommit: string | null;
  restartNeeded: boolean;
  /** Tracked files changed in the clone (an update may not fast-forward). */
  dirty: boolean;
  update: UpdateRun | null;
  kind?: 'git' | 'release';
  channel?: UpdateChannel;
  /** e.g. darwin-arm64: the hub picks the release bundle for this computer. */
  platform?: string;
  /** A release install: its version. */
  release?: { version: string; running: string | null } | null;
  /** A git install from the public repository that its next update moves to a release install. */
  migratable?: boolean;
};

export const TARGET_REF = 'refs/remotes/origin/main';
/** Where scripts/naru-update.mjs puts the tip of a bundle the hub sent (computers that cannot reach GitHub). */
export const RECEIVED_REF = 'refs/naru/update';

const psSingleQuote = (value: string) => `'${String(value).replace(/'/g, "''")}'`;
const winArgQuote = (value: string) => `"${String(value).replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;

/**
 * Windows: a detached Node child loses its parent's headless console (DETACHED_PROCESS),
 * so every grandchild (`git`, `npm ci`, postinstall scripts, `esbuild`, `powershell`)
 * that does not pass `windowsHide` opens a visible terminal window. Spawning `conhost.exe --headless`
 * directly from Node attaches NUL stdio handles which causes conhost to exit immediately;
 * launching it via `Start-Process -WindowStyle Hidden -PassThru` creates a real headless console
 * session (inherited by all grandchildren) and cleanly detaches it from the server's process tree.
 */
export function buildWindowsHeadlessPsCommand(
  command: string,
  args: string[],
  cwd?: string,
  systemRoot = process.env.SystemRoot || 'C:\\Windows',
): string {
  const conhost = path.win32.join(systemRoot, 'System32', 'conhost.exe');
  const argString = ['--headless', winArgQuote(command), ...args.map(winArgQuote)].join(' ');
  const cwdPart = cwd ? ` -WorkingDirectory ${psSingleQuote(cwd)}` : '';
  return `(Start-Process -FilePath ${psSingleQuote(conhost)} -ArgumentList ${psSingleQuote(argString)}${cwdPart} -WindowStyle Hidden -PassThru).Id`;
}

function spawnHiddenDetached(command: string, args: string[], options: SpawnOptions): number | undefined {
  if (process.platform === 'win32') {
    const cwd = typeof options.cwd === 'string' ? options.cwd : undefined;
    const psCommand = buildWindowsHeadlessPsCommand(command, args, cwd);
    try {
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '-'], {
        cwd,
        env: { ...options.env, NARU_LEFT_TREE: '1' },
        input: `${psCommand}\n`,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 15_000,
      }).trim();
      const pid = Number(out.split(/\r?\n/).pop());
      if (Number.isInteger(pid) && pid > 0) return pid;
    } catch {
      // Fallback if PowerShell is unavailable in a minimal test environment.
    }
  }
  const child = spawn(command, args, { ...options, detached: true, windowsHide: true });
  child.unref();
  return child.pid;
}
function readJsonFile(file: string): Record<string, unknown> | null {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>; } catch { return null; }
}
function readTextFile(file: string): string | null {
  try { return fs.readFileSync(file, 'utf8').trim() || null; } catch { return null; }
}

const isAlive = (pid: number | undefined) => {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export function createGit(repo: string) {
  // A clone made from an elevated (admin) shell is owned by Administrators on Windows, and the
  // server runs unelevated: git then refuses it as "dubious ownership" unless it is marked safe.
  const safe = ['-c', `safe.directory=${repo.replace(/\\/g, '/')}`];
  const git = async (...args: string[]) => (await exec('git', [...safe, ...args], { cwd: repo, env: GIT_ENV, timeout: 60_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true })).stdout.trim();
  const tryGit = async (...args: string[]) => {
    try {
      return await git(...args);
    } catch {
      return null;
    }
  };
  return {
    git,
    tryGit,
    async commitInfo(ref: string): Promise<CommitInfo | null> {
      const out = await tryGit('log', '-1', '--format=%H%x1f%cI%x1f%s', ref, '--');
      if (!out) return null;
      const [commit, date, subject] = out.split('\x1f');
      return { commit, date, subject };
    },
    async has(commit: string) {
      return /^[0-9a-f]{7,40}$/i.test(commit) && (await tryGit('cat-file', '-e', `${commit}^{commit}`)) !== null;
    },
    async count(range: string) {
      const out = await tryGit('rev-list', '--count', range);
      return out === null ? null : Number(out);
    },
  };
}

export type NaruUpdateOptions = {
  repo: string;
  dataDir?: string;
  port?: string | number;
  env?: NodeJS.ProcessEnv;
  /** scripts/naru-release-lib.mjs of the running naru (default: the one in `repo`). */
  releaseLibPath?: string;
};

const PUBLIC_REPOSITORY = /github\.com[/:]reahbi\/naru-oss(\.git)?\/?$/i;

export function createNaruUpdate({ repo, dataDir = path.join(os.homedir(), '.cloudcli'), port = process.env.SERVER_PORT || 3001, env = process.env, releaseLibPath = path.join(repo, 'scripts', 'naru-release-lib.mjs') }: NaruUpdateOptions) {
  const gitRepo = createGit(repo);
  const stateFile = path.join(dataDir, 'naru-update.json');
  const script = path.join(repo, 'scripts', 'naru-update.mjs');
  const releaseScript = path.join(repo, 'scripts', 'naru-release.mjs');
  const release = readReleaseInfo(repo);
  const channel: UpdateChannel = release ? 'release' : env.NARU_UPDATE_CHANNEL === 'dev' ? 'dev' : 'git';
  /** The ref that stands for "the latest" in a git install: the hub's own main on the dev channel. */
  const latestRef = channel === 'dev' ? 'refs/heads/main' : TARGET_REF;
  const releaseRoot = release?.root ?? null;
  const releaseSource: ReleaseSource = createReleaseSource({
    libPath: releaseLibPath,
    cacheDir: path.join(releaseRoot ?? dataDir, 'cache'),
    feed: async () => {
      if (env.NARU_RELEASE_FEED) return env.NARU_RELEASE_FEED;
      const saved = releaseRoot ? readJsonFile(path.join(releaseRoot, 'install.json')) : null;
      return (saved?.feed as string | undefined) ?? (await import(pathToFileURL(releaseLibPath).href)).DEFAULT_FEED;
    },
  });
  let runningCommit: string | null = null;
  const runningVersion = release?.info.version ?? null;
  let inFlightFetch: Promise<string | null> | null = null;
  let migratable: boolean | null = null;
  const started = (release ? Promise.resolve(release.info.commit ?? null) : gitRepo.tryGit('rev-parse', 'HEAD')).then((commit) => {
    runningCommit = commit;
  });
  const platform = `${process.platform}-${process.arch}`;

  /** A git clone of the public repository (not the maintainer's private one): it moves to releases. */
  async function isMigratable(): Promise<boolean> {
    if (channel !== 'git') return false;
    if (migratable === null) {
      // The URL as configured (not after url.<x>.insteadOf rewriting).
      const url = await gitRepo.tryGit('config', '--get', 'remote.origin.url');
      migratable = Boolean(url && PUBLIC_REPOSITORY.test(url.trim()) && fs.existsSync(releaseScript));
    }
    return migratable;
  }

  /** The version a release install runs now on disk (`current`) — differs from the running one until it restarts. */
  const currentRelease = () => (releaseRoot ? readTextFile(path.join(releaseRoot, 'current')) : null);

  /** The last run, with a run whose process is gone and never finished shown as failed. */
  function readRun(): UpdateRun | null {
    let run: UpdateRun;
    try {
      run = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as UpdateRun;
    } catch {
      return null;
    }
    if ((run.state === 'running' || run.state === 'restarting') && !isAlive(run.pid)) {
      return run.state === 'restarting' && run.to && (run.to === runningCommit || run.to === runningVersion)
        ? { ...run, state: 'done', step: 'done' }
        : { ...run, state: 'failed', errorCode: run.errorCode || 'stopped', error: run.error || 'the update stopped before it finished' };
    }
    return run;
  }

  async function version(): Promise<NaruVersion> {
    await started;
    if (release) {
      const onDisk = currentRelease() ?? runningVersion;
      return {
        commit: release.info.commit ?? '',
        date: release.info.date ?? '',
        subject: `naru ${runningVersion}`,
        runningCommit,
        restartNeeded: Boolean(onDisk && onDisk !== runningVersion),
        dirty: false,
        update: readRun(),
        kind: 'release',
        channel,
        platform,
        release: { version: onDisk ?? (runningVersion as string), running: runningVersion },
      };
    }
    const head = (await gitRepo.commitInfo('HEAD')) ?? { commit: '', date: '', subject: '' };
    const dirty = Boolean(await gitRepo.tryGit('status', '--porcelain', '--untracked-files=no'));
    return { ...head, runningCommit, restartNeeded: Boolean(runningCommit && head.commit && runningCommit !== head.commit), dirty, update: readRun(), kind: 'git', channel, platform, migratable: await isMigratable() };
  }

  /** origin/main as this clone knows it, after a fetch when asked (the hub; the others cannot reach GitHub). */
  async function target({ fetch = false } = {}): Promise<{ target: (CommitInfo & { version?: string; notes?: string }) | null; fetchError: string | null }> {
    // A release install, or a public git install that moves to one: the latest release is the target.
    if (release || (await isMigratable())) {
      const { manifest, error } = await releaseSource.latest({ force: fetch });
      if (manifest) return { target: { commit: '', date: manifest.date, subject: `naru ${manifest.version}`, version: manifest.version, notes: manifest.notes ?? '' }, fetchError: fetch ? error : null };
      if (release) return { target: null, fetchError: error };
      // No release reachable yet: a public git install keeps following its origin/main.
    }
    let fetchError: string | null = null;
    if (channel === 'dev') fetch = false; // the hub's own main is the latest: nothing to fetch
    if (fetch) {
      if (!inFlightFetch) {
        inFlightFetch = gitRepo.git('fetch', '--quiet', 'origin')
          .then(() => null)
          .catch((error) => String((error as { stderr?: string }).stderr || (error as Error).message).trim().split(/\r?\n/).pop() || 'git fetch failed')
          .finally(() => { inFlightFetch = null; });
      }
      fetchError = await inFlightFetch;
    }
    return { target: await gitRepo.commitInfo(await targetRef()), fetchError };
  }

  /**
   * naru (2026-11-04): the ref that stands for "the latest". A computer that cannot reach GitHub
   * never moves its own origin/main — before the update script also wrote it, such a computer showed
   * "Latest: <Oct 27> · 117 commits ahead of origin" right after the hub had brought it up to
   * date. The tip of the last bundle the hub sent is the newer truth whenever it is ahead.
   */
  async function targetRef(): Promise<string> {
    if (channel === 'dev') return latestRef;
    if (!(await gitRepo.commitInfo(RECEIVED_REF))) return TARGET_REF;
    if (!(await gitRepo.commitInfo(TARGET_REF))) return RECEIVED_REF;
    const behindReceived = await gitRepo.count(`${RECEIVED_REF}..${TARGET_REF}`);
    const aheadOfTarget = await gitRepo.count(`${TARGET_REF}..${RECEIVED_REF}`);
    return behindReceived === 0 && (aheadOfTarget ?? 0) > 0 ? RECEIVED_REF : TARGET_REF;
  }

  /** How far a commit is from the latest (see targetRef), when this clone has it. */
  async function compare(commit: string): Promise<{ behind: number | null; ahead: number | null }> {
    if (release || (await isMigratable())) {
      const { manifest } = await releaseSource.latest();
      if (manifest) {
        if (!release) return { behind: 1, ahead: 0 }; // a git install: the move is the update
        const order = await releaseSource.compare(manifest.version, currentRelease() ?? (runningVersion as string));
        return { behind: order > 0 ? 1 : 0, ahead: order < 0 ? 1 : 0 };
      }
      if (release) return { behind: null, ahead: null };
    }
    const ref = await targetRef();
    if (!commit || !(await gitRepo.has(commit)) || !(await gitRepo.commitInfo(ref))) return { behind: null, ahead: null };
    return { behind: await gitRepo.count(`${commit}..${ref}`), ahead: await gitRepo.count(`${ref}..${commit}`) };
  }

  /** How far a commit is from another one (both must be in this clone). */
  async function between(commit: string, goal: string): Promise<{ behind: number | null; ahead: number | null }> {
    if (!(await gitRepo.has(commit)) || !(await gitRepo.has(goal))) return { behind: null, ahead: null };
    return { behind: await gitRepo.count(`${commit}..${goal}`), ahead: await gitRepo.count(`${goal}..${commit}`) };
  }

  /** The commits another computer is missing, as a bundle file (null when it has them all). */
  async function bundleSince(commit: string): Promise<string | null> {
    const ref = await targetRef();
    if (!(await gitRepo.count(`${commit}..${ref}`))) return null;
    const file = path.join(os.tmpdir(), `naru-update-${process.pid}-${Date.now()}.bundle`);
    if (ref === TARGET_REF) {
      await gitRepo.git('bundle', 'create', file, `${commit}..${TARGET_REF}`);
      return file;
    }
    // The dev channel sends the hub's main. A receiving computer takes the bundle's
    // refs/remotes/origin/main (every naru-update.mjs so far does), so the bundle is made in a
    // throwaway shared copy where that ref points at main — the hub's own origin/main is not moved.
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-dev-bundle-'));
    try {
      const sha = await gitRepo.git('rev-parse', ref);
      await exec('git', ['clone', '--quiet', '--bare', '--shared', repo, temp], { env: GIT_ENV, timeout: 60_000, windowsHide: true });
      await exec('git', ['-C', temp, 'update-ref', TARGET_REF, sha], { env: GIT_ENV, timeout: 60_000, windowsHide: true });
      await exec('git', ['-C', temp, 'bundle', 'create', file, `${commit}..${TARGET_REF}`], { env: GIT_ENV, timeout: 120_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
      return file;
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }

  /**
   * An update is working on this computer. One that only waits for running turns to end does not
   * count: a newer update replaces it (2026-11-22: a run stuck waiting blocked the next one).
   */
  function isBusy() {
    const run = readRun();
    return Boolean(run && (run.state === 'restarting' || (run.state === 'running' && run.step !== 'waiting')));
  }

  /** Starts scripts/naru-update.mjs detached, so it outlives the server it restarts. */
  function start({ ref, bundle, fetch = false, token, releaseFiles, migrate = false }: { ref?: string; bundle?: string; fetch?: boolean; token: string; releaseFiles?: { asset: string; manifest: string; signature: string }; migrate?: boolean }) {
    if (isBusy()) throw Object.assign(new Error('An update is already running on this computer.'), { status: 409 });
    const waiting = readRun();
    if (waiting?.state === 'running' && waiting.step === 'waiting' && isAlive(waiting.pid)) {
      try {
        process.kill(waiting.pid as number);
      } catch {
        /* it just finished */
      }
    }
    const fromFiles = releaseFiles ? ['--asset-file', releaseFiles.asset, '--manifest-file', releaseFiles.manifest, '--sig-file', releaseFiles.signature] : [];
    const [entry, scriptArgs] = release
      ? [releaseScript, ['update', '--root', releaseRoot as string, ...fromFiles]]
      : migrate
        ? [releaseScript, ['migrate', '--repo', repo, ...fromFiles]]
        : [script, bundle ? ['--bundle', bundle] : ['--ref', ref || 'HEAD', ...(fetch ? ['--fetch'] : [])]];
    const runId = randomUUID();
    const pid = spawnHiddenDetached(process.execPath, [entry, ...scriptArgs], {
      cwd: repo,
      stdio: 'ignore',
      // NARU_SERVER_PID: on Windows the script stops this very process; netstat does not always list its port.
      // NARU_SERVER_ARGV/CWD: a server with no service manager is started again the same way.
      env: {
        ...GIT_ENV,
        NARU_UPDATE_TOKEN: token,
        NARU_UPDATE_RUN_ID: runId,
        SERVER_PORT: String(port),
        NARU_SERVER_PID: String(process.pid),
        NARU_SERVER_ARGV: JSON.stringify([process.execPath, ...process.execArgv, ...process.argv.slice(1)]),
        NARU_SERVER_CWD: process.cwd(),
        NARU_UPDATE_DATA_DIR: dataDir,
      },
    });
    // The script writes its own state; this only covers the moment before it does.
    // On Windows spawnHiddenDetached runs PowerShell synchronously (~0.5-1s), so the child may
    // already have written its real PID and progress under the same runId — never clobber it.
    fs.mkdirSync(dataDir, { recursive: true });
    const existing = readJsonFile(stateFile);
    if (existing?.runId !== runId) {
      fs.writeFileSync(stateFile, JSON.stringify({ state: 'running', step: 'start', pid, runId, startedAt: new Date().toISOString(), log: [] }));
    }
  }

  /**
   * naru (2026-11-28): an update made by an update script from before the desktop step (the one on
   * disk when the update started) restarted the server into this commit but left the desktop app
   * on its old code. Brings the app along once, from the new code. Updates made by a newer script
   * record `desktop` themselves, so this does nothing for them.
   */
  async function finishDesktop() {
    await started;
    if (release) return false; // release updates bring the app along themselves
    let run: UpdateRun;
    try {
      run = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as UpdateRun;
    } catch {
      return false;
    }
    if (!run || 'desktop' in run || !run.to || run.to !== runningCommit) return false;
    if (!(run.state === 'done' || (run.state === 'restarting' && !isAlive(run.pid)))) return false;
    const desktopScript = path.join(repo, 'scripts', 'naru-desktop-update.mjs');
    if (process.env.NARU_DESKTOP_UPDATE === '0' || !fs.existsSync(desktopScript)) return false;
    const settled: UpdateRun = run.state === 'restarting'
      ? { ...run, state: 'done', step: 'done', finishedAt: run.finishedAt ?? new Date().toISOString() }
      : run;
    fs.writeFileSync(stateFile, JSON.stringify({ ...settled, desktop: { state: 'running', at: new Date().toISOString() } }, null, 2));
    spawnHiddenDetached(process.execPath, [desktopScript, '--record'], {
      cwd: repo,
      stdio: 'ignore',
      env: { ...GIT_ENV, NARU_UPDATE_DATA_DIR: dataDir },
    });
    return true;
  }

  /** Whether this install is release-based (it then takes release bundles from the hub, not git bundles). */
  const kind = () => (release ? 'release' : 'git') as 'release' | 'git';

  return { version, target, compare, between, bundleSince, start, isBusy, readRun, finishDesktop, channel, kind, releaseSource, isMigratable, platform };
}

export type NaruUpdate = ReturnType<typeof createNaruUpdate>;
