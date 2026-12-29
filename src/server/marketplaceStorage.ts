import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Private upload directory outside any public static folder
export const UPLOAD_BASE_DIR = path.resolve(__dirname, '..', '..', 'uploads', 'marketplace');

export function ensureUploadDir(): void {
  if (!fs.existsSync(UPLOAD_BASE_DIR)) {
    fs.mkdirSync(UPLOAD_BASE_DIR, { recursive: true });
  }
}

export const ALLOWED_IMAGE_MIMES = new Map<string, string>([
  ['image/jpeg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
]);

export const ALLOWED_DOC_MIMES = new Map<string, string>([
  ['application/pdf', '.pdf'],
  ['image/jpeg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
]);

/**
 * Inspects file magic bytes to verify the actual payload matches the declared MIME type.
 */
export function verifyMagicBytes(buffer: Buffer, mimeType: string): boolean {
  if (!buffer || buffer.length < 12) return false;

  if (mimeType === 'image/jpeg') {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mimeType === 'image/png') {
    return (
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a
    );
  }
  if (mimeType === 'image/webp') {
    return (
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  if (mimeType === 'application/pdf') {
    return buffer.subarray(0, 5).toString('ascii') === '%PDF-';
  }
  return false;
}

export function sanitizeFilename(name: string): string {
  const base = path.basename(name || 'file').replace(/[^a-zA-Z0-9._-]/g, '_');
  return base.slice(0, 120) || 'file';
}

export interface StoredFileMeta {
  storageKey: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  sha256Hash: string;
}

export function saveValidatedFile(
  buffer: Buffer,
  originalName: string,
  mimeType: string,
  kind: 'image' | 'document'
): { ok: true; meta: StoredFileMeta } | { ok: false; error: string } {
  const maxBytes = kind === 'image' ? 5 * 1024 * 1024 : 10 * 1024 * 1024;
  if (!buffer || buffer.length === 0) {
    return { ok: false, error: 'Empty file upload rejected.' };
  }
  if (buffer.length > maxBytes) {
    return {
      ok: false,
      error: `File exceeds maximum allowed size of ${kind === 'image' ? '5 MB' : '10 MB'}.`,
    };
  }

  const allowedMap = kind === 'image' ? ALLOWED_IMAGE_MIMES : ALLOWED_DOC_MIMES;
  const ext = allowedMap.get(mimeType);
  if (!ext) {
    return {
      ok: false,
      error:
        kind === 'image'
          ? 'Invalid image format. Allowed: JPEG, PNG, WebP.'
          : 'Invalid document format. Allowed: PDF, JPEG, PNG, WebP.',
    };
  }

  if (!verifyMagicBytes(buffer, mimeType)) {
    return {
      ok: false,
      error: 'File contents do not match the declared file type.',
    };
  }

  ensureUploadDir();
  const storageKey = `${crypto.randomUUID()}${ext}`;
  const resolved = path.resolve(UPLOAD_BASE_DIR, storageKey);
  if (!resolved.startsWith(UPLOAD_BASE_DIR + path.sep)) {
    return { ok: false, error: 'Invalid storage path.' };
  }

  fs.writeFileSync(resolved, buffer, { mode: 0o600 });
  const sha256Hash = crypto.createHash('sha256').update(buffer).digest('hex');

  return {
    ok: true,
    meta: {
      storageKey,
      originalName: sanitizeFilename(originalName),
      mimeType,
      sizeBytes: buffer.length,
      sha256Hash,
    },
  };
}

export function resolveSafeFilePath(storageKey: string): string | null {
  if (!storageKey || typeof storageKey !== 'string') return null;
  if (!/^[a-f0-9-]+\.(jpg|png|webp|pdf)$/i.test(storageKey)) return null;
  const resolved = path.resolve(UPLOAD_BASE_DIR, storageKey);
  if (!resolved.startsWith(UPLOAD_BASE_DIR + path.sep)) return null;
  if (!fs.existsSync(resolved)) return null;
  return resolved;
}

export function deleteStoredFile(storageKey: string): void {
  try {
    const resolved = resolveSafeFilePath(storageKey);
    if (resolved) fs.unlinkSync(resolved);
  } catch {
    // Non-fatal cleanup error
  }
}
