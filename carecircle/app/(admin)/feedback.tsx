import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { AdminShell } from '../../components/AdminShell';
import { Badge, Button, Card, Input, T } from '../../components/ui';
import { useAdminData } from '../../lib/adminData';
import { formatDateTime } from '../../lib/format';
import { colors, spacing } from '../../lib/theme';
import type { AdminFeedbackItem } from '../../lib/types';

export default function AdminFeedbackPage() {
  const { stats, feedback, actionBusy, updateFeedbackItem, refresh } = useAdminData();
  const [fbFilter, setFbFilter] = useState<'ALL' | 'NEW' | 'REVIEWED' | 'RESOLVED'>('ALL');

  const filtered = feedback.filter((f) => fbFilter === 'ALL' || f.status === fbFilter);

  return (
    <AdminShell title="4-Day User Feedback" subtitle={`${feedback.length} response(s) · Avg ${stats?.avgRating ?? 0} ★`}>
      <Card style={styles.sectionCard}>
        <View style={styles.headerRow}>
          <View style={{ flex: 1, minWidth: 160 }}>
            <T bold size="base">User Experience Ratings</T>
            <T size="xs" color={colors.textMuted}>
              {stats?.newFeedback ?? 0} pending review · Collected automatically 4 days after install
            </T>
          </View>
          <Button
            title="Reload"
            size="sm"
            variant="secondary"
            icon="refresh-outline"
            onPress={() => void refresh(true)}
            style={{ flexShrink: 0 }}
          />
        </View>
        <View style={styles.chipRow}>
          {(['ALL', 'NEW', 'REVIEWED', 'RESOLVED'] as const).map((f) => {
            const active = fbFilter === f;
            return (
              <Pressable
                key={f}
                onPress={() => setFbFilter(f)}
                style={[styles.filterChip, active && styles.filterChipActive]}
              >
                <T size="xs" bold color={active ? colors.white : colors.textSecondary}>{f}</T>
              </Pressable>
            );
          })}
        </View>
      </Card>

      {filtered.length === 0 ? (
        <Card style={styles.sectionCard}>
          <T size="sm" color={colors.textMuted} align="center">No user feedback in this filter yet.</T>
        </Card>
      ) : (
        filtered.map((fb) => (
          <FeedbackCard
            key={`${fb.id}:${fb.status}:${fb.adminNote ?? ''}`}
            item={fb}
            busy={actionBusy}
            onSave={(updated, nextStatus) => void updateFeedbackItem(updated, nextStatus)}
          />
        ))
      )}
    </AdminShell>
  );
}

function FeedbackCard({
  item,
  busy,
  onSave,
}: {
  item: AdminFeedbackItem;
  busy: boolean;
  onSave: (next: AdminFeedbackItem, nextStatus?: AdminFeedbackItem['status']) => void;
}) {
  const [note, setNote] = useState(item.adminNote ?? '');
  return (
    <Card
      accent={item.status === 'RESOLVED' ? colors.success : item.status === 'NEW' ? colors.warning : colors.info}
      style={styles.sectionCard}
    >
      <View style={styles.wrapRow}>
        <T bold size="sm">{item.fullName}</T>
        <Badge label={`${item.rating} ★`} tone={item.rating >= 4 ? 'success' : item.rating === 3 ? 'warning' : 'danger'} />
        <Badge label={item.category} tone="neutral" />
        <Badge label={item.status} tone={item.status === 'RESOLVED' ? 'success' : item.status === 'REVIEWED' ? 'info' : 'warning'} />
      </View>
      <T size="xs" color={colors.textMuted} style={{ marginTop: 3 }}>
        {item.email}{item.familyName ? ` · ${item.familyName}` : ''}{item.createdAt ? ` · ${formatDateTime(item.createdAt)}` : ''}
      </T>
      {item.comment && (
        <View style={styles.commentBox}>
          <T size="sm">{item.comment}</T>
        </View>
      )}
      <Input label="Admin note" value={note} onChangeText={setNote} placeholder="Optional internal note..." />
      <View style={styles.btnRow}>
        <Button
          title="Mark Reviewed"
          size="sm"
          variant="outline"
          icon="eye-outline"
          disabled={busy}
          onPress={() => onSave({ ...item, adminNote: note }, 'REVIEWED')}
          style={{ flex: 1 }}
        />
        <Button
          title="Mark Resolved"
          size="sm"
          variant="success"
          icon="checkmark-done-outline"
          disabled={busy}
          onPress={() => onSave({ ...item, adminNote: note }, 'RESOLVED')}
          style={{ flex: 1 }}
        />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  sectionCard: {
    marginBottom: spacing.md,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginBottom: spacing.sm,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  filterChip: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  filterChipActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  wrapRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 5,
  },
  commentBox: {
    backgroundColor: colors.surface,
    borderRadius: 10,
    padding: spacing.sm,
    marginVertical: spacing.xs,
    borderWidth: 1,
    borderColor: colors.border,
  },
  btnRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
});
