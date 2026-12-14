// naru (docs/specs/memory.md §4.6): the project memory screen's calls (server/modules/memory/memory.routes.ts).
// A project id in the path is enough on the hub: it relays a remote project's call to its computer.
import { authenticatedFetch } from '@/shared/api';

export type MemoryView = {
  name: string;
  description: string;
  body: string;
  type: 'user' | 'feedback' | 'project' | 'reference';
  by: 'user' | 'ai';
  source: string;
  created: string;
  updated: string;
  open?: string;
  pinned?: boolean;
  cooled?: string;
  forgottenAt?: string;
  replacedBy?: string;
  reason?: string;
};

export type ProjectMemory = {
  projectId: string;
  enabled: boolean;
  projectOff: boolean;
  memories: MemoryView[];
  forgotten: MemoryView[];
  global: MemoryView[];
  globalForgotten: MemoryView[];
  tokens: number;
};

export type MemoryScopeName = 'project' | 'global';

const base = (projectId: string) => `/api/memory/projects/${encodeURIComponent(projectId)}`;

async function json<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok) throw new Error(body?.error || `HTTP ${response.status}`);
  return body as T;
}

// async: a fetch that throws at call time still ends as a rejected promise the caller catches.
const send = async (url: string, method: string, body: unknown) => authenticatedFetch(url, { method, body: JSON.stringify(body) });
const get = async (url: string) => authenticatedFetch(url);

export const memoryApi = {
  project: (projectId: string) => get(base(projectId)).then((r) => json<ProjectMemory>(r)),
  forget: (projectId: string, name: string, scope: MemoryScopeName = 'project') => send(`${base(projectId)}/forget`, 'POST', { name, scope }).then((r) => json<{ memory: MemoryView }>(r)),
  restore: (projectId: string, name: string, scope: MemoryScopeName = 'project') => send(`${base(projectId)}/restore`, 'POST', { name, scope }).then((r) => json<{ memory: MemoryView }>(r)),
  editLine: (projectId: string, name: string, description: string, scope: MemoryScopeName = 'project') =>
    send(`${base(projectId)}/memories/${encodeURIComponent(name)}`, 'PATCH', { description, scope }).then((r) => json<{ memory: MemoryView }>(r)),
  save: (projectId: string, memory: { name?: string; description: string; body: string; type?: string; scope?: MemoryScopeName; sessionId?: string | null }) =>
    send(`${base(projectId)}/memories`, 'POST', memory).then((r) => json<{ memory: MemoryView }>(r)),
  setProjectEnabled: (projectId: string, enabled: boolean) => send(`${base(projectId)}/enabled`, 'PUT', { enabled }).then((r) => json<{ enabled: boolean; offProjects: string[] }>(r)),
  settings: () => get('/api/memory/settings').then((r) => json<{ enabled: boolean; offProjects: string[] }>(r)),
  setEnabled: (enabled: boolean) => send('/api/memory/settings', 'PUT', { enabled }).then((r) => json<{ enabled: boolean; offProjects: string[] }>(r)),
};

/** Something changed memories from this screen: open "기억 n" buttons and panels read again. */
export const MEMORY_CHANGED_EVENT = 'naru:memory-changed';
export const announceMemoryChanged = () => window.dispatchEvent(new Event(MEMORY_CHANGED_EVENT));
