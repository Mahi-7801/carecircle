import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, DeviceEventEmitter, Modal, NativeModules, Platform, Pressable, StyleSheet, View } from 'react-native';

import { Button, T } from '../components/ui';
import { api, errorMessage, getAccessToken } from './api';
import { useAuth } from './auth';
import { useBackgroundReminders } from './backgroundReminders';
import { ensureApiBaseReady, getApiBase } from './config';
import { useFamily } from './family';
import { useLang } from './lang';
import {
  buildDynamicSosVoiceAlert,
  distanceMetersBetween,
  getCurrentLocationFast,
  getLocationPermissionStatus,
  markLocationPromptedForUser,
  requestLocationPermission,
  shouldPromptLocationForUser,
  startLiveLocationWatcher,
  type LocationCoords,
  type LocationPermissionState,
} from './location';
import { useRealtime } from './realtime';
import { playSound, scheduleUrgentSosSpeech } from './sounds';
import { colors, MODAL_MAX_WIDTH, radius, shadowStrong, spacing } from './theme';
import type { EmergencyEvent } from './types';

const STORAGE_KEY = 'cc_volume_sos_enabled';

type NativeVolumeSosBridge = {
  syncConfig: (apiBase: string, accessToken: string | null, familyId: number, enabled: boolean) => void;
  getStatus?: () => Promise<{ supported: boolean; enabled: boolean; familyId: number }>;
};

const nativeBridge =
  Platform.OS === 'android'
    ? (NativeModules.CareCirclePowerSos as NativeVolumeSosBridge | undefined)
    : undefined;

type PowerSosContextValue = {
  nativePrebuildSupported: boolean;
  volumeSosEnabled: boolean;
  setVolumeSosEnabled: (next: boolean) => Promise<void>;
  sosBusy: boolean;
  lastSosError: string | null;
  lastSosSentAt: number | null;
  liveTrackingSosId: number | null;
  locationPermission: LocationPermissionState;
  enableLocationForSos: () => Promise<boolean>;
  promptLocationModal: () => void;
  triggerInstantSos: (message?: string) => Promise<EmergencyEvent | null>;
};

const PowerSosContext = createContext<PowerSosContextValue | null>(null);

export function PowerSosProvider({ children }: { children: React.ReactNode }) {
  const { status, user } = useAuth();
  const { familyId } = useFamily();
  const { lang } = useLang();
  const { heartSafetyCompleted } = useBackgroundReminders();
  const { refreshInbox, subscribe } = useRealtime();
  const currentUserId = user?.id ?? 0;

  const [volumeSosEnabled, setVolumeSosEnabledState] = useState(true);
  const [sosBusy, setSosBusy] = useState(false);
  const [lastSosError, setLastSosError] = useState<string | null>(null);
  const [lastSosSentAt, setLastSosSentAt] = useState<number | null>(null);
  const [liveTrackingSosId, setLiveTrackingSosId] = useState<number | null>(null);
  const [locationPermission, setLocationPermission] = useState<LocationPermissionState>('undetermined');
  const [locationPromptVisible, setLocationPromptVisible] = useState(false);
  const [locationRequesting, setLocationRequesting] = useState(false);

  const triggeringRef = useRef(false);
  const liveStopRef = useRef<(() => void) | null>(null);
  const liveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const trackedSosIdRef = useRef<number | null>(null);
  const lastPushRef = useRef<{ at: number; lat: number | null; lng: number | null; addr: string | null }>({
    at: 0,
    lat: null,
    lng: null,
    addr: null,
  });
  const nativePrebuildSupported = Boolean(nativeBridge && typeof nativeBridge.syncConfig === 'function');

  useEffect(() => {
    void AsyncStorage.getItem(STORAGE_KEY)
      .then((val) => {
        if (val === '0' || val === 'false') setVolumeSosEnabledState(false);
        else if (val === '1' || val === 'true') setVolumeSosEnabledState(true);
      })
      .catch(() => { });
  }, []);

  useEffect(() => {
    let cancelled = false;
    void getLocationPermissionStatus()
      .then((nextPerm) => {
        if (!cancelled) setLocationPermission(nextPerm);
      })
      .catch(() => { });
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        void getLocationPermissionStatus()
          .then((nextPerm) => {
            if (!cancelled) setLocationPermission(nextPerm);
          })
          .catch(() => { });
      }
    });
    return () => {
      cancelled = true;
      sub.remove();
    };
  }, [status]);

  useEffect(() => {
    if (status !== 'authed' || !currentUserId || user?.role === 'admin') {
      return;
    }
    let cancelled = false;
    void (async () => {
      const currentPerm = await getLocationPermissionStatus();
      if (cancelled) return;
      setLocationPermission(currentPerm);
      if (currentPerm === 'granted') {
        await markLocationPromptedForUser(currentUserId);
        return;
      }
      const shouldShow = await shouldPromptLocationForUser(currentUserId);
      if (!cancelled && shouldShow) {
        setLocationPromptVisible(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [status, currentUserId, user?.role]);

  const enableLocationForSos = useCallback(async (): Promise<boolean> => {
    setLocationRequesting(true);
    try {
      const granted = await requestLocationPermission();
      const nextStatus = await getLocationPermissionStatus();
      setLocationPermission(granted ? 'granted' : nextStatus);
      if (currentUserId > 0) {
        await markLocationPromptedForUser(currentUserId);
      }
      setLocationPromptVisible(false);
      return granted;
    } finally {
      setLocationRequesting(false);
    }
  }, [currentUserId]);

  const dismissLocationPrompt = useCallback(async () => {
    if (currentUserId > 0) {
      await markLocationPromptedForUser(currentUserId);
    }
    setLocationPromptVisible(false);
  }, [currentUserId]);

  const promptLocationModal = useCallback(() => {
    setLocationPromptVisible(true);
  }, []);

  const syncNativeConfig = useCallback(
    async (enabled: boolean) => {
      if (!nativeBridge || typeof nativeBridge.syncConfig !== 'function') return;
      try {
        await ensureApiBaseReady();
        const token = status === 'authed' ? getAccessToken() : null;
        const fid = status === 'authed' && familyId ? familyId : 0;
        nativeBridge.syncConfig(getApiBase(), token, fid, enabled && status === 'authed' && fid > 0);
      } catch {
        /* ignore native bridge errors */
      }
    },
    [status, familyId],
  );

  useEffect(() => {
    void syncNativeConfig(volumeSosEnabled);
  }, [syncNativeConfig, volumeSosEnabled, currentUserId]);

  const setVolumeSosEnabled = useCallback(
    async (next: boolean) => {
      setVolumeSosEnabledState(next);
      try {
        await AsyncStorage.setItem(STORAGE_KEY, next ? '1' : '0');
      } catch {
        /* ignore */
      }
      await syncNativeConfig(next);
    },
    [syncNativeConfig],
  );

  const clearLiveTrackingResources = useCallback(() => {
    if (liveStopRef.current) {
      try {
        liveStopRef.current();
      } catch {
        /* ignore */
      }
      liveStopRef.current = null;
    }
    if (liveTimerRef.current) {
      clearTimeout(liveTimerRef.current);
      liveTimerRef.current = null;
    }
    trackedSosIdRef.current = null;
  }, []);

  const stopSosLiveTracking = useCallback(() => {
    clearLiveTrackingResources();
    setLiveTrackingSosId(null);
  }, [clearLiveTrackingResources]);

  useEffect(() => {
    if (status !== 'authed') {
      clearLiveTrackingResources();
    }
    return () => {
      clearLiveTrackingResources();
    };
  }, [status, clearLiveTrackingResources]);

  useEffect(() => {
    return subscribe((evt) => {
      if (evt.type === 'alert:sos:updated' && evt.event?.id && evt.event.id === trackedSosIdRef.current) {
        if (evt.event.status === 'RESOLVED' || evt.event.status === 'FALSE_ALARM') {
          stopSosLiveTracking();
        }
      }
    });
  }, [subscribe, stopSosLiveTracking]);

  const startSosLiveTracking = useCallback(
    (sosId: number, initialCoords: LocationCoords | null) => {
      if (!sosId || status !== 'authed') return;
      stopSosLiveTracking();
      trackedSosIdRef.current = sosId;
      setLiveTrackingSosId(sosId);
      lastPushRef.current = {
        at: initialCoords ? Date.now() : 0,
        lat: initialCoords?.latitude ?? null,
        lng: initialCoords?.longitude ?? null,
        addr: initialCoords?.address ?? null,
      };

      liveTimerRef.current = setTimeout(() => {
        stopSosLiveTracking();
      }, 5 * 60_000);

      void startLiveLocationWatcher(
        (live) => {
          if (trackedSosIdRef.current !== sosId) return;
          const prev = lastPushRef.current;
          const now = Date.now();
          const hadFix = prev.lat != null && prev.lng != null;
          const moved = hadFix ? distanceMetersBetween(prev.lat!, prev.lng!, live.latitude, live.longitude) : 9999;
          const addrChanged = Boolean(live.address && live.address !== prev.addr);
          const timeElapsed = now - prev.at;
          if (hadFix && !addrChanged && moved < 12 && timeElapsed < 20_000) return;

          lastPushRef.current = {
            at: now,
            lat: live.latitude,
            lng: live.longitude,
            addr: live.address ?? prev.addr,
          };
          void api
            .post(`/emergency/${sosId}/location`, {
              latitude: live.latitude,
              longitude: live.longitude,
              ...(live.address ? { locationAddress: live.address } : {}),
            })
            .catch(() => { });
        },
        { timeIntervalMs: 5000, distanceIntervalMeters: 8 },
      ).then((stopFn) => {
        if (trackedSosIdRef.current !== sosId) {
          stopFn();
          return;
        }
        liveStopRef.current = stopFn;
      });
    },
    [status, stopSosLiveTracking],
  );

  const triggerInstantSos = useCallback(
    async (customMessage?: string): Promise<EmergencyEvent | null> => {
      if (!familyId || status !== 'authed') {
        setLastSosError('Sign in and join a family first to send SOS.');
        return null;
      }
      if (triggeringRef.current) return null;
      triggeringRef.current = true;
      setSosBusy(true);
      setLastSosError(null);
      void playSound('sos');

      try {
        const coords = await getCurrentLocationFast(4500);
        const event = await api.post<EmergencyEvent>(`/families/${familyId}/emergency`, {
          type: 'SOS',
          message: customMessage?.trim() || 'I need help! (Emergency SOS)',
          ...(coords
            ? {
              latitude: coords.latitude,
              longitude: coords.longitude,
              locationShared: true,
              ...(coords.address ? { locationAddress: coords.address } : {}),
            }
            : { locationShared: false }),
        });
        setLastSosSentAt(Date.now());
        startSosLiveTracking(event.id, coords);
        void refreshInbox();
        const spokenSender = buildDynamicSosVoiceAlert({
          sender: user?.fullName ?? 'You',
          locationShared: Boolean(event.locationShared && event.latitude != null && event.longitude != null),
          locationAddress: event.locationAddress ?? coords?.address ?? null,
          latitude: event.latitude ?? coords?.latitude ?? null,
          longitude: event.longitude ?? coords?.longitude ?? null,
          message: 'SOS alert sent to family',
          lang,
        });
        const spokenSenderEn = buildDynamicSosVoiceAlert({
          sender: user?.fullName ?? 'You',
          locationShared: Boolean(event.locationShared && event.latitude != null && event.longitude != null),
          locationAddress: event.locationAddress ?? coords?.address ?? null,
          latitude: event.latitude ?? coords?.latitude ?? null,
          longitude: event.longitude ?? coords?.longitude ?? null,
          message: 'SOS alert sent to family',
          lang: 'en',
        });
        scheduleUrgentSosSpeech(spokenSender, lang, spokenSenderEn);
        return event;
      } catch (e) {
        setLastSosError(errorMessage(e));
        return null;
      } finally {
        triggeringRef.current = false;
        setSosBusy(false);
      }
    },
    [familyId, status, startSosLiveTracking, refreshInbox, user, lang],
  );

  // Listen to native Kotlin VolumeSosHelper broadcasts when running a prebuilt APK
  useEffect(() => {
    if (!nativePrebuildSupported) return;
    const sub = DeviceEventEmitter.addListener('ccVolumeSosTriggered', () => {
      setLastSosSentAt(Date.now());
      setLastSosError(null);
      void playSound('sos');
      void refreshInbox();
      if (status === 'authed' && familyId) {
        setTimeout(() => {
          void (async () => {
            try {
              const res = await api.get<{ items: EmergencyEvent[] }>(`/families/${familyId}/emergency`);
              const mine = (res.items ?? []).find(
                (e) => e.status === 'ACTIVE' && (!currentUserId || e.userId === currentUserId)
              );
              if (mine) {
                const fresh = await getCurrentLocationFast(4500);
                if (fresh) {
                  await api
                    .post(`/emergency/${mine.id}/location`, {
                      latitude: fresh.latitude,
                      longitude: fresh.longitude,
                      ...(fresh.address ? { locationAddress: fresh.address } : {}),
                    })
                    .catch(() => { });
                }
                startSosLiveTracking(mine.id, fresh);
              }
            } catch {
              /* ignore best-effort live sync */
            }
          })();
        }, 1200);
      }
    });
    return () => sub.remove();
  }, [nativePrebuildSupported, refreshInbox, status, familyId, currentUserId, startSosLiveTracking]);

  const activeLiveTrackingSosId = status === 'authed' ? liveTrackingSosId : null;

  const value = useMemo<PowerSosContextValue>(
    () => ({
      nativePrebuildSupported,
      volumeSosEnabled,
      setVolumeSosEnabled,
      sosBusy,
      lastSosError,
      lastSosSentAt,
      liveTrackingSosId: activeLiveTrackingSosId,
      locationPermission,
      enableLocationForSos,
      promptLocationModal,
      triggerInstantSos,
    }),
    [
      nativePrebuildSupported,
      volumeSosEnabled,
      setVolumeSosEnabled,
      sosBusy,
      lastSosError,
      lastSosSentAt,
      activeLiveTrackingSosId,
      locationPermission,
      enableLocationForSos,
      promptLocationModal,
      triggerInstantSos,
    ],
  );

  return (
    <PowerSosContext.Provider value={value}>
      {children}
      <Modal
        visible={
          locationPromptVisible &&
          status === 'authed' &&
          currentUserId > 0 &&
          user?.role !== 'admin' &&
          heartSafetyCompleted
        }
        transparent
        animationType="fade"
        onRequestClose={() => void dismissLocationPrompt()}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.iconCircle}>
              <Ionicons name="location" size={32} color={colors.danger} />
            </View>
            <T size="xl" bold align="center" style={{ marginTop: 12 }}>
              Allow Location for Emergency SOS
            </T>
            <T size="sm" color={colors.textSecondary} align="center" style={{ marginTop: 8, lineHeight: 20 }}>
              If you allow location access, pressing SOS immediately shares your live GPS map location and triggers an
              urgent voice alert across every linked family member&apos;s phone.
            </T>
            <View style={styles.featureBox}>
              <View style={styles.featureRow}>
                <Ionicons name="navigate" size={16} color={colors.danger} />
                <T size="xs" bold color={colors.text} style={{ flex: 1 }}>
                  Live GPS pin &amp; Google Maps link sent instantly in Family Chat and SOS alerts
                </T>
              </View>
              <View style={styles.featureRow}>
                <Ionicons name="volume-high" size={16} color={colors.danger} />
                <T size="xs" bold color={colors.text} style={{ flex: 1 }}>
                  Automatic SOS siren &amp; spoken voice alert played on all family devices
                </T>
              </View>
            </View>
            <Button
              title={locationRequesting ? 'Requesting Permission...' : 'Allow Location Access'}
              variant="danger"
              icon="location"
              loading={locationRequesting}
              onPress={() => void enableLocationForSos()}
              style={{ marginTop: 16, width: '100%' }}
            />
            <Pressable
              onPress={() => void dismissLocationPrompt()}
              disabled={locationRequesting}
              style={styles.laterBtn}
            >
              <T size="sm" bold color={colors.textMuted}>
                Not Now (Send SOS Without GPS)
              </T>
            </Pressable>
          </View>
        </View>
      </Modal>
    </PowerSosContext.Provider>
  );
}

const styles = StyleSheet.create({
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.65)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.lg,
  },
  modalCard: {
    width: '100%',
    maxWidth: MODAL_MAX_WIDTH,
    backgroundColor: colors.surface,
    borderRadius: radius,
    padding: spacing.lg,
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: '#FECACA',
    ...shadowStrong,
  },
  iconCircle: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: colors.dangerLight,
    borderWidth: 2,
    borderColor: '#FCA5A5',
    alignItems: 'center',
    justifyContent: 'center',
  },
  featureBox: {
    width: '100%',
    backgroundColor: colors.bg,
    borderRadius: 12,
    padding: 12,
    gap: 10,
    marginTop: 14,
    borderWidth: 1,
    borderColor: colors.border,
  },
  featureRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  laterBtn: {
    paddingVertical: 12,
    paddingHorizontal: 16,
    marginTop: 4,
  },
});

export function usePowerSos(): PowerSosContextValue {
  const ctx = useContext(PowerSosContext);
  if (!ctx) throw new Error('usePowerSos must be used inside PowerSosProvider');
  return ctx;
}
