import { Ionicons } from '@expo/vector-icons';
import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Banner, Button, Input, ModalSheet, T } from './ui';
import { api, errorMessage } from '../lib/api';
import { useLang } from '../lib/lang';
import { playSound } from '../lib/sounds';
import { colors, spacing } from '../lib/theme';
import type { UserEntitlement } from '../lib/types';

const CATEGORIES = ['GENERAL', 'REMINDERS', 'CHAT_CALLS', 'REPORTS_UI'] as const;

export function FeedbackPromptModal({
  visible,
  familyId,
  onDone,
}: {
  visible: boolean;
  familyId: number | null;
  onDone: (updatedEntitlement?: UserEntitlement) => void;
}) {
  const { t } = useLang();
  const [rating, setRating] = useState(5);
  const [category, setCategory] = useState<string>('GENERAL');
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await api.post<{ ok: boolean; entitlement?: UserEntitlement }>('/billing/feedback', {
        rating,
        category,
        comment: comment.trim() || undefined,
        familyId,
      });
      void playSound('confirm');
      onDone(res.entitlement);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const dismissOnce = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await api.post<{ ok: boolean; entitlement?: UserEntitlement }>('/billing/feedback/dismiss', {});
      onDone(res.entitlement);
    } catch {
      onDone(undefined);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalSheet visible={visible} onClose={() => void dismissOnce()} title={t('feedback.title')}>
      <T size="sm" color={colors.textMuted} style={{ marginBottom: spacing.md }}>
        {t('feedback.subtitle')}
      </T>

      <T size="xs" bold color={colors.textMuted} style={{ marginBottom: 6 }}>
        {t('feedback.ratingLabel')}
      </T>
      <View style={styles.starRow}>
        {[1, 2, 3, 4, 5].map((n) => (
          <Pressable key={n} onPress={() => setRating(n)} hitSlop={6} style={styles.starBtn}>
            <Ionicons
              name={n <= rating ? 'star' : 'star-outline'}
              size={32}
              color={n <= rating ? '#F59E0B' : colors.borderStrong}
            />
          </Pressable>
        ))}
      </View>

      <View style={styles.catWrap}>
        {CATEGORIES.map((c) => {
          const active = category === c;
          return (
            <Pressable
              key={c}
              onPress={() => setCategory(c)}
              style={[styles.catChip, active && styles.catChipActive]}
            >
              <T size="xs" bold color={active ? colors.white : colors.textSecondary}>
                {t(`feedback.cat.${c}`)}
              </T>
            </Pressable>
          );
        })}
      </View>

      <Input
        label={t('feedback.commentLabel')}
        value={comment}
        onChangeText={setComment}
        placeholder={t('feedback.commentPlaceholder')}
        multiline
      />

      {err && <Banner message={err} tone="danger" onDismiss={() => setErr(null)} />}

      <View style={styles.actions}>
        <Button
          title={t('feedback.skipOnce')}
          variant="outline"
          disabled={busy}
          onPress={() => void dismissOnce()}
          style={{ flex: 1 }}
        />
        <Button
          title={t('feedback.submit')}
          variant="success"
          icon="send"
          loading={busy}
          onPress={() => void submit()}
          style={{ flex: 1 }}
        />
      </View>
    </ModalSheet>
  );
}

const styles = StyleSheet.create({
  starRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: spacing.sm,
    marginBottom: spacing.md,
  },
  starBtn: {
    padding: 4,
  },
  catWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    marginBottom: spacing.md,
  },
  catChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  catChipActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  actions: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
});
