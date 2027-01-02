import { useEffect, useMemo, useRef, useState } from 'react';

import { api } from '@/shared/api';
import {
  buildTreeFromSearchResults,
  collectExpandedDirectoryPaths,
  filterFileTree,
} from '@/modules/file-tree/utils/fileTreeUtils';
import type { FileTreeNode, FileTreeSearchResult } from '@/shared/types';

const SEARCH_DEBOUNCE_MS = 180;
export const FILE_TREE_SEARCH_RESULT_LIMIT = 200;

type UseFileTreeSearchArgs = {
  projectId?: string;
  projectRoot?: string;
  files: FileTreeNode[];
  expandDirectories: (paths: string[]) => void;
};

type UseFileTreeSearchResult = {
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  filteredFiles: FileTreeNode[];
  searching: boolean;
  searchTruncated: boolean;
  searchResultCount: number;
};

export function useFileTreeSearch({
  projectId,
  projectRoot,
  files,
  expandDirectories,
}: UseFileTreeSearchArgs): UseFileTreeSearchResult {
  const [searchQuery, setSearchQuery] = useState('');
  const [serverResults, setServerResults] = useState<{
    query: string;
    tree: FileTreeNode[];
    truncated: boolean;
    count: number;
  } | null>(null);
  const [searching, setSearching] = useState(false);
  const [serverSearchSupported, setServerSearchSupported] = useState(
    () => typeof api.searchFiles === 'function',
  );
  const abortRef = useRef<AbortController | null>(null);

  // Reset search when switching projects.
  useEffect(() => {
    setSearchQuery('');
    setServerResults(null);
    setSearching(false);
    setServerSearchSupported(typeof api.searchFiles === 'function');
  }, [projectId]);

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed || !projectId || !serverSearchSupported || typeof api.searchFiles !== 'function') {
      abortRef.current?.abort();
      setServerResults(null);
      setSearching(false);
      return;
    }

    let cancelled = false;
    setSearching(true);

    const timer = setTimeout(() => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      void (async () => {
        try {
          const response = await api.searchFiles(
            projectId,
            { q: trimmed, type: 'all', limit: FILE_TREE_SEARCH_RESULT_LIMIT, respectGitignore: true },
            { signal: controller.signal },
          );
          if (cancelled || controller.signal.aborted) return;

          if (response.status === 404) {
            setServerSearchSupported(false);
            setServerResults(null);
            return;
          }
          if (!response.ok) {
            setServerResults(null);
            return;
          }

          const payload = (await response.json()) as FileTreeSearchResult;
          if (cancelled || controller.signal.aborted) return;

          const tree = buildTreeFromSearchResults(projectRoot, payload.results);
          setServerResults({
            query: trimmed,
            tree,
            truncated: payload.truncated,
            count: payload.results.length,
          });
        } catch (err) {
          if ((err as { name?: string }).name === 'AbortError') return;
          console.error('Error searching project files:', err);
          if (!cancelled) {
            setServerResults(null);
          }
        } finally {
          if (!cancelled && !controller.signal.aborted) {
            setSearching(false);
          }
        }
      })();
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      abortRef.current?.abort();
    };
  }, [projectId, projectRoot, searchQuery, serverSearchSupported]);

  const trimmedQuery = searchQuery.trim();

  const filteredFiles = useMemo(() => {
    if (!trimmedQuery) {
      return files;
    }
    if (serverSearchSupported && serverResults && serverResults.query === trimmedQuery) {
      return serverResults.tree;
    }
    return filterFileTree(files, trimmedQuery.toLowerCase());
  }, [files, trimmedQuery, serverSearchSupported, serverResults]);

  useEffect(() => {
    if (!trimmedQuery) {
      return;
    }
    // Keep search results visible by opening every matching ancestor directory once per query update.
    expandDirectories(collectExpandedDirectoryPaths(filteredFiles));
  }, [expandDirectories, filteredFiles, trimmedQuery]);

  const searchTruncated = Boolean(
    trimmedQuery
    && serverSearchSupported
    && serverResults?.query === trimmedQuery
    && serverResults.truncated,
  );

  const searchResultCount =
    trimmedQuery && serverSearchSupported && serverResults?.query === trimmedQuery
      ? serverResults.count
      : 0;

  return {
    searchQuery,
    setSearchQuery,
    filteredFiles,
    searching,
    searchTruncated,
    searchResultCount,
  };
}
