import { useCallback, useEffect, useRef, useState } from 'react';

import { api } from '@/shared/api';
import type { FileTreeDirectoryPage, FileTreeNode, Project } from '@/shared/types';
import { findDirectoryNode, setDirectoryChildren } from '@/modules/file-tree/utils/fileTreeUtils';

export const ROOT_DIRECTORY_KEY = '';
const DIRECTORY_PAGE_SIZE = 500;

export type DirectoryPaginationInfo = {
  loaded: number;
  total: number;
  hasMore: boolean;
  truncated: boolean;
};

export type FileTreeErrorKind = 'too_large' | 'generic' | null;

type UseFileTreeDataResult = {
  files: FileTreeNode[];
  loading: boolean;
  error: string | null;
  errorKind: FileTreeErrorKind;
  loadingDirs: Set<string>;
  directoryPagination: Record<string, DirectoryPaginationInfo>;
  isLazyMode: boolean;
  loadDirectory: (dirPath: string) => Promise<FileTreeNode[]>;
  loadMoreDirectory: (dirPath: string) => Promise<void>;
  ensurePathLoaded: (targetPath: string, projectRoot: string) => Promise<string[]>;
  refreshFiles: (expandedPaths?: Iterable<string>) => void;
};

const DEFAULT_LOAD_ERROR = 'Unable to load the file tree for this project.';

function readResponseErrorMessage(responseBody: string): string | null {
  try {
    const parsedBody = JSON.parse(responseBody) as unknown;
    const message = typeof parsedBody === 'object' && parsedBody !== null && 'error' in parsedBody
      ? (parsedBody as { error: unknown }).error
      : null;
    return typeof message === 'string' && message.trim() ? message : null;
  } catch {
    return null;
  }
}

function isTooLargeError(status: number, message: string | null): boolean {
  return status === 413 || Boolean(message && /entry limit|too large/i.test(message));
}

function normalizePath(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
}

function isAbsolutePath(value: string): boolean {
  return /^(\/|[A-Za-z]:\/)/.test(value);
}

function extractRelativeSegments(projectRoot: string, reference: string): string[] {
  const root = normalizePath(projectRoot);
  const target = normalizePath(reference);
  let relative = target;

  if (isAbsolutePath(target)) {
    if (!target.startsWith(`${root}/`)) {
      return [];
    }
    relative = target.slice(root.length + 1);
  }

  return relative.split('/').filter(Boolean);
}

export function useFileTreeData(selectedProject: Project | null): UseFileTreeDataResult {
  const [files, setFiles] = useState<FileTreeNode[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<FileTreeErrorKind>(null);
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(() => new Set());
  const [directoryPagination, setDirectoryPagination] = useState<Record<string, DirectoryPaginationInfo>>({});
  const [isLazyMode, setIsLazyMode] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);

  const abortControllerRef = useRef<AbortController | null>(null);
  const filesRef = useRef<FileTreeNode[]>([]);
  filesRef.current = files;

  const projectIdRef = useRef<string | undefined>(selectedProject?.projectId);
  projectIdRef.current = selectedProject?.projectId;

  const isLazyModeRef = useRef(true);
  isLazyModeRef.current = isLazyMode;

  const paginationRef = useRef<Record<string, DirectoryPaginationInfo>>({});
  paginationRef.current = directoryPagination;

  // Tracks directories whose first page has been fetched in this project lifecycle.
  const loadedDirsRef = useRef<Set<string>>(new Set());
  // Deduplicates concurrent fetches of the same directory path.
  const inflightDirLoadsRef = useRef<Map<string, Promise<FileTreeNode[]>>>(new Map());
  // Directories to reload alongside root on refreshFiles.
  const pendingRefreshExpandedRef = useRef<string[]>([]);

  const setDirLoading = useCallback((dirKey: string, isLoading: boolean) => {
    setLoadingDirs((previous) => {
      const has = previous.has(dirKey);
      if (has === isLoading) return previous;
      const next = new Set(previous);
      if (isLoading) {
        next.add(dirKey);
      } else {
        next.delete(dirKey);
      }
      return next;
    });
  }, []);

  const fetchDirectoryPage = useCallback(
    async (
      projectId: string,
      dirPath: string | undefined,
      offset: number,
      signal?: AbortSignal,
    ): Promise<FileTreeDirectoryPage | null> => {
      if (typeof api.getDirectory !== 'function') {
        return null;
      }
      const response = await api.getDirectory(
        projectId,
        {
          path: dirPath || undefined,
          limit: DIRECTORY_PAGE_SIZE,
          offset,
          respectGitignore: true,
        },
        { signal },
      );

      // Older remote servers do not expose `/directory`; signal caller to fall back.
      if (response.status === 404 && !dirPath) {
        return null;
      }
      if (!response.ok) {
        const errorText = await response.text();
        const message = readResponseErrorMessage(errorText);
        const err = new Error(message ?? DEFAULT_LOAD_ERROR) as Error & { status?: number };
        err.status = response.status;
        throw err;
      }

      return (await response.json()) as FileTreeDirectoryPage;
    },
    [],
  );

  const loadDirectory = useCallback(async (dirPath: string): Promise<FileTreeNode[]> => {
    const projectId = projectIdRef.current;
    if (!projectId || !isLazyModeRef.current) {
      const existing = findDirectoryNode(filesRef.current, dirPath);
      return existing?.children ?? [];
    }

    if (loadedDirsRef.current.has(dirPath)) {
      const existing = findDirectoryNode(filesRef.current, dirPath);
      return existing?.children ?? [];
    }

    const inflight = inflightDirLoadsRef.current.get(dirPath);
    if (inflight) {
      return inflight;
    }

    const request = (async () => {
      setDirLoading(dirPath, true);
      try {
        const page = await fetchDirectoryPage(projectId, dirPath, 0);
        if (!page || projectIdRef.current !== projectId) {
          return [];
        }
        loadedDirsRef.current.add(dirPath);
        setFiles((previous) => {
          const next = setDirectoryChildren(previous, dirPath, page.entries, 'replace');
          filesRef.current = next;
          return next;
        });
        setDirectoryPagination((previous) => ({
          ...previous,
          [dirPath]: {
            loaded: page.entries.length,
            total: page.total,
            hasMore: page.hasMore,
            truncated: page.truncated,
          },
        }));
        return page.entries;
      } catch (err) {
        console.error('Error loading directory:', dirPath, err);
        return [];
      } finally {
        inflightDirLoadsRef.current.delete(dirPath);
        setDirLoading(dirPath, false);
      }
    })();

    inflightDirLoadsRef.current.set(dirPath, request);
    return request;
  }, [fetchDirectoryPage, setDirLoading]);

  const loadMoreDirectory = useCallback(async (dirPath: string): Promise<void> => {
    const projectId = projectIdRef.current;
    if (!projectId || !isLazyModeRef.current) {
      return;
    }

    const meta = paginationRef.current[dirPath];
    if (!meta || !meta.hasMore) {
      return;
    }

    setDirLoading(dirPath, true);
    try {
      const page = await fetchDirectoryPage(
        projectId,
        dirPath === ROOT_DIRECTORY_KEY ? undefined : dirPath,
        meta.loaded,
      );
      if (!page || projectIdRef.current !== projectId) {
        return;
      }

      if (dirPath === ROOT_DIRECTORY_KEY) {
        setFiles((previous) => {
          const seen = new Set(previous.map((node) => node.path));
          const merged = [...previous];
          for (const entry of page.entries) {
            if (!seen.has(entry.path)) {
              seen.add(entry.path);
              merged.push(entry);
            }
          }
          filesRef.current = merged;
          return merged;
        });
      } else {
        setFiles((previous) => {
          const next = setDirectoryChildren(previous, dirPath, page.entries, 'append');
          filesRef.current = next;
          return next;
        });
      }

      setDirectoryPagination((previous) => {
        const current = previous[dirPath];
        const loaded = (current?.loaded ?? meta.loaded) + page.entries.length;
        return {
          ...previous,
          [dirPath]: {
            loaded,
            total: page.total,
            hasMore: page.hasMore,
            truncated: page.truncated,
          },
        };
      });
    } catch (err) {
      console.error('Error loading more directory entries:', dirPath, err);
    } finally {
      setDirLoading(dirPath, false);
    }
  }, [fetchDirectoryPage, setDirLoading]);

  const ensurePathLoaded = useCallback(async (targetPath: string, projectRoot: string): Promise<string[]> => {
    const segments = extractRelativeSegments(projectRoot, targetPath);
    if (segments.length === 0) {
      return [];
    }

    const expanded: string[] = [];
    let level = filesRef.current;

    for (const segment of segments) {
      const directory = level.find((node) => node.type === 'directory' && node.name === segment);
      if (!directory) {
        break;
      }
      expanded.push(directory.path);
      if (isLazyModeRef.current && directory.children === undefined) {
        level = await loadDirectory(directory.path);
      } else {
        level = directory.children ?? [];
      }
    }

    return expanded;
  }, [loadDirectory]);

  const refreshFiles = useCallback((expandedPaths?: Iterable<string>) => {
    pendingRefreshExpandedRef.current = expandedPaths ? Array.from(expandedPaths) : [];
    setRefreshKey((prev) => prev + 1);
  }, []);

  useEffect(() => {
    const projectId = selectedProject?.projectId;

    if (!projectId) {
      setFiles([]);
      filesRef.current = [];
      setLoading(false);
      setError(null);
      setErrorKind(null);
      setLoadingDirs(new Set());
      setDirectoryPagination({});
      loadedDirsRef.current.clear();
      inflightDirLoadsRef.current.clear();
      return;
    }

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;

    let isActive = true;
    loadedDirsRef.current.clear();
    inflightDirLoadsRef.current.clear();

    const expandedToRestore = pendingRefreshExpandedRef.current;
    pendingRefreshExpandedRef.current = [];

    const fetchRoot = async () => {
      if (isActive) {
        setLoading(true);
        setError(null);
        setErrorKind(null);
        setLoadingDirs(new Set());
        setDirectoryPagination({});
      }

      try {
        const page = await fetchDirectoryPage(projectId, undefined, 0, controller.signal);

        if (page !== null) {
          if (!isActive) return;
          setIsLazyMode(true);
          isLazyModeRef.current = true;
          let nextTree = page.entries;
          const nextPagination: Record<string, DirectoryPaginationInfo> = {
            [ROOT_DIRECTORY_KEY]: {
              loaded: page.entries.length,
              total: page.total,
              hasMore: page.hasMore,
              truncated: page.truncated,
            },
          };

          // Reload previously expanded folders shallow-to-deep on explicit refresh.
          const sortedExpanded = [...expandedToRestore].sort((a, b) => a.length - b.length);
          for (const dirPath of sortedExpanded) {
            if (!isActive || controller.signal.aborted) return;
            if (!findDirectoryNode(nextTree, dirPath)) continue;
            try {
              const childPage = await fetchDirectoryPage(projectId, dirPath, 0, controller.signal);
              if (childPage && isActive) {
                loadedDirsRef.current.add(dirPath);
                nextTree = setDirectoryChildren(nextTree, dirPath, childPage.entries, 'replace');
                nextPagination[dirPath] = {
                  loaded: childPage.entries.length,
                  total: childPage.total,
                  hasMore: childPage.hasMore,
                  truncated: childPage.truncated,
                };
              }
            } catch {
              // Skip deleted or inaccessible folders during refresh.
            }
          }

          if (isActive) {
            filesRef.current = nextTree;
            setFiles(nextTree);
            setDirectoryPagination(nextPagination);
          }
          return;
        }

        // Fallback for older remote servers without `/directory` (or legacy test mocks).
        const response = await api.getFiles(projectId, { signal: controller.signal });
        if (!response.ok) {
          const errorText = await response.text();
          const message = readResponseErrorMessage(errorText);
          console.error('File fetch failed:', response.status, errorText);
          if (isActive) {
            setFiles([]);
            filesRef.current = [];
            setError(message ?? DEFAULT_LOAD_ERROR);
            setErrorKind(isTooLargeError(response.status, message) ? 'too_large' : 'generic');
          }
          return;
        }

        const data = (await response.json()) as FileTreeNode[];
        if (isActive) {
          setIsLazyMode(false);
          isLazyModeRef.current = false;
          filesRef.current = data;
          setFiles(data);
        }
      } catch (err) {
        if ((err as { name?: string }).name === 'AbortError') {
          return;
        }

        console.error('Error fetching files:', err);
        if (isActive) {
          const status = (err as { status?: number }).status ?? 0;
          const message = err instanceof Error && err.message ? err.message : DEFAULT_LOAD_ERROR;
          setFiles([]);
          filesRef.current = [];
          setError(message);
          setErrorKind(isTooLargeError(status, message) ? 'too_large' : 'generic');
        }
      } finally {
        if (isActive) {
          setLoading(false);
        }
      }
    };

    void fetchRoot();

    return () => {
      isActive = false;
      controller.abort();
    };
  }, [selectedProject?.projectId, refreshKey, fetchDirectoryPage]);

  return {
    files,
    loading,
    error,
    errorKind,
    loadingDirs,
    directoryPagination,
    isLazyMode,
    loadDirectory,
    loadMoreDirectory,
    ensurePathLoaded,
    refreshFiles,
  };
}
