import type { DragEvent, ReactNode, RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';

import type { FileTreeNode as FileTreeNodeType, FileTreeViewMode } from '@/shared/types';
import {
  ROOT_DIRECTORY_KEY,
  type DirectoryPaginationInfo,
} from '@/modules/file-tree/hooks/useFileTreeData';
import FileTreeNode from '@/modules/file-tree/FileTreeNode';

type FileTreeListProps = {
  items: FileTreeNodeType[];
  viewMode: FileTreeViewMode;
  expandedDirs: Set<string>;
  loadingDirs?: Set<string>;
  directoryPagination?: Record<string, DirectoryPaginationInfo>;
  onLoadMore?: (dirPath: string) => void;
  isSearchMode?: boolean;
  onItemClick: (item: FileTreeNodeType) => void;
  renderFileIcon: (filename: string) => ReactNode;
  formatFileSize: (bytes?: number) => string;
  formatRelativeTime: (date?: string) => string;
  onRename?: (item: FileTreeNodeType) => void;
  onDelete?: (item: FileTreeNodeType) => void;
  onNewFile?: (path: string) => void;
  onNewFolder?: (path: string) => void;
  onCopyPath?: (item: FileTreeNodeType) => void;
  onDownload?: (item: FileTreeNodeType) => void;
  onUpload?: (path: string) => void;
  onRefresh?: () => void;
  // Drag-and-drop upload targeting
  dropTarget?: string | null;
  onItemDragOver?: (event: DragEvent<HTMLDivElement>, targetPath: string) => void;
  // Rename state for inline editing
  renamingItem?: FileTreeNodeType | null;
  renameValue?: string;
  setRenameValue?: (value: string) => void;
  handleConfirmRename?: () => void;
  handleCancelRename?: () => void;
  renameInputRef?: RefObject<HTMLInputElement>;
  operationLoading?: boolean;
};

/** Rendered by FileTreeBody to lay out the tree rows for the active view mode. */
export default function FileTreeList({
  items,
  viewMode,
  expandedDirs,
  loadingDirs,
  directoryPagination,
  onLoadMore,
  isSearchMode,
  onItemClick,
  renderFileIcon,
  formatFileSize,
  formatRelativeTime,
  onRename,
  onDelete,
  onNewFile,
  onNewFolder,
  onCopyPath,
  onDownload,
  onUpload,
  onRefresh,
  dropTarget,
  onItemDragOver,
  renamingItem,
  renameValue,
  setRenameValue,
  handleConfirmRename,
  handleCancelRename,
  renameInputRef,
  operationLoading,
}: FileTreeListProps) {
  const { t } = useTranslation();
  const rootPagination = !isSearchMode ? directoryPagination?.[ROOT_DIRECTORY_KEY] : undefined;
  const isRootLoadingMore = Boolean(loadingDirs?.has(ROOT_DIRECTORY_KEY));

  return (
    <div>
      {items.map((item) => (
        <FileTreeNode
          key={item.path}
          item={item}
          level={0}
          viewMode={viewMode}
          expandedDirs={expandedDirs}
          loadingDirs={loadingDirs}
          directoryPagination={directoryPagination}
          onLoadMore={onLoadMore}
          isSearchMode={isSearchMode}
          onItemClick={onItemClick}
          renderFileIcon={renderFileIcon}
          formatFileSize={formatFileSize}
          formatRelativeTime={formatRelativeTime}
          onRename={onRename}
          onDelete={onDelete}
          onNewFile={onNewFile}
          onNewFolder={onNewFolder}
          onCopyPath={onCopyPath}
          onDownload={onDownload}
          onUpload={onUpload}
          onRefresh={onRefresh}
          dropTarget={dropTarget}
          onItemDragOver={onItemDragOver}
          renamingItem={renamingItem}
          renameValue={renameValue}
          setRenameValue={setRenameValue}
          handleConfirmRename={handleConfirmRename}
          handleCancelRename={handleCancelRename}
          renameInputRef={renameInputRef}
          operationLoading={operationLoading}
        />
      ))}
      {rootPagination?.hasMore && onLoadMore && (
        <div className="px-2 py-1.5">
          <button
            type="button"
            disabled={isRootLoadingMore}
            onClick={() => onLoadMore(ROOT_DIRECTORY_KEY)}
            className="inline-flex items-center gap-1.5 rounded px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-60"
          >
            {isRootLoadingMore ? (
              <>
                <Loader2 className="h-3 w-3 animate-spin" />
                <span>{t('fileTree.loadingMore')}</span>
              </>
            ) : (
              <span>
                {t(
                  rootPagination.truncated ? 'fileTree.loadMorePartial' : 'fileTree.loadMore',
                  {
                    loaded: rootPagination.loaded.toLocaleString(),
                    total: rootPagination.total.toLocaleString(),
                  },
                )}
              </span>
            )}
          </button>
        </div>
      )}
      {!rootPagination?.hasMore && rootPagination?.truncated && (
        <div className="px-2 py-1.5 text-xs text-muted-foreground">
          {t('fileTree.directoryTruncated', { total: rootPagination.total.toLocaleString() })}
        </div>
      )}
    </div>
  );
}
