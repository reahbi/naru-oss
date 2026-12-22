import { useSyncExternalStore } from 'react';

import type { Project } from '@/shared/types';

/**
 * naru: whether the next new conversation starts in a git worktree of its own.
 *
 * The button and its name box sit in the chips above the new-chat box while
 * the send happens in the composer's state hook, and the two share no parent
 * that owns state for them.
 *
 * `override` is a 3-state value:
 * - `null`: follow Settings › Chat ("defaultStartInWorktree")
 * - `true`: explicitly turned on for this new chat
 * - `false`: explicitly turned off for this new chat (one-shot cancel)
 *
 * `explicitOpen` records whether the person pressed the chip themselves so the
 * name box is focused only on manual click, never stealing focus from the
 * message composer when a worktree starts on by default.
 */
let override: boolean | null = null;
/** The name typed for the worktree; empty leaves the naming to naru. */
let worktreeName = '';
/** True only when the person clicked the chip to open the name box. */
let explicitOpen = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

export function getStartInWorktreeOverride(): boolean | null {
  return override;
}

export function getStartInWorktree(defaultOn = false): boolean {
  return override ?? defaultOn;
}

export function getStartInWorktreeName(): string {
  return worktreeName;
}

export function getStartInWorktreeExplicit(): boolean {
  return explicitOpen;
}

/** Turning it off also forgets the name: the next worktree is a different piece of work. */
export function setStartInWorktree(next: boolean, options?: { explicit?: boolean }): void {
  const nextExplicit = next ? Boolean(options?.explicit) : false;
  const nextName = next ? worktreeName : '';
  if (override === next && worktreeName === nextName && explicitOpen === nextExplicit) return;
  override = next;
  worktreeName = nextName;
  explicitOpen = nextExplicit;
  notify();
}

/** Clears any one-shot override and typed name so the next new chat follows the saved default. */
export function resetStartInWorktree(): void {
  if (override === null && worktreeName === '' && !explicitOpen) return;
  override = null;
  worktreeName = '';
  explicitOpen = false;
  notify();
}

export function setStartInWorktreeName(next: string): void {
  if (worktreeName === next) return;
  worktreeName = next;
  notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useStartInWorktree(defaultOn = false): boolean {
  const currentOverride = useSyncExternalStore(subscribe, getStartInWorktreeOverride, getStartInWorktreeOverride);
  return currentOverride ?? defaultOn;
}

export function useStartInWorktreeName(): string {
  return useSyncExternalStore(subscribe, getStartInWorktreeName, getStartInWorktreeName);
}

export function useStartInWorktreeExplicit(): boolean {
  return useSyncExternalStore(subscribe, getStartInWorktreeExplicit, getStartInWorktreeExplicit);
}

/**
 * Whether a typed name can also be the branch's name. Mirrors the server's
 * rule (letters, digits, `. _ / -`), only to tell the person beforehand which
 * of the two will happen; the server decides.
 */
export function isBranchSafeWorktreeName(name: string): boolean {
  const trimmed = name.trim();
  return /^[A-Za-z0-9._/-]+$/.test(trimmed)
    && !/^[-/]|[/.]$|\.\.|\/\//.test(trimmed)
    && !trimmed.split('/').some((part) => part.startsWith('.') || part.toLowerCase().endsWith('.lock'));
}

/**
 * A worktree can be offered for a project that is itself a git checkout and is
 * not already a worktree. Both facts come from the project's own computer; an
 * older server that does not send them simply never offers the switch.
 */
const WORKTREE_PROVIDERS = new Set(['claude', 'codex', 'gemini']);

export function canStartInWorktree(project: Project | null | undefined, provider: string): boolean {
  // The merge procedure rides in naru's shared instructions (naru-kit), which
  // Claude, Codex and Gemini all receive (provider-parity step 3).
  return WORKTREE_PROVIDERS.has(provider) && Boolean(project?.isGitRoot) && !project?.worktreeOf;
}
