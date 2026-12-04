import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import { Linking, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, Switch, View } from 'react-native';

import { DateField, LiveScheduleCountdown, TimeField } from '../components/DateTimePickers';
import { EmptyCard, FeatureHeader, InfoRow } from '../components/FeatureShell';
import { Badge, Button, Card, ConfirmDialog, ErrorView, Input, Loading, Screen, T } from '../components/ui';
import { api, errorMessage } from '../lib/api';
import { getCached, readCache, setCache } from '../lib/cache';
import { useFamily } from '../lib/family';
import { formatDateTime, todayISO } from '../lib/format';
import { useLang } from '../lib/lang';
import { useRealtime } from '../lib/realtime';
import { colors, MODAL_MAX_WIDTH, spacing } from '../lib/theme';
import type { Appointment, ChatCall, Doctor, ListResponse } from '../lib/types';

const REMIND_OPTIONS = [
  { minutes: 0, labelKey: 'appt.remindAtTime' },
  { minutes: 15, labelKey: 'appt.remind15' },
  { minutes: 30, labelKey: 'appt.remind30' },
  { minutes: 60, labelKey: 'appt.remind60' },
];

export default function DoctorsScreen() {
  const { familyId, loading: familyLoading } = useFamily();
  const { subscribe, onlineUserIds } = useRealtime();
  const { t } = useLang();
  const cacheKey = familyId ? `doctors:${familyId}` : '';
  const initial = cacheKey ? getCached<Doctor[]>(cacheKey) : undefined;
  const [items, setItems] = useState<Doctor[]>(initial ?? []);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [loading, setLoading] = useState(!initial);
  const [error, setError] = useState<unknown>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [scheduleDoc, setScheduleDoc] = useState<Doctor | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Doctor | null>(null);

  const [name, setName] = useState('');
  const [specialty, setSpecialty] = useState('');
  const [hospital, setHospital] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [includeAppt, setIncludeAppt] = useState(true);
  const [apptDate, setApptDate] = useState(todayISO());
  const [apptTime, setApptTime] = useState('18:00');
  const [remindBeforeMin, setRemindBeforeMin] = useState(0);
  const [apptReason, setApptReason] = useState('');

  const load = useCallback(async (silent = false) => {
    if (!familyId) {
      if (!familyLoading) setLoading(false);
      return;
    }
    const key = `doctors:${familyId}`;
    if (!getCached(key)) {
      const disk = await readCache<Doctor[]>(key);
      if (disk) { setItems(disk); setLoading(false); }
      else if (!silent) setLoading(true);
    }
    try {
      const [res, apptRes] = await Promise.all([
        api.get<ListResponse<Doctor>>(`/families/${familyId}/doctors`),
        api.get<ListResponse<Appointment>>(`/families/${familyId}/appointments?status=SCHEDULED`),
      ]);
      const next = res.items ?? [];
      setCache(key, next);
      setItems(next);
      setAppointments(apptRes.items ?? []);
      setError(null);
    } catch (e) { if (!getCached(key)) setError(e); }
    finally { setLoading(false); setRefreshing(false); }
  }, [familyId, familyLoading]);

  useFocusEffect(useCallback(() => { void load(true); }, [load]));

  useEffect(() => {
    return subscribe((evt) => {
      if (
        (evt.type === 'doctor:linked' ||
          evt.type === 'alert:appointment' ||
          evt.type === 'alert:appointment:updated' ||
          (evt.type === 'alert:voice_notice' && evt.noticeKind === 'APPOINTMENT_CREATED')) &&
        evt.familyId === familyId
      ) {
        void load(true);
      }
    });
  }, [subscribe, familyId, load]);

  const openAddDoctorModal = () => {
    setScheduleDoc(null);
    setIncludeAppt(true);
    setApptDate(todayISO());
    setApptTime('18:00');
    setRemindBeforeMin(0);
    setApptReason('');
    setFormOpen(true);
  };

  const openQuickScheduleForDoctor = (doc: Doctor) => {
    setScheduleDoc(doc);
    setApptDate(todayISO());
    setApptTime('18:00');
    setRemindBeforeMin(0);
    setApptReason('');
  };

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
    if (!familyId || !name.trim()) return;
    setBusy(true);
    try {
      const createdDoc = await api.post<Doctor>(`/families/${familyId}/doctors`, {
        name: name.trim(),
        specialty: specialty.trim() || undefined,
        hospital: hospital.trim() || undefined,
        phone: phone.trim() || undefined,
        email: email.trim() || undefined,
      });
      if (includeAppt && apptDate.trim() && apptTime.trim()) {
        await api.post(`/families/${familyId}/appointments`, {
          doctorId: createdDoc.id,
          doctorName: createdDoc.name,
          hospital: hospital.trim() || undefined,
          appointmentAt: `${apptDate.trim()} ${apptTime.trim()}`,
          remindBeforeMin,
          reason: apptReason.trim() || undefined,
        });
        setToast(t('doc.savedFamilyVoice'));
      } else {
        setToast(t('common.saved'));
      }
      setFormOpen(false);
      setName(''); setSpecialty(''); setHospital(''); setPhone(''); setEmail(''); setApptReason('');
      await load();
    } catch (e) { setToast(errorMessage(e)); }
    finally { setBusy(false); }
  };

  const saveQuickSchedule = async () => {
    if (!familyId || !scheduleDoc || !apptDate.trim() || !apptTime.trim()) return;
    setBusy(true);
    try {
      await api.post(`/families/${familyId}/appointments`, {
        doctorId: scheduleDoc.id,
        doctorName: scheduleDoc.name,
        hospital: scheduleDoc.hospital ?? undefined,
        appointmentAt: `${apptDate.trim()} ${apptTime.trim()}`,
        remindBeforeMin,
        reason: apptReason.trim() || undefined,
      });
      setScheduleDoc(null);
      setApptReason('');
      setToast(t('appt.savedFamilyVoice'));
      await load();
    } catch (e) { setToast(errorMessage(e)); }
    finally { setBusy(false); }
  };

  const remove = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    try { await api.del(`/doctors/${deleteTarget.id}`); setDeleteTarget(null); await load(); }
    catch (e) { setToast(errorMessage(e)); setDeleteTarget(null); }
    finally { setBusy(false); }
  };

  if (familyLoading && !familyId) return <Screen><Loading /></Screen>;
  if (!familyId) return <Screen><EmptyCard icon="people-outline" title={t('home.noFamily')} /></Screen>;
  if (loading && items.length === 0) return <Screen><Loading /></Screen>;
  if (error && items.length === 0) return <Screen><ErrorView error={error} retry={() => load()} /></Screen>;

  return (
    <Screen scroll={false} padded={false}>
      <FeatureHeader title={t('doc.title')} subtitle="Doctors, clinics & appointment timers" icon="medkit" tone="teal" refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(true); }} action={{ label: t('doc.add'), icon: 'add', onPress: openAddDoctorModal }} />
      <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxl }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(true); }} tintColor="#6D28D9" />}>
        {toast && <Card style={{ backgroundColor: colors.successLight, marginBottom: spacing.md }}><T color="#047857" bold>{toast}</T></Card>}
        {items.length === 0 ? <EmptyCard icon="medkit-outline" title={t('doc.empty')} subtitle="Add a doctor & set appointment timer" /> : items.map((d) => {
          const isOnline = Boolean(d.doctorUserId && onlineUserIds.includes(d.doctorUserId));
          const docAppts = appointments
            .filter((a) => a.doctorId === d.id)
            .sort((a, b) => String(a.appointmentAt).localeCompare(String(b.appointmentAt)));
          const nextAppt = docAppts[0];
          return (
            <Card key={d.id}>
              <View style={styles.docHeadRow}>
                <View style={styles.docIconBox}>
                  <Ionicons name="medkit" size={22} color="#0F766E" />
                </View>
                <View style={styles.docHeadInfo}>
                  <T bold size="md" numberOfLines={2}>{d.name}</T>
                  {d.specialty && <T size="sm" color={colors.textMuted} numberOfLines={2}>{d.specialty}</T>}
                  {d.doctorUserId && (
                    <View style={styles.badgeWrap}>
                      <Badge label={isOnline ? `${t('doc.linkedBadge')} · ${t('chat.online')}` : t('doc.linkedBadge')} tone="success" />
                    </View>
                  )}
                </View>
                <Pressable
                  onPress={() => setDeleteTarget(d)}
                  hitSlop={8}
                  style={({ pressed }) => [styles.deleteIconBtn, pressed && { opacity: 0.7 }]}
                  accessibilityRole="button"
                  accessibilityLabel={t('common.delete')}
                >
                  <Ionicons name="trash-outline" size={18} color={colors.danger} />
                </Pressable>
              </View>
              {d.hospital && <InfoRow icon="business" label={t('doc.hospital')} value={d.hospital} tone="teal" />}
              {d.email && <InfoRow icon="mail" label={t('doc.email')} value={d.email} tone="teal" />}
              {d.phone && <InfoRow icon="call" label={t('common.phone')} value={d.phone} tone="teal" />}

              {nextAppt && (
                <View style={styles.nextApptBar}>
                  <Ionicons name="alarm" size={16} color={colors.info} style={{ flexShrink: 0 }} />
                  <T size="xs" bold color={colors.text} style={styles.nextApptTime}>
                    {formatDateTime(nextAppt.appointmentAt)}
                  </T>
                  <LiveScheduleCountdown dateTime={nextAppt.appointmentAt} />
                </View>
              )}

              <View style={styles.actionRowWrap}>
                <Button
                  title={t('doc.bookApptBtn')}
                  variant="secondary"
                  size="sm"
                  icon="time-outline"
                  onPress={() => openQuickScheduleForDoctor(d)}
                  style={styles.actionBtnFlex}
                />
                {d.doctorUserId && (
                  <Button
                    title={t('doc.chatBtn')}
                    variant="primary"
                    size="sm"
                    icon="chatbubbles"
                    onPress={() => router.push({ pathname: '/chat/[id]', params: { id: String(d.doctorUserId) } })}
                    style={styles.actionBtnFlex}
                  />
                )}
                {d.doctorUserId && (
                  <Button
                    title={t('appt.inAppCallDoctor')}
                    variant="secondary"
                    size="sm"
                    icon="call"
                    onPress={() => { void startAppCall(d.doctorUserId!); }}
                    style={styles.actionBtnFlex}
                  />
                )}
                {d.phone && (
                  <Button
                    title={t('appt.callDoctor')}
                    variant="secondary"
                    size="sm"
                    icon="call-outline"
                    onPress={() => { void Linking.openURL(`tel:${d.phone}`); }}
                    style={styles.actionBtnFlex}
                  />
                )}
              </View>
            </Card>
          );
        })}
      </ScrollView>

      {/* Add Doctor + Optional Appointment Date & Clock Timer */}
      <Modal visible={formOpen} transparent animationType="fade" onRequestClose={() => setFormOpen(false)}>
        <View style={styles.modalOverlay}>
          <ScrollView contentContainerStyle={styles.modalScroll} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            <Card style={styles.modalCard}>
              <T size="lg" bold style={{ marginBottom: spacing.md }}>{t('doc.add')}</T>
              <Input label={t('common.name')} value={name} onChangeText={setName} icon="person-outline" />
              <Input label={t('doc.specialty')} value={specialty} onChangeText={setSpecialty} icon="medkit-outline" />
              <Input label={t('doc.hospital')} value={hospital} onChangeText={setHospital} icon="business-outline" />
              <Input label={t('common.phone')} value={phone} onChangeText={setPhone} keyboardType="phone-pad" icon="call-outline" />
              <Input
                label={`${t('doc.email')} (${t('common.optional')})`}
                value={email}
                onChangeText={setEmail}
                keyboardType="email-address"
                autoCapitalize="none"
                icon="mail-outline"
              />
              <T size="xs" color={colors.textMuted} style={{ marginBottom: spacing.md }}>
                {t('doc.linkHint')}
              </T>

              {/* Toggle to also schedule appointment time right inside Add Doctor */}
              <View style={styles.toggleBanner}>
                <T size="sm" bold color={colors.primaryDark} style={styles.toggleLabel}>
                  {t('doc.bookApptToggle')}
                </T>
                <Switch
                  value={includeAppt}
                  onValueChange={setIncludeAppt}
                  trackColor={{ false: colors.borderStrong, true: colors.primary }}
                />
              </View>

              {includeAppt && (
                <View>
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
                  <Input label={`${t('appt.reason')} (${t('common.optional')})`} value={apptReason} onChangeText={setApptReason} icon="create-outline" />
                </View>
              )}

              <Button title={t('common.save')} onPress={save} loading={busy} full />
              <Button title={t('common.cancel')} variant="ghost" onPress={() => setFormOpen(false)} full style={{ marginTop: spacing.sm }} />
            </Card>
          </ScrollView>
        </View>
      </Modal>

      {/* Quick Schedule Appointment Time on an existing Doctor */}
      <Modal visible={Boolean(scheduleDoc)} transparent animationType="fade" onRequestClose={() => setScheduleDoc(null)}>
        <View style={styles.modalOverlay}>
          <ScrollView contentContainerStyle={styles.modalScroll} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            <Card style={styles.modalCard}>
              <T size="lg" bold style={{ marginBottom: 4 }}>{t('appt.add')}</T>
              <T size="sm" color={colors.primaryDark} bold numberOfLines={2} style={{ marginBottom: spacing.md }}>
                {scheduleDoc?.name}
              </T>
              <DateField label={t('common.date')} value={apptDate} onChange={setApptDate} />
              <TimeField
                label={t('common.time')}
                value={apptTime}
                targetDate={apptDate}
                onChange={setApptTime}
                onTimerDateChange={setApptDate}
              />
              <Input label={`${t('appt.reason')} (${t('common.optional')})`} value={apptReason} onChangeText={setApptReason} icon="create-outline" />
              <Button title={t('common.save')} onPress={saveQuickSchedule} loading={busy} full />
              <Button title={t('common.cancel')} variant="ghost" onPress={() => setScheduleDoc(null)} full style={{ marginTop: spacing.sm }} />
            </Card>
          </ScrollView>
        </View>
      </Modal>

      <ConfirmDialog visible={!!deleteTarget} title={t('doc.deleteConfirm')} message={t('common.deleteConfirm')} danger confirmLabel={t('common.delete')} onConfirm={remove} onCancel={() => setDeleteTarget(null)} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  docHeadRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    minWidth: 0,
  },
  docIconBox: {
    width: 48,
    height: 48,
    borderRadius: 16,
    backgroundColor: '#CCFBF1',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  docHeadInfo: {
    flex: 1,
    minWidth: 0,
  },
  badgeWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 4,
  },
  deleteIconBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: colors.dangerLight,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  nextApptBar: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.sm,
    padding: spacing.sm,
    borderRadius: 12,
    backgroundColor: colors.infoLight,
    minWidth: 0,
  },
  nextApptTime: {
    flexShrink: 1,
    minWidth: 0,
  },
  actionRowWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.md,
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
  toggleBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: 12,
    backgroundColor: colors.primarySoft,
    marginBottom: spacing.md,
  },
  toggleLabel: {
    flex: 1,
    minWidth: 0,
    marginRight: spacing.sm,
  },
  remindRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: spacing.md,
  },
  remindChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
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
