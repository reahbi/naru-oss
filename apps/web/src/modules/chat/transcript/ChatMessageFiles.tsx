import { DownloadIcon, FileArchiveIcon, FileAudioIcon, FileCodeIcon, FileIcon, FileTextIcon, FileVideoIcon } from 'lucide-react';
import { useState } from 'react';

import { api } from '@/shared/api';
import type { ChatAttachment } from '@/shared/types';
import { mediaKindOf } from '@/shared/media/mediaKind';
import AssetMediaPlayer from '@/modules/chat/media/AssetMediaPlayer';

type ChatMessageFilesProps = {
  files: ChatAttachment[];
};

const formatFileSize = (size?: number) => {
  if (typeof size !== 'number') return null;
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
};

const getFileIcon = (file: ChatAttachment) => {
  const name = (file.name || file.path || '').toLowerCase();
  const mimeType = file.mimeType || '';
  const media = mediaKindOf(mimeType, name);
  if (media === 'video') return FileVideoIcon;
  if (media === 'audio') return FileAudioIcon;
  if (mimeType.startsWith('text/') || /\.(md|txt|pdf|docx?)$/.test(name)) return FileTextIcon;
  if (/\.(zip|rar|7z|tar|gz)$/.test(name)) return FileArchiveIcon;
  if (/\.(js|jsx|ts|tsx|py|rb|go|rs|java|c|cpp|css|html|json|ya?ml)$/.test(name)) return FileCodeIcon;
  return FileIcon;
};

function ChatMessageFile({ file }: { file: ChatAttachment }) {
  const [isDownloading, setIsDownloading] = useState(false);
  const name = file.name || file.path?.split(/[\\/]/).pop() || 'Attached file';
  const FileTypeIcon = getFileIcon(file);
  const size = formatFileSize(file.size);
  const storedName = file.path?.split(/[\\/]/).pop();
  const mediaKind = storedName ? mediaKindOf(file.mimeType, name) : null;

  const download = async () => {
    if (!file.path || isDownloading) return;
    const storedName = file.path.split(/[\\/]/).pop();
    if (!storedName) return;

    setIsDownloading(true);
    try {
      const response = await api.assets.file(storedName);
      if (!response.ok) return;
      const blobUrl = URL.createObjectURL(await response.blob());
      const anchor = document.createElement('a');
      anchor.href = blobUrl;
      anchor.download = name;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 0);
    } catch (error) {
      console.error(`Failed to download attachment "${name}":`, error);
    } finally {
      setIsDownloading(false);
    }
  };

  const row = (
    <button
      type="button"
      onClick={() => void download()}
      disabled={!file.path || isDownloading}
      className={`group/file flex max-w-full items-center gap-3 bg-card px-3 py-2.5 text-left transition-colors hover:bg-accent/60 disabled:cursor-default disabled:hover:bg-card ${
        mediaKind ? 'w-full' : 'w-64 rounded-xl border border-border/50 shadow-sm'
      }`}
      aria-label={`Download ${name}`}
    >
      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
        <FileTypeIcon className="h-5 w-5" aria-hidden />
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-foreground" title={name}>{name}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">{size || 'File attachment'}</p>
      </div>
      <DownloadIcon
        className={`h-4 w-4 shrink-0 text-muted-foreground transition-colors group-hover/file:text-foreground ${
          isDownloading ? 'animate-pulse' : ''
        }`}
        aria-hidden
      />
    </button>
  );

  // naru (chat media player, 2026-11-05): a video or audio attachment plays
  // in place above its download row.
  if (!mediaKind || !storedName) return row;
  return (
    <div className="w-80 max-w-full overflow-hidden rounded-xl border border-border/50 bg-card shadow-sm" data-naru="message-file">
      <AssetMediaPlayer asset={storedName} kind={mediaKind} name={name} className="border-b border-border/50" />
      {row}
    </div>
  );
}

/**
 * Rendered by chat's MessageComponent to list the non-image file attachments
 * on a user turn as downloadable cards.
 */
export default function ChatMessageFiles({ files }: ChatMessageFilesProps) {
  if (!files?.length) return null;

  return (
    <div className="flex max-w-full flex-wrap justify-end gap-2">
      {files.map((file, index) => (
        <ChatMessageFile key={file.path || file.name || index} file={file} />
      ))}
    </div>
  );
}
