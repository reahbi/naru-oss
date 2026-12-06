import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Maximize2 } from 'lucide-react';

import { cn } from '@/shared/utils';
import type { MediaKind } from '@/shared/media/mediaKind';

/** How far ← and → move. */
export const SEEK_STEP_SECONDS = 10;

const PLAYER_SELECTOR = '[data-naru="media-player"]';

const isEditable = (element: Element | null): boolean => Boolean(element && (
  element instanceof HTMLInputElement
  || element instanceof HTMLTextAreaElement
  || element instanceof HTMLSelectElement
  || (element as HTMLElement).isContentEditable
));

type MediaPlayerProps = {
  src: string;
  kind: MediaKind;
  name: string;
  autoPlay?: boolean;
  autoFocus?: boolean;
  /**
   * Hands back a fresh address when the current one stopped working — a signed
   * link lives a few minutes, and a seek after that is refused. The player
   * swaps it in and carries on from the same second.
   */
  refreshSrc?: () => Promise<string | null>;
  /** Second to start from once the clip is loaded (a player opened from another one). */
  startAt?: number;
  /** Moves an already loaded clip to a second; a new `id` is a new request. */
  seekRequest?: { at: number; id: number } | null;
  /** Shows the "view larger" button; gets the second playback was at. */
  onExpand?: (at: number) => void;
  /** Reports where playback is, as it moves. */
  onTime?: (seconds: number) => void;
  className?: string;
  mediaClassName?: string;
};

/**
 * naru (chat media player, 2026-11-05): the browser's own <video>/<audio>
 * controls plus the keys people expect from a video site — ← / → move 10
 * seconds, Space plays or pauses.
 *
 * The keys belong to the player that has focus (it was clicked), otherwise to
 * the one under the mouse — but never while the user is typing somewhere, so
 * the arrows in the composer still move the caret.
 */
export default function MediaPlayer({
  src,
  kind,
  name,
  autoPlay = false,
  autoFocus = false,
  refreshSrc,
  startAt,
  seekRequest,
  onExpand,
  onTime,
  className,
  mediaClassName,
}: MediaPlayerProps) {
  const { t } = useTranslation('chat');
  const wrapperRef = useRef<HTMLDivElement>(null);
  const mediaRef = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const hoveredRef = useRef(false);
  const resumeRef = useRef<{ time: number; play: boolean } | null>(startAt ? { time: startAt, play: autoPlay } : null);
  // Where playback last was while the clip was loaded. A failed request resets
  // the element to 0 before `error` fires, so this is what a refresh resumes.
  const lastTimeRef = useRef(0);
  // A refreshed address and a failure both belong to the `src` they happened
  // under; a new `src` from the parent starts clean.
  const [refreshed, setRefreshed] = useState<{ base: string; url: string; count: number } | null>(null);
  const [failedFor, setFailedFor] = useState<string | null>(null);
  const currentSrc = refreshed?.base === src ? refreshed.url : src;
  const refreshCount = refreshed?.base === src ? refreshed.count : 0;
  const failed = failedFor === src;

  useEffect(() => {
    if (autoFocus) wrapperRef.current?.focus({ preventScroll: true });
  }, [autoFocus]);

  useEffect(() => {
    const media = mediaRef.current;
    if (!media || !seekRequest) return;
    if (media.readyState >= 1) media.currentTime = seekRequest.at;
    else resumeRef.current = { time: seekRequest.at, play: false };
  }, [seekRequest]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const wrapper = wrapperRef.current;
      const media = mediaRef.current;
      if (!wrapper || !media || event.altKey || event.ctrlKey || event.metaKey) return;
      const active = document.activeElement;
      const focused = wrapper.contains(active);
      const fullscreen = Boolean(document.fullscreenElement && wrapper.contains(document.fullscreenElement));
      const hovered = hoveredRef.current
        && !isEditable(active)
        && !active?.closest(PLAYER_SELECTOR);
      if (!focused && !fullscreen && !hovered) return;

      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        const step = event.key === 'ArrowLeft' ? -SEEK_STEP_SECONDS : SEEK_STEP_SECONDS;
        const end = Number.isFinite(media.duration) ? media.duration : Infinity;
        media.currentTime = Math.min(Math.max(0, media.currentTime + step), end);
      } else if (event.key === ' ' || event.key === 'k' || event.key === 'K') {
        if (event.repeat) return;
        if (media.paused) void media.play().catch(() => {});
        else media.pause();
      } else {
        return;
      }
      // The native controls would also seek (5 s) or toggle on the same key.
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, []);

  const onError = () => {
    const media = mediaRef.current;
    const base = src;
    if (!refreshSrc || refreshCount >= 2) {
      setFailedFor(base);
      return;
    }
    resumeRef.current = media ? { time: media.currentTime || lastTimeRef.current, play: !media.paused || autoPlay } : null;
    void refreshSrc().then((next) => {
      if (next) setRefreshed({ base, url: next, count: refreshCount + 1 });
      else setFailedFor(base);
    }).catch(() => setFailedFor(base));
  };

  const onLoadedMetadata = () => {
    const media = mediaRef.current;
    const resume = resumeRef.current;
    if (!media || !resume) return;
    resumeRef.current = null;
    media.currentTime = resume.time;
    if (resume.play) void media.play().catch(() => {});
  };

  const onTimeUpdate = () => {
    const media = mediaRef.current;
    if (media && media.readyState >= 1 && !resumeRef.current) {
      lastTimeRef.current = media.currentTime;
      onTime?.(media.currentTime);
    }
  };

  const expand = () => {
    const media = mediaRef.current;
    if (!media || !onExpand) return;
    const at = media.currentTime;
    media.pause();
    onExpand(at);
  };

  const common = {
    ref: mediaRef,
    src: currentSrc,
    controls: true,
    preload: 'metadata' as const,
    autoPlay,
    onError,
    onLoadedMetadata,
    onTimeUpdate,
    'aria-label': name,
  };

  return (
    <div
      ref={wrapperRef}
      tabIndex={-1}
      data-naru="media-player"
      className={cn('flex flex-col gap-1 outline-none', className)}
      onMouseEnter={() => { hoveredRef.current = true; }}
      onMouseLeave={() => { hoveredRef.current = false; }}
    >
      {failed ? (
        <p className="px-3 py-2 text-xs text-muted-foreground" data-naru="media-failed">
          {t('naruMedia.failed', { defaultValue: 'This format cannot play here. Download it to open.' })}
        </p>
      ) : kind === 'video' ? (
        <video {...common} playsInline className={cn('w-full bg-black', mediaClassName)} />
      ) : (
        <audio {...common} className={cn('w-full', mediaClassName)} />
      )}
      {!failed && (
        <div className="flex items-center justify-between gap-2 px-1">
          {onExpand ? (
            <button
              type="button"
              onClick={expand}
              data-naru="media-expand"
              className="flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <Maximize2 className="h-3.5 w-3.5" aria-hidden />
              {t('naruMedia.expand', { defaultValue: 'View larger' })}
            </button>
          ) : <span />}
          <p className="select-none text-right text-[11px] leading-4 text-muted-foreground">
            {t('naruMedia.keys', { defaultValue: '← → 10 s · Space play/pause' })}
          </p>
        </div>
      )}
    </div>
  );
}
