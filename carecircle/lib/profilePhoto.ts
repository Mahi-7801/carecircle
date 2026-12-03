import { Image as ExpoImage } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';

import { api } from './api';
import { resolveMediaUrl } from './config';
import type { User } from './types';

const MAX_BYTES = 6 * 1024 * 1024;
const localPreviewCache = new Map<string, string>();

/** Look up an immediate local URI preview for a newly uploaded avatar path/URL. */
export function getLocalAvatarPreview(url?: string | null): string | null {
  if (!url) return null;
  const direct = localPreviewCache.get(url);
  if (direct) return direct;
  const resolved = resolveMediaUrl(url);
  return resolved ? (localPreviewCache.get(resolved) ?? null) : null;
}

function inferMime(asset: ImagePicker.ImagePickerAsset): string {
  if (asset.mimeType) {
    const lower = asset.mimeType.toLowerCase();
    if (lower === 'image/jpg') return 'image/jpeg';
    return lower;
  }
  const source = (asset.fileName ?? asset.uri ?? '').toLowerCase();
  if (source.endsWith('.png')) return 'image/png';
  if (source.endsWith('.webp')) return 'image/webp';
  if (source.endsWith('.gif')) return 'image/gif';
  if (source.endsWith('.bmp')) return 'image/bmp';
  if (source.endsWith('.heic')) return 'image/heic';
  if (source.endsWith('.avif')) return 'image/avif';
  return 'image/jpeg';
}

export type PickPhotoResult =
  | { status: 'updated'; user: User }
  | { status: 'cancelled' }
  | { status: 'error'; messageKey: string };

/** Pick, preview immediately via `onPreview`, compress, and upload the user's profile photo. */
export async function pickAndUploadProfilePhoto(
  onPreview?: (localUri: string) => void,
): Promise<PickPhotoResult> {
  const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!perm.granted) {
    return { status: 'error', messageKey: 'profile.photoPermission' };
  }

  const picked = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsEditing: true,
    aspect: [1, 1],
    quality: 0.45,
    base64: true,
  });

  if (picked.canceled || !picked.assets?.[0]) {
    return { status: 'cancelled' };
  }

  const asset = picked.assets[0];
  const base64 = asset.base64?.replace(/^data:[^;]+;base64,/i, '').trim() ?? '';
  if (!base64) {
    return { status: 'error', messageKey: 'profile.photoInvalid' };
  }

  const bytes = Math.floor((base64.length * 3) / 4);
  if (bytes === 0 || bytes > MAX_BYTES) {
    return { status: 'error', messageKey: 'profile.photoInvalid' };
  }

  if (asset.uri) {
    onPreview?.(asset.uri);
  }

  const mimeType = inferMime(asset);
  const res = await api.post<{ user: User }>('/auth/me/avatar', {
    fileName: asset.fileName ?? `avatar-${Date.now()}.img`,
    mimeType,
    base64,
  });

  const serverPath = res.user.avatarUrl;
  if (serverPath && asset.uri) {
    localPreviewCache.set(serverPath, asset.uri);
    const resolved = resolveMediaUrl(serverPath);
    if (resolved) {
      localPreviewCache.set(resolved, asset.uri);
      if (typeof ExpoImage.writeToCacheAsync === 'function') {
        void ExpoImage.writeToCacheAsync(asset.uri, resolved).catch(() => {});
      }
    }
  }

  return { status: 'updated', user: res.user };
}

/** Pick, optimistically preview, upload, and roll back avatar on cancel or failure. */
export async function uploadAndSyncAvatar(
  currentAvatarUrl: string | null | undefined,
  patchUser: (patch: Partial<User>) => void,
): Promise<PickPhotoResult> {
  const prev = currentAvatarUrl ?? null;
  try {
    const result = await pickAndUploadProfilePhoto((localUri) => {
      patchUser({ avatarUrl: localUri });
    });
    if (result.status === 'updated') {
      patchUser(result.user);
    } else {
      patchUser({ avatarUrl: prev });
    }
    return result;
  } catch (e) {
    patchUser({ avatarUrl: prev });
    throw e;
  }
}

/** Delete the signed-in user's profile avatar on the server. */
export async function removeProfilePhoto(): Promise<User> {
  const res = await api.del<{ user: User }>('/auth/me/avatar');
  return res.user;
}
