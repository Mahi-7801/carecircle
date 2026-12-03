import { Ionicons } from '@expo/vector-icons';
import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { AdminShell } from '../../components/AdminShell';
import { Badge, Button, Card, Input, T } from '../../components/ui';
import { useAdminData } from '../../lib/adminData';
import { getApiBase } from '../../lib/config';
import { formatDate, formatDateTime } from '../../lib/format';
import { colors, spacing } from '../../lib/theme';
import type { AdminGatewayStatus } from '../../lib/types';

export default function AdminPaymentsPage() {
  const { gateway, reports, actionBusy, saveGateway, refresh } = useAdminData();
  const [orderFilter, setOrderFilter] = useState<'ALL' | 'PAID' | 'CREATED' | 'FAILED'>('ALL');

  const orders = (reports?.orders ?? []).filter((o) => orderFilter === 'ALL' || o.status === orderFilter);
  const subscriptions = reports?.payments ?? [];

  return (
    <AdminShell title="Razorpay & Live Payments" subtitle="Configure real-time payment gateway & inspect orders">
      <GatewayConfigCard
        key={`${gateway?.keyId ?? ''}:${gateway?.hasKeySecret ? '1' : '0'}:${gateway?.hasWebhookSecret ? '1' : '0'}:${gateway?.source ?? 'none'}`}
        gateway={gateway}
        busy={actionBusy}
        onSave={saveGateway}
      />

      <Card style={styles.sectionCard}>
        <View style={styles.cardHeaderRow}>
          <View style={{ flex: 1, minWidth: 160 }}>
            <T bold size="base">Real-Time Razorpay Orders ({orders.length})</T>
            <T size="xs" color={colors.textMuted}>Auto-updates via webhook &amp; live polling</T>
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

        <View style={[styles.chipRow, { marginBottom: spacing.sm }]}>
          {(['ALL', 'PAID', 'CREATED', 'FAILED'] as const).map((f) => {
            const active = orderFilter === f;
            return (
              <Pressable
                key={f}
                onPress={() => setOrderFilter(f)}
                style={[styles.filterChip, active && styles.filterChipActive]}
              >
                <T size="xs" bold color={active ? colors.white : colors.textSecondary}>{f}</T>
              </Pressable>
            );
          })}
        </View>

        {orders.length === 0 ? (
          <T size="xs" color={colors.textMuted}>No Razorpay payment orders in this filter yet.</T>
        ) : (
          orders.map((o, idx) => (
            <View key={o.id} style={[styles.rowItem, idx < orders.length - 1 && styles.divider]}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <View style={styles.wrapRow}>
                  <T size="sm" bold numberOfLines={1}>{o.familyName} · {o.planCode}</T>
                  <Badge
                    label={o.status}
                    tone={o.status === 'PAID' ? 'success' : o.status === 'FAILED' ? 'danger' : 'warning'}
                  />
                </View>
                <T size="xs" color={colors.textMuted} numberOfLines={1}>
                  {o.userName}{o.userEmail ? ` (${o.userEmail})` : ''}
                </T>
                <T size="xs" color={colors.textMuted} numberOfLines={1}>
                  Order: {o.razorpayOrderId}{o.razorpayPaymentId ? ` · Pay: ${o.razorpayPaymentId}` : ''}
                </T>
                {o.createdAt && (
                  <T size="xs" color={colors.textMuted}>
                    {formatDateTime(o.paidAt ?? o.createdAt)}
                  </T>
                )}
              </View>
              <T bold size="md" color={colors.primaryDark}>₹{o.amountInr.toFixed(0)}</T>
            </View>
          ))
        )}
      </Card>

      <Card style={styles.sectionCard}>
        <T bold size="base" style={{ marginBottom: spacing.sm }}>
          Activated Family Subscriptions ({subscriptions.length})
        </T>
        {subscriptions.length === 0 ? (
          <T size="xs" color={colors.textMuted}>No subscription records yet.</T>
        ) : (
          subscriptions.slice(0, 20).map((s, idx, arr) => (
            <View key={s.id} style={[styles.rowItem, idx < arr.length - 1 && styles.divider]}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <T size="sm" bold numberOfLines={1}>{s.familyName} · {s.planName}</T>
                <T size="xs" color={colors.textMuted} numberOfLines={1}>
                  {s.paidByName} {s.razorpayPaymentId ? `· ${s.razorpayPaymentId}` : ''}
                </T>
                <T size="xs" color={colors.textMuted}>
                  {s.startsAt ? formatDate(s.startsAt) : '-'} → {s.expiresAt ? formatDate(s.expiresAt) : '-'}
                </T>
              </View>
              <View style={{ alignItems: 'flex-end', gap: 4 }}>
                <T bold size="sm" color={colors.successDark}>₹{s.amountInr.toFixed(0)}</T>
                <Badge label={s.status} tone={s.status === 'ACTIVE' || s.status === 'GRANTED' ? 'success' : 'neutral'} />
              </View>
            </View>
          ))
        )}
      </Card>
    </AdminShell>
  );
}

function GatewayConfigCard({
  gateway,
  busy,
  onSave,
}: {
  gateway: AdminGatewayStatus | null;
  busy: boolean;
  onSave: (input: { keyId?: string; keySecret?: string; webhookSecret?: string; clearOverrides?: boolean }) => Promise<boolean>;
}) {
  const [keyId, setKeyId] = useState(gateway?.keyId ?? '');
  const [keySecret, setKeySecret] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');

  const webhookUrl = `${getApiBase()}/billing/razorpay/webhook`;

  return (
    <Card
      accent={gateway?.configured ? colors.success : colors.warning}
      style={styles.sectionCard}
    >
      <View style={styles.cardHeaderRow}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={styles.wrapRow}>
            <Ionicons name="shield-checkmark" size={18} color={colors.primary} />
            <T bold size="md">Razorpay Gateway Credentials</T>
            <Badge
              label={gateway?.mode ?? 'UNCONFIGURED'}
              tone={gateway?.mode === 'LIVE' ? 'success' : gateway?.mode === 'TEST' ? 'primary' : 'warning'}
            />
          </View>
          <T size="xs" color={colors.textMuted} style={{ marginTop: 2 }}>
            Source: {gateway?.source === 'admin' ? 'Admin Panel Override' : gateway?.source === 'env' ? 'backend/.env' : 'Not configured yet'}
          </T>
        </View>
      </View>

      <Input
        label="Razorpay Key ID"
        value={keyId}
        onChangeText={setKeyId}
        placeholder="rzp_test_xxxxxxxxxx or rzp_live_xxxxxxxxxx"
        autoCapitalize="none"
      />
      <Input
        label={gateway?.hasKeySecret ? 'Razorpay Key Secret (leave blank to keep saved secret)' : 'Razorpay Key Secret'}
        value={keySecret}
        onChangeText={setKeySecret}
        placeholder={gateway?.hasKeySecret ? '•••••••••••••••• Saved' : 'Enter Razorpay Key Secret'}
        secure
        autoCapitalize="none"
      />
      <Input
        label={gateway?.hasWebhookSecret ? 'Webhook Secret (optional, leave blank to keep)' : 'Webhook Secret (optional)'}
        value={webhookSecret}
        onChangeText={setWebhookSecret}
        placeholder={gateway?.hasWebhookSecret ? '•••••••••••••••• Saved' : 'Optional Razorpay Webhook Secret'}
        secure
        autoCapitalize="none"
      />

      <View style={styles.webhookBox}>
        <T size="xs" bold color={colors.primaryDark}>Real-Time Webhook Endpoint</T>
        <T size="xs" color={colors.textMuted} selectable style={{ marginTop: 2 }}>{webhookUrl}</T>
      </View>

      <View style={styles.btnRow}>
        <Button
          title="Save Gateway Keys"
          icon="save-outline"
          loading={busy}
          onPress={() =>
            void onSave({
              keyId,
              keySecret: keySecret.trim() ? keySecret : undefined,
              webhookSecret: webhookSecret.trim() ? webhookSecret : undefined,
            })
          }
          style={{ flex: 1 }}
        />
        {gateway?.source === 'admin' && (
          <Button
            title="Use .env"
            variant="outline"
            loading={busy}
            onPress={() => void onSave({ clearOverrides: true })}
          />
        )}
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  sectionCard: {
    marginBottom: spacing.md,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginBottom: spacing.sm,
  },
  wrapRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  webhookBox: {
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    borderRadius: 12,
    padding: spacing.sm,
    marginBottom: spacing.md,
  },
  btnRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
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
  rowItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: 10,
  },
  divider: {
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
});
