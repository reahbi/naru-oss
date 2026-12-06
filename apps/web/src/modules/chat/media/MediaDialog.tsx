import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';

import MediaPlayer from '@/shared/media/MediaPlayer';
import type { MediaKind } from '@/shared/media/mediaKind';

/**
 * naru (chat media player, 2026-11-05): plays a clip over the page, the media
 * counterpart of ImageLightbox — dark backdrop, closes on backdrop click, the
 * close button or Escape. Used for a file attached in the composer but not
 * sent yet, which exists only in the browser.
 */
export default function MediaDialog({
  src,
  kind,
  name,
  startAt,
  refreshSrc,
  onClose,
}: {
  src: string;
  kind: MediaKind;
  name: string;
  startAt?: number;
  refreshSrc?: () => Promise<string | null>;
  /** Gets the second playback stopped at, so the small player can follow. */
  onClose: (at: number) => void;
}) {
  const { t } = useTranslation('chat');
  const timeRef = useRef(startAt ?? 0);
  const close = () => onClose(timeRef.current);
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose(timeRef.current);
      }
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [onClose]);

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 backdrop-blur-sm"
      onClick={close}
      role="dialog"
      aria-modal="true"
      aria-label={name}
      data-naru="media-dialog"
    >
      <button
        type="button"
        onClick={close}
        aria-label={t('naruFile.close', { defaultValue: 'Close' })}
        className="absolute right-4 top-4 rounded-full bg-white/10 p-2 text-white transition-colors hover:bg-white/20"
      >
        <X className="h-5 w-5" />
      </button>
      <div
        onClick={(event) => event.stopPropagation()}
        className={kind === 'video'
          ? 'w-[min(92vw,960px)] overflow-hidden rounded-lg bg-card shadow-2xl'
          : 'w-[min(92vw,28rem)] rounded-lg bg-card p-3 shadow-2xl'}
      >
        {kind === 'audio' && <p className="mb-2 truncate px-1 text-sm font-medium text-foreground">{name}</p>}
        <MediaPlayer src={src} kind={kind} name={name} autoPlay autoFocus startAt={startAt} refreshSrc={refreshSrc} onTime={(at) => { timeRef.current = at; }} mediaClassName={kind === 'video' ? 'max-h-[80vh]' : undefined} className={kind === 'video' ? 'pb-1' : undefined} />
      </div>
    </div>,
    document.body,
  );
}
