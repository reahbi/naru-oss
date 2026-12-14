import express from 'express';
import multer from 'multer';

import {
  buildStoredAttachmentRecords,
  buildStoredImageRecords,
  ensureImageAssetsDir,
  isAllowedImageMimeType,
  statStoredAttachmentAsset,
} from '@/modules/assets/services/image-assets.service.js';
import { headStoredAsset, serveStoredAsset } from '@/modules/assets/assets.serve.js';
import { ASSET_LINK_TTL_MS, signAssetLink } from '@/modules/assets/services/asset-links.service.js';

const router = express.Router();

// Multer writes uploads straight into the global assets folder; the service
// owns the folder location and the response record shape.
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    ensureImageAssetsDir()
      .then((assetsDir) => cb(null, assetsDir))
      .catch((error) => cb(error as Error, ''));
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    const sanitizedName = file.originalname.replace(/[^a-zA-Z0-9.-]/g, '_');
    cb(null, `${uniqueSuffix}-${sanitizedName}`);
  },
});

const upload = multer({
  storage,
  fileFilter: (req, file, cb) => {
    if (isAllowedImageMimeType(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Invalid file type. Only JPEG, PNG, GIF, WebP, and SVG are allowed.'));
    }
  },
  limits: {
    fileSize: 5 * 1024 * 1024, // 5MB
    files: 5,
  },
});

/**
 * naru (specs/file-transfer.md P3): what one chat attachment may weigh, matching
 * the file tree's own upload cap so a file the user hands naru is judged the same
 * whichever surface it arrives on. The old 10MB refused an ordinary debug APK
 * (~30MB) from the phone. Keep in step with `MAX_ATTACHMENT_SIZE_BYTES` in
 * src/shared/constants.ts, which the composer checks against before uploading.
 */
const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024 * 1024;
const ATTACHMENT_MAX_FILES = 10;

const attachmentUpload = multer({
  storage,
  limits: {
    fileSize: ATTACHMENT_MAX_BYTES,
    files: ATTACHMENT_MAX_FILES,
  },
});

/**
 * Stores chat image attachments in the global `~/.cloudcli/assets` folder and
 * returns their absolute paths for use in provider prompts and chat history.
 */
router.post('/images', (req, res) => {
  upload.array('images', 5)(req, res, (err: unknown) => {
    if (err) {
      const message = err instanceof Error ? err.message : 'Upload failed';
      return res.status(400).json({ error: message });
    }

    const files = Array.isArray(req.files) ? req.files : [];
    if (files.length === 0) {
      return res.status(400).json({ error: 'No image files provided' });
    }

    res.json({ images: buildStoredImageRecords(files) });
  });
});

/**
 * Stores provider-neutral chat attachments. Files of any MIME type are
 * accepted because providers inspect them as data through their file-reading
 * tools; uploads are capped by {@link ATTACHMENT_MAX_FILES} and
 * {@link ATTACHMENT_MAX_BYTES}.
 */
router.post('/files', (req, res) => {
  attachmentUpload.array('files', ATTACHMENT_MAX_FILES)(req, res, (err: unknown) => {
    if (err) {
      // multer's own wording for these two is just "File too large" / "Too many
      // files", which leaves the caller guessing at the limit it broke.
      const code = err instanceof Error && 'code' in err ? String(err.code) : null;
      if (code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({
          error: `File too large. Maximum size is ${ATTACHMENT_MAX_BYTES / 1024 / 1024 / 1024}GB.`,
        });
      }
      if (code === 'LIMIT_FILE_COUNT') {
        return res.status(400).json({
          error: `Too many files. Maximum is ${ATTACHMENT_MAX_FILES} files.`,
        });
      }
      const message = err instanceof Error ? err.message : 'Upload failed';
      return res.status(400).json({ error: message });
    }

    const files = Array.isArray(req.files) ? req.files : [];
    if (files.length === 0) {
      return res.status(400).json({ error: 'No files provided' });
    }

    res.json({ attachments: buildStoredAttachmentRecords(files) });
  });
});

/**
 * naru (specs/file-transfer.md P0/P2): serving lives in assets.serve.ts so this
 * CloudCLI file keeps only the upload routes it came with.
 *
 * HEAD is routed on its own: Express would otherwise answer it with the GET
 * handler and open a read stream only to throw the body away, which is exactly
 * what made the hub's probes read the remote disk.
 */
router.head('/images/:filename', (req, res) => {
  void headStoredAsset(req, res, { inline: true });
});

router.head('/files/:filename', (req, res) => {
  void headStoredAsset(req, res, { inline: false });
});

/**
 * naru (P2, decision §7 (c)): hands back a short-lived signed link for one
 * asset so the browser can download it itself — its own progress, no 100MB blob
 * in memory, and a resume if the connection drops.
 *
 * Only an asset stored on this computer can be signed: another computer's
 * assets reach the browser through the hub relay, and that computer signs with
 * its own secret. The card falls back to the authenticated blob download when
 * this says no.
 */
router.get('/sign/:filename', async (req, res) => {
  const asset = await statStoredAttachmentAsset(req.params.filename);
  if (asset.status === 'invalid') {
    res.status(400).json({ error: 'Invalid asset filename' });
    return;
  }
  if (asset.status === 'missing') {
    res.status(404).json({ error: 'Asset not found' });
    return;
  }
  res.json({ url: signAssetLink(req.params.filename), expiresInMs: ASSET_LINK_TTL_MS });
});

router.get('/images/:filename', (req, res) => {
  void serveStoredAsset(req, res, { inline: true });
});

router.get('/files/:filename', (req, res) => {
  void serveStoredAsset(req, res, { inline: false });
});

export default router;
