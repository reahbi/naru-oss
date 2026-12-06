import { api } from '@/shared/api';
import {
  expireAuthSession,
  getStoredAuthToken,
  storeAuthToken,
} from '@/shared/authToken';
import { IS_PLATFORM } from '@/shared/utils';
import { readUserPreference, writeUserPreference } from '@/shared/userSettings';

/**
 * naru (specs/file-transfer.md P3): preparing and sending the files dropped on
 * the composer.
 *
 * Two things were missing. The upload was a plain `fetch`, so a photo from a
 * phone went up with no sign that anything was happening until it finished or
 * failed. And it went up at full size: a modern phone camera makes a 4000px
 * image, and nothing in the chat ever shows one bigger than the window, so the
 * bytes and the image tokens were both being spent for nothing.
 */

/** Long edge after shrinking. Above this nothing in the chat shows more detail. */
const MAX_EDGE = 2048;
const QUALITY = 0.85;

/**
 * Formats worth re-encoding. GIF is left alone because it may be animated and a
 * canvas would flatten it to one frame, and SVG because it is already the
 * smallest form of itself.
 */
const SHRINKABLE = /^image\/(jpeg|png|webp)$/;

export const SHRINK_UPLOADS_STORAGE_KEY = 'naru-shrink-image-uploads';

/** On by default; kept with the user's settings so every computer's screen agrees (naru one-settings). */
export function readShrinkUploads(): boolean {
  return readUserPreference<unknown>('shrinkImageUploads', true) !== false;
}

export function writeShrinkUploads(enabled: boolean): void {
  writeUserPreference('shrinkImageUploads', enabled);
}

/**
 * Scales one image down to {@link MAX_EDGE} on its long edge, **keeping its
 * format**.
 *
 * The spec called for JPEG, but the stored name keeps the original extension
 * and the serving route derives Content-Type from that name. A .png holding
 * JPEG bytes would be served as image/png, and `nosniff` would then stop the
 * browser rescuing it — the image would simply not render. Re-encoding to the
 * same type keeps the name honest, and the saving here is the pixels anyway.
 *
 * Anything unexpected — no OffscreenCanvas, a decode failure, a result that is
 * not actually smaller — returns the original file. Shrinking is an
 * optimisation and must never be the reason an attachment fails to send.
 */
export async function shrinkImageForUpload(file: File): Promise<File> {
  if (!SHRINKABLE.test(file.type)) {
    return file;
  }
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas === 'undefined') {
    return file;
  }

  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file);
    const longest = Math.max(bitmap.width, bitmap.height);
    if (longest <= MAX_EDGE) {
      return file;
    }
    const scale = MAX_EDGE / longest;
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d');
    if (!context) {
      return file;
    }
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await canvas.convertToBlob({ type: file.type, quality: QUALITY });
    if (blob.size >= file.size) {
      return file;
    }
    return new File([blob], file.name, { type: file.type, lastModified: file.lastModified });
  } catch {
    return file;
  } finally {
    bitmap?.close();
  }
}

/** Runs {@link shrinkImageForUpload} over everything the composer is sending. */
export async function prepareAttachmentFiles(files: File[], shrink: boolean): Promise<File[]> {
  if (!shrink) {
    return files;
  }
  return Promise.all(files.map((file) => shrinkImageForUpload(file)));
}

type UploadResult = { attachments?: unknown };

/**
 * Uploads with XMLHttpRequest rather than fetch, because it is the only way to
 * watch the bytes go out. `onProgress` is called with 0..100 and stops at 99
 * until the server answers, so the bar does not sit full while the server is
 * still writing.
 */
function postWithProgress(
  url: string,
  formData: FormData,
  onProgress?: (percent: number) => void,
): Promise<UploadResult> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);

    const token = getStoredAuthToken();
    if (!IS_PLATFORM && token) {
      xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    }

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        onProgress?.(Math.min(99, Math.round((event.loaded / event.total) * 100)));
      }
    };

    xhr.onload = () => {
      // The same token lifecycle authenticatedFetch applies to every call.
      const refreshed = xhr.getResponseHeader('X-Refreshed-Token');
      if (refreshed) {
        storeAuthToken(refreshed);
      }
      if (xhr.status === 401 && xhr.getResponseHeader('X-Auth-Error')) {
        expireAuthSession();
      }

      let payload: (UploadResult & { error?: string }) | null = null;
      try {
        payload = JSON.parse(xhr.responseText || '{}');
      } catch {
        payload = null;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(payload ?? {});
        return;
      }
      reject(new Error(payload?.error || `Failed to upload files (${xhr.status})`));
    };

    xhr.onerror = () => reject(new Error('Failed to upload files'));
    xhr.onabort = () => reject(new Error('Upload cancelled'));
    xhr.send(formData);
  });
}

/**
 * Shrinks what can be shrunk, uploads the rest as it is, and returns the stored
 * attachment descriptors the composer sends on to the model.
 */
export async function uploadAttachmentFiles(
  files: File[],
  computerId?: string,
  onProgress?: (percent: number) => void,
): Promise<unknown[]> {
  if (files.length === 0) {
    return [];
  }

  const prepared = await prepareAttachmentFiles(files, readShrinkUploads());
  const formData = new FormData();
  prepared.forEach((file) => formData.append('files', file));

  onProgress?.(0);
  const result = await postWithProgress(api.assets.uploadFilesUrl(computerId), formData, onProgress);

  if (!Array.isArray(result.attachments) || result.attachments.length !== prepared.length) {
    throw new Error('File upload returned an incomplete result');
  }
  return result.attachments;
}
