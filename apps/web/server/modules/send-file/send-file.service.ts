import { randomUUID } from 'node:crypto';
import { constants as fsConstants, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { getGlobalImageAssetsDir } from '@/shared/image-attachments.js';
import { mediaTypeFor } from '@/shared/media-type.js';

/**
 * naru (M5, FEATURE_MAP "send_file"): Claude hands the user a file. The file is
 * copied into CloudCLI's attachment store (`~/.cloudcli/assets`) so the chat
 * card keeps working after the original changes or moves, and it is served by
 * the existing authenticated `/api/assets/files|images/:name` routes.
 */
export const SEND_FILE_TOOL = 'mcp__naru__send_file';
export const SEND_FILE_MAX_BYTES = 100 * 1024 * 1024;

export type SharedFile = {
  sent: true;
  name: string;
  asset: string;
  size: number;
  mimeType: string;
  caption: string | null;
};

export class SendFileError extends Error {}

/** Folders whose contents are credentials; a file there is never sent even if asked. */
function blockedRoots(home: string): string[] {
  return ['.ssh', '.gnupg', '.aws', path.join('.config', 'gcloud'), path.join('Library', 'Keychains'), '.cloudcli']
    .map((relative) => path.join(home, relative));
}

/**
 * File names that are secrets wherever they live (the bridge's default deny list,
 * claude-slack:src/core/attachments/service.js). Checked on every part of the path,
 * before and after links are followed.
 */
const DENIED_NAME = /^(\.env.*|.*\.pem.*|.*\.key.*|id_rsa.*|id_ed25519.*|id_ecdsa.*|.*\.p12.*|\.npmrc|\.netrc|.*credential.*|.*secret.*|state\.sqlite.*|auth\.db.*)$/i;

export function hasDeniedName(filePath: string): boolean {
  return filePath.split(/[\\/]+/).some((part) => part && DENIED_NAME.test(part));
}

const isInside = (child: string, parent: string) => {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

/** A stored name the assets resolver accepts: no separators, no "..". */
export function storedAssetName(originalName: string, id: string = randomUUID()): string {
  const base = path.basename(originalName).replace(/[\\/]/g, '_').replace(/\.{2,}/g, '.').replace(/[\x00-\x1f"]/g, '_').slice(-120) || 'file';
  return `${id}-${base}`;
}

export async function shareFile(
  input: { path: string; caption?: string | null },
  context: { cwd: string | null | undefined; assetsDir?: string; home?: string },
): Promise<SharedFile> {
  const requested = String(input.path ?? '').trim();
  if (!requested) throw new SendFileError('path is required');
  const home = context.home ?? os.homedir();
  const expanded = requested === '~' || requested.startsWith('~/') || requested.startsWith('~\\') ? path.join(home, requested.slice(1)) : requested;
  const absolute = path.resolve(context.cwd || home, expanded);
  if (hasDeniedName(absolute)) throw new SendFileError('That file name looks like a secret (.env, key, credential…); naru does not send it.');
  let real: string;
  try {
    real = await fs.realpath(absolute);
  } catch {
    throw new SendFileError(`No such file: ${requested}`);
  }
  // Compare real paths: the home folder itself may sit behind a link (/var -> /private/var).
  const realHome = await fs.realpath(home).catch(() => home);
  if ([...blockedRoots(home), ...blockedRoots(realHome)].some((root) => isInside(real, root))) {
    throw new SendFileError('That folder holds credentials; naru does not send files from it.');
  }
  if (hasDeniedName(real)) throw new SendFileError('That file name looks like a secret (.env, key, credential…); naru does not send it.');
  const stat = await fs.stat(real);
  if (!stat.isFile()) throw new SendFileError(`Not a file: ${requested}`);
  if (stat.size > SEND_FILE_MAX_BYTES) throw new SendFileError(`Too large (${Math.round(stat.size / 1024 / 1024)} MB; the limit is ${SEND_FILE_MAX_BYTES / 1024 / 1024} MB). Compress it first.`);

  const assetsDir = context.assetsDir ?? getGlobalImageAssetsDir();
  await fs.mkdir(assetsDir, { recursive: true });
  const asset = storedAssetName(real);
  // naru (specs/file-transfer.md P1): a clone, so a big artifact does not cost
  // twice the disk and the copy time. APFS and ReFS clone; every other
  // filesystem falls back to a normal copy on its own.
  await fs.copyFile(real, path.join(assetsDir, asset), fsConstants.COPYFILE_FICLONE);
  const caption = typeof input.caption === 'string' && input.caption.trim() ? input.caption.trim().slice(0, 500) : null;
  return {
    sent: true,
    name: path.basename(real),
    asset,
    size: stat.size,
    mimeType: mediaTypeFor(real),
    caption,
  };
}

export const SEND_FILE_INSTRUCTIONS = 'To give the user a file you made or found (report, image, archive, log), call the send_file tool with its path; it appears in the chat as a card the user can open or download on any device. Use it instead of only printing the path.';
