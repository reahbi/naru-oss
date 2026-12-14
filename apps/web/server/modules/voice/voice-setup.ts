/**
 * naru (2026-12-09): "speak to type" setup from the screen — the first-run step and Settings › Voice.
 *
 * One engine per kind of computer, fixed: Cohere Transcribe 2 on Apple-silicon Macs
 * (scripts/naru-voice-launchd.sh install-dictation) and whisper.cpp on Windows
 * (scripts/naru-voice-windows.ps1 install). Other computers cannot install one here.
 * The script runs in the background; the screen polls `status()`. The scripts print
 * `== step <name>` lines and an `error: <code>: <text>` line when they fail. When the
 * script ends well the engine's lines are already in apps/web/.env, and `onInstalled`
 * reads them into this running server, so the mic shows up without a restart.
 */
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type DictationEngine = 'cohere' | 'whisper';
export type DictationStep = 'prepare' | 'download' | 'start';
export type DictationErrorCode =
  | 'disk'
  | 'no-homebrew'
  | 'download'
  | 'port'
  | 'start'
  | 'platform'
  | 'unknown';

export type DictationSetupStatus = {
  /** This computer can install its engine from the screen. */
  supported: boolean;
  engine: DictationEngine | null;
  /** About how much the install takes on disk, for the screen. */
  sizeMB: number;
  /** naru already has a speech backend (this computer's or another one's). */
  configured: boolean;
  /** That backend runs on this computer. */
  local: boolean;
  state: 'idle' | 'installing' | 'ready' | 'failed';
  step: DictationStep | null;
  /** Download progress 0..100 while `step` is `download` and the size can be read. */
  percent: number | null;
  error: DictationErrorCode | null;
  /** The script's own last error line, for "details". */
  detail: string | null;
};

export type DictationPlan = {
  engine: DictationEngine;
  sizeMB: number;
  command: string;
  args: (language: string) => string[];
  /** Folder that grows while the model downloads, and its full size in bytes. */
  progressDir: string;
  expectedBytes: number;
};

type SpawnLike = (command: string, args: string[], options: { env: NodeJS.ProcessEnv; windowsHide: boolean; cwd: string }) => ChildProcess;

export type VoiceSetupDependencies = {
  repoRoot: string;
  platform?: NodeJS.Platform;
  appleSilicon?: boolean;
  env?: NodeJS.ProcessEnv;
  /** The voice backend naru uses now (VOICE_API_BASE_URL), read on every status. */
  backendUrl: () => string;
  /** Called after a good install: reread .env into this server. */
  onInstalled: () => void;
  spawn?: SpawnLike;
  freeBytes?: (dir: string) => number | null;
  dirBytes?: (dir: string) => number;
  logFile?: string;
  progressIntervalMs?: number;
};

const MB = 1024 * 1024;

export function isAppleSilicon(): boolean {
  if (process.platform !== 'darwin') return false;
  if (process.arch === 'arm64') return true;
  // A Node built for Intel runs under Rosetta on an Apple-silicon Mac.
  return os.cpus().some((cpu) => /apple/i.test(cpu.model));
}

function hubCacheDir(env: NodeJS.ProcessEnv): string {
  if (env.HF_HUB_CACHE) return env.HF_HUB_CACHE;
  const home = env.HF_HOME || path.join(os.homedir(), '.cache', 'huggingface');
  return path.join(home, 'hub');
}

/** What this computer would install, or null when it cannot install one from the screen. */
export function dictationPlan(
  repoRoot: string,
  platform: NodeJS.Platform,
  appleSilicon: boolean,
  env: NodeJS.ProcessEnv = process.env,
): DictationPlan | null {
  if (platform === 'darwin' && appleSilicon) {
    const model = env.NARU_STT_COHERE_MODEL || 'mlx-community/cohere-transcribe-2.0-8bit';
    return {
      engine: 'cohere',
      // 2.6 GB model + about 0.75 GB of Python packages (measured on the hub Mac, 2026-12-09).
      sizeMB: 3400,
      command: '/bin/bash',
      args: () => [path.join(repoRoot, 'scripts', 'naru-voice-launchd.sh'), 'install-dictation'],
      progressDir: path.join(hubCacheDir(env), `models--${model.replace('/', '--')}`),
      expectedBytes: 2_570 * MB,
    };
  }
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return {
      engine: 'whisper',
      sizeMB: 600,
      command: 'powershell.exe',
      args: (language) => [
        '-NoProfile', '-ExecutionPolicy', 'Bypass',
        '-File', path.join(repoRoot, 'scripts', 'naru-voice-windows.ps1'),
        'install', '-Language', language, '-NoRestart',
      ],
      progressDir: path.join(local, 'naru', 'voice'),
      // whisper.cpp zip (a few MB) + the 574 MB model.
      expectedBytes: 580 * MB,
    };
  }
  return null;
}

function defaultFreeBytes(dir: string): number | null {
  try {
    const stats = fs.statfsSync(dir);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return null;
  }
}

/** Bytes under `dir` (files only; symlinks not followed, so a Hugging Face blob counts once). */
export function defaultDirBytes(dir: string): number {
  let total = 0;
  const walk = (current: string, depth: number) => {
    if (depth > 6) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full, depth + 1);
      else if (entry.isFile()) {
        try {
          total += fs.statSync(full).size;
        } catch {
          // gone between readdir and stat
        }
      }
    }
  };
  walk(dir, 0);
  return total;
}

const ERROR_LINE = /^error:\s*([a-z-]+):\s*(.*)$/i;
const STEP_LINE = /^==\s*step\s+(prepare|download|start)\b/i;
const KNOWN_CODES = new Set<DictationErrorCode>(['disk', 'no-homebrew', 'download', 'port', 'start', 'platform']);

/** Reads an error line or a Windows `throw` text into a code the screen can explain. */
export function classifyFailure(lines: string[]): { code: DictationErrorCode; detail: string | null } {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const match = ERROR_LINE.exec(lines[i].trim());
    if (match) {
      const code = match[1].toLowerCase() as DictationErrorCode;
      return { code: KNOWN_CODES.has(code) ? code : 'unknown', detail: match[2].trim() || null };
    }
  }
  const text = lines.map((line) => line.trim()).filter(Boolean);
  const last = text.length ? text[text.length - 1] : null;
  const joined = text.join('\n');
  if (/download failed|checksum mismatch|Could not resolve host|curl/i.test(joined)) return { code: 'download', detail: last };
  if (/port \d+ is used by another program/i.test(joined)) return { code: 'port', detail: last };
  if (/did not answer|did not come up/i.test(joined)) return { code: 'start', detail: last };
  return { code: 'unknown', detail: last };
}

function isLocalUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1';
  } catch {
    return false;
  }
}

export type VoiceSetup = {
  status(): DictationSetupStatus;
  /** Starts the install unless one is running or nothing can be installed. */
  install(language: string): DictationSetupStatus;
};

export function createVoiceSetup(dependencies: VoiceSetupDependencies): VoiceSetup {
  const env = dependencies.env ?? process.env;
  const platform = dependencies.platform ?? process.platform;
  const appleSilicon = dependencies.appleSilicon ?? isAppleSilicon();
  const plan = dictationPlan(dependencies.repoRoot, platform, appleSilicon, env);
  const spawn: SpawnLike = dependencies.spawn ?? ((command, args, options) => nodeSpawn(command, args, options));
  const freeBytes = dependencies.freeBytes ?? defaultFreeBytes;
  const dirBytes = dependencies.dirBytes ?? defaultDirBytes;
  const progressIntervalMs = dependencies.progressIntervalMs ?? 2_000;

  let state: DictationSetupStatus['state'] = 'idle';
  let step: DictationStep | null = null;
  let percent: number | null = null;
  let error: DictationErrorCode | null = null;
  let detail: string | null = null;
  let child: ChildProcess | null = null;

  const status = (): DictationSetupStatus => {
    const url = dependencies.backendUrl();
    return {
      supported: Boolean(plan),
      engine: plan?.engine ?? null,
      sizeMB: plan?.sizeMB ?? 0,
      configured: Boolean(url),
      local: Boolean(url) && isLocalUrl(url),
      state,
      step,
      percent,
      error,
      detail,
    };
  };

  const appendLog = (text: string) => {
    if (!dependencies.logFile) return;
    try {
      fs.mkdirSync(path.dirname(dependencies.logFile), { recursive: true });
      fs.appendFileSync(dependencies.logFile, text);
    } catch {
      // the log is a convenience
    }
  };

  const fail = (code: DictationErrorCode, text: string | null) => {
    state = 'failed';
    step = null;
    percent = null;
    error = code;
    detail = text;
  };

  const install = (language: string): DictationSetupStatus => {
    if (!plan) return status();
    if (state === 'installing') return status();
    error = null;
    detail = null;
    percent = null;

    const free = freeBytes(os.homedir());
    // Room for the download and the unpacked files, plus a little left for the system.
    const need = plan.sizeMB * MB * 1.2;
    if (free !== null && free < need) {
      fail('disk', `${Math.round(free / MB)} MB free, about ${Math.round(need / MB)} MB needed`);
      return status();
    }

    const lang = /^[a-z]{2,3}$/.test(language) ? language : 'auto';
    state = 'installing';
    step = 'prepare';
    appendLog(`\n=== ${new Date().toISOString()} install ${plan.engine} (${lang}) ===\n`);

    const lines: string[] = [];
    let pending = '';
    const onData = (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      appendLog(text);
      pending += text;
      const parts = pending.split(/\r?\n/);
      pending = parts.pop() ?? '';
      for (const line of parts) {
        lines.push(line);
        if (lines.length > 200) lines.shift();
        const match = STEP_LINE.exec(line.trim());
        if (match) {
          step = match[1].toLowerCase() as DictationStep;
          percent = step === 'download' ? 0 : null;
        }
      }
    };

    const baseline = dirBytes(plan.progressDir);
    const timer = setInterval(() => {
      if (step !== 'download') return;
      const grown = dirBytes(plan.progressDir);
      // A model that is partly there already counts from where it is. The folder can read
      // small for a moment while the downloader moves finished files, so it never goes back.
      const have = Math.max(grown, baseline);
      percent = Math.max(percent ?? 0, Math.min(99, Math.round((have / plan.expectedBytes) * 100)));
    }, progressIntervalMs);
    timer.unref?.();

    try {
      child = spawn(plan.command, plan.args(lang), {
        env: { ...env, PATH: platform === 'darwin' ? `/opt/homebrew/bin:/usr/local/bin:${env.PATH ?? ''}` : env.PATH },
        windowsHide: true,
        cwd: dependencies.repoRoot,
      });
    } catch (spawnError) {
      clearInterval(timer);
      fail('unknown', spawnError instanceof Error ? spawnError.message : String(spawnError));
      return status();
    }

    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    let settled = false;
    const finish = (code: number | null, spawnError?: Error) => {
      if (settled) return;
      settled = true;
      clearInterval(timer);
      child = null;
      if (pending) lines.push(pending);
      appendLog(`\n=== exit ${spawnError ? spawnError.message : code} ===\n`);
      if (spawnError) {
        fail('unknown', spawnError.message);
        return;
      }
      if (code !== 0) {
        const failure = classifyFailure(lines);
        fail(failure.code, failure.detail);
        return;
      }
      try {
        dependencies.onInstalled();
      } catch (reloadError) {
        fail('start', reloadError instanceof Error ? reloadError.message : String(reloadError));
        return;
      }
      state = 'ready';
      step = null;
      percent = null;
    };
    child.on('error', (spawnError) => finish(null, spawnError));
    child.on('close', (code) => finish(code));
    return status();
  };

  return { status, install };
}
