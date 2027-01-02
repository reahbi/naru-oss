import type { DragEvent, ReactNode, RefObject } from 'react';
import { AlertTriangle, Folder, Loader2, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { FileTreeNode, FileTreeViewMode } from '@/shared/types';
import type {
  DirectoryPaginationInfo,
  FileTreeErrorKind,
} from '@/modules/file-tree/hooks/useFileTreeData';
import { FILE_TREE_SEARCH_RESULT_LIMIT } from '@/modules/file-tree/hooks/useFileTreeSearch';
import FileTreeEmptyState from '@/modules/file-tree/FileTreeEmptyState';
import FileTreeList from '@/modules/file-tree/FileTreeList';

type FileTreeBodyProps = {
  files: FileTreeNode[];
  filteredFiles: FileTreeNode[];
  error?: string | null;
  errorKind?: FileTreeErrorKind;
  searchQuery: string;
  searching?: boolean;
  searchTruncated?: boolean;
  searchResultCount?: number;
  viewMode: FileTreeViewMode;
  expandedDirs: Set<string>;
  loadingDirs?: Set<string>;
  directoryPagination?: Record<string, DirectoryPaginationInfo>;
  onLoadMore?: (dirPath: string) => void;
  onItemClick: (item: FileTreeNode) => void;
  renderFileIcon: (filename: string) => ReactNode;
  formatFileSize: (bytes?: number) => string;
  formatRelativeTime: (date?: string) => string;
  onRename?: (item: FileTreeNode) => void;
  onDelete?: (item: FileTreeNode) => void;
  onNewFile?: (path: string) => void;
  onNewFolder?: (path: string) => void;
  onCopyPath?: (item: FileTreeNode) => void;
  onDownload?: (item: FileTreeNode) => void;
  onUpload?: (path: string) => void;
  onRefresh?: () => void;
  // Drag-and-drop upload targeting
  dropTarget?: string | null;
  onItemDragOver?: (event: DragEvent<HTMLDivElement>, targetPath: string) => void;
  // Rename state for inline editing
  renamingItem?: FileTreeNode | null;
  renameValue?: string;
  setRenameValue?: (value: string) => void;
  handleConfirmRename?: () => void;
  handleCancelRename?: () => void;
  renameInputRef?: RefObject<HTMLInputElement>;
  operationLoading?: boolean;
};

/** Rendered by FileTree to choose between the empty/error states and the file list. */
export default function FileTreeBody({
  files,
  filteredFiles,
  error,
  errorKind,
  searchQuery,
  searching,
  searchTruncated,
  searchResultCount,
  viewMode,
  expandedDirs,
  loadingDirs,
  directoryPagination,
  onLoadMore,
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
}: FileTreeBodyProps) {
  const { t } = useTranslation();
  const isSearchMode = Boolean(searchQuery.trim());
  const errorDescription = errorKind === 'too_large' ? t('fileTree.loadFailedTooLarge') : error;

  return (
    <>
      {error ? (
        <FileTreeEmptyState
          icon={AlertTriangle}
          title={t('fileTree.loadFailed')}
          description={errorDescription ?? ''}
        />
      ) : files.length === 0 ? (
        <FileTreeEmptyState
          icon={Folder}
          title={t('fileTree.noFilesFound')}
          description={t('fileTree.checkProjectPath')}
        />
      ) : searching && filteredFiles.length === 0 && isSearchMode ? (
        <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>{t('fileTree.searching')}</span>
        </div>
      ) : filteredFiles.length === 0 && isSearchMode ? (
        <FileTreeEmptyState
          icon={Search}
          title={t('fileTree.noMatchesFound')}
          description={t('fileTree.tryDifferentSearch')}
        />
      ) : (
        <>
          {searching && isSearchMode && (
            <div className="flex items-center gap-1.5 px-2 py-1 text-xs text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" />
              <span>{t('fileTree.searching')}</span>
            </div>
          )}
          <FileTreeList
            items={filteredFiles}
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
          {!searching && isSearchMode && searchTruncated && (
            <div className="px-2 py-1.5 text-xs text-muted-foreground">
              {(searchResultCount ?? 0) >= FILE_TREE_SEARCH_RESULT_LIMIT
                ? t('fileTree.searchTruncated', { count: searchResultCount ?? filteredFiles.length })
                : t('fileTree.searchPartiallyScanned')}
            </div>
          )}
        </>
      )}
    </>
  );
}
