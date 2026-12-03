import { badRequest } from './errors.js';

export const MAX_IMAGE_BYTES = 12 * 1024 * 1024;

export const EXT_TO_IMAGE_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  tiff: 'image/tiff',
  tif: 'image/tiff',
  heic: 'image/heic',
  heif: 'image/heif',
  avif: 'image/avif',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
};

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function detectImageFormat(buffer: Buffer): { ext: string; mimeType: string } | null {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ext: 'jpg', mimeType: 'image/jpeg' };
  }
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_SIG)) {
    return { ext: 'png', mimeType: 'image/png' };
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { ext: 'webp', mimeType: 'image/webp' };
  }
  if (buffer.length >= 6) {
    const hdr = buffer.subarray(0, 6).toString('ascii');
    if (hdr === 'GIF87a' || hdr === 'GIF89a') {
      return { ext: 'gif', mimeType: 'image/gif' };
    }
  }
  if (buffer.length >= 2 && buffer[0] === 0x42 && buffer[1] === 0x4d) {
    return { ext: 'bmp', mimeType: 'image/bmp' };
  }
  if (buffer.length >= 4) {
    const hdr4 = buffer.subarray(0, 4);
    if (
      (hdr4[0] === 0x49 && hdr4[1] === 0x49 && hdr4[2] === 0x2a && hdr4[3] === 0x00) ||
      (hdr4[0] === 0x4d && hdr4[1] === 0x4d && hdr4[2] === 0x00 && hdr4[3] === 0x2a)
    ) {
      return { ext: 'tiff', mimeType: 'image/tiff' };
    }
  }
  if (buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buffer.subarray(8, 12).toString('ascii').toLowerCase();
    if (brand === 'avif' || brand === 'avis') {
      return { ext: 'avif', mimeType: 'image/avif' };
    }
    if (['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'].includes(brand)) {
      return { ext: 'heic', mimeType: 'image/heic' };
    }
  }
  if (buffer.length >= 4 && buffer[0] === 0x00 && buffer[1] === 0x00 && buffer[2] === 0x01 && buffer[3] === 0x00) {
    return { ext: 'ico', mimeType: 'image/x-icon' };
  }
  const headText = buffer.subarray(0, 512).toString('utf8').trimStart().toLowerCase();
  if (headText.startsWith('<svg') || (headText.startsWith('<?xml') && headText.includes('<svg'))) {
    return { ext: 'svg', mimeType: 'image/svg+xml' };
  }
  return null;
}

/** Decode base64 (with optional data URL prefix) and detect real image format from bytes. */
export function decodeValidatedImage(
  base64Input: string,
  maxBytes: number = MAX_IMAGE_BYTES
): { buffer: Buffer; ext: string; mimeType: string } {
  const cleanBase64 = base64Input.replace(/^data:[^;]+;base64,/i, '').trim();
  const buffer = Buffer.from(cleanBase64, 'base64');
  if (buffer.length === 0) throw badRequest('EMPTY_IMAGE', 'The image is empty');
  if (buffer.length > maxBytes) {
    throw badRequest('IMAGE_TOO_LARGE', `Image must be ${Math.round(maxBytes / (1024 * 1024))} MB or smaller`);
  }

  const detected = detectImageFormat(buffer);
  if (!detected) {
    throw badRequest('INVALID_IMAGE', 'Unsupported or invalid image file');
  }

  return { buffer, ...detected };
}
