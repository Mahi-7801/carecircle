import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import { Platform } from 'react-native';

import { api } from './api';
import { uploadBinaryEndpoint } from './chatMedia';
import { getApiBase } from './config';

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triple = (a << 16) | (b << 8) | c;
    out +=
      B64_CHARS[(triple >> 18) & 63] +
      B64_CHARS[(triple >> 12) & 63] +
      (i + 1 < bytes.length ? B64_CHARS[(triple >> 6) & 63] : '=') +
      (i + 2 < bytes.length ? B64_CHARS[triple & 63] : '=');
  }
  return out;
}

/** Read any local image URI (`data:`, `blob:`, `file://`, `content://`) cleanly as raw base64. */
export async function uriToBase64(uri?: string | null): Promise<string | null> {
  if (!uri) return null;
  if (uri.startsWith('data:')) {
    const idx = uri.indexOf('base64,');
    if (idx !== -1) return uri.slice(idx + 7).trim() || null;
  }
  if (Platform.OS !== 'web') {
    try {
      const ab = await new File(uri).arrayBuffer();
      if (ab.byteLength > 0) return bytesToBase64(new Uint8Array(ab));
    } catch {
      /* fall through to fetch */
    }
  }
  try {
    const res = await fetch(uri);
    const ab = await res.arrayBuffer();
    if (ab.byteLength > 0) return bytesToBase64(new Uint8Array(ab));
  } catch {
    /* ignore */
  }
  return null;
}

export interface PickedMedicineImage {
  uri: string;
  fileName: string;
  mimeType: string;
  base64?: string | null;
}

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  heic: 'image/heic',
  heif: 'image/heif',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
};

function inferImageMime(fileNameOrUri?: string | null, explicitMime?: string | null): string {
  if (explicitMime) {
    const clean = explicitMime.toLowerCase().split(';')[0].trim();
    if (clean === 'image/jpg') return 'image/jpeg';
    if (clean.startsWith('image/')) return clean;
  }
  const cleanName = (fileNameOrUri ?? '').split('?')[0].toLowerCase();
  const ext = cleanName.includes('.') ? cleanName.split('.').pop() ?? '' : '';
  return IMAGE_MIME_BY_EXT[ext] ?? 'image/jpeg';
}

function toPickedAsset(asset: ImagePicker.ImagePickerAsset): PickedMedicineImage {
  const rawName = asset.fileName ?? asset.uri.split('/').pop()?.split('?')[0] ?? `medicine-${Date.now()}.jpg`;
  return {
    uri: asset.uri,
    fileName: rawName,
    mimeType: inferImageMime(rawName, asset.mimeType),
    base64: asset.base64?.replace(/^data:[^;]+;base64,/i, '').trim() ?? null,
  };
}

/** Pick any medicine image from the photo gallery without forced square cropping. */
export async function pickMedicineFromGallery(): Promise<{ status: 'picked'; image: PickedMedicineImage } | { status: 'cancelled' } | { status: 'denied' }> {
  const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!perm.granted) return { status: 'denied' };
  const res = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsEditing: false,
    quality: 0.78,
    base64: true,
  });
  if (res.canceled || !res.assets?.[0]) return { status: 'cancelled' };
  return { status: 'picked', image: toPickedAsset(res.assets[0]) };
}

/** Take a fresh medicine box/bottle photo using the camera. */
export async function takeMedicineCameraPhoto(): Promise<{ status: 'picked'; image: PickedMedicineImage } | { status: 'cancelled' } | { status: 'denied' }> {
  const perm = await ImagePicker.requestCameraPermissionsAsync();
  if (!perm.granted) return { status: 'denied' };
  const res = await ImagePicker.launchCameraAsync({
    mediaTypes: ['images'],
    allowsEditing: false,
    quality: 0.78,
    base64: true,
  });
  if (res.canceled || !res.assets?.[0]) return { status: 'cancelled' };
  return { status: 'picked', image: toPickedAsset(res.assets[0]) };
}

/** Browse any image file (JPG, PNG, WebP, GIF, SVG, HEIC, AVIF, etc.) from Downloads / Files / Drive. */
export async function pickAnyMedicineImageFile(): Promise<{ status: 'picked'; image: PickedMedicineImage } | { status: 'cancelled' }> {
  const res = await DocumentPicker.getDocumentAsync({
    type: 'image/*',
    copyToCacheDirectory: true,
    multiple: false,
  });
  if (res.canceled || !res.assets?.[0]) return { status: 'cancelled' };
  const file = res.assets[0];
  const fileName = file.name ?? `medicine-${Date.now()}.png`;
  return {
    status: 'picked',
    image: {
      uri: file.uri,
      fileName,
      mimeType: inferImageMime(fileName, file.mimeType),
      base64: null,
    },
  };
}

/** Upload picked medicine image to backend storage and return canonical `/api/v1/medicines/images/...` path. */
export async function uploadMedicineImage(familyId: number, img: PickedMedicineImage): Promise<string> {
  if (img.uri) {
    try {
      const uploaded = await uploadBinaryEndpoint<{ imageUrl: string }>(
        `${getApiBase()}/families/${familyId}/medicines/image/upload`,
        { uri: img.uri, fileName: img.fileName, mimeType: img.mimeType }
      );
      if (uploaded.imageUrl) return uploaded.imageUrl;
    } catch (err) {
      if (!img.base64) throw err;
    }
  }

  if (img.base64) {
    const res = await api.post<{ imageUrl: string }>(`/families/${familyId}/medicines/image`, {
      fileName: img.fileName,
      mimeType: img.mimeType,
      base64: img.base64,
    });
    if (res.imageUrl) return res.imageUrl;
  }

  throw new Error('Could not upload medicine image');
}
