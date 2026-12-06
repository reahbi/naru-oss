import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2, Play } from 'lucide-react';

import { assetFetch } from '@/shared/api';
import MediaPlayer from '@/shared/media/MediaPlayer';
import MediaDialog from '@/modules/chat/media/MediaDialog';
import type { MediaKind } from '@/shared/media/mediaKind';
import { signedAssetUrl } from '@/modules/chat/utils/assetLinks';

type Source = { url: string; signed: boolean };

/**
 * naru (chat media player, 2026-11-05): a video or audio clip stored in the
 * chat attachment store, played in place.
 *
 * Nothing is fetched until the user presses play, so scrolling a long chat
 * costs no network. Then a signed link lets the browser stream and seek with
 * byte ranges; an asset on another computer (no signed link through the hub)
 * is fetched whole as a blob instead.
 */
export default function AssetMediaPlayer({
  asset,
  kind,
  name,
  onGone,
  className,
}: {
  asset: string;
  kind: MediaKind;
  name: string;
  onGone?: () => void;
  className?: string;
}) {
  const { t } = useTranslation('chat');
  const [source, setSource] = useState<Source | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // "View larger": the second the small player was at, while the dialog is open.
  const [expandedAt, setExpandedAt] = useState<number | null>(null);
  const [seekRequest, setSeekRequest] = useState<{ at: number; id: number } | null>(null);
  const blobUrlRef = useRef<string | null>(null);
  const aliveRef = useRef(true);

  useEffect(() => () => {
    aliveRef.current = false;
    if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current);
  }, []);

  const start = async () => {
    setLoading(true);
    setError(null);
    try {
      const signed = await signedAssetUrl(asset);
      if (signed) {
        if (aliveRef.current) setSource({ url: signed, signed: true });
        return;
      }
      const response = await assetFetch(`/api/assets/files/${encodeURIComponent(asset)}`);
      if (response.status === 404) {
        onGone?.();
        return;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const url = URL.createObjectURL(await response.blob());
      if (!aliveRef.current) {
        URL.revokeObjectURL(url);
        return;
      }
      blobUrlRef.current = url;
      setSource({ url, signed: false });
    } catch (reason) {
      if (aliveRef.current) setError((reason as Error).message);
    } finally {
      if (aliveRef.current) setLoading(false);
    }
  };

  if (source) {
    const refreshSrc = source.signed ? () => signedAssetUrl(asset) : undefined;
    return (
      <>
        <MediaPlayer
          src={source.url}
          kind={kind}
          name={name}
          autoPlay
          autoFocus
          refreshSrc={refreshSrc}
          seekRequest={seekRequest}
          onExpand={kind === 'video' ? (at) => setExpandedAt(at) : undefined}
          className={className}
          mediaClassName={kind === 'video' ? 'max-h-72' : undefined}
        />
        {expandedAt !== null && (
          <MediaDialog
            src={source.url}
            kind={kind}
            name={name}
            startAt={expandedAt}
            refreshSrc={refreshSrc}
            onClose={(at) => {
              setExpandedAt(null);
              setSeekRequest((previous) => ({ at, id: (previous?.id ?? 0) + 1 }));
            }}
          />
        )}
      </>
    );
  }

  const label = t('naruMedia.play', { defaultValue: 'Play {{name}}', name });
  const icon = loading ? <Loader2 className="h-5 w-5 animate-spin" /> : <Play className="h-5 w-5 translate-x-px fill-current" />;
  return (
    <div className={className}>
      {kind === 'video' ? (
        <button
          type="button"
          onClick={() => void start()}
          disabled={loading}
          aria-label={label}
          data-naru="media-start"
          className="flex aspect-video max-h-72 w-full items-center justify-center bg-muted/60 transition-colors hover:bg-muted"
        >
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-background/90 text-foreground shadow-sm">{icon}</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={() => void start()}
          disabled={loading}
          aria-label={label}
          data-naru="media-start"
          className="flex h-10 w-full items-center gap-2 bg-muted/40 px-3 text-sm text-foreground transition-colors hover:bg-muted"
        >
          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-background text-foreground shadow-sm [&>svg]:h-3.5 [&>svg]:w-3.5">{icon}</span>
          <span className="text-muted-foreground">{t('naruMedia.listen', { defaultValue: 'Listen' })}</span>
        </button>
      )}
      {error && <p className="px-3 py-1 text-xs text-red-600 dark:text-red-400">{error}</p>}
    </div>
  );
}
