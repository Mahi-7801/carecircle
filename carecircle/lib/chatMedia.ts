import { File, UploadType } from 'expo-file-system';
import { Platform } from 'react-native';

import { api, getAccessToken } from './api';
import { getApiBase } from './config';

export interface UploadedChatMedia {
  mediaKey: string;
  mediaUrl: string;
  mediaMime: string;
  mediaName: string;
  mediaSize: number;
  folder?: string;
  kind?: 'IMAGE' | 'VIDEO' | 'AUDIO' | 'DOCUMENT';
}

export interface UploadedDocFile {
  storageKey: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  folder?: string;
}

export async function uploadBinaryEndpoint<T>(url: string, params: {
  uri: string;
  fileName: string;
  mimeType: string;
  kind?: string;
}): Promise<T> {
  const token = getAccessToken();
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/octet-stream',
    'X-File-Name': encodeURIComponent(params.fileName),
    'X-File-Type': params.mimeType,
  };
  if (params.kind) headers['X-Media-Kind'] = params.kind;
  if (token) headers.Authorization = `Bearer ${token}`;

  if (Platform.OS !== 'web') {
    try {
      const file = new File(params.uri);
      const res = await file.upload(url, {
        httpMethod: 'POST',
        uploadType: UploadType.BINARY_CONTENT,
        headers,
      });
      const parsed = JSON.parse(res.body) as T & { error?: { message?: string } };
      if (res.status >= 200 && res.status < 300) {
        return parsed;
      }
      throw new Error(parsed.error?.message ?? `Upload failed (${res.status})`);
    } catch {
      // Fall through to arrayBuffer upload for content:// or Web URIs
    }
  }

  const blobRes = await fetch(params.uri);
  const bytes = await blobRes.arrayBuffer();
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: bytes,
  });
  const data = (await res.json()) as T & { error?: { message?: string } };
  if (!res.ok) {
    throw new Error(data.error?.message ?? `Upload failed (${res.status})`);
  }
  return data;
}

/** Upload an image, video, audio, or document cleanly into organized server storage folders. */
export async function uploadChatMedia(params: {
  familyId: number;
  kind: 'IMAGE' | 'VIDEO' | 'AUDIO' | 'DOCUMENT';
  uri: string;
  fileName: string;
  mimeType: string;
  base64?: string | null;
}): Promise<UploadedChatMedia> {
  const { familyId, kind, uri, fileName, mimeType, base64 } = params;

  if (kind === 'IMAGE' && base64) {
    const clean = base64.replace(/^data:[^;]+;base64,/i, '').trim();
    return api.post<UploadedChatMedia>(`/families/${familyId}/chat/media`, {
      kind,
      fileName,
      mimeType,
      base64: clean,
    });
  }

  const data = await uploadBinaryEndpoint<UploadedChatMedia>(
    `${getApiBase()}/families/${familyId}/chat/upload`,
    { uri, fileName, mimeType, kind }
  );
  if (!data.mediaKey) throw new Error('Upload failed');
  return data;
}

/** Upload any real medical document file (PDF, image, document, audio, video). */
export async function uploadMedicalDocumentFile(params: {
  familyId: number;
  uri: string;
  fileName: string;
  mimeType: string;
}): Promise<UploadedDocFile> {
  const data = await uploadBinaryEndpoint<UploadedDocFile>(
    `${getApiBase()}/families/${params.familyId}/documents/upload`,
    { uri: params.uri, fileName: params.fileName, mimeType: params.mimeType }
  );
  if (!data.storageKey) throw new Error('Document upload failed');
  return data;
}
