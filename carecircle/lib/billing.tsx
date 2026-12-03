import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Modal, StyleSheet, View } from 'react-native';

import { FeedbackPromptModal } from '../components/FeedbackPromptModal';
import { UpgradePlansModal } from '../components/UpgradePlansModal';
import { Button, T } from '../components/ui';
import { api } from './api';
import { useAuth } from './auth';
import { useFamily } from './family';
import { useLang } from './lang';
import { useRealtime } from './realtime';
import { setVoiceEntitlementAllowed } from './sounds';
import { colors, spacing } from './theme';
import type {
  BillingStatusResponse,
  FeatureKey,
  PaymentHistoryItem,
  SubscriptionPlan,
  UserEntitlement,
} from './types';

type BillingContextValue = {
  entitlement: UserEntitlement | null;
  plans: SubscriptionPlan[];
  paymentHistory: PaymentHistoryItem[];
  loading: boolean;
  refreshBilling: () => Promise<void>;
  canUseFeature: (feature: FeatureKey) => boolean;
  openPlansModal: (featureHint?: string | null) => void;
  requireFeatureOrPrompt: (feature: FeatureKey, hint?: string) => boolean;
};

const BillingContext = createContext<BillingContextValue | null>(null);

export function BillingProvider({ children }: { children: React.ReactNode }) {
  const { status, user, logout } = useAuth();
  const { familyId } = useFamily();
  const { t } = useLang();
  const { subscribe } = useRealtime();

  const [entitlement, setEntitlement] = useState<UserEntitlement | null>(null);
  const [plans, setPlans] = useState<SubscriptionPlan[]>([]);
  const [paymentHistory, setPaymentHistory] = useState<PaymentHistoryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [plansOpen, setPlansOpen] = useState(false);
  const [featureHint, setFeatureHint] = useState<string | null>(null);
  const [dismissedFeedbackUserId, setDismissedFeedbackUserId] = useState<number | null>(null);

  const activeEntitlement = status === 'authed' ? entitlement : null;
  const activePlans = useMemo(() => (status === 'authed' ? plans : []), [status, plans]);
  const activePaymentHistory = useMemo(
    () => (status === 'authed' ? paymentHistory : []),
    [status, paymentHistory]
  );

  const fetchBilling = useCallback(async () => {
    if (status !== 'authed') return;
    try {
      const q = familyId ? `?familyId=${familyId}` : '';
      const res = await api.get<BillingStatusResponse>(`/billing/status${q}`);
      setEntitlement(res.entitlement);
      setPlans(res.plans ?? []);
      setPaymentHistory(res.paymentHistory ?? []);
    } catch {
      // Non-fatal while offline/reconnecting
    }
  }, [status, familyId]);

  const refreshBilling = useCallback(async () => {
    if (status !== 'authed') return;
    setLoading(true);
    try {
      await fetchBilling();
    } finally {
      setLoading(false);
    }
  }, [status, fetchBilling]);

  useEffect(() => {
    if (status !== 'authed') return;
    let active = true;
    const q = familyId ? `?familyId=${familyId}` : '';
    void api
      .get<BillingStatusResponse>(`/billing/status${q}`)
      .then((res) => {
        if (!active) return;
        setEntitlement(res.entitlement);
        setPlans(res.plans ?? []);
        setPaymentHistory(res.paymentHistory ?? []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [status, familyId]);

  // Real-time refresh when payment verifies, admin edits plans/offers, or subscription expires
  useEffect(() => {
    return subscribe((evt) => {
      if ((evt.type === 'billing:updated' && (!familyId || evt.familyId === familyId)) || evt.type === 'plans:updated') {
        void fetchBilling();
      }
    });
  }, [subscribe, familyId, fetchBilling]);

  // Exact expiry timer: automatically locks features the moment plan/trial expires
  useEffect(() => {
    if (status !== 'authed' || !activeEntitlement?.planExpiresAt) return;
    if (activeEntitlement.planStatus !== 'PAID' && activeEntitlement.planStatus !== 'TRIAL') return;
    const msLeft = new Date(activeEntitlement.planExpiresAt).getTime() - Date.now();
    // Cap setTimeout cleanly to 24h chunks for 1-year plans (Node/JS 32-bit timer max ~24.8 days)
    const waitMs = msLeft <= 0 ? 50 : Math.min(msLeft + 1500, 24 * 3600_000);
    const timer = setTimeout(() => {
      void fetchBilling();
    }, waitMs);
    return () => clearTimeout(timer);
  }, [status, activeEntitlement?.planExpiresAt, activeEntitlement?.planStatus, fetchBilling]);

  // Sync voice reminder entitlement gate directly into audio engine
  useEffect(() => {
    if (!activeEntitlement) {
      setVoiceEntitlementAllowed(true);
      return;
    }
    setVoiceEntitlementAllowed(Boolean(activeEntitlement.features.voiceReminders));
  }, [activeEntitlement]);

  const canUseFeature = useCallback(
    (feature: FeatureKey): boolean => {
      if (user?.role === 'admin') return true;
      if (!activeEntitlement) return true;
      return Boolean(activeEntitlement.features[feature]);
    },
    [activeEntitlement, user?.role]
  );

  const openPlansModal = useCallback(
    (hint?: string | null) => {
      setFeatureHint(hint ?? null);
      setPlansOpen(true);
      void fetchBilling();
    },
    [fetchBilling]
  );

  const requireFeatureOrPrompt = useCallback(
    (feature: FeatureKey, hint?: string): boolean => {
      if (canUseFeature(feature)) return true;
      openPlansModal(hint ?? t('plans.lockedGeneric'));
      return false;
    },
    [canUseFeature, openPlansModal, t]
  );

  const showFeedback =
    status === 'authed' &&
    Boolean(activeEntitlement?.shouldAskFeedback) &&
    dismissedFeedbackUserId !== (user?.id ?? null) &&
    user?.role !== 'admin';

  // Invited/linked members (non-buyer/organizer) on an expired family plan are locked out cleanly with Upgrade + Logout options
  const showExpiredMemberLock =
    status === 'authed' &&
    user?.role !== 'admin' &&
    !plansOpen &&
    activeEntitlement?.planStatus === 'EXPIRED' &&
    activeEntitlement?.familyId != null &&
    activeEntitlement?.isFamilyBuyerOrAdmin === false;

  const value = useMemo<BillingContextValue>(
    () => ({
      entitlement: activeEntitlement,
      plans: activePlans,
      paymentHistory: activePaymentHistory,
      loading,
      refreshBilling,
      canUseFeature,
      openPlansModal,
      requireFeatureOrPrompt,
    }),
    [
      activeEntitlement,
      activePlans,
      activePaymentHistory,
      loading,
      refreshBilling,
      canUseFeature,
      openPlansModal,
      requireFeatureOrPrompt,
    ]
  );

  return (
    <BillingContext.Provider value={value}>
      {children}

      {status === 'authed' && plansOpen && (
        <UpgradePlansModal
          visible={plansOpen}
          onClose={() => setPlansOpen(false)}
          entitlement={activeEntitlement}
          plans={activePlans}
          featureHint={featureHint}
          refreshing={loading}
          onRefresh={() => void refreshBilling()}
          onEntitlementUpdated={(next) => {
            setEntitlement(next);
            void fetchBilling();
          }}
        />
      )}

      {showFeedback && !showExpiredMemberLock && (
        <FeedbackPromptModal
          visible={showFeedback}
          familyId={activeEntitlement?.familyId ?? familyId ?? null}
          onDone={(updated) => {
            setDismissedFeedbackUserId(user?.id ?? null);
            if (updated) setEntitlement(updated);
            void fetchBilling();
          }}
        />
      )}

      {showExpiredMemberLock && (
        <Modal visible transparent={false} animationType="fade">
          <View style={lockStyles.wrap}>
            <View style={lockStyles.card}>
              <View style={lockStyles.iconCircle}>
                <Ionicons name="lock-closed" size={32} color={colors.danger} />
              </View>
              <T size="xl" bold align="center" color={colors.dangerDark}>
                Your Plan Expired · Upgrade
              </T>
              <T size="sm" color={colors.textSecondary} align="center" style={{ marginTop: spacing.xs, marginBottom: spacing.md }}>
                Shared access under {activeEntitlement?.familyName ?? 'your family'} ({activeEntitlement?.planName ?? 'Expired'}) has ended. All linked member accounts are locked until your family organizer{activeEntitlement?.familyBuyerName ? ` (${activeEntitlement.familyBuyerName})` : ''} or a member upgrades the plan.
              </T>
              <View style={lockStyles.infoBox}>
                <T size="xs" bold color={colors.primaryDark}>1 Person Buys · Whole Family Unlocks:</T>
                <T size="xs" color={colors.textMuted}>• ₹340 / 1 Month — 4 Members Linked</T>
                <T size="xs" color={colors.textMuted}>• ₹650 / 1 Month — 8 Members Linked</T>
                <T size="xs" color={colors.textMuted}>• ₹1500 / 5 Months — Unlimited Members</T>
                <T size="xs" color={colors.textMuted}>• ₹2500 / 1 Year — Unlimited Members</T>
              </View>
              <View style={{ width: '100%', gap: spacing.sm }}>
                <Button
                  title="Upgrade Plan & Unlock All"
                  icon="diamond-outline"
                  onPress={() =>
                    openPlansModal('Your shared family plan expired. Choose a plan to unlock all linked family members.')
                  }
                  full
                />
                <Button
                  title="Sign Out"
                  variant="outline"
                  icon="log-out-outline"
                  onPress={() => void logout().then(() => router.replace('/login'))}
                  full
                />
              </View>
            </View>
          </View>
        </Modal>
      )}
    </BillingContext.Provider>
  );
}

const lockStyles = StyleSheet.create({
  wrap: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.92)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.lg,
  },
  card: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: colors.card,
    borderRadius: 24,
    padding: spacing.xl,
    alignItems: 'center',
  },
  iconCircle: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: colors.dangerLight,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.md,
  },
  infoBox: {
    width: '100%',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 14,
    padding: spacing.md,
    gap: 3,
    marginBottom: spacing.lg,
  },
});

export function useBilling(): BillingContextValue {
  const ctx = useContext(BillingContext);
  if (!ctx) throw new Error('useBilling must be used inside BillingProvider');
  return ctx;
}
