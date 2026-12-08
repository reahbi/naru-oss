import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { AppError } from '@/shared/utils.js';

import type { ExecResult, RunCommandFn } from './github-auth.service.js';

export type InstallToolName = 'git' | 'gh';

export type ToolInstallPlanStep = {
  tool: InstallToolName;
  command: string;
  args: string[];
  label: string;
};

export type ToolInstallJobState = 'running' | 'completed' | 'failed';

export type ToolInstallStatus = {
  jobId: string;
  status: ToolInstallJobState;
  step: string;
  log: string;
  installedTools: InstallToolName[];
  gitInstalled: boolean;
  ghInstalled: boolean;
  error: string | null;
  manualHint: string | null;
};

export type GithubToolsInstallDependencies = {
  runCommand: RunCommandFn;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  fileExists: (targetPath: string) => Promise<boolean>;
  onInstalled: () => void;
  now: () => number;
};

const JOB_RETENTION_MS = 15 * 60_000;

/**
 * Common install locations checked when a tool was just installed while the
 * naru server process is already running (before PATH refreshes).
 */
export function candidateToolPaths(
  tool: InstallToolName,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  if (platform === 'darwin') {
    return tool === 'gh'
      ? ['/opt/homebrew/bin/gh', '/usr/local/bin/gh']
      : ['/opt/homebrew/bin/git', '/usr/local/bin/git', '/usr/bin/git'];
  }
  if (platform === 'win32') {
    const programFiles = env.ProgramFiles || 'C:\\Program Files';
    const localAppData = env.LOCALAPPDATA || '';
    if (tool === 'gh') {
      return [
        path.win32.join(programFiles, 'GitHub CLI', 'gh.exe'),
        ...(localAppData ? [path.win32.join(localAppData, 'Programs', 'GitHub CLI', 'gh.exe')] : []),
      ];
    }
    return [
      path.win32.join(programFiles, 'Git', 'cmd', 'git.exe'),
      path.win32.join(programFiles, 'Git', 'bin', 'git.exe'),
      ...(localAppData ? [path.win32.join(localAppData, 'Programs', 'Git', 'cmd', 'git.exe')] : []),
    ];
  }
  return tool === 'gh'
    ? ['/usr/bin/gh', '/usr/local/bin/gh']
    : ['/usr/bin/git', '/usr/local/bin/git'];
}

export async function resolveToolExecutable(
  tool: InstallToolName,
  deps: {
    runCommand: RunCommandFn;
    platform: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    fileExists?: (targetPath: string) => Promise<boolean>;
  },
): Promise<string | null> {
  try {
    const direct = await deps.runCommand(tool, ['--version'], { timeoutMs: 4_000 });
    if (direct.code === 0) return tool;
  } catch {
    // Try known install locations next.
  }

  const exists = deps.fileExists ?? (async (targetPath: string) => {
    try {
      await fs.access(targetPath);
      return true;
    } catch {
      return false;
    }
  });

  for (const candidate of candidateToolPaths(tool, deps.platform, deps.env ?? process.env)) {
    if (await exists(candidate)) {
      try {
        const res = await deps.runCommand(candidate, ['--version'], { timeoutMs: 4_000 });
        if (res.code === 0) return candidate;
      } catch {
        // Keep checking other candidates.
      }
    }
  }
  return null;
}

export function createGithubToolsInstaller(dependencies: GithubToolsInstallDependencies) {
  const jobs = new Map<string, ToolInstallStatus & { updatedAt: number }>();

  function pruneJobs(): void {
    const now = dependencies.now();
    for (const [id, job] of jobs.entries()) {
      if (job.status !== 'running' && now - job.updatedAt > JOB_RETENTION_MS) {
        jobs.delete(id);
      }
    }
  }

  async function commandAvailable(command: string): Promise<boolean> {
    try {
      const res = await dependencies.runCommand(command, ['--version'], { timeoutMs: 4_000 });
      return res.code === 0;
    } catch {
      return false;
    }
  }

  async function buildInstallPlan(
    missing: InstallToolName[],
  ): Promise<{ steps: ToolInstallPlanStep[]; manualHint: string | null }> {
    const steps: ToolInstallPlanStep[] = [];
    if (dependencies.platform === 'darwin') {
      const brewPath = (await commandAvailable('brew'))
        ? 'brew'
        : (await dependencies.fileExists('/opt/homebrew/bin/brew'))
          ? '/opt/homebrew/bin/brew'
          : (await dependencies.fileExists('/usr/local/bin/brew'))
            ? '/usr/local/bin/brew'
            : null;
      if (!brewPath) {
        return {
          steps: [],
          manualHint: '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)" && brew install git gh',
        };
      }
      if (missing.includes('git')) {
        steps.push({ tool: 'git', command: brewPath, args: ['install', 'git'], label: 'Installing Git…' });
      }
      if (missing.includes('gh')) {
        steps.push({ tool: 'gh', command: brewPath, args: ['install', 'gh'], label: 'Installing GitHub CLI…' });
      }
      return { steps, manualHint: 'brew install git gh' };
    }

    if (dependencies.platform === 'win32') {
      const hasWinget = await commandAvailable('winget');
      if (!hasWinget) {
        return {
          steps: [],
          manualHint: 'winget install --id Git.Git -e && winget install --id GitHub.cli -e',
        };
      }
      if (missing.includes('git')) {
        steps.push({
          tool: 'git',
          command: 'winget',
          args: ['install', '--id', 'Git.Git', '-e', '--source', 'winget', '--accept-source-agreements', '--accept-package-agreements'],
          label: 'Installing Git…',
        });
      }
      if (missing.includes('gh')) {
        steps.push({
          tool: 'gh',
          command: 'winget',
          args: ['install', '--id', 'GitHub.cli', '-e', '--source', 'winget', '--accept-source-agreements', '--accept-package-agreements'],
          label: 'Installing GitHub CLI…',
        });
      }
      return { steps, manualHint: 'winget install --id Git.Git -e && winget install --id GitHub.cli -e' };
    }

    // Linux: try non-interactive sudo apt-get if available; otherwise return copyable command.
    const hasApt = await commandAvailable('apt-get');
    if (hasApt) {
      const sudoCheck = await dependencies.runCommand('sudo', ['-n', 'true'], { timeoutMs: 3_000 }).catch((): ExecResult => ({ code: 1, stdout: '', stderr: '' }));
      if (sudoCheck.code === 0) {
        if (missing.includes('git')) {
          steps.push({ tool: 'git', command: 'sudo', args: ['-n', 'apt-get', 'install', '-y', 'git'], label: 'Installing Git…' });
        }
        if (missing.includes('gh')) {
          steps.push({ tool: 'gh', command: 'sudo', args: ['-n', 'apt-get', 'install', '-y', 'gh'], label: 'Installing GitHub CLI…' });
        }
        return { steps, manualHint: 'sudo apt-get update && sudo apt-get install -y git gh' };
      }
    }
    return {
      steps: [],
      manualHint: 'sudo apt-get update && sudo apt-get install -y git gh',
    };
  }

  async function startInstall(requestedTools?: InstallToolName[]): Promise<ToolInstallStatus> {
    pruneJobs();

    // Reuse an already-running install job instead of starting two package managers at once.
    for (const existing of jobs.values()) {
      if (existing.status === 'running') {
        const { updatedAt: _, ...snapshot } = existing;
        return snapshot;
      }
    }

    const targets: InstallToolName[] = requestedTools?.length ? requestedTools : ['git', 'gh'];
    const [gitBin, ghBin] = await Promise.all([
      resolveToolExecutable('git', dependencies),
      resolveToolExecutable('gh', dependencies),
    ]);

    const missing: InstallToolName[] = [];
    if (targets.includes('git') && !gitBin) missing.push('git');
    if (targets.includes('gh') && !ghBin) missing.push('gh');

    const jobId = randomUUID();
    if (missing.length === 0) {
      const done: ToolInstallStatus = {
        jobId,
        status: 'completed',
        step: 'Already installed',
        log: '',
        installedTools: [],
        gitInstalled: Boolean(gitBin),
        ghInstalled: Boolean(ghBin),
        error: null,
        manualHint: null,
      };
      jobs.set(jobId, { ...done, updatedAt: dependencies.now() });
      return done;
    }

    const plan = await buildInstallPlan(missing);
    if (plan.steps.length === 0) {
      const failed: ToolInstallStatus = {
        jobId,
        status: 'failed',
        step: 'Automatic install unavailable',
        log: '',
        installedTools: [],
        gitInstalled: Boolean(gitBin),
        ghInstalled: Boolean(ghBin),
        error: 'Automatic installer (Homebrew / winget / non-interactive apt) is not available on this computer.',
        manualHint: plan.manualHint,
      };
      jobs.set(jobId, { ...failed, updatedAt: dependencies.now() });
      return failed;
    }

    const job: ToolInstallStatus & { updatedAt: number } = {
      jobId,
      status: 'running',
      step: plan.steps[0].label,
      log: '',
      installedTools: [],
      gitInstalled: Boolean(gitBin),
      ghInstalled: Boolean(ghBin),
      error: null,
      manualHint: plan.manualHint,
      updatedAt: dependencies.now(),
    };
    jobs.set(jobId, job);

    void (async () => {
      try {
        for (const step of plan.steps) {
          job.step = step.label;
          job.updatedAt = dependencies.now();
          const res = await dependencies.runCommand(step.command, step.args, {
            timeoutMs: 5 * 60_000,
          });
          const output = `${res.stdout}\n${res.stderr}`.trim().slice(-400);
          if (output) job.log = output;
          if (res.code !== 0) {
            throw new Error(output || `${step.command} exited with code ${res.code}`);
          }
          job.installedTools = [...job.installedTools, step.tool];
          job.updatedAt = dependencies.now();
        }

        const [afterGit, afterGh] = await Promise.all([
          resolveToolExecutable('git', dependencies),
          resolveToolExecutable('gh', dependencies),
        ]);
        // Append newly discovered tool directories to this server process's PATH so
        // git clone, git panel routes, and spawned AI sessions find them immediately
        // on Windows/macOS without requiring a server restart.
        for (const resolvedBin of [afterGit, afterGh]) {
          if (resolvedBin && (resolvedBin.includes('/') || resolvedBin.includes('\\'))) {
            const dir = dependencies.platform === 'win32'
              ? path.win32.dirname(resolvedBin)
              : path.posix.dirname(resolvedBin);
            const sep = dependencies.platform === 'win32' ? ';' : ':';
            const currentPath = dependencies.env.PATH ?? '';
            const parts = currentPath.split(sep).filter(Boolean);
            const alreadyPresent = dependencies.platform === 'win32'
              ? parts.some((entry) => entry.toLowerCase() === dir.toLowerCase())
              : parts.includes(dir);
            if (!alreadyPresent) {
              dependencies.env.PATH = currentPath ? `${dir}${sep}${currentPath}` : dir;
            }
          }
        }
        job.gitInstalled = Boolean(afterGit);
        job.ghInstalled = Boolean(afterGh);
        job.status = 'completed';
        job.step = 'Installed';
        job.updatedAt = dependencies.now();
        dependencies.onInstalled();
      } catch (error) {
        job.status = 'failed';
        job.error = error instanceof Error ? error.message : 'Installation failed';
        job.updatedAt = dependencies.now();
      }
    })();

    const { updatedAt: _, ...snapshot } = job;
    return snapshot;
  }

  function getInstallStatus(jobId: string): ToolInstallStatus {
    pruneJobs();
    const job = jobs.get(jobId);
    if (!job) {
      throw new AppError('Install job not found', { code: 'INSTALL_JOB_NOT_FOUND', statusCode: 404 });
    }
    const { updatedAt: _, ...snapshot } = job;
    return snapshot;
  }

  return {
    startInstall,
    getInstallStatus,
  };
}

export type GithubToolsInstaller = ReturnType<typeof createGithubToolsInstaller>;
