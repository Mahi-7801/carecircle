import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { router, useFocusEffect } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, RefreshControl, StyleSheet, TextInput, View } from 'react-native';

import { MedicinePhotoModal, MedicineThumb } from '../../components/MedicineMedia';
import {
  ActionRow,
  ActionTile,
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorView,
  Loading,
  RefreshIconButton,
  Screen,
  SectionTitle,
  T,
} from '../../components/ui';
import { api } from '../../lib/api';
import { getCached, readCache, setCache } from '../../lib/cache';
import { useFamily } from '../../lib/family';
import { formatTime } from '../../lib/format';
import { useLang } from '../../lib/lang';
import { useRealtime } from '../../lib/realtime';
import { playSound } from '../../lib/sounds';
import { colors, radius, shadowPrimary, spacing } from '../../lib/theme';
import type { ListResponse, Medicine, Overview, TodayOccurrence } from '../../lib/types';

const FOOD_MAP: Record<string, { key: string; tone: 'warning' | 'success' | 'info' | 'neutral' }> = {
  BEFORE_FOOD: { key: 'med.foodBefore', tone: 'warning' },
  AFTER_FOOD: { key: 'med.foodAfter', tone: 'success' },
  WITH_FOOD: { key: 'med.foodWith', tone: 'info' },
  ANY: { key: 'med.foodAny', tone: 'neutral' },
};

interface InventoryItem {
  id: number;
  name: string;
  quantity: number | string;
  unit: string;
  refillThreshold: number | string;
}

type StatusFilter = 'ALL' | 'ACTIVE' | 'PAUSED';

export default function MedicinesScreen() {
  const { familyId, loading: familyLoading } = useFamily();
  const { subscribe } = useRealtime();
  const { t } = useLang();
  const cachedMeds = familyId ? getCached<Medicine[]>(`meds:${familyId}`) : undefined;
  const cachedToday = familyId ? getCached<TodayOccurrence[]>(`meds_today:${familyId}`) : undefined;
  const cachedOverview = familyId ? getCached<Overview>(`overview:${familyId}`) : undefined;

  const [medicines, setMedicines] = useState<Medicine[]>(cachedMeds ?? []);
  const [today, setToday] = useState<TodayOccurrence[]>(cachedToday ?? []);
  const [inventory, setInventory] = useState<InventoryItem[]>((cachedOverview?.lowStock as InventoryItem[] | undefined) ?? []);
  const [loading, setLoading] = useState(!cachedMeds && !cachedToday);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [zoomPhoto, setZoomPhoto] = useState<{ url: string; title: string } | null>(null);

  const load = useCallback(async (silent = false) => {
    if (!familyId) {
      setLoading(false);
      return;
    }
    const medsKey = `meds:${familyId}`;
    const dayKey = `meds_today:${familyId}`;
    const ovKey = `overview:${familyId}`;

    if (!getCached(medsKey)) {
      const [diskMeds, diskDay, diskOv] = await Promise.all([
        readCache<Medicine[]>(medsKey),
        readCache<TodayOccurrence[]>(dayKey),
        readCache<Overview>(ovKey),
      ]);
      if (diskMeds) setMedicines(diskMeds);
      if (diskDay) setToday(diskDay);
      if (diskOv?.lowStock) setInventory(diskOv.lowStock as InventoryItem[]);
      if (diskMeds || diskDay) {
        setLoading(false);
      } else if (!silent) {
        setLoading(true);
      }
    }

    try {
      const [meds, day, ov] = await Promise.all([
        api.get<ListResponse<Medicine>>(`/families/${familyId}/medicines`),
        api.get<{ items: TodayOccurrence[] }>(`/families/${familyId}/medicines/today`),
        api.get<Overview>(`/families/${familyId}/overview`),
      ]);
      const medItems = meds.items ?? [];
      const dayItems = day.items ?? [];
      const stockItems = (ov.lowStock ?? []) as InventoryItem[];
      setCache(medsKey, medItems);
      setCache(dayKey, dayItems);
      setCache(ovKey, ov);
      setMedicines(medItems);
      setToday(dayItems);
      setInventory(stockItems);
      setError(null);
    } catch (e) {
      if (!getCached(medsKey)) setError(e);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [familyId]);

  useFocusEffect(useCallback(() => { void load(true); }, [load]));

  useEffect(() => {
    return subscribe((evt) => {
      if ((evt.type === 'alert:medicine' || evt.type === 'alert:medicine:updated') && evt.familyId === familyId) {
        void load(true);
      }
    });
  }, [subscribe, familyId, load]);

  const confirm = async (id: number, status: 'TAKEN' | 'SKIPPED') => {
    try {
      await api.post(`/occurrences/${id}/confirm`, { status });
      if (status === 'TAKEN') void playSound('confirm');
      await load(true);
    } catch (e) {
      setError(e);
    }
  };

  const filteredMedicines = useMemo(() => {
    const q = search.trim().toLowerCase();
    return medicines.filter((m) => {
      if (statusFilter === 'ACTIVE' && m.status !== 'ACTIVE') return false;
      if (statusFilter === 'PAUSED' && m.status !== 'PAUSED') return false;
      if (!q) return true;
      return (
        m.name.toLowerCase().includes(q) ||
        (m.doctorName ?? '').toLowerCase().includes(q) ||
        (m.dosage ?? '').toLowerCase().includes(q)
      );
    });
  }, [medicines, search, statusFilter]);

  if (familyLoading && !familyId) return <Screen><Loading /></Screen>;
  if (!familyId) return <Screen><EmptyState icon="medical-outline" title={t('home.noFamily')} /></Screen>;
  if (loading && medicines.length === 0) return <Screen><Loading /></Screen>;
  if (error && medicines.length === 0) return <Screen><ErrorView error={error} retry={() => load()} /></Screen>;

  const takenCount = today.filter((m) => m.status === 'CONFIRMED').length;
  const pendingCount = today.filter((m) => m.status === 'SCHEDULED' || m.status === 'NOTIFIED').length;
  const progressPct = today.length > 0 ? Math.round((takenCount / today.length) * 100) : 0;

  return (
    <Screen
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => {
            setRefreshing(true);
            void load(true);
          }}
          tintColor={colors.primary}
        />
      }
    >
      {/* Header */}
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <T size="xxl" bold>{t('med.title')}</T>
          <T size="sm" color={colors.textMuted}>{t('med.todaySchedule')}</T>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <RefreshIconButton
            refreshing={refreshing}
            onPress={() => {
              setRefreshing(true);
              void load(true);
            }}
          />
          <Button
            title={t('med.add')}
            size="sm"
            icon="add"
            onPress={() => router.push('/medication/add')}
          />
        </View>
      </View>

      {/* Progress Hero */}
      <LinearGradient colors={['#4C1D95', '#6D28D9', '#8B5CF6']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.heroCard}>
        <View pointerEvents="none" style={styles.heroOrb} />
        <View style={styles.heroRow}>
          <View style={styles.heroIcon}>
            <Ionicons name="medkit" size={26} color={colors.white} />
          </View>
          <View style={{ flex: 1 }}>
            <T size="xs" color="rgba(255,255,255,0.85)" semibold>{t('med.todaySchedule').toUpperCase()}</T>
            <T size="xl" bold color={colors.white}>
              {takenCount} / {today.length} {t('med.taken')}
            </T>
          </View>
          <View style={styles.pctBadge}>
            <T size="sm" bold color={colors.white}>{progressPct}%</T>
          </View>
        </View>
        <View style={styles.progressTrack}>
          <View style={[styles.progressFill, { width: `${progressPct}%` }]} />
        </View>
        <View style={styles.heroStatsRow}>
          <View style={styles.heroStatChip}>
            <Ionicons name="checkmark-circle" size={14} color="#6EE7B7" />
            <T size="xs" bold color="#FFFFFF">{takenCount} {t('med.taken')}</T>
          </View>
          <View style={styles.heroStatChip}>
            <Ionicons name="time-outline" size={14} color="#FDE68A" />
            <T size="xs" bold color="#FFFFFF">{t('med.remaining', { n: pendingCount })}</T>
          </View>
          <View style={styles.heroStatChip}>
            <Ionicons name="medical-outline" size={14} color="#DDD6FE" />
            <T size="xs" bold color="#FFFFFF">{medicines.length} {t('med.title')}</T>
          </View>
        </View>
      </LinearGradient>

      {/* Quick Actions */}
      <ActionRow>
        <ActionTile
          icon="add-circle"
          label={t('med.add')}
          subtitle={t('med.photo')}
          tone={colors.primary}
          bg={colors.primaryLight}
          onPress={() => router.push('/medication/add')}
        />
        <ActionTile
          icon="medkit"
          label={t('doc.title')}
          subtitle={t('appt.title')}
          tone={colors.success}
          bg={colors.successLight}
          onPress={() => router.push('/doctors')}
        />
      </ActionRow>

      {/* Today's schedule */}
      <SectionTitle title={t('med.todaySchedule')} />
      {today.length === 0 ? (
        <EmptyState
          icon="medical-outline"
          title={t('med.emptyToday')}
          action={{ label: t('med.add'), onPress: () => router.push('/medication/add') }}
        />
      ) : (
        today.map((m) => {
          const food = m.foodNote ? FOOD_MAP[m.foodNote] : null;
          const canAct = m.status === 'SCHEDULED' || m.status === 'NOTIFIED';
          return (
            <Card
              key={m.occurrenceId}
              accent={m.status === 'CONFIRMED' ? colors.success : m.status === 'MISSED' ? colors.danger : undefined}
              onPress={() => router.push({ pathname: '/medication/[id]', params: { id: String(m.medicineId) } })}
            >
              <View style={styles.medTopRow}>
                <MedicineThumb
                  imageUrl={m.imageUrl}
                  size={56}
                  onPress={m.imageUrl ? () => setZoomPhoto({ url: m.imageUrl!, title: m.name }) : undefined}
                />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <View style={styles.medTitleLine}>
                    <T bold size="md" numberOfLines={2} style={{ flex: 1 }}>
                      {m.name}
                    </T>
                    <View style={styles.timeBadge}>
                      <Ionicons name="time-outline" size={13} color={colors.primaryDark} />
                      <T size="xs" bold color={colors.primaryDark}>
                        {formatTime(m.scheduledAt ?? m.time ?? new Date().toISOString())}
                      </T>
                    </View>
                  </View>
                  <T size="xs" color={colors.textMuted} numberOfLines={1} style={{ marginTop: 2 }}>
                    {m.dosage ?? t('common.none')}
                    {m.takenBy ? ` · ${t('med.takenBy', { name: String(m.takenBy) })}` : ''}
                  </T>
                  <View style={styles.badgeRow}>
                    <Badge
                      label={t(`med.${String(m.status).toLowerCase()}` as never)}
                      tone={m.status === 'CONFIRMED' ? 'success' : m.status === 'MISSED' ? 'danger' : 'info'}
                    />
                    {food && <Badge label={t(food.key)} tone={food.tone} />}
                  </View>
                </View>
              </View>

              {canAct && (
                <View style={styles.actionsRow}>
                  <Button
                    title={t('med.confirmTaken')}
                    variant="success"
                    size="sm"
                    icon="checkmark"
                    onPress={() => confirm(m.occurrenceId, 'TAKEN')}
                    style={{ flex: 1 }}
                  />
                  <Button
                    title={t('med.skip')}
                    variant="secondary"
                    size="sm"
                    onPress={() => confirm(m.occurrenceId, 'SKIPPED')}
                    style={{ flex: 1 }}
                  />
                </View>
              )}
            </Card>
          );
        })
      )}

      {/* Medicines list with search & status filters */}
      <SectionTitle
        title={`${t('med.list')} (${medicines.length})`}
        action={{ label: t('med.add'), onPress: () => router.push('/medication/add') }}
      />

      {medicines.length > 0 && (
        <View style={styles.filterWrap}>
          <View style={styles.searchBox}>
            <Ionicons name="search-outline" size={18} color={colors.textMuted} />
            <TextInput
              value={search}
              onChangeText={setSearch}
              placeholder={t('med.searchPlaceholder')}
              placeholderTextColor={colors.textMuted}
              style={styles.searchInput}
            />
            {search.length > 0 && (
              <Pressable onPress={() => setSearch('')} hitSlop={8}>
                <Ionicons name="close-circle" size={18} color={colors.textMuted} />
              </Pressable>
            )}
          </View>
          <View style={styles.filterRow}>
            {(['ALL', 'ACTIVE', 'PAUSED'] as StatusFilter[]).map((key) => {
              const active = statusFilter === key;
              const label =
                key === 'ALL' ? t('common.all') : key === 'ACTIVE' ? t('med.active') : t('med.paused');
              return (
                <Pressable
                  key={key}
                  onPress={() => setStatusFilter(key)}
                  style={[styles.filterPill, active && styles.filterPillActive]}
                >
                  <T size="xs" bold color={active ? '#FFFFFF' : colors.primaryDark}>
                    {label}
                  </T>
                </Pressable>
              );
            })}
          </View>
        </View>
      )}

      {filteredMedicines.length === 0 ? (
        <EmptyState
          icon="medical-outline"
          title={t('med.empty')}
          action={{ label: t('med.add'), onPress: () => router.push('/medication/add') }}
        />
      ) : (
        filteredMedicines.map((m) => {
          const food = m.foodNote ? FOOD_MAP[m.foodNote] : null;
          return (
            <Card key={m.id} onPress={() => router.push({ pathname: '/medication/[id]', params: { id: String(m.id) } })}>
              <View style={styles.medTopRow}>
                <MedicineThumb
                  imageUrl={m.imageUrl}
                  size={60}
                  onPress={m.imageUrl ? () => setZoomPhoto({ url: m.imageUrl!, title: m.name }) : undefined}
                />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <View style={styles.medTitleLine}>
                    <T bold size="md" numberOfLines={2} style={{ flex: 1 }}>
                      {m.name}
                    </T>
                    <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
                  </View>
                  <T size="xs" color={colors.textMuted} numberOfLines={1} style={{ marginTop: 2 }}>
                    {m.dosage ?? t('common.none')}
                    {m.doctorName ? ` · ${m.doctorName}` : ''}
                  </T>
                  {m.instructions ? (
                    <T size="xs" color={colors.textSecondary} numberOfLines={1} style={{ marginTop: 2 }}>
                      {m.instructions}
                    </T>
                  ) : null}
                  <View style={styles.badgeRow}>
                    <Badge
                      label={t(`med.${String(m.status ?? 'ACTIVE').toLowerCase()}` as never)}
                      tone={m.status === 'ACTIVE' ? 'success' : 'warning'}
                    />
                    {food && <Badge label={t(food.key)} tone={food.tone} />}
                    {typeof m.scheduleCount === 'number' && (
                      <Badge label={`${m.scheduleCount} ${t('med.schedules').toLowerCase()}`} tone="primary" />
                    )}
                  </View>
                </View>
              </View>
            </Card>
          );
        })
      )}

      {/* Inventory */}
      <SectionTitle title={t('med.inventory')} />
      {inventory.length === 0 ? (
        <Card style={styles.stockOkCard}>
          <View style={styles.rowGap}>
            <Ionicons name="checkmark-circle" size={22} color={colors.success} />
            <T size="sm" color={colors.textMuted}>{t('med.stockOk')}</T>
          </View>
        </Card>
      ) : (
        inventory.map((s) => (
          <Card key={s.id} accent={colors.warning}>
            <View style={styles.between}>
              <T bold style={{ flex: 1 }}>{s.name}</T>
              <Badge label={`${t('med.lowStock')}: ${s.quantity} ${s.unit}`} tone="warning" />
            </View>
          </Card>
        ))
      )}
      <View style={{ height: spacing.xl }} />

      <MedicinePhotoModal
        visible={Boolean(zoomPhoto)}
        imageUrl={zoomPhoto?.url}
        title={zoomPhoto?.title}
        onClose={() => setZoomPhoto(null)}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: spacing.md,
    marginBottom: spacing.lg,
  },
  heroCard: {
    borderRadius: radius + 4,
    padding: spacing.lg,
    marginBottom: spacing.md,
    overflow: 'hidden',
    ...shadowPrimary,
  },
  heroOrb: {
    position: 'absolute',
    width: 130,
    height: 130,
    borderRadius: 65,
    backgroundColor: 'rgba(255,255,255,0.08)',
    top: -45,
    right: -25,
  },
  heroRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  heroIcon: {
    width: 48,
    height: 48,
    borderRadius: 15,
    backgroundColor: 'rgba(255,255,255,0.2)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pctBadge: {
    backgroundColor: 'rgba(255,255,255,0.22)',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  progressTrack: {
    height: 7,
    borderRadius: 4,
    backgroundColor: 'rgba(255,255,255,0.25)',
    marginTop: spacing.md,
    overflow: 'hidden',
  },
  progressFill: {
    height: 7,
    borderRadius: 4,
    backgroundColor: colors.white,
  },
  heroStatsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  heroStatChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(255,255,255,0.16)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  medTopRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
  },
  medTitleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  rowGap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  between: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: spacing.sm,
  },
  timeBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.primaryLight,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 10,
    flexShrink: 0,
  },
  actionsRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  badgeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    marginTop: spacing.xs,
  },
  filterWrap: {
    marginBottom: spacing.md,
    gap: spacing.sm,
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 14,
    paddingHorizontal: spacing.md,
    paddingVertical: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    color: colors.text,
    paddingVertical: 2,
  },
  filterRow: {
    flexDirection: 'row',
    gap: spacing.xs,
  },
  filterPill: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
  },
  filterPillActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  stockOkCard: {
    paddingVertical: spacing.md,
  },
});
