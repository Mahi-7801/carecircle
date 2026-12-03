import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Avatar, Banner, Button, Input } from './ui';
import { api, errorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useFamily } from '../lib/family';
import { useLang } from '../lib/lang';
import { removeProfilePhoto, uploadAndSyncAvatar } from '../lib/profilePhoto';
import { useRealtime } from '../lib/realtime';
import { spacing } from '../lib/theme';
import type { User } from '../lib/types';

/** Shared account form for uploading profile image and updating name, email, and phone. */
export function ProfileAccountEditor({ onSaved }: { onSaved?: () => void }) {
  const { user, patchUser } = useAuth();
  const { patchMember } = useFamily();
  const { refreshInbox } = useRealtime();
  const { t } = useLang();

  const [fullName, setFullName] = useState(user?.fullName ?? '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [phone, setPhone] = useState(user?.phone ?? '');
  const [busy, setBusy] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const onUploadPhoto = async () => {
    setErr(null);
    setToast(null);
    setPhotoBusy(true);
    try {
      const result = await uploadAndSyncAvatar(user?.avatarUrl, patchUser);
      if (result.status === 'updated') {
        patchMember(result.user.id, { avatarUrl: result.user.avatarUrl, fullName: result.user.fullName });
        void refreshInbox();
        setToast(t('profile.photoUpdated'));
      } else if (result.status === 'error') {
        setErr(t(result.messageKey));
      }
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setPhotoBusy(false);
    }
  };

  const onRemovePhoto = async () => {
    setErr(null);
    setToast(null);
    setPhotoBusy(true);
    try {
      const updated = await removeProfilePhoto();
      patchUser(updated);
      patchMember(updated.id, { avatarUrl: updated.avatarUrl });
      void refreshInbox();
      setToast(t('profile.photoRemoved'));
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setPhotoBusy(false);
    }
  };

  const saveProfile = async () => {
    const trimmedName = fullName.trim();
    const trimmedEmail = email.trim();
    if (trimmedName.length < 2 || !trimmedEmail.includes('@')) {
      setErr(t('err.400'));
      return;
    }
    setBusy(true);
    setErr(null);
    setToast(null);
    try {
      const res = await api.patch<{ user: User }>('/auth/me', {
        fullName: trimmedName,
        email: trimmedEmail,
        phone: phone.trim() ? phone.trim() : null,
      });
      patchUser(res.user);
      patchMember(res.user.id, { fullName: res.user.fullName, phone: res.user.phone, email: res.user.email });
      void refreshInbox();
      setToast(t('common.saved'));
      onSaved?.();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View>
      <View style={styles.avatarBlock}>
        <Avatar
          name={fullName || user?.fullName || 'User'}
          uri={user?.avatarUrl}
          size={88}
          editable
          onPress={onUploadPhoto}
        />
        <View style={styles.photoBtnRow}>
          <Button
            title={user?.avatarUrl ? t('profile.changePhoto') : t('profile.uploadPhoto')}
            icon="camera"
            variant="secondary"
            size="sm"
            loading={photoBusy}
            onPress={onUploadPhoto}
          />
          {user?.avatarUrl ? (
            <Button
              title={t('profile.removePhoto')}
              icon="trash-outline"
              variant="ghost"
              size="sm"
              disabled={photoBusy}
              onPress={onRemovePhoto}
            />
          ) : null}
        </View>
      </View>

      {toast && <Banner message={toast} tone="success" onDismiss={() => setToast(null)} />}
      {err && <Banner message={err} tone="danger" onDismiss={() => setErr(null)} />}

      <Input
        label={t('common.fullName')}
        value={fullName}
        onChangeText={setFullName}
        icon="person-outline"
      />
      <Input
        label={t('common.email')}
        value={email}
        onChangeText={setEmail}
        keyboardType="email-address"
        autoCapitalize="none"
        icon="mail-outline"
      />
      <Input
        label={t('common.phone')}
        value={phone}
        onChangeText={setPhone}
        keyboardType="phone-pad"
        icon="call-outline"
      />

      <Button
        title={t('common.save')}
        icon="checkmark"
        size="lg"
        onPress={saveProfile}
        loading={busy}
        full
      />
    </View>
  );
}

const styles = StyleSheet.create({
  avatarBlock: {
    alignItems: 'center',
    marginBottom: spacing.lg,
  },
  photoBtnRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: spacing.xs,
    marginTop: spacing.md,
  },
});
