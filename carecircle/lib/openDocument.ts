import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Linking, Platform } from 'react-native';

import { getAccessToken } from './api';

const EXT_MIME: Record<string, string> = {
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
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

const EXT_UTI: Record<string, string> = {
  pdf: 'com.adobe.pdf',
  txt: 'public.plain-text',
  csv: 'public.comma-separated-values-text',
  jpg: 'public.jpeg',
  jpeg: 'public.jpeg',
  png: 'public.png',
};

function inferExt(fileName?: string | null, mimeType?: string | null, uri?: string): string {
  const fromName = (fileName ?? '').split('.').pop()?.toLowerCase() ?? '';
  if (/^[a-z0-9]{2,8}$/.test(fromName) && (EXT_MIME[fromName] || (fileName ?? '').includes('.'))) {
    return fromName;
  }
  const cleanPath = (uri ?? '').split('?')[0] ?? '';
  const fromUri = cleanPath.split('.').pop()?.toLowerCase() ?? '';
  if (/^[a-z0-9]{2,8}$/.test(fromUri) && EXT_MIME[fromUri]) {
    return fromUri;
  }
  const mime = (mimeType ?? '').toLowerCase();
  if (mime === 'application/pdf') return 'pdf';
  if (mime.includes('wordprocessingml')) return 'docx';
  if (mime === 'application/msword') return 'doc';
  if (mime.includes('spreadsheetml')) return 'xlsx';
  if (mime.startsWith('text/plain')) return 'txt';
  if (mime.startsWith('image/png')) return 'png';
  if (mime.startsWith('image/jpeg')) return 'jpg';
  return 'pdf';
}

function resolveMimeType(fileName?: string | null, mimeType?: string | null, uri?: string): string {
  const cleanMime = (mimeType ?? '').trim().toLowerCase();
  if (cleanMime && cleanMime !== 'application/octet-stream') {
    return cleanMime;
  }
  const ext = inferExt(fileName, mimeType, uri);
  return EXT_MIME[ext] ?? 'application/pdf';
}

function hashKey(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function buildCacheFileName(uri: string, fileName?: string | null, mimeType?: string | null): string {
  const baseSource = uri.split('?')[0] ?? uri;
  const key = hashKey(baseSource);
  const ext = inferExt(fileName, mimeType, uri);
  const rawBase = (fileName ?? `document.${ext}`).replace(/[^a-zA-Z0-9._-]/g, '_');
  const ensured = rawBase.toLowerCase().endsWith(`.${ext}`) ? rawBase : `${rawBase}.${ext}`;
  const trimmed = ensured.length > 52 ? ensured.slice(-52) : ensured;
  return `doc_${key}_${trimmed}`;
}

export async function presentDownloadedFile(params: {
  localFile: File;
  displayTitle: string;
  mimeType: string;
  ext: string;
  forceChooser?: boolean;
}): Promise<boolean> {
  const { localFile, displayTitle, mimeType, ext, forceChooser = false } = params;
  if (!forceChooser) {
    try {
      const canPreview = await localFile.canPreview({ mimeType });
      if (canPreview) {
        await localFile.preview({ title: displayTitle, mimeType });
        return true;
      }
    } catch {
      // Fall through to OS Share / Open-with sheet
    }
  }

  const canShare = await Sharing.isAvailableAsync();
  if (canShare) {
    await Sharing.shareAsync(localFile.uri, {
      mimeType,
      UTI: EXT_UTI[ext],
      dialogTitle: displayTitle,
    });
    return true;
  }
  return false;
}

/**
 * Download (or reuse cached copy) and open a PDF/document in the device's
 * installed document apps (Google Drive PDF Viewer, Adobe, Files, Quick Look),
 * falling back to the OS Open-With/Share chooser.
 */
export async function openDocumentInDevice(params: {
  uri: string;
  fileName?: string | null;
  mimeType?: string | null;
  forceChooser?: boolean;
}): Promise<void> {
  const { uri, fileName, mimeType, forceChooser = false } = params;
  if (!uri) return;

  if (Platform.OS === 'web') {
    if (typeof window !== 'undefined' && typeof window.open === 'function') {
      const win = window.open(uri, '_blank', 'noopener,noreferrer');
      if (win) return;
    }
    await Linking.openURL(uri);
    return;
  }

  const resolvedMime = resolveMimeType(fileName, mimeType, uri);
  const ext = inferExt(fileName, resolvedMime, uri);
  const displayTitle = fileName?.trim() || `document.${ext}`;
  const cacheName = buildCacheFileName(uri, displayTitle, resolvedMime);
  const targetFile = new File(Paths.cache, cacheName);

  try {
    let localFile = targetFile;
    if (!targetFile.exists || (targetFile.size ?? 0) <= 0) {
      const token = getAccessToken();
      localFile = await File.downloadFileAsync(uri, targetFile, {
        idempotent: true,
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
    }

    if (await presentDownloadedFile({ localFile, displayTitle, mimeType: resolvedMime, ext, forceChooser })) {
      return;
    }
  } catch {
    // Fall back to external browser URI below if download/native viewer failed
  }

  await Linking.openURL(uri);
}
