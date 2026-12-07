import { router, useFocusEffect } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import { Linking, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { DateField, LiveScheduleCountdown, TimeField } from '../components/DateTimePickers';
import { EmptyCard, FeatureHeader, InfoRow, SectionCard } from '../components/FeatureShell';
import { Badge, Button, Card, ConfirmDialog, ErrorView, Input, Loading, Screen, Select, T } from '../components/ui';
import { api, errorMessage } from '../lib/api';
import { useBackgroundReminders } from '../lib/backgroundReminders';
import { getCached, readCache, setCache } from '../lib/cache';
import { useFamily } from '../lib/family';
import { formatDateTime, todayISO } from '../lib/format';
import { useLang } from '../lib/lang';
import { useRealtime } from '../lib/realtime';
import { colors, MODAL_MAX_WIDTH, spacing } from '../lib/theme';
import type { Appointment, ChatCall, Doctor, ListResponse } from '../lib/types';

type ApptSnap = { items: Appointment[]; doctors: Doctor[] };

const REMIND_OPTIONS = [
  { minutes: 0, labelKey: 'appt.remindAtTime' },
  { minutes: 15, labelKey: 'appt.remind15' },
  { minutes: 30, labelKey: 'appt.remind30' },
  { minutes: 60, labelKey: 'appt.remind60' },
];

export default function AppointmentsScreen() {
  const { familyId, loading: familyLoading } = useFamily();
  const { subscribe } = useRealtime();
  const { refreshUpcoming } = useBackgroundReminders();
  const { t } = useLang();
  const snapKey = familyId ? `appointments:${familyId}` : '';
  const initial = snapKey ? getCached<ApptSnap>(snapKey) : undefined;
  const [items, setItems] = useState<Appointment[]>(initial?.items ?? []);
  const [doctors, setDoctors] = useState<Doctor[]>(initial?.doctors ?? []);
  const [loading, setLoading] = useState(!initial);
  const [error, setError] = useState<unknown>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Appointment | null>(null);
  const [doctorId, setDoctorId] = useState('');
  const [doctorName, setDoctorName] = useState('');
  const [apptDate, setApptDate] = useState(todayISO());
  const [apptTime, setApptTime] = useState('18:00');
  const [remindBeforeMin, setRemindBeforeMin] = useState(0);
  const [reason, setReason] = useState('');

  const load = useCallback(async (silent = false) => {
    if (!familyId) {
      if (!familyLoading) setLoading(false);
      return;
    }
    const key = `appointments:${familyId}`;
    if (!getCached(key)) {
      const disk = await readCache<ApptSnap>(key);
      if (disk) {
        setItems(disk.items);
        setDoctors(disk.doctors);
        setLoading(false);
      } else if (!silent) {
        setLoading(true);
      }
    }
    try {
      const [appts, docs] = await Promise.all([
        api.get<ListResponse<Appointment>>(`/families/${familyId}/appointments`),
        api.get<ListResponse<Doctor>>(`/families/${familyId}/doctors`),
      ]);
      const snap: ApptSnap = { items: appts.items ?? [], doctors: docs.items ?? [] };
      setCache(key, snap);
      setItems(snap.items); setDoctors(snap.doctors); setError(null);
    } catch (e) { if (!getCached(key)) setError(e); }
    finally { setLoading(false); setRefreshing(false); }
  }, [familyId, familyLoading]);

  useFocusEffect(useCallback(() => { void load(true); }, [load]));

  useEffect(() => {
    return subscribe((evt) => {
      if (
        (evt.type === 'alert:appointment' ||
          evt.type === 'alert:appointment:updated' ||
          (evt.type === 'alert:voice_notice' && evt.noticeKind === 'APPOINTMENT_CREATED') ||
          evt.type === 'doctor:linked') &&
        evt.familyId === familyId
      ) {
        void load(true);
      }
    });
  }, [subscribe, familyId, load]);

  const startAppCall = async (doctorUserId: number) => {
    if (!familyId || busy) return;
    setBusy(true);
    try {
      const res = await api.post<{ call: ChatCall }>(`/families/${familyId}/calls`, {
        calleeId: doctorUserId,
        callType: 'AUDIO',
      });
      router.push({ pathname: '/call/[id]', params: { id: String(res.call.id) } });
    } catch (e) {
      setToast(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!familyId || !apptDate.trim() || !apptTime.trim()) return;
    setBusy(true);
    try {
      await api.post(`/families/${familyId}/appointments`, {
        doctorId: doctorId ? Number(doctorId) : undefined,
        doctorName: doctorName.trim() || undefined,
        appointmentAt: `${apptDate.trim()} ${apptTime.trim()}`,
        remindBeforeMin,
        reason: reason.trim() || undefined,
      });
      setFormOpen(false);
      setDoctorId('');
      setDoctorName('');
      setApptDate(todayISO());
      setApptTime('18:00');
      setRemindBeforeMin(0);
      setReason('');
      setToast(t('appt.savedFamilyVoice'));
      void refreshUpcoming();
      await load();
    } catch (e) { setToast(errorMessage(e)); }
    finally { setBusy(false); }
  };

  const patch = async (id: number, status: string) => {
    try { await api.patch(`/appointments/${id}`, { status }); void refreshUpcoming(); await load(); }
    catch (e) { setToast(errorMessage(e)); }
  };

  const remove = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    try { await api.del(`/appointments/${deleteTarget.id}`); setDeleteTarget(null); void refreshUpcoming(); await load(); }
    catch (e) { setToast(errorMessage(e)); setDeleteTarget(null); }
    finally { setBusy(false); }
  };

  if (familyLoading && !familyId) return <Screen><Loading /></Screen>;
  if (!familyId) return <Screen><EmptyCard icon="people-outline" title={t('home.noFamily')} /></Screen>;
  if (loading && items.length === 0) return <Screen><Loading /></Screen>;
  if (error && items.length === 0) return <Screen><ErrorView error={error} retry={() => load()} /></Screen>;

  const upcoming = items.filter((a) => a.status === 'SCHEDULED');
  const past = items.filter((a) => a.status !== 'SCHEDULED');

  return (
    <Screen scroll={false} padded={false}>
      <FeatureHeader title={t('appt.title')} subtitle="Doctor visits and reminders" icon="calendar" tone="blue" refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(true); }} action={{ label: t('appt.add'), icon: 'add', onPress: () => setFormOpen(true) }} />
      <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxl }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(true); }} tintColor="#6D28D9" />}>
        {toast && <Card style={{ backgroundColor: colors.successLight, marginBottom: spacing.md }}><T color="#047857" bold>{toast}</T></Card>}

        <SectionCard title={t('appt.upcoming')} tone="blue">
          {upcoming.length === 0 ? <EmptyCard icon="calendar-outline" title={t('appt.empty')} /> : upcoming.map((a) => {
            const docMatch = a.doctorId ? doctors.find((d) => d.id === a.doctorId) : undefined;
            const docName = a.doctorName ?? docMatch?.name ?? t('appt.doctor');
            const docPhone = a.doctorPhone ?? docMatch?.phone ?? null;
            const docUserId = a.doctorUserId ?? docMatch?.doctorUserId ?? null;
            return (
              <Card key={a.id}>
                <View style={styles.cardTopRow}>
                  <View style={styles.cardHeadLeft}>
                    <T bold size="md" numberOfLines={2}>{docName}</T>
                    <View style={styles.timeMetaRow}>
                      <T size="sm" color={colors.primary} bold style={styles.flexShrink1}>
                        {formatDateTime(a.appointmentAt)}
                      </T>
                      <LiveScheduleCountdown dateTime={a.appointmentAt} />
                    </View>
                  </View>
                  <View style={styles.badgeWrap}>
                    <Badge label={t(`appt.status.${a.status}` as never)} tone="info" />
                  </View>
                </View>
                {a.hospital && <InfoRow icon="business" label={t('appt.hospital')} value={a.hospital} tone="blue" />}
                {a.reason && <InfoRow icon="clipboard" label={t('appt.reason')} value={a.reason} tone="blue" />}
                {(docPhone || docUserId) && (
                  <View style={styles.actionRowWrap}>
                    {docPhone && (
                      <Button
                        title={t('appt.callDoctor')}
                        variant="primary"
                        size="sm"
                        icon="call"
                        onPress={() => { void Linking.openURL(`tel:${docPhone}`); }}
                        style={styles.actionBtnFlex}
                      />
                    )}
                    {docUserId && (
                      <Button
                        title={t('appt.inAppCallDoctor')}
                        variant="secondary"
                        size="sm"
                        icon="call-outline"
                        onPress={() => { void startAppCall(docUserId); }}
                        style={styles.actionBtnFlex}
                      />
                    )}
                    <Button
                      title={t('appt.openDoctorChat')}
                      variant="secondary"
                      size="sm"
                      icon="chatbubbles"
                      onPress={() => router.push({ pathname: '/chat/[id]', params: { id: docUserId ? String(docUserId) : 'group' } })}
                      style={styles.actionBtnFlex}
                    />
                  </View>
                )}
                <View style={styles.actionRowWrap}>
                  <Button
                    title={t('appt.markCompleted')}
                    variant="success"
                    size="sm"
                    icon="checkmark"
                    onPress={() => patch(a.id, 'COMPLETED')}
                    style={styles.actionBtnFlex}
                  />
                  <Button
                    title={t('appt.markCancelled')}
                    variant="secondary"
                    size="sm"
                    onPress={() => patch(a.id, 'CANCELLED')}
                    style={styles.actionBtnFlex}
                  />
                </View>
              </Card>
            );
          })}
        </SectionCard>

        <SectionCard title={t('appt.past')}>
          {past.length === 0 ? <EmptyCard icon="time-outline" title={t('appt.empty')} /> : past.map((a) => (
            <Card key={a.id}>
              <View style={styles.pastTopRow}>
                <T bold numberOfLines={2} style={styles.pastDocName}>{a.doctorName ?? t('appt.doctor')}</T>
                <View style={styles.badgeWrap}>
                  <Badge label={t(`appt.status.${a.status}` as never)} tone={a.status === 'COMPLETED' ? 'success' : 'neutral'} />
                </View>
              </View>
              <T size="sm" color={colors.textMuted} style={{ marginTop: 4 }}>{formatDateTime(a.appointmentAt)}</T>
              <View style={styles.actionRowWrap}>
                <Button title={t('appt.markScheduled')} variant="secondary" size="sm" onPress={() => patch(a.id, 'SCHEDULED')} style={styles.actionBtnFlex} />
                <Button title={t('common.delete')} variant="danger" size="sm" icon="trash" onPress={() => setDeleteTarget(a)} style={styles.actionBtnFlex} />
              </View>
            </Card>
          ))}
        </SectionCard>
      </ScrollView>

      <Modal visible={formOpen} transparent animationType="fade" onRequestClose={() => setFormOpen(false)}>
        <View style={styles.modalOverlay}>
          <ScrollView contentContainerStyle={styles.modalScroll} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            <Card style={styles.modalCard}>
              <T size="lg" bold style={{ marginBottom: spacing.md }}>{t('appt.add')}</T>
              {doctors.length > 0 && (
                <Select
                  label={t('appt.pickDoctor')}
                  value={doctorId}
                  onChange={(v) => {
                    setDoctorId(v);
                    const picked = doctors.find((d) => String(d.id) === v);
                    if (picked) setDoctorName(picked.name);
                  }}
                  options={[{ value: '', label: t('common.none') }, ...doctors.map((d) => ({ value: String(d.id), label: d.doctorUserId ? `${d.name} (${t('doc.linkedBadge')})` : d.name }))]}
                />
              )}
              <Input label={t('appt.freeDoctor')} value={doctorName} onChangeText={setDoctorName} icon="person-outline" />
              <DateField label={t('common.date')} value={apptDate} onChange={setApptDate} />
              <TimeField
                label={t('common.time')}
                value={apptTime}
                targetDate={apptDate}
                onChange={setApptTime}
                onTimerDateChange={setApptDate}
              />
              <T size="sm" semibold color={colors.textSecondary} style={{ marginBottom: 6 }}>
                {t('appt.remindBefore')}
              </T>
              <View style={styles.remindRow}>
                {REMIND_OPTIONS.map((opt) => {
                  const active = remindBeforeMin === opt.minutes;
                  return (
                    <Pressable
                      key={opt.minutes}
                      onPress={() => setRemindBeforeMin(opt.minutes)}
                      style={[styles.remindChip, active && styles.remindChipActive]}
                    >
                      <T size="xs" bold={active} color={active ? colors.primaryDark : colors.textMuted}>
                        {t(opt.labelKey)}
                      </T>
                    </Pressable>
                  );
                })}
              </View>
              <Input label={t('appt.reason')} value={reason} onChangeText={setReason} multiline icon="create-outline" />
              <Button title={t('common.save')} onPress={save} loading={busy} full />
              <Button title={t('common.cancel')} variant="ghost" onPress={() => setFormOpen(false)} full style={{ marginTop: spacing.sm }} />
            </Card>
          </ScrollView>
        </View>
      </Modal>

      <ConfirmDialog visible={!!deleteTarget} title={t('appt.deleteConfirm')} message={t('common.deleteConfirm')} danger confirmLabel={t('common.delete')} onConfirm={remove} onCancel={() => setDeleteTarget(null)} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  cardTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: spacing.sm,
    minWidth: 0,
  },
  cardHeadLeft: {
    flex: 1,
    minWidth: 0,
  },
  pastTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: spacing.sm,
    minWidth: 0,
  },
  pastDocName: {
    flex: 1,
    minWidth: 0,
  },
  badgeWrap: {
    flexShrink: 0,
    maxWidth: '44%',
  },
  timeMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
    marginTop: 4,
  },
  flexShrink1: {
    flexShrink: 1,
  },
  actionRowWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  actionBtnFlex: {
    flexGrow: 1,
    flexBasis: '45%',
    minWidth: 120,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: colors.overlay,
    justifyContent: 'center',
    padding: spacing.lg,
  },
  modalScroll: {
    flexGrow: 1,
    justifyContent: 'center',
  },
  modalCard: {
    width: '100%',
    maxWidth: MODAL_MAX_WIDTH,
    alignSelf: 'center',
    marginBottom: 0,
  },
  remindRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: spacing.md,
  },
  remindChip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  remindChipActive: {
    borderColor: colors.primary,
    backgroundColor: colors.primaryLight,
  },
});
