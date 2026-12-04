import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { DateField, formatTime12Label, TimeField } from '../../components/DateTimePickers';
import { MedicinePhotoPicker } from '../../components/MedicineMedia';
import { Banner, Button, Card, Input, PageHeader, Screen, SectionTitle, Select, T } from '../../components/ui';
import { api, errorMessage } from '../../lib/api';
import { useFamily } from '../../lib/family';
import { todayISO, WEEKDAYS } from '../../lib/format';
import { useLang } from '../../lib/lang';
import { uploadMedicineImage, type PickedMedicineImage } from '../../lib/medicinePhoto';
import { colors, spacing } from '../../lib/theme';
import type { Doctor, ListResponse, Medicine, Recurrence } from '../../lib/types';

type ScheduleDraft = {
  label: string;
  timeOfDay: string;
  recurrence: Recurrence;
  weekdays: number[];
  startDate: string;
  endDate: string;
};

const FOOD_OPTIONS = [
  { value: 'ANY', key: 'med.foodAny' },
  { value: 'BEFORE_FOOD', key: 'med.foodBefore' },
  { value: 'AFTER_FOOD', key: 'med.foodAfter' },
  { value: 'WITH_FOOD', key: 'med.foodWith' },
] as const;

const TIME_PRESETS = [
  { label: 'Morning', time: '08:00' },
  { label: 'Afternoon', time: '13:00' },
  { label: 'Night', time: '21:00' },
] as const;

export default function AddMedicineScreen() {
  const { familyId, members } = useFamily();
  const { t } = useLang();
  const [name, setName] = useState('');
  const [dosage, setDosage] = useState('');
  const [instructions, setInstructions] = useState('');
  const [foodNote, setFoodNote] = useState('ANY');
  const [doctorName, setDoctorName] = useState('');
  const [savedDoctors, setSavedDoctors] = useState<Doctor[]>([]);
  const [seniorUserId, setSeniorUserId] = useState<number | null>(null);
  const [startDate, setStartDate] = useState(todayISO());
  const [endDate, setEndDate] = useState('');
  const [pickedPhoto, setPickedPhoto] = useState<PickedMedicineImage | null>(null);
  const [schedules, setSchedules] = useState<ScheduleDraft[]>([
    { label: 'Morning', timeOfDay: '08:00', recurrence: 'DAILY', weekdays: [1, 2, 3, 4, 5, 6, 7], startDate: todayISO(), endDate: '' },
  ]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!familyId) return;
    void api
      .get<ListResponse<Doctor>>(`/families/${familyId}/doctors`)
      .then((res) => setSavedDoctors(res.items ?? []))
      .catch(() => { });
  }, [familyId]);

  const addSchedule = () => {
    setSchedules((s) => [...s, { label: '', timeOfDay: '13:00', recurrence: 'DAILY', weekdays: [1, 2, 3, 4, 5, 6, 7], startDate: startDate || todayISO(), endDate: endDate || '' }]);
  };

  const updateSchedule = (index: number, patch: Partial<ScheduleDraft>) => {
    setSchedules((s) => s.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  };

  const toggleWeekday = (index: number, day: number) => {
    const item = schedules[index];
    const next = item.weekdays.includes(day) ? item.weekdays.filter((d) => d !== day) : [...item.weekdays, day];
    updateSchedule(index, { weekdays: next });
  };

  const submit = async () => {
    if (!familyId || !name.trim()) {
      setErr(t('common.required'));
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      let imageUrl: string | undefined;
      if (pickedPhoto) {
        imageUrl = await uploadMedicineImage(familyId, pickedPhoto);
      }

      const med = await api.post<Medicine>(`/families/${familyId}/medicines`, {
        name: name.trim(),
        dosage: dosage.trim() || undefined,
        instructions: instructions.trim() || undefined,
        foodNote,
        doctorName: doctorName.trim() || undefined,
        imageUrl,
        startDate,
        endDate: endDate || undefined,
        seniorUserId: seniorUserId ?? undefined,
      });
      for (const s of schedules) {
        await api.post(`/medicines/${med.id}/schedules`, {
          label: s.label.trim() || undefined,
          timeOfDay: s.timeOfDay,
          recurrence: s.recurrence,
          weekdays: s.recurrence === 'CUSTOM' ? s.weekdays : undefined,
          startDate: s.startDate || startDate,
          endDate: s.endDate || endDate || undefined,
        });
      }
      router.back();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <PageHeader title={t('med.addTitle')} />

      {/* Medicine Photo Card — supports Gallery, Camera, and any image file */}
      <Card>
        <MedicinePhotoPicker
          picked={pickedPhoto}
          onPick={(img) => {
            setErr(null);
            setPickedPhoto(img);
          }}
          onRemove={() => setPickedPhoto(null)}
          onError={(msg) => setErr(msg)}
          busy={busy}
        />
      </Card>

      {/* Core Medicine Details */}
      <Card>
        <Input label={t('med.medicineName')} value={name} onChangeText={setName} icon="medical-outline" placeholder="e.g. Paracetamol 500mg" />
        <Input label={t('med.dosage')} value={dosage} onChangeText={setDosage} placeholder="e.g. 1 tablet / 5 ml" />
        <Input label={t('med.instructions')} value={instructions} onChangeText={setInstructions} multiline placeholder="e.g. Take with warm water" />

        <T size="sm" bold style={{ marginBottom: spacing.xs }}>{t('med.foodNote')}</T>
        <View style={styles.chipWrap}>
          {FOOD_OPTIONS.map((opt) => {
            const active = foodNote === opt.value;
            return (
              <Pressable
                key={opt.value}
                onPress={() => setFoodNote(opt.value)}
                style={[styles.foodChip, active && styles.foodChipActive]}
              >
                <T size="xs" bold color={active ? '#FFFFFF' : colors.primaryDark}>
                  {t(opt.key)}
                </T>
              </Pressable>
            );
          })}
        </View>

        <Input label={t('med.doctorName')} value={doctorName} onChangeText={setDoctorName} icon="medkit-outline" placeholder="Dr. ..." />
        {savedDoctors.length > 0 && (
          <View style={styles.docChipWrap}>
            {savedDoctors.slice(0, 6).map((doc) => {
              const selected = doctorName.trim() === doc.name;
              return (
                <Pressable
                  key={doc.id}
                  onPress={() => setDoctorName(doc.name)}
                  style={[styles.docChip, selected && styles.foodChipActive]}
                >
                  <T size="xs" bold color={selected ? '#FFFFFF' : colors.text}>
                    {doc.name}
                  </T>
                </Pressable>
              );
            })}
          </View>
        )}

        <View style={styles.dateRow}>
          <View style={{ flex: 1 }}>
            <DateField label={t('med.startDate')} value={startDate} onChange={setStartDate} />
          </View>
          <View style={{ flex: 1 }}>
            <DateField label={t('med.endDate')} value={endDate} optional placeholder="Optional" onChange={setEndDate} />
          </View>
        </View>

        {members.length > 0 && (
          <Select
            label={t('med.senior')}
            value={String(seniorUserId ?? '')}
            onChange={(v) => setSeniorUserId(v ? Number(v) : null)}
            options={[{ value: '', label: t('common.none') }, ...members.map((m) => ({ value: String(m.userId), label: m.fullName }))]}
          />
        )}
      </Card>

      <SectionTitle title={t('med.schedules')} action={{ label: t('med.addSchedule'), onPress: addSchedule }} />
      {schedules.map((s, index) => (
        <Card key={index}>
          <View style={styles.schedHeader}>
            <T bold>{t('med.schedules')} #{index + 1}</T>
            {schedules.length > 1 && (
              <Pressable onPress={() => setSchedules((list) => list.filter((_, i) => i !== index))} style={styles.trashBtn}>
                <Ionicons name="trash-outline" size={18} color={colors.danger} />
              </Pressable>
            )}
          </View>

          <View style={styles.presetRow}>
            {TIME_PRESETS.map((p) => {
              const active = s.timeOfDay === p.time;
              return (
                <Pressable
                  key={p.time}
                  onPress={() => updateSchedule(index, { label: p.label, timeOfDay: p.time })}
                  style={[styles.presetChip, active && styles.foodChipActive]}
                >
                  <T size="xs" bold color={active ? '#FFFFFF' : colors.primaryDark}>
                    {p.label} · {formatTime12Label(p.time)}
                  </T>
                </Pressable>
              );
            })}
          </View>

          <Input label={t('med.label')} value={s.label} onChangeText={(v) => updateSchedule(index, { label: v })} />
          <TimeField
            label={t('common.time')}
            value={s.timeOfDay}
            targetDate={s.startDate}
            onChange={(v) => updateSchedule(index, { timeOfDay: v })}
            onTimerDateChange={(d) => updateSchedule(index, { startDate: d })}
          />
          <Select
            label={t('med.recurrence')}
            value={s.recurrence}
            onChange={(v) => updateSchedule(index, { recurrence: v })}
            options={[
              { value: 'DAILY', label: t('med.daily') },
              { value: 'WEEKDAYS', label: t('med.weekdaysOnly') },
              { value: 'CUSTOM', label: t('med.custom') },
            ]}
          />
          {s.recurrence === 'CUSTOM' && (
            <View style={styles.weekdays}>
              {WEEKDAYS.map((label, i) => {
                const active = s.weekdays.includes(i + 1);
                return (
                  <Pressable
                    key={label}
                    onPress={() => toggleWeekday(index, i + 1)}
                    style={[styles.dayPill, active ? styles.dayPillActive : styles.dayPillIdle]}
                  >
                    <T size="xs" bold color={active ? colors.white : colors.primaryDark}>{label}</T>
                  </Pressable>
                );
              })}
            </View>
          )}
          <View style={styles.dateRow}>
            <View style={{ flex: 1 }}>
              <DateField label={t('med.startDate')} value={s.startDate} onChange={(v) => updateSchedule(index, { startDate: v })} />
            </View>
            <View style={{ flex: 1 }}>
              <DateField label={t('med.endDate')} value={s.endDate} optional placeholder="Optional" onChange={(v) => updateSchedule(index, { endDate: v })} />
            </View>
          </View>
        </Card>
      ))}

      {err && <Banner message={err} tone="danger" onDismiss={() => setErr(null)} />}
      <Button title={t('common.save')} icon="save" size="lg" onPress={submit} loading={busy} full />
      <View style={{ height: spacing.xxl }} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, marginBottom: spacing.md },
  foodChip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
  },
  foodChipActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  docChipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, marginBottom: spacing.md, marginTop: -4 },
  docChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  dateRow: { flexDirection: 'row', gap: spacing.sm },
  presetRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, marginBottom: spacing.sm },
  presetChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
  },
  schedHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing.sm },
  trashBtn: { width: 34, height: 34, borderRadius: 10, backgroundColor: colors.dangerLight, alignItems: 'center', justifyContent: 'center' },
  weekdays: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginVertical: spacing.sm },
  dayPill: { paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderRadius: 999 },
  dayPillActive: { backgroundColor: colors.primary },
  dayPillIdle: { backgroundColor: colors.primaryLight },
});
