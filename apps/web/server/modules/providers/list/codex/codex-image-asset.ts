import fsSync, { constants as fsConstants } from 'node:fs';
import path from 'node:path';

import { codexHomePath } from '@/modules/providers/list/codex/codex-home.js';
import { getGlobalImageAssetsDir } from '@/shared/image-attachments.js';

export type CodexGeneratedImageInput = {
  itemId: string;
  threadId?: string | null;
  savedPath?: string | null;
  base64Result?: string | null;
  assetsDir?: string;
};

export type CodexGeneratedImageAsset = {
  path: string;
  name: string;
};

function detectImageExtension(buffer: Buffer, fallbackPath?: string | null): string {
  if (buffer.length >= 4 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return '.png';
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return '.jpg';
  }
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
    return '.webp';
  }
  if (fallbackPath) {
    const ext = path.extname(fallbackPath).toLowerCase();
    if (ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.webp' || ext === '.gif') {
      return ext;
    }
  }
  return '.png';
}

function sanitizePart(value: string, fallback: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 64);
  return cleaned || fallback;
}

/**
 * Copies (or decodes) a Codex-generated image into naru's global image assets
 * folder so `/api/images` and hub file relays can serve it cleanly in chat
 * bubbles, both live and after transcript reloads.
 */
export function importCodexGeneratedImageSync(
  input: CodexGeneratedImageInput,
): CodexGeneratedImageAsset | null {
  const assetsDir = input.assetsDir ?? getGlobalImageAssetsDir();
  const safeThread = sanitizePart(input.threadId ?? 'thread', 'thread');
  const safeItem = sanitizePart(input.itemId, 'img');

  const candidatePaths: string[] = [];
  if (typeof input.savedPath === 'string' && input.savedPath.trim()) {
    candidatePaths.push(input.savedPath.trim());
  }
  if (typeof input.threadId === 'string' && input.threadId.trim()) {
    candidatePaths.push(codexHomePath('generated_images', input.threadId.trim(), `${input.itemId}.png`));
  }

  for (const sourcePath of candidatePaths) {
    try {
      if (!fsSync.existsSync(sourcePath)) continue;
      const ext = path.extname(sourcePath).toLowerCase() || '.png';
      const assetName = `codex-${safeThread}-${safeItem}${ext}`;
      const targetPath = path.join(assetsDir, assetName);
      if (fsSync.existsSync(targetPath)) {
        return { path: targetPath, name: assetName };
      }
      fsSync.mkdirSync(assetsDir, { recursive: true });
      try {
        fsSync.copyFileSync(sourcePath, targetPath, fsConstants.COPYFILE_FICLONE);
      } catch {
        fsSync.copyFileSync(sourcePath, targetPath);
      }
      return { path: targetPath, name: assetName };
    } catch {
      // Try next fallback candidate or base64 payload.
    }
  }

  const rawBase64 = typeof input.base64Result === 'string' ? input.base64Result.trim() : '';
  if (!rawBase64) return null;
  try {
    const stripped = rawBase64.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '');
    const buffer = Buffer.from(stripped, 'base64');
    if (buffer.length < 16) return null;
    const ext = detectImageExtension(buffer, input.savedPath);
    const assetName = `codex-${safeThread}-${safeItem}${ext}`;
    const targetPath = path.join(assetsDir, assetName);
    if (!fsSync.existsSync(targetPath)) {
      fsSync.mkdirSync(assetsDir, { recursive: true });
      fsSync.writeFileSync(targetPath, buffer);
    }
    return { path: targetPath, name: assetName };
  } catch {
    return null;
  }
}
