import { assetFetch } from '@/shared/api';

/**
 * naru (specs/file-transfer.md P2, decision §7 (c)): asks for a short-lived
 * signed link so the browser can fetch the file itself — its own download
 * progress, nothing held in memory, a resume if the connection drops, and (for
 * the media player) playback that starts before the whole file is here.
 *
 * Only an asset stored on this computer can be signed. Another computer's asset
 * arrives through the hub relay and is signed with that computer's secret, so
 * this returns null and the caller falls back to an authenticated blob fetch.
 */
export async function signedAssetUrl(asset: string): Promise<string | null> {
  try {
    const response = await assetFetch(`/api/assets/sign/${encodeURIComponent(asset)}`);
    if (!response.ok) return null;
    const payload = (await response.json()) as { url?: unknown };
    return typeof payload.url === 'string' ? payload.url : null;
  } catch {
    return null;
  }
}
