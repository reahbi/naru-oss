/**
 * naru (chat media player, 2026-11-05): whether a file is a video or audio
 * clip the in-app player should take.
 *
 * The extension wins over the stored type: sends recorded before the server
 * fix carry `application/mp4` for an .mp4, and an upload's type is whatever the
 * browser guessed. A format the browser cannot decode still gets the player,
 * which then says so and leaves the download button.
 */
export type MediaKind = 'video' | 'audio';

const VIDEO_EXT = new Set(['mp4', 'm4v', 'webm', 'mov', 'mkv', 'ogv']);
const AUDIO_EXT = new Set(['mp3', 'm4a', 'aac', 'wav', 'ogg', 'oga', 'opus', 'flac', 'weba']);

export function mediaKindOf(mimeType?: string | null, name?: string | null): MediaKind | null {
  const ext = (name ?? '').toLowerCase().split('.').pop() ?? '';
  if (name && name.includes('.')) {
    if (VIDEO_EXT.has(ext)) return 'video';
    if (AUDIO_EXT.has(ext)) return 'audio';
  }
  const type = (mimeType ?? '').toLowerCase();
  if (type.startsWith('video/') || type === 'application/mp4') return 'video';
  if (type.startsWith('audio/')) return 'audio';
  return null;
}
