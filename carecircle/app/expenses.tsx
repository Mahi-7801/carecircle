import { useFocusEffect } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';

import { DateField } from '../components/DateTimePickers';
import { EmptyCard, FeatureHeader, SectionCard } from '../components/FeatureShell';
import { Badge, Button, Card, ComboSelect, ConfirmDialog, ErrorView, Input, Loading, ModalSheet, Screen, Select, T } from '../components/ui';
import { api, errorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { getCached, readCache, setCache } from '../lib/cache';
import { useFamily } from '../lib/family';
import { todayISO } from '../lib/format';
import { useLang } from '../lib/lang';
import { useRealtime } from '../lib/realtime';
import { colors, spacing } from '../lib/theme';
import type { Expense, ExpenseCategory } from '../lib/types';

const PRESET_CATEGORIES: ExpenseCategory[] = ['MEDICINE', 'DOCTOR', 'HOSPITAL', 'TRAVEL', 'MEDICAL_TESTS', 'OTHER'];
const EMOJI: Record<string, string> = { MEDICINE: '💊', DOCTOR: '🩺', HOSPITAL: '🏥', TRAVEL: '🚗', MEDICAL_TESTS: '🧪', OTHER: '📦' };
type ExpenseSnap = { items: Expense[]; total: number };

function resolveExpenseCategoryLabel(cat: string, t: (key: string) => string): string {
  if (PRESET_CATEGORIES.includes(cat)) return t(`exp.category.${cat}` as never);
  return cat;
}

export default function ExpensesScreen() {
  const { familyId, members, loading: familyLoading } = useFamily();
  const { user } = useAuth();
  const { subscribe } = useRealtime();
  const { t } = useLang();
  const cacheKey = familyId ? `expenses:${familyId}` : '';
  const initial = cacheKey ? getCached<ExpenseSnap>(cacheKey) : undefined;
  const [items, setItems] = useState<Expense[]>(initial?.items ?? []);
  const [total, setTotal] = useState(initial?.total ?? 0);
  const [loading, setLoading] = useState(!initial);
  const [error, setError] = useState<unknown>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Expense | null>(null);
  const [category, setCategory] = useState<ExpenseCategory>('MEDICINE');
  const [amount, setAmount] = useState('');
  const [spentOn, setSpentOn] = useState(todayISO());
  const [paidBy, setPaidBy] = useState('');
  const [description, setDescription] = useState('');

  const load = useCallback(async (silent = false) => {
    if (!familyId) {
      if (!familyLoading) setLoading(false);
      return;
    }
    const key = `expenses:${familyId}`;
    if (!getCached(key)) {
      const disk = await readCache<ExpenseSnap>(key);
      if (disk) { setItems(disk.items); setTotal(disk.total); setLoading(false); }
      else if (!silent) setLoading(true);
    }
    try {
      const res = await api.get<{ items: Expense[]; total: number }>(`/families/${familyId}/expenses`);
      const snap: ExpenseSnap = { items: res.items ?? [], total: Number(res.total ?? 0) };
      setCache(key, snap);
      setItems(snap.items); setTotal(snap.total); setError(null);
    } catch (e) { if (!getCached(key)) setError(e); }
    finally { setLoading(false); setRefreshing(false); }
  }, [familyId, familyLoading]);

  useFocusEffect(useCallback(() => { void load(true); }, [load]));

  useEffect(() => {
    return subscribe((evt) => {
      if (evt.type === 'alert:voice_notice' && evt.familyId === familyId && evt.noticeKind === 'EXPENSE_ADDED') {
        void load(true);
      }
    });
  }, [subscribe, familyId, load]);

  const openModal = () => {
    setPaidBy(String(user?.id ?? members[0]?.userId ?? ''));
    setSpentOn(todayISO());
    setFormOpen(true);
  };

  const save = async () => {
    const num = Number(amount);
    const cleanCat = category.trim() || 'OTHER';
    const payerId = Number(paidBy || user?.id || 0);
    if (!familyId || !Number.isFinite(num) || num <= 0 || !payerId) {
      setToast(t('common.required'));
      return;
    }
    setBusy(true);
    try {
      await api.post(`/families/${familyId}/expenses`, {
        category: cleanCat,
        amount: num,
        spentOn,
        paidBy: payerId,
        description: description.trim() || undefined,
      });
      setFormOpen(false);
      setAmount('');
      setDescription('');
      setToast(t('exp.sharedFamilyNotice'));
      await load();
    } catch (e) { setToast(errorMessage(e)); }
    finally { setBusy(false); }
  };

  const remove = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    try { await api.del(`/expenses/${deleteTarget.id}`); setDeleteTarget(null); await load(); }
    catch (e) { setToast(errorMessage(e)); setDeleteTarget(null); }
    finally { setBusy(false); }
  };

  if (familyLoading && !familyId) return <Screen><Loading /></Screen>;
  if (!familyId) return <Screen><EmptyCard icon="people-outline" title={t('home.noFamily')} /></Screen>;
  if (loading && items.length === 0) return <Screen><Loading /></Screen>;
  if (error && items.length === 0) return <Screen><ErrorView error={error} retry={() => load()} /></Screen>;

  return (
    <Screen scroll={false} padded={false}>
      <FeatureHeader
        title={t('exp.title')}
        subtitle="Track & notify family medical expenses"
        icon="cash"
        tone="orange"
        refreshing={refreshing}
        onRefresh={() => { setRefreshing(true); void load(true); }}
        action={{ label: t('exp.add'), icon: 'add', onPress: openModal }}
      />
      <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxl }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(true); }} tintColor="#6D28D9" />}>
        {toast && <Card style={{ backgroundColor: colors.successLight, marginBottom: spacing.md }}><T color="#047857" bold>{toast}</T></Card>}

        <View style={{ backgroundColor: colors.primary, borderRadius: 20, padding: spacing.lg, marginBottom: spacing.md }}>
          <T size="sm" color="rgba(255,255,255,0.8)">{t('exp.monthTotal')}</T>
          <T size="xxl" bold color={colors.white} style={{ marginTop: 4 }}>₹{Number(total ?? 0).toFixed(2)}</T>
          <T size="xs" color="rgba(255,255,255,0.7)">{items.length} records</T>
        </View>

        <SectionCard title={t('exp.title')} tone="orange">
          {items.length === 0 ? <EmptyCard icon="cash-outline" title={t('exp.empty')} /> : items.map((e) => {
            const payerName = e.paidByName ?? members.find((m) => m.userId === e.paidBy)?.fullName ?? '';
            const catLabel = resolveExpenseCategoryLabel(e.category, t);
            return (
              <Card key={e.id}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
                  <View style={{ width: 44, height: 44, borderRadius: 14, backgroundColor: colors.warningLight, alignItems: 'center', justifyContent: 'center' }}>
                    <T size="lg">{EMOJI[e.category] ?? '💸'}</T>
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <T bold numberOfLines={1}>{e.description ?? catLabel}</T>
                    <T size="sm" color={colors.textMuted} numberOfLines={1}>{e.spentOn}{payerName ? ` · ${payerName}` : ''}</T>
                  </View>
                  <View style={{ alignItems: 'flex-end', gap: 4 }}>
                    <T bold color={colors.primary}>₹{Number(e.amount).toFixed(2)}</T>
                    <Badge label={catLabel} tone="warning" />
                  </View>
                </View>
                <Button title={t('common.delete')} variant="outline" size="sm" icon="trash" onPress={() => setDeleteTarget(e)} style={{ marginTop: spacing.sm }} />
              </Card>
            );
          })}
        </SectionCard>
      </ScrollView>

      <ModalSheet visible={formOpen} onClose={() => setFormOpen(false)} title={t('exp.add')}>
        <ComboSelect
          label={t('exp.category')}
          value={category}
          onChange={setCategory}
          options={PRESET_CATEGORIES.map((c) => ({ value: c, label: `${EMOJI[c]} ${t(`exp.category.${c}` as never)}` }))}
          icon="pricetag-outline"
        />
        <Input label={t('common.amount')} value={amount} onChangeText={setAmount} keyboardType="decimal-pad" icon="cash-outline" />
        <DateField label={t('exp.spentOn')} value={spentOn} onChange={setSpentOn} />
        <Select label={t('exp.paidBy')} value={paidBy} onChange={setPaidBy} options={members.map((m) => ({ value: String(m.userId), label: m.fullName }))} />
        <Input label={t('common.description')} value={description} onChangeText={setDescription} icon="create-outline" />
        <Button title={t('common.save')} onPress={save} loading={busy} full />
        <Button title={t('common.cancel')} variant="ghost" onPress={() => setFormOpen(false)} full style={{ marginTop: spacing.sm }} />
      </ModalSheet>

      <ConfirmDialog visible={!!deleteTarget} title={t('exp.deleteConfirm')} message={t('common.deleteConfirm')} danger confirmLabel={t('common.delete')} onConfirm={remove} onCancel={() => setDeleteTarget(null)} />
    </Screen>
  );
}
