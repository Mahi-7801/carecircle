import { Ionicons } from '@expo/vector-icons';
import React, { useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { RazorpayCheckoutModal, type RazorpayOrderPayload } from './RazorpayCheckoutModal';
import { Badge, Banner, Button, T } from './ui';
import { api, errorMessage } from '../lib/api';
import { formatDate } from '../lib/format';
import { useLang } from '../lib/lang';
import { playSound } from '../lib/sounds';
import { colors, MODAL_MAX_WIDTH, shadowStrong, spacing } from '../lib/theme';
import type { SubscriptionPlan, UserEntitlement } from '../lib/types';

export function UpgradePlansModal({
  visible,
  onClose,
  entitlement,
  plans,
  featureHint,
  refreshing = false,
  onRefresh,
  onEntitlementUpdated,
}: {
  visible: boolean;
  onClose: () => void;
  entitlement: UserEntitlement | null;
  plans: SubscriptionPlan[];
  featureHint?: string | null;
  refreshing?: boolean;
  onRefresh?: () => void;
  onEntitlementUpdated: (next: UserEntitlement) => void;
}) {
  const { t } = useLang();
  const insets = useSafeAreaInsets();
  const { height: winHeight } = useWindowDimensions();
  const [busyPlanId, setBusyPlanId] = useState<number | null>(null);
  const [order, setOrder] = useState<RazorpayOrderPayload | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const startRazorpay = async (plan: SubscriptionPlan) => {
    if (busyPlanId) return;
    setBusyPlanId(plan.id);
    setErr(null);
    setToast(null);
    try {
      const created = await api.post<RazorpayOrderPayload>('/billing/razorpay/order', {
        planId: plan.id,
        familyId: entitlement?.familyId ?? null,
      });
      setOrder(created);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusyPlanId(null);
    }
  };

  const offerBanner = entitlement?.offerBannerText?.trim();
  const isPaid = entitlement?.planStatus === 'PAID';
  const isTrial = entitlement?.planStatus === 'TRIAL';
  const sheetHeight = Math.min(Math.max(460, winHeight - Math.max(insets.top, 20) - Math.max(insets.bottom, 20) - 24), 760);

  return (
    <>
      <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
        <View
          style={[
            styles.backdrop,
            {
              paddingTop: Math.max(insets.top, spacing.md),
              paddingBottom: Math.max(insets.bottom, spacing.md),
            },
          ]}
        >
          <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />

          <View style={[styles.sheetBox, { maxHeight: sheetHeight }]}>
            {/* Pinned Top Header */}
            <View style={styles.headerRow}>
              <View style={styles.headerIcon}>
                <Ionicons name="diamond" size={18} color={colors.primary} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <T size="lg" bold numberOfLines={1}>
                  {t('plans.title')}
                </T>
                <T size="xs" color={colors.textMuted} numberOfLines={1}>
                  {plans.length} {plans.length === 1 ? 'plan' : 'plans'} available
                </T>
              </View>
              {onRefresh && (
                <Pressable
                  onPress={onRefresh}
                  disabled={refreshing}
                  hitSlop={8}
                  style={({ pressed }) => [styles.iconActionBtn, pressed && { opacity: 0.75 }]}
                  accessibilityLabel="Reload plans"
                >
                  {refreshing ? (
                    <ActivityIndicator size="small" color={colors.primary} />
                  ) : (
                    <Ionicons name="refresh" size={18} color={colors.primary} />
                  )}
                </Pressable>
              )}
              <Pressable onPress={onClose} hitSlop={8} style={styles.closeBtn} accessibilityLabel={t('common.close')}>
                <Ionicons name="close" size={20} color={colors.textMuted} />
              </Pressable>
            </View>

            {/* Single Smooth ScrollView for All Plans */}
            <ScrollView
              style={styles.scrollView}
              contentContainerStyle={styles.scrollContent}
              showsVerticalScrollIndicator
              nestedScrollEnabled
              keyboardShouldPersistTaps="handled"
              refreshControl={
                onRefresh ? (
                  <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />
                ) : undefined
              }
            >
              {featureHint ? (
                <View style={styles.lockHintBox}>
                  <Ionicons name="lock-closed" size={18} color={colors.warningDark} />
                  <T size="xs" bold color={colors.warningDark} style={{ flex: 1, minWidth: 0 }}>
                    {featureHint}
                  </T>
                </View>
              ) : null}

              {offerBanner ? (
                <View style={styles.offerBanner}>
                  <Ionicons name="pricetag" size={16} color={colors.white} />
                  <T size="xs" bold color={colors.white} style={{ flex: 1, minWidth: 0 }}>
                    {offerBanner}
                  </T>
                </View>
              ) : null}

              {entitlement && (
                <View style={styles.statusBox}>
                  <View style={styles.statusTopRow}>
                    <T bold size="sm" style={{ flex: 1, minWidth: 0 }} numberOfLines={1}>
                      {entitlement.planName}
                    </T>
                    <Badge
                      label={isPaid ? t('plans.active') : isTrial ? t('plans.trial') : t('plans.expired')}
                      tone={isPaid ? 'success' : isTrial ? 'primary' : 'danger'}
                    />
                  </View>
                  {entitlement.planStartedAt && entitlement.planExpiresAt && (
                    <T size="xs" color={colors.textMuted} style={{ marginTop: 4 }}>
                      {t('plans.datesSummary', {
                        start: formatDate(entitlement.planStartedAt),
                        end: formatDate(entitlement.planExpiresAt),
                      })}
                    </T>
                  )}
                </View>
              )}

              {toast && <Banner message={toast} tone="success" onDismiss={() => setToast(null)} />}
              {err && <Banner message={err} tone="danger" onDismiss={() => setErr(null)} />}

              {/* Trial vs Shared Family Highlight */}
              <View style={styles.shareRuleBanner}>
                <Ionicons name="people-circle" size={20} color={colors.primaryDark} />
                <T size="xs" bold color={colors.primaryDark} style={{ flex: 1, minWidth: 0 }}>
                  {isTrial
                    ? `${entitlement?.trialDays ?? 7}-Day Free Trial Active: Up to ${entitlement?.trialMaxMembers ?? 2} linked family members can use ALL features free! Upgrade anytime to link 4, 8, or Unlimited members.`
                    : '1 Person Buys · Whole Family Uses Free! Invite linked members inside your plan limit; all linked accounts unlock together and lock together on expiry.'}
                </T>
              </View>

              {/* Subscription Plan Cards — Shown Directly Near Top */}
              <View style={styles.sectionHead}>
                <T size="sm" bold color={colors.text}>
                  Choose a Plan ({plans.length})
                </T>
                <T size="xs" color={colors.textMuted}>
                  Scroll to view all plans
                </T>
              </View>

              {plans.length === 0 ? (
                <View style={styles.emptyBox}>
                  <T size="sm" color={colors.textMuted} align="center">
                    No active plans found. Pull down or tap Reload to refresh.
                  </T>
                  {onRefresh && (
                    <Button
                      title="Reload Plans"
                      size="sm"
                      variant="secondary"
                      icon="refresh-outline"
                      loading={refreshing}
                      onPress={onRefresh}
                      style={{ marginTop: spacing.sm }}
                    />
                  )}
                </View>
              ) : (
                plans.map((p) => {
                  const hasStrike = p.originalPriceInr != null && p.originalPriceInr > p.priceInr;
                  const isUnlimited = p.maxMembers == null;
                  const memberLimit = p.maxMembers ?? 4;
                  const freeInvitedCount = Math.max(1, memberLimit - 1);
                  const priceNum = Number(p.priceInr).toFixed(0);
                  const shareBenefit = isUnlimited
                    ? `1 buyer pays ₹${priceNum} · Add Unlimited linked family members free for ${p.durationDays} days`
                    : `1 buyer pays ₹${priceNum} · Share free with up to ${freeInvitedCount} more members (${memberLimit} linked) for ${p.durationDays} days`;
                  const expiryBenefit = `After ${p.durationDays} days, all linked accounts lock until upgraded`;
                  return (
                    <View
                      key={p.id}
                      style={[
                        styles.planCard,
                        isUnlimited && styles.planCardUnlimited,
                      ]}
                    >
                      <View style={styles.planTopRow}>
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <View style={styles.planTitleWrap}>
                            <T bold size="md" style={{ flexShrink: 1 }}>
                              {p.name}
                            </T>
                            {p.offerLabel ? <Badge label={p.offerLabel} tone="success" /> : null}
                            <Badge
                              label={
                                isUnlimited
                                  ? t('plans.unlimitedMembers')
                                  : t('plans.maxMembersTag', { n: memberLimit })
                              }
                              tone={isUnlimited ? 'info' : 'warning'}
                            />
                          </View>
                          {p.description ? (
                            <T size="xs" color={colors.textMuted} style={{ marginTop: 4 }}>
                              {p.description}
                            </T>
                          ) : null}
                        </View>
                        <View style={styles.priceBox}>
                          {hasStrike && (
                            <T size="xs" color={colors.textMuted} style={styles.strikePrice}>
                              ₹{Number(p.originalPriceInr).toFixed(0)}
                            </T>
                          )}
                          <T size="xl" bold color={colors.primaryDark}>
                            ₹{priceNum}
                          </T>
                          <T size="xs" color={colors.textMuted}>
                            {p.durationDays} {t('plans.days')}
                          </T>
                        </View>
                      </View>

                      <View style={styles.benefitBox}>
                        <View style={styles.benefitLine}>
                          <Ionicons name="people" size={14} color={colors.primary} />
                          <T size="xs" bold color={colors.text} style={{ flex: 1, minWidth: 0 }}>
                            {shareBenefit}
                          </T>
                        </View>
                        <View style={styles.benefitLine}>
                          <Ionicons name="checkmark-done-circle" size={14} color={colors.successDark} />
                          <T size="xs" color={colors.textSecondary} style={{ flex: 1, minWidth: 0 }}>
                            Voice alerts, Languages, PDF reports, Chat media &amp; Video calls included
                          </T>
                        </View>
                        <View style={styles.benefitLine}>
                          <Ionicons name="time-outline" size={14} color={colors.warningDark} />
                          <T size="xs" color={colors.textMuted} style={{ flex: 1, minWidth: 0 }}>
                            {expiryBenefit}
                          </T>
                        </View>
                      </View>

                      <Pressable
                        onPress={() => void startRazorpay(p)}
                        disabled={busyPlanId !== null}
                        style={({ pressed }) => [styles.payBtn, pressed && { opacity: 0.86 }]}
                      >
                        <Ionicons name="card-outline" size={16} color={colors.white} />
                        <T size="sm" bold color={colors.white} numberOfLines={1}>
                          {busyPlanId === p.id
                            ? t('common.loading')
                            : `${t('plans.payRazorpay')} · ₹${priceNum}`}
                        </T>
                      </Pressable>
                    </View>
                  );
                })
              )}

              {/* Included Features Summary Below Plan Cards */}
              <View style={styles.featuresCard}>
                <T size="xs" bold color={colors.primaryDark} style={{ marginBottom: 6 }}>
                  {t('plans.includesTitle')}
                </T>
                {[
                  t('plans.incVoice'),
                  t('plans.incLang'),
                  t('plans.incPdf'),
                  t('plans.incBg'),
                  t('plans.incChat'),
                ].map((line, i) => (
                  <View key={i} style={styles.featureLine}>
                    <Ionicons name="checkmark-circle" size={15} color={colors.success} />
                    <T size="xs" color={colors.textSecondary} style={{ flex: 1, minWidth: 0 }}>
                      {line}
                    </T>
                  </View>
                ))}
              </View>
            </ScrollView>

            {/* Pinned Bottom Close Footer */}
            <View style={styles.footerRow}>
              <Button title={t('common.close')} variant="outline" onPress={onClose} full />
            </View>
          </View>
        </View>
      </Modal>

      {order && (
        <RazorpayCheckoutModal
          order={order}
          onClose={() => setOrder(null)}
          onError={(m) => setErr(m)}
          onVerified={(nextEnt) => {
            setOrder(null);
            void playSound('confirm');
            setToast(t('plans.unlockedSuccess'));
            onEntitlementUpdated(nextEnt);
          }}
        />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: colors.overlay,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
  },
  sheetBox: {
    width: '100%',
    maxWidth: MODAL_MAX_WIDTH,
    flexShrink: 1,
    backgroundColor: colors.card,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
    ...shadowStrong,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    backgroundColor: colors.card,
    flexShrink: 0,
  },
  headerIcon: {
    width: 34,
    height: 34,
    borderRadius: 11,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  iconActionBtn: {
    width: 34,
    height: 34,
    borderRadius: 12,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  scrollView: {
    flexGrow: 0,
    flexShrink: 1,
  },
  scrollContent: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.md,
  },
  footerRow: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.card,
    flexShrink: 0,
  },
  sectionHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    marginBottom: spacing.sm,
  },
  emptyBox: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.lg,
    alignItems: 'center',
    marginBottom: spacing.md,
  },
  lockHintBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.warningLight,
    borderWidth: 1,
    borderColor: '#FDE68A',
    borderRadius: 12,
    padding: spacing.sm,
    marginBottom: spacing.sm,
  },
  offerBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#059669',
    borderRadius: 12,
    paddingHorizontal: spacing.md,
    paddingVertical: 9,
    marginBottom: spacing.sm,
  },
  statusBox: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 14,
    padding: spacing.md,
    marginBottom: spacing.sm,
  },
  statusTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  featuresCard: {
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    borderRadius: 14,
    padding: spacing.md,
    marginTop: spacing.xs,
    gap: 4,
  },
  featureLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  planCard: {
    backgroundColor: colors.card,
    borderWidth: 1.5,
    borderColor: colors.primaryBorder,
    borderRadius: 16,
    padding: spacing.md,
    marginBottom: spacing.sm,
  },
  planCardUnlimited: {
    borderColor: colors.primary,
    backgroundColor: '#FAF5FF',
  },
  planTopRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
  },
  planTitleWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  priceBox: {
    alignItems: 'flex-end',
    flexShrink: 0,
  },
  strikePrice: {
    textDecorationLine: 'line-through',
  },
  shareRuleBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    borderRadius: 12,
    padding: spacing.sm,
    marginBottom: spacing.sm,
  },
  benefitBox: {
    backgroundColor: colors.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.sm,
    marginTop: spacing.sm,
    gap: 5,
  },
  benefitLine: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
  },
  payBtn: {
    marginTop: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: colors.primary,
    borderRadius: 12,
    paddingVertical: 11,
    paddingHorizontal: spacing.md,
  },
});
