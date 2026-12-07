import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import React, { useCallback, useState } from 'react';
import { Pressable, RefreshControl, StyleSheet, View } from 'react-native';

import { DateField, TimeField } from '../../components/DateTimePickers';
import { MedicinePhotoModal, MedicinePhotoPicker, MedicineThumb } from '../../components/MedicineMedia';
import {
  Badge,
  Banner,
  Button,
  Card,
  ConfirmDialog,
  ErrorView,
  Input,
  Loading,
  ModalSheet,
  PageHeader,
  Screen,
  SectionTitle,
  Select,
  T,
} from '../../components/ui';
import { api, errorMessage } from '../../lib/api';
import { useBackgroundReminders } from '../../lib/backgroundReminders';
import { useFamily } from '../../lib/family';
import { todayISO, WEEKDAYS } from '../../lib/format';
import { useLang } from '../../lib/lang';
import { uploadMedicineImage, type PickedMedicineImage } from '../../lib/medicinePhoto';
import { colors, spacing } from '../../lib/theme';
import type { Medicine } from '../../lib/types';

interface Detail {
  medicine: Medicine;
  schedules: {
    id: number;
    label?: string | null;
    timeOfDay: string;
    recurrence: string;
    weekdays?: number[] | null;
    startDate?: string | null;
    endDate?: string | null;
    status?: string;
  }[];
}

export default function MedicineDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { familyId } = useFamily();
  const { refreshUpcoming } = useBackgroundReminders();
  const { t } = useLang();
  const [detail, setDetail] = useState<Detail | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [zoomOpen, setZoomOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const [name, setName] = useState('');
  const [dosage, setDosage] = useState('');
  const [instructions, setInstructions] = useState('');
  const [foodNote, setFoodNote] = useState('ANY');
  const [doctorName, setDoctorName] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [pickedPhoto, setPickedPhoto] = useState<PickedMedicineImage | null>(null);
  const [photoRemoved, setPhotoRemoved] = useState(false);

  const [schedTime, setSchedTime] = useState('08:00');
  const [schedRecurrence, setSchedRecurrence] = useState('DAILY');
  const [schedWeekdays, setSchedWeekdays] = useState<number[]>([1, 2, 3, 4, 5, 6, 7]);
  const [schedStartDate, setSchedStartDate] = useState(() => todayISO());
  const [schedEndDate, setSchedEndDate] = useState('');

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await api.get<Detail>(`/medicines/${id}`);
      setDetail(res);
      setName(res.medicine.name ?? '');
      setDosage(res.medicine.dosage ?? '');
      setInstructions(res.medicine.instructions ?? '');
      setFoodNote(res.medicine.foodNote ?? 'ANY');
      setDoctorName(res.medicine.doctorName ?? '');
      setStartDate(res.medicine.startDate ? String(res.medicine.startDate).slice(0, 10) : '');
      setEndDate(res.medicine.endDate ? String(res.medicine.endDate).slice(0, 10) : '');
      setPickedPhoto(null);
      setPhotoRemoved(false);
      setError(null);
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [id]);

  useFocusEffect(
    useCallback(() => {
      void load(true);
    }, [load])
  );

  const patch = async (body: Record<string, unknown>) => {
    setErr(null);
    setSaving(true);
    try {
      await api.patch(`/medicines/${id}`, body);
      setToast(t('common.saved'));
      await load(true);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const saveEdit = async () => {
    if (!name.trim()) {
      setErr(t('common.required'));
      return;
    }
    setSaving(true);
    setErr(null);
    try {
      let nextImageUrl: string | null | undefined;
      if (pickedPhoto && (detail?.medicine.familyId ?? familyId)) {
        nextImageUrl = await uploadMedicineImage((detail?.medicine.familyId ?? familyId)!, pickedPhoto);
      } else if (photoRemoved) {
        nextImageUrl = null;
      }

      const payload: Record<string, unknown> = {
        name: name.trim(),
        dosage: dosage.trim() || undefined,
        instructions: instructions.trim() || undefined,
        foodNote,
        doctorName: doctorName.trim() || undefined,
        startDate: startDate.trim() || undefined,
        endDate: endDate.trim() || null,
      };
      if (nextImageUrl !== undefined) {
        payload.imageUrl = nextImageUrl;
      }

      await api.patch(`/medicines/${id}`, payload);
      setEditOpen(false);
      setToast(t('common.saved'));
      await load(true);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const toggleStatus = async () => {
    const next = detail?.medicine.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE';
    await patch({ status: next });
  };

  const addSchedule = async () => {
    setErr(null);
    try {
      await api.post(`/medicines/${id}/schedules`, {
        timeOfDay: schedTime,
        recurrence: schedRecurrence,
        weekdays: schedRecurrence === 'CUSTOM' ? schedWeekdays : undefined,
        startDate: schedStartDate || todayISO(),
        endDate: schedEndDate || undefined,
      });
      setScheduleOpen(false);
      setSchedEndDate('');
      setToast(t('common.saved'));
      void refreshUpcoming();
      await load(true);
    } catch (e) {
      setErr(errorMessage(e));
    }
  };

  const toggleSchedWeekday = (day: number) => {
    setSchedWeekdays((curr) => (curr.includes(day) ? (curr.length > 1 ? curr.filter((d) => d !== day) : curr) : [...curr, day]));
  };

  const deleteSchedule = async (sid: number) => {
    try {
      await api.del(`/schedules/${sid}`);
      void refreshUpcoming();
      await load(true);
    } catch (e) {
      setErr(errorMessage(e));
    }
  };

  const removeMedicine = async () => {
    setDeleteOpen(false);
    try {
      await api.del(`/medicines/${id}`);
      router.back();
    } catch (e) {
      setErr(errorMessage(e));
    }
  };

  if (loading && !detail) return <Screen><PageHeader title={t('med.detailTitle')} /><Loading /></Screen>;
  if ((error || !detail) && !detail) return <Screen><PageHeader title={t('med.detailTitle')} /><ErrorView error={error} retry={() => load()} /></Screen>;

  const m = detail.medicine;

  return (
    <Screen refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(true); }} tintColor={colors.primary} />}>
      <PageHeader title={t('med.detailTitle')} refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(true); }} />

      {toast && <Banner message={toast} tone="success" onDismiss={() => setToast(null)} />}
      {err && <Banner message={err} tone="danger" onDismiss={() => setErr(null)} />}

      {/* Medicine Summary Card with Photo Thumbnail & Tap-to-Zoom */}
      <Card accent={m.status === 'ACTIVE' ? colors.success : colors.warning}>
        <View style={styles.heroTop}>
          <MedicineThumb
            imageUrl={m.imageUrl}
            size={68}
            onPress={m.imageUrl ? () => setZoomOpen(true) : undefined}
          />
          <View style={styles.heroTitleWrap}>
            <T size="xl" bold>{m.name}</T>
            <T size="sm" color={colors.textMuted} style={{ marginTop: 2 }}>
              {m.dosage ?? '-'}
            </T>
            <Pressable onPress={() => setEditOpen(true)} style={styles.photoChipBtn}>
              <Ionicons name="camera-outline" size={13} color={colors.primaryDark} />
              <T size="xs" bold color={colors.primaryDark}>
                {m.imageUrl ? t('med.changePhoto') : t('med.addPhoto')}
              </T>
            </Pressable>
          </View>
        </View>
        <View style={styles.heroBadgeWrap}>
          <Badge
            label={t(`med.${String(m.status ?? 'ACTIVE').toLowerCase()}` as never)}
            tone={m.status === 'ACTIVE' ? 'success' : 'warning'}
          />
          {m.foodNote ? (
            <Badge
              label={t(
                ({
                  AFTER_FOOD: 'med.foodAfter',
                  BEFORE_FOOD: 'med.foodBefore',
                  WITH_FOOD: 'med.foodWith',
                  ANY: 'med.foodAny',
                }[m.foodNote] ?? 'med.foodAny') as never,
              )}
              tone="info"
            />
          ) : null}
        </View>
      </Card>

      {/* Details Card — clean wrapping */}
      <Card>
        <View style={styles.detailRow}>
          <T size="sm" color={colors.textMuted} style={styles.detailLabel}>{t('med.dosage')}</T>
          <T bold style={styles.detailValue}>{m.dosage ?? '-'}</T>
        </View>
        {m.instructions ? (
          <View style={styles.detailCol}>
            <T size="sm" color={colors.textMuted}>{t('med.instructions')}</T>
            <T style={{ marginTop: 4 }}>{m.instructions}</T>
          </View>
        ) : null}
        {m.doctorName ? (
          <View style={styles.detailRow}>
            <T size="sm" color={colors.textMuted} style={styles.detailLabel}>{t('med.doctorName')}</T>
            <T bold style={styles.detailValue}>{m.doctorName}</T>
          </View>
        ) : null}
        {m.startDate ? (
          <View style={[styles.detailRow, !m.endDate && { borderBottomWidth: 0 }]}>
            <T size="sm" color={colors.textMuted} style={styles.detailLabel}>{t('med.startDate')}</T>
            <T bold style={styles.detailValue}>{String(m.startDate).slice(0, 10)}</T>
          </View>
        ) : null}
        {m.endDate ? (
          <View style={[styles.detailRow, { borderBottomWidth: 0 }]}>
            <T size="sm" color={colors.textMuted} style={styles.detailLabel}>{t('med.endDate')}</T>
            <T bold style={styles.detailValue}>{String(m.endDate).slice(0, 10)}</T>
          </View>
        ) : null}
      </Card>

      <View style={styles.btnRow}>
        <Button title={t('common.edit')} variant="outline" icon="create-outline" onPress={() => setEditOpen(true)} style={{ flex: 1 }} />
        <Button
          title={t(m.status === 'ACTIVE' ? 'med.pause' : 'med.resume')}
          variant="secondary"
          icon={m.status === 'ACTIVE' ? 'pause' : 'play'}
          onPress={toggleStatus}
          style={{ flex: 1 }}
        />
      </View>

      <SectionTitle
        title={t('med.schedules')}
        action={{
          label: t('med.addSchedule'),
          onPress: () => {
            setSchedStartDate(todayISO());
            setScheduleOpen(true);
          },
        }}
      />
      {detail.schedules.length === 0 ? (
        <Card><T color={colors.textMuted}>{t('med.noAccess')}</T></Card>
      ) : (
        detail.schedules.map((s) => (
          <Card key={s.id}>
            <View style={styles.schedRow}>
              <View style={styles.timeBox}>
                <Ionicons name="time-outline" size={16} color={colors.primary} />
                <T size="sm" bold color={colors.primaryDark}>{s.timeOfDay.slice(0, 5)}</T>
              </View>
              <View style={styles.schedInfo}>
                <T bold numberOfLines={1}>{s.label || t('common.time')}</T>
                <T size="xs" color={colors.textMuted}>
                  {t(`med.${s.recurrence.toLowerCase()}` as never)}
                  {s.startDate ? ` · ${String(s.startDate).slice(0, 10)}` : ''}
                  {s.endDate ? ` → ${String(s.endDate).slice(0, 10)}` : ''}
                </T>
              </View>
              <Pressable onPress={() => deleteSchedule(s.id)} hitSlop={8} style={styles.trashBtn}>
                <Ionicons name="trash-outline" size={18} color={colors.danger} />
              </Pressable>
            </View>
            <View style={styles.schedBadgeRow}>
              <Badge label={t(`med.${String(s.status ?? 'ACTIVE').toLowerCase()}` as never)} tone={s.status === 'ACTIVE' ? 'success' : 'warning'} />
            </View>
          </Card>
        ))
      )}

      <Button
        title={t('med.deleteMedicine')}
        variant="danger"
        icon="trash"
        onPress={() => setDeleteOpen(true)}
        full
        style={{ marginTop: spacing.xl }}
      />
      <View style={{ height: spacing.xxl }} />

      <ModalSheet visible={editOpen} onClose={() => setEditOpen(false)} title={t('med.editTitle')}>
        <MedicinePhotoPicker
          picked={pickedPhoto}
          existingUrl={m.imageUrl}
          removed={photoRemoved}
          onPick={(img) => {
            setPickedPhoto(img);
            setPhotoRemoved(false);
          }}
          onRemove={() => {
            setPickedPhoto(null);
            setPhotoRemoved(true);
          }}
          onError={(msg) => setErr(msg)}
          busy={saving}
        />
        <Input label={t('med.medicineName')} value={name} onChangeText={setName} />
        <Input label={t('med.dosage')} value={dosage} onChangeText={setDosage} />
        <Input label={t('med.instructions')} value={instructions} onChangeText={setInstructions} multiline />
        <Select
          label={t('med.foodNote')}
          value={foodNote}
          onChange={setFoodNote}
          options={[
            { value: 'ANY', label: t('med.foodAny') },
            { value: 'BEFORE_FOOD', label: t('med.foodBefore') },
            { value: 'AFTER_FOOD', label: t('med.foodAfter') },
            { value: 'WITH_FOOD', label: t('med.foodWith') },
          ]}
        />
        <Input label={t('med.doctorName')} value={doctorName} onChangeText={setDoctorName} />
        <DateField label={t('med.startDate')} value={startDate} onChange={setStartDate} />
        <DateField label={t('med.endDate')} value={endDate} optional placeholder="Optional" onChange={setEndDate} />
        <Button title={t('common.save')} icon="checkmark" loading={saving} onPress={() => void saveEdit()} full />
        <Button title={t('common.cancel')} variant="ghost" onPress={() => setEditOpen(false)} full style={{ marginTop: spacing.sm }} />
      </ModalSheet>

      <ModalSheet visible={scheduleOpen} onClose={() => setScheduleOpen(false)} title={t('med.addSchedule')}>
        <TimeField label={t('common.time')} value={schedTime} targetDate={schedStartDate} onChange={setSchedTime} onTimerDateChange={setSchedStartDate} />
        <Select
          label={t('med.recurrence')}
          value={schedRecurrence}
          onChange={setSchedRecurrence}
          options={[
            { value: 'DAILY', label: t('med.daily') },
            { value: 'WEEKDAYS', label: t('med.weekdaysOnly') },
            { value: 'CUSTOM', label: t('med.custom') },
          ]}
        />
        {schedRecurrence === 'CUSTOM' && (
          <View style={styles.weekdays}>
            {WEEKDAYS.map((label, i) => {
              const active = schedWeekdays.includes(i + 1);
              return (
                <Pressable
                  key={label}
                  onPress={() => toggleSchedWeekday(i + 1)}
                  style={[styles.dayPill, active ? styles.dayPillActive : styles.dayPillIdle]}
                >
                  <T size="xs" bold color={active ? colors.white : colors.primaryDark}>{label}</T>
                </Pressable>
              );
            })}
          </View>
        )}
        <DateField label={t('med.startDate')} value={schedStartDate} onChange={setSchedStartDate} />
        <DateField label={t('med.endDate')} value={schedEndDate} optional placeholder="Optional" onChange={setSchedEndDate} />
        <Button title={t('common.save')} icon="checkmark" onPress={addSchedule} full />
        <Button title={t('common.cancel')} variant="ghost" onPress={() => setScheduleOpen(false)} full style={{ marginTop: spacing.sm }} />
      </ModalSheet>

      <ConfirmDialog
        visible={deleteOpen}
        title={t('med.deleteMedicine')}
        message={t('common.deleteConfirm')}
        danger
        confirmLabel={t('common.delete')}
        onConfirm={removeMedicine}
        onCancel={() => setDeleteOpen(false)}
      />

      <MedicinePhotoModal
        visible={zoomOpen}
        imageUrl={m.imageUrl}
        title={m.name}
        onClose={() => setZoomOpen(false)}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  heroTop: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md },
  heroTitleWrap: { flex: 1, minWidth: 0 },
  photoChipBtn: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 8,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  heroBadgeWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.md },
  detailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  detailLabel: { flexShrink: 0 },
  detailValue: { flex: 1, textAlign: 'right' },
  detailCol: {
    paddingVertical: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  btnRow: { flexDirection: 'row', gap: spacing.sm, marginBottom: spacing.md },
  schedRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  schedInfo: { flex: 1, minWidth: 0 },
  schedBadgeRow: { flexDirection: 'row', marginTop: spacing.sm },
  timeBox: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: colors.primaryLight, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 12 },
  trashBtn: { width: 34, height: 34, borderRadius: 10, backgroundColor: colors.dangerLight, alignItems: 'center', justifyContent: 'center' },
  weekdays: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginBottom: spacing.md },
  dayPill: { paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderRadius: 999 },
  dayPillActive: { backgroundColor: colors.primary },
  dayPillIdle: { backgroundColor: colors.primaryLight },
});
