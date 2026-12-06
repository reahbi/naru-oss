import mime from 'mime-types';

/**
 * naru (chat media player, 2026-11-05): the media type a stored file is
 * labelled and served with.
 *
 * `mime-types` says `application/mp4` for `.mp4` (the container's registered
 * type), so a sent video was labelled as a plain file and the chat showed only
 * a download card. Browsers and the chat expect `video/mp4`.
 */
const OVERRIDES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
};

export function mediaTypeFor(filePath: string): string {
  const dot = filePath.lastIndexOf('.');
  const override = dot >= 0 ? OVERRIDES[filePath.slice(dot).toLowerCase()] : undefined;
  return override ?? (mime.lookup(filePath) || 'application/octet-stream');
}
