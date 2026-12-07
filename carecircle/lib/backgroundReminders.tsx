import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, NativeModules, PermissionsAndroid, Platform } from 'react-native';

import { api } from './api';
import { useAuth } from './auth';
import { ensureApiBaseReady, getApiBase } from './config';
import { useEasyMode } from './easy';
import { useFamily } from './family';
import { useLang } from './lang';
import type { DeviceUpcomingScheduleItem, User } from './types';
import { HeartSafetyModal } from '../components/HeartSafetyModal';

const CLIENT_ID_KEY = 'cc_client_device_id_v1';
const BG_ENABLED_KEY = 'cc_bg_reminders_enabled_v1';
const PAIR_INFO_KEY = 'cc_bg_reminder_pair_v1';
const UPCOMING_CACHE_KEY = 'cc_bg_reminder_upcoming_v1';
const HEART_ANSWERED_PREFIX = 'cc_heart_answered_u_';

function readWebHeartAnswered(userId: number): boolean {
  try {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem(`${HEART_ANSWERED_PREFIX}${userId}`) === '1';
    }
  } catch {
    /* ignore */
  }
  return false;
}

function writeLocalHeartAnswered(userId: number): void {
  const key = `${HEART_ANSWERED_PREFIX}${userId}`;
  try {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(key, '1');
    }
  } catch {
    /* ignore */
  }
  void AsyncStorage.setItem(key, '1').catch(() => {});
}

export type DevicePairInfo = {
  token: string;
  userId?: number | null;
  phoneCode?: string | null;
  familyId: number | null;
  familyName: string | null;
  userName: string | null;
  lastEventId: number;
};

type NativeBackgroundReminderBridge = {
  syncConfig: (
    apiBase: string,
    deviceToken: string | null,
    enabled: boolean,
    ttsEnabled: boolean,
    lang: string,
    familyName: string | null,
    heartSafeMode?: boolean,
    soundVolume?: number,
  ) => void;
  syncUpcomingJson?: (upcomingJson: string) => void;
  markDelivered?: (dedupeKey: string) => void;
  cancelReminderNotification?: (dedupeKey: string) => void;
  setAppForeground?: (isFg: boolean) => void;
  consumePendingLaunchPayload?: () => Promise<string | null>;
  getStatus?: () => Promise<{
    supported: boolean;
    enabled: boolean;
    hasToken: boolean;
    apiBase?: string;
    exactAlarmAllowed?: boolean;
    batteryOptimizationIgnored?: boolean;
    notificationsEnabled?: boolean;
    fullScreenIntentAllowed?: boolean;
    wsConnected?: boolean;
    lastEventId?: number;
    serviceRunning?: boolean;
    lastPollAtMs?: number;
    lastPollCode?: number;
    lastPollError?: string;
  }>;
  triggerClosedAppTest?: () => Promise<boolean>;
  openExactAlarmSettings?: () => void;
  openBatterySettings?: () => void;
  openAppNotificationSettings?: () => void;
  openFullScreenIntentSettings?: () => void;
  openAutostartSettings?: () => void;
};

const nativeReminderBridge =
  Platform.OS === 'android'
    ? (NativeModules.CareCircleReminders as NativeBackgroundReminderBridge | undefined)
    : undefined;

function generateClientKey(): string {
  return `ccdev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function getPlatformName(): 'android' | 'ios' | 'web' {
  if (Platform.OS === 'ios') return 'ios';
  if (Platform.OS === 'web') return 'web';
  return 'android';
}

function getFriendlyDeviceName(): string {
  if (Platform.OS === 'web' && typeof navigator !== 'undefined') {
    const ua = navigator.userAgent ?? '';
    if (/Mobile|Android|iPhone/i.test(ua)) return 'Mobile Browser';
    return 'Web Browser';
  }
  return Platform.OS === 'ios' ? 'CareCircle iPhone' : 'CareCircle Android';
}

async function readOrCreateClientKey(): Promise<string> {
  try {
    const existing = await AsyncStorage.getItem(CLIENT_ID_KEY);
    if (existing && existing.length >= 6) return existing;
    const next = generateClientKey();
    await AsyncStorage.setItem(CLIENT_ID_KEY, next);
    return next;
  } catch {
    return generateClientKey();
  }
}

async function deviceHttp<T>(
  path: string,
  token: string,
  options: { method?: 'GET' | 'POST'; body?: Record<string, unknown>; timeoutMs?: number } = {},
): Promise<T> {
  await ensureApiBaseReady();
  const controller = new AbortController();
  const timer = setTimeout(() => {
    try {
      controller.abort();
    } catch {
      /* ignore */
    }
  }, options.timeoutMs ?? 8500);

  try {
    const res = await fetch(`${getApiBase()}${path}`, {
      method: options.method ?? 'GET',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'X-Device-Token': token,
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    });
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status}`) as Error & { status?: number };
      err.status = res.status;
      throw err;
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export type PollEventsResponse = {
  ok: boolean;
  serverTimeMs: number;
  pollIntervalMs?: number;
  userId?: number | null;
  phoneCode?: string | null;
  familyId: number | null;
  familyName: string | null;
  userName: string | null;
  heartSafeMode?: boolean;
  soundVolume?: number;
  latestEventId: number;
  events: Record<string, any>[];
};

export type AndroidBgHealth = {
  enabled: boolean;
  hasToken: boolean;
  apiBase: string;
  serviceRunning: boolean;
  wsConnected: boolean;
  lastPollAtMs: number;
  lastPollCode: number;
  lastPollError: string;
  exactAlarmAllowed: boolean;
  batteryOptimizationIgnored: boolean;
  notificationsEnabled: boolean;
  fullScreenIntentAllowed: boolean;
};

export type BackgroundRemindersContextValue = {
  nativeSupported: boolean;
  ready: boolean;
  bgEnabled: boolean;
  setBgRemindersEnabled: (next: boolean) => Promise<void>;
  pairInfo: DevicePairInfo | null;
  pairError: string | null;
  retryDevicePair: () => void;
  unpairOnDevice: () => Promise<void>;
  upcomingItems: DeviceUpcomingScheduleItem[];
  refreshUpcoming: () => Promise<DeviceUpcomingScheduleItem[]>;
  pollDeviceNow: () => Promise<PollEventsResponse | null>;
  ackDeviceEvent: (eventId: number) => Promise<void>;
  updateLastEventId: (eventId: number) => void;
  markNativeDelivered: (dedupeKey: string) => void;
  cancelNativeNotification: (dedupeKey: string) => void;
  consumePendingLaunchPayload: () => Promise<Record<string, any> | null>;
  webNotificationPermission: string | null;
  requestWebNotificationPermission: () => Promise<string | null>;
  showWebOSNotification: (title: string, body: string, tag: string) => void;
  heartSafetyCompleted: boolean;
  saveHeartSafetySettings: (opts: {
    heartSafeMode: boolean;
    soundVolume: number;
    markAnswered?: boolean;
  }) => Promise<void>;
  androidHealth: AndroidBgHealth | null;
  refreshAndroidHealth: () => Promise<void>;
  triggerClosedAppTest: () => Promise<boolean>;
  openExactAlarmSettings: () => void;
  openBatterySettings: () => void;
  openAppNotificationSettings: () => void;
  openFullScreenIntentSettings: () => void;
  openAutostartSettings: () => void;
};

const BackgroundRemindersContext = createContext<BackgroundRemindersContextValue | null>(null);

export function BackgroundRemindersProvider({ children }: { children: React.ReactNode }) {
  const { status, user, patchUser } = useAuth();
  const { familyId } = useFamily();
  const { ttsEnabled, heartSafeMode, soundVolume, setSoundPrefs } = useEasyMode();
  const { lang } = useLang();

  const nativeSupported = Boolean(nativeReminderBridge && typeof nativeReminderBridge.syncConfig === 'function');

  const [ready, setReady] = useState(false);
  const [clientKey, setClientKey] = useState<string | null>(null);
  const [bgEnabled, setBgEnabledState] = useState(true);
  const [pairInfo, setPairInfo] = useState<DevicePairInfo | null>(null);
  const [pairError, setPairError] = useState<string | null>(null);
  const [upcomingItems, setUpcomingItems] = useState<DeviceUpcomingScheduleItem[]>([]);
  const [localAnswered, setLocalAnswered] = useState<{ userId: number; answered: boolean } | null>(null);
  const [androidHealth, setAndroidHealth] = useState<AndroidBgHealth | null>(null);
  const [webPerm, setWebPerm] = useState<string | null>(() => {
    if (Platform.OS === 'web' && typeof Notification !== 'undefined') {
      return Notification.permission;
    }
    return null;
  });

  const pairInfoRef = useRef<DevicePairInfo | null>(null);
  const lastEventIdRef = useRef<number>(0);
  const androidNotifAskedRef = useRef(false);

  useEffect(() => {
    pairInfoRef.current = pairInfo;
    if (pairInfo?.lastEventId && pairInfo.lastEventId > lastEventIdRef.current) {
      lastEventIdRef.current = pairInfo.lastEventId;
    }
  }, [pairInfo]);

  const persistPairInfo = useCallback(async (next: DevicePairInfo | null) => {
    pairInfoRef.current = next;
    setPairInfo(next);
    try {
      if (next) {
        await AsyncStorage.setItem(PAIR_INFO_KEY, JSON.stringify(next));
      } else {
        await AsyncStorage.removeItem(PAIR_INFO_KEY);
      }
    } catch {
      /* ignore */
    }
  }, []);

  // Load persisted client ID, toggle preference, paired device token, and cached upcoming items
  useEffect(() => {
    let alive = true;
    (async () => {
      const [cid, enabledRaw, pairRaw, upcomingRaw] = await Promise.all([
        readOrCreateClientKey(),
        AsyncStorage.getItem(BG_ENABLED_KEY).catch(() => null),
        AsyncStorage.getItem(PAIR_INFO_KEY).catch(() => null),
        AsyncStorage.getItem(UPCOMING_CACHE_KEY).catch(() => null),
      ]);
      if (!alive) return;
      setClientKey(cid);
      if (enabledRaw === '0' || enabledRaw === 'false') {
        setBgEnabledState(false);
      } else {
        setBgEnabledState(true);
      }
      if (pairRaw) {
        try {
          const parsed = JSON.parse(pairRaw) as DevicePairInfo;
          if (parsed && parsed.token) {
            lastEventIdRef.current = Number(parsed.lastEventId ?? 0);
            pairInfoRef.current = parsed;
            setPairInfo(parsed);
          }
        } catch {
          /* ignore */
        }
      }
      if (upcomingRaw) {
        try {
          const parsedList = JSON.parse(upcomingRaw) as DeviceUpcomingScheduleItem[];
          if (Array.isArray(parsedList)) setUpcomingItems(parsedList);
        } catch {
          /* ignore */
        }
      }
      setReady(true);
    })();
    return () => {
      alive = false;
    };
  }, []);

  const refreshAndroidHealth = useCallback(async () => {
    if (Platform.OS !== 'android' || !nativeReminderBridge?.getStatus) return;
    try {
      if (AppState.currentState === 'active') {
        try { nativeReminderBridge.setAppForeground?.(true); } catch { /* ignore */ }
      }
      const s = await nativeReminderBridge.getStatus();
      setAndroidHealth({
        enabled: s.enabled ?? false,
        hasToken: s.hasToken ?? false,
        apiBase: s.apiBase ?? '',
        serviceRunning: s.serviceRunning ?? false,
        wsConnected: s.wsConnected ?? false,
        lastPollAtMs: s.lastPollAtMs ?? 0,
        lastPollCode: s.lastPollCode ?? 0,
        lastPollError: s.lastPollError ?? '',
        exactAlarmAllowed: s.exactAlarmAllowed ?? true,
        batteryOptimizationIgnored: s.batteryOptimizationIgnored ?? true,
        notificationsEnabled: s.notificationsEnabled ?? true,
        fullScreenIntentAllowed: s.fullScreenIntentAllowed ?? true,
      });
    } catch {
      /* ignore native status query errors */
    }
  }, []);

  // Sync native Android ForegroundService / BootReceiver / AlarmManager config whenever state changes
  const syncNativeConfig = useCallback(
    async (
      info: DevicePairInfo | null,
      enabled: boolean,
      tts: boolean,
      language: string,
      heartSafe: boolean,
      volume: number,
    ) => {
      if (!nativeReminderBridge || typeof nativeReminderBridge.syncConfig !== 'function') return;
      try {
        await ensureApiBaseReady();
        nativeReminderBridge.syncConfig(
          getApiBase(),
          info?.token ?? null,
          Boolean(enabled && info?.token),
          tts,
          language,
          info?.familyName ?? null,
          Boolean(heartSafe),
          Math.max(0, Math.min(100, Math.round(volume))),
        );
        if (Platform.OS === 'android') {
          await refreshAndroidHealth();
        }
      } catch {
        /* ignore native bridge errors */
      }
    },
    [refreshAndroidHealth],
  );

  // Load per-user local "asked at least once" state (covers already-logged-in cached sessions too)
  useEffect(() => {
    const uid = user?.id;
    if (status !== 'authed' || !uid) {
      setLocalAnswered(null);
      return;
    }
    if (user.heartSafetyAnswered === true) {
      writeLocalHeartAnswered(uid);
      setLocalAnswered({ userId: uid, answered: true });
      return;
    }
    let alive = true;
    const syncAnswered = readWebHeartAnswered(uid);
    if (syncAnswered) {
      setLocalAnswered({ userId: uid, answered: true });
    }
    AsyncStorage.getItem(`${HEART_ANSWERED_PREFIX}${uid}`)
      .then((raw) => {
        if (!alive) return;
        setLocalAnswered({ userId: uid, answered: raw === '1' || syncAnswered });
      })
      .catch(() => {
        if (!alive) return;
        setLocalAnswered({ userId: uid, answered: syncAnswered });
      });
    return () => {
      alive = false;
    };
  }, [status, user?.id, user?.heartSafetyAnswered]);

  // Keep per-user heart safety & sound volume synced from signed-in profile
  useEffect(() => {
    if (status !== 'authed' || !user) return;
    if (user.heartConditionSafe !== undefined || user.soundVolume !== undefined) {
      const nextHeart = Boolean(user.heartConditionSafe ?? false);
      const nextVol =
        user.soundVolume === undefined
          ? nextHeart
            ? 0
            : 100
          : Math.max(0, Math.min(100, Math.round(user.soundVolume)));
      setSoundPrefs({ heartSafeMode: nextHeart, soundVolume: nextVol });
    }
  }, [status, user?.id, user?.heartConditionSafe, user?.soundVolume, setSoundPrefs]);

  useEffect(() => {
    if (!ready) return;
    void syncNativeConfig(pairInfo, bgEnabled, ttsEnabled, lang, heartSafeMode, soundVolume);
  }, [ready, pairInfo, bgEnabled, ttsEnabled, lang, heartSafeMode, soundVolume, syncNativeConfig]);

  const refreshUpcoming = useCallback(async (): Promise<DeviceUpcomingScheduleItem[]> => {
    const token = pairInfoRef.current?.token;
    if (!token || !bgEnabled) return [];
    try {
      const res = await deviceHttp<{ ok: boolean; items: DeviceUpcomingScheduleItem[]; familyName?: string | null }>(
        '/devices/reminders/upcoming',
        token,
      );
      const list = Array.isArray(res.items) ? res.items : [];
      setUpcomingItems(list);
      void AsyncStorage.setItem(UPCOMING_CACHE_KEY, JSON.stringify(list)).catch(() => {});
      if (nativeReminderBridge?.syncUpcomingJson) {
        try {
          nativeReminderBridge.syncUpcomingJson(JSON.stringify({ items: list }));
        } catch {
          /* ignore */
        }
      }
      return list;
    } catch (err) {
      if ((err as { status?: number })?.status === 401) {
        pairedKeyRef.current = null;
        await persistPairInfo(null);
        setPairRetryTick((n) => n + 1);
      }
      return [];
    }
  }, [bgEnabled, persistPairInfo]);

  // Pair device automatically while logged in so logout preserves device reminder capability
  const pairedKeyRef = useRef<string | null>(null);
  const [pairRetryTick, setPairRetryTick] = useState(0);

  const retryDevicePair = useCallback(() => {
    pairedKeyRef.current = null;
    setPairError(null);
    setPairRetryTick((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!ready || !clientKey || !bgEnabled) return;
    if (status !== 'authed' || !user?.id) {
      pairedKeyRef.current = null;
      setPairError(null);
      return;
    }
    const pairSignature = `${user.id}:${familyId ?? 0}:${clientKey}`;
    if (pairedKeyRef.current === pairSignature && pairInfoRef.current?.token) {
      return;
    }

    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    (async () => {
      try {
        const res = await api.post<{
          token: string;
          userId?: number;
          phoneCode?: string;
          enabled: boolean;
          familyId: number | null;
          familyName: string | null;
          userName: string | null;
          heartSafeMode?: boolean;
          soundVolume?: number;
          latestEventId: number;
        }>('/devices/reminder-pair', {
          clientKey,
          platform: getPlatformName(),
          deviceName: getFriendlyDeviceName(),
          familyId: familyId ?? null,
          enabled: true,
        });
        if (cancelled) return;
        pairedKeyRef.current = pairSignature;
        setPairError(null);
        const next: DevicePairInfo = {
          token: res.token,
          userId: res.userId ?? user.id,
          phoneCode: res.phoneCode ?? null,
          familyId: res.familyId,
          familyName: res.familyName,
          userName: res.userName,
          lastEventId: res.latestEventId,
        };
        lastEventIdRef.current = res.latestEventId;
        await persistPairInfo(next);
        await refreshUpcoming();
      } catch (err) {
        // Expose readable error & retry pairing quickly so device never silently stays unpaired
        if (!cancelled) {
          const msg =
            err instanceof Error
              ? err.message
              : String((err as { message?: string })?.message ?? 'Pairing failed');
          setPairError(msg);
          pairedKeyRef.current = null;
          retryTimer = setTimeout(() => setPairRetryTick((n) => n + 1), 6_000);
        }
      }
    })();

    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [ready, clientKey, bgEnabled, status, user?.id, familyId, pairRetryTick, persistPairInfo, refreshUpcoming]);

  const updateLastEventId = useCallback((eventId: number, allowReset = false) => {
    if (!Number.isFinite(eventId) || eventId < 0) return;
    if (!allowReset && eventId <= lastEventIdRef.current) return;
    if (eventId === lastEventIdRef.current) return;
    lastEventIdRef.current = eventId;
    const curr = pairInfoRef.current;
    if (curr) {
      const updated = { ...curr, lastEventId: eventId };
      pairInfoRef.current = updated;
      void AsyncStorage.setItem(PAIR_INFO_KEY, JSON.stringify(updated)).catch(() => {});
    }
  }, []);

  const pollDeviceNow = useCallback(async (): Promise<PollEventsResponse | null> => {
    const token = pairInfoRef.current?.token;
    if (!token || !bgEnabled) return null;
    try {
      const afterId = lastEventIdRef.current || 0;
      const res = await deviceHttp<PollEventsResponse>(`/devices/reminders/poll?afterId=${afterId}`, token);
      if (res.latestEventId !== lastEventIdRef.current) {
        updateLastEventId(res.latestEventId, true);
      }
      const currPair = pairInfoRef.current;
      if (currPair && ((res.phoneCode && res.phoneCode !== currPair.phoneCode) || (res.userId && res.userId !== currPair.userId))) {
        await persistPairInfo({
          ...currPair,
          ...(res.userId ? { userId: res.userId } : {}),
          ...(res.phoneCode ? { phoneCode: res.phoneCode } : {}),
        });
      }
      if (res.heartSafeMode !== undefined || res.soundVolume !== undefined) {
        setSoundPrefs({
          ...(res.heartSafeMode !== undefined ? { heartSafeMode: res.heartSafeMode } : {}),
          ...(res.soundVolume !== undefined ? { soundVolume: res.soundVolume } : {}),
        });
      }
      return res;
    } catch (err) {
      if ((err as { status?: number })?.status === 401) {
        pairedKeyRef.current = null;
        await persistPairInfo(null);
        setPairRetryTick((n) => n + 1);
      }
      return null;
    }
  }, [bgEnabled, persistPairInfo, setSoundPrefs, updateLastEventId]);

  const ackDeviceEvent = useCallback(async (eventId: number) => {
    const token = pairInfoRef.current?.token;
    if (!token || !eventId) return;
    try {
      await deviceHttp('/devices/reminders/ack', token, {
        method: 'POST',
        body: { eventId },
      });
    } catch {
      /* ignore non-blocking ack failures */
    }
  }, []);

  const unpairOnDevice = useCallback(async () => {
    const token = pairInfoRef.current?.token;
    if (status === 'authed' && clientKey) {
      await api.del(`/devices/reminder-pair?clientKey=${encodeURIComponent(clientKey)}`).catch(() => {});
    } else if (token) {
      await deviceHttp('/devices/reminders/unpair', token, { method: 'POST' }).catch(() => {});
    }
    pairedKeyRef.current = null;
    setUpcomingItems([]);
    await AsyncStorage.removeItem(UPCOMING_CACHE_KEY).catch(() => {});
    await persistPairInfo(null);
    await syncNativeConfig(null, false, ttsEnabled, lang, heartSafeMode, soundVolume);
  }, [clientKey, heartSafeMode, lang, persistPairInfo, soundVolume, status, syncNativeConfig, ttsEnabled]);

  const setBgRemindersEnabled = useCallback(
    async (next: boolean) => {
      setBgEnabledState(next);
      await AsyncStorage.setItem(BG_ENABLED_KEY, next ? '1' : '0').catch(() => {});
      if (!next) {
        if (status === 'authed' && clientKey) {
          await api.patch('/devices/reminder-pair', { clientKey, enabled: false }).catch(() => {});
        } else if (pairInfoRef.current?.token) {
          await deviceHttp('/devices/reminders/unpair', pairInfoRef.current.token, { method: 'POST' }).catch(() => {});
          await persistPairInfo(null);
        }
        await syncNativeConfig(pairInfoRef.current, false, ttsEnabled, lang, heartSafeMode, soundVolume);
        return;
      }
      pairedKeyRef.current = null;
      setPairError(null);
      setPairRetryTick((n) => n + 1);
      if (status === 'authed' && clientKey && pairInfoRef.current?.token) {
        await api.patch('/devices/reminder-pair', { clientKey, enabled: true, familyId: familyId ?? null }).catch(() => {});
      }
      await syncNativeConfig(pairInfoRef.current, true, ttsEnabled, lang, heartSafeMode, soundVolume);
    },
    [clientKey, familyId, heartSafeMode, lang, persistPairInfo, soundVolume, status, syncNativeConfig, ttsEnabled],
  );

  const saveHeartSafetySettings = useCallback(
    async (opts: { heartSafeMode: boolean; soundVolume: number; markAnswered?: boolean }) => {
      const nextVol = Math.max(0, Math.min(100, Math.round(opts.soundVolume)));
      setSoundPrefs({ heartSafeMode: opts.heartSafeMode, soundVolume: nextVol });
      await syncNativeConfig(pairInfoRef.current, bgEnabled, ttsEnabled, lang, opts.heartSafeMode, nextVol);
      if (status === 'authed' && user?.id) {
        const shouldMark = opts.markAnswered !== undefined ? opts.markAnswered : true;
        if (shouldMark) {
          writeLocalHeartAnswered(user.id);
          setLocalAnswered({ userId: user.id, answered: true });
        }
        const res = await api
          .patch<{ user: User }>('/auth/me', {
            heartConditionSafe: opts.heartSafeMode,
            soundVolume: nextVol,
            heartSafetyAnswered: shouldMark,
          })
          .catch(() => null);
        if (res?.user) {
          patchUser(res.user);
        } else {
          patchUser({
            heartConditionSafe: opts.heartSafeMode,
            soundVolume: nextVol,
            heartSafetyAnswered: shouldMark,
          });
        }
      }
    },
    [bgEnabled, lang, patchUser, setSoundPrefs, status, syncNativeConfig, ttsEnabled, user?.id],
  );

  // Sync Android app-foreground heartbeat so :reminders speaks when background/screen-off while open UI speaks when active
  useEffect(() => {
    if (Platform.OS !== 'android' || !nativeReminderBridge?.setAppForeground) return;
    try {
      nativeReminderBridge.setAppForeground(AppState.currentState === 'active');
    } catch { /* ignore */ }
    const sub = AppState.addEventListener('change', (state) => {
      try {
        nativeReminderBridge.setAppForeground?.(state === 'active');
      } catch { /* ignore */ }
    });
    return () => {
      sub.remove();
      try { nativeReminderBridge.setAppForeground?.(false); } catch { /* ignore */ }
    };
  }, []);

  // Re-sync native config or retry pairing whenever the app returns to foreground
  useEffect(() => {
    if (!ready || !bgEnabled) return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        if (!pairInfoRef.current?.token && status === 'authed' && user?.id) {
          pairedKeyRef.current = null;
          setPairRetryTick((n) => n + 1);
        } else if (pairInfoRef.current?.token) {
          void syncNativeConfig(pairInfoRef.current, bgEnabled, ttsEnabled, lang, heartSafeMode, soundVolume);
          void refreshUpcoming();
        }
      }
    });
    return () => sub.remove();
  }, [ready, bgEnabled, status, user?.id, heartSafeMode, lang, soundVolume, ttsEnabled, syncNativeConfig, refreshUpcoming]);

  const markNativeDelivered = useCallback((dedupeKey: string) => {
    try {
      nativeReminderBridge?.markDelivered?.(dedupeKey);
    } catch {
      /* ignore */
    }
  }, []);

  const cancelNativeNotification = useCallback((dedupeKey: string) => {
    try {
      nativeReminderBridge?.cancelReminderNotification?.(dedupeKey);
    } catch {
      /* ignore */
    }
  }, []);

  const consumePendingLaunchPayload = useCallback(async (): Promise<Record<string, any> | null> => {
    if (Platform.OS !== 'android' || !nativeReminderBridge?.consumePendingLaunchPayload) return null;
    try {
      const raw = await nativeReminderBridge.consumePendingLaunchPayload();
      if (!raw) return null;
      return JSON.parse(raw) as Record<string, any>;
    } catch {
      return null;
    }
  }, []);

  const requestWebNotificationPermission = useCallback(async (): Promise<string | null> => {
    if (Platform.OS !== 'web' || typeof Notification === 'undefined') return null;
    try {
      const next = await Notification.requestPermission();
      setWebPerm(next);
      return next;
    } catch {
      return null;
    }
  }, []);

  const showWebOSNotification = useCallback((title: string, body: string, tag: string) => {
    if (Platform.OS !== 'web' || typeof Notification === 'undefined') return;
    if (Notification.permission !== 'granted') return;
    try {
      const n = new Notification(title, { body, tag });
      n.onclick = () => {
        try {
          window.focus();
          n.close();
        } catch {
          /* ignore */
        }
      };
    } catch {
      /* ignore notification constructor restriction */
    }
  }, []);

  const heartCheckChecked = Boolean(user?.id && (user.heartSafetyAnswered === true || localAnswered?.userId === user.id));
  const heartSafetyCompleted = Boolean(
    user?.role === 'admin' ||
    user?.heartSafetyAnswered === true ||
    (user?.id && localAnswered?.userId === user.id && localAnswered.answered),
  );
  const askHeartSafetyFirst =
    ready &&
    status === 'authed' &&
    Boolean(user?.id) &&
    user?.role !== 'admin' &&
    heartCheckChecked &&
    !heartSafetyCompleted;

  // Ask Android 13+ notification runtime permission cleanly AFTER onboarding dialogs so Android never drops it,
  // then immediately re-sync the native ForegroundService/Alarm Watchdog so channels and notifications become active.
  useEffect(() => {
    if (Platform.OS !== 'android' || !bgEnabled || status !== 'authed' || !heartSafetyCompleted) return;
    if (typeof Platform.Version === 'number' && Platform.Version < 33) return;
    const perm = (PermissionsAndroid.PERMISSIONS as Record<string, string>).POST_NOTIFICATIONS;
    if (!perm) return;

    let cancelled = false;
    const requestAndSync = async () => {
      try {
        const already = await PermissionsAndroid.check(perm as never).catch(() => false);
        if (already) {
          androidNotifAskedRef.current = true;
          return;
        }
        if (androidNotifAskedRef.current) return;
        androidNotifAskedRef.current = true;
        const result = await PermissionsAndroid.request(perm as never);
        if (!cancelled && result === PermissionsAndroid.RESULTS.GRANTED) {
          await syncNativeConfig(pairInfoRef.current, bgEnabled, ttsEnabled, lang, heartSafeMode, soundVolume);
        }
      } catch {
        /* ignore permission check failures */
      }
    };

    const timer = setTimeout(() => {
      void requestAndSync();
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [bgEnabled, heartSafeMode, heartSafetyCompleted, lang, soundVolume, status, syncNativeConfig, ttsEnabled]);

  const triggerClosedAppTest = useCallback(async (): Promise<boolean> => {
    if (Platform.OS !== 'android' || !nativeReminderBridge?.triggerClosedAppTest) return false;
    try {
      return await nativeReminderBridge.triggerClosedAppTest();
    } catch {
      return false;
    }
  }, []);

  const openExactAlarmSettings = useCallback(() => {
    try { nativeReminderBridge?.openExactAlarmSettings?.(); } catch { /* ignore */ }
  }, []);

  const openBatterySettings = useCallback(() => {
    try { nativeReminderBridge?.openBatterySettings?.(); } catch { /* ignore */ }
  }, []);

  const openAppNotificationSettings = useCallback(() => {
    try { nativeReminderBridge?.openAppNotificationSettings?.(); } catch { /* ignore */ }
  }, []);

  const openFullScreenIntentSettings = useCallback(() => {
    try { nativeReminderBridge?.openFullScreenIntentSettings?.(); } catch { /* ignore */ }
  }, []);

  const openAutostartSettings = useCallback(() => {
    try { nativeReminderBridge?.openAutostartSettings?.(); } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    if (!ready || Platform.OS !== 'android') return;
    const t0 = setTimeout(() => { void refreshAndroidHealth(); }, 450);
    const t1 = setTimeout(() => { void refreshAndroidHealth(); }, 1_800);
    const interval = setInterval(() => { void refreshAndroidHealth(); }, 8_000);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refreshAndroidHealth();
    });
    return () => {
      clearTimeout(t0);
      clearTimeout(t1);
      clearInterval(interval);
      sub.remove();
    };
  }, [ready, pairInfo?.token, bgEnabled, refreshAndroidHealth]);

  const value = useMemo<BackgroundRemindersContextValue>(
    () => ({
      nativeSupported,
      ready,
      bgEnabled,
      setBgRemindersEnabled,
      pairInfo,
      pairError,
      retryDevicePair,
      unpairOnDevice,
      upcomingItems,
      refreshUpcoming,
      pollDeviceNow,
      ackDeviceEvent,
      updateLastEventId,
      markNativeDelivered,
      cancelNativeNotification,
      consumePendingLaunchPayload,
      webNotificationPermission: webPerm,
      requestWebNotificationPermission,
      showWebOSNotification,
      heartSafetyCompleted,
      saveHeartSafetySettings,
      androidHealth,
      refreshAndroidHealth,
      triggerClosedAppTest,
      openExactAlarmSettings,
      openBatterySettings,
      openAppNotificationSettings,
      openFullScreenIntentSettings,
      openAutostartSettings,
    }),
    [
      nativeSupported,
      ready,
      bgEnabled,
      setBgRemindersEnabled,
      pairInfo,
      pairError,
      retryDevicePair,
      unpairOnDevice,
      upcomingItems,
      refreshUpcoming,
      pollDeviceNow,
      ackDeviceEvent,
      updateLastEventId,
      markNativeDelivered,
      cancelNativeNotification,
      consumePendingLaunchPayload,
      webPerm,
      requestWebNotificationPermission,
      showWebOSNotification,
      heartSafetyCompleted,
      saveHeartSafetySettings,
      androidHealth,
      refreshAndroidHealth,
      triggerClosedAppTest,
      openExactAlarmSettings,
      openBatterySettings,
      openAppNotificationSettings,
      openFullScreenIntentSettings,
      openAutostartSettings,
    ],
  );

  return (
    <BackgroundRemindersContext.Provider value={value}>
      {children}
      <HeartSafetyModal
        visible={askHeartSafetyFirst}
        initialHeartSafe={heartSafeMode}
        initialSoundVolume={soundVolume}
        onSave={async (next) => {
          await saveHeartSafetySettings(next);
        }}
      />
    </BackgroundRemindersContext.Provider>
  );
}

export function useBackgroundReminders(): BackgroundRemindersContextValue {
  const ctx = useContext(BackgroundRemindersContext);
  if (!ctx) throw new Error('useBackgroundReminders must be used inside BackgroundRemindersProvider');
  return ctx;
}
