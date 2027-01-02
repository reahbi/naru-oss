import { useEffect, useRef, useState } from 'react';

import { api } from '@/shared/api';
import type { FileTreeSearchResult } from '@/shared/types';

export type FileResult = {
  path: string;
  name: string;
};

type FileNode = {
  type: 'file' | 'directory';
  name: string;
  path: string;
  children?: FileNode[];
};

const MAX_FILES = 300;
const SEARCH_DEBOUNCE_MS = 180;

function flatten(nodes: FileNode[], out: FileResult[]): void {
  for (const node of nodes) {
    if (out.length >= MAX_FILES) return;
    if (node.type === 'file') {
      out.push({ path: node.path, name: node.name });
    } else if (node.children && node.children.length > 0) {
      flatten(node.children, out);
    }
  }
}

export function useFilesSource(
  projectId: string | undefined,
  enabled: boolean,
  query = '',
): FileResult[] {
  const [baseFiles, setBaseFiles] = useState<FileResult[]>([]);
  const [queryFiles, setQueryFiles] = useState<FileResult[] | null>(null);
  const isTruncatedRef = useRef(false);
  const serverSearchUnsupportedRef = useRef(false);

  // Load initial shallow file list when the palette opens for this project.
  useEffect(() => {
    if (!enabled || !projectId) {
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    isTruncatedRef.current = false;
    serverSearchUnsupportedRef.current = false;

    void (async () => {
      try {
        if (typeof api.searchFiles === 'function') {
          const response = await api.searchFiles(
            projectId,
            { q: '', type: 'file', limit: MAX_FILES, respectGitignore: true },
            { signal: controller.signal },
          );
          if (cancelled || controller.signal.aborted) return;

          if (response.status === 404) {
            serverSearchUnsupportedRef.current = true;
          } else if (response.ok) {
            const payload = (await response.json()) as FileTreeSearchResult;
            if (cancelled || controller.signal.aborted) return;
            isTruncatedRef.current = Boolean(payload.truncated);
            setBaseFiles(payload.results.map((entry) => ({ path: entry.path, name: entry.name })));
            return;
          } else {
            return;
          }
        }

        const fallback = await api.getFiles(projectId, { signal: controller.signal });
        if (cancelled || controller.signal.aborted || !fallback.ok) return;
        const data = (await fallback.json()) as unknown;
        const tree: FileNode[] = Array.isArray(data) ? (data as FileNode[]) : [];
        const flat: FileResult[] = [];
        flatten(tree, flat);
        if (!cancelled) {
          setBaseFiles(flat);
        }
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        console.error('Error loading command palette files:', err);
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [projectId, enabled]);

  // For large projects where the initial shallow list was truncated, query the
  // server directly as the user types in the palette.
  useEffect(() => {
    const trimmed = query.trim();
    if (
      !enabled
      || !projectId
      || !trimmed
      || !isTruncatedRef.current
      || serverSearchUnsupportedRef.current
      || typeof api.searchFiles !== 'function'
    ) {
      setQueryFiles(null);
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const response = await api.searchFiles(
            projectId,
            { q: trimmed, type: 'file', limit: 150, respectGitignore: true },
            { signal: controller.signal },
          );
          if (cancelled || controller.signal.aborted || !response.ok) return;
          const payload = (await response.json()) as FileTreeSearchResult;
          if (cancelled || controller.signal.aborted) return;
          setQueryFiles(payload.results.map((entry) => ({ path: entry.path, name: entry.name })));
        } catch (err) {
          if ((err as { name?: string })?.name === 'AbortError') return;
          console.error('Error searching command palette files:', err);
        }
      })();
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [projectId, enabled, query]);

  if (!enabled || !projectId) {
    return [];
  }
  return queryFiles ?? baseFiles;
}
