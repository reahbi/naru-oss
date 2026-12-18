import { describe, expect, it } from 'vitest';

import {
  APPROVAL_SILENCE_MS,
  SIGN_IN_MARKER,
  asksForPassword,
  classifyFailure,
  initialGuideState,
  onExit,
  onOutput,
  onTick,
} from '@/modules/provider-auth/cliSetupGuide';

describe('cliSetupGuide', () => {
  it('follows an install from download to sign-in', () => {
    let state = initialGuideState('install', 0);
    state = onOutput(state, '\x1b[32m== naru: installing Claude Code ==\x1b[0m\r\nDownloading…\r\n', 1);
    expect(state.stage).toBe('working');
    state = onOutput(state, `\r\n${SIGN_IN_MARKER}\r\n`, 2);
    expect(state.stage).toBe('signin');
    // Closing the AI's own sign-in screen is not an install failure.
    expect(onExit(state, 130).stage).toBe('installedOnly');
  });

  it('notices a password question and lets go once it is answered', () => {
    let state = initialGuideState('install', 0);
    state = onOutput(state, 'Checking for sudo access…\r\nPassword:', 1);
    expect(state.stage).toBe('password');
    state = onOutput(state, '\r\nInstalling…\r\n', 2);
    expect(state.stage).toBe('working');
    expect(asksForPassword('[sudo] password for kim: ')).toBe(true);
    expect(asksForPassword('암호:')).toBe(true);
    expect(asksForPassword('Enter the password in the browser')).toBe(false);
  });

  it('points to the Windows approval prompt only after a long silence on Windows', () => {
    const state = onOutput(initialGuideState('install', 0), 'Downloading…', 0);
    expect(onTick(state, APPROVAL_SILENCE_MS - 1, 'win32').stage).toBe('working');
    expect(onTick(state, APPROVAL_SILENCE_MS, 'win32').stage).toBe('approval');
    expect(onTick(state, APPROVAL_SILENCE_MS, 'darwin').stage).toBe('working');
    // Output coming back clears it.
    expect(onOutput(onTick(state, APPROVAL_SILENCE_MS, 'win32'), '.', APPROVAL_SILENCE_MS + 1).stage).toBe('working');
  });

  it('says why an install failed in plain terms', () => {
    const failed = onExit(onOutput(initialGuideState('install', 0), 'curl: (6) Could not resolve host: claude.ai\r\n', 1), 1);
    expect(failed).toMatchObject({ stage: 'failed', reason: 'offline' });
    expect(classifyFailure('npm ERR! code ENOSPC')).toBe('disk');
    expect(classifyFailure('install.ps1 cannot be loaded because running scripts is disabled on this system')).toBe('policy');
    expect(classifyFailure('== naru: not found after install ==')).toBe('notFound');
    expect(classifyFailure('something else')).toBe('unknown');
    expect(classifyFailure('The remote name could not be resolved: claude.ai\n== naru: not found after install ==')).toBe('offline');
  });

  it('ends an update as updated or failed', () => {
    expect(onExit(initialGuideState('update', 0), 0).stage).toBe('updated');
    expect(onExit(initialGuideState('update', 0), 1).stage).toBe('failed');
  });
});
