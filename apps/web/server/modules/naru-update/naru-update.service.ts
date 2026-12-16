import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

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
  from?: string | null;
  to?: string | null;
  error?: string | null;
  startedAt?: string;
  finishedAt?: string;
  log?: string[];
  /** The desktop app step (scripts/naru-desktop-update.mjs); missing when an older update script ran. */
  desktop?: { state: string; error?: string; app?: string | null; at?: string } | null;
};
export type NaruVersion = CommitInfo & {
  /** The commit this server process started from; differs from `commit` until it restarts. */
  runningCommit: string | null;
  restartNeeded: boolean;
  /** Tracked files changed in the clone (an update may not fast-forward). */
  dirty: boolean;
  update: UpdateRun | null;
};

export const TARGET_REF = 'refs/remotes/origin/main';
/** Where scripts/naru-update.mjs puts the tip of a bundle the hub sent (computers that cannot reach GitHub). */
export const RECEIVED_REF = 'refs/naru/update';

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
};

export function createNaruUpdate({ repo, dataDir = path.join(os.homedir(), '.cloudcli'), port = process.env.SERVER_PORT || 3001 }: NaruUpdateOptions) {
  const gitRepo = createGit(repo);
  const stateFile = path.join(dataDir, 'naru-update.json');
  const script = path.join(repo, 'scripts', 'naru-update.mjs');
  let runningCommit: string | null = null;
  let inFlightFetch: Promise<string | null> | null = null;
  const started = gitRepo.tryGit('rev-parse', 'HEAD').then((commit) => {
    runningCommit = commit;
  });

  /** The last run, with a run whose process is gone and never finished shown as failed. */
  function readRun(): UpdateRun | null {
    let run: UpdateRun;
    try {
      run = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as UpdateRun;
    } catch {
      return null;
    }
    if ((run.state === 'running' || run.state === 'restarting') && !isAlive(run.pid)) {
      return run.state === 'restarting' && run.to && run.to === runningCommit
        ? { ...run, state: 'done', step: 'done' }
        : { ...run, state: 'failed', error: run.error || 'the update stopped before it finished' };
    }
    return run;
  }

  async function version(): Promise<NaruVersion> {
    await started;
    const head = (await gitRepo.commitInfo('HEAD')) ?? { commit: '', date: '', subject: '' };
    const dirty = Boolean(await gitRepo.tryGit('status', '--porcelain', '--untracked-files=no'));
    return { ...head, runningCommit, restartNeeded: Boolean(runningCommit && head.commit && runningCommit !== head.commit), dirty, update: readRun() };
  }

  /** origin/main as this clone knows it, after a fetch when asked (the hub; the others cannot reach GitHub). */
  async function target({ fetch = false } = {}): Promise<{ target: CommitInfo | null; fetchError: string | null }> {
    let fetchError: string | null = null;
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
    if (!(await gitRepo.commitInfo(RECEIVED_REF))) return TARGET_REF;
    if (!(await gitRepo.commitInfo(TARGET_REF))) return RECEIVED_REF;
    const behindReceived = await gitRepo.count(`${RECEIVED_REF}..${TARGET_REF}`);
    const aheadOfTarget = await gitRepo.count(`${TARGET_REF}..${RECEIVED_REF}`);
    return behindReceived === 0 && (aheadOfTarget ?? 0) > 0 ? RECEIVED_REF : TARGET_REF;
  }

  /** How far a commit is from the latest (see targetRef), when this clone has it. */
  async function compare(commit: string): Promise<{ behind: number | null; ahead: number | null }> {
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
    if (!(await gitRepo.count(`${commit}..${TARGET_REF}`))) return null;
    const file = path.join(os.tmpdir(), `naru-update-${process.pid}-${Date.now()}.bundle`);
    await gitRepo.git('bundle', 'create', file, `${commit}..${TARGET_REF}`);
    return file;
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
  function start({ ref, bundle, fetch = false, token }: { ref?: string; bundle?: string; fetch?: boolean; token: string }) {
    if (isBusy()) throw Object.assign(new Error('An update is already running on this computer.'), { status: 409 });
    const waiting = readRun();
    if (waiting?.state === 'running' && waiting.step === 'waiting' && isAlive(waiting.pid)) {
      try {
        process.kill(waiting.pid as number);
      } catch {
        /* it just finished */
      }
    }
    const scriptArgs = bundle ? ['--bundle', bundle] : ['--ref', ref || 'HEAD', ...(fetch ? ['--fetch'] : [])];
    const child = spawn(process.execPath, [script, ...scriptArgs], {
      cwd: repo,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      // NARU_SERVER_PID: on Windows the script stops this very process; netstat does not always list its port.
      env: { ...GIT_ENV, NARU_UPDATE_TOKEN: token, SERVER_PORT: String(port), NARU_SERVER_PID: String(process.pid) },
    });
    child.unref();
    // The script writes its own state; this only covers the moment before it does.
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify({ state: 'running', step: 'start', pid: child.pid, startedAt: new Date().toISOString(), log: [] }));
  }

  /**
   * naru (2026-11-28): an update made by an update script from before the desktop step (the one on
   * disk when the update started) restarted the server into this commit but left the desktop app
   * on its old code. Brings the app along once, from the new code. Updates made by a newer script
   * record `desktop` themselves, so this does nothing for them.
   */
  async function finishDesktop() {
    await started;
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
    const child = spawn(process.execPath, [desktopScript, '--record'], {
      cwd: repo,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...GIT_ENV, NARU_UPDATE_DATA_DIR: dataDir },
    });
    child.unref();
    return true;
  }

  return { version, target, compare, between, bundleSince, start, isBusy, readRun, finishDesktop };
}

export type NaruUpdate = ReturnType<typeof createNaruUpdate>;
