import type { TFunction } from 'i18next';

import { getLocaleMeta } from '@shared/locales';
import { i18n } from '@/modules/i18n';
import type { FileTreeNode, FileTreeSearchEntry } from '@/shared/types';

const IMAGE_FILE_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'svg',
  'webp',
  'ico',
  'bmp',
]);

export function filterFileTree(items: FileTreeNode[], query: string): FileTreeNode[] {
  return items.reduce<FileTreeNode[]>((filteredItems, item) => {
    const matchesName = item.name.toLowerCase().includes(query);
    const filteredChildren =
      item.type === 'directory' && item.children ? filterFileTree(item.children, query) : [];

    if (matchesName || filteredChildren.length > 0) {
      filteredItems.push({
        ...item,
        children: filteredChildren,
      });
    }

    return filteredItems;
  }, []);
}

function joinWithDetectedSeparator(basePath: string, segment: string): string {
  const separator = basePath.includes('\\') && !basePath.includes('/') ? '\\' : '/';
  if (basePath.endsWith('/') || basePath.endsWith('\\')) {
    return `${basePath}${segment}`;
  }
  return `${basePath}${separator}${segment}`;
}

function sortTreeNodes(nodes: FileTreeNode[]): FileTreeNode[] {
  nodes.sort((left, right) => {
    if (left.type !== right.type) {
      return left.type === 'directory' ? -1 : 1;
    }
    return left.name.localeCompare(right.name);
  });
  for (const node of nodes) {
    if (node.type === 'directory' && node.children && node.children.length > 0) {
      sortTreeNodes(node.children);
    }
  }
  return nodes;
}

/**
 * Turns flat server-search hits into a pruned tree with synthetic ancestor
 * folders so FileTreeList can display search matches with full folder context.
 */
export function buildTreeFromSearchResults(
  projectRoot: string | undefined,
  results: FileTreeSearchEntry[],
): FileTreeNode[] {
  const rootNodes: FileTreeNode[] = [];
  const rootByName = new Map<string, FileTreeNode>();

  const deriveBaseRoot = (): string => {
    if (projectRoot) {
      return projectRoot.replace(/[\\/]+$/, '');
    }
    const first = results[0];
    if (!first) return '';
    const relLen = first.relativePath.length;
    if (first.path.length > relLen) {
      return first.path.slice(0, first.path.length - relLen).replace(/[\\/]+$/, '');
    }
    return '';
  };

  const baseRoot = deriveBaseRoot();

  for (const entry of results) {
    const segments = entry.relativePath.split('/').filter(Boolean);
    if (segments.length === 0) continue;

    let currentList = rootNodes;
    let currentMap = rootByName;
    let currentPath = baseRoot;

    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index];
      const isLeaf = index === segments.length - 1;
      currentPath = isLeaf ? entry.path : joinWithDetectedSeparator(currentPath, segment);

      let existing = currentMap.get(segment);
      if (!existing) {
        existing = isLeaf
          ? {
              name: entry.name,
              type: entry.type,
              path: entry.path,
              size: entry.size,
              modified: entry.modified ?? undefined,
              permissionsRwx: entry.permissionsRwx,
              ...(entry.type === 'directory' ? { children: [] } : {}),
            }
          : {
              name: segment,
              type: 'directory',
              path: currentPath,
              children: [],
            };
        currentList.push(existing);
        currentMap.set(segment, existing);
      } else if (isLeaf) {
        existing.path = entry.path;
        existing.size = entry.size;
        existing.modified = entry.modified ?? undefined;
        existing.permissionsRwx = entry.permissionsRwx;
      }

      if (!isLeaf && existing.type === 'directory') {
        if (!existing.children) {
          existing.children = [];
        }
        const nextMap = new Map<string, FileTreeNode>();
        for (const child of existing.children) {
          nextMap.set(child.name, child);
        }
        currentList = existing.children;
        currentMap = nextMap;
      }
    }
  }

  return sortTreeNodes(rootNodes);
}

/**
 * Replaces or appends children for a directory node identified by `targetPath`.
 */
export function setDirectoryChildren(
  nodes: FileTreeNode[],
  targetPath: string,
  children: FileTreeNode[],
  mode: 'replace' | 'append' = 'replace',
): FileTreeNode[] {
  let changed = false;

  const updated = nodes.map((node) => {
    if (node.type === 'directory' && node.path === targetPath) {
      changed = true;
      if (mode === 'append' && node.children) {
        const seen = new Set(node.children.map((child) => child.path));
        const merged = [...node.children];
        for (const child of children) {
          if (!seen.has(child.path)) {
            seen.add(child.path);
            merged.push(child);
          }
        }
        return { ...node, children: merged };
      }
      return { ...node, children };
    }

    if (node.type === 'directory' && node.children && node.children.length > 0) {
      const nextChildren = setDirectoryChildren(node.children, targetPath, children, mode);
      if (nextChildren !== node.children) {
        changed = true;
        return { ...node, children: nextChildren };
      }
    }

    return node;
  });

  return changed ? updated : nodes;
}

export function findDirectoryNode(nodes: FileTreeNode[], targetPath: string): FileTreeNode | null {
  for (const node of nodes) {
    if (node.type === 'directory') {
      if (node.path === targetPath) {
        return node;
      }
      if (node.children) {
        const found = findDirectoryNode(node.children, targetPath);
        if (found) return found;
      }
    }
  }
  return null;
}

// During search we auto-expand every directory present in the filtered subtree.
export function collectExpandedDirectoryPaths(items: FileTreeNode[]): string[] {
  const paths: string[] = [];

  const visit = (nodes: FileTreeNode[]) => {
    nodes.forEach((node) => {
      if (node.type === 'directory' && node.children && node.children.length > 0) {
        paths.push(node.path);
        visit(node.children);
      }
    });
  };

  visit(items);
  return paths;
}

export function formatFileSize(bytes?: number): string {
  if (!bytes || bytes === 0) {
    return '0 B';
  }

  const base = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const index = Math.floor(Math.log(bytes) / Math.log(base));

  return `${(bytes / Math.pow(base, index)).toFixed(1).replace(/\.0$/, '')} ${sizes[index]}`;
}

export function formatRelativeTime(date: string | undefined, t: TFunction): string {
  if (!date) {
    return '-';
  }

  const now = new Date();
  const past = new Date(date);
  const diffInSeconds = Math.floor((now.getTime() - past.getTime()) / 1000);

  if (diffInSeconds < 60) {
    return t('fileTree.justNow');
  }

  if (diffInSeconds < 3600) {
    return t('fileTree.minAgo', { count: Math.floor(diffInSeconds / 60) });
  }

  if (diffInSeconds < 86400) {
    return t('fileTree.hoursAgo', { count: Math.floor(diffInSeconds / 3600) });
  }

  if (diffInSeconds < 2592000) {
    return t('fileTree.daysAgo', { count: Math.floor(diffInSeconds / 86400) });
  }

  return past.toLocaleDateString(getLocaleMeta(i18n.language).bcp47);
}

export function isImageFile(filename: string): boolean {
  const extension = filename.split('.').pop()?.toLowerCase();
  return Boolean(extension && IMAGE_FILE_EXTENSIONS.has(extension));
}

