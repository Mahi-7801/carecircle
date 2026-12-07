import { useFocusEffect } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import { RefreshControl, ScrollView, Switch, View } from 'react-native';

import { DateField, LiveScheduleCountdown, TimeField } from '../components/DateTimePickers';
import { EmptyCard, FeatureHeader, SectionCard } from '../components/FeatureShell';
import { Badge, Button, Card, ErrorView, Input, Loading, ModalSheet, Screen, Select, T } from '../components/ui';
import { api, errorMessage } from '../lib/api';
import { useBackgroundReminders } from '../lib/backgroundReminders';
import { getCached, readCache, setCache } from '../lib/cache';
import { useFamily } from '../lib/family';
import { formatDateTime, todayISO } from '../lib/format';
import { useLang } from '../lib/lang';
import { useRealtime } from '../lib/realtime';
import { colors, spacing } from '../lib/theme';
import type { CareTask, ListResponse, TaskPriority } from '../lib/types';

const NEXT: Record<string, string> = { TODO: 'IN_PROGRESS', IN_PROGRESS: 'COMPLETED', COMPLETED: 'TODO', CANCELLED: 'TODO' };

export default function TasksScreen() {
  const { familyId, members, loading: familyLoading } = useFamily();
  const { subscribe } = useRealtime();
  const { refreshUpcoming } = useBackgroundReminders();
  const { t } = useLang();
  const cacheKey = familyId ? `tasks:${familyId}` : '';
  const initial = cacheKey ? getCached<CareTask[]>(cacheKey) : undefined;
  const [items, setItems] = useState<CareTask[]>(initial ?? []);
  const [loading, setLoading] = useState(!initial);
  const [error, setError] = useState<unknown>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [assignedTo, setAssignedTo] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('MEDIUM');
  const [hasDue, setHasDue] = useState(true);
  const [dueDate, setDueDate] = useState(todayISO());
  const [dueTime, setDueTime] = useState('18:00');

  const load = useCallback(async (silent = false) => {
    if (!familyId) {
      if (!familyLoading) setLoading(false);
      return;
    }
    const key = `tasks:${familyId}`;
    if (!getCached(key)) {
      const disk = await readCache<CareTask[]>(key);
      if (disk) { setItems(disk); setLoading(false); }
      else if (!silent) setLoading(true);
    }
    try {
      const res = await api.get<ListResponse<CareTask>>(`/families/${familyId}/tasks`);
      const next = res.items ?? [];
      setCache(key, next);
      setItems(next); setError(null);
    } catch (e) { if (!getCached(key)) setError(e); }
    finally { setLoading(false); setRefreshing(false); }
  }, [familyId, familyLoading]);

  useFocusEffect(useCallback(() => { void load(true); }, [load]));

  useEffect(() => {
    return subscribe((evt) => {
      if (
        evt.type === 'alert:voice_notice' &&
        evt.familyId === familyId &&
        (evt.noticeKind === 'TASK_ASSIGNED' || evt.noticeKind === 'TASK_DUE')
      ) {
        void load(true);
      }
    });
  }, [subscribe, familyId, load]);

  const openModal = () => {
    setDueDate(todayISO());
    setDueTime('18:00');
    setHasDue(true);
    setFormOpen(true);
  };

  const save = async () => {
    if (!familyId || !title.trim()) return;
    setBusy(true);
    try {
      const dueStr = hasDue && dueDate.trim() && dueTime.trim() ? `${dueDate.trim()} ${dueTime.trim()}` : undefined;
      await api.post(`/families/${familyId}/tasks`, {
        title: title.trim(),
        description: description.trim() || undefined,
        assignedTo: assignedTo ? Number(assignedTo) : undefined,
        priority,
        dueAt: dueStr,
      });
      const assigneeName = assignedTo ? members.find((m) => String(m.userId) === assignedTo)?.fullName : null;
      if (assigneeName) {
        setToast(t('task.assignedVoiceSent', { name: assigneeName }));
      }
      setFormOpen(false);
      setTitle('');
      setDescription('');
      setAssignedTo('');
      void refreshUpcoming();
      await load();
    } catch (e) { setToast(errorMessage(e)); }
    finally { setBusy(false); }
  };

  const cycle = async (task: CareTask) => {
    setBusy(true);
    try { await api.patch(`/tasks/${task.id}`, { status: NEXT[task.status] ?? 'TODO' }); void refreshUpcoming(); await load(); }
    catch (e) { setToast(errorMessage(e)); }
    finally { setBusy(false); }
  };

  if (familyLoading && !familyId) return <Screen><Loading /></Screen>;
  if (!familyId) return <Screen><EmptyCard icon="people-outline" title={t('home.noFamily')} /></Screen>;
  if (loading && items.length === 0) return <Screen><Loading /></Screen>;
  if (error && items.length === 0) return <Screen><ErrorView error={error} retry={() => load()} /></Screen>;

  const groups = [
    { key: 'TODO', label: t('task.status.TODO'), tone: 'orange' as const },
    { key: 'IN_PROGRESS', label: t('task.status.IN_PROGRESS'), tone: 'blue' as const },
    { key: 'COMPLETED', label: t('task.status.COMPLETED'), tone: 'green' as const },
  ];

  return (
    <Screen scroll={false} padded={false}>
      <FeatureHeader
        title={t('task.title')}
        subtitle="Share care responsibilities"
        icon="list"
        tone="orange"
        refreshing={refreshing}
        onRefresh={() => { setRefreshing(true); void load(true); }}
        action={{ label: t('task.add'), icon: 'add', onPress: openModal }}
      />
      <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxl }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(true); }} tintColor="#6D28D9" />}>
        {toast && <Card style={{ backgroundColor: colors.successLight, marginBottom: spacing.md }}><T color="#047857" bold>{toast}</T></Card>}
        <T size="sm" color={colors.textMuted} style={{ marginBottom: spacing.sm }}>{t('task.tapCycle')}</T>

        {groups.map((g) => {
          const list = items.filter((x) => x.status === g.key);
          if (list.length === 0) return null;
          return (
            <SectionCard key={g.key} title={`${g.label} (${list.length})`} tone={g.tone}>
              {list.map((task) => (
                <Card key={task.id} onPress={() => cycle(task)}>
                  <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md }}>
                    <View style={{ width: 38, height: 38, borderRadius: 12, backgroundColor: g.tone === 'green' ? colors.successLight : g.tone === 'blue' ? colors.infoLight : colors.warningLight, alignItems: 'center', justifyContent: 'center' }}>
                      <T size="lg">{g.tone === 'green' ? '✅' : g.tone === 'blue' ? '🔄' : '📋'}</T>
                    </View>
                    <View style={{ flex: 1 }}>
                      <T bold numberOfLines={2}>{task.title}</T>
                      {task.description && <T size="sm" color={colors.textMuted} numberOfLines={2}>{task.description}</T>}
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
                        <Badge label={t(`task.priority.${task.priority}` as never)} tone={task.priority === 'URGENT' ? 'danger' : task.priority === 'HIGH' ? 'warning' : 'neutral'} />
                        {task.assignedToName && <Badge label={task.assignedToName} tone="primary" />}
                      </View>
                      {task.dueAt && (
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 6 }}>
                          <T size="xs" color={colors.textMuted}>🕐 {formatDateTime(task.dueAt)}</T>
                          <LiveScheduleCountdown dateTime={task.dueAt} />
                        </View>
                      )}
                    </View>
                  </View>
                </Card>
              ))}
            </SectionCard>
          );
        })}
        {items.length === 0 && <EmptyCard icon="list-outline" title={t('task.empty')} />}
      </ScrollView>

      <ModalSheet visible={formOpen} onClose={() => setFormOpen(false)} title={t('task.add')}>
        <Input label={t('task.titleField')} value={title} onChangeText={setTitle} icon="create-outline" />
        <Input label={t('common.description')} value={description} onChangeText={setDescription} multiline icon="list-outline" />
        <Select label={t('task.assignedTo')} value={assignedTo} onChange={setAssignedTo} options={[{ value: '', label: t('task.unassigned') }, ...members.map((m) => ({ value: String(m.userId), label: m.fullName }))]} />
        <Select label={t('common.priority')} value={priority} onChange={setPriority} options={(['LOW', 'MEDIUM', 'HIGH', 'URGENT'] as TaskPriority[]).map((p) => ({ value: p, label: t(`task.priority.${p}` as never) }))} />
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: colors.primarySoft, borderRadius: 12, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, marginBottom: spacing.md }}>
          <T size="sm" bold color={colors.primaryDark} style={{ flex: 1 }}>{t('common.enableDue')}</T>
          <Switch value={hasDue} onValueChange={setHasDue} trackColor={{ false: colors.borderStrong, true: colors.primary }} />
        </View>
        {hasDue && (
          <View>
            <DateField label={t('common.date')} value={dueDate} onChange={setDueDate} />
            <TimeField label={t('common.time')} value={dueTime} targetDate={dueDate} onChange={setDueTime} onTimerDateChange={setDueDate} />
          </View>
        )}
        <Button title={t('common.save')} onPress={save} loading={busy} full />
        <Button title={t('common.cancel')} variant="ghost" onPress={() => setFormOpen(false)} full style={{ marginTop: spacing.sm }} />
      </ModalSheet>
    </Screen>
  );
}
