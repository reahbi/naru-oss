/**
 * naru (M17, docs/specs/side-view.md §12): fits a whole-page frame to the size a
 * viewer shows it at. An Aside tab on a Retina Mac is captured at 3280 px across
 * (about 190 KB) and drawn in a side view about 600 px wide: the viewer's browser
 * threw most of it away, and the text came out blurred. Shrinking it here first
 * sends a third of the bytes and draws sharper.
 *
 * `sharp` is loaded on first use. If it cannot load (a computer without its native
 * part), frames go out as captured, as before.
 */

export type FitSize = { w: number; h: number };

/** Shrink only when it saves enough to be worth a re-encode. */
const MAX_SCALE = 0.8;

type SharpModule = typeof import('sharp');
let loading: Promise<SharpModule | null> | null = null;
let unavailable = false;

function loadSharp(): Promise<SharpModule | null> {
  loading ??= import('sharp')
    .then((module) => ((module as unknown as { default?: SharpModule }).default ?? (module as unknown as SharpModule)))
    .catch((error: unknown) => {
      unavailable = true;
      console.warn('[browser-live] frames are sent unscaled: sharp did not load', (error as Error)?.message || error);
      return null;
    });
  return loading;
}

/** False once `sharp` failed to load: frames then go out unscaled. */
export function canFitFrames(): boolean {
  return !unavailable;
}

/** The frame shrunk to fit inside `fit` (device pixels), or the frame itself when it already fits or anything fails. */
export async function fitJpeg(jpeg: Buffer, fit: FitSize, quality: number): Promise<Buffer> {
  const sharp = await loadSharp();
  if (!sharp) return jpeg;
  try {
    const meta = await sharp(jpeg).metadata();
    if (!meta.width || !meta.height) return jpeg;
    const scale = Math.min(fit.w / meta.width, fit.h / meta.height);
    if (!(scale < MAX_SCALE)) return jpeg;
    const width = Math.max(64, Math.round(meta.width * scale));
    return await sharp(jpeg).resize({ width }).jpeg({ quality }).toBuffer();
  } catch {
    return jpeg;
  }
}
