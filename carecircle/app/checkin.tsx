import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import { Modal, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { EmptyCard, FeatureHeader, InfoRow, SectionCard } from '../components/FeatureShell';
import { Badge, Button, Card, ErrorView, Input, Loading, Screen, T } from '../components/ui';
import { api, errorMessage, isApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { getCached, readCache, setCache } from '../lib/cache';
import { useFamily } from '../lib/family';
import {
  formatDateTime,
  formatDayDate,
  formatDurationShort,
  formatLiveClock,
  formatTime,
  isValidDate,
  relativeTime,
  toDate,
  todayISO,
} from '../lib/format';
import { useLang } from '../lib/lang';
import { useRealtime } from '../lib/realtime';
import { playSound } from '../lib/sounds';
import { colors, spacing } from '../lib/theme';
import type { CheckIn, CheckInPeriod } from '../lib/types';

const PERIODS: CheckInPeriod[] = ['MORNING', 'AFTERNOON', 'NIGHT'];
const EMOJI: Record<CheckInPeriod, string> = { MORNING: '☀️', AFTERNOON: '⛅', NIGHT: '🌙' };

function currentPeriodForHour(hour: number): CheckInPeriod {
  if (hour < 12) return 'MORNING';
  if (hour < 17) return 'AFTERNOON';
  return 'NIGHT';
}

function isSameLocalDay(isoOrRaw: string | null | undefined, refDate: Date): boolean {
  if (!isoOrRaw) return false;
  const d = toDate(isoOrRaw);
  if (!isValidDate(d)) return isoOrRaw.slice(0, 10) === todayISO(refDate);
  return todayISO(d) === todayISO(refDate);
}

function liveDueText(item: CheckIn | undefined, now: Date): { text: string; overdue: boolean } | null {
  if (!item?.expectedAt || item.status === 'SUBMITTED') return null;
  const d = toDate(item.expectedAt);
  if (!isValidDate(d)) return null;
  const diff = d.getTime() - now.getTime();
  if (diff >= 0) {
    return { text: `Due in ${formatDurationShort(diff)}`, overdue: false };
  }
  return { text: `Overdue by ${formatDurationShort(diff)}`, overdue: true };
}

export default function CheckInScreen() {
  const { user } = useAuth();
  const { familyId, loading: familyLoading } = useFamily();
  const { t } = useLang();
  const { connected, subscribe } = useRealtime();
  const cacheKey = familyId ? `checkins:${familyId}` : '';
  const initial = cacheKey ? getCached<CheckIn[]>(cacheKey) : undefined;
  const [items, setItems] = useState<CheckIn[]>(initial ?? []);
  const [loading, setLoading] = useState(!initial);
  const [error, setError] = useState<unknown>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [toast, setToast] = useState<{ text: string; tone: 'success' | 'danger' } | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [noteText, setNoteText] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [newPeriod, setNewPeriod] = useState<CheckInPeriod>('MORNING');
  const [newTime, setNewTime] = useState(() => `${todayISO()}T08:00`);
  const [now, setNow] = useState<Date>(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (familyId && items.length > 0) {
      setCache(`checkins:${familyId}`, items);
    }
  }, [familyId, items]);

  const load = useCallback(
    async (silent = false) => {
      if (!familyId) {
        if (!familyLoading) setLoading(false);
        setRefreshing(false);
        return;
      }
      const key = `checkins:${familyId}`;
      if (!getCached(key)) {
        const disk = await readCache<CheckIn[]>(key);
        if (disk) {
          setItems(disk);
          setLoading(false);
        } else if (!silent) {
          setLoading(true);
        }
      }
      try {
        const res = await api.get<{ items: CheckIn[] }>(`/families/${familyId}/check-ins?from=2020-01-01&to=2999-12-31`);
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
    },
    [familyId, familyLoading]
  );

  useFocusEffect(
    useCallback(() => {
      void load(true);
      const poll = setInterval(() => {
        void load(true);
      }, 30_000);
      return () => clearInterval(poll);
    }, [load])
  );

  // Instant real-time sync across all connected family devices
  useEffect(() => {
    const unsub = subscribe((evt) => {
      if (evt.type !== 'checkin:updated' || evt.familyId !== familyId) return;
      const incoming = evt.checkIn;
      setItems((prev) => {
        const idx = prev.findIndex((c) => c.id === incoming.id);
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = incoming;
          return copy;
        }
        return [incoming, ...prev];
      });
    });
    return unsub;
  }, [subscribe, familyId]);

  const respond = async (period: CheckInPeriod, item: CheckIn | undefined, response: 'FINE' | 'NEEDS_HELP') => {
    if (!familyId || busyKey) return;
    setBusyKey(`${period}:${response}`);
    setToast(null);
    const cleanNote = noteText.trim() || undefined;
    try {
      let updated: CheckIn;
      if (item && item.status !== 'SUBMITTED') {
        updated = await api.post<CheckIn>(`/check-ins/${item.id}/respond`, { response, note: cleanNote });
      } else {
        try {
          updated = await api.post<CheckIn>(`/families/${familyId}/check-ins/quick`, {
            period,
            response,
            note: cleanNote,
          });
        } catch (err) {
          if (isApiError(err) && err.status === 404 && item?.id) {
            updated = await api.post<CheckIn>(`/check-ins/${item.id}/respond`, { response, note: cleanNote });
          } else {
            throw err;
          }
        }
      }
      setItems((prev) => {
        const idx = prev.findIndex((c) => c.id === updated.id);
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = updated;
          return copy;
        }
        return [updated, ...prev];
      });
      setNoteText('');
      void playSound(response === 'NEEDS_HELP' ? 'sos' : 'confirm');
      setToast({
        text:
          response === 'NEEDS_HELP'
            ? t('checkin.helpSent')
            : `${t(`checkin.${period.toLowerCase()}` as never)} · ${t('checkin.responded')}`,
        tone: response === 'NEEDS_HELP' ? 'danger' : 'success',
      });
    } catch (e) {
      setToast({ text: errorMessage(e), tone: 'danger' });
    } finally {
      setBusyKey(null);
    }
  };

  const create = async () => {
    if (!familyId || busyKey) return;
    setBusyKey('create');
    try {
      await api.post(`/families/${familyId}/check-ins`, {
        period: newPeriod,
        expectedAt: newTime.replace('T', ' '),
      });
      setCreateOpen(false);
      await load(true);
    } catch (e) {
      setToast({ text: errorMessage(e), tone: 'danger' });
    } finally {
      setBusyKey(null);
    }
  };

  if (familyLoading && !familyId) return <Screen><Loading /></Screen>;
  if (!familyId) return <Screen><EmptyCard icon="people-outline" title={t('home.noFamily')} /></Screen>;
  if (loading && items.length === 0) return <Screen><Loading /></Screen>;
  if (error && items.length === 0) return <Screen><ErrorView error={error} retry={() => load()} /></Screen>;

  const today = items.filter((i) => isSameLocalDay(i.expectedAt, now));
  const history = items.filter((i) => !isSameLocalDay(i.expectedAt, now));
  const activePeriod = currentPeriodForHour(now.getHours());
  const todaySubmittedCount = PERIODS.filter(
    (p) => today.find((i) => i.period === p && i.userId === user?.id)?.status === 'SUBMITTED'
  ).length;

  return (
    <Screen scroll={false} padded={false}>
      <FeatureHeader
        title={t('checkin.title')}
        subtitle="Real-time daily safety check-in for your family"
        icon="checkmark-circle"
        tone="green"
        refreshing={refreshing}
        onRefresh={() => {
          setRefreshing(true);
          void load(true);
        }}
        action={{ label: t('checkin.createExpected'), icon: 'add', onPress: () => setCreateOpen(true) }}
      />
      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxl }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void load(true);
            }}
            tintColor="#6D28D9"
          />
        }
      >
        {/* Live Connection & Real-Time Clock Strip */}
        <Card style={styles.liveCard}>
          <View style={styles.liveRow}>
            <View style={styles.liveChip}>
              <View style={[styles.liveDot, { backgroundColor: connected ? colors.success : colors.warning }]} />
              <T size="xs" bold color={connected ? colors.successDark : colors.warningDark}>
                {t('home.liveTime').toUpperCase()}
              </T>
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <T size="sm" bold numberOfLines={1}>{formatDayDate(now)}</T>
              <T size="xs" color={colors.textMuted} numberOfLines={1}>
                {formatLiveClock(now)} · {todaySubmittedCount}/3 {t('checkin.submitted').toLowerCase()}
              </T>
            </View>
            <Badge label={t(`checkin.${activePeriod.toLowerCase()}` as never)} tone="success" />
          </View>
        </Card>

        {toast && (
          <Card
            style={{
              backgroundColor: toast.tone === 'danger' ? colors.dangerLight : colors.successLight,
              marginBottom: spacing.md,
            }}
          >
            <T color={toast.tone === 'danger' ? '#991B1B' : '#047857'} bold>
              {toast.text}
            </T>
          </Card>
        )}

        <Input
          label="Optional note (sent with check-in)"
          value={noteText}
          onChangeText={setNoteText}
          placeholder="e.g. Feeling good, took morning medicines"
          icon="create-outline"
        />

        <SectionCard title={t('common.today')} tone="green">
          {PERIODS.map((period) => {
            const slotMembers = today.filter((i) => i.period === period);
            const item = slotMembers.find((i) => i.userId === user?.id);
            const isCurrentSlot = period === activePeriod;
            const due = liveDueText(item, now);
            const isSubmitted = item?.status === 'SUBMITTED';
            const isOverdue = item?.status === 'OVERDUE' || Boolean(due?.overdue);
            const statusTone = isSubmitted
              ? item.response === 'NEEDS_HELP'
                ? 'danger'
                : 'success'
              : isOverdue
                ? 'danger'
                : 'warning';
            const statusText = isSubmitted
              ? t(`checkin.response.${item.response ?? 'FINE'}` as never)
              : t((isOverdue ? 'checkin.overdue' : 'checkin.expectedStatus') as never);

            return (
              <Card
                key={period}
                accent={isCurrentSlot ? colors.success : isOverdue && !isSubmitted ? colors.danger : undefined}
              >
                <View style={styles.slotRow}>
                  <View style={styles.slotIcon}>
                    <T size="lg">{EMOJI[period]}</T>
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <T bold size="md">{t(`checkin.${period.toLowerCase()}` as never)}</T>
                      {isCurrentSlot && !isSubmitted && (
                        <View style={styles.nowPill}>
                          <T size="xs" bold color={colors.successDark}>NOW</T>
                        </View>
                      )}
                    </View>
                    <T size="xs" color={isOverdue && !isSubmitted ? colors.danger : colors.textMuted} numberOfLines={1}>
                      {item?.expectedAt
                        ? `${formatTime(item.expectedAt)}${due ? ` · ${due.text}` : ''}`
                        : t('checkin.expected', { when: '-' })}
                    </T>
                  </View>
                  <Badge label={statusText} tone={statusTone} />
                </View>

                {isSubmitted && (
                  <View style={{ marginTop: spacing.sm, gap: 4 }}>
                    <InfoRow
                      icon={item.response === 'NEEDS_HELP' ? 'alert-circle' : 'checkmark-circle'}
                      label={t('checkin.you')}
                      value={
                        item.respondedAt
                          ? `${formatTime(item.respondedAt)} (${relativeTime(item.respondedAt, now)})`
                          : t(`checkin.response.${item.response ?? 'FINE'}` as never)
                      }
                      tone={item.response === 'NEEDS_HELP' ? 'red' : 'green'}
                    />
                    {item.note ? (
                      <T size="xs" color={colors.textMuted} style={{ marginLeft: 4 }}>
                        “{item.note}”
                      </T>
                    ) : null}
                  </View>
                )}

                {!isSubmitted && (
                  <View style={styles.actionRow}>
                    <Button
                      title={t('checkin.fine')}
                      variant="success"
                      size="sm"
                      icon="checkmark"
                      loading={busyKey === `${period}:FINE`}
                      disabled={Boolean(busyKey)}
                      onPress={() => void respond(period, item, 'FINE')}
                      style={{ flex: 1 }}
                    />
                    <Button
                      title={t('checkin.help')}
                      variant="danger"
                      size="sm"
                      icon="alert"
                      loading={busyKey === `${period}:NEEDS_HELP`}
                      disabled={Boolean(busyKey)}
                      onPress={() => void respond(period, item, 'NEEDS_HELP')}
                      style={{ flex: 1 }}
                    />
                  </View>
                )}

                {slotMembers.length > 0 && (
                  <View style={styles.familyCheckinWrap}>
                    <View style={styles.familyChipRow}>
                      {slotMembers.map((ci) => {
                        const isMe = ci.userId === user?.id;
                        const isDone = ci.status === 'SUBMITTED';
                        const isHelp = ci.response === 'NEEDS_HELP';
                        const isSlotOverdue = !isDone && ci.status === 'OVERDUE';
                        const chipBg = isHelp || isSlotOverdue ? colors.dangerLight : isDone ? colors.successLight : colors.surface;
                        const chipColor = isHelp || isSlotOverdue ? colors.dangerDark : isDone ? colors.successDark : colors.textMuted;
                        const who = isMe ? t('checkin.you') : (ci.fullName ?? t('common.member'));
                        const what = isDone
                          ? t(`checkin.response.${ci.response ?? 'FINE'}` as never)
                          : t((isSlotOverdue ? 'checkin.overdue' : 'checkin.expectedStatus') as never);
                        return (
                          <View key={ci.id} style={[styles.memberChip, { backgroundColor: chipBg }]}>
                            <Ionicons
                              name={isHelp ? 'alert-circle' : isDone ? 'checkmark-circle' : 'time-outline'}
                              size={13}
                              color={chipColor}
                            />
                            <T size="xs" bold color={chipColor} numberOfLines={1}>
                              {who}: {what}
                            </T>
                          </View>
                        );
                      })}
                    </View>
                  </View>
                )}
              </Card>
            );
          })}
        </SectionCard>

        <SectionCard title={t('checkin.history')}>
          {history.length === 0 ? (
            <EmptyCard icon="time-outline" title={t('checkin.empty')} />
          ) : (
            history.slice(0, 30).map((h) => (
              <Card key={h.id}>
                <View style={styles.histRow}>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <T bold>
                      {t(`checkin.${h.period.toLowerCase()}` as never)}
                      {h.fullName ? ` · ${h.fullName}` : ''}
                    </T>
                    <T size="xs" color={colors.textMuted} style={{ marginTop: 2 }}>
                      {h.expectedAt ? formatDateTime(h.expectedAt) : ''}
                    </T>
                    {h.note ? (
                      <T size="xs" color={colors.textMuted} style={{ marginTop: 2 }}>
                        “{h.note}”
                      </T>
                    ) : null}
                  </View>
                  <Badge
                    label={
                      h.response
                        ? t(`checkin.response.${h.response}` as never)
                        : t(`checkin.${String(h.status).toLowerCase()}` as never)
                    }
                    tone={h.response === 'NEEDS_HELP' || h.status === 'OVERDUE' ? 'danger' : h.status === 'SUBMITTED' ? 'success' : 'warning'}
                  />
                </View>
              </Card>
            ))
          )}
        </SectionCard>
      </ScrollView>

      <Modal visible={createOpen} transparent animationType="fade" onRequestClose={() => setCreateOpen(false)}>
        <View style={styles.modalBackdrop}>
          <Card style={{ marginBottom: 0 }}>
            <T size="lg" bold style={{ marginBottom: spacing.md }}>{t('checkin.createExpected')}</T>
            <View style={{ flexDirection: 'row', gap: spacing.sm }}>
              {PERIODS.map((p) => (
                <Button
                  key={p}
                  title={t(`checkin.${p.toLowerCase()}` as never)}
                  variant={newPeriod === p ? 'primary' : 'secondary'}
                  onPress={() => setNewPeriod(p)}
                  style={{ flex: 1 }}
                />
              ))}
            </View>
            <View style={{ height: spacing.md }} />
            <Input
              label={t('checkin.expected', { when: '' })}
              value={newTime}
              onChangeText={setNewTime}
              placeholder="YYYY-MM-DDTHH:MM"
              icon="time-outline"
            />
            <Button
              title={t('common.save')}
              onPress={() => void create()}
              loading={busyKey === 'create'}
              disabled={Boolean(busyKey)}
              full
            />
            <Button title={t('common.cancel')} variant="ghost" onPress={() => setCreateOpen(false)} full style={{ marginTop: spacing.sm }} />
          </Card>
        </View>
      </Modal>
    </Screen>
  );
}

const styles = StyleSheet.create({
  liveCard: {
    marginBottom: spacing.md,
  },
  liveRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  liveChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.successLight,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
  },
  liveDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  slotRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  slotIcon: {
    width: 46,
    height: 46,
    borderRadius: 14,
    backgroundColor: colors.successLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  nowPill: {
    backgroundColor: colors.successLight,
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  actionRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  familyCheckinWrap: {
    marginTop: spacing.sm,
    paddingTop: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  familyChipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  memberChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
  },
  histRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: spacing.sm,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: colors.overlay,
    justifyContent: 'center',
    padding: spacing.xl,
  },
});
