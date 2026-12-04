import { Ionicons } from '@expo/vector-icons';
import * as DocumentPicker from 'expo-document-picker';
import { Image as ExpoImage } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { useFocusEffect } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import { Modal, Pressable, RefreshControl, ScrollView, View } from 'react-native';

import { ChatAudioBubble, ChatVideoBubble, fmtBytes } from '../components/ChatMediaBubbles';
import { EmptyCard, FeatureHeader, SectionCard } from '../components/FeatureShell';
import { Badge, Button, Card, ComboSelect, ConfirmDialog, ErrorView, Input, Loading, ModalSheet, Screen, T } from '../components/ui';
import { api, errorMessage, getAccessToken } from '../lib/api';
import { getCached, readCache, setCache } from '../lib/cache';
import { uploadMedicalDocumentFile } from '../lib/chatMedia';
import { resolveAuthorizedMediaUrl } from '../lib/config';
import { useFamily } from '../lib/family';
import { formatDate } from '../lib/format';
import { useLang } from '../lib/lang';
import { openDocumentInDevice } from '../lib/openDocument';
import { useRealtime } from '../lib/realtime';
import { playSound } from '../lib/sounds';
import { colors, spacing } from '../lib/theme';
import type { DocumentCategory, ListResponse, MedicalDocument } from '../lib/types';

const PRESET_CATEGORIES: DocumentCategory[] = ['PRESCRIPTION', 'REPORT', 'DISCHARGE', 'APPOINTMENT', 'OTHER'];
const EMOJI: Record<string, string> = { PRESCRIPTION: '📝', REPORT: '📄', DISCHARGE: '📋', APPOINTMENT: '🗓️', OTHER: '📁' };

type PickedLocalFile = {
  uri: string;
  fileName: string;
  mimeType: string;
  sizeBytes?: number;
};

function resolveDocCategoryLabel(cat: string, t: (key: string) => string): string {
  if (PRESET_CATEGORIES.includes(cat)) return t(`documents.category.${cat}` as never);
  return cat;
}

function iconForDoc(doc: MedicalDocument): { name: React.ComponentProps<typeof Ionicons>['name']; color: string; bg: string } {
  const ct = (doc.contentType ?? '').toLowerCase();
  const fn = (doc.fileName ?? '').toLowerCase();
  if (ct.startsWith('image/') || /\.(jpg|jpeg|png|webp|gif|bmp|heic|avif)$/.test(fn)) {
    return { name: 'image', color: colors.primary, bg: colors.primaryLight };
  }
  if (ct.startsWith('audio/') || /\.(mp3|m4a|wav|ogg|aac|webm|flac)$/.test(fn)) {
    return { name: 'musical-notes', color: colors.success, bg: colors.successLight };
  }
  if (ct.startsWith('video/') || /\.(mp4|mov|m4v|mkv|3gp)$/.test(fn)) {
    return { name: 'videocam', color: colors.info, bg: colors.infoLight };
  }
  if (ct === 'application/pdf' || fn.endsWith('.pdf')) {
    return { name: 'document-text', color: colors.danger, bg: colors.dangerLight };
  }
  if (ct.includes('spreadsheet') || ct.includes('excel') || /\.(xls|xlsx|csv)$/.test(fn)) {
    return { name: 'grid', color: '#047857', bg: colors.successLight };
  }
  if (ct.includes('word') || /\.(doc|docx|rtf|txt)$/.test(fn)) {
    return { name: 'document', color: '#1D4ED8', bg: colors.infoLight };
  }
  return { name: 'document-attach', color: colors.warning, bg: colors.warningLight };
}

export default function DocumentsScreen() {
  const { familyId, loading: familyLoading } = useFamily();
  const { subscribe } = useRealtime();
  const { t } = useLang();
  const cacheKey = familyId ? `documents:${familyId}` : '';
  const initial = cacheKey ? getCached<MedicalDocument[]>(cacheKey) : undefined;
  const [items, setItems] = useState<MedicalDocument[]>(initial ?? []);
  const [loading, setLoading] = useState(!initial);
  const [error, setError] = useState<unknown>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<MedicalDocument | null>(null);
  const [previewDoc, setPreviewDoc] = useState<{ doc: MedicalDocument; url: string } | null>(null);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<DocumentCategory>('REPORT');
  const [fileName, setFileName] = useState('');
  const [pickedFile, setPickedFile] = useState<PickedLocalFile | null>(null);

  const load = useCallback(async (silent = false) => {
    if (!familyId) {
      if (!familyLoading) setLoading(false);
      return;
    }
    const key = `documents:${familyId}`;
    if (!getCached(key)) {
      const disk = await readCache<MedicalDocument[]>(key);
      if (disk) { setItems(disk); setLoading(false); }
      else if (!silent) setLoading(true);
    }
    try {
      const res = await api.get<ListResponse<MedicalDocument>>(`/families/${familyId}/documents`);
      const next = res.items ?? [];
      setCache(key, next);
      setItems(next);
      setError(null);
    } catch (e) {
      if (!getCached(key)) setError(e);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [familyId, familyLoading]);

  useFocusEffect(useCallback(() => { void load(true); }, [load]));

  useEffect(() => {
    return subscribe((evt) => {
      if (evt.type === 'alert:voice_notice' && evt.familyId === familyId && evt.noticeKind === 'DOCUMENT_ADDED') {
        void load(true);
      }
    });
  }, [subscribe, familyId, load]);

  const pickAnyFile = async () => {
    const res = await DocumentPicker.getDocumentAsync({
      type: '*/*',
      copyToCacheDirectory: true,
    });
    if (res.canceled || !res.assets?.[0]) return;
    const asset = res.assets[0];
    const name = asset.name ?? `document-${Date.now()}`;
    setPickedFile({
      uri: asset.uri,
      fileName: name,
      mimeType: asset.mimeType ?? 'application/octet-stream',
      sizeBytes: asset.size,
    });
    setFileName(name);
    if (!title.trim()) {
      setTitle(name.replace(/\.[^/.]+$/, ''));
    }
  };

  const pickPhotoFile = async () => {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      setToast(t('chat.permDenied'));
      return;
    }
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      quality: 0.85,
    });
    if (res.canceled || !res.assets?.[0]) return;
    const asset = res.assets[0];
    const name = asset.fileName ?? `scan-${Date.now()}.jpg`;
    setPickedFile({
      uri: asset.uri,
      fileName: name,
      mimeType: asset.mimeType ?? 'image/jpeg',
      sizeBytes: asset.fileSize,
    });
    setFileName(name);
    if (!title.trim()) {
      setTitle(name.replace(/\.[^/.]+$/, ''));
    }
  };

  const save = async () => {
    if (!familyId || !title.trim() || (!pickedFile && !fileName.trim())) return;
    setBusy(true);
    try {
      let storageKey: string | undefined;
      let finalName = fileName.trim();
      let contentType = 'application/octet-stream';
      let sizeBytes: number | undefined;

      if (pickedFile) {
        const uploaded = await uploadMedicalDocumentFile({
          familyId,
          uri: pickedFile.uri,
          fileName: pickedFile.fileName,
          mimeType: pickedFile.mimeType,
        });
        storageKey = uploaded.storageKey;
        finalName = uploaded.fileName;
        contentType = uploaded.contentType;
        sizeBytes = uploaded.sizeBytes;
      }

      await api.post(`/families/${familyId}/documents`, {
        title: title.trim(),
        category: category.trim() || 'OTHER',
        fileName: finalName,
        storageKey,
        contentType,
        sizeBytes,
      });
      void playSound('confirm');
      setFormOpen(false);
      setTitle('');
      setFileName('');
      setPickedFile(null);
      setToast(t('documents.sharedFamilyNotice'));
      await load();
    } catch (e) {
      setToast(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async () => {
    if (!revokeTarget) return;
    setBusy(true);
    try {
      await api.del(`/documents/${revokeTarget.id}`);
      setRevokeTarget(null);
      await load();
    } catch (e) {
      setToast(errorMessage(e));
      setRevokeTarget(null);
    } finally {
      setBusy(false);
    }
  };

  const openDocument = (doc: MedicalDocument) => {
    if (!doc.fileUrl) return;
    const url = resolveAuthorizedMediaUrl(doc.fileUrl, getAccessToken());
    if (!url) return;
    const ct = (doc.contentType ?? '').toLowerCase();
    const fn = (doc.fileName ?? '').toLowerCase();
    const isMedia =
      ct.startsWith('image/') ||
      ct.startsWith('audio/') ||
      ct.startsWith('video/') ||
      /\.(jpg|jpeg|png|webp|gif|bmp|heic|avif|mp3|m4a|wav|ogg|aac|mp4|mov|m4v|webm)$/.test(fn);

    if (isMedia) {
      setPreviewDoc({ doc, url });
    } else {
      void openDocumentInDevice({ uri: url, fileName: doc.fileName, mimeType: doc.contentType }).catch(() =>
        setToast(t('err.unknown'))
      );
    }
  };

  if (familyLoading && !familyId) return <Screen><Loading /></Screen>;
  if (!familyId) return <Screen><EmptyCard icon="people-outline" title={t('home.noFamily')} /></Screen>;
  if (loading && items.length === 0) return <Screen><Loading /></Screen>;
  if (error && items.length === 0) return <Screen><ErrorView error={error} retry={() => load()} /></Screen>;

  return (
    <Screen scroll={false} padded={false}>
      <FeatureHeader
        title={t('documents.title')}
        subtitle="PDF, Word, Excel, images & family sharing"
        icon="folder"
        tone="purple"
        refreshing={refreshing}
        onRefresh={() => { setRefreshing(true); void load(true); }}
        action={{
          label: t('documents.add'),
          icon: 'add',
          onPress: () => {
            setPickedFile(null);
            setTitle('');
            setFileName('');
            setFormOpen(true);
          },
        }}
      />
      <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxl }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(true); }} tintColor="#6D28D9" />}>
        {toast && <Card style={{ backgroundColor: colors.successLight, marginBottom: spacing.md }}><T color="#047857" bold>{toast}</T></Card>}
        <Card style={{ backgroundColor: colors.primaryLight, marginBottom: spacing.md }}>
          <T size="sm" color={colors.primaryDark}>📎 {t('documents.hintAll')}</T>
        </Card>
        <SectionCard title={t('documents.title')}>
          {items.length === 0 ? (
            <EmptyCard icon="folder-outline" title={t('documents.empty')} />
          ) : (
            items.map((d) => {
              const iconMeta = iconForDoc(d);
              const sizeStr = fmtBytes(d.sizeBytes);
              const catLabel = resolveDocCategoryLabel(d.category, t);
              return (
                <Card key={d.id} onPress={d.fileUrl ? () => openDocument(d) : undefined}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
                    <View style={{ width: 46, height: 46, borderRadius: 14, backgroundColor: iconMeta.bg, alignItems: 'center', justifyContent: 'center' }}>
                      <Ionicons name={iconMeta.name} size={22} color={iconMeta.color} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <T bold numberOfLines={1}>{d.title}</T>
                      <T size="sm" color={colors.textMuted} numberOfLines={1}>
                        {d.fileName}{sizeStr ? ` · ${sizeStr}` : ''}
                      </T>
                      <T size="xs" color={colors.textMuted}>
                        {d.createdAt ? formatDate(d.createdAt) : ''}
                        {d.uploadedByName ? ` · ${d.uploadedByName}` : ''}
                      </T>
                    </View>
                    <Badge label={catLabel} tone="primary" />
                  </View>
                  <View style={{ flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm }}>
                    {d.fileUrl && (
                      <Button
                        title={t('documents.open')}
                        variant="secondary"
                        size="sm"
                        icon="open-outline"
                        onPress={() => openDocument(d)}
                        style={{ flex: 1 }}
                      />
                    )}
                    <Button
                      title={t('documents.revoke')}
                      variant="outline"
                      size="sm"
                      icon="trash"
                      onPress={() => setRevokeTarget(d)}
                      style={{ flex: 1 }}
                    />
                  </View>
                </Card>
              );
            })
          )}
        </SectionCard>
      </ScrollView>

      {/* Upload / Add Document Modal */}
      <ModalSheet visible={formOpen} onClose={() => setFormOpen(false)} title={t('documents.add')}>
        <View style={{ flexDirection: 'row', gap: spacing.sm, marginBottom: spacing.md }}>
          <Button
            title={t('documents.pickFileAll')}
            variant="secondary"
            size="sm"
            icon="document-attach-outline"
            onPress={() => void pickAnyFile()}
            style={{ flex: 1 }}
          />
          <Button
            title={t('documents.pickPhoto')}
            variant="secondary"
            size="sm"
            icon="image-outline"
            onPress={() => void pickPhotoFile()}
            style={{ flex: 1 }}
          />
        </View>
        {pickedFile && (
          <View style={{ backgroundColor: colors.primarySoft, borderRadius: 12, padding: spacing.sm, marginBottom: spacing.sm, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Ionicons name="checkmark-circle" size={18} color={colors.success} />
            <T size="xs" bold color={colors.primaryDark} numberOfLines={1} style={{ flex: 1 }}>
              {pickedFile.fileName} {pickedFile.sizeBytes ? `(${fmtBytes(pickedFile.sizeBytes)})` : ''}
            </T>
          </View>
        )}
        <Input label={t('documents.titleField')} value={title} onChangeText={setTitle} icon="create-outline" />
        <ComboSelect
          label={t('documents.category')}
          value={category}
          onChange={setCategory}
          options={PRESET_CATEGORIES.map((c) => ({ value: c, label: `${EMOJI[c]} ${t(`documents.category.${c}` as never)}` }))}
          icon="folder-outline"
        />
        <Input label={t('documents.fileName')} value={fileName} onChangeText={setFileName} icon="document-outline" />
        <Button title={busy ? t('documents.uploading') : t('common.save')} onPress={() => void save()} loading={busy} full />
        <Button title={t('common.cancel')} variant="ghost" onPress={() => setFormOpen(false)} full style={{ marginTop: spacing.sm }} />
      </ModalSheet>

      {/* Media Document Preview Modal (Images, Audio, Video) */}
      <Modal visible={Boolean(previewDoc)} transparent animationType="fade" onRequestClose={() => setPreviewDoc(null)}>
        <View style={{ flex: 1, backgroundColor: colors.overlay, justifyContent: 'center', alignItems: 'center', padding: spacing.lg }}>
          <Card style={{ width: '100%', maxWidth: 460, marginBottom: 0 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.md }}>
              <T bold size="md" numberOfLines={1} style={{ flex: 1 }}>{previewDoc?.doc.title}</T>
              <Pressable onPress={() => setPreviewDoc(null)} hitSlop={10}>
                <Ionicons name="close" size={22} color={colors.textMuted} />
              </Pressable>
            </View>
            {previewDoc && (() => {
              const ct = (previewDoc.doc.contentType ?? '').toLowerCase();
              const fn = (previewDoc.doc.fileName ?? '').toLowerCase();
              if (ct.startsWith('audio/') || /\.(mp3|m4a|wav|ogg|aac|webm|flac)$/.test(fn)) {
                return <ChatAudioBubble uri={previewDoc.url} mine={false} label={previewDoc.doc.fileName} />;
              }
              if (ct.startsWith('video/') || /\.(mp4|mov|m4v|webm)$/.test(fn)) {
                return <View style={{ alignItems: 'center' }}><ChatVideoBubble uri={previewDoc.url} /></View>;
              }
              return (
                <ExpoImage
                  source={{ uri: previewDoc.url }}
                  style={{ width: '100%', height: 320, borderRadius: 12, backgroundColor: colors.bg }}
                  contentFit="contain"
                />
              );
            })()}
            <Button
              title={t('common.close')}
              variant="secondary"
              onPress={() => setPreviewDoc(null)}
              full
              style={{ marginTop: spacing.md }}
            />
          </Card>
        </View>
      </Modal>

      <ConfirmDialog visible={!!revokeTarget} title={t('documents.revoke')} message={t('documents.revokeConfirm')} danger confirmLabel={t('documents.revoke')} onConfirm={revoke} onCancel={() => setRevokeTarget(null)} />
    </Screen>
  );
}
