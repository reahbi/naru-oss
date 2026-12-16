import { useSyncExternalStore } from 'react';

import type { Project } from '@/shared/types';

/**
 * naru: whether the next new conversation starts in a git worktree of its own.
 *
 * The button and its name box sit in the chips above the new-chat box while
 * the send happens in the composer's state hook, and the two share no parent
 * that owns state for them. It is deliberately not persisted: a worktree is
 * something to ask for each time, and a choice left on would quietly move
 * every later conversation out of the original checkout.
 */
let startInWorktree = false;
/** The name typed for the worktree; empty leaves the naming to naru. */
let worktreeName = '';
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

export function getStartInWorktree(): boolean {
  return startInWorktree;
}

export function getStartInWorktreeName(): string {
  return worktreeName;
}

/** Turning it off also forgets the name: the next worktree is a different piece of work. */
export function setStartInWorktree(next: boolean): void {
  if (startInWorktree === next && (next || worktreeName === '')) return;
  startInWorktree = next;
  if (!next) worktreeName = '';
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

export function useStartInWorktree(): boolean {
  return useSyncExternalStore(subscribe, getStartInWorktree, getStartInWorktree);
}

export function useStartInWorktreeName(): string {
  return useSyncExternalStore(subscribe, getStartInWorktreeName, getStartInWorktreeName);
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
