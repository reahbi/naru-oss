import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, ExternalLink, FileArchive, FileAudio, FileCode2, FileImage, FileVideo, FileText, File as FileIcon, Loader2 } from 'lucide-react';

import { assetFetch } from '@/shared/api';
import { loadCachedBlobUrl } from '@/modules/chat/utils/assetBlobCache';
import { signedAssetUrl } from '@/modules/chat/utils/assetLinks';
import { ImageLightbox } from '@/modules/chat/transcript/ChatMessageImages';
import SharedFilePreview, { isHtmlPreview, TEXT_PREVIEW } from '@/modules/chat/tools/naru/SharedFilePreview';
import { Button } from '@/shared/ui';
import { mediaKindOf } from '@/shared/media/mediaKind';
import AssetMediaPlayer from '@/modules/chat/media/AssetMediaPlayer';

/** What the server's send_file tool returns (server/modules/send-file). */
export type SharedFile = { sent: true; name: string; asset: string; size: number; mimeType: string; caption: string | null };

const textOf = (value: unknown): string => (typeof value === 'string'
  ? value
  : Array.isArray(value) ? value.map((part) => (part as { text?: string })?.text ?? '').join('') : '');

const tryJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** The tool result reaches the chat as text, MCP content blocks, or those blocks serialized to a string. */
export function parseSharedFile(toolResult: unknown): SharedFile | null {
  let value: unknown = textOf((toolResult as { content?: unknown } | null)?.content);
  for (let depth = 0; depth < 3 && typeof value === 'string'; depth += 1) {
    const parsed = tryJson(value);
    value = Array.isArray(parsed) ? textOf(parsed) : parsed;
  }
  const file = value as SharedFile | null;
  return file && file.sent === true && typeof file.asset === 'string' ? file : null;
}

/** Same unwrapping for an error result, so the card shows the message, not JSON. */
export function sharedFileError(toolResult: unknown): string {
  const text = textOf((toolResult as { content?: unknown } | null)?.content);
  const parsed = tryJson(text);
  return Array.isArray(parsed) ? textOf(parsed) : text;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const iconFor = (mimeType: string, name: string) => (mimeType.startsWith('image/')
  ? FileImage
  : isHtmlPreview(mimeType, name) ? FileCode2
  : mediaKindOf(mimeType, name) === 'video' ? FileVideo
  : mediaKindOf(mimeType, name) === 'audio' ? FileAudio
  : /zip|tar|gzip|compressed|7z|rar/.test(mimeType) ? FileArchive
    : mimeType.startsWith('text/') || /json|pdf|markdown|xml/.test(mimeType) ? FileText : FileIcon);

// Types the browser shows safely in a new tab (never HTML/SVG: those could run
// scripts in naru's own origin). HTML is previewed in a sandboxed frame on the
// page instead — see isHtmlPreview.
const VIEWABLE = /^(image\/(png|jpeg|gif|webp)|application\/pdf|text\/plain|text\/markdown|text\/csv|application\/json)$/;

/**
 * naru (specs/file-transfer.md P1): the asset is no longer stored — the
 * retention sweep removed it. The card says so instead of showing an error.
 */
class AssetGoneError extends Error {}

async function fetchBlob(asset: string): Promise<Blob> {
  const response = await assetFetch(`/api/assets/files/${encodeURIComponent(asset)}`);
  if (response.status === 404) throw new AssetGoneError('Asset no longer stored');
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.blob();
}

/**
 * naru (specs/file-transfer.md P0): the asset is downloaded once and the object
 * URL is kept by the shared cache, so the preview survives scrolling and the
 * download button does not fetch the file a second time.
 */
const loadAsset = (asset: string): Promise<string> => loadCachedBlobUrl(`asset:${asset}`, () => fetchBlob(asset));

/** Hands one URL to the browser as a download. */
function saveAs(url: string, name: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/**
 * naru (M5): a file Claude sent with send_file — name, size, caption, an image
 * preview, and open/download. Works the same live and in reloaded history,
 * because it is drawn from the tool call stored in the transcript.
 */
export default function SharedFileCard({ toolInput, toolResult }: { toolInput: unknown; toolResult: unknown }) {
  const { t } = useTranslation('chat');
  const file = parseSharedFile(toolResult);
  const requestedPath = String((toolInput as { path?: string } | null)?.path ?? '');
  const requestedName = requestedPath.split(/[\\/]/).pop() || 'file';
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [lightbox, setLightbox] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isImage = Boolean(file && /^image\/(png|jpeg|gif|webp)$/.test(file.mimeType));

  useEffect(() => {
    if (!file || !isImage || file.size > 15 * 1024 * 1024) return undefined;
    let active = true;
    loadAsset(file.asset).then((url) => {
      if (active) setPreview(url);
    }).catch((reason) => {
      if (active && reason instanceof AssetGoneError) setGone(true);
    });
    return () => { active = false; };
  }, [file?.asset, isImage, file?.size]);

  const withBlob = async (apply: (url: string) => void) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      apply(await loadAsset(file.asset));
    } catch (reason) {
      if (reason instanceof AssetGoneError) setGone(true);
      else setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // A signed link where we can get one, the blob otherwise — a 100MB blob is
  // what fails on a phone, so it is the fallback rather than the default.
  const download = async () => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      saveAs(await signedAssetUrl(file.asset) ?? await loadAsset(file.asset), file.name);
    } catch (reason) {
      if (reason instanceof AssetGoneError) setGone(true);
      else setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const openInTab = () => withBlob((url) => { window.open(url, '_blank', 'noopener'); });
  // Expands in place rather than opening the blob: URL in a tab: the desktop
  // app hands a new window to the OS, and Windows has no app for "blob".
  const expand = () => (preview ? setLightbox(preview) : void withBlob((url) => setLightbox(url)));
  const loadText = useCallback(() => loadAsset(file?.asset ?? ''), [file?.asset]);
  const isText = Boolean(file && TEXT_PREVIEW.test(file.mimeType));
  // naru (2026-11-22): an HTML page opens rendered in the same dialog.
  const isHtml = Boolean(file && isHtmlPreview(file.mimeType, file.name));
  const open = isImage ? expand : isText || isHtml ? () => setReading(true) : () => void openInTab();

  if (!toolResult) {
    return (
      <div className="flex items-center gap-2 py-1 text-sm text-muted-foreground" data-naru="shared-file">
        <Loader2 className="h-4 w-4 animate-spin" />{t('naruFile.sending', { defaultValue: 'Sending {{name}}…', name: requestedName })}
      </div>
    );
  }
  if (!file) {
    const message = sharedFileError(toolResult);
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300" data-naru="shared-file-error">
        {t('naruFile.failed', { defaultValue: 'Could not send {{name}}', name: requestedName })}{message ? `: ${message}` : ''}
      </div>
    );
  }
  const Icon = iconFor(file.mimeType, file.name);
  const mediaKind = mediaKindOf(file.mimeType, file.name);
  return (
    <div className="my-1 max-w-md overflow-hidden rounded-xl border border-border bg-card shadow-sm" data-naru={gone ? 'shared-file-gone' : 'shared-file'}>
      {preview && (
        <button type="button" onClick={expand} className="block w-full bg-muted/40">
          <img src={preview} alt={file.name} className="max-h-72 w-full object-contain" />
        </button>
      )}
      {mediaKind && !gone && (
        <AssetMediaPlayer asset={file.asset} kind={mediaKind} name={file.name} onGone={() => setGone(true)} className="border-b border-border" />
      )}
      {lightbox && <ImageLightbox src={lightbox} alt={file.name} onClose={() => setLightbox(null)} />}
      {reading && (
        <SharedFilePreview
          name={file.name}
          mimeType={file.mimeType}
          size={file.size}
          load={loadText}
          onDownload={() => void download()}
          onClose={() => setReading(false)}
        />
      )}
      <div className="flex items-center gap-3 px-3 py-2.5">
        <Icon className="h-8 w-8 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-foreground">{file.name}</p>
          {gone ? (
            <p className="truncate text-xs text-muted-foreground" title={requestedPath || undefined}>
              {t('naruFile.cleaned', { defaultValue: 'Cleaned up to save space' })}{requestedPath ? ` · ${requestedPath}` : ''}
            </p>
          ) : (
            <p className="truncate text-xs text-muted-foreground">{formatBytes(file.size)}{file.caption ? ` · ${file.caption}` : ''}</p>
          )}
        </div>
        {!gone && (VIEWABLE.test(file.mimeType) || isHtml) && (
          <Button type="button" size="sm" variant="ghost" className="h-8 w-8 p-0" disabled={busy} onClick={open} aria-label={t('naruFile.open', { defaultValue: 'Open' })}>
            <ExternalLink className="h-4 w-4" />
          </Button>
        )}
        {!gone && (
          <Button type="button" size="sm" variant="outline" className="h-8 gap-1.5" disabled={busy} onClick={() => void download()} data-naru="shared-file-download">
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            {t('naruFile.download', { defaultValue: 'Download' })}
          </Button>
        )}
      </div>
      {error && <p className="px-3 pb-2 text-xs text-red-600 dark:text-red-400">{error}</p>}
    </div>
  );
}
