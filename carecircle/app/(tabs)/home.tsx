import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { router, useFocusEffect } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Platform, Pressable, RefreshControl, StyleSheet, View } from 'react-native';

import { CareReportPdfModal } from '../../components/CareReportPdfModal';
import { MedicineThumb } from '../../components/MedicineMedia';
import {
  ActionRow,
  ActionTile,
  Avatar,
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorView,
  Loading,
  ModalSheet,
  Screen,
  SectionTitle,
  T,
} from '../../components/ui';
import { api, errorMessage, isApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useBackgroundReminders } from '../../lib/backgroundReminders';
import { useBilling } from '../../lib/billing';
import { getCached, readCache, setCache } from '../../lib/cache';
import { useFamily } from '../../lib/family';
import {
  addDays,
  formatDate,
  formatDateTime,
  formatDayDate,
  formatDurationShort,
  formatLiveClock,
  formatTime,
  isValidDate,
  relativeTime,
  startOfDay,
  todayISO,
  toDate,
} from '../../lib/format';
import { useLang } from '../../lib/lang';
import { getCurrentLocationFast } from '../../lib/location';
import { usePowerSos } from '../../lib/powerSos';
import { useRealtime } from '../../lib/realtime';
import { downloadDailyReportPdf, type ReportSectionScope } from '../../lib/reportPdf';
import { isSosAlarmActive, playSound, stopSosAlarm, subscribeSosAlarm } from '../../lib/sounds';
import { colors, radius, shadow, shadowPrimary, spacing } from '../../lib/theme';
import type { ChatCall, CheckIn, CheckInPeriod, DailyReport, Overview, TodayOccurrence } from '../../lib/types';

const CHECKIN_PERIODS: CheckInPeriod[] = ['MORNING', 'AFTERNOON', 'NIGHT'];
const PERIOD_EMOJI: Record<CheckInPeriod, string> = { MORNING: '☀️', AFTERNOON: '⛅', NIGHT: '🌙' };

function currentPeriodForHour(hour: number): CheckInPeriod {
  if (hour < 12) return 'MORNING';
  if (hour < 17) return 'AFTERNOON';
  return 'NIGHT';
}

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(totalSec / 86400);
  const hrs = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const hms = `${String(hrs).padStart(2, '0')}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;
  return days > 0 ? `${days}d ${hms}` : hms;
}

type Shortcut = {
  key: string;
  subtitleKey?: string;
  icon: React.ComponentProps<typeof Ionicons>['name'];
  route: string;
  tone: string;
  bg: string;
};

const SHORTCUT_ROWS: [Shortcut, Shortcut][] = [
  [
    { key: 'home.sc.appointments', subtitleKey: 'home.sc.appointments.sub', icon: 'calendar', route: '/appointments', tone: colors.info, bg: colors.infoLight },
    { key: 'home.sc.doctors', subtitleKey: 'home.sc.doctors.sub', icon: 'medkit', route: '/doctors', tone: colors.success, bg: colors.successLight },
  ],
  [
    { key: 'home.sc.tasks', subtitleKey: 'home.sc.tasks.sub', icon: 'checkbox', route: '/tasks', tone: colors.primary, bg: colors.primaryLight },
    { key: 'home.sc.roster', subtitleKey: 'home.sc.roster.sub', icon: 'people', route: '/roster', tone: colors.info, bg: colors.infoLight },
  ],
  [
    { key: 'home.sc.health', subtitleKey: 'home.sc.health.sub', icon: 'heart', route: '/health', tone: colors.danger, bg: colors.dangerLight },
    { key: 'home.sc.expenses', subtitleKey: 'home.sc.expenses.sub', icon: 'wallet', route: '/expenses', tone: colors.warning, bg: colors.warningLight },
  ],
  [
    { key: 'home.sc.documents', subtitleKey: 'home.sc.documents.sub', icon: 'document-text', route: '/documents', tone: colors.primary, bg: colors.primaryLight },
    { key: 'profile.settings', subtitleKey: 'profile.account', icon: 'settings', route: '/settings', tone: colors.warning, bg: colors.warningLight },
  ],
];

const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const ATTENTION_META: Record<
  string,
  { icon: React.ComponentProps<typeof Ionicons>['name']; color: string; bg: string; route: string; tag: string }
> = {
  ALERT: { icon: 'alert-circle', color: colors.danger, bg: colors.dangerLight, route: '/(tabs)/alerts', tag: 'Alert' },
  MEDICINE: { icon: 'medical', color: colors.warning, bg: colors.warningLight, route: '/(tabs)/medicines', tag: 'Medicine' },
  CHECKIN: { icon: 'checkmark-circle', color: colors.primary, bg: colors.primaryLight, route: '/checkin', tag: 'Check-in' },
  TASK: { icon: 'checkbox-outline', color: colors.info, bg: colors.infoLight, route: '/tasks', tag: 'Task' },
  APPOINTMENT: { icon: 'calendar', color: '#0F766E', bg: '#CCFBF1', route: '/appointments', tag: 'Visit' },
};

function getTimeWish(hour: number): { text: string; icon: React.ComponentProps<typeof Ionicons>['name']; color: string } {
  if (hour >= 5 && hour < 12) return { text: 'Good Morning', icon: 'sunny', color: '#D97706' };
  if (hour >= 12 && hour < 17) return { text: 'Good Afternoon', icon: 'partly-sunny', color: '#EA580C' };
  if (hour >= 17 && hour < 21) return { text: 'Good Evening', icon: 'moon', color: colors.primary };
  return { text: 'Good Night', icon: 'cloudy-night', color: '#4F46E5' };
}

function statusTone(status: string): 'info' | 'success' | 'warning' | 'danger' {
  if (['CONFIRMED', 'TAKEN', 'COMPLETED'].includes(status)) return 'success';
  if (['MISSED', 'CANCELLED'].includes(status)) return 'danger';
  if (['ESCALATED', 'FOLLOW_UP_REQUIRED', 'UNCONFIRMED'].includes(status)) return 'warning';
  return 'info';
}

function formatScheduledDelta(scheduledAt: string | null | undefined, now: Date, t: (k: string, p?: Record<string, string | number>) => string): string {
  if (!scheduledAt) return '-';
  const d = toDate(scheduledAt);
  if (!isValidDate(d)) return formatTime(scheduledAt);
  const diffMs = d.getTime() - now.getTime();
  const rel = diffMs >= 0
    ? t('alert.dueIn', { when: formatDurationShort(diffMs) })
    : t('alert.overdueBy', { when: formatDurationShort(diffMs) });
  return `${formatTime(d)} · ${rel}`;
}

function getAlertTimerBanner(
  deadlineAt: string | null | undefined,
  status: string,
  escalationLevel: number | undefined,
  now: Date,
  t: (k: string, p?: Record<string, string | number>) => string
): { text: string; tone: 'warning' | 'danger' } | null {
  if (status !== 'PENDING' && status !== 'ESCALATED') return null;
  if (!deadlineAt) return null;
  const dl = toDate(deadlineAt);
  if (!isValidDate(dl)) return null;
  const diffMs = dl.getTime() - now.getTime();
  if (diffMs > 0) {
    return {
      text: t('alert.escalatesIn', { when: formatDurationShort(diffMs) }),
      tone: diffMs <= 120_000 ? 'danger' : 'warning',
    };
  }
  return {
    text: (escalationLevel ?? 0) >= 3 ? t('alert.maxEscalated') : t('alert.escalationDue'),
    tone: 'danger',
  };
}

export default function HomeScreen() {
  const { user, status: authStatus } = useAuth();
  const currentUserId = user?.id ?? 0;
  const { family, familyId, families, selectFamily, loading: familyLoading } = useFamily();
  const { t } = useLang();
  const {
    heartSafetyCompleted,
    nativeSupported,
    bgEnabled,
    pairError,
    retryDevicePair,
    androidHealth,
    openExactAlarmSettings,
    openBatterySettings,
    openAppNotificationSettings,
    openFullScreenIntentSettings,
  } = useBackgroundReminders();
  const { sosBusy, triggerInstantSos, lastSosError } = usePowerSos();
  const { inbox, unreadChatCount, connected, subscribe } = useRealtime();
  const { entitlement, openPlansModal, requireFeatureOrPrompt } = useBilling();
  const [now, setNow] = useState<Date>(() => new Date());
  const todayStr = todayISO(now);
  const [selectedDate, setSelectedDate] = useState(todayStr);
  const selectedDateRef = useRef(todayStr);
  const knownUrgentIdsRef = useRef<Set<number> | null>(null);

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  const cachedOverview = familyId ? (getCached<Overview>(`overview:${familyId}`) ?? null) : null;
  const cachedDaily = familyId ? (getCached<DailyReport>(`daily:${familyId}:${todayStr}`) ?? null) : null;

  const [overview, setOverview] = useState<Overview | null>(cachedOverview);
  const [loading, setLoading] = useState(!cachedOverview);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [switchOpen, setSwitchOpen] = useState(false);
  const [freshKey, setFreshKey] = useState<string | null>(null);
  const [dismissedSlotKey, setDismissedSlotKey] = useState<string | null>(null);
  const [checkInBusy, setCheckInBusy] = useState<string | null>(null);
  const [checkInToast, setCheckInToast] = useState<{ text: string; tone: 'success' | 'danger' } | null>(null);
  const [alarmPlaying, setAlarmPlaying] = useState(() => isSosAlarmActive());
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pdfFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => subscribeSosAlarm(setAlarmPlaying), []);
  useEffect(() => () => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    if (pdfFeedbackTimerRef.current) clearTimeout(pdfFeedbackTimerRef.current);
  }, []);

  // Day-wise calendar & daily report state
  const [weekOffset, setWeekOffset] = useState(0);
  const [dayReport, setDayReport] = useState<DailyReport | null>(cachedDaily);
  const [dayLoading, setDayLoading] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfFeedback, setPdfFeedback] = useState<{ text: string; tone: 'success' | 'danger' } | null>(null);
  const [pdfModal, setPdfModal] = useState<{
    open: boolean;
    section: ReportSectionScope;
    preset?: 'selected' | 'week' | 'lastMonth' | 'thisMonth';
  }>({ open: false, section: 'full', preset: 'selected' });
  const [attentionFilter, setAttentionFilter] = useState<string>('ALL');
  const [attentionExpanded, setAttentionExpanded] = useState(false);
  const [medsExpanded, setMedsExpanded] = useState(false);

  const weekDays = useMemo(() => {
    const base = startOfDay(toDate(todayStr));
    // Start 3 days before today + offset*7 so Today sits nicely in the middle by default
    const start = addDays(base, weekOffset * 7 - 3);
    return Array.from({ length: 7 }, (_, i) => {
      const d = addDays(start, i);
      return {
        iso: todayISO(d),
        dayName: SHORT_DAYS[d.getDay()],
        dayNum: d.getDate(),
        monthLabel: `${SHORT_MONTHS[d.getMonth()]} ${d.getFullYear()}`,
      };
    });
  }, [weekOffset, todayStr]);

  const loadDayReport = useCallback(async (dateIso: string) => {
    if (!familyId) return;
    const cacheKey = `daily:${familyId}:${dateIso}`;
    const mem = getCached<DailyReport>(cacheKey);
    if (mem) {
      setDayReport(mem);
    } else {
      setDayLoading(true);
    }
    try {
      const report = await api.get<DailyReport>(`/families/${familyId}/daily-report?date=${dateIso}`);
      setCache(cacheKey, report);
      if (selectedDateRef.current === dateIso) setDayReport(report);
    } catch {
      if (!mem && selectedDateRef.current === dateIso) setDayReport(null);
    } finally {
      setDayLoading(false);
    }
  }, [familyId]);

  const load = useCallback(async (silent = false) => {
    if (!familyId) {
      setLoading(false);
      setRefreshing(false);
      return;
    }
    const ovKey = `overview:${familyId}`;
    const currentToday = todayISO();
    const dateIso = selectedDateRef.current;
    const dayKey = `daily:${familyId}:${dateIso}`;
    const hasMem = Boolean(getCached<Overview>(ovKey));

    if (!hasMem) {
      const [persistedOv, persistedDay] = await Promise.all([
        readCache<Overview>(ovKey),
        readCache<DailyReport>(dayKey),
      ]);
      if (persistedOv) {
        setOverview(persistedOv);
        setLoading(false);
      } else if (!silent) {
        setLoading(true);
      }
      if (persistedDay && selectedDateRef.current === dateIso) {
        setDayReport(persistedDay);
      }
    }

    try {
      const [data, report] = await Promise.all([
        api.get<Overview>(`/families/${familyId}/overview?date=${currentToday}`),
        api.get<DailyReport>(`/families/${familyId}/daily-report?date=${dateIso}`).catch(() => null),
      ]);
      setCache(ovKey, data);
      setOverview(data);
      setFreshKey(`${familyId}:${currentUserId}`);
      setError(null);
      const nowMs = Date.now();
      const urgentIds = (data.activeAlerts ?? [])
        .filter((a) => {
          if (a.status === 'PENDING' && a.scheduledAt) {
            const sd = toDate(a.scheduledAt);
            if (isValidDate(sd) && sd.getTime() > nowMs) return false;
          }
          return a.status === 'PENDING' || a.status === 'ESCALATED';
        })
        .map((a) => a.id);
      if (knownUrgentIdsRef.current === null) {
        knownUrgentIdsRef.current = new Set(urgentIds);
      } else {
        const hasNewAlert = urgentIds.some((id) => !knownUrgentIdsRef.current!.has(id));
        urgentIds.forEach((id) => knownUrgentIdsRef.current!.add(id));
        if (hasNewAlert) void playSound('alert');
      }
      if (report && selectedDateRef.current === dateIso) {
        setCache(dayKey, report);
        setDayReport(report);
      }
    } catch (e) {
      if (!getCached<Overview>(ovKey)) setError(e);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [familyId, currentUserId]);

  useFocusEffect(
    useCallback(() => {
      void load(true);
      const poll = setInterval(() => {
        void load(true);
      }, 30_000);
      return () => clearInterval(poll);
    }, [load])
  );

  useEffect(() => {
    const unsub = subscribe((evt) => {
      if (evt.type === 'checkin:updated' && evt.familyId === familyId) {
        setOverview((prev) => {
          if (!prev) return prev;
          const list = prev.todayCheckIns ?? [];
          const idx = list.findIndex((c) => c.id === evt.checkIn.id);
          const nextList = idx >= 0 ? list.map((c, i) => (i === idx ? evt.checkIn : c)) : [...list, evt.checkIn];
          return {
            ...prev,
            todayCheckIns: nextList,
            pendingCheckIns:
              evt.checkIn.userId === currentUserId && evt.checkIn.status === 'SUBMITTED'
                ? prev.pendingCheckIns.filter((p) => p.id !== evt.checkIn.id)
                : prev.pendingCheckIns,
          };
        });
        void load(true);
      } else if (
        (evt.type === 'alert:sos' ||
          evt.type === 'alert:sos:updated' ||
          evt.type === 'alert:medicine' ||
          evt.type === 'alert:medicine:updated' ||
          evt.type === 'alert:appointment' ||
          evt.type === 'alert:appointment:updated' ||
          evt.type === 'doctor:linked') &&
        evt.familyId === familyId
      ) {
        void load(true);
      }
    });
    return unsub;
  }, [subscribe, familyId, currentUserId, load]);

  const selectDay = useCallback((dateIso: string) => {
    selectedDateRef.current = dateIso;
    setSelectedDate(dateIso);
    setAttentionFilter('ALL');
    setAttentionExpanded(false);
    setMedsExpanded(false);
    void loadDayReport(dateIso);
  }, [loadDayReport]);

  const showPdfNotice = useCallback((text: string, tone: 'success' | 'danger') => {
    setPdfFeedback({ text, tone });
    if (pdfFeedbackTimerRef.current) clearTimeout(pdfFeedbackTimerRef.current);
    pdfFeedbackTimerRef.current = setTimeout(() => setPdfFeedback(null), 4500);
  }, []);

  const exportDailyPdf = async () => {
    if (!familyId || pdfBusy) return;
    if (!requireFeatureOrPrompt('pdfExport', t('plans.lockedPdf'))) return;
    setPdfBusy(true);
    setPdfFeedback(null);
    try {
      await downloadDailyReportPdf(familyId, selectedDateRef.current, family?.name);
      showPdfNotice(t('home.pdfSaved'), 'success');
    } catch (e) {
      showPdfNotice(errorMessage(e), 'danger');
    } finally {
      setPdfBusy(false);
    }
  };

  const showQuickToast = useCallback((text: string, tone: 'success' | 'danger') => {
    setCheckInToast({ text, tone });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setCheckInToast(null);
    }, 5500);
  }, []);

  const submitQuickCheckIn = async (
    period: CheckInPeriod,
    response: 'FINE' | 'NEEDS_HELP',
    slotKeyToDismiss?: string
  ) => {
    if (!familyId || checkInBusy) return;
    setCheckInBusy(`${period}:${response}`);
    const existingMyRow = (overview?.todayCheckIns ?? []).find(
      (c) => c.userId === user?.id && c.period === period
    );
    try {
      const coords = response === 'NEEDS_HELP' ? await getCurrentLocationFast(4200) : null;
      const body = {
        period,
        response,
        ...(response === 'NEEDS_HELP'
          ? coords
            ? {
                latitude: coords.latitude,
                longitude: coords.longitude,
                locationShared: true,
                ...(coords.address ? { locationAddress: coords.address } : {}),
              }
            : { locationShared: false }
          : {}),
      };
      let updated: CheckIn;
      try {
        updated = await api.post<CheckIn>(`/families/${familyId}/check-ins/quick`, body);
      } catch (err) {
        // Resilient fallback if backend hasn't reloaded /quick yet but individual row exists
        if (isApiError(err) && err.status === 404 && existingMyRow?.id && existingMyRow.status !== 'SUBMITTED') {
          updated = await api.post<CheckIn>(`/check-ins/${existingMyRow.id}/respond`, {
            response,
            ...(response === 'NEEDS_HELP'
              ? coords
                ? {
                    latitude: coords.latitude,
                    longitude: coords.longitude,
                    locationShared: true,
                    ...(coords.address ? { locationAddress: coords.address } : {}),
                  }
                : { locationShared: false }
              : {}),
          });
        } else {
          throw err;
        }
      }
      setOverview((prev) => {
        if (!prev) return prev;
        const list = prev.todayCheckIns ?? [];
        const idx = list.findIndex((c) => c.id === updated.id);
        const nextList = idx >= 0 ? list.map((c, i) => (i === idx ? updated : c)) : [...list, updated];
        const next: Overview = {
          ...prev,
          todayCheckIns: nextList,
          pendingCheckIns: prev.pendingCheckIns.filter((p) => p.id !== updated.id && p.period !== period),
        };
        setCache(`overview:${familyId}`, next);
        return next;
      });
      if (slotKeyToDismiss) setDismissedSlotKey(slotKeyToDismiss);
      void playSound(response === 'NEEDS_HELP' ? 'sos' : 'confirm');
      showQuickToast(
        response === 'NEEDS_HELP'
          ? t('checkin.helpSent')
          : `${t(`checkin.${period.toLowerCase()}` as never)} · ${t('checkin.responded')}`,
        response === 'NEEDS_HELP' ? 'danger' : 'success'
      );
      void load(true);
    } catch (e) {
      showQuickToast(errorMessage(e), 'danger');
    } finally {
      setCheckInBusy(null);
    }
  };

  const triggerHomeSos = async () => {
    if (!familyId || sosBusy) return;
    const ev = await triggerInstantSos('I need help! (Emergency SOS)');
    if (ev) {
      const place = ev.locationAddress ? ` · ${ev.locationAddress}` : ev.locationShared ? ' · Live GPS shared' : '';
      showQuickToast(`Emergency SOS sent${place}! Voice alert sent to all family members.`, 'danger');
      void load(true);
    } else if (lastSosError) {
      showQuickToast(lastSosError, 'danger');
    }
  };

  const confirm = async (occurrenceId: number, status: 'TAKEN' | 'SKIPPED') => {
    try {
      await api.post(`/occurrences/${occurrenceId}/confirm`, { status });
      if (status === 'TAKEN') void playSound('confirm');
      await load(true);
    } catch (e) {
      setError(e);
    }
  };

  const completeTask = async (id: number) => {
    try {
      await api.patch(`/tasks/${id}`, { status: 'COMPLETED' });
      void playSound('confirm');
      await load(true);
    } catch (e) {
      setError(e);
    }
  };

  const startGroupVideoCall = async () => {
    if (!familyId) return;
    if (!requireFeatureOrPrompt('chatCalls', t('plans.lockedCalls'))) return;
    try {
      const res = await api.post<{ call: ChatCall }>(`/families/${familyId}/calls`, {
        calleeId: null,
        callType: 'VIDEO',
      });
      router.push({ pathname: '/call/[id]', params: { id: String(res.call.id) } });
    } catch (e) {
      setError(e);
    }
  };

  if ((authStatus === 'loading' || familyLoading) && !overview && !familyId) return <Screen><Loading /></Screen>;
  if (!familyId) {
    return (
      <Screen>
        <View style={styles.noFamilyWrap}>
          <LinearGradient colors={['#4C1D95', '#6D28D9', '#8B5CF6']} style={styles.noFamilyHero}>
            <View style={styles.noFamilyIcon}>
              <Ionicons name="people" size={38} color={colors.white} />
            </View>
            <T size="xl" bold color={colors.white} align="center" style={{ marginTop: spacing.md }}>
              {t('home.noFamily')}
            </T>
            <T size="sm" color="rgba(255,255,255,0.88)" align="center" style={{ marginTop: spacing.xs }}>
              {t('auth.taglineSub')}
            </T>
          </LinearGradient>
          {user?.role === 'admin' && (
            <>
              <Button
                title={t('admin.openPanel')}
                icon="shield-checkmark"
                size="lg"
                onPress={() => router.push('/(admin)/overview')}
                full
              />
              <View style={{ height: spacing.md }} />
            </>
          )}
          <Button
            title={t('home.createFamily')}
            icon="add-circle"
            size="lg"
            onPress={async () => {
              await api.post('/families', { name: `${user?.fullName ?? 'My'}'s Family` });
              await selectFamily((await api.get<{ items: { id: number }[] }>('/families')).items[0].id);
            }}
            full
          />
          <View style={{ height: spacing.md }} />
          <Button
            title={t('home.joinFamily')}
            variant="outline"
            icon="key-outline"
            size="lg"
            onPress={() => router.push('/(tabs)/family')}
            full
          />
        </View>
      </Screen>
    );
  }

  if (loading && !overview) return <Screen><Loading /></Screen>;
  if (error && !overview) return <Screen><ErrorView error={error} retry={() => load()} /></Screen>;

  const o = overview;
  const visibleActiveAlerts = (o?.activeAlerts ?? []).filter((al) => {
    if (al.status !== 'PENDING' || !al.scheduledAt) return true;
    const d = toDate(al.scheduledAt);
    return !isValidDate(d) || d.getTime() <= now.getTime();
  });
  const alertCount = visibleActiveAlerts.length;
  const todayMeds = o?.todayMedicines ?? [];
  const todayTakenCount = todayMeds.filter((m) => m.status === 'CONFIRMED').length;
  const todayMedPct = todayMeds.length > 0 ? Math.round((todayTakenCount / todayMeds.length) * 100) : 0;
  const taskCount = o?.pendingTasks.length ?? 0;

  // Daily report calculations for selected calendar day
  const isSelectedToday = selectedDate === todayStr;
  const mappedDayMeds: TodayOccurrence[] = (dayReport?.medicines ?? []).map((m) => ({
    occurrenceId: m.id,
    medicineId: m.medicine_id,
    name: m.name,
    dosage: m.dosage ?? null,
    imageUrl: m.image_url ?? null,
    scheduledAt: m.scheduled_at,
    time: m.scheduled_at.slice(11, 16),
    status: m.status as TodayOccurrence['status'],
    takenBy: m.confirmed_by_name ?? null,
  }));
  const activeDayMeds: TodayOccurrence[] = dayReport ? mappedDayMeds : isSelectedToday ? todayMeds : [];
  const dayTaken = activeDayMeds.filter((m) => m.status === 'CONFIRMED').length;
  const dayPending = activeDayMeds.filter((m) => m.status === 'SCHEDULED' || m.status === 'NOTIFIED').length;
  const dayMissed = activeDayMeds.filter((m) => m.status === 'MISSED').length;
  const dayTotal = activeDayMeds.length;
  const dayPct = dayTotal > 0 ? Math.round((dayTaken / dayTotal) * 100) : 0;
  const dayTakenPct = dayTotal > 0 ? Math.round((dayTaken / dayTotal) * 100) : 0;
  const dayPendingPct = dayTotal > 0 ? Math.round((dayPending / dayTotal) * 100) : 0;
  const dayMissedPct = dayTotal > 0 ? Math.max(0, 100 - dayTakenPct - dayPendingPct) : 0;
  const checkInDone = (dayReport?.checkins ?? []).filter((c) => c.status === 'SUBMITTED').length;
  const checkInTotal = (dayReport?.checkins ?? []).length;
  const dayAlertCount = (dayReport?.alerts ?? []).length;
  const dayOpenAlertCount = (dayReport?.alerts ?? []).filter(
    (a) => !['MEDICINE_CONFIRMED', 'RESOLVED', 'CANCELLED'].includes(String(a.status))
  ).length;
  const dayTaskCount = (dayReport?.tasks ?? []).length;
  const dayTaskDone = (dayReport?.tasks ?? []).filter((tk) => tk.status === 'COMPLETED').length;
  const dayApptCount = (dayReport?.appointments ?? []).length;
  const dayExpenseTotal = (dayReport?.expenses ?? []).reduce((sum, e) => sum + Number(e.amount || 0), 0);
  const dayShiftCount = (dayReport?.shifts ?? []).length;
  const dayHealthCount = (dayReport?.health ?? []).length;
  const missingRank: Record<string, number> = { ALERT: 0, MEDICINE: 1, APPOINTMENT: 2, CHECKIN: 3, TASK: 4 };
  const missingItems = [...(dayReport?.missing ?? [])]
    .filter((item) => {
      const itemDate = (item as { date?: string }).date;
      if (itemDate && itemDate > todayStr) return false;
      return true;
    })
    .sort((a, b) => (missingRank[a.kind] ?? 9) - (missingRank[b.kind] ?? 9));
  const attentionKinds = Array.from(new Set(missingItems.map((m) => m.kind)));
  const filteredMissing = attentionFilter === 'ALL'
    ? missingItems
    : missingItems.filter((m) => m.kind === attentionFilter);
  const visibleMissing = attentionExpanded ? filteredMissing : filteredMissing.slice(0, 4);
  const visibleDayMeds = medsExpanded ? activeDayMeds : activeDayMeds.slice(0, 4);

  const wish = getTimeWish(now.getHours());
  const selectedMonthTitle = weekDays[3]?.monthLabel ?? '';

  const activeCheckInPeriod = currentPeriodForHour(now.getHours());
  const activePeriodLabel = t(`checkin.${activeCheckInPeriod.toLowerCase()}` as never);
  const todayCheckIns = o?.todayCheckIns ?? [];
  const myTodayCheckIns = todayCheckIns.filter((c) => c.userId === user?.id);
  const myActiveCheckIn = myTodayCheckIns.find((c) => c.period === activeCheckInPeriod);
  const familySlotCheckIns = todayCheckIns.filter((c) => c.period === activeCheckInPeriod);
  const currentSlotKey = `${familyId}:${user?.id ?? 0}:${todayStr}:${activeCheckInPeriod}`;
  const needsMyActiveCheckIn = !myActiveCheckIn || myActiveCheckIn.status !== 'SUBMITTED';
  const autoAskVisible =
    Boolean(familyId && user?.id && heartSafetyCompleted && o && Array.isArray(o.todayCheckIns)) &&
    freshKey === `${familyId}:${user?.id ?? 0}` &&
    !switchOpen &&
    needsMyActiveCheckIn &&
    dismissedSlotKey !== currentSlotKey;

  const planExpiryIso = entitlement?.planExpiresAt ?? entitlement?.trialEndsAt ?? null;
  const planExpiryDate = planExpiryIso ? toDate(planExpiryIso) : null;
  const planRemainingMs =
    planExpiryDate && isValidDate(planExpiryDate) ? planExpiryDate.getTime() - now.getTime() : 0;
  const isPlanExpired =
    entitlement?.planStatus === 'EXPIRED' ||
    (Boolean(entitlement) && entitlement?.planStatus !== 'ADMIN' && planRemainingMs <= 0);
  const planCountdownText = isPlanExpired ? t('plans.expired') : formatCountdown(planRemainingMs);
  const planOfferText = entitlement?.offerBannerText?.trim() || '';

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
      {/* Time-based Personal Wish Header */}
      <View style={styles.header}>
        <View style={styles.headerLeft}>
          <Avatar name={user?.fullName ?? 'User'} uri={user?.avatarUrl} size={48} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <View style={styles.wishRow}>
              <Ionicons name={wish.icon} size={14} color={wish.color} />
              <T size="xs" bold color={wish.color}>{wish.text}</T>
            </View>
            <T size="lg" bold numberOfLines={1}>{user?.fullName ?? 'User'}</T>
          </View>
        </View>
        <Pressable
          onPress={() => setSwitchOpen(true)}
          style={({ pressed }) => [styles.familyPill, pressed && { opacity: 0.78 }]}
        >
          <Ionicons name="people" size={16} color={colors.primary} />
          <T size="xs" bold color={colors.primaryDark} numberOfLines={1} style={{ maxWidth: 88 }}>
            {family?.name ?? t('nav.family')}
          </T>
          <Ionicons name="chevron-down" size={14} color={colors.primary} />
        </Pressable>
      </View>

      {user?.role === 'admin' && (
        <Pressable
          onPress={() => router.push('/(admin)/overview')}
          style={({ pressed }) => [styles.adminBanner, pressed && { opacity: 0.85 }]}
        >
          <View style={styles.adminBannerIcon}>
            <Ionicons name="shield-checkmark" size={18} color={colors.white} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <T size="sm" bold color={colors.white} numberOfLines={1}>{t('admin.title')}</T>
            <T size="xs" color="rgba(255,255,255,0.85)" numberOfLines={1}>{t('admin.openPanel')}</T>
          </View>
          <Ionicons name="chevron-forward" size={18} color={colors.white} />
        </Pressable>
      )}

      {/* Live Real-Time Clock Strip */}
      <View style={styles.liveClockCard}>
        <View style={styles.liveClockLeft}>
          <View style={styles.liveBadge}>
            <View style={styles.liveDot} />
            <T size="xs" bold color={colors.successDark}>{t('home.liveTime').toUpperCase()}</T>
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <T size="sm" bold numberOfLines={1}>{formatDayDate(now)}</T>
            <T size="xs" color={colors.textMuted} numberOfLines={1}>{t('home.localTime')}</T>
          </View>
        </View>
        <View style={styles.liveClockPill}>
          <Ionicons name="time-outline" size={16} color={colors.primary} />
          <T size="md" bold color={colors.primaryDark} style={styles.clockDigits}>
            {formatLiveClock(now)}
          </T>
        </View>
      </View>

      {/* Live Daily Check-in Shortcut Card right on Homepage */}
      <Card
        accent={
          myActiveCheckIn?.response === 'NEEDS_HELP'
            ? colors.danger
            : needsMyActiveCheckIn
              ? colors.warning
              : colors.success
        }
        style={styles.quickCheckinCard}
      >
        <View style={styles.quickCheckinHead}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs, flex: 1, minWidth: 0 }}>
            <T size="md">{PERIOD_EMOJI[activeCheckInPeriod]}</T>
            <T bold size="base" numberOfLines={1} style={{ flex: 1 }}>
              {t('checkin.title')} · {activePeriodLabel}
            </T>
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
            {alarmPlaying && (
              <Pressable
                onPress={() => stopSosAlarm()}
                style={({ pressed }) => [styles.silenceChip, pressed && { opacity: 0.8 }]}
              >
                <Ionicons name="volume-mute" size={13} color="#FFFFFF" />
                <T size="xs" bold color="#FFFFFF">Silence</T>
              </Pressable>
            )}
            <Pressable onPress={() => router.push('/checkin')} hitSlop={8}>
              <T size="xs" bold color={colors.primary}>{t('home.viewAll')} →</T>
            </Pressable>
          </View>
        </View>

        {checkInToast && (
          <View
            style={[
              styles.quickToast,
              { backgroundColor: checkInToast.tone === 'danger' ? colors.dangerLight : colors.successLight },
            ]}
          >
            <T size="xs" bold color={checkInToast.tone === 'danger' ? '#991B1B' : '#047857'}>
              {checkInToast.text}
            </T>
          </View>
        )}

        {needsMyActiveCheckIn ? (
          <View style={{ marginTop: spacing.xs }}>
            <T size="sm" bold color={colors.text}>
              {t('checkin.askPrompt', { name: user?.fullName ?? t('common.member'), period: activePeriodLabel })}
            </T>
            <T size="xs" color={colors.textMuted} style={{ marginTop: 2 }}>
              {t('checkin.askSub')}
            </T>
            <View style={styles.quickCheckinActions}>
              <Button
                title={t('checkin.fine')}
                variant="success"
                size="sm"
                icon="checkmark"
                loading={checkInBusy === `${activeCheckInPeriod}:FINE`}
                disabled={Boolean(checkInBusy)}
                onPress={() => void submitQuickCheckIn(activeCheckInPeriod, 'FINE', currentSlotKey)}
                style={{ flex: 1 }}
              />
              <Button
                title={t('checkin.help')}
                variant="danger"
                size="sm"
                icon="alert"
                loading={checkInBusy === `${activeCheckInPeriod}:NEEDS_HELP`}
                disabled={Boolean(checkInBusy)}
                onPress={() => void submitQuickCheckIn(activeCheckInPeriod, 'NEEDS_HELP', currentSlotKey)}
                style={{ flex: 1 }}
              />
            </View>
          </View>
        ) : (
          <View style={styles.quickAnsweredRow}>
            <Badge
              label={`${t('checkin.you')}: ${t(`checkin.response.${myActiveCheckIn?.response ?? 'FINE'}` as never)}`}
              tone={myActiveCheckIn?.response === 'NEEDS_HELP' ? 'danger' : 'success'}
            />
            {myActiveCheckIn?.respondedAt && (
              <T size="xs" color={colors.textMuted} style={{ flex: 1 }} numberOfLines={1}>
                {formatTime(myActiveCheckIn.respondedAt)} ({relativeTime(myActiveCheckIn.respondedAt, now)})
              </T>
            )}
            {myActiveCheckIn?.response !== 'NEEDS_HELP' ? (
              <Pressable
                disabled={Boolean(checkInBusy)}
                onPress={() => void submitQuickCheckIn(activeCheckInPeriod, 'NEEDS_HELP')}
                style={({ pressed }) => [styles.quickHelpMiniBtn, pressed && { opacity: 0.78 }]}
              >
                <Ionicons name="alert-circle" size={14} color={colors.danger} />
                <T size="xs" bold color={colors.danger}>{t('checkin.help')}</T>
              </Pressable>
            ) : (
              <Pressable onPress={() => router.push('/sos')} style={styles.quickHelpMiniBtn}>
                <T size="xs" bold color={colors.danger}>{t('home.sc.sos')} →</T>
              </Pressable>
            )}
          </View>
        )}

        {/* Today's 3-slot summary for this user (Morning, Afternoon, Evening / Night) */}
        <View style={styles.slotStripRow}>
          {CHECKIN_PERIODS.map((p) => {
            const mine = myTodayCheckIns.find((c) => c.period === p);
            const done = mine?.status === 'SUBMITTED';
            const help = mine?.response === 'NEEDS_HELP';
            const isNow = p === activeCheckInPeriod;
            return (
              <View
                key={p}
                style={[
                  styles.slotMiniPill,
                  help
                    ? { backgroundColor: colors.dangerLight, borderColor: '#FCA5A5' }
                    : done
                      ? { backgroundColor: colors.successLight, borderColor: '#A7F3D0' }
                      : isNow
                        ? { backgroundColor: colors.warningLight, borderColor: '#FDE68A' }
                        : null,
                ]}
              >
                <T size="xs" bold numberOfLines={1} color={help ? colors.dangerDark : done ? colors.successDark : colors.text}>
                  {PERIOD_EMOJI[p]} {t(`checkin.${p.toLowerCase()}` as never).split(' ')[0]}
                </T>
                <T size="xs" color={help ? colors.dangerDark : done ? colors.successDark : colors.textMuted} numberOfLines={1}>
                  {done ? (help ? 'SOS' : t('checkin.response.FINE')) : isNow ? t('checkin.expectedStatus') : '-'}
                </T>
              </View>
            );
          })}
        </View>

        {/* Live per-member status row across all family members */}
        {familySlotCheckIns.length > 0 && (
          <View style={styles.familyCheckinWrap}>
            <T size="xs" semibold color={colors.textMuted} style={{ marginBottom: 4 }}>
              {t('checkin.familyStatus', { period: activePeriodLabel })}
            </T>
            <View style={styles.familyChipRow}>
              {familySlotCheckIns.map((ci) => {
                const isMe = ci.userId === user?.id;
                const isDone = ci.status === 'SUBMITTED';
                const isHelp = ci.response === 'NEEDS_HELP';
                const isOverdue = !isDone && ci.status === 'OVERDUE';
                const chipBg = isHelp || isOverdue ? colors.dangerLight : isDone ? colors.successLight : colors.surface;
                const chipColor = isHelp || isOverdue ? colors.dangerDark : isDone ? colors.successDark : colors.textMuted;
                const nameText = isMe ? t('checkin.you') : (ci.fullName ?? t('common.member'));
                const statusWord = isDone
                  ? t(`checkin.response.${ci.response ?? 'FINE'}` as never)
                  : t((isOverdue ? 'checkin.overdue' : 'checkin.expectedStatus') as never);
                return (
                  <View key={ci.id} style={[styles.memberStatusChip, { backgroundColor: chipBg }]}>
                    <Ionicons
                      name={isHelp ? 'alert-circle' : isDone ? 'checkmark-circle' : 'time-outline'}
                      size={13}
                      color={chipColor}
                    />
                    <T size="xs" bold color={chipColor} numberOfLines={1}>
                      {nameText}: {statusWord}
                    </T>
                  </View>
                );
              })}
            </View>
          </View>
        )}
      </Card>

      {/* Care Overview Hero Card */}
      <LinearGradient colors={['#3B0764', '#5B21B6', '#7C3AED']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.summaryHero}>
        <View pointerEvents="none" style={styles.heroOrb1} />
        <View pointerEvents="none" style={styles.heroOrb2} />

        <View style={styles.summaryTop}>
          <View style={styles.summaryIdentity}>
            <View style={styles.familyBadgeIcon}>
              <Ionicons name="shield-checkmark" size={22} color={colors.white} />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <T size="xl" bold color={colors.white} numberOfLines={1}>
                {family?.name ?? t('nav.family')}
              </T>
              <T size="sm" color="rgba(255,255,255,0.82)" numberOfLines={1} style={{ marginTop: 1 }}>
                {t('home.memberCount', { n: o?.memberCount ?? 0 })}
              </T>
            </View>
          </View>
          <Pressable
            onPress={() => void triggerHomeSos()}
            disabled={sosBusy}
            android_ripple={{ color: 'rgba(255,255,255,0.22)' }}
            style={({ pressed }) => [styles.sosMiniBtn, pressed && { opacity: 0.85 }, sosBusy && { opacity: 0.7 }]}
            accessibilityRole="button"
            accessibilityLabel={t('home.sc.sos')}
          >
            <Ionicons name="alert-circle" size={19} color={colors.white} />
            <T size="sm" bold color={colors.white}>{sosBusy ? '...' : t('home.sc.sos')}</T>
          </Pressable>
        </View>

        <View style={styles.statsRow}>
          <Pressable
            onPress={() => router.push('/(tabs)/medicines')}
            android_ripple={{ color: 'rgba(255,255,255,0.16)' }}
            style={({ pressed }) => [styles.statTile, pressed && { opacity: 0.85 }]}
          >
            <View style={styles.statTileHead}>
              <View style={[styles.statIconCircle, { backgroundColor: 'rgba(16, 185, 129, 0.28)' }]}>
                <Ionicons name="medkit" size={18} color="#A7F3D0" />
              </View>
              <Ionicons name="chevron-forward" size={14} color="rgba(255,255,255,0.65)" />
            </View>
            <T size="xl" bold color={colors.white} style={styles.statValue}>
              {todayTakenCount}/{todayMeds.length}
            </T>
            <T size="xs" semibold color="rgba(255,255,255,0.88)" numberOfLines={1}>
              {t('nav.medicines')}
            </T>
            <View style={styles.heroMiniTrack}>
              <View style={[styles.heroMiniFill, { width: `${todayMedPct}%` }]} />
            </View>
          </Pressable>

          <Pressable
            onPress={() => router.push('/(tabs)/alerts')}
            android_ripple={{ color: 'rgba(255,255,255,0.16)' }}
            style={({ pressed }) => [
              styles.statTile,
              alertCount > 0 && styles.statTileAlert,
              pressed && { opacity: 0.85 },
            ]}
          >
            <View style={styles.statTileHead}>
              <View
                style={[
                  styles.statIconCircle,
                  { backgroundColor: alertCount > 0 ? 'rgba(251, 191, 36, 0.34)' : 'rgba(255,255,255,0.2)' },
                ]}
              >
                <Ionicons name="notifications" size={18} color={alertCount > 0 ? '#FEF08A' : colors.white} />
              </View>
              <Ionicons name="chevron-forward" size={14} color="rgba(255,255,255,0.65)" />
            </View>
            <T size="xl" bold color={alertCount > 0 ? '#FEF08A' : colors.white} style={styles.statValue}>
              {alertCount}
            </T>
            <T size="xs" semibold color="rgba(255,255,255,0.88)" numberOfLines={1}>
              {t('nav.alerts')}
            </T>
          </Pressable>

          <Pressable
            onPress={() => router.push('/tasks')}
            android_ripple={{ color: 'rgba(255,255,255,0.16)' }}
            style={({ pressed }) => [styles.statTile, pressed && { opacity: 0.85 }]}
          >
            <View style={styles.statTileHead}>
              <View style={[styles.statIconCircle, { backgroundColor: 'rgba(96, 165, 250, 0.28)' }]}>
                <Ionicons name="checkbox" size={18} color="#BFDBFE" />
              </View>
              <Ionicons name="chevron-forward" size={14} color="rgba(255,255,255,0.65)" />
            </View>
            <T size="xl" bold color={colors.white} style={styles.statValue}>
              {taskCount}
            </T>
            <T size="xs" semibold color="rgba(255,255,255,0.88)" numberOfLines={1}>
              {t('home.sc.tasks')}
            </T>
          </Pressable>
        </View>
      </LinearGradient>

      {/* Family Care Plan Status, Start/Expiry Dates, Offer & Live Countdown */}
      {entitlement && entitlement.planStatus !== 'ADMIN' && (
        <Card
          accent={isPlanExpired ? colors.danger : entitlement.planStatus === 'PAID' ? colors.success : colors.primary}
          style={styles.planHomeCard}
        >
          {planOfferText.length > 0 && (
            <View style={styles.planOfferStrip}>
              <Ionicons name="pricetag" size={14} color={colors.white} />
              <T size="xs" bold color={colors.white} numberOfLines={2} style={{ flex: 1, minWidth: 0 }}>
                {planOfferText}
              </T>
            </View>
          )}
          <View style={styles.planTopRow}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <T bold size="sm" numberOfLines={1}>{entitlement.planName}</T>
                <Badge
                  label={
                    isPlanExpired
                      ? t('plans.expired')
                      : entitlement.planStatus === 'PAID'
                        ? t('plans.active')
                        : t('plans.trial')
                  }
                  tone={isPlanExpired ? 'danger' : entitlement.planStatus === 'PAID' ? 'success' : 'primary'}
                />
              </View>
              {entitlement.planStartedAt && planExpiryIso && (
                <T size="xs" color={colors.textMuted} style={{ marginTop: 4 }} numberOfLines={2}>
                  {t('plans.datesSummary', {
                    start: formatDateTime(entitlement.planStartedAt),
                    end: formatDateTime(planExpiryIso),
                  })}
                </T>
              )}
            </View>
          </View>
          <View style={styles.planBottomRow}>
            <View
              style={[
                styles.planCountdownPill,
                isPlanExpired && { backgroundColor: colors.dangerLight, borderColor: '#FCA5A5' },
              ]}
            >
              <Ionicons
                name={isPlanExpired ? 'lock-closed' : 'timer-outline'}
                size={15}
                color={isPlanExpired ? colors.dangerDark : colors.primaryDark}
              />
              <T
                size="xs"
                bold
                color={isPlanExpired ? colors.dangerDark : colors.primaryDark}
                numberOfLines={1}
                style={styles.clockDigits}
              >
                {planCountdownText}
              </T>
            </View>
            <Pressable
              onPress={() => openPlansModal(isPlanExpired ? t('plans.lockedGeneric') : null)}
              style={({ pressed }) => [
                styles.planActionBtn,
                isPlanExpired && { backgroundColor: colors.danger },
                pressed && { opacity: 0.85 },
              ]}
            >
              <Ionicons name={isPlanExpired ? 'lock-open-outline' : 'diamond-outline'} size={14} color={colors.white} />
              <T size="xs" bold color={colors.white}>
                {isPlanExpired ? t('plans.renewBtn') : t('plans.viewPlans')}
              </T>
            </Pressable>
          </View>
        </Card>
      )}

      {/* Family Chat & Calls Quick Card */}
      <Card
        accent={unreadChatCount > 0 ? colors.primary : undefined}
        onPress={() => router.push('/(tabs)/chat')}
      >
        <View style={styles.chatHomeRow}>
          <View style={styles.chatHomeIcon}>
            <Ionicons name="chatbubbles" size={21} color={colors.primary} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <T bold size="base" numberOfLines={1} style={{ flex: 1 }}>
                {t('home.familyChat')}
              </T>
              {unreadChatCount > 0 ? (
                <Badge label={t('home.unreadMsgs', { n: unreadChatCount })} tone="danger" />
              ) : (
                <View style={styles.chatLiveChip}>
                  <View style={[styles.liveDot, { backgroundColor: connected ? colors.success : colors.warning }]} />
                  <T size="xs" semibold color={colors.textMuted}>{t('home.liveTime')}</T>
                </View>
              )}
            </View>
            <T size="xs" color={colors.textMuted} numberOfLines={1} style={{ marginTop: 2 }}>
              {inbox?.group?.lastMessage
                ? `${inbox.group.lastMessage.senderName}: ${inbox.group.lastMessage.body ?? inbox.group.lastMessage.kind}`
                : t('chat.inboxSub')}
            </T>
          </View>
          <Pressable
            onPress={(e) => {
              e.stopPropagation();
              void startGroupVideoCall();
            }}
            style={({ pressed }) => [styles.chatVideoBtn, pressed && { opacity: 0.78 }]}
            accessibilityLabel={t('call.videoCall')}
          >
            <Ionicons name="videocam" size={18} color="#FFFFFF" />
          </Pressable>
        </View>
      </Card>

      {/* Unified Day-Wise Care Report & Stats Card + PDF Export */}
      <SectionTitle title={t('home.dailyReport')} />
      <Card style={styles.dailyReportCard}>
        <View style={styles.calHeader}>
          <View style={styles.calMonthWrap}>
            <View style={styles.calMonthIcon}>
              <Ionicons name="calendar" size={16} color={colors.primary} />
            </View>
            <T bold size="base" numberOfLines={1}>{selectedMonthTitle}</T>
          </View>
          <View style={styles.calNavRow}>
            {(!isSelectedToday || weekOffset !== 0) && (
              <Pressable
                onPress={() => { setWeekOffset(0); selectDay(todayStr); }}
                style={styles.todayBtn}
              >
                <T size="xs" bold color={colors.primary}>{t('common.today')}</T>
              </Pressable>
            )}
            <Pressable onPress={() => setWeekOffset((w) => w - 1)} hitSlop={8} style={styles.calArrowBtn}>
              <Ionicons name="chevron-back" size={16} color={colors.text} />
            </Pressable>
            <Pressable onPress={() => setWeekOffset((w) => w + 1)} hitSlop={8} style={styles.calArrowBtn}>
              <Ionicons name="chevron-forward" size={16} color={colors.text} />
            </Pressable>
          </View>
        </View>

        {/* 7-day Interactive Calendar Strip */}
        <View style={styles.weekStrip}>
          {weekDays.map((d) => {
            const active = d.iso === selectedDate;
            const isToday = d.iso === todayStr;
            return (
              <Pressable
                key={d.iso}
                onPress={() => selectDay(d.iso)}
                style={[styles.dayCell, active && styles.dayCellActive, isToday && !active && styles.dayCellToday]}
              >
                <T size="xs" semibold color={active ? 'rgba(255,255,255,0.86)' : colors.textMuted}>
                  {d.dayName}
                </T>
                <T size="md" bold color={active ? colors.white : isToday ? colors.primary : colors.text} style={{ marginTop: 2 }}>
                  {d.dayNum}
                </T>
                <View
                  style={[
                    styles.todayDot,
                    { backgroundColor: active ? colors.white : isToday ? colors.primary : 'transparent' },
                  ]}
                />
              </Pressable>
            );
          })}
        </View>

        {/* Unified Adherence & Day KPIs */}
        <View style={styles.reportHeroBox}>
          <View style={styles.reportHeader}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <T bold size="base" numberOfLines={1}>
                {isSelectedToday ? `${t('common.today')} · ${formatDate(selectedDate)}` : formatDate(selectedDate)}
              </T>
              <T size="xs" color={colors.textMuted} numberOfLines={1} style={{ marginTop: 2 }}>
                {dayTotal > 0
                  ? `${dayTaken}/${dayTotal} ${t('nav.medicines').toLowerCase()} · ${checkInDone}/${checkInTotal} ${t('home.sc.checkin').toLowerCase()}`
                  : `${checkInDone}/${checkInTotal} ${t('home.sc.checkin').toLowerCase()}`}
              </T>
            </View>
            {dayLoading ? (
              <ActivityIndicator size="small" color={colors.primary} />
            ) : (
              <Badge
                label={dayTotal > 0 ? t('home.adherence', { n: dayPct }) : t('common.none')}
                tone={dayTotal === 0 ? 'neutral' : dayPct === 100 ? 'success' : dayMissed > 0 ? 'danger' : 'primary'}
              />
            )}
          </View>

          {dayTotal > 0 && (
            <View style={styles.reportTrack}>
              {dayTakenPct > 0 && <View style={[styles.reportSegTaken, { width: `${dayTakenPct}%` }]} />}
              {dayPendingPct > 0 && <View style={[styles.reportSegPending, { width: `${dayPendingPct}%` }]} />}
              {dayMissedPct > 0 && <View style={[styles.reportSegMissed, { width: `${dayMissedPct}%` }]} />}
            </View>
          )}

          {/* Clean 2x2 Day Stats Grid (replaces the repetitive 8-row stacked Status card) */}
          <View style={styles.dayGridRow}>
            <Pressable
              onPress={() => router.push('/(tabs)/medicines')}
              style={({ pressed }) => [styles.dayStatTile, styles.dayTileViolet, pressed && { opacity: 0.85 }]}
            >
              <View style={styles.dayStatTop}>
                <View style={[styles.dayStatIcon, { backgroundColor: colors.primaryLight }]}>
                  <Ionicons name="medical" size={16} color={colors.primary} />
                </View>
                <Ionicons name="chevron-forward" size={14} color={colors.textMuted} />
              </View>
              <T size="lg" bold color={colors.text} style={{ marginTop: 6 }}>
                {dayTotal > 0 ? `${dayTaken}/${dayTotal}` : '0'}
              </T>
              <T size="xs" bold color={colors.primaryDark} numberOfLines={1}>{t('nav.medicines')}</T>
              <T size="xs" color={dayMissed > 0 ? colors.danger : colors.textMuted} numberOfLines={1}>
                {dayMissed > 0 ? `${dayMissed} ${t('med.missed').toLowerCase()}` : dayPending > 0 ? `${dayPending} ${t('med.scheduled').toLowerCase()}` : t('med.taken')}
              </T>
            </Pressable>

            <Pressable
              onPress={() => router.push('/checkin')}
              style={({ pressed }) => [styles.dayStatTile, styles.dayTileGreen, pressed && { opacity: 0.85 }]}
            >
              <View style={styles.dayStatTop}>
                <View style={[styles.dayStatIcon, { backgroundColor: colors.successLight }]}>
                  <Ionicons name="checkmark-circle" size={16} color={colors.success} />
                </View>
                <Ionicons name="chevron-forward" size={14} color={colors.textMuted} />
              </View>
              <T size="lg" bold color={colors.text} style={{ marginTop: 6 }}>
                {checkInTotal > 0 ? `${checkInDone}/${checkInTotal}` : '0'}
              </T>
              <T size="xs" bold color={colors.successDark} numberOfLines={1}>{t('home.sc.checkin')}</T>
              <T size="xs" color={colors.textMuted} numberOfLines={1}>
                {checkInTotal - checkInDone > 0 ? `${checkInTotal - checkInDone} waiting` : 'All checked'}
              </T>
            </Pressable>
          </View>

          <View style={styles.dayGridRow}>
            <Pressable
              onPress={() => router.push('/(tabs)/alerts')}
              style={({ pressed }) => [
                styles.dayStatTile,
                dayOpenAlertCount > 0 ? styles.dayTileDanger : styles.dayTileNeutral,
                pressed && { opacity: 0.85 },
              ]}
            >
              <View style={styles.dayStatTop}>
                <View style={[styles.dayStatIcon, { backgroundColor: dayOpenAlertCount > 0 ? colors.dangerLight : colors.bg }]}>
                  <Ionicons name="notifications" size={16} color={dayOpenAlertCount > 0 ? colors.danger : colors.textMuted} />
                </View>
                <Ionicons name="chevron-forward" size={14} color={colors.textMuted} />
              </View>
              <T size="lg" bold color={dayOpenAlertCount > 0 ? colors.dangerDark : colors.text} style={{ marginTop: 6 }}>
                {dayAlertCount}
              </T>
              <T size="xs" bold color={dayOpenAlertCount > 0 ? colors.dangerDark : colors.text} numberOfLines={1}>
                {t('nav.alerts')}
              </T>
              <T size="xs" color={dayOpenAlertCount > 0 ? colors.danger : colors.textMuted} numberOfLines={1}>
                {dayOpenAlertCount > 0 ? `${dayOpenAlertCount} open` : 'All clear'}
              </T>
            </Pressable>

            <Pressable
              onPress={() => router.push('/tasks')}
              style={({ pressed }) => [styles.dayStatTile, styles.dayTileInfo, pressed && { opacity: 0.85 }]}
            >
              <View style={styles.dayStatTop}>
                <View style={[styles.dayStatIcon, { backgroundColor: colors.infoLight }]}>
                  <Ionicons name="clipboard" size={16} color={colors.info} />
                </View>
                <Ionicons name="chevron-forward" size={14} color={colors.textMuted} />
              </View>
              <T size="lg" bold color={colors.text} style={{ marginTop: 6 }}>
                {dayTaskCount} · {dayApptCount}
              </T>
              <T size="xs" bold color={colors.infoDark} numberOfLines={1}>
                {t('home.sc.tasks')} · {t('home.sc.appointments')}
              </T>
              <T size="xs" color={colors.textMuted} numberOfLines={1}>
                {dayTaskDone}/{dayTaskCount} done · {dayApptCount} visits
              </T>
            </Pressable>
          </View>

          {(dayExpenseTotal > 0 || dayHealthCount > 0 || dayShiftCount > 0) && (
            <View style={styles.dayExtrasRow}>
              {dayExpenseTotal > 0 && (
                <Pressable onPress={() => router.push('/expenses')} style={styles.dayExtraChip}>
                  <Ionicons name="wallet-outline" size={13} color={colors.warningDark} />
                  <T size="xs" bold color={colors.warningDark}>₹{dayExpenseTotal.toFixed(0)}</T>
                </Pressable>
              )}
              {dayHealthCount > 0 && (
                <Pressable onPress={() => router.push('/health')} style={[styles.dayExtraChip, { backgroundColor: colors.dangerLight }]}>
                  <Ionicons name="heart-outline" size={13} color={colors.dangerDark} />
                  <T size="xs" bold color={colors.dangerDark}>{dayHealthCount} {t('home.sc.health')}</T>
                </Pressable>
              )}
              {dayShiftCount > 0 && (
                <Pressable onPress={() => router.push('/roster')} style={[styles.dayExtraChip, { backgroundColor: colors.infoLight }]}>
                  <Ionicons name="people-outline" size={13} color={colors.infoDark} />
                  <T size="xs" bold color={colors.infoDark}>{dayShiftCount} {t('home.sc.roster')}</T>
                </Pressable>
              )}
            </View>
          )}
        </View>

        {/* Download PDF Report Action Bar (Single Day + Custom Date Range / Last Month) */}
        <View style={styles.reportPdfBar}>
          <View style={{ flex: 1, minWidth: 140 }}>
            <T size="xs" bold color={colors.text}>{formatDate(selectedDate)}</T>
            <T size="xs" color={colors.textMuted} numberOfLines={2}>
              {missingItems.length > 0 ? `${missingItems.length} item(s) need attention` : t('home.allClearDay')}
            </T>
          </View>
          <View style={styles.pdfBtnGroup}>
            <Pressable
              onPress={() => {
                if (!requireFeatureOrPrompt('pdfExport', t('plans.lockedPdf'))) return;
                setPdfModal({ open: true, section: 'full', preset: 'lastMonth' });
              }}
              style={({ pressed }) => [styles.pdfRangeBtn, pressed && { opacity: 0.85 }]}
              accessibilityRole="button"
              accessibilityLabel={t('home.customRangePdf')}
            >
              <Ionicons name="calendar-outline" size={15} color={colors.primaryDark} />
              <T size="xs" bold color={colors.primaryDark}>{t('home.customRangePdf')}</T>
            </Pressable>
            <Pressable
              onPress={() => void exportDailyPdf()}
              disabled={pdfBusy}
              style={({ pressed }) => [styles.pdfDownloadBtn, pressed && { opacity: 0.85 }, pdfBusy && { opacity: 0.7 }]}
              accessibilityRole="button"
              accessibilityLabel={t('home.downloadPdf')}
            >
              {pdfBusy ? (
                <ActivityIndicator size="small" color={colors.white} />
              ) : (
                <Ionicons name="download-outline" size={16} color={colors.white} />
              )}
              <T size="xs" bold color={colors.white}>
                {pdfBusy ? t('home.downloadingPdf') : t('home.downloadPdf')}
              </T>
            </Pressable>
          </View>
        </View>

        {pdfFeedback && (
          <View
            style={[
              styles.quickToast,
              { backgroundColor: pdfFeedback.tone === 'danger' ? colors.dangerLight : colors.successLight },
            ]}
          >
            <T size="xs" bold color={pdfFeedback.tone === 'danger' ? colors.dangerDark : colors.successDark}>
              {pdfFeedback.text}
            </T>
          </View>
        )}
      </Card>

      {/* Needs Attention — unified single card with PDF export (Last Month / Custom Dates) */}
      {dayReport && (
        <View style={{ marginTop: spacing.lg }}>
          <SectionTitle
            title={t('home.needsAttention')}
            action={{
              label: t('home.downloadPdf'),
              onPress: () => {
                if (!requireFeatureOrPrompt('pdfExport', t('plans.lockedPdf'))) return;
                setPdfModal({ open: true, section: 'attention', preset: 'lastMonth' });
              },
            }}
          />
          <Card style={styles.groupedListCard}>
            {missingItems.length === 0 ? (
              <View style={styles.attentionClearRow}>
                <View style={styles.attentionClearIcon}>
                  <Ionicons name="checkmark-done-circle" size={24} color={colors.success} />
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <T bold color={colors.successDark}>{t('home.allClearDay')}</T>
                  <T size="xs" color={colors.textMuted} style={{ marginTop: 2 }}>{t('home.allClearDaySub')}</T>
                </View>
              </View>
            ) : (
              <>
                <View style={styles.attentionHeaderRow}>
                  <Badge
                    label={`${missingItems.length} ${t('home.needsAttention').toLowerCase()}`}
                    tone={missingItems.some((m) => m.kind === 'ALERT' || m.detail.includes('missed')) ? 'danger' : 'warning'}
                  />
                  {attentionKinds.length > 1 && (
                    <View style={styles.attentionFilterRow}>
                      <Pressable
                        onPress={() => { setAttentionFilter('ALL'); setAttentionExpanded(false); }}
                        style={[styles.filterChip, attentionFilter === 'ALL' && styles.filterChipActive]}
                      >
                        <T size="xs" bold color={attentionFilter === 'ALL' ? colors.white : colors.textMuted}>
                          {t('home.filterAll')}
                        </T>
                      </Pressable>
                      {attentionKinds.map((k) => {
                        const meta = ATTENTION_META[k] ?? { tag: k };
                        const active = attentionFilter === k;
                        return (
                          <Pressable
                            key={k}
                            onPress={() => { setAttentionFilter(k); setAttentionExpanded(false); }}
                            style={[styles.filterChip, active && styles.filterChipActive]}
                          >
                            <T size="xs" bold color={active ? colors.white : colors.textMuted}>{meta.tag}</T>
                          </Pressable>
                        );
                      })}
                    </View>
                  )}
                </View>

                {visibleMissing.map((m, idx) => {
                  const meta = ATTENTION_META[m.kind] ?? ATTENTION_META.TASK;
                  const isLast = idx === visibleMissing.length - 1;
                  return (
                    <Pressable
                      key={`${m.kind}-${m.label}-${idx}`}
                      onPress={() => router.push(meta.route as never)}
                      style={({ pressed }) => [
                        styles.groupedRow,
                        !isLast && styles.groupedRowDivider,
                        pressed && { opacity: 0.78 },
                      ]}
                    >
                      <View style={[styles.attentionRowIcon, { backgroundColor: meta.bg }]}>
                        <Ionicons name={meta.icon} size={17} color={meta.color} />
                      </View>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <View style={styles.attentionTitleLine}>
                          <T size="sm" bold numberOfLines={2} style={{ flexGrow: 1, flexShrink: 1, minWidth: 0 }}>
                            {m.label}
                          </T>
                          <View style={[styles.kindMiniTag, { backgroundColor: meta.bg }]}>
                            <T size="xs" bold color={meta.color}>{meta.tag}</T>
                          </View>
                        </View>
                        <T size="xs" color={colors.textMuted} numberOfLines={2} style={{ marginTop: 2 }}>
                          {m.detail}
                        </T>
                      </View>
                      <Ionicons name="chevron-forward" size={16} color={colors.textMuted} style={{ flexShrink: 0 }} />
                    </Pressable>
                  );
                })}

                {filteredMissing.length > 4 && (
                  <Pressable
                    onPress={() => setAttentionExpanded((v) => !v)}
                    style={styles.expandListFooter}
                  >
                    <T size="xs" bold color={colors.primary}>
                      {attentionExpanded
                        ? t('home.showLessItems')
                        : t('home.showAllItems', { n: filteredMissing.length })}
                    </T>
                    <Ionicons
                      name={attentionExpanded ? 'chevron-up' : 'chevron-down'}
                      size={14}
                      color={colors.primary}
                    />
                  </Pressable>
                )}
              </>
            )}
          </Card>
        </View>
      )}

      {Platform.OS === 'android' &&
        nativeSupported &&
        bgEnabled &&
        (!androidHealth ||
          !androidHealth.notificationsEnabled ||
          !androidHealth.exactAlarmAllowed ||
          !androidHealth.batteryOptimizationIgnored ||
          !androidHealth.fullScreenIntentAllowed ||
          !androidHealth.enabled ||
          !androidHealth.hasToken ||
          Boolean(pairError)) && (
          <Card style={{ marginBottom: spacing.md, borderColor: colors.warning, borderWidth: 1, backgroundColor: colors.warningLight }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
              <Ionicons name="shield-half-outline" size={20} color={colors.warningDark} />
              <View style={{ flex: 1 }}>
                <T bold size="sm" color={colors.warningDark}>
                  {t('profile.androidProtectionTitle')}
                </T>
                <T size="xs" color={colors.warningDark} style={{ marginTop: 2 }}>
                  {!androidHealth
                    ? t('profile.androidCheckingStatus')
                    : !androidHealth.enabled || !androidHealth.hasToken
                      ? `${t('profile.androidPairingWait')}${pairError ? ` (${pairError})` : ''}`
                      : t('profile.androidProtectionWarn')}
                </T>
              </View>
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, marginTop: spacing.sm }}>
              {(!androidHealth || !androidHealth.enabled || !androidHealth.hasToken || Boolean(pairError)) && (
                <Button
                  title={t('profile.retryPairing')}
                  size="sm"
                  variant="outline"
                  icon="refresh-outline"
                  onPress={retryDevicePair}
                />
              )}
              {androidHealth && !androidHealth.notificationsEnabled && (
                <Button
                  title={t('profile.allowNotifications')}
                  size="sm"
                  variant="outline"
                  icon="notifications-outline"
                  onPress={openAppNotificationSettings}
                />
              )}
              {androidHealth && !androidHealth.exactAlarmAllowed && (
                <Button
                  title={t('profile.allowExactAlarms')}
                  size="sm"
                  variant="outline"
                  icon="alarm-outline"
                  onPress={openExactAlarmSettings}
                />
              )}
              {androidHealth && !androidHealth.batteryOptimizationIgnored && (
                <Button
                  title={t('profile.allowBatteryUnrestricted')}
                  size="sm"
                  variant="outline"
                  icon="battery-charging-outline"
                  onPress={openBatterySettings}
                />
              )}
              {androidHealth && !androidHealth.fullScreenIntentAllowed && (
                <Button
                  title={t('profile.allowLockscreenCalls')}
                  size="sm"
                  variant="outline"
                  icon="call-outline"
                  onPress={openFullScreenIntentSettings}
                />
              )}
            </View>
          </Card>
        )}

      {/* Alert dashboard — single grouped card instead of stacked multi-card walls */}
      {alertCount > 0 && (
        <>
          <Pressable onPress={() => router.push('/(tabs)/alerts')} style={({ pressed }) => [styles.alertBanner, pressed && { opacity: 0.88 }]}>
            <View style={styles.alertBannerIcon}>
              <Ionicons name="warning" size={22} color={colors.danger} />
            </View>
            <View style={styles.alertBannerBody}>
              <T bold color={colors.dangerDark} numberOfLines={2} style={styles.alertBannerTitle}>
                {t('home.activeAlertsBanner', { n: alertCount })}
              </T>
              <T size="xs" color={colors.danger} semibold numberOfLines={1} style={{ marginTop: 2 }}>
                {t('home.viewAlerts')} →
              </T>
            </View>
            <Ionicons name="chevron-forward" size={18} color={colors.danger} style={{ flexShrink: 0 }} />
          </Pressable>

          <Card style={styles.groupedListCard}>
            {visibleActiveAlerts.slice(0, 3).map((al, idx, arr) => {
              const timerBanner = getAlertTimerBanner(al.deadlineAt, al.status, al.escalationLevel, now, t);
              const isConfirmed = al.status === 'MEDICINE_CONFIRMED';
              return (
                <Pressable
                  key={al.id}
                  onPress={() => router.push({ pathname: '/alert/[id]', params: { id: String(al.id) } })}
                  style={({ pressed }) => [
                    styles.groupedRow,
                    idx < arr.length - 1 && styles.groupedRowDivider,
                    pressed && { opacity: 0.78 },
                  ]}
                >
                  <View style={[styles.attentionRowIcon, { backgroundColor: isConfirmed ? colors.successLight : colors.dangerLight }]}>
                    <Ionicons name={isConfirmed ? 'checkmark-circle' : 'alarm'} size={18} color={isConfirmed ? colors.success : colors.danger} />
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <View style={styles.attentionTitleLine}>
                      <T bold size="sm" numberOfLines={2} style={{ flexGrow: 1, flexShrink: 1, minWidth: 0 }}>
                        {al.medicineName ?? t('alert.medicine')}
                      </T>
                      <Badge label={t(`alert.status.${al.status}` as never)} tone={isConfirmed ? 'success' : 'danger'} />
                    </View>
                    <T size="xs" color={colors.textMuted} numberOfLines={1} style={{ marginTop: 2 }}>
                      {formatScheduledDelta(al.scheduledAt, now, t)}
                      {al.acceptedBy ? ` · ${al.acceptedBy}` : ''}
                    </T>
                    {timerBanner && (
                      <T size="xs" bold color={timerBanner.tone === 'danger' ? colors.dangerDark : colors.warningDark} style={[styles.clockDigits, { marginTop: 3 }]}>
                        {timerBanner.text}
                      </T>
                    )}
                  </View>
                  <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
                </Pressable>
              );
            })}
            {alertCount > 3 && (
              <Pressable onPress={() => router.push('/(tabs)/alerts')} style={styles.expandListFooter}>
                <T size="xs" bold color={colors.danger}>{t('home.viewAll')} ({alertCount}) →</T>
              </Pressable>
            )}
          </Card>
        </>
      )}

      {/* Selected Day Medicines — single grouped card */}
      <SectionTitle
        title={isSelectedToday ? t('home.todayMedicines') : `${formatDate(selectedDate)} · ${t('nav.medicines')}`}
        action={{ label: t('home.viewAll'), onPress: () => router.push('/(tabs)/medicines') }}
      />
      {activeDayMeds.length === 0 ? (
        <EmptyState
          icon="medkit-outline"
          title={t('med.emptyToday')}
          action={{ label: t('med.add'), onPress: () => router.push('/medication/add') }}
        />
      ) : (
        <Card style={styles.groupedListCard}>
          {visibleDayMeds.map((m, idx) => {
            const schedSource = m.scheduledAt ?? m.time ?? '';
            const showRel = isSelectedToday && (m.status === 'SCHEDULED' || m.status === 'NOTIFIED') && Boolean(m.scheduledAt);
            const canAct = isSelectedToday && (m.status === 'SCHEDULED' || m.status === 'NOTIFIED');
            return (
              <View
                key={m.occurrenceId}
                style={[styles.groupedMedBlock, idx < visibleDayMeds.length - 1 && styles.groupedRowDivider]}
              >
                <Pressable
                  onPress={() => router.push({ pathname: '/medication/[id]', params: { id: String(m.medicineId) } })}
                  style={({ pressed }) => [styles.medRow, pressed && { opacity: 0.78 }]}
                >
                  {m.imageUrl ? (
                    <MedicineThumb imageUrl={m.imageUrl} size={42} />
                  ) : (
                    <View style={styles.timePill}>
                      <Ionicons name="time" size={13} color={colors.primaryDark} />
                      <T size="xs" bold color={colors.primaryDark}>
                        {schedSource ? formatTime(schedSource) : '--:--'}
                      </T>
                    </View>
                  )}
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <T bold numberOfLines={1}>{m.name}</T>
                    <T size="xs" color={colors.textMuted} numberOfLines={1}>
                      {m.imageUrl && schedSource ? `${formatTime(schedSource)} · ` : ''}
                      {showRel ? `${m.dosage ?? '-'} · ${relativeTime(m.scheduledAt!, now)}` : (m.dosage ?? '-')}
                    </T>
                  </View>
                  <Badge label={t(`med.${String(m.status).toLowerCase()}` as never)} tone={statusTone(m.status)} />
                </Pressable>
                {canAct && (
                  <View style={styles.medInlineActions}>
                    <Button title={t('med.confirmTaken')} variant="success" size="sm" icon="checkmark" onPress={() => confirm(m.occurrenceId, 'TAKEN')} style={{ flex: 1 }} />
                    <Button title={t('med.skip')} variant="secondary" size="sm" onPress={() => confirm(m.occurrenceId, 'SKIPPED')} style={{ flex: 1 }} />
                  </View>
                )}
              </View>
            );
          })}
          {activeDayMeds.length > 4 && (
            <Pressable onPress={() => setMedsExpanded((v) => !v)} style={styles.expandListFooter}>
              <T size="xs" bold color={colors.primary}>
                {medsExpanded ? t('home.showLessItems') : t('home.showAllItems', { n: activeDayMeds.length })}
              </T>
              <Ionicons name={medsExpanded ? 'chevron-up' : 'chevron-down'} size={14} color={colors.primary} />
            </Pressable>
          )}
        </Card>
      )}

      {/* Pending tasks — single grouped card */}
      <SectionTitle title={t('home.pendingTasks')} action={{ label: t('home.viewAll'), onPress: () => router.push('/tasks') }} />
      {(o?.pendingTasks.length ?? 0) === 0 ? (
        <Card style={styles.quietCard}>
          <View style={styles.quietRow}>
            <View style={styles.quietIcon}>
              <Ionicons name="checkmark-done" size={18} color={colors.success} />
            </View>
            <T size="sm" color={colors.textMuted}>{t('home.noPendingTasks')}</T>
          </View>
        </Card>
      ) : (
        <Card style={styles.groupedListCard}>
          {(o?.pendingTasks ?? []).slice(0, 4).map((task, idx, arr) => (
            <Pressable
              key={task.id}
              onPress={() => completeTask(task.id)}
              style={({ pressed }) => [
                styles.groupedRow,
                idx < arr.length - 1 && styles.groupedRowDivider,
                pressed && { opacity: 0.78 },
              ]}
            >
              <Ionicons name="ellipse-outline" size={21} color={colors.primary} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <T bold size="sm" numberOfLines={1}>{task.title}</T>
                <T size="xs" color={colors.textMuted} numberOfLines={1}>{task.assignedToName ?? t('task.unassigned')}</T>
              </View>
              <Badge
                label={t(`task.priority.${task.priority}` as never)}
                tone={task.priority === 'URGENT' ? 'danger' : task.priority === 'HIGH' ? 'warning' : 'info'}
              />
            </Pressable>
          ))}
        </Card>
      )}

      {/* Upcoming appointments — single grouped card */}
      <SectionTitle title={t('home.upcomingAppointments')} action={{ label: t('home.viewAll'), onPress: () => router.push('/appointments') }} />
      {(o?.upcomingAppointments.length ?? 0) === 0 ? (
        <Card style={styles.quietCard}>
          <View style={styles.quietRow}>
            <View style={[styles.quietIcon, { backgroundColor: colors.infoLight }]}>
              <Ionicons name="calendar-outline" size={18} color={colors.info} />
            </View>
            <T size="sm" color={colors.textMuted}>{t('home.noAppointments')}</T>
          </View>
        </Card>
      ) : (
        <Card style={styles.groupedListCard}>
          {(o?.upcomingAppointments ?? []).slice(0, 4).map((a, idx, arr) => (
            <Pressable
              key={a.id}
              onPress={() => router.push('/appointments')}
              style={({ pressed }) => [
                styles.groupedRow,
                idx < arr.length - 1 && styles.groupedRowDivider,
                pressed && { opacity: 0.78 },
              ]}
            >
              <View style={[styles.shortcutIcon, { backgroundColor: colors.infoLight }]}>
                <Ionicons name="calendar" size={18} color={colors.info} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <T bold size="sm" numberOfLines={1}>{a.doctorName ?? t('appt.doctor')}</T>
                <T size="xs" color={colors.textMuted} numberOfLines={1}>{formatTime(a.appointmentAt)}{a.reason ? ` · ${a.reason}` : ''}</T>
              </View>
              {(a.doctorPhone || a.doctorUserId) ? (
                <View style={{ flexDirection: 'row', gap: 6 }}>
                  {a.doctorPhone && (
                    <Pressable
                      onPress={(e) => {
                        e.stopPropagation();
                        void Linking.openURL(`tel:${a.doctorPhone}`);
                      }}
                      style={{ width: 32, height: 32, borderRadius: 10, backgroundColor: colors.infoLight, alignItems: 'center', justifyContent: 'center' }}
                      accessibilityLabel={t('appt.callDoctor')}
                    >
                      <Ionicons name="call" size={16} color={colors.info} />
                    </Pressable>
                  )}
                  <Pressable
                    onPress={(e) => {
                      e.stopPropagation();
                      router.push({ pathname: '/chat/[id]', params: { id: a.doctorUserId ? String(a.doctorUserId) : 'group' } });
                    }}
                    style={{ width: 32, height: 32, borderRadius: 10, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' }}
                    accessibilityLabel={t('appt.openDoctorChat')}
                  >
                    <Ionicons name="chatbubbles" size={16} color={colors.primaryDark} />
                  </Pressable>
                </View>
              ) : (
                <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
              )}
            </Pressable>
          ))}
        </Card>
      )}

      {/* Low stock — single grouped card */}
      {(o?.lowStock.length ?? 0) > 0 && (
        <>
          <SectionTitle title={t('home.lowStock')} />
          <Card accent={colors.warning} style={styles.groupedListCard}>
            {(o?.lowStock ?? []).map((s, idx, arr) => (
              <View key={s.id} style={[styles.groupedRow, idx < arr.length - 1 && styles.groupedRowDivider]}>
                <T bold size="sm" style={{ flex: 1, minWidth: 0 }}>{s.name}</T>
                <Badge label={`${s.quantity} ${s.unit ?? ''}`} tone="warning" />
              </View>
            ))}
          </Card>
        </>
      )}

      {/* Quick actions — Priority 2-up gradient row + compact Care Tools */}
      <SectionTitle title={t('home.quickActions')} />
      <ActionRow>
        <Pressable
          onPress={() => router.push('/checkin')}
          android_ripple={{ color: 'rgba(255,255,255,0.2)' }}
          style={({ pressed }) => [styles.priorityCardWrap, pressed && { opacity: 0.9 }]}
          accessibilityRole="button"
          accessibilityLabel={t('home.sc.checkin')}
        >
          <LinearGradient colors={['#047857', '#059669', '#10B981']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.priorityGrad}>
            <View style={styles.priorityTopRow}>
              <View style={styles.priorityIconBox}>
                <Ionicons name="checkmark-circle" size={22} color="#FFFFFF" />
              </View>
              <View style={styles.priorityArrow}>
                <Ionicons name="arrow-forward" size={14} color="#047857" />
              </View>
            </View>
            <View style={styles.priorityText}>
              <T size="sm" bold color="#FFFFFF" numberOfLines={1}>{t('home.sc.checkin')}</T>
              <T size="xs" color="rgba(255,255,255,0.88)" numberOfLines={1}>{t('home.sc.checkin.sub')}</T>
            </View>
          </LinearGradient>
        </Pressable>

        <Pressable
          onPress={() => void triggerHomeSos()}
          disabled={sosBusy}
          android_ripple={{ color: 'rgba(255,255,255,0.2)' }}
          style={({ pressed }) => [styles.priorityCardWrap, pressed && { opacity: 0.9 }, sosBusy && { opacity: 0.7 }]}
          accessibilityRole="button"
          accessibilityLabel={t('home.sc.sos')}
        >
          <LinearGradient colors={['#B91C1C', '#DC2626', '#EF4444']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.priorityGrad}>
            <View style={styles.priorityTopRow}>
              <View style={styles.priorityIconBox}>
                <Ionicons name="alert-circle" size={22} color="#FFFFFF" />
              </View>
              <View style={styles.priorityArrow}>
                <Ionicons name="send" size={14} color="#B91C1C" />
              </View>
            </View>
            <View style={styles.priorityText}>
              <T size="sm" bold color="#FFFFFF" numberOfLines={1}>{t('home.sc.sos')}</T>
              <T size="xs" color="rgba(255,255,255,0.88)" numberOfLines={1}>
                {sosBusy ? 'Sending SOS...' : t('home.sc.sos.sub')}
              </T>
            </View>
          </LinearGradient>
        </Pressable>
      </ActionRow>

      {SHORTCUT_ROWS.map(([left, right], idx) => (
        <ActionRow key={idx}>
          <ActionTile
            icon={left.icon}
            label={t(left.key)}
            subtitle={left.subtitleKey ? t(left.subtitleKey) : undefined}
            tone={left.tone}
            bg={left.bg}
            onPress={() => router.push(left.route as never)}
          />
          <ActionTile
            icon={right.icon}
            label={t(right.key)}
            subtitle={right.subtitleKey ? t(right.subtitleKey) : undefined}
            tone={right.tone}
            bg={right.bg}
            onPress={() => router.push(right.route as never)}
          />
        </ActionRow>
      ))}

      <View style={{ height: spacing.xl }} />

      {/* Family switcher modal */}
      <ModalSheet visible={switchOpen} onClose={() => setSwitchOpen(false)} title={t('home.switchFamily')}>
        {families.map((f) => {
          const active = f.id === familyId;
          return (
            <Pressable
              key={f.id}
              onPress={() => {
                void selectFamily(f.id);
                setSwitchOpen(false);
              }}
              style={[styles.switchItem, active && styles.switchItemActive]}
            >
              <T bold={active} color={active ? colors.primary : colors.text}>
                {f.name}
              </T>
              {active && <Ionicons name="checkmark-circle" size={20} color={colors.primary} />}
            </Pressable>
          );
        })}
        <Button title={t('common.close')} variant="secondary" onPress={() => setSwitchOpen(false)} full style={{ marginTop: spacing.md }} />
      </ModalSheet>

      {/* Auto First-Visit Daily Check-in Prompt (Morning / Afternoon / Evening) */}
      <ModalSheet
        visible={autoAskVisible}
        onClose={() => setDismissedSlotKey(currentSlotKey)}
        title={`${PERIOD_EMOJI[activeCheckInPeriod]} ${activePeriodLabel} · ${t('checkin.title')}`}
      >
        <View style={styles.promptHero}>
          <T size="lg" bold align="center" color={colors.text}>
            {t('checkin.askPrompt', { name: user?.fullName ?? t('common.member'), period: activePeriodLabel })}
          </T>
          <T size="sm" color={colors.textMuted} align="center" style={{ marginTop: 6 }}>
            {t('checkin.askSub')}
          </T>
        </View>

        <View style={styles.promptActions}>
          <Button
            title={t('checkin.fine')}
            variant="success"
            size="lg"
            icon="checkmark-circle"
            loading={checkInBusy === `${activeCheckInPeriod}:FINE`}
            disabled={Boolean(checkInBusy)}
            onPress={() => void submitQuickCheckIn(activeCheckInPeriod, 'FINE', currentSlotKey)}
            full
          />
          <Button
            title={t('checkin.help')}
            variant="danger"
            size="lg"
            icon="alert-circle"
            loading={checkInBusy === `${activeCheckInPeriod}:NEEDS_HELP`}
            disabled={Boolean(checkInBusy)}
            onPress={() => void submitQuickCheckIn(activeCheckInPeriod, 'NEEDS_HELP', currentSlotKey)}
            full
          />
          <T size="xs" color={colors.dangerDark} align="center">
            {t('checkin.helpSub')}
          </T>
        </View>

        <Pressable
          onPress={() => setDismissedSlotKey(currentSlotKey)}
          style={styles.promptLaterBtn}
        >
          <T size="sm" semibold color={colors.textMuted}>{t('checkin.later')}</T>
        </Pressable>
      </ModalSheet>

      <CareReportPdfModal
        visible={pdfModal.open}
        onClose={() => setPdfModal((curr) => ({ ...curr, open: false }))}
        familyId={familyId}
        familyName={family?.name}
        defaultDate={selectedDate}
        initialSection={pdfModal.section}
        initialPreset={pdfModal.preset}
        onDownloaded={(msg) => showPdfNotice(msg, 'success')}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  noFamilyWrap: {
    flex: 1,
    justifyContent: 'center',
    paddingVertical: spacing.xl,
  },
  noFamilyHero: {
    borderRadius: 24,
    padding: spacing.xl,
    alignItems: 'center',
    marginBottom: spacing.xl,
    ...shadowPrimary,
  },
  noFamilyIcon: {
    width: 72,
    height: 72,
    borderRadius: 24,
    backgroundColor: 'rgba(255,255,255,0.2)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    marginBottom: spacing.lg,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    flex: 1,
    minWidth: 0,
  },
  wishRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginBottom: 1,
  },
  familyPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 7,
    flexShrink: 0,
    ...shadow,
  },
  liveClockCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 16,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    marginBottom: spacing.md,
    ...shadow,
  },
  liveClockLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flex: 1,
    minWidth: 0,
  },
  liveBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.successLight,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
    flexShrink: 0,
  },
  liveDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: colors.success,
  },
  liveClockPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 6,
    flexShrink: 0,
  },
  clockDigits: {
    fontVariant: ['tabular-nums'],
  },
  chatHomeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  chatHomeIcon: {
    width: 44,
    height: 44,
    borderRadius: 14,
    backgroundColor: colors.primaryLight,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  chatLiveChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.bg,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  chatVideoBtn: {
    width: 40,
    height: 40,
    borderRadius: 13,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  summaryHero: {
    borderRadius: 24,
    padding: spacing.xl,
    marginBottom: spacing.sm,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
    overflow: 'hidden',
    ...shadowPrimary,
  },
  heroOrb1: {
    position: 'absolute',
    width: 170,
    height: 170,
    borderRadius: 85,
    backgroundColor: 'rgba(255,255,255,0.08)',
    top: -65,
    right: -40,
  },
  heroOrb2: {
    position: 'absolute',
    width: 110,
    height: 110,
    borderRadius: 55,
    backgroundColor: 'rgba(255,255,255,0.06)',
    bottom: -45,
    left: -30,
  },
  summaryTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: spacing.md,
  },
  summaryIdentity: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    flex: 1,
    minWidth: 0,
  },
  familyBadgeIcon: {
    width: 46,
    height: 46,
    borderRadius: 15,
    backgroundColor: 'rgba(255,255,255,0.2)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.28)',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  sosMiniBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#EF4444',
    paddingHorizontal: 16,
    minHeight: 44,
    borderRadius: 999,
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.38)',
    flexShrink: 0,
  },
  statsRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: spacing.sm,
    marginTop: spacing.lg,
  },
  statTile: {
    flex: 1,
    backgroundColor: 'rgba(255,255,255,0.15)',
    borderRadius: 18,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.22)',
  },
  statTileAlert: {
    backgroundColor: 'rgba(245, 158, 11, 0.24)',
    borderColor: 'rgba(253, 224, 71, 0.45)',
  },
  statTileHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  statIconCircle: {
    width: 34,
    height: 34,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  statValue: {
    marginTop: spacing.sm,
  },
  heroMiniTrack: {
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.2)',
    marginTop: spacing.sm,
    overflow: 'hidden',
  },
  heroMiniFill: {
    height: 4,
    borderRadius: 2,
    backgroundColor: '#6EE7B7',
  },
  dailyReportCard: {
    padding: spacing.md,
  },
  calHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.md,
  },
  calMonthWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    flex: 1,
    minWidth: 0,
  },
  calMonthIcon: {
    width: 30,
    height: 30,
    borderRadius: 10,
    backgroundColor: colors.primaryLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  calNavRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  todayBtn: {
    backgroundColor: colors.primarySoft,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    marginRight: 4,
  },
  calArrowBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  weekStrip: {
    flexDirection: 'row',
    gap: 6,
  },
  dayCell: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: spacing.sm,
    borderRadius: 14,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  dayCellActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  dayCellToday: {
    borderColor: colors.primary,
    backgroundColor: colors.primarySoft,
  },
  todayDot: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
    marginTop: 4,
  },
  reportHeroBox: {
    marginTop: spacing.md,
    padding: spacing.md,
    borderRadius: 16,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  reportHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  reportTrack: {
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.border,
    marginTop: spacing.sm,
    overflow: 'hidden',
    flexDirection: 'row',
  },
  reportSegTaken: {
    height: 8,
    backgroundColor: colors.success,
  },
  reportSegPending: {
    height: 8,
    backgroundColor: colors.warning,
  },
  reportSegMissed: {
    height: 8,
    backgroundColor: colors.danger,
  },
  dayGridRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  dayStatTile: {
    flex: 1,
    borderRadius: 14,
    padding: spacing.sm,
    borderWidth: 1,
  },
  dayTileViolet: {
    backgroundColor: '#FAF5FF',
    borderColor: colors.primaryBorder,
  },
  dayTileGreen: {
    backgroundColor: '#ECFDF5',
    borderColor: '#A7F3D0',
  },
  dayTileDanger: {
    backgroundColor: '#FEF2F2',
    borderColor: '#FECACA',
  },
  dayTileNeutral: {
    backgroundColor: colors.white,
    borderColor: colors.border,
  },
  dayTileInfo: {
    backgroundColor: '#EFF6FF',
    borderColor: '#BFDBFE',
  },
  dayStatTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  dayStatIcon: {
    width: 28,
    height: 28,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayExtrasRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    marginTop: spacing.sm,
  },
  dayExtraChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.warningLight,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  reportPdfBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.md,
    paddingTop: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  pdfBtnGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: spacing.xs,
    flexShrink: 0,
  },
  pdfRangeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    paddingHorizontal: 11,
    paddingVertical: 9,
    borderRadius: 12,
  },
  pdfDownloadBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.primary,
    paddingHorizontal: 13,
    paddingVertical: 10,
    borderRadius: 12,
    ...shadowPrimary,
  },
  groupedListCard: {
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.md,
  },
  groupedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: 11,
  },
  groupedRowDivider: {
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  groupedMedBlock: {
    paddingVertical: 10,
  },
  medInlineActions: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  attentionClearRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.sm,
  },
  attentionClearIcon: {
    width: 40,
    height: 40,
    borderRadius: 13,
    backgroundColor: colors.successLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  attentionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: spacing.xs,
    paddingVertical: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  attentionFilterRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 5,
  },
  filterChip: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: colors.bg,
  },
  filterChipActive: {
    backgroundColor: colors.primary,
  },
  attentionRowIcon: {
    width: 34,
    height: 34,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  attentionTitleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    rowGap: 4,
  },
  kindMiniTag: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
  },
  expandListFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  alertBanner: {
    backgroundColor: colors.dangerLight,
    borderWidth: 1,
    borderColor: '#FECACA',
    borderRadius: radius,
    padding: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginTop: spacing.lg,
    marginBottom: spacing.sm,
    overflow: 'hidden',
  },
  alertBannerIcon: {
    width: 42,
    height: 42,
    borderRadius: 14,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  alertBannerBody: {
    flex: 1,
    minWidth: 0,
  },
  alertBannerTitle: {
    flexShrink: 1,
  },
  medRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  timePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.primaryLight,
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  quietCard: {
    paddingVertical: spacing.md,
  },
  quietRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  quietIcon: {
    width: 32,
    height: 32,
    borderRadius: 10,
    backgroundColor: colors.successLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  shortcutIcon: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  switchItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderRadius: 12,
    marginBottom: 4,
  },
  switchItemActive: {
    backgroundColor: colors.primarySoft,
  },
  priorityCardWrap: {
    flex: 1,
    borderRadius: 16,
    overflow: 'hidden',
    ...shadow,
  },
  priorityGrad: {
    padding: spacing.md,
    minHeight: 102,
    justifyContent: 'space-between',
  },
  priorityTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  priorityIconBox: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: 'rgba(255,255,255,0.22)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.3)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  priorityArrow: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: colors.white,
    alignItems: 'center',
    justifyContent: 'center',
  },
  priorityText: {
    marginTop: spacing.sm,
  },
  quickCheckinCard: {
    marginBottom: spacing.md,
  },
  quickCheckinHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  silenceChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.danger,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  quickToast: {
    borderRadius: 10,
    paddingHorizontal: spacing.sm,
    paddingVertical: 7,
    marginTop: spacing.xs,
  },
  quickCheckinActions: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  quickAnsweredRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.xs,
    flexWrap: 'wrap',
  },
  quickHelpMiniBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.dangerLight,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  slotStripRow: {
    flexDirection: 'row',
    gap: 6,
    marginTop: spacing.sm,
  },
  slotMiniPill: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 6,
    paddingHorizontal: 6,
    borderRadius: 10,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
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
  memberStatusChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
  },
  promptHero: {
    backgroundColor: colors.primarySoft,
    borderRadius: 16,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  promptActions: {
    gap: spacing.sm,
  },
  promptLaterBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: spacing.md,
    marginTop: spacing.xs,
  },
  adminBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: '#3B0764',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    borderRadius: 16,
    marginBottom: spacing.md,
    ...shadowPrimary,
  },
  adminBannerIcon: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: 'rgba(255,255,255,0.18)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  planHomeCard: {
    marginBottom: spacing.md,
  },
  planOfferStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#D97706',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    marginBottom: spacing.sm,
  },
  planTopRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  planBottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    flexWrap: 'wrap',
    marginTop: spacing.sm,
    paddingTop: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  planCountdownPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: '#DDD6FE',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
  },
  planActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.primary,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 10,
  },
});
