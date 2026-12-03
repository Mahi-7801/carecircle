import { Ionicons } from '@expo/vector-icons';
import React, { useState } from 'react';
import { ActivityIndicator, StyleSheet, Switch, View } from 'react-native';

import { AdminShell } from '../../components/AdminShell';
import { Badge, Button, Card, Input, T } from '../../components/ui';
import { useAdminData } from '../../lib/adminData';
import { colors, spacing } from '../../lib/theme';
import type { FeatureKey, SubscriptionPlan } from '../../lib/types';

const FEATURE_SWITCHES: { key: FeatureKey; label: string; icon: React.ComponentProps<typeof Ionicons>['name'] }[] = [
  { key: 'voiceReminders', label: 'Lock Voice Reminders after trial', icon: 'volume-high-outline' },
  { key: 'languageSwitch', label: 'Lock Language Switch after trial', icon: 'globe-outline' },
  { key: 'pdfExport', label: 'Lock PDF Reports after trial', icon: 'document-text-outline' },
  { key: 'backgroundReminders', label: 'Lock Logged-Out & Background Reminders', icon: 'notifications-outline' },
  { key: 'chatText', label: 'Lock Family Text Chat after trial', icon: 'chatbubble-outline' },
  { key: 'chatMedia', label: 'Lock Chat Image / Video / Audio / PDF', icon: 'images-outline' },
  { key: 'chatCalls', label: 'Lock Audio & Video Calls after trial', icon: 'videocam-outline' },
];

export default function AdminPlansPage() {
  const {
    config,
    setConfig,
    plans,
    actionBusy,
    saveConfig,
    savePlan,
    openCreatePlanModal,
  } = useAdminData();

  return (
    <AdminShell title="Plans, Offers & Locks" subtitle="Live user pricing, free trial days & feature gates">
      {config && (
        <Card style={styles.sectionCard}>
          <View style={styles.cardHeaderRow}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <T bold size="md">Offer Banner, Trial &amp; Feature Locks</T>
              <T size="xs" color={colors.textMuted}>Changes update all user devices in real time</T>
            </View>
            <Badge label="LIVE SYNC" tone="success" />
          </View>

          <Input
            label="Promo Offer Banner (shown on Home & Plans)"
            value={config.offerBannerText}
            onChangeText={(v) => setConfig({ ...config, offerBannerText: v })}
            placeholder="e.g. Limited Offer: Save up to 63% on Annual Family Plans!"
          />
          <View style={{ flexDirection: 'row', gap: spacing.sm }}>
            <View style={{ flex: 1 }}>
              <Input
                label="Free Trial (days)"
                value={String(config.trialDays)}
                onChangeText={(v) => setConfig({ ...config, trialDays: Number(v.replace(/\D/g, '')) || 0 })}
                keyboardType="numeric"
              />
            </View>
            <View style={{ flex: 1 }}>
              <Input
                label="Trial Max Members"
                value={String(config.trialMaxMembers ?? 2)}
                onChangeText={(v) =>
                  setConfig({ ...config, trialMaxMembers: Math.max(1, Number(v.replace(/\D/g, '')) || 2) })
                }
                keyboardType="numeric"
              />
            </View>
            <View style={{ flex: 1 }}>
              <Input
                label="Feedback (days)"
                value={String(config.feedbackPromptDays)}
                onChangeText={(v) => setConfig({ ...config, feedbackPromptDays: Number(v.replace(/\D/g, '')) || 0 })}
                keyboardType="numeric"
              />
            </View>
          </View>

          <T bold size="sm" style={{ marginTop: spacing.xs, marginBottom: spacing.xs }}>
            Features Locked After Trial Ends
          </T>
          {FEATURE_SWITCHES.map((fs, i) => {
            const locked = Boolean(config.locks[fs.key]);
            return (
              <View key={fs.key} style={[styles.switchRow, i < FEATURE_SWITCHES.length - 1 && styles.divider]}>
                <View style={styles.switchIconBox}>
                  <Ionicons name={fs.icon} size={17} color={locked ? colors.primaryDark : colors.textMuted} />
                </View>
                <View style={{ flex: 1, minWidth: 0, paddingRight: spacing.sm }}>
                  <T size="xs" semibold numberOfLines={2}>{fs.label}</T>
                  <T size="xs" color={locked ? colors.warningDark : colors.successDark}>
                    {locked ? 'Locked until family pays' : 'Free after trial'}
                  </T>
                </View>
                <Switch
                  value={locked}
                  onValueChange={(val) =>
                    setConfig({
                      ...config,
                      locks: { ...config.locks, [fs.key]: val },
                    })
                  }
                  trackColor={{ false: colors.borderStrong, true: colors.primaryLight }}
                  thumbColor={locked ? colors.primary : '#F3F4F6'}
                />
              </View>
            );
          })}

          <Button
            title="Save Offer Banner, Trial & Locks"
            icon="save-outline"
            loading={actionBusy}
            onPress={() => void saveConfig()}
            full
            style={{ marginTop: spacing.md }}
          />
        </Card>
      )}

      <View style={styles.plansHeaderRow}>
        <View style={{ flex: 1, minWidth: 150 }}>
          <T bold size="md">Subscription Plans ({plans.length})</T>
          <T size="xs" color={colors.textMuted}>Tap Save after editing price, strike price, or days</T>
        </View>
        <Button
          title="+ New Plan"
          size="sm"
          variant="primary"
          icon="add-circle-outline"
          onPress={openCreatePlanModal}
          style={{ flexShrink: 0 }}
        />
      </View>

      {plans.map((p) => (
        <PlanEditorCard
          key={`${p.id}:${p.updatedAt ?? ''}:${p.priceInr}:${p.durationDays}:${p.maxMembers ?? 'u'}:${p.isActive}`}
          plan={p}
          busy={actionBusy}
          onSave={(updated) => void savePlan(updated)}
        />
      ))}
    </AdminShell>
  );
}

function PlanEditorCard({
  plan,
  busy,
  onSave,
}: {
  plan: SubscriptionPlan;
  busy: boolean;
  onSave: (next: SubscriptionPlan) => void;
}) {
  const [name, setName] = useState(plan.name);
  const [price, setPrice] = useState(String(plan.priceInr));
  const [origPrice, setOrigPrice] = useState(plan.originalPriceInr != null ? String(plan.originalPriceInr) : '');
  const [offerLabel, setOfferLabel] = useState(plan.offerLabel ?? '');
  const [days, setDays] = useState(String(plan.durationDays));
  const [maxMembersStr, setMaxMembersStr] = useState(plan.maxMembers != null ? String(plan.maxMembers) : '');
  const [active, setActive] = useState(plan.isActive);

  const pNum = Number(price) || plan.priceInr;
  const oNum = Number(origPrice) || 0;
  const discountPct = oNum > pNum ? Math.round(((oNum - pNum) / oNum) * 100) : 0;
  const parsedMax = maxMembersStr.trim() ? Math.max(1, Number(maxMembersStr) || 4) : null;

  return (
    <Card accent={active ? colors.primary : colors.borderStrong} style={styles.sectionCard}>
      <View style={styles.planHead}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={styles.wrapRow}>
            <T bold size="base">{plan.code}</T>
            <Badge label={active ? 'ACTIVE' : 'HIDDEN'} tone={active ? 'success' : 'neutral'} />
            <Badge label={parsedMax == null ? 'Unlimited Members' : `Max ${parsedMax} Members`} tone={parsedMax == null ? 'info' : 'warning'} />
            {discountPct > 0 && <Badge label={`${discountPct}% OFF`} tone="warning" />}
          </View>
          <T size="xs" color={colors.textMuted}>Updates sync live to Home &amp; Plans screen</T>
        </View>
        {busy ? (
          <ActivityIndicator size="small" color={colors.primary} />
        ) : (
          <Switch
            value={active}
            onValueChange={setActive}
            trackColor={{ false: colors.borderStrong, true: colors.primaryLight }}
            thumbColor={active ? colors.primary : '#F3F4F6'}
          />
        )}
      </View>

      <Input label="Plan Name" value={name} onChangeText={setName} />
      <View style={{ flexDirection: 'row', gap: spacing.sm }}>
        <View style={{ flex: 1 }}>
          <Input label="Offer Price (₹)" value={price} onChangeText={setPrice} keyboardType="numeric" />
        </View>
        <View style={{ flex: 1 }}>
          <Input
            label="Strike Price (₹)"
            value={origPrice}
            onChangeText={setOrigPrice}
            placeholder="Optional"
            keyboardType="numeric"
          />
        </View>
        <View style={{ flex: 1 }}>
          <Input label="Days" value={days} onChangeText={setDays} keyboardType="numeric" />
        </View>
      </View>
      <View style={{ flexDirection: 'row', gap: spacing.sm }}>
        <View style={{ flex: 1 }}>
          <Input
            label="Max Members (blank = Unlimited)"
            value={maxMembersStr}
            onChangeText={(v) => setMaxMembersStr(v.replace(/\D/g, ''))}
            placeholder="Unlimited"
            keyboardType="numeric"
          />
        </View>
        <View style={{ flex: 1 }}>
          <Input
            label="Offer Tag"
            value={offerLabel}
            onChangeText={setOfferLabel}
            placeholder="Best Value"
          />
        </View>
      </View>
      <Button
        title={`Save ${name.trim() || plan.name} · ₹${price || plan.priceInr}`}
        icon="checkmark-circle-outline"
        loading={busy}
        onPress={() =>
          onSave({
            ...plan,
            name: name.trim() || plan.name,
            priceInr: Math.max(1, Number(price) || plan.priceInr),
            originalPriceInr: origPrice.trim() ? Number(origPrice) : null,
            offerLabel: offerLabel.trim() || null,
            durationDays: Math.max(1, Number(days) || plan.durationDays),
            maxMembers: parsedMax,
            isActive: active,
          })
        }
        full
      />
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
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 9,
  },
  switchIconBox: {
    width: 32,
    height: 32,
    borderRadius: 9,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: spacing.sm,
  },
  divider: {
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  plansHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginBottom: spacing.sm,
    marginTop: spacing.xs,
  },
  planHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginBottom: spacing.xs,
  },
  wrapRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 5,
  },
});
