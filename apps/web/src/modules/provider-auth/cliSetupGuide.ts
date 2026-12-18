/**
 * naru (ai-cli-install, docs/specs/ai-cli-install.md §3): reads the setup
 * terminal's output and says which step the person is on, so the guide above the
 * terminal can tell them what to do in plain words. It never stores or sends
 * what the person types: a password is input, and the terminal does not echo it.
 */

/** The server prints this between installing and signing in (cli-setup.service). */
export const SIGN_IN_MARKER = '== naru: installed. Starting sign-in ==';
const NOT_FOUND_MARKER = '== naru: not found after install ==';

export type SetupMode = 'install' | 'update';

export type SetupStage =
  | 'working' // installing or updating
  | 'password' // the terminal is waiting for this computer's password
  | 'approval' // Windows may be showing an administrator prompt
  | 'signin' // installed; the AI's own sign-in is running
  | 'installedOnly' // installed, but the sign-in ended before it finished
  | 'updated'
  | 'connected'
  | 'failed';

export type FailReason = 'offline' | 'disk' | 'policy' | 'notFound' | 'unknown';

// CSI sequences, OSC sequences (titles, links) and lone escapes.
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g;

export function stripTerminalCodes(text: string): string {
  return text.replace(ANSI, '');
}

/** The output tail ends in a password question (sudo, macOS installer, `su`). */
export function asksForPassword(tail: string): boolean {
  const lastLine = tail.split(/\r?\n|\r/).pop() ?? '';
  return /\[sudo\]/i.test(lastLine) || /(password|passphrase|암호|비밀번호)[^:\n]{0,60}[:：]\s*$/i.test(lastLine);
}

export function classifyFailure(output: string): FailReason {
  // The cause comes first: an offline download also ends in "not found".
  if (/could not resolve|ENOTFOUND|EAI_AGAIN|failed to connect|couldn't connect|network is unreachable|remote name could not be resolved|unable to connect to the remote server|원격 이름을 확인할 수 없|원격 서버에 연결할 수 없/i.test(output)) {
    return 'offline';
  }
  if (/ENOSPC|no space left|not enough space|디스크 공간/i.test(output)) return 'disk';
  if (/running scripts is disabled|ExecutionPolicy|스크립트를 실행할 수 없|PSSecurityException|blocked by your antivirus|virus|바이러스/i.test(output)) return 'policy';
  if (output.includes(NOT_FOUND_MARKER)) return 'notFound';
  return 'unknown';
}

export type GuideState = {
  mode: SetupMode;
  stage: SetupStage;
  reason: FailReason | null;
  /** The last few thousand characters of output, codes removed. */
  tail: string;
  /** The stage output returns to once a password or approval prompt is answered. */
  base: 'working' | 'signin';
  lastOutputAt: number;
};

export function initialGuideState(mode: SetupMode, now: number): GuideState {
  return { mode, stage: 'working', reason: null, tail: '', base: 'working', lastOutputAt: now };
}

const TAIL_LIMIT = 4000;

export function onOutput(state: GuideState, chunk: string, now: number): GuideState {
  if (state.stage === 'failed' || state.stage === 'updated' || state.stage === 'installedOnly') return state;
  const tail = `${state.tail}${stripTerminalCodes(chunk)}`.slice(-TAIL_LIMIT);
  const base = state.base === 'signin' || tail.includes(SIGN_IN_MARKER) ? 'signin' : 'working';
  const stage = asksForPassword(tail) ? 'password' : base;
  return { ...state, tail, base, stage, lastOutputAt: now };
}

/** Windows shows its administrator prompt on the desktop, not in the terminal: long silence while installing is the only sign. */
export const APPROVAL_SILENCE_MS = 20_000;

export function onTick(state: GuideState, now: number, platform: string | null): GuideState {
  if (platform === 'win32' && state.stage === 'working' && state.mode === 'install' && now - state.lastOutputAt >= APPROVAL_SILENCE_MS) {
    return { ...state, stage: 'approval' };
  }
  return state;
}

export function onExit(state: GuideState, exitCode: number): GuideState {
  if (state.mode === 'update') {
    return exitCode === 0
      ? { ...state, stage: 'updated', reason: null }
      : { ...state, stage: 'failed', reason: classifyFailure(state.tail) };
  }
  // Once the sign-in has started, the AI itself is installed: closing its
  // sign-in screen (Ctrl+C, /exit) is not an install failure.
  if (state.base === 'signin' || exitCode === 0) return { ...state, stage: 'installedOnly', reason: null };
  return { ...state, stage: 'failed', reason: classifyFailure(state.tail) };
}
