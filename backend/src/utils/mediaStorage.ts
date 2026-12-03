import { randomUUID } from 'node:crypto';
import { access, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { badRequest } from './errors.js';
import { detectImageFormat, EXT_TO_IMAGE_MIME } from './images.js';

export const MAX_MEDIA_BYTES = 25 * 1024 * 1024;
export const STORAGE_ROOT = path.resolve(process.cwd(), 'storage');

export type StorageFolder = 'chat' | 'chat_doc' | 'chat_videos_audio' | 'medicines';
export type MediaKind = 'IMAGE' | 'VIDEO' | 'AUDIO' | 'DOCUMENT';

export const EXT_TO_DOC_MIME: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain',
  csv: 'text/csv',
  rtf: 'application/rtf',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  json: 'application/json',
  xml: 'application/xml',
  zip: 'application/zip',
};

export const EXT_TO_AV_MIME: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  '3gp': 'video/3gpp',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  opus: 'audio/opus',
  aac: 'audio/aac',
  amr: 'audio/amr',
  caf: 'audio/x-caf',
  flac: 'audio/flac',
};

export const EXT_TO_ALL_MIME: Record<string, string> = {
  ...EXT_TO_IMAGE_MIME,
  svg: 'image/svg+xml',
  ...EXT_TO_DOC_MIME,
  ...EXT_TO_AV_MIME,
};

const MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/tiff': 'tiff',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/avif': 'avif',
  'image/svg+xml': 'svg',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'video/3gpp': '3gp',
  'video/x-matroska': 'mkv',
  'video/x-msvideo': 'avi',
  'audio/mp4': 'm4a',
  'audio/m4a': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/aac': 'aac',
  'audio/webm': 'webm',
  'audio/amr': 'amr',
  'audio/x-caf': 'caf',
  'audio/flac': 'flac',
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'text/plain': 'txt',
  'text/csv': 'csv',
  'application/rtf': 'rtf',
  'application/json': 'json',
  'application/zip': 'zip',
};

const AUDIO_VIDEO_EXTS = new Set(Object.keys(EXT_TO_AV_MIME));
const IMAGE_EXTS = new Set([...Object.keys(EXT_TO_IMAGE_MIME), 'svg']);

/** Ensure all organized storage folders exist on disk. */
export async function ensureMediaFolders(): Promise<void> {
  await Promise.all([
    mkdir(path.join(STORAGE_ROOT, 'chat'), { recursive: true }),
    mkdir(path.join(STORAGE_ROOT, 'chat_doc'), { recursive: true }),
    mkdir(path.join(STORAGE_ROOT, 'chat_videos_audio'), { recursive: true }),
    mkdir(path.join(STORAGE_ROOT, 'medicines'), { recursive: true }),
  ]);
}

export function inferMediaKind(ext: string, mimeType: string): MediaKind {
  const cleanExt = ext.toLowerCase();
  const cleanMime = mimeType.toLowerCase();
  if (cleanMime.startsWith('image/') || IMAGE_EXTS.has(cleanExt)) return 'IMAGE';
  if (cleanMime.startsWith('video/')) return 'VIDEO';
  if (cleanMime.startsWith('audio/')) return 'AUDIO';
  if (AUDIO_VIDEO_EXTS.has(cleanExt)) return ['mp4', 'm4v', 'mov', '3gp', 'mkv', 'avi'].includes(cleanExt) ? 'VIDEO' : 'AUDIO';
  return 'DOCUMENT';
}

export function folderForKind(kind: MediaKind): StorageFolder {
  if (kind === 'IMAGE') return 'chat';
  if (kind === 'VIDEO' || kind === 'AUDIO') return 'chat_videos_audio';
  return 'chat_doc';
}

/** Save uploaded file into `chat/`, `chat_doc/`, or `chat_videos_audio/`. */
export async function saveMediaAsset(params: {
  familyId: number;
  kind?: MediaKind;
  fileName: string;
  mimeType: string;
  buffer: Buffer;
}): Promise<{
  kind: MediaKind;
  folder: StorageFolder;
  mediaKey: string;
  storageKey: string;
  mimeType: string;
  fileName: string;
  sizeBytes: number;
}> {
  const { familyId, buffer, fileName, mimeType } = params;
  if (buffer.length === 0 || buffer.length > MAX_MEDIA_BYTES) {
    throw badRequest('MEDIA_TOO_LARGE', 'File must be between 1 byte and 25 MB');
  }

  let rawExt = path.extname(fileName).replace('.', '').toLowerCase().replace(/[^a-z0-9]/g, '');
  let cleanMime = mimeType.toLowerCase().split(';')[0].trim();

  // Magic-byte image check if image or unknown
  const detectedImg = detectImageFormat(buffer);
  let resolvedKind: MediaKind = params.kind ?? inferMediaKind(rawExt, cleanMime);

  if (detectedImg && (resolvedKind === 'IMAGE' || cleanMime === '' || cleanMime === 'application/octet-stream')) {
    resolvedKind = 'IMAGE';
    rawExt = detectedImg.ext;
    cleanMime = detectedImg.mimeType;
  } else {
    if (!rawExt && MIME_TO_EXT[cleanMime]) {
      rawExt = MIME_TO_EXT[cleanMime];
    }
    if (!rawExt) {
      rawExt = resolvedKind === 'IMAGE' ? 'jpg' : resolvedKind === 'VIDEO' ? 'mp4' : resolvedKind === 'AUDIO' ? 'm4a' : 'bin';
    }
    if (!params.kind) {
      resolvedKind = inferMediaKind(rawExt, cleanMime);
    }
    if (!cleanMime || cleanMime === 'application/octet-stream') {
      cleanMime = EXT_TO_ALL_MIME[rawExt] ?? 'application/octet-stream';
    }
  }

  const folder = folderForKind(resolvedKind);
  const mediaKey = `${familyId}-${randomUUID()}.${rawExt}`;
  await ensureMediaFolders();
  await writeFile(path.join(STORAGE_ROOT, folder, mediaKey), buffer);

  return {
    kind: resolvedKind,
    folder,
    mediaKey,
    storageKey: `${folder}/${mediaKey}`,
    mimeType: cleanMime,
    fileName: fileName.slice(0, 200),
    sizeBytes: buffer.length,
  };
}

/** Resolve file path safely across organized storage folders (handles storageKey or bare mediaKey). */
export async function resolveStoredFilePath(fileOrStorageKey: string): Promise<string | null> {
  const clean = fileOrStorageKey.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = clean.split('/');
  if (parts.length === 2 && (parts[0] === 'chat' || parts[0] === 'chat_doc' || parts[0] === 'chat_videos_audio')) {
    const candidate = path.join(STORAGE_ROOT, parts[0], path.basename(parts[1]));
    try {
      await access(candidate);
      return candidate;
    } catch {
      // fall through to folder search
    }
  }

  const base = path.basename(clean);
  for (const folder of ['chat', 'chat_doc', 'chat_videos_audio'] as StorageFolder[]) {
    const p = path.join(STORAGE_ROOT, folder, base);
    try {
      await access(p);
      return p;
    } catch {
      // keep searching
    }
  }
  return null;
}
