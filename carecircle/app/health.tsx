import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import React, { useCallback, useMemo, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { DateField, TimeField } from '../components/DateTimePickers';
import { EmptyCard, FeatureHeader, SectionCard } from '../components/FeatureShell';
import { Badge, Banner, Button, Card, ComboSelect, ErrorView, Input, Loading, ModalSheet, Screen, Select, T } from '../components/ui';
import { api, errorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { getCached, readCache, setCache } from '../lib/cache';
import { useFamily } from '../lib/family';
import { formatDateTime, todayISO } from '../lib/format';
import { useLang } from '../lib/lang';
import { colors, radius, shadow, spacing } from '../lib/theme';
import type { HealthKind, HealthRecord, ListResponse } from '../lib/types';

const PRESET_KINDS: HealthKind[] = ['BLOOD_PRESSURE', 'BLOOD_SUGAR', 'TEMPERATURE', 'WEIGHT', 'HEART_RATE', 'OTHER'];

const KIND_META: Record<
  string,
  { unit: string; icon: React.ComponentProps<typeof Ionicons>['name']; tone: string; bg: string }
> = {
  BLOOD_PRESSURE: { unit: 'mmHg', icon: 'pulse', tone: colors.danger, bg: colors.dangerLight },
  BLOOD_SUGAR: { unit: 'mg/dL', icon: 'water', tone: colors.primary, bg: colors.primaryLight },
  TEMPERATURE: { unit: '°C', icon: 'thermometer', tone: colors.warning, bg: colors.warningLight },
  WEIGHT: { unit: 'kg', icon: 'fitness', tone: colors.info, bg: colors.infoLight },
  HEART_RATE: { unit: 'bpm', icon: 'heart', tone: colors.danger, bg: colors.dangerLight },
  OTHER: { unit: '', icon: 'clipboard', tone: colors.success, bg: colors.successLight },
};

const SUMMARY_KINDS: [HealthKind, HealthKind][] = [
  ['BLOOD_PRESSURE', 'BLOOD_SUGAR'],
  ['HEART_RATE', 'WEIGHT'],
];

function localNowHHMM(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function formatValue(r?: HealthRecord): string {
  if (!r) return '—';
  const val = `${r.valueNum1}${r.valueNum2 !== undefined && r.valueNum2 !== null ? `/${r.valueNum2}` : ''}`;
  return r.unit ? `${val} ${r.unit}` : val;
}

function resolveKindLabel(k: string, t: (key: string) => string): string {
  if (PRESET_KINDS.includes(k)) return t(`health.kind.${k}` as never);
  return k;
}

export default function HealthScreen() {
  const { familyId, members, loading: familyLoading } = useFamily();
  const { user } = useAuth();
  const { t } = useLang();
  const [filter, setFilter] = useState('');
  const cacheKey = familyId ? `health:${familyId}:${filter}` : '';
  const initial = cacheKey ? getCached<HealthRecord[]>(cacheKey) : undefined;
  const [items, setItems] = useState<HealthRecord[]>(initial ?? []);
  const [loading, setLoading] = useState(!initial);
  const [error, setError] = useState<unknown>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [userId, setUserId] = useState('');
  const [kind, setKind] = useState<HealthKind>('BLOOD_PRESSURE');
  const [v1, setV1] = useState('');
  const [v2, setV2] = useState('');
  const [unit, setUnit] = useState('mmHg');
  const [recDate, setRecDate] = useState(todayISO());
  const [recTime, setRecTime] = useState(localNowHHMM());
  const [note, setNote] = useState('');

  const load = useCallback(async (silent = false) => {
    if (!familyId) {
      if (!familyLoading) setLoading(false);
      return;
    }
    const key = `health:${familyId}:${filter}`;
    if (!getCached(key)) {
      const disk = await readCache<HealthRecord[]>(key);
      if (disk) { setItems(disk); setLoading(false); }
      else if (!silent) setLoading(true);
    }
    try {
      const res = await api.get<ListResponse<HealthRecord>>(
        `/families/${familyId}/health-records${filter ? `?kind=${encodeURIComponent(filter)}` : ''}`,
      );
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
  }, [familyId, filter, familyLoading]);

  useFocusEffect(useCallback(() => { void load(true); }, [load]));

  const openModal = () => {
    const preferredMember =
      members.find((m) => m.role === 'SENIOR') ??
      members.find((m) => m.userId === user?.id) ??
      members[0];
    setUserId((curr) => curr || String(preferredMember?.userId ?? user?.id ?? ''));
    setRecDate(todayISO());
    setRecTime(localNowHHMM());
    setFormOpen(true);
  };

  const save = async () => {
    const cleanKind = kind.trim();
    const num1 = Number(v1);
    const uid = Number(userId || members[0]?.userId || user?.id || 0);
    if (!familyId || !uid || !cleanKind || !v1.trim() || !Number.isFinite(num1)) {
      setToast(t('common.required'));
      return;
    }
    setBusy(true);
    try {
      await api.post(`/families/${familyId}/health-records`, {
        userId: uid,
        kind: cleanKind,
        valueNum1: num1,
        valueNum2: v2.trim() && Number.isFinite(Number(v2)) ? Number(v2) : undefined,
        unit: unit.trim() || undefined,
        measuredAt: `${recDate} ${recTime}`,
        note: note.trim() || undefined,
      });
      setFormOpen(false);
      setV1('');
      setV2('');
      setNote('');
      setToast(t('common.saved'));
      await load();
    } catch (e) {
      setToast(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const deleteRecord = async (id: number) => {
    try {
      await api.del(`/health-records/${id}`);
      await load();
    } catch (e) {
      setToast(errorMessage(e));
    }
  };

  const filterOptions = useMemo(() => {
    const customKinds = Array.from(new Set(items.map((i) => i.kind).filter((k) => k && !PRESET_KINDS.includes(k))));
    return [
      { value: '', label: t('common.all') },
      ...PRESET_KINDS.map((k) => ({ value: k, label: t(`health.kind.${k}` as never) })),
      ...customKinds.map((k) => ({ value: k, label: k })),
    ];
  }, [items, t]);

  if (familyLoading && !familyId) return <Screen><Loading /></Screen>;
  if (!familyId) return <Screen><EmptyCard icon="people-outline" title={t('home.noFamily')} /></Screen>;
  if (loading && items.length === 0) return <Screen><Loading /></Screen>;
  if (error && items.length === 0) return <Screen><ErrorView error={error} retry={() => load()} /></Screen>;

  const latest = (k: HealthKind) => items.find((i) => i.kind === k);
  const isBp = kind === 'BLOOD_PRESSURE';

  return (
    <Screen scroll={false} padded={false}>
      <FeatureHeader
        title={t('health.title')}
        subtitle="Vitals, sugar, weight & custom logs"
        icon="heart"
        tone="red"
        refreshing={refreshing}
        onRefresh={() => { setRefreshing(true); void load(true); }}
        action={{ label: t('health.add'), icon: 'add', onPress: openModal }}
      />
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(true); }} tintColor="#6D28D9" />}>
        {toast && <Banner message={toast} tone="success" onDismiss={() => setToast(null)} />}

        <View style={styles.noticePill}>
          <Ionicons name="information-circle-outline" size={16} color={colors.danger} />
          <T size="xs" color={colors.dangerDark} style={{ flex: 1 }}>
            {t('health.userEntered')}
          </T>
        </View>

        {/* Latest Vitals 2x2 Summary */}
        <SectionCard title={t('health.latest')} tone="red">
          {SUMMARY_KINDS.map(([left, right], idx) => (
            <View key={idx} style={styles.vitalRow}>
              {[left, right].map((k) => {
                const meta = KIND_META[k] ?? KIND_META.OTHER;
                const rec = latest(k);
                return (
                  <Pressable
                    key={k}
                    onPress={() => setFilter(filter === k ? '' : k)}
                    style={({ pressed }) => [
                      styles.vitalCard,
                      filter === k && { borderColor: meta.tone, backgroundColor: meta.bg },
                      pressed && { opacity: 0.85 },
                    ]}
                  >
                    <View style={styles.vitalHead}>
                      <View style={[styles.vitalIcon, { backgroundColor: meta.bg }]}>
                        <Ionicons name={meta.icon} size={16} color={meta.tone} />
                      </View>
                      <T size="xs" color={colors.textMuted} numberOfLines={1} style={{ flex: 1 }}>
                        {t(`health.kind.${k}` as never)}
                      </T>
                    </View>
                    <T size="lg" bold color={colors.text} numberOfLines={1} style={{ marginTop: spacing.sm }}>
                      {formatValue(rec)}
                    </T>
                    {rec?.userName ? (
                      <T size="xs" color={colors.textMuted} numberOfLines={1} style={{ marginTop: 2 }}>
                        {rec.userName}
                      </T>
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
          ))}
        </SectionCard>

        {/* Compact Filter Chips */}
        <SectionCard title={t('health.filterKind')}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsRow}>
            {filterOptions.map((opt) => {
              const active = filter === opt.value;
              return (
                <Pressable
                  key={opt.value || 'ALL'}
                  onPress={() => setFilter(opt.value)}
                  style={({ pressed }) => [styles.chip, active && styles.chipActive, pressed && { opacity: 0.8 }]}
                >
                  <T size="xs" bold={active} color={active ? colors.white : colors.textSecondary}>
                    {opt.label}
                  </T>
                </Pressable>
              );
            })}
          </ScrollView>
        </SectionCard>

        {/* Records List */}
        <SectionCard title={t('health.title')}>
          {items.length === 0 ? (
            <EmptyCard icon="heart-outline" title={t('health.empty')} />
          ) : (
            items.map((r) => {
              const meta = KIND_META[r.kind] ?? KIND_META.OTHER;
              const personName = r.userName ?? (r as unknown as { personName?: string }).personName;
              return (
                <Card key={r.id} style={styles.recordCard}>
                  <View style={styles.recordTop}>
                    <View style={[styles.recordIcon, { backgroundColor: meta.bg }]}>
                      <Ionicons name={meta.icon} size={20} color={meta.tone} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <T size="sm" bold numberOfLines={1}>
                        {resolveKindLabel(r.kind, t)}
                      </T>
                      <T size="xs" color={colors.textMuted} numberOfLines={1} style={{ marginTop: 2 }}>
                        {personName ? `${personName} · ` : ''}
                        {formatDateTime(r.measuredAt)}
                      </T>
                    </View>
                    <Badge label={formatValue(r)} tone="primary" />
                    <Pressable
                      onPress={() => deleteRecord(r.id)}
                      hitSlop={8}
                      style={({ pressed }) => [styles.deleteBtn, pressed && { opacity: 0.7 }]}
                      accessibilityRole="button"
                      accessibilityLabel={t('common.delete')}
                    >
                      <Ionicons name="trash-outline" size={16} color={colors.danger} />
                    </Pressable>
                  </View>
                  {r.note ? (
                    <T size="xs" color={colors.textSecondary} style={styles.noteText}>
                      {r.note}
                    </T>
                  ) : null}
                </Card>
              );
            })
          )}
        </SectionCard>
      </ScrollView>

      {/* Add Record Modal (scrollable via ModalSheet, Calendar + Clock, Combo Type + Member chips) */}
      <ModalSheet visible={formOpen} onClose={() => setFormOpen(false)} title={t('health.add')}>
        <T size="sm" semibold color={colors.textSecondary} style={{ marginBottom: 6 }}>
          {t('nav.family')}
        </T>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.memberRow}>
          {members.map((m) => {
            const active = userId === String(m.userId);
            return (
              <Pressable
                key={m.userId}
                onPress={() => setUserId(String(m.userId))}
                style={[styles.memberChip, active && styles.chipActive]}
              >
                <Ionicons name="person-circle" size={16} color={active ? '#FFFFFF' : colors.primary} />
                <T size="xs" bold={active} color={active ? '#FFFFFF' : colors.primaryDark}>
                  {m.fullName}
                </T>
              </Pressable>
            );
          })}
        </ScrollView>
        <Select
          label={t('common.member')}
          value={userId}
          onChange={setUserId}
          options={[{ value: '', label: t('common.select') }, ...members.map((m) => ({ value: String(m.userId), label: m.fullName }))]}
        />

        <ComboSelect
          label={t('health.kind')}
          value={kind}
          options={PRESET_KINDS.map((k) => ({ value: k, label: t(`health.kind.${k}` as never) }))}
          onChange={setKind}
          onPresetSelect={(v) => setUnit(KIND_META[v]?.unit ?? '')}
          icon="pulse-outline"
        />

        <View style={styles.inputRow}>
          <View style={{ flex: 1 }}>
            <Input
              label={isBp ? t('health.systolic') : t('health.valuePrimary')}
              value={v1}
              onChangeText={setV1}
              keyboardType="decimal-pad"
              icon="calculator"
            />
          </View>
          <View style={{ flex: 1 }}>
            <Input
              label={isBp ? t('health.diastolic') : t('health.valueSecondary')}
              value={v2}
              onChangeText={setV2}
              keyboardType="decimal-pad"
            />
          </View>
        </View>

        <Input label={t('health.unitHint')} value={unit} onChangeText={setUnit} placeholder="e.g. mmHg, mg/dL, %, kg" icon="speedometer-outline" />

        <View style={styles.inputRow}>
          <View style={{ flex: 1 }}>
            <DateField label={t('common.date')} value={recDate} onChange={setRecDate} />
          </View>
          <View style={{ flex: 1 }}>
            <TimeField label={t('common.time')} value={recTime} targetDate={recDate} onChange={setRecTime} onTimerDateChange={setRecDate} />
          </View>
        </View>

        <Input label={t('common.notes')} value={note} onChangeText={setNote} multiline icon="create-outline" />
        <Button title={t('common.save')} icon="checkmark" onPress={save} loading={busy} full />
        <Button title={t('common.cancel')} variant="ghost" size="sm" onPress={() => setFormOpen(false)} full style={{ marginTop: spacing.xs }} />
      </ModalSheet>
    </Screen>
  );
}

const styles = StyleSheet.create({
  scroll: {
    padding: spacing.lg,
    paddingBottom: spacing.xxl,
  },
  noticePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: colors.dangerLight,
    borderWidth: 1,
    borderColor: '#FECACA',
    borderRadius: 12,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  vitalRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  vitalCard: {
    flex: 1,
    backgroundColor: colors.card,
    borderRadius: radius - 2,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    ...shadow,
  },
  vitalHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  vitalIcon: {
    width: 28,
    height: 28,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipsRow: {
    gap: spacing.xs,
    paddingVertical: 2,
  },
  memberRow: {
    gap: spacing.xs,
    paddingBottom: spacing.sm,
  },
  memberChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
  },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
  },
  chipActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  recordCard: {
    padding: spacing.md,
    marginBottom: spacing.xs,
  },
  recordTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  recordIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  deleteBtn: {
    width: 32,
    height: 32,
    borderRadius: 10,
    backgroundColor: colors.dangerLight,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  noteText: {
    marginTop: spacing.xs,
    paddingTop: spacing.xs,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  inputRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
});
