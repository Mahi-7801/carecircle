import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { router, useFocusEffect } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Linking, Pressable, RefreshControl, StyleSheet, View } from 'react-native';

import { LiveScheduleCountdown } from '../../components/DateTimePickers';
import { MedicinePhotoModal, MedicineThumb } from '../../components/MedicineMedia';
import {
  Badge,
  Banner,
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
import { api, errorMessage } from '../../lib/api';
import { getCached, readCache, setCache } from '../../lib/cache';
import { useFamily } from '../../lib/family';
import { formatDateTime, formatDurationShort, formatTime, toDate } from '../../lib/format';
import { useLang } from '../../lib/lang';
import { openLocationInMaps } from '../../lib/location';
import { useRealtime } from '../../lib/realtime';
import { playSound, speakReminder } from '../../lib/sounds';
import { colors, radius, shadowPrimary, spacing } from '../../lib/theme';
import type { Alert, Appointment, ListResponse } from '../../lib/types';

type AlertFilter = 'ALL' | 'URGENT' | 'HANDLED';

const FOOD_MAP: Record<string, { key: string; tone: 'warning' | 'success' | 'info' | 'neutral' }> = {
  BEFORE_FOOD: { key: 'med.foodBefore', tone: 'warning' },
  AFTER_FOOD: { key: 'med.foodAfter', tone: 'success' },
  WITH_FOOD: { key: 'med.foodWith', tone: 'info' },
  ANY: { key: 'med.foodAny', tone: 'neutral' },
};

function tone(status: string): 'info' | 'success' | 'warning' | 'danger' {
  if (status === 'MEDICINE_CONFIRMED') return 'success';
  if (['ESCALATED', 'FOLLOW_UP_REQUIRED', 'UNCONFIRMED'].includes(status)) return 'danger';
  if (['ACCEPTED', 'CALL_PENDING'].includes(status)) return 'warning';
  return 'info';
}

function accentColor(status: string): string {
  const level = tone(status);
  if (level === 'success') return colors.success;
  if (level === 'danger') return colors.danger;
  if (level === 'warning') return colors.warning;
  return colors.info;
}

const ALERTS_CACHE_KEY = 'alerts:active';

export default function AlertsScreen() {
  const { familyId } = useFamily();
  const { inbox, subscribe } = useRealtime();
  const { t, lang } = useLang();
  const cachedAlerts = getCached<Alert[]>(ALERTS_CACHE_KEY);
  const [alerts, setAlerts] = useState<Alert[]>(cachedAlerts ?? []);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [loading, setLoading] = useState(!cachedAlerts);
  const [error, setError] = useState<unknown>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState<AlertFilter>('ALL');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ text: string; tone: 'success' | 'danger' | 'warning' } | null>(null);
  const [zoomPhoto, setZoomPhoto] = useState<{ url: string; title: string } | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const load = useCallback(async (silent = false) => {
    if (!getCached(ALERTS_CACHE_KEY)) {
      const persisted = await readCache<Alert[]>(ALERTS_CACHE_KEY);
      if (persisted) {
        setAlerts(persisted);
        setLoading(false);
      } else if (!silent) {
        setLoading(true);
      }
    }
    try {
      const [res, apptRes] = await Promise.all([
        api.get<{ items: Alert[] }>('/alerts/active'),
        familyId
          ? api.get<ListResponse<Appointment>>(`/families/${familyId}/appointments?status=SCHEDULED`).catch(() => ({ items: [] }))
          : Promise.resolve({ items: [] as Appointment[] }),
      ]);
      const items = res.items ?? [];
      setCache(ALERTS_CACHE_KEY, items);
      setAlerts(items);
      setAppointments(apptRes.items ?? []);
      setError(null);
    } catch (e) {
      if (!getCached(ALERTS_CACHE_KEY)) setError(e);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [familyId]);

  useFocusEffect(useCallback(() => { void load(true); }, [load]));

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 5_000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    return subscribe((evt) => {
      if (
        evt.type === 'alert:medicine' ||
        evt.type === 'alert:medicine:updated' ||
        evt.type === 'alert:updated' ||
        evt.type === 'alert:handled' ||
        evt.type === 'alert:appointment' ||
        evt.type === 'alert:appointment:updated' ||
        evt.type === 'alert:sos' ||
        evt.type === 'alert:sos:location' ||
        evt.type === 'alert:sos:updated'
      ) {
        if (evt.type === 'alert:handled') {
          setFeedback({
            text: `${t('alert.handledBanner', { actor: evt.actorName, medicine: evt.medicineName })} · ${t(`alert.outcomeStatus.${evt.medicineStatus}`)}`,
            tone: evt.medicineStatus === 'CONFIRMED' ? 'success' : 'warning',
          });
        }
        void load(true);
      }
    });
  }, [subscribe, load, t]);

  const acceptAlert = async (alertId: number) => {
    setBusyKey(`accept-${alertId}`);
    setFeedback(null);
    try {
      await api.post(`/alerts/${alertId}/accept`, {});
      void playSound('confirm');
      await load(true);
      router.push({ pathname: '/alert/[id]', params: { id: String(alertId) } });
    } catch (e) {
      setFeedback({ text: errorMessage(e) || t('alert.alreadyAccepted'), tone: 'warning' });
      await load(true);
      router.push({ pathname: '/alert/[id]', params: { id: String(alertId) } });
    } finally {
      setBusyKey(null);
    }
  };

  const quickConfirmTaken = async (a: Alert) => {
    if (!a.occurrenceId) {
      router.push({ pathname: '/alert/[id]', params: { id: String(a.id) } });
      return;
    }
    setBusyKey(`taken-${a.id}`);
    setFeedback(null);
    try {
      await api.post(`/occurrences/${a.occurrenceId}/confirm`, { status: 'TAKEN' });
      void playSound('confirm');
      setFeedback({ text: t('med.dueConfirmedToast'), tone: 'success' });
      await load(true);
    } catch (e) {
      setFeedback({ text: errorMessage(e), tone: 'danger' });
    } finally {
      setBusyKey(null);
    }
  };

  const speakAlertVoice = (a: Alert) => {
    const medName = a.medicine?.name ?? a.medicineName ?? t('alert.medicine');
    const dosage = a.medicine?.dosage ?? a.dosage ?? '';
    const who = a.seniorName ? `, ${t('med.dueVoiceFor', { person: a.seniorName })}` : '';
    const line = `${t('med.dueVoiceBase', { medicine: [medName, dosage].filter(Boolean).join(', ') })}${who}.`;
    speakReminder(line, lang);
  };

  const needsActionList = useMemo(
    () => alerts.filter((a) => a.status === 'PENDING' || a.status === 'ESCALATED' || a.status === 'FOLLOW_UP_REQUIRED'),
    [alerts]
  );
  const escalatedCount = useMemo(
    () => alerts.filter((a) => a.status === 'ESCALATED' || (a.escalationLevel ?? 0) > 0).length,
    [alerts]
  );
  const handledList = useMemo(
    () => alerts.filter((a) => a.status === 'ACCEPTED' || a.status === 'CALL_PENDING'),
    [alerts]
  );

  const visibleAlerts = useMemo(() => {
    if (filter === 'URGENT') return needsActionList;
    if (filter === 'HANDLED') return handledList;
    return alerts;
  }, [alerts, filter, handledList, needsActionList]);

  const activeSos = inbox?.activeSos ?? [];
  const nextAppointments = useMemo(() => appointments.slice(0, 3), [appointments]);

  if (loading && alerts.length === 0) return <Screen><Loading /></Screen>;
  if (error && alerts.length === 0) return <Screen><ErrorView error={error} retry={() => load()} /></Screen>;

  return (
    <Screen refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(true); }} tintColor={colors.primary} />}>
      {/* Gradient Summary Hero */}
      <LinearGradient
        colors={escalatedCount > 0 ? ['#991B1B', '#DC2626'] : ['#4C1D95', '#6D28D9', '#7C3AED']}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={styles.heroCard}
      >
        <View style={styles.heroTopRow}>
          <View style={styles.heroTextBox}>
            <T size="xxl" bold color="#FFFFFF" numberOfLines={1}>{t('alert.title')}</T>
            <T size="xs" color="rgba(255,255,255,0.88)" numberOfLines={2}>
              {alerts.length > 0 ? `${alerts.length} ${t('alert.active').toLowerCase()}` : t('alert.empty')}
            </T>
          </View>
          <View style={styles.heroActions}>
            <RefreshIconButton
              refreshing={refreshing}
              onPress={() => {
                setRefreshing(true);
                void load(true);
              }}
            />
          </View>
        </View>

        {/* Compact 3-Stat Overview Grid */}
        <View style={styles.statRow}>
          <View style={styles.statTile}>
            <T size="xl" bold color="#FFFFFF">{needsActionList.length}</T>
            <T size="xs" color="rgba(255,255,255,0.9)" numberOfLines={1}>{t('alert.needsAction')}</T>
          </View>
          <View style={styles.statTile}>
            <T size="xl" bold color="#FFFFFF">{escalatedCount}</T>
            <T size="xs" color="rgba(255,255,255,0.9)" numberOfLines={1}>{t('alert.escalatedCount')}</T>
          </View>
          <View style={styles.statTile}>
            <T size="xl" bold color="#FFFFFF">{handledList.length}</T>
            <T size="xs" color="rgba(255,255,255,0.9)" numberOfLines={1}>{t('alert.inProgress')}</T>
          </View>
        </View>
      </LinearGradient>

      {feedback && <Banner message={feedback.text} tone={feedback.tone} onDismiss={() => setFeedback(null)} />}

      {/* Active Emergency SOS Alert */}
      {activeSos.length > 0 && (
        <Card accent={colors.danger} style={styles.sosBannerCard}>
          <Pressable onPress={() => router.push('/sos')} style={styles.sosRow}>
            <View style={styles.sosIconBox}>
              <Ionicons name="warning" size={22} color="#FFFFFF" />
            </View>
            <View style={styles.flexMin0}>
              <T bold size="md" color={colors.dangerDark} numberOfLines={1}>
                {t('alert.sosBanner')} · {activeSos[0].triggeredByName ?? activeSos[0].fullName ?? 'Member'}
              </T>
              <T size="xs" color={colors.text} numberOfLines={2}>
                {activeSos[0].message ?? t('sos.sent')}
              </T>
              {activeSos[0].locationShared && activeSos[0].latitude != null && activeSos[0].longitude != null && (
                <T size="xs" bold color={colors.dangerDark} style={{ marginTop: 2 }}>
                  {activeSos[0].locationAddress ? `${activeSos[0].locationAddress} · ` : 'Live GPS: '}
                  {activeSos[0].latitude.toFixed(5)}, {activeSos[0].longitude.toFixed(5)}
                </T>
              )}
            </View>
            <Ionicons name="chevron-forward" size={18} color={colors.dangerDark} style={{ flexShrink: 0 }} />
          </Pressable>
          {activeSos[0].locationShared && activeSos[0].latitude != null && activeSos[0].longitude != null && (
            <Button
              title="Open Live Location (Maps)"
              size="sm"
              icon="navigate"
              onPress={() => {
                const lat = activeSos[0].latitude;
                const lng = activeSos[0].longitude;
                if (lat != null && lng != null) {
                  void openLocationInMaps(lat, lng);
                }
              }}
              style={{ marginTop: spacing.sm }}
              full
            />
          )}
        </Card>
      )}

      {/* Upcoming Doctor Appointments Alert Strip */}
      {nextAppointments.length > 0 && (
        <View style={{ marginBottom: spacing.sm }}>
          <SectionTitle title={t('alert.apptToday')} action={{ label: t('home.viewAll'), onPress: () => router.push('/appointments') }} />
          {nextAppointments.map((appt) => (
            <Card key={`appt-${appt.id}`} accent={colors.info}>
              <View style={styles.topRow}>
                <View style={[styles.medThumbBox, { backgroundColor: colors.infoLight }]}>
                  <Ionicons name="medkit" size={22} color={colors.info} />
                </View>
                <View style={styles.flexMin0}>
                  <T bold size="md" numberOfLines={2}>{appt.doctorName ?? t('appt.doctor')}</T>
                  <View style={styles.timeMetaRow}>
                    <T size="xs" bold color={colors.info}>{formatDateTime(appt.appointmentAt)}</T>
                    <LiveScheduleCountdown dateTime={appt.appointmentAt} />
                  </View>
                  {appt.reason && (
                    <T size="xs" color={colors.textMuted} numberOfLines={2} style={{ marginTop: 2 }}>
                      {appt.reason}
                    </T>
                  )}
                </View>
              </View>
              <View style={styles.actionRowWrap}>
                {appt.doctorPhone && (
                  <Button
                    title={t('appt.callDoctor')}
                    variant="primary"
                    size="sm"
                    icon="call"
                    onPress={() => { void Linking.openURL(`tel:${appt.doctorPhone}`); }}
                    style={styles.actionBtnFlex}
                  />
                )}
                <Button
                  title={t('appt.openDoctorChat')}
                  variant="secondary"
                  size="sm"
                  icon="chatbubbles"
                  onPress={() => router.push({ pathname: '/chat/[id]', params: { id: appt.doctorUserId ? String(appt.doctorUserId) : 'group' } })}
                  style={styles.actionBtnFlex}
                />
              </View>
            </Card>
          ))}
        </View>
      )}

      {/* Filter Pills */}
      {alerts.length > 0 && (
        <View style={styles.filterRow}>
          {(
            [
              { key: 'ALL', count: alerts.length },
              { key: 'URGENT', count: needsActionList.length },
              { key: 'HANDLED', count: handledList.length },
            ] as const
          ).map((tab) => {
            const active = filter === tab.key;
            return (
              <Pressable
                key={tab.key}
                onPress={() => setFilter(tab.key)}
                style={[styles.filterPill, active && styles.filterPillActive]}
              >
                <T size="xs" bold color={active ? '#FFFFFF' : colors.textSecondary} numberOfLines={1}>
                  {t(`alert.filter.${tab.key}`)} ({tab.count})
                </T>
              </Pressable>
            );
          })}
        </View>
      )}

      {/* Active Medicine Alerts */}
      {visibleAlerts.length === 0 ? (
        <EmptyState icon="checkmark-done-circle" title={t('alert.empty')} subtitle={t('alert.emptySub')} />
      ) : (
        visibleAlerts.map((a) => {
          const medName = String(a.medicine?.name ?? a.medicineName ?? t('alert.medicine'));
          const dosage = a.medicine?.dosage ?? a.dosage ?? null;
          const imageUrl = a.medicine?.imageUrl ?? a.imageUrl ?? null;
          const foodKeyRaw = a.medicine?.foodNote ?? a.foodNote ?? null;
          const foodInfo = foodKeyRaw ? FOOD_MAP[foodKeyRaw] : undefined;
          const needsAccept = a.status === 'PENDING' || a.status === 'ESCALATED';

          const schedDate = a.scheduledAt ? toDate(a.scheduledAt) : null;
          const schedValid = Boolean(schedDate && !Number.isNaN(schedDate.getTime()));
          const diffSchedMs = schedValid ? schedDate!.getTime() - nowMs : 0;
          const timingText = schedValid
            ? diffSchedMs > 0
              ? t('alert.dueIn', { when: formatDurationShort(diffSchedMs) })
              : t('alert.overdueBy', { when: formatDurationShort(Math.abs(diffSchedMs)) })
            : null;

          const deadlineDate = a.deadlineAt ? toDate(a.deadlineAt) : null;
          const deadlineValid = Boolean(deadlineDate && !Number.isNaN(deadlineDate.getTime()));
          const escMs = deadlineValid ? deadlineDate!.getTime() - nowMs : null;

          return (
            <Card
              key={a.id}
              accent={accentColor(a.status)}
              onPress={() => router.push({ pathname: '/alert/[id]', params: { id: String(a.id) } })}
            >
              {/* Top Row: Thumbnail + Title + Status Badge */}
              <View style={styles.topRow}>
                <MedicineThumb
                  imageUrl={imageUrl}
                  size={54}
                  onPress={imageUrl ? () => setZoomPhoto({ url: imageUrl, title: medName }) : undefined}
                />
                <View style={styles.flexMin0}>
                  <View style={styles.titleBadgeRow}>
                    <T bold size="md" numberOfLines={2} style={styles.cardTitle}>
                      {medName}
                    </T>
                    <View style={styles.badgeWrap}>
                      <Badge label={t(`alert.status.${a.status}` as never)} tone={tone(a.status)} />
                    </View>
                  </View>

                  <T size="sm" color={colors.textMuted} numberOfLines={2} style={{ marginTop: 2 }}>
                    {t('alert.senior')}: {a.seniorName ?? '-'}
                    {a.familyName ? ` · ${a.familyName}` : ''}
                  </T>

                  <View style={styles.chipRow}>
                    {dosage && <Badge label={dosage} tone="primary" />}
                    {foodInfo && <Badge label={t(foodInfo.key)} tone={foodInfo.tone} />}
                    {(a.escalationLevel ?? 0) > 0 && (
                      <Badge label={t('alert.level', { n: a.escalationLevel ?? 0 })} tone="danger" />
                    )}
                  </View>
                </View>
              </View>

              {/* Timing & Acceptance Strip */}
              <View style={styles.timingBox}>
                <View style={styles.metaPill}>
                  <Ionicons name="time-outline" size={14} color={colors.primaryDark} />
                  <T size="xs" bold color={colors.text}>
                    {a.scheduledAt ? formatTime(a.scheduledAt) : '-'}
                  </T>
                  {timingText && (
                    <T size="xs" semibold color={diffSchedMs < 0 ? colors.dangerDark : colors.textMuted}>
                      · {timingText}
                    </T>
                  )}
                </View>
                {escMs !== null && needsAccept && (
                  <T size="xs" bold color={escMs <= 0 ? colors.danger : colors.warningDark}>
                    {escMs <= 0
                      ? t('alert.escalationDue')
                      : t('alert.escalatesIn', { when: formatDurationShort(escMs) })}
                  </T>
                )}
                {a.acceptedBy && (
                  <T size="xs" bold color={colors.successDark}>
                    {t('alert.acceptedBy', { name: a.acceptedBy })}
                  </T>
                )}
              </View>

              {/* Quick Actions */}
              <View style={styles.actionRowWrap}>
                {needsAccept && (
                  <Button
                    title={t('alert.quickAccept')}
                    variant="primary"
                    size="sm"
                    icon="hand-right"
                    loading={busyKey === `accept-${a.id}`}
                    onPress={() => { void acceptAlert(a.id); }}
                    style={styles.actionBtnFlex}
                  />
                )}
                {a.occurrenceId && (
                  <Button
                    title={t('alert.quickTaken')}
                    variant="success"
                    size="sm"
                    icon="checkmark"
                    loading={busyKey === `taken-${a.id}`}
                    onPress={() => { void quickConfirmTaken(a); }}
                    style={styles.actionBtnFlex}
                  />
                )}
                <Button
                  title={t('alert.quickVoice')}
                  variant="secondary"
                  size="sm"
                  icon="volume-high"
                  onPress={() => speakAlertVoice(a)}
                  style={styles.actionBtnCompact}
                />
                <Button
                  title={t('alert.details')}
                  variant="outline"
                  size="sm"
                  icon="arrow-forward"
                  onPress={() => router.push({ pathname: '/alert/[id]', params: { id: String(a.id) } })}
                  style={styles.actionBtnFlex}
                />
              </View>
            </Card>
          );
        })
      )}

      <MedicinePhotoModal
        visible={Boolean(zoomPhoto)}
        imageUrl={zoomPhoto?.url ?? null}
        title={zoomPhoto?.title ?? ''}
        onClose={() => setZoomPhoto(null)}
      />
      <View style={{ height: spacing.xl }} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  heroCard: {
    borderRadius: radius + 4,
    padding: spacing.lg,
    marginBottom: spacing.md,
    ...shadowPrimary,
  },
  heroTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    minWidth: 0,
  },
  heroTextBox: {
    flex: 1,
    minWidth: 0,
  },
  heroActions: {
    flexShrink: 0,
  },
  statRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  statTile: {
    flexGrow: 1,
    flexBasis: '28%',
    minWidth: 88,
    backgroundColor: 'rgba(255,255,255,0.16)',
    borderRadius: 14,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.22)',
  },
  sosBannerCard: {
    backgroundColor: colors.dangerLight,
    borderColor: '#FCA5A5',
  },
  sosRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minWidth: 0,
  },
  sosIconBox: {
    width: 42,
    height: 42,
    borderRadius: 13,
    backgroundColor: colors.danger,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  filterRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginBottom: spacing.md,
  },
  filterPill: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
  },
  filterPillActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    minWidth: 0,
  },
  medThumbBox: {
    width: 54,
    height: 54,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  flexMin0: {
    flex: 1,
    minWidth: 0,
  },
  titleBadgeRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: spacing.sm,
    minWidth: 0,
  },
  cardTitle: {
    flex: 1,
    minWidth: 0,
  },
  badgeWrap: {
    flexShrink: 0,
    maxWidth: '45%',
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 6,
  },
  timingBox: {
    marginTop: spacing.md,
    padding: spacing.sm,
    borderRadius: 12,
    backgroundColor: colors.bg,
    gap: 4,
  },
  metaPill: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 5,
  },
  timeMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 4,
  },
  actionRowWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  actionBtnFlex: {
    flexGrow: 1,
    flexBasis: '44%',
    minWidth: 125,
  },
  actionBtnCompact: {
    flexGrow: 0,
    minWidth: 88,
  },
});
