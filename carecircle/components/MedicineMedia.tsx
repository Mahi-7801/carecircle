import { Ionicons } from '@expo/vector-icons';
import { Image as ExpoImage } from 'expo-image';
import React, { useState } from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';

import { Button, T } from './ui';
import { resolveMediaUrl } from '../lib/config';
import { useLang } from '../lib/lang';
import {
  pickAnyMedicineImageFile,
  pickMedicineFromGallery,
  takeMedicineCameraPhoto,
  type PickedMedicineImage,
} from '../lib/medicinePhoto';
import { colors, radius, shadowStrong, spacing } from '../lib/theme';

/** Rounded medicine thumbnail with clean pill icon fallback and optional tap-to-zoom. */
export function MedicineThumb({
  imageUrl,
  size = 54,
  onPress,
}: {
  imageUrl?: string | null;
  size?: number;
  onPress?: () => void;
}) {
  const uri = imageUrl?.startsWith('file:') || imageUrl?.startsWith('content:') || imageUrl?.startsWith('data:')
    ? imageUrl
    : resolveMediaUrl(imageUrl);
  const inner = uri ? (
    <View style={[styles.thumbWrap, { width: size, height: size, borderRadius: Math.min(16, Math.round(size * 0.28)) }]}>
      <ExpoImage
        source={{ uri }}
        style={{ width: '100%', height: '100%' }}
        contentFit="cover"
        transition={120}
      />
      {onPress && (
        <View style={styles.zoomCorner}>
          <Ionicons name="expand" size={11} color="#FFFFFF" />
        </View>
      )}
    </View>
  ) : (
    <View
      style={[
        styles.thumbFallback,
        { width: size, height: size, borderRadius: Math.min(16, Math.round(size * 0.28)) },
      ]}
    >
      <Ionicons name="medical" size={Math.round(size * 0.44)} color={colors.primary} />
    </View>
  );

  if (onPress && uri) {
    return (
      <Pressable onPress={onPress} hitSlop={4} style={({ pressed }) => [pressed && { opacity: 0.82 }]}>
        {inner}
      </Pressable>
    );
  }
  return inner;
}

/** Full-screen zoom modal for inspecting pill strips, bottles, or dosage labels. */
export function MedicinePhotoModal({
  visible,
  imageUrl,
  title,
  onClose,
}: {
  visible: boolean;
  imageUrl?: string | null;
  title?: string | null;
  onClose: () => void;
}) {
  const { t } = useLang();
  const uri = imageUrl?.startsWith('file:') || imageUrl?.startsWith('content:') || imageUrl?.startsWith('data:')
    ? imageUrl
    : resolveMediaUrl(imageUrl);

  return (
    <Modal visible={visible && Boolean(uri)} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.zoomBackdrop}>
        <View style={styles.zoomHeader}>
          <T size="md" bold color="#FFFFFF" numberOfLines={1} style={{ flex: 1 }}>
            {title || t('med.photo')}
          </T>
          <Pressable onPress={onClose} hitSlop={10} style={styles.zoomCloseBtn}>
            <Ionicons name="close" size={22} color="#FFFFFF" />
          </Pressable>
        </View>
        {uri ? (
          <ExpoImage source={{ uri }} style={styles.zoomImage} contentFit="contain" />
        ) : null}
        <Button title={t('common.close')} variant="secondary" onPress={onClose} style={{ minWidth: 140 }} />
      </View>
    </Modal>
  );
}

/** Medicine image selector supporting Gallery, Camera, and arbitrary image files (`image/*`). */
export function MedicinePhotoPicker({
  picked,
  existingUrl,
  removed,
  onPick,
  onRemove,
  onError,
  busy = false,
  required = false,
}: {
  picked: PickedMedicineImage | null;
  existingUrl?: string | null;
  removed?: boolean;
  onPick: (img: PickedMedicineImage) => void;
  onRemove: () => void;
  onError: (msg: string) => void;
  busy?: boolean;
  required?: boolean;
}) {
  const { t } = useLang();
  const [picking, setPicking] = useState(false);

  const previewUri = picked?.uri ?? (!removed && existingUrl ? resolveMediaUrl(existingUrl) : null);

  const handleGallery = async () => {
    if (picking || busy) return;
    setPicking(true);
    try {
      const r = await pickMedicineFromGallery();
      if (r.status === 'picked') onPick(r.image);
      else if (r.status === 'denied') onError(t('med.photoPermission'));
    } catch {
      onError(t('med.photoInvalid'));
    } finally {
      setPicking(false);
    }
  };

  const handleCamera = async () => {
    if (picking || busy) return;
    setPicking(true);
    try {
      const r = await takeMedicineCameraPhoto();
      if (r.status === 'picked') onPick(r.image);
      else if (r.status === 'denied') onError(t('med.photoPermission'));
    } catch {
      onError(t('med.photoInvalid'));
    } finally {
      setPicking(false);
    }
  };

  const handleBrowse = async () => {
    if (picking || busy) return;
    setPicking(true);
    try {
      const r = await pickAnyMedicineImageFile();
      if (r.status === 'picked') onPick(r.image);
    } catch {
      onError(t('med.photoInvalid'));
    } finally {
      setPicking(false);
    }
  };

  return (
    <View style={styles.pickerWrap}>
      <View style={styles.pickerHead}>
        <T size="sm" bold>{t('med.photo')}</T>
        <T size="xs" bold={required} color={required ? colors.danger : colors.textMuted}>
          {t(required ? 'common.required' : 'common.optional')}
        </T>
      </View>

      {previewUri ? (
        <View style={styles.previewBox}>
          <ExpoImage source={{ uri: previewUri }} style={styles.previewImg} contentFit="cover" />
          <View style={styles.previewMeta}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <T size="xs" bold numberOfLines={1}>
                {picked?.fileName ?? t('med.photo')}
              </T>
              <T size="xs" color={colors.textMuted} numberOfLines={1}>
                {picked?.mimeType ?? 'image/*'}
              </T>
            </View>
            <Pressable onPress={onRemove} disabled={picking || busy} style={styles.removeChip}>
              <Ionicons name="trash-outline" size={14} color={colors.danger} />
              <T size="xs" bold color={colors.danger}>{t('med.removePhoto')}</T>
            </Pressable>
          </View>
        </View>
      ) : (
        <Pressable onPress={() => void handleGallery()} style={styles.dropZone}>
          <View style={styles.dropIconCircle}>
            <Ionicons name="image-outline" size={26} color={colors.primary} />
          </View>
          <T size="sm" bold color={colors.primaryDark} style={{ marginTop: 6 }}>
            {t('med.addPhoto')}
          </T>
          <T size="xs" color={colors.textMuted} align="center" style={{ marginTop: 2 }}>
            {t('med.photoHint')}
          </T>
        </Pressable>
      )}

      <View style={styles.pickBtnRow}>
        <Pressable
          onPress={() => void handleGallery()}
          disabled={picking || busy}
          style={({ pressed }) => [styles.pickChip, pressed && { opacity: 0.78 }]}
        >
          <Ionicons name="images-outline" size={16} color={colors.primary} />
          <T size="xs" bold color={colors.primaryDark}>{t('med.chooseGallery')}</T>
        </Pressable>
        <Pressable
          onPress={() => void handleCamera()}
          disabled={picking || busy}
          style={({ pressed }) => [styles.pickChip, pressed && { opacity: 0.78 }]}
        >
          <Ionicons name="camera-outline" size={16} color={colors.primary} />
          <T size="xs" bold color={colors.primaryDark}>{t('med.takePhoto')}</T>
        </Pressable>
        <Pressable
          onPress={() => void handleBrowse()}
          disabled={picking || busy}
          style={({ pressed }) => [styles.pickChip, pressed && { opacity: 0.78 }]}
        >
          <Ionicons name="folder-open-outline" size={16} color={colors.primary} />
          <T size="xs" bold color={colors.primaryDark}>{t('med.chooseFile')}</T>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  thumbWrap: {
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    backgroundColor: colors.surface,
    flexShrink: 0,
  },
  thumbFallback: {
    backgroundColor: colors.primaryLight,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  zoomCorner: {
    position: 'absolute',
    right: 3,
    bottom: 3,
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: 'rgba(15, 23, 42, 0.65)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  zoomBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.94)',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xxl,
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  zoomHeader: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  zoomCloseBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: 'rgba(255,255,255,0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  zoomImage: {
    width: '100%',
    flex: 1,
    marginVertical: spacing.lg,
  },
  pickerWrap: {
    marginBottom: spacing.md,
  },
  pickerHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.xs,
  },
  dropZone: {
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: colors.primaryBorder,
    backgroundColor: colors.primarySoft,
    borderRadius: radius,
    paddingVertical: spacing.lg,
    paddingHorizontal: spacing.md,
    alignItems: 'center',
  },
  dropIconCircle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewBox: {
    borderRadius: radius,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    overflow: 'hidden',
    backgroundColor: colors.card,
    ...shadowStrong,
  },
  previewImg: {
    width: '100%',
    height: 168,
    backgroundColor: colors.surface,
  },
  previewMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  removeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.dangerLight,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  pickBtnRow: {
    flexDirection: 'row',
    gap: spacing.xs,
    marginTop: spacing.sm,
  },
  pickChip: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 9,
    paddingHorizontal: 8,
    borderRadius: 12,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
  },
});
