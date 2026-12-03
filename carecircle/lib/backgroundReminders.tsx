import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, NativeModules, PermissionsAndroid, Platform } from 'react-native';

import { api } from './api';
import { useAuth } from './auth';
import { ensureApiBaseReady, getApiBase } from './config';
import { useEasyMode } from './easy';
import { useFamily } from './family';
import { useLang } from './lang';
import type { DeviceUpcomingScheduleItem } from './types';

const CLIENT_ID_KEY = 'cc_client_device_id_v1';
const BG_ENABLED_KEY = 'cc_bg_reminders_enabled_v1';
const PAIR_INFO_KEY = 'cc_bg_reminder_pair_v1';
const UPCOMING_CACHE_KEY = 'cc_bg_reminder_upcoming_v1';

export type DevicePairInfo = {
  token: string;
  userId?: number | null;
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
  ) => void;
  syncUpcomingJson?: (upcomingJson: string) => void;
  markDelivered?: (dedupeKey: string) => void;
  cancelReminderNotification?: (dedupeKey: string) => void;
  getStatus?: () => Promise<{
    supported: boolean;
    enabled: boolean;
    hasToken: boolean;
    exactAlarmAllowed?: boolean;
    lastEventId?: number;
  }>;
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
  familyId: number | null;
  familyName: string | null;
  userName: string | null;
  latestEventId: number;
  events: Record<string, any>[];
};

export type BackgroundRemindersContextValue = {
  nativeSupported: boolean;
  ready: boolean;
  bgEnabled: boolean;
  setBgRemindersEnabled: (next: boolean) => Promise<void>;
  pairInfo: DevicePairInfo | null;
  unpairOnDevice: () => Promise<void>;
  upcomingItems: DeviceUpcomingScheduleItem[];
  refreshUpcoming: () => Promise<DeviceUpcomingScheduleItem[]>;
  pollDeviceNow: () => Promise<PollEventsResponse | null>;
  ackDeviceEvent: (eventId: number) => Promise<void>;
  updateLastEventId: (eventId: number) => void;
  markNativeDelivered: (dedupeKey: string) => void;
  cancelNativeNotification: (dedupeKey: string) => void;
  webNotificationPermission: string | null;
  requestWebNotificationPermission: () => Promise<string | null>;
  showWebOSNotification: (title: string, body: string, tag: string) => void;
};

const BackgroundRemindersContext = createContext<BackgroundRemindersContextValue | null>(null);

export function BackgroundRemindersProvider({ children }: { children: React.ReactNode }) {
  const { status, user } = useAuth();
  const { familyId } = useFamily();
  const { ttsEnabled } = useEasyMode();
  const { lang } = useLang();

  const nativeSupported = Boolean(nativeReminderBridge && typeof nativeReminderBridge.syncConfig === 'function');

  const [ready, setReady] = useState(false);
  const [clientKey, setClientKey] = useState<string | null>(null);
  const [bgEnabled, setBgEnabledState] = useState(true);
  const [pairInfo, setPairInfo] = useState<DevicePairInfo | null>(null);
  const [upcomingItems, setUpcomingItems] = useState<DeviceUpcomingScheduleItem[]>([]);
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

  // Sync native Android ForegroundService / BootReceiver / AlarmManager config whenever state changes
  const syncNativeConfig = useCallback(
    async (info: DevicePairInfo | null, enabled: boolean, tts: boolean, language: string) => {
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
        );
      } catch {
        /* ignore native bridge errors */
      }
    },
    [],
  );

  useEffect(() => {
    if (!ready) return;
    void syncNativeConfig(pairInfo, bgEnabled, ttsEnabled, lang);
  }, [ready, pairInfo, bgEnabled, ttsEnabled, lang, syncNativeConfig]);

  // Ask Android 13+ notification runtime permission cleanly when user has background reminders active
  useEffect(() => {
    if (Platform.OS !== 'android' || !bgEnabled || status !== 'authed' || androidNotifAskedRef.current) return;
    if (typeof Platform.Version === 'number' && Platform.Version < 33) return;
    androidNotifAskedRef.current = true;
    const perm = (PermissionsAndroid.PERMISSIONS as Record<string, string>).POST_NOTIFICATIONS;
    if (perm) {
      void PermissionsAndroid.request(perm as never).catch(() => {});
    }
  }, [bgEnabled, status]);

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
        await persistPairInfo(null);
      }
      return [];
    }
  }, [bgEnabled, persistPairInfo]);

  // Pair device automatically while logged in so logout preserves device reminder capability
  const pairedKeyRef = useRef<string | null>(null);
  const [pairRetryTick, setPairRetryTick] = useState(0);

  useEffect(() => {
    if (!ready || !clientKey || !bgEnabled) return;
    if (status !== 'authed' || !user?.id) {
      pairedKeyRef.current = null;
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
          enabled: boolean;
          familyId: number | null;
          familyName: string | null;
          userName: string | null;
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
        const next: DevicePairInfo = {
          token: res.token,
          userId: user.id,
          familyId: res.familyId,
          familyName: res.familyName,
          userName: res.userName,
          lastEventId: res.latestEventId,
        };
        lastEventIdRef.current = res.latestEventId;
        await persistPairInfo(next);
        await refreshUpcoming();
      } catch {
        // Retry pairing in 15s if backend was restarting or briefly unavailable
        if (!cancelled) {
          retryTimer = setTimeout(() => setPairRetryTick((n) => n + 1), 15_000);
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
      return res;
    } catch (err) {
      if ((err as { status?: number })?.status === 401) {
        await persistPairInfo(null);
      }
      return null;
    }
  }, [bgEnabled, persistPairInfo, updateLastEventId]);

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
    await syncNativeConfig(null, false, ttsEnabled, lang);
  }, [clientKey, lang, persistPairInfo, status, syncNativeConfig, ttsEnabled]);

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
        await syncNativeConfig(pairInfoRef.current, false, ttsEnabled, lang);
        return;
      }
      pairedKeyRef.current = null;
      if (status === 'authed' && clientKey && pairInfoRef.current?.token) {
        await api.patch('/devices/reminder-pair', { clientKey, enabled: true, familyId: familyId ?? null }).catch(() => {});
      }
      await syncNativeConfig(pairInfoRef.current, true, ttsEnabled, lang);
    },
    [clientKey, familyId, lang, persistPairInfo, status, syncNativeConfig, ttsEnabled],
  );

  // Sync upcoming schedules whenever the app returns to foreground while paired
  useEffect(() => {
    if (!ready || !bgEnabled || !pairInfo?.token) return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void refreshUpcoming();
      }
    });
    return () => sub.remove();
  }, [ready, bgEnabled, pairInfo?.token, refreshUpcoming]);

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

  const value = useMemo<BackgroundRemindersContextValue>(
    () => ({
      nativeSupported,
      ready,
      bgEnabled,
      setBgRemindersEnabled,
      pairInfo,
      unpairOnDevice,
      upcomingItems,
      refreshUpcoming,
      pollDeviceNow,
      ackDeviceEvent,
      updateLastEventId,
      markNativeDelivered,
      cancelNativeNotification,
      webNotificationPermission: webPerm,
      requestWebNotificationPermission,
      showWebOSNotification,
    }),
    [
      nativeSupported,
      ready,
      bgEnabled,
      setBgRemindersEnabled,
      pairInfo,
      unpairOnDevice,
      upcomingItems,
      refreshUpcoming,
      pollDeviceNow,
      ackDeviceEvent,
      updateLastEventId,
      markNativeDelivered,
      cancelNativeNotification,
      webPerm,
      requestWebNotificationPermission,
      showWebOSNotification,
    ],
  );

  return <BackgroundRemindersContext.Provider value={value}>{children}</BackgroundRemindersContext.Provider>;
}

export function useBackgroundReminders(): BackgroundRemindersContextValue {
  const ctx = useContext(BackgroundRemindersContext);
  if (!ctx) throw new Error('useBackgroundReminders must be used inside BackgroundRemindersProvider');
  return ctx;
}
