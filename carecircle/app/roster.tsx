import { useFocusEffect } from 'expo-router';
import React, { useCallback, useState } from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';

import { DateField, TimeField } from '../components/DateTimePickers';
import { EmptyCard, FeatureHeader, InfoRow, SectionCard } from '../components/FeatureShell';
import { Badge, Button, Card, ErrorView, Input, Loading, ModalSheet, Screen, Select, T } from '../components/ui';
import { api, errorMessage } from '../lib/api';
import { getCached, readCache, setCache } from '../lib/cache';
import { useFamily } from '../lib/family';
import { formatDateTime, todayISO } from '../lib/format';
import { useLang } from '../lib/lang';
import { colors, spacing } from '../lib/theme';
import type { CareShift, ListResponse } from '../lib/types';

const STATUSES = ['SCHEDULED', 'ACTIVE', 'COMPLETED', 'CANCELLED'] as const;

export default function RosterScreen() {
  const { familyId, members, loading: familyLoading } = useFamily();
  const { t } = useLang();
  const cacheKey = familyId ? `roster:${familyId}` : '';
  const initial = cacheKey ? getCached<CareShift[]>(cacheKey) : undefined;
  const [items, setItems] = useState<CareShift[]>(initial ?? []);
  const [loading, setLoading] = useState(!initial);
  const [error, setError] = useState<unknown>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [handover, setHandover] = useState<CareShift | null>(null);
  const [memberId, setMemberId] = useState('');
  const [startDate, setStartDate] = useState(todayISO());
  const [startTime, setStartTime] = useState('09:00');
  const [endDate, setEndDate] = useState(todayISO());
  const [endTime, setEndTime] = useState('17:00');
  const [notes, setNotes] = useState('');
  const [toMember, setToMember] = useState('');
  const [handoverNotes, setHandoverNotes] = useState('');

  const load = useCallback(async (silent = false) => {
    if (!familyId) {
      if (!familyLoading) setLoading(false);
      return;
    }
    const key = `roster:${familyId}`;
    if (!getCached(key)) {
      const disk = await readCache<CareShift[]>(key);
      if (disk) { setItems(disk); setLoading(false); }
      else if (!silent) setLoading(true);
    }
    try {
      const res = await api.get<ListResponse<CareShift>>(`/families/${familyId}/shifts`);
      const next = res.items ?? [];
      setCache(key, next);
      setItems(next); setError(null);
    } catch (e) { if (!getCached(key)) setError(e); }
    finally { setLoading(false); setRefreshing(false); }
  }, [familyId, familyLoading]);

  useFocusEffect(useCallback(() => { void load(true); }, [load]));

  const openModal = () => {
    const today = todayISO();
    setStartDate(today);
    setStartTime('09:00');
    setEndDate(today);
    setEndTime('17:00');
    setFormOpen(true);
  };

  const save = async () => {
    if (!familyId || !memberId || !startDate || !startTime || !endDate || !endTime) return;
    setBusy(true);
    try {
      await api.post(`/families/${familyId}/shifts`, {
        memberId: Number(memberId),
        startsAt: `${startDate} ${startTime}`,
        endsAt: `${endDate} ${endTime}`,
        notes: notes.trim() || undefined,
      });
      setFormOpen(false);
      setNotes('');
      await load();
    } catch (e) { setToast(errorMessage(e)); }
    finally { setBusy(false); }
  };

  const patch = async (id: number, status: string) => {
    try { await api.patch(`/shifts/${id}`, { status }); await load(); }
    catch (e) { setToast(errorMessage(e)); }
  };

  const submitHandover = async () => {
    if (!handover || !toMember || !handoverNotes.trim()) return;
    setBusy(true);
    try {
      await api.post(`/shifts/${handover.id}/handover`, { toMember: Number(toMember), notes: handoverNotes.trim() });
      setHandover(null); setToMember(''); setHandoverNotes(''); await load();
    } catch (e) { setToast(errorMessage(e)); }
    finally { setBusy(false); }
  };

  if (familyLoading && !familyId) return <Screen><Loading /></Screen>;
  if (!familyId) return <Screen><EmptyCard icon="people-outline" title={t('home.noFamily')} /></Screen>;
  if (loading && items.length === 0) return <Screen><Loading /></Screen>;
  if (error && items.length === 0) return <Screen><ErrorView error={error} retry={() => load()} /></Screen>;

  return (
    <Screen scroll={false} padded={false}>
      <FeatureHeader
        title={t('roster.title')}
        subtitle="Plan who is caring, and when"
        icon="calendar"
        tone="blue"
        refreshing={refreshing}
        onRefresh={() => { setRefreshing(true); void load(true); }}
        action={{ label: t('roster.add'), icon: 'add', onPress: openModal }}
      />
      <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxl }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(true); }} tintColor="#6D28D9" />}>
        {toast && <Card style={{ backgroundColor: colors.successLight, marginBottom: spacing.md }}><T color="#047857" bold>{toast}</T></Card>}
        <SectionCard title={t('roster.thisWeek')} tone="blue">
          {items.length === 0 ? <EmptyCard icon="calendar-outline" title={t('roster.empty')} /> : items.map((s) => (
            <Card key={s.id}>
              <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md }}>
                <View style={{ width: 44, height: 44, borderRadius: 14, backgroundColor: colors.infoLight, alignItems: 'center', justifyContent: 'center' }}>
                  <T size="lg">👥</T>
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <T bold numberOfLines={1}>{s.memberName ?? t('common.member')}</T>
                  <T size="sm" color={colors.textMuted} numberOfLines={3}>{formatDateTime(s.startsAt)} → {formatDateTime(s.endsAt)}</T>
                </View>
                <Badge label={t(`roster.status.${s.status}` as never)} tone={s.status === 'COMPLETED' ? 'success' : s.status === 'CANCELLED' ? 'danger' : 'info'} />
              </View>
              {s.notes && <InfoRow icon="document-text" label={t('roster.notes')} value={s.notes} tone="blue" />}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.md }}>
                <Button title={t('roster.handover')} icon="swap-horizontal" variant="secondary" size="sm" onPress={() => setHandover(s)} style={{ flexGrow: 1 }} />
                {STATUSES.filter((st) => st !== s.status).slice(0, 2).map((st) => (
                  <Button key={st} title={t(`roster.status.${st}` as never)} variant="outline" size="sm" onPress={() => patch(s.id, st)} style={{ flexGrow: 1 }} />
                ))}
              </View>
            </Card>
          ))}
        </SectionCard>
      </ScrollView>

      <ModalSheet visible={formOpen} onClose={() => setFormOpen(false)} title={t('roster.add')}>
        <Select label={t('common.member')} value={memberId} onChange={setMemberId} options={[{ value: '', label: t('common.select') }, ...members.map((m) => ({ value: String(m.userId), label: m.fullName }))]} />
        <DateField label={`${t('roster.starts')} · ${t('common.date')}`} value={startDate} onChange={setStartDate} />
        <TimeField label={`${t('roster.starts')} · ${t('common.time')}`} value={startTime} targetDate={startDate} onChange={setStartTime} onTimerDateChange={setStartDate} />
        <DateField label={`${t('roster.ends')} · ${t('common.date')}`} value={endDate} onChange={setEndDate} />
        <TimeField label={`${t('roster.ends')} · ${t('common.time')}`} value={endTime} targetDate={endDate} onChange={setEndTime} onTimerDateChange={setEndDate} />
        <Input label={t('roster.notes')} value={notes} onChangeText={setNotes} multiline icon="create-outline" />
        <Button title={t('common.save')} onPress={save} loading={busy} full />
        <Button title={t('common.cancel')} variant="ghost" onPress={() => setFormOpen(false)} full style={{ marginTop: spacing.sm }} />
      </ModalSheet>

      <ModalSheet visible={!!handover} onClose={() => setHandover(null)} title={t('roster.handoverTitle')}>
        <Select label={t('roster.handoverTo')} value={toMember} onChange={setToMember} options={[{ value: '', label: t('common.select') }, ...members.map((m) => ({ value: String(m.userId), label: m.fullName }))]} />
        <Input label={t('common.notes')} value={handoverNotes} onChangeText={setHandoverNotes} multiline icon="create-outline" />
        <Button title={t('common.save')} onPress={submitHandover} loading={busy} full />
        <Button title={t('common.cancel')} variant="ghost" onPress={() => setHandover(null)} full style={{ marginTop: spacing.sm }} />
      </ModalSheet>
    </Screen>
  );
}
