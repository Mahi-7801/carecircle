import { router, useFocusEffect } from 'expo-router';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';

import { Banner, Button, Input, ModalSheet, T } from '../components/ui';
import { api, errorMessage } from './api';
import { useAuth } from './auth';
import { useRealtime } from './realtime';
import { downloadDailyReportPdf } from './reportPdf';
import { colors, spacing } from './theme';
import type {
  AdminFamilyGroup,
  AdminFeedbackItem,
  AdminGatewayStatus,
  AdminOverviewCharts,
  AdminOverviewStats,
  AdminPaymentOrderItem,
  AdminUserItem,
  AppBillingConfig,
  DailyReport,
  SubscriptionPlan,
} from './types';

export interface AdminReportsData {
  payments: {
    id: number;
    familyId: number;
    familyName: string;
    planCode: string;
    planName: string;
    amountInr: number;
    durationDays: number;
    status: string;
    startsAt: string | null;
    expiresAt: string | null;
    razorpayPaymentId: string | null;
    notes?: string | null;
    paidByName: string;
    paidByEmail?: string | null;
    createdAt: string | null;
  }[];
  orders: AdminPaymentOrderItem[];
  families: {
    id: number;
    name: string;
    timezone: string;
    memberCount: number;
    medicineCount: number;
    openAlerts: number;
    createdAt?: string | null;
  }[];
}

export interface PlanTargetInfo {
  familyId: number;
  familyName: string;
  ownerName: string;
  ownerEmail: string;
}

type AdminDataContextValue = {
  stats: AdminOverviewStats | null;
  charts: AdminOverviewCharts | null;
  config: AppBillingConfig | null;
  setConfig: React.Dispatch<React.SetStateAction<AppBillingConfig | null>>;
  plans: SubscriptionPlan[];
  users: AdminUserItem[];
  familyGroups: AdminFamilyGroup[];
  totalUsersCount: number;
  totalFamiliesCount: number;
  feedback: AdminFeedbackItem[];
  reports: AdminReportsData | null;
  gateway: AdminGatewayStatus | null;
  loading: boolean;
  refreshing: boolean;
  actionBusy: boolean;
  pdfBusyId: number | null;
  toast: string | null;
  err: string | null;
  clearNotices: () => void;
  refresh: (silent?: boolean) => Promise<void>;
  searchUsers: (q: string, filter: string) => Promise<void>;
  toggleUserById: (userId: number, fullName: string, currentStatus: string) => Promise<void>;
  grantOrExpireFamily: (
    familyId: number,
    payload: { action: 'GRANT' | 'EXPIRE'; planId?: number; durationDays?: number; planName?: string }
  ) => Promise<void>;
  saveConfig: () => Promise<void>;
  savePlan: (plan: SubscriptionPlan) => Promise<void>;
  createPlan: (input: {
    name: string;
    priceInr: number;
    originalPriceInr: number | null;
    durationDays: number;
    offerLabel: string | null;
    maxMembers: number | null;
  }) => Promise<boolean>;
  saveGateway: (input: {
    keyId?: string;
    keySecret?: string;
    webhookSecret?: string;
    clearOverrides?: boolean;
  }) => Promise<boolean>;
  updateFeedbackItem: (item: AdminFeedbackItem, nextStatus?: AdminFeedbackItem['status']) => Promise<void>;
  inspectFamilyDay: (familyId: number, familyName: string) => Promise<void>;
  exportFamilyPdf: (familyId: number, familyName: string, date?: string) => Promise<void>;
  openPlanModal: (target: PlanTargetInfo) => void;
  openCreatePlanModal: () => void;
};

const AdminDataContext = createContext<AdminDataContextValue | null>(null);

export function AdminDataProvider({ children }: { children: React.ReactNode }) {
  const { user, status } = useAuth();
  const { subscribe } = useRealtime();

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [pdfBusyId, setPdfBusyId] = useState<number | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const [stats, setStats] = useState<AdminOverviewStats | null>(null);
  const [charts, setCharts] = useState<AdminOverviewCharts | null>(null);
  const [config, setConfig] = useState<AppBillingConfig | null>(null);
  const [plans, setPlans] = useState<SubscriptionPlan[]>([]);
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [familyGroups, setFamilyGroups] = useState<AdminFamilyGroup[]>([]);
  const [totalUsersCount, setTotalUsersCount] = useState(0);
  const [totalFamiliesCount, setTotalFamiliesCount] = useState(0);
  const [feedback, setFeedback] = useState<AdminFeedbackItem[]>([]);
  const [reports, setReports] = useState<AdminReportsData | null>(null);
  const [gateway, setGateway] = useState<AdminGatewayStatus | null>(null);

  // Shared modals across all Admin tabs
  const [planTarget, setPlanTarget] = useState<PlanTargetInfo | null>(null);
  const [customDays, setCustomDays] = useState('30');
  const [inspectFamily, setInspectFamily] = useState<{
    familyId: number;
    name: string;
    report: DailyReport;
  } | null>(null);
  const [createPlanOpen, setCreatePlanOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newPrice, setNewPrice] = useState('');
  const [newOrigPrice, setNewOrigPrice] = useState('');
  const [newDays, setNewDays] = useState('180');
  const [newOffer, setNewOffer] = useState('');
  const [newMaxMembers, setNewMaxMembers] = useState('');

  const fetchAll = useCallback(async () => {
    if (status !== 'authed' || user?.role !== 'admin') return;
    try {
      const [ov, usr, fb, rep] = await Promise.all([
        api.get<{
          stats: AdminOverviewStats;
          charts?: AdminOverviewCharts;
          config: AppBillingConfig;
          plans: SubscriptionPlan[];
          gateway?: AdminGatewayStatus;
        }>('/admin/overview'),
        api.get<{
          items: AdminUserItem[];
          familyGroups?: AdminFamilyGroup[];
          totalUsersCount?: number;
          totalFamiliesCount?: number;
        }>('/admin/users?limit=100'),
        api.get<{ items: AdminFeedbackItem[] }>('/admin/feedback'),
        api.get<AdminReportsData>('/admin/reports'),
      ]);
      setStats(ov.stats);
      setCharts(ov.charts ?? null);
      setConfig(ov.config);
      setPlans(ov.plans ?? []);
      setGateway(ov.gateway ?? null);
      setUsers(usr.items ?? []);
      setFamilyGroups(usr.familyGroups ?? []);
      setTotalUsersCount(usr.totalUsersCount ?? ov.stats?.totalUsers ?? (usr.items ?? []).length);
      setTotalFamiliesCount(usr.totalFamiliesCount ?? ov.stats?.totalFamilies ?? (usr.familyGroups ?? []).length);
      setFeedback(fb.items ?? []);
      setReports({
        payments: rep.payments ?? [],
        orders: rep.orders ?? [],
        families: rep.families ?? [],
      });
      setErr(null);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [status, user?.role]);

  const refresh = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true);
      await fetchAll();
    },
    [fetchAll]
  );

  const searchUsers = useCallback(
    async (qStr: string, filterStr: string) => {
      if (status !== 'authed' || user?.role !== 'admin') return;
      try {
        const params = new URLSearchParams({ limit: '100' });
        if (qStr.trim()) params.set('q', qStr.trim());
        if (filterStr && filterStr !== 'ALL') params.set('filter', filterStr);
        const usr = await api.get<{
          items: AdminUserItem[];
          familyGroups?: AdminFamilyGroup[];
          totalUsersCount?: number;
          totalFamiliesCount?: number;
        }>(`/admin/users?${params.toString()}`);
        setUsers(usr.items ?? []);
        setFamilyGroups(usr.familyGroups ?? []);
        if (typeof usr.totalUsersCount === 'number') setTotalUsersCount(usr.totalUsersCount);
        if (typeof usr.totalFamiliesCount === 'number') setTotalFamiliesCount(usr.totalFamiliesCount);
      } catch (e) {
        setErr(errorMessage(e));
      }
    },
    [status, user?.role]
  );

  useEffect(() => {
    if (status === 'guest') {
      router.replace('/login');
      return;
    }
    if (status === 'authed' && user && user.role !== 'admin') {
      router.replace('/(tabs)/home');
    }
  }, [status, user]);

  useFocusEffect(
    useCallback(() => {
      void fetchAll();
    }, [fetchAll])
  );

  // Real-time refresh whenever payments complete or plans update
  useEffect(() => {
    return subscribe((evt) => {
      if (evt.type === 'billing:updated' || evt.type === 'plans:updated') {
        void fetchAll();
      }
    });
  }, [fetchAll, subscribe]);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    setErr(null);
  }, []);

  const clearNotices = useCallback(() => {
    setToast(null);
    setErr(null);
  }, []);

  const toggleUserById = useCallback(
    async (userId: number, fullName: string, currentStatus: string) => {
      const next = currentStatus === 'active' ? 'suspended' : 'active';
      setActionBusy(true);
      try {
        await api.patch(`/admin/users/${userId}/status`, { status: next });
        notify(`${fullName} is now ${next}.`);
        await fetchAll();
      } catch (e) {
        setErr(errorMessage(e));
      } finally {
        setActionBusy(false);
      }
    },
    [fetchAll, notify]
  );

  const grantOrExpireFamily = useCallback(
    async (
      familyId: number,
      payload: { action: 'GRANT' | 'EXPIRE'; planId?: number; durationDays?: number; planName?: string }
    ) => {
      setActionBusy(true);
      try {
        await api.post(`/admin/families/${familyId}/subscription`, payload);
        notify(payload.action === 'EXPIRE' ? 'Family plan locked immediately.' : 'Family plan unlocked for all members!');
        setPlanTarget(null);
        await fetchAll();
      } catch (e) {
        setErr(errorMessage(e));
      } finally {
        setActionBusy(false);
      }
    },
    [fetchAll, notify]
  );

  const saveConfig = useCallback(async () => {
    if (!config || actionBusy) return;
    setActionBusy(true);
    try {
      const res = await api.patch<{ config: AppBillingConfig }>('/admin/config', config);
      setConfig(res.config);
      notify('Offer banner, trial days & feature locks saved and live!');
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setActionBusy(false);
    }
  }, [actionBusy, config, notify]);

  const savePlan = useCallback(
    async (plan: SubscriptionPlan) => {
      setActionBusy(true);
      try {
        const res = await api.patch<{ plans: SubscriptionPlan[] }>(`/admin/plans/${plan.id}`, {
          name: plan.name,
          description: plan.description,
          durationDays: plan.durationDays,
          priceInr: plan.priceInr,
          originalPriceInr: plan.originalPriceInr,
          offerLabel: plan.offerLabel,
          maxMembers: plan.maxMembers,
          isActive: plan.isActive,
        });
        setPlans(res.plans ?? []);
        notify(`Saved ${plan.name} (₹${plan.priceInr}) — live on user screens!`);
      } catch (e) {
        setErr(errorMessage(e));
      } finally {
        setActionBusy(false);
      }
    },
    [notify]
  );

  const createPlan = useCallback(
    async (input: {
      name: string;
      priceInr: number;
      originalPriceInr: number | null;
      durationDays: number;
      offerLabel: string | null;
      maxMembers: number | null;
    }): Promise<boolean> => {
      setActionBusy(true);
      try {
        const res = await api.post<{ plans: SubscriptionPlan[] }>('/admin/plans', {
          name: input.name,
          priceInr: input.priceInr,
          originalPriceInr: input.originalPriceInr,
          durationDays: input.durationDays,
          offerLabel: input.offerLabel,
          maxMembers: input.maxMembers,
          isActive: true,
        });
        setPlans(res.plans ?? []);
        notify(`Created plan "${input.name}"!`);
        return true;
      } catch (e) {
        setErr(errorMessage(e));
        return false;
      } finally {
        setActionBusy(false);
      }
    },
    [notify]
  );

  const saveGateway = useCallback(
    async (input: {
      keyId?: string;
      keySecret?: string;
      webhookSecret?: string;
      clearOverrides?: boolean;
    }): Promise<boolean> => {
      setActionBusy(true);
      try {
        const res = await api.patch<{ gateway: AdminGatewayStatus }>('/admin/gateway', input);
        setGateway(res.gateway);
        notify(
          input.clearOverrides
            ? 'Reverted to backend/.env Razorpay configuration.'
            : res.gateway.configured
              ? `Razorpay ${res.gateway.mode} gateway saved and active in real time!`
              : 'Razorpay gateway updated.'
        );
        return true;
      } catch (e) {
        setErr(errorMessage(e));
        return false;
      } finally {
        setActionBusy(false);
      }
    },
    [notify]
  );

  const updateFeedbackItem = useCallback(
    async (item: AdminFeedbackItem, nextStatus?: AdminFeedbackItem['status']) => {
      setActionBusy(true);
      try {
        await api.patch(`/admin/feedback/${item.id}`, {
          status: nextStatus ?? item.status,
          adminNote: item.adminNote ?? null,
        });
        notify(`Feedback marked ${nextStatus ?? item.status}.`);
        await fetchAll();
      } catch (e) {
        setErr(errorMessage(e));
      } finally {
        setActionBusy(false);
      }
    },
    [fetchAll, notify]
  );

  const inspectFamilyDay = useCallback(async (familyId: number, familyName: string) => {
    setActionBusy(true);
    try {
      const rep = await api.get<DailyReport & { familyName?: string }>(`/admin/families/${familyId}/daily-report`);
      setInspectFamily({ familyId, name: familyName, report: rep });
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setActionBusy(false);
    }
  }, []);

  const exportFamilyPdf = useCallback(
    async (familyId: number, familyName: string, date?: string) => {
      if (pdfBusyId) return;
      setPdfBusyId(familyId);
      try {
        await downloadDailyReportPdf(familyId, date ?? new Date().toISOString().slice(0, 10), familyName);
        notify(`Saved PDF care report for ${familyName}.`);
      } catch (e) {
        setErr(errorMessage(e));
      } finally {
        setPdfBusyId(null);
      }
    },
    [notify, pdfBusyId]
  );

  const openPlanModal = useCallback((target: PlanTargetInfo) => {
    setCustomDays('30');
    setPlanTarget(target);
  }, []);

  const openCreatePlanModal = useCallback(() => {
    setCreatePlanOpen(true);
  }, []);

  const handleCreatePlanSubmit = async () => {
    if (!newName.trim() || !newPrice.trim() || actionBusy) {
      setErr('Please enter plan name and price.');
      return;
    }
    const ok = await createPlan({
      name: newName.trim(),
      priceInr: Math.max(1, Number(newPrice) || 1),
      originalPriceInr: newOrigPrice.trim() ? Number(newOrigPrice) : null,
      durationDays: Math.max(1, Number(newDays) || 30),
      offerLabel: newOffer.trim() || null,
      maxMembers: newMaxMembers.trim() ? Math.max(1, Number(newMaxMembers) || 4) : null,
    });
    if (ok) {
      setCreatePlanOpen(false);
      setNewName('');
      setNewPrice('');
      setNewOrigPrice('');
      setNewDays('180');
      setNewOffer('');
      setNewMaxMembers('');
    }
  };

  const value = useMemo<AdminDataContextValue>(
    () => ({
      stats,
      charts,
      config,
      setConfig,
      plans,
      users,
      familyGroups,
      totalUsersCount,
      totalFamiliesCount,
      feedback,
      reports,
      gateway,
      loading,
      refreshing,
      actionBusy,
      pdfBusyId,
      toast,
      err,
      clearNotices,
      refresh,
      searchUsers,
      toggleUserById,
      grantOrExpireFamily,
      saveConfig,
      savePlan,
      createPlan,
      saveGateway,
      updateFeedbackItem,
      inspectFamilyDay,
      exportFamilyPdf,
      openPlanModal,
      openCreatePlanModal,
    }),
    [
      stats,
      charts,
      config,
      plans,
      users,
      familyGroups,
      totalUsersCount,
      totalFamiliesCount,
      feedback,
      reports,
      gateway,
      loading,
      refreshing,
      actionBusy,
      pdfBusyId,
      toast,
      err,
      clearNotices,
      refresh,
      searchUsers,
      toggleUserById,
      grantOrExpireFamily,
      saveConfig,
      savePlan,
      createPlan,
      saveGateway,
      updateFeedbackItem,
      inspectFamilyDay,
      exportFamilyPdf,
      openPlanModal,
      openCreatePlanModal,
    ]
  );

  return (
    <AdminDataContext.Provider value={value}>
      {children}

      {/* Shared Manage Family Plan Modal */}
      <ModalSheet
        visible={Boolean(planTarget)}
        onClose={() => setPlanTarget(null)}
        title={`Manage Plan · ${planTarget?.familyName ?? ''}`}
      >
        {planTarget && (
          <View style={{ paddingBottom: spacing.sm }}>
            <T size="sm" color={colors.textMuted} style={{ marginBottom: spacing.md }}>
              {planTarget.ownerName} ({planTarget.ownerEmail})
            </T>
            <View style={{ gap: spacing.xs, marginBottom: spacing.md }}>
              {plans.map((p) => (
                <Button
                  key={p.id}
                  title={`Unlock ${p.name} (${p.durationDays}d · ₹${p.priceInr})`}
                  variant="secondary"
                  icon="checkmark-circle-outline"
                  loading={actionBusy}
                  onPress={() =>
                    void grantOrExpireFamily(planTarget.familyId, {
                      action: 'GRANT',
                      planId: p.id,
                    })
                  }
                  full
                />
              ))}
            </View>

            <Input
              label="Or custom unlock duration (days)"
              value={customDays}
              onChangeText={(v) => setCustomDays(v.replace(/\D/g, ''))}
              keyboardType="numeric"
            />
            <View style={{ flexDirection: 'row', gap: spacing.sm }}>
              <Button
                title="Grant Custom Days"
                variant="success"
                loading={actionBusy}
                onPress={() =>
                  void grantOrExpireFamily(planTarget.familyId, {
                    action: 'GRANT',
                    durationDays: Math.max(1, Number(customDays) || 30),
                  })
                }
                style={{ flex: 1 }}
              />
              <Button
                title="Lock / Expire"
                variant="danger"
                loading={actionBusy}
                onPress={() => void grantOrExpireFamily(planTarget.familyId, { action: 'EXPIRE' })}
                style={{ flex: 1 }}
              />
            </View>
            <Button
              title="Close"
              variant="outline"
              onPress={() => setPlanTarget(null)}
              full
              style={{ marginTop: spacing.sm }}
            />
          </View>
        )}
      </ModalSheet>

      {/* Shared Create New Plan Modal */}
      <ModalSheet
        visible={createPlanOpen}
        onClose={() => setCreatePlanOpen(false)}
        title="Create Subscription Plan"
      >
        <View style={{ paddingBottom: spacing.sm }}>
          <Input
            label="Plan Name"
            value={newName}
            onChangeText={setNewName}
            placeholder="e.g. 6 Months Family Plan"
          />
          <View style={{ flexDirection: 'row', gap: spacing.sm }}>
            <View style={{ flex: 1 }}>
              <Input label="Price (₹)" value={newPrice} onChangeText={setNewPrice} placeholder="999" keyboardType="numeric" />
            </View>
            <View style={{ flex: 1 }}>
              <Input label="Strike Price (₹)" value={newOrigPrice} onChangeText={setNewOrigPrice} placeholder="2040" keyboardType="numeric" />
            </View>
          </View>
          <View style={{ flexDirection: 'row', gap: spacing.sm }}>
            <View style={{ flex: 1 }}>
              <Input label="Duration (Days)" value={newDays} onChangeText={setNewDays} keyboardType="numeric" />
            </View>
            <View style={{ flex: 1 }}>
              <Input label="Offer Tag" value={newOffer} onChangeText={setNewOffer} placeholder="Save 51%" />
            </View>
          </View>
          <Input
            label="Max Members (blank = Unlimited)"
            value={newMaxMembers}
            onChangeText={(v) => setNewMaxMembers(v.replace(/\D/g, ''))}
            placeholder="Unlimited"
            keyboardType="numeric"
          />
          <View style={{ flexDirection: 'row', gap: spacing.sm }}>
            <Button title="Cancel" variant="outline" onPress={() => setCreatePlanOpen(false)} style={{ flex: 1 }} />
            <Button
              title="Create Plan"
              variant="primary"
              icon="add-circle-outline"
              loading={actionBusy}
              onPress={() => void handleCreatePlanSubmit()}
              style={{ flex: 1 }}
            />
          </View>
        </View>
      </ModalSheet>

      {/* Shared Inspect Family Daily Report Modal */}
      <ModalSheet
        visible={Boolean(inspectFamily)}
        onClose={() => setInspectFamily(null)}
        title={`Report · ${inspectFamily?.name ?? ''}`}
      >
        {inspectFamily && (
          <View style={{ paddingBottom: spacing.sm }}>
            <T bold size="sm">Date: {inspectFamily.report.date}</T>
            <T size="xs" color={colors.textMuted} style={{ marginTop: 4, marginBottom: spacing.md }}>
              Medicines: {inspectFamily.report.medicines.length} · Check-ins: {inspectFamily.report.checkins.length} · Missing:{' '}
              {inspectFamily.report.missing.length}
            </T>
            {inspectFamily.report.missing.length === 0 ? (
              <Banner message="All care items for this date are complete." tone="success" />
            ) : (
              inspectFamily.report.missing.map((m, idx) => (
                <View
                  key={idx}
                  style={{
                    paddingVertical: 8,
                    borderBottomWidth: 1,
                    borderBottomColor: colors.border,
                  }}
                >
                  <T size="xs" bold color={colors.dangerDark}>[{m.kind}] {m.label}</T>
                  <T size="xs" color={colors.textMuted}>{m.detail}</T>
                </View>
              ))
            )}
            <View style={{ flexDirection: 'row', gap: spacing.sm, marginTop: spacing.md }}>
              <Button
                title={pdfBusyId === inspectFamily.familyId ? 'Saving PDF...' : 'Download PDF'}
                variant="primary"
                icon="download-outline"
                disabled={pdfBusyId !== null}
                onPress={() =>
                  void exportFamilyPdf(inspectFamily.familyId, inspectFamily.name, inspectFamily.report.date)
                }
                style={{ flex: 1 }}
              />
              <Button title="Close" variant="outline" onPress={() => setInspectFamily(null)} style={{ flex: 1 }} />
            </View>
          </View>
        )}
      </ModalSheet>
    </AdminDataContext.Provider>
  );
}

export function useAdminData(): AdminDataContextValue {
  const ctx = useContext(AdminDataContext);
  if (!ctx) throw new Error('useAdminData must be used inside AdminDataProvider');
  return ctx;
}
