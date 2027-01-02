import { useCallback, useRef } from 'react';

import { api } from '@/shared/api';
import type { FileTreeSearchResult, Project } from '@/shared/types';

type FileNode = {
  type: 'file' | 'directory';
  name: string;
  path: string;
  children?: FileNode[];
};

type FlatFile = {
  name: string;
  path: string;
};

// `diffInfo` is intentionally `any` so this resolver can wrap editor handlers
// that expect a concrete diff payload type as well as generic callers.
type OnFileOpen = (filePath: string, diffInfo?: any, line?: number | null) => void;

const normalize = (value: string): string => value.replace(/\\/g, '/');

// Backslashes are already normalized above, so a Windows path arrives as
// `C:/…`; counting it as absolute lets a Windows server resolve it as-is and a
// POSIX one answer an honest 404 instead of opening some other file.
const isAbsoluteRef = (value: string): boolean => /^(\/|[A-Za-z]:\/)/.test(value);

const flatten = (nodes: FileNode[], out: FlatFile[]): void => {
  for (const node of nodes) {
    if (node.type === 'file') {
      out.push({ name: node.name, path: node.path });
    } else if (node.children && node.children.length > 0) {
      flatten(node.children, out);
    }
  }
};

// References inside chat messages are often bare basenames (`foo.ts`) or partial
// paths (`utils/foo.ts`) rather than full paths, so match by path suffix and
// fall back to filename equality.
const findBestMatch = (files: FlatFile[], ref: string): string | null => {
  const target = normalize(ref).replace(/^\.\//, '').replace(/^\/+/, '');
  if (!target) {
    return null;
  }

  const suffixMatch = files.find((file) => {
    const filePath = normalize(file.path);
    return filePath === target || filePath.endsWith(`/${target}`);
  });
  if (suffixMatch) {
    return suffixMatch.path;
  }

  const base = target.split('/').pop() || target;
  return files.find((file) => file.name === base)?.path ?? null;
};

/**
 * Wraps an `onFileOpen` handler so a possibly bare/partial file reference is
 * resolved against the project's files before the file is opened in the in-app
 * editor. Uses targeted server-side search when available so large projects
 * never fail the 10,000-entry full-tree limit.
 */
export function useFileOpenResolver(
  selectedProject: Project | null | undefined,
  onFileOpen: OnFileOpen,
): OnFileOpen {
  const projectId = selectedProject?.projectId;
  const legacyCacheRef = useRef<{ projectId?: string; files: Promise<FlatFile[]> | null }>({
    projectId: undefined,
    files: null,
  });
  const searchCacheRef = useRef<{ projectId?: string; byQuery: Map<string, Promise<FlatFile[] | null>> }>({
    projectId: undefined,
    byQuery: new Map(),
  });
  const serverSearchUnsupportedRef = useRef<{ projectId?: string; unsupported: boolean }>({
    projectId: undefined,
    unsupported: false,
  });

  const loadLegacyFiles = useCallback((): Promise<FlatFile[]> => {
    if (!projectId) {
      return Promise.resolve([]);
    }
    if (legacyCacheRef.current.projectId === projectId && legacyCacheRef.current.files) {
      return legacyCacheRef.current.files;
    }

    const filesPromise = (async () => {
      try {
        const response = await api.getFiles(projectId);
        if (!response.ok) {
          return [];
        }
        const data = await response.json();
        const tree: FileNode[] = Array.isArray(data) ? data : [];
        const flat: FlatFile[] = [];
        flatten(tree, flat);
        return flat;
      } catch {
        return [];
      }
    })();

    legacyCacheRef.current = { projectId, files: filesPromise };
    return filesPromise;
  }, [projectId]);

  const searchCandidateFiles = useCallback(
    (ref: string): Promise<FlatFile[] | null> => {
      if (!projectId || typeof api.searchFiles !== 'function') {
        return Promise.resolve(null);
      }
      if (
        serverSearchUnsupportedRef.current.projectId === projectId
        && serverSearchUnsupportedRef.current.unsupported
      ) {
        return Promise.resolve(null);
      }

      const target = normalize(ref).replace(/^\.\//, '').replace(/^\/+/, '');
      const base = target.split('/').pop() || target;
      if (!base) {
        return Promise.resolve([]);
      }

      if (searchCacheRef.current.projectId !== projectId) {
        searchCacheRef.current = { projectId, byQuery: new Map() };
      }

      const cached = searchCacheRef.current.byQuery.get(base);
      if (cached) {
        return cached;
      }

      const request = (async (): Promise<FlatFile[] | null> => {
        try {
          const response = await api.searchFiles(projectId, {
            q: base,
            type: 'file',
            limit: 50,
            respectGitignore: true,
          });
          if (response.status === 404) {
            serverSearchUnsupportedRef.current = { projectId, unsupported: true };
            return null;
          }
          if (!response.ok) {
            return [];
          }
          const payload = (await response.json()) as FileTreeSearchResult;
          return payload.results.map((entry) => ({ name: entry.name, path: entry.path }));
        } catch {
          return [];
        }
      })();

      searchCacheRef.current.byQuery.set(base, request);
      return request;
    },
    [projectId],
  );

  return useCallback(
    (filePath: string, diffInfo?: any, line?: number | null) => {
      // Normalized once and used for every outcome: a reference picked up from
      // link text can carry surrounding whitespace, which the API would take as
      // part of the filename and answer with a 404.
      const ref = normalize(filePath).trim();
      // An absolute path already names one exact file: matching it against the
      // tree can only send it somewhere else — `/home/user/.config/NOTES.md`
      // used to fall through to the filename match and silently open the
      // project's own `NOTES.md`. A path that exists is unaffected; one that no
      // longer does now reports that instead of opening a same-named file.
      if (isAbsoluteRef(ref)) {
        onFileOpen(ref, diffInfo, line);
        return;
      }
      void (async () => {
        const searched = await searchCandidateFiles(ref);
        const candidates = searched !== null ? searched : await loadLegacyFiles();
        const match = findBestMatch(candidates, ref);
        onFileOpen(match ?? ref, diffInfo, line);
      })();
    },
    [searchCandidateFiles, loadLegacyFiles, onFileOpen],
  );
}
