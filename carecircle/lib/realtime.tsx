import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Image as ExpoImage } from 'expo-image';
import { router } from 'expo-router';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, AppState, DeviceEventEmitter, Easing, Linking, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { MedicineThumb } from '../components/MedicineMedia';
import { Avatar, Button, T } from '../components/ui';
import { api, ensureFreshAccessToken, getAccessToken } from './api';
import { useAuth } from './auth';
import { useBackgroundReminders } from './backgroundReminders';
import { getCached, readCache, setCache } from './cache';
import { getDeviceWsUrl, getWsUrl, resolveAuthorizedMediaUrl } from './config';
import { useEasyMode } from './easy';
import { useFamily } from './family';
import { formatDateTime } from './format';
import { useLang } from './lang';
import { buildDynamicSosVoiceAlert, distanceMetersBetween, openLocationInMaps } from './location';
import {
  isSosAlarmActive,
  isWebAudioUnlocked,
  playSound,
  scheduleUrgentSosSpeech,
  speakReminder,
  startCallRingtone,
  stopCallRingtone,
  stopReminderSpeech,
  stopSosAlarm,
  subscribeWebAudioUnlock,
  unlockWebAudioNow,
} from './sounds';
import { colors, MODAL_MAX_WIDTH, shadowStrong, spacing } from './theme';
import type {
  AppointmentReminderEvent,
  ChatCall,
  ChatInbox,
  ChatMessage,
  ChatPresence,
  CheckIn,
  EmergencyEvent,
  FamilyVoiceNoticeEvent,
  MedicineReminderEvent,
} from './types';

export type RealtimeEvent =
  | { type: 'connected'; userId: number; familyIds: number[] }
  | { type: 'presence'; familyId: number; onlineUserIds: number[]; presence?: Record<number, ChatPresence> }
  | { type: 'chat:message'; familyId: number; message: ChatMessage }
  | { type: 'call:invite'; familyId: number; call: ChatCall }
  | { type: 'call:status'; familyId: number; call: ChatCall; actorId?: number }
  | { type: 'call:signal'; familyId: number; callId: number; fromUserId: number; signalType: string; data: unknown }
  | { type: 'call:voice'; familyId: number; callId: number; fromUserId: number; mediaUrl?: string; mimeType?: string }
  | {
    type: 'call:stream';
    familyId: number;
    callId: number;
    fromUserId: number;
    kind: 'audio' | 'frame' | 'camOff';
    data: string;
    sampleRate?: number;
  }
  | {
    type: 'profile:updated';
    familyId: number;
    userId: number;
    fullName?: string | null;
    avatarUrl?: string | null;
  }
  | { type: 'doctor:linked'; familyId: number; doctorUserId: number; fullName?: string | null }
  | { type: 'checkin:updated'; familyId: number; checkIn: CheckIn }
  | { type: 'alert:medicine'; familyId: number; reminder: MedicineReminderEvent }
  | {
    type: 'alert:medicine:updated';
    familyId: number;
    occurrenceId: number;
    status: 'CONFIRMED' | 'MISSED';
  }
  | { type: 'alert:updated'; familyId: number; alertId: number; status?: string }
  | {
    type: 'alert:handled';
    familyId: number;
    alertId: number;
    occurrenceId?: number;
    medicineName: string;
    dosage?: string | null;
    seniorName?: string | null;
    actorId: number;
    actorName: string;
    callOutcome: string;
    responseCategory?: string | null;
    medicineStatus: 'CONFIRMED' | 'UNCONFIRMED' | 'FOLLOW_UP_REQUIRED';
    notes?: string | null;
    proofMediaUrl?: string | null;
    handledAt?: string | null;
  }
  | { type: 'alert:appointment'; familyId: number; appointment: AppointmentReminderEvent }
  | {
    type: 'alert:appointment:updated';
    familyId: number;
    appointmentId: number;
    status?: string;
  }
  | { type: 'alert:voice_notice'; familyId: number } & Partial<FamilyVoiceNoticeEvent>
  | { type: 'alert:sos'; familyId: number; event?: Partial<EmergencyEvent> }
  | { type: 'alert:sos:location'; familyId: number; event: EmergencyEvent }
  | { type: 'alert:sos:updated'; familyId: number; event: EmergencyEvent }
  | { type: 'schedule:sync'; familyId: number }
  | { type: 'billing:updated'; familyId: number }
  | { type: 'plans:updated' };

type OpenThreadTarget = { familyId: number; peerId: number } | null;

type IncomingBanner = {
  id: string;
  title: string;
  body: string;
  kind: 'message' | 'sos';
  route: string;
  avatarUrl?: string | null;
  senderName?: string;
};

type RealtimeContextValue = {
  connected: boolean;
  onlineUserIds: number[];
  presenceMap: Record<number, ChatPresence>;
  inbox: ChatInbox | null;
  unreadChatCount: number;
  refreshInbox: () => Promise<void>;
  setOpenChatTarget: (target: OpenThreadTarget) => void;
  sendWsPayload: (payload: Record<string, unknown>) => boolean;
  subscribe: (fn: (evt: RealtimeEvent) => void) => () => void;
};

const RealtimeContext = createContext<RealtimeContextValue | null>(null);

const MED_FOOD_I18N: Record<string, string> = {
  BEFORE_FOOD: 'med.foodBefore',
  AFTER_FOOD: 'med.foodAfter',
  WITH_FOOD: 'med.foodWith',
};

const SEEN_ALERTS_KEY = 'cc_seen_alert_keys_v1';

function readInitialSeenAlertKeys(): string[] {
  try {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(SEEN_ALERTS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed.filter((x) => typeof x === 'string');
      }
    }
  } catch {
    /* ignore storage errors */
  }
  return [];
}

function buildMedicineReminderSpeech(
  reminder: MedicineReminderEvent,
  t: (k: string, vars?: Record<string, string | number>) => string
): string {
  const medLabel = [reminder.medicineName, reminder.dosage].filter(Boolean).join(', ');
  const parts: string[] = [t('med.dueVoiceBase', { medicine: medLabel })];
  if (reminder.seniorName) {
    parts.push(t('med.dueVoiceFor', { person: reminder.seniorName }));
  }
  const foodKey = reminder.foodNote ? MED_FOOD_I18N[reminder.foodNote] : undefined;
  if (foodKey) {
    parts.push(t(foodKey));
  }
  let text = `${parts.join(', ')}.`;
  if (reminder.instructions?.trim()) {
    text += ` ${reminder.instructions.trim()}`;
  }
  return text;
}

function buildAppointmentSpeech(
  appt: AppointmentReminderEvent,
  t: (k: string, vars?: Record<string, string | number>) => string
): string {
  const family = appt.familyName?.trim() || 'your family';
  const place = appt.hospital?.trim() ? `, ${appt.hospital.trim()}` : '';
  const key = appt.remindKind === 'UPCOMING' ? 'appt.dueUpcomingVoiceDynamic' : 'appt.dueVoiceDynamic';
  let text = t(key, { family, doctor: appt.doctorName, place, time: appt.timeLabel });
  if (appt.reason?.trim()) {
    text += ` ${appt.reason.trim()}.`;
  }
  return text;
}

function buildVoiceNoticeSpeech(
  evt: FamilyVoiceNoticeEvent,
  t: (k: string, vars?: Record<string, string | number>) => string
): string {
  const actor = evt.actorName?.trim() || 'Family member';
  if (evt.noticeKind === 'APPOINTMENT_CREATED') {
    return t('notice.apptScheduledVoice', {
      actor,
      family: evt.familyName?.trim() || 'family',
      doctor: evt.doctorName?.trim() || 'Doctor',
      date: evt.dateStr?.trim() || '',
      time: evt.timeLabel?.trim() || '',
    });
  }
  if (evt.noticeKind === 'TASK_ASSIGNED') {
    return t('notice.taskAssignedVoice', { actor, title: evt.taskTitle?.trim() || evt.title });
  }
  if (evt.noticeKind === 'TASK_DUE') {
    return t('notice.taskDueVoice', { time: evt.timeLabel?.trim() || '', title: evt.taskTitle?.trim() || evt.title });
  }
  if (evt.noticeKind === 'EXPENSE_ADDED') {
    return t('notice.expenseAddedVoice', {
      actor,
      amount: evt.amount != null ? String(evt.amount) : '',
      category: evt.category?.trim() || 'care',
    });
  }
  if (evt.noticeKind === 'DOCUMENT_ADDED') {
    return t('notice.documentAddedVoice', {
      actor,
      title: evt.docTitle?.trim() || evt.title,
      category: evt.category?.trim() || 'records',
    });
  }
  if (evt.noticeKind === 'CHECKIN_OVERDUE') {
    const pKey = evt.period === 'NIGHT' ? 'checkin.night' : evt.period === 'AFTERNOON' ? 'checkin.afternoon' : 'checkin.morning';
    return t('notice.checkinOverdueVoice', {
      member: evt.memberName?.trim() || actor,
      period: t(pKey),
      time: evt.timeLabel?.trim() || '',
    });
  }
  return evt.spokenText || evt.title;
}

function buildHandledAlertSpeech(
  evt: Extract<RealtimeEvent, { type: 'alert:handled' }>,
  t: (k: string, vars?: Record<string, string | number>) => string
): string {
  const outcomeText = t(`alert.outcomeStatus.${evt.medicineStatus}`);
  const seniorLabel = evt.seniorName ?? t('alert.senior');
  const medLabel = [evt.medicineName, evt.dosage].filter(Boolean).join(', ');
  let speech = t('alert.handledVoice', {
    actor: evt.actorName,
    medicine: medLabel,
    senior: seniorLabel,
    outcome: outcomeText,
  });
  const callPart = t(`call.outcome.${evt.callOutcome}` as never);
  const respPart =
    evt.responseCategory && evt.responseCategory !== 'NO_RESPONSE'
      ? t(`call.response.${evt.responseCategory}` as never)
      : null;
  speech += ` ${callPart}${respPart ? `, ${respPart}` : ''}.`;
  if (evt.notes?.trim()) {
    speech += ` ${evt.notes.trim()}`;
  }
  return speech;
}

function describeMessagePreview(msg: ChatMessage, t: (k: string) => string): string {
  if (msg.kind === 'IMAGE') return msg.body ? `${t('chat.photoClip')}: ${msg.body}` : t('chat.photoClip');
  if (msg.kind === 'VIDEO') return msg.body ? `${t('chat.videoClip')}: ${msg.body}` : t('chat.videoClip');
  if (msg.kind === 'AUDIO') return msg.body ? `${t('chat.voiceNote')}: ${msg.body}` : t('chat.voiceNote');
  if (msg.kind === 'DOCUMENT') return msg.mediaName ? `${t('chat.docClip')}: ${msg.mediaName}` : t('chat.docClip');
  return msg.body ?? '';
}

export function RealtimeProvider({ children }: { children: React.ReactNode }) {
  const { status, user } = useAuth();
  const { familyId, patchMember } = useFamily();
  const {
    ready: bgReady,
    bgEnabled,
    pairInfo,
    upcomingItems,
    refreshUpcoming,
    pollDeviceNow,
    ackDeviceEvent,
    updateLastEventId,
    markNativeDelivered,
    cancelNativeNotification,
    consumePendingLaunchPayload,
    showWebOSNotification,
  } = useBackgroundReminders();
  const { ttsEnabled } = useEasyMode();
  const { t, lang } = useLang();
  const insets = useSafeAreaInsets();

  const [connected, setConnected] = useState(false);
  const [inbox, setInbox] = useState<ChatInbox | null>(null);
  const [onlineUserIds, setOnlineUserIds] = useState<number[]>([]);
  const [presenceMap, setPresenceMap] = useState<Record<number, ChatPresence>>({});
  const [banner, setBanner] = useState<IncomingBanner | null>(null);
  const [incomingCall, setIncomingCall] = useState<ChatCall | null>(null);
  const [incomingSos, setIncomingSos] = useState<EmergencyEvent | null>(null);
  const [incomingMedReminder, setIncomingMedReminder] = useState<MedicineReminderEvent | null>(null);
  const [incomingApptReminder, setIncomingApptReminder] = useState<AppointmentReminderEvent | null>(null);
  const [incomingHandledAlert, setIncomingHandledAlert] = useState<Extract<RealtimeEvent, { type: 'alert:handled' }> | null>(null);
  const [medConfirmBusy, setMedConfirmBusy] = useState(false);
  const [apptCallBusy, setApptCallBusy] = useState(false);
  const [callBusy, setCallBusy] = useState(false);
  const [webAudioReady, setWebAudioReady] = useState<boolean>(() => isWebAudioUnlocked());
  const [pulseAnim] = useState(() => new Animated.Value(0));

  const wsRef = useRef<WebSocket | null>(null);
  const listenersRef = useRef(new Set<(evt: RealtimeEvent) => void>());
  const openTargetRef = useRef<OpenThreadTarget>(null);
  const bannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastUnreadRef = useRef<number>(0);
  const syncedUnreadFamilyRef = useRef<number | null>(null);
  const seenCheckInKeysRef = useRef<Set<string>>(new Set());
  const seenSosIdsRef = useRef<Set<number>>(new Set());
  const seenMedOccIdsRef = useRef<Set<number>>(new Set());
  const seenApptKeysRef = useRef<Set<string>>(new Set());
  const seenCallIdsRef = useRef<Set<number>>(new Set());
  const seenChatMsgIdsRef = useRef<Set<number>>(new Set());
  const persistedSeenListRef = useRef<string[]>(readInitialSeenAlertKeys());
  const persistedSeenSetRef = useRef<Set<string>>(new Set(readInitialSeenAlertKeys()));
  const medSpeechTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const medRepeatTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handledSpeechTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const incomingMedOccRef = useRef<number | null>(null);
  const incomingApptIdRef = useRef<number | null>(null);
  const activeFamilyRef = useRef<number | null>(familyId);
  const userRef = useRef(user);
  const pairUserIdRef = useRef<number | null>(pairInfo?.userId ?? null);
  const statusRef = useRef(status);
  const lastMedEventIdRef = useRef<number | null>(null);
  const lastApptEventIdRef = useRef<number | null>(null);
  const lastSosEventIdRef = useRef<number | null>(null);
  const sosLocSpeechRef = useRef<{
    sosId: number;
    lastSpokenAt: number;
    lat: number | null;
    lng: number | null;
    addr: string | null;
  } | null>(null);
  const lastHandledEventIdRef = useRef<number | null>(null);
  const ttsRef = useRef(ttsEnabled);
  const langRef = useRef(lang);
  const tRef = useRef(t);

  const rememberAlertKey = useCallback((key: string) => {
    if (!key || persistedSeenSetRef.current.has(key)) return;
    persistedSeenSetRef.current.add(key);
    const list = persistedSeenListRef.current;
    list.push(key);
    if (list.length > 160) {
      const removed = list.splice(0, list.length - 160);
      for (const old of removed) persistedSeenSetRef.current.delete(old);
    }
    const serialized = JSON.stringify(list);
    try {
      if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(SEEN_ALERTS_KEY, serialized);
      }
    } catch {
      /* ignore */
    }
    void AsyncStorage.setItem(SEEN_ALERTS_KEY, serialized).catch(() => { });
  }, []);

  useEffect(() => {
    void AsyncStorage.getItem(SEEN_ALERTS_KEY)
      .then((raw) => {
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return;
        for (const k of parsed) {
          if (typeof k === 'string' && !persistedSeenSetRef.current.has(k)) {
            persistedSeenSetRef.current.add(k);
            persistedSeenListRef.current.push(k);
          }
        }
      })
      .catch(() => { });
  }, []);

  useEffect(() => subscribeWebAudioUnlock(setWebAudioReady), []);

  useEffect(() => {
    incomingMedOccRef.current = incomingMedReminder?.occurrenceId ?? null;
  }, [incomingMedReminder]);

  useEffect(() => {
    incomingApptIdRef.current = incomingApptReminder?.appointmentId ?? null;
  }, [incomingApptReminder]);

  useEffect(() => {
    activeFamilyRef.current = familyId;
  }, [familyId]);

  useEffect(() => {
    userRef.current = user;
    pairUserIdRef.current = pairInfo?.userId ?? user?.id ?? pairUserIdRef.current;
    statusRef.current = status;
  }, [user, status, pairInfo?.userId]);

  useEffect(() => {
    ttsRef.current = ttsEnabled;
    langRef.current = lang;
    tRef.current = t;
    if (!ttsEnabled) {
      if (medSpeechTimerRef.current) {
        clearTimeout(medSpeechTimerRef.current);
        medSpeechTimerRef.current = null;
      }
      if (medRepeatTimerRef.current) {
        clearTimeout(medRepeatTimerRef.current);
        medRepeatTimerRef.current = null;
      }
      if (handledSpeechTimerRef.current) {
        clearTimeout(handledSpeechTimerRef.current);
        handledSpeechTimerRef.current = null;
      }
      stopReminderSpeech();
    }
  }, [ttsEnabled, lang, t]);

  const showBanner = useCallback((next: IncomingBanner) => {
    setBanner((curr) => (curr && curr.kind === 'sos' && !next.id.startsWith('sos-') ? curr : next));
    if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
    bannerTimerRef.current = setTimeout(() => {
      setBanner((curr) => (curr?.id === next.id ? null : curr));
    }, next.kind === 'sos' ? 22_000 : 6000);
  }, []);

  const notifyFamilySos = useCallback(
    (ev: Partial<EmergencyEvent> | undefined, fid: number, fromPoll = false, deviceEventId?: number) => {
      const id = Number(ev?.id ?? 0);
      const meId = userRef.current?.id ?? pairUserIdRef.current;
      if (ev?.userId && meId && Number(ev.userId) === meId) return;
      const persistKey = id > 0 ? `sos:${id}` : '';
      if (id !== 0 && (seenSosIdsRef.current.has(id) || persistedSeenSetRef.current.has(persistKey))) return;
      if (fromPoll && ev?.createdAt) {
        const ageMs = Date.now() - new Date(ev.createdAt).getTime();
        if (Number.isFinite(ageMs) && ageMs > 30 * 60_000) return;
      }
      if (id !== 0) {
        seenSosIdsRef.current.add(id);
        rememberAlertKey(persistKey);
      }
      if (deviceEventId) lastSosEventIdRef.current = deviceEventId;

      const sender = ev?.triggeredByName ?? ev?.fullName ?? 'Family member';
      const latNum = ev?.latitude != null ? Number(ev.latitude) : null;
      const lngNum = ev?.longitude != null ? Number(ev.longitude) : null;
      const hasCoords = Boolean(
        ev?.locationShared &&
        latNum != null &&
        lngNum != null &&
        Number.isFinite(latNum) &&
        Number.isFinite(lngNum),
      );
      const locationAddress = ev?.locationAddress?.trim() || null;
      const baseMsg = ev?.message ?? `${sender} triggered an Emergency SOS alert!`;
      const detailText = locationAddress ? `${baseMsg} · Live near ${locationAddress}` : baseMsg;
      const sosItem: EmergencyEvent = {
        id: id || Date.now(),
        familyId: fid,
        familyName: ev?.familyName,
        userId: ev?.userId,
        triggeredByName: sender,
        fullName: sender,
        type: ev?.type ?? 'SOS',
        status: (ev?.status as EmergencyEvent['status']) ?? 'ACTIVE',
        message: ev?.message ?? null,
        latitude: hasCoords ? latNum : null,
        longitude: hasCoords ? lngNum : null,
        locationShared: hasCoords,
        locationAddress: hasCoords ? locationAddress : null,
        locationUpdatedAt: ev?.locationUpdatedAt ?? null,
        createdAt: ev?.createdAt ?? new Date().toISOString(),
      };

      markNativeDelivered(`sos:${sosItem.id}`);
      if (Platform.OS === 'web' && (statusRef.current !== 'authed' || (typeof document !== 'undefined' && document.hidden))) {
        showWebOSNotification(`${tRef.current('sos.active')} · ${sender}`, detailText, `sos-${sosItem.id}`);
      }
      void playSound('sos');
      const spokenScript = buildDynamicSosVoiceAlert({
        sender,
        locationShared: hasCoords,
        locationAddress: sosItem.locationAddress,
        latitude: sosItem.latitude,
        longitude: sosItem.longitude,
        message: ev?.message,
        lang: langRef.current,
      });
      const fallbackEnglishScript = buildDynamicSosVoiceAlert({
        sender,
        locationShared: hasCoords,
        locationAddress: sosItem.locationAddress,
        latitude: sosItem.latitude,
        longitude: sosItem.longitude,
        message: ev?.message,
        lang: 'en',
      });
      sosLocSpeechRef.current = {
        sosId: sosItem.id,
        lastSpokenAt: Date.now(),
        lat: sosItem.latitude ?? null,
        lng: sosItem.longitude ?? null,
        addr: sosItem.locationAddress ?? null,
      };
      scheduleUrgentSosSpeech(spokenScript, langRef.current, fallbackEnglishScript);
      setIncomingSos(sosItem);
      showBanner({
        id: `sos-${sosItem.id}-${Date.now()}`,
        title: `${tRef.current('sos.active')} · ${sender}`,
        body: detailText,
        kind: 'sos',
        route: '/sos',
      });
    },
    [markNativeDelivered, rememberAlertKey, showBanner, showWebOSNotification]
  );

  const notifyFamilySosLocation = useCallback(
    (ev: Partial<EmergencyEvent> | undefined, fid: number, deviceEventId?: number) => {
      const sosId = Number(ev?.id ?? 0);
      if (!sosId) return;
      const meId = userRef.current?.id ?? pairUserIdRef.current;
      if (ev?.userId && meId && Number(ev.userId) === meId) return;

      const latNum = ev?.latitude != null ? Number(ev.latitude) : null;
      const lngNum = ev?.longitude != null ? Number(ev.longitude) : null;
      const hasCoords = Boolean(
        latNum != null &&
        lngNum != null &&
        Number.isFinite(latNum) &&
        Number.isFinite(lngNum) &&
        (Math.abs(latNum) >= 0.00001 || Math.abs(lngNum) >= 0.00001),
      );
      if (!hasCoords) return;

      if (deviceEventId) lastSosEventIdRef.current = deviceEventId;
      const sender = ev?.triggeredByName ?? ev?.fullName ?? 'Family member';
      const nextAddr = ev?.locationAddress?.trim() || null;
      const updatedAt = ev?.locationUpdatedAt ?? new Date().toISOString();

      setInbox((curr) => {
        if (!curr || fid !== activeFamilyRef.current) return curr;
        return {
          ...curr,
          activeSos: (curr.activeSos ?? []).map((item) =>
            item.id === sosId
              ? {
                ...item,
                latitude: latNum,
                longitude: lngNum,
                locationShared: true,
                locationAddress: nextAddr ?? item.locationAddress ?? null,
                locationUpdatedAt: updatedAt,
              }
              : item
          ),
        };
      });

      setIncomingSos((curr) => {
        if (curr && curr.id === sosId) {
          return {
            ...curr,
            latitude: latNum,
            longitude: lngNum,
            locationShared: true,
            locationAddress: nextAddr ?? curr.locationAddress ?? null,
            locationUpdatedAt: updatedAt,
          };
        }
        return curr;
      });

      const prev = sosLocSpeechRef.current;
      const now = Date.now();
      const isSameSos = prev?.sosId === sosId;
      const firstGpsLock = !isSameSos || prev.lat == null || prev.lng == null;
      const addrChanged = Boolean(nextAddr && nextAddr !== prev?.addr);
      const movedFar =
        isSameSos && prev.lat != null && prev.lng != null
          ? distanceMetersBetween(prev.lat, prev.lng, latNum!, lngNum!) >= 100
          : false;
      const cooldownOk = !isSameSos || now - prev.lastSpokenAt >= 20_000;

      if (firstGpsLock || addrChanged || (movedFar && cooldownOk)) {
        sosLocSpeechRef.current = {
          sosId,
          lastSpokenAt: now,
          lat: latNum,
          lng: lngNum,
          addr: nextAddr ?? prev?.addr ?? null,
        };
        speakReminder(
          buildDynamicSosVoiceAlert({
            sender,
            locationShared: true,
            locationAddress: nextAddr ?? prev?.addr ?? null,
            latitude: latNum,
            longitude: lngNum,
            lang: langRef.current,
            isLocationUpdate: !firstGpsLock,
          }),
          langRef.current,
          {
            urgent: true,
            duckAlarm: true,
            fallbackText: buildDynamicSosVoiceAlert({
              sender,
              locationShared: true,
              locationAddress: nextAddr ?? prev?.addr ?? null,
              latitude: latNum,
              longitude: lngNum,
              lang: 'en',
              isLocationUpdate: !firstGpsLock,
            }),
          }
        );
      }
    },
    []
  );

  const clearMedSpeechTimers = useCallback(() => {
    if (medSpeechTimerRef.current) {
      clearTimeout(medSpeechTimerRef.current);
      medSpeechTimerRef.current = null;
    }
    if (medRepeatTimerRef.current) {
      clearTimeout(medRepeatTimerRef.current);
      medRepeatTimerRef.current = null;
    }
  }, []);

  const clearHandledSpeechTimer = useCallback(() => {
    if (handledSpeechTimerRef.current) {
      clearTimeout(handledSpeechTimerRef.current);
      handledSpeechTimerRef.current = null;
    }
  }, []);

  const closeMedReminderIfMatching = useCallback(
    (occurrenceId: number) => {
      if (incomingMedOccRef.current !== occurrenceId) return;
      incomingMedOccRef.current = null;
      clearMedSpeechTimers();
      stopReminderSpeech();
      setIncomingMedReminder(null);
    },
    [clearMedSpeechTimers]
  );

  const closeApptReminderIfMatching = useCallback(
    (appointmentId: number) => {
      if (incomingApptIdRef.current !== appointmentId) return;
      incomingApptIdRef.current = null;
      clearMedSpeechTimers();
      stopReminderSpeech();
      setIncomingApptReminder(null);
    },
    [clearMedSpeechTimers]
  );

  const unlockAndSpeak = useCallback((speechText: string, soundKind?: 'alert' | 'confirm' | 'sos') => {
    void unlockWebAudioNow();
    if (!isSosAlarmActive() || soundKind === 'sos') {
      if (soundKind) void playSound(soundKind);
      speakReminder(speechText, langRef.current, { urgent: soundKind === 'sos' });
    }
  }, []);

  const scheduleAlertVoice = useCallback(
    (
      speechText: string,
      opts?: { repeat?: boolean; playBell?: boolean; playAlert?: boolean; urgent?: boolean; fallbackText?: string }
    ) => {
      if (isSosAlarmActive()) return;
      clearMedSpeechTimers();
      if (opts?.playAlert) {
        void playSound('alert');
      } else if (opts?.playBell) {
        void playSound('message');
      }
      const shouldSpeak = Boolean(ttsRef.current || opts?.urgent);
      if (shouldSpeak) {
        // Wait 1200ms after 0.90s alert.wav chime finishes so Android audio focus never clips dynamic TTS
        const delayMs = opts?.playAlert ? 1200 : opts?.playBell ? 220 : 80;
        const speechOpts =
          opts?.fallbackText || opts?.urgent
            ? {
              ...(opts?.fallbackText ? { fallbackText: opts.fallbackText } : {}),
              ...(opts?.urgent ? { urgent: true } : {}),
            }
            : undefined;
        medSpeechTimerRef.current = setTimeout(() => {
          if ((ttsRef.current || opts?.urgent) && !isSosAlarmActive()) {
            speakReminder(speechText, langRef.current, speechOpts);
          }
        }, delayMs);
        if (opts?.repeat !== false) {
          medRepeatTimerRef.current = setTimeout(() => {
            if ((ttsRef.current || opts?.urgent) && !isSosAlarmActive()) {
              speakReminder(speechText, langRef.current, speechOpts);
            }
          }, 12_500);
        }
      } else if (!opts?.playAlert) {
        void playSound('alert');
      }
    },
    [clearMedSpeechTimers]
  );

  const dismissMedReminder = useCallback(() => {
    incomingMedOccRef.current = null;
    clearMedSpeechTimers();
    stopReminderSpeech();
    if (lastMedEventIdRef.current) {
      void ackDeviceEvent(lastMedEventIdRef.current);
      lastMedEventIdRef.current = null;
    }
    setIncomingMedReminder(null);
  }, [ackDeviceEvent, clearMedSpeechTimers]);

  const dismissApptReminder = useCallback(() => {
    incomingApptIdRef.current = null;
    clearMedSpeechTimers();
    stopReminderSpeech();
    if (lastApptEventIdRef.current) {
      void ackDeviceEvent(lastApptEventIdRef.current);
      lastApptEventIdRef.current = null;
    }
    setIncomingApptReminder(null);
  }, [ackDeviceEvent, clearMedSpeechTimers]);

  const notifyFamilyMedicineDue = useCallback(
    (reminder: MedicineReminderEvent, deviceEventId?: number) => {
      if (!reminder?.occurrenceId) return;
      const persistKey = `med:${reminder.occurrenceId}`;
      if (seenMedOccIdsRef.current.has(reminder.occurrenceId) || persistedSeenSetRef.current.has(persistKey)) return;
      seenMedOccIdsRef.current.add(reminder.occurrenceId);
      rememberAlertKey(persistKey);
      if (deviceEventId) lastMedEventIdRef.current = deviceEventId;

      markNativeDelivered(`med:${reminder.occurrenceId}`);
      const subParts = [reminder.dosage, reminder.timeLabel];
      if (reminder.seniorName) subParts.push(reminder.seniorName);
      const body = subParts.filter(Boolean).join(' · ');
      const title = `${tRef.current('med.dueTitle')} · ${reminder.medicineName}`;

      if (Platform.OS === 'web' && (statusRef.current !== 'authed' || (typeof document !== 'undefined' && document.hidden))) {
        showWebOSNotification(title, body, `med-${reminder.occurrenceId}`);
      }

      if (!isSosAlarmActive()) {
        incomingMedOccRef.current = reminder.occurrenceId;
        const speech = buildMedicineReminderSpeech(reminder, tRef.current);
        const medLabel = [reminder.medicineName, reminder.dosage].filter(Boolean).join(', ');
        const enParts = [`Medicine reminder, ${medLabel}`];
        if (reminder.seniorName) enParts.push(`for ${reminder.seniorName}`);
        if (reminder.foodNote === 'BEFORE_FOOD') enParts.push('before food');
        else if (reminder.foodNote === 'AFTER_FOOD') enParts.push('after food');
        else if (reminder.foodNote === 'WITH_FOOD') enParts.push('with food');
        const enFallback = `${enParts.join(', ')}.${reminder.instructions?.trim() ? ` ${reminder.instructions.trim()}` : ''}`;
        scheduleAlertVoice(speech, {
          playAlert: true,
          urgent: true,
          repeat: true,
          fallbackText: enFallback,
        });
        setIncomingMedReminder(reminder);
      }

      showBanner({
        id: `med-${reminder.occurrenceId}-${Date.now()}`,
        title,
        body,
        kind: 'message',
        route: '/(tabs)/medicines',
      });
    },
    [markNativeDelivered, rememberAlertKey, scheduleAlertVoice, showBanner, showWebOSNotification]
  );

  const notifyAppointmentDue = useCallback(
    (appt: AppointmentReminderEvent, deviceEventId?: number) => {
      if (!appt?.appointmentId) return;
      const dedupeKey = `${appt.appointmentId}:${appt.remindKind}`;
      const persistKey = `appt:${dedupeKey}`;
      if (seenApptKeysRef.current.has(dedupeKey) || persistedSeenSetRef.current.has(persistKey)) return;
      seenApptKeysRef.current.add(dedupeKey);
      rememberAlertKey(persistKey);
      if (deviceEventId) lastApptEventIdRef.current = deviceEventId;

      markNativeDelivered(`appt:${appt.appointmentId}:${appt.remindKind}`);
      const title =
        appt.remindKind === 'UPCOMING'
          ? `${tRef.current('appt.dueUpcomingTitle')} · ${appt.doctorName}`
          : `${tRef.current('appt.dueTitle')} · ${appt.doctorName}`;
      const bodyParts = [appt.timeLabel, appt.hospital, appt.reason].filter(Boolean);
      const body = bodyParts.join(' · ') || tRef.current('appt.pleaseCallDoctor');

      if (Platform.OS === 'web' && (statusRef.current !== 'authed' || (typeof document !== 'undefined' && document.hidden))) {
        showWebOSNotification(title, body, `appt-${dedupeKey}`);
      }

      if (!isSosAlarmActive()) {
        incomingApptIdRef.current = appt.appointmentId;
        const speech = buildAppointmentSpeech(appt, tRef.current);
        const enFallback = `Appointment reminder for ${appt.familyName || 'your family'}. ${appt.timeLabel} with ${appt.doctorName}${appt.hospital ? ` at ${appt.hospital}` : ''}.${appt.reason ? ` ${appt.reason}` : ''}`;
        scheduleAlertVoice(speech, {
          playAlert: true,
          urgent: true,
          repeat: true,
          fallbackText: enFallback,
        });
        setIncomingApptReminder(appt);
      }

      showBanner({
        id: `appt-${dedupeKey}-${Date.now()}`,
        title,
        body,
        kind: 'message',
        route: '/appointments',
      });
    },
    [markNativeDelivered, rememberAlertKey, scheduleAlertVoice, showBanner, showWebOSNotification]
  );

  const notifyFamilyVoiceNotice = useCallback(
    (evt: FamilyVoiceNoticeEvent, deviceEventId?: number) => {
      const dedupeKey = deviceEventId
        ? `vnotice:${deviceEventId}`
        : `vnotice:${evt.noticeKind}:${evt.familyId}:${evt.title}:${Math.floor(Date.now() / 4000)}`;
      if (persistedSeenSetRef.current.has(dedupeKey)) return;
      rememberAlertKey(dedupeKey);

      const spoken = buildVoiceNoticeSpeech(evt, tRef.current);
      if (Platform.OS === 'web' && (statusRef.current !== 'authed' || (typeof document !== 'undefined' && document.hidden))) {
        showWebOSNotification(evt.title, evt.body, dedupeKey);
      }
      const isCheckInOverdue = evt.noticeKind === 'CHECKIN_OVERDUE';
      const isCheckInDue = evt.noticeKind === 'CHECKIN_DUE';
      const isUrgentNotice =
        isCheckInOverdue || isCheckInDue || evt.noticeKind === 'TASK_DUE' || evt.noticeKind === 'TASK_ASSIGNED';
      if (!isSosAlarmActive()) {
        if (isCheckInOverdue) {
          void playSound('alert');
        }
        scheduleAlertVoice(spoken, {
          playBell: false,
          playAlert: !isCheckInOverdue && isUrgentNotice,
          urgent: isUrgentNotice,
          repeat: evt.noticeKind === 'TASK_DUE' || isCheckInOverdue || isCheckInDue,
          fallbackText: evt.spokenText || evt.title,
        });
      }
      showBanner({
        id: `vnotice-${Date.now()}`,
        title: evt.title,
        body: evt.body,
        kind: isCheckInOverdue ? 'sos' : 'message',
        route: evt.route || '/(tabs)/home',
      });
    },
    [rememberAlertKey, scheduleAlertVoice, showBanner, showWebOSNotification]
  );

  const dismissHandledAlert = useCallback(() => {
    clearHandledSpeechTimer();
    stopReminderSpeech();
    if (lastHandledEventIdRef.current) {
      void ackDeviceEvent(lastHandledEventIdRef.current);
      lastHandledEventIdRef.current = null;
    }
    setIncomingHandledAlert(null);
  }, [ackDeviceEvent, clearHandledSpeechTimer]);

  const notifyAlertHandled = useCallback(
    (evt: Extract<RealtimeEvent, { type: 'alert:handled' }>, deviceEventId?: number) => {
      const dedupeKey = `handled:${evt.alertId}:${evt.handledAt ?? evt.medicineStatus}`;
      if (persistedSeenSetRef.current.has(dedupeKey)) return;
      rememberAlertKey(dedupeKey);
      if (deviceEventId) lastHandledEventIdRef.current = deviceEventId;

      if (evt.occurrenceId) {
        markNativeDelivered(`med:${evt.occurrenceId}`);
        closeMedReminderIfMatching(evt.occurrenceId);
      }

      const outcomeText = tRef.current(`alert.outcomeStatus.${evt.medicineStatus}`);
      const seniorLabel = evt.seniorName ?? tRef.current('alert.senior');
      const speechLine = buildHandledAlertSpeech(evt, tRef.current);
      const meId = userRef.current?.id;
      const fromOtherMember = !meId || evt.actorId !== meId;
      const bannerTitle = tRef.current('alert.handledBanner', {
        actor: evt.actorName,
        medicine: evt.medicineName,
      });

      if (fromOtherMember && Platform.OS === 'web' && (statusRef.current !== 'authed' || (typeof document !== 'undefined' && document.hidden))) {
        showWebOSNotification(bannerTitle, `${seniorLabel} · ${outcomeText}`, dedupeKey);
      }

      if (!isSosAlarmActive()) {
        if (fromOtherMember) {
          setIncomingHandledAlert(evt);
        }
        void playSound(evt.medicineStatus === 'CONFIRMED' ? 'confirm' : 'alert');
        clearHandledSpeechTimer();
        if (ttsRef.current || fromOtherMember) {
          handledSpeechTimerRef.current = setTimeout(() => {
            if ((ttsRef.current || fromOtherMember) && !isSosAlarmActive()) {
              const enOutcome =
                evt.medicineStatus === 'CONFIRMED'
                  ? 'confirmed taken'
                  : evt.medicineStatus === 'UNCONFIRMED'
                    ? 'marked unconfirmed'
                    : 'marked for follow-up';
              const enHandled = `Update from ${evt.actorName}. ${evt.medicineName} for ${evt.seniorName ?? 'family member'} was ${enOutcome}.`;
              speakReminder(speechLine, langRef.current, { urgent: true, fallbackText: enHandled });
            }
          }, evt.medicineStatus === 'CONFIRMED' ? 650 : 1200);
        }
      }

      showBanner({
        id: `handled-${evt.alertId}-${Date.now()}`,
        title: bannerTitle,
        body: `${seniorLabel} · ${outcomeText}`,
        kind: 'message',
        route: '/chat/group',
      });
    },
    [clearHandledSpeechTimer, closeMedReminderIfMatching, markNativeDelivered, rememberAlertKey, showBanner, showWebOSNotification]
  );

  const callAppointmentDoctor = useCallback(
    async (mode: 'tel' | 'app') => {
      if (!incomingApptReminder || apptCallBusy) return;
      const target = incomingApptReminder;
      if (mode === 'tel' && target.doctorPhone) {
        dismissApptReminder();
        await Linking.openURL(`tel:${target.doctorPhone}`).catch(() => { });
        return;
      }
      if (mode === 'app' && target.doctorUserId) {
        setApptCallBusy(true);
        try {
          const res = await api.post<{ call: ChatCall }>(`/families/${target.familyId}/calls`, {
            calleeId: target.doctorUserId,
            callType: 'AUDIO',
          });
          dismissApptReminder();
          router.push({ pathname: '/call/[id]', params: { id: String(res.call.id) } });
        } catch {
          // Keep modal visible if network call failed
        } finally {
          setApptCallBusy(false);
        }
      }
    },
    [apptCallBusy, dismissApptReminder, incomingApptReminder]
  );

  const confirmMedReminder = useCallback(async () => {
    if (!incomingMedReminder || medConfirmBusy) return;
    setMedConfirmBusy(true);
    try {
      await api.post(`/occurrences/${incomingMedReminder.occurrenceId}/confirm`, { status: 'TAKEN' });
      clearMedSpeechTimers();
      stopReminderSpeech();
      void playSound('confirm');
      const famId = incomingMedReminder.familyId;
      const occId = incomingMedReminder.occurrenceId;
      const medName = incomingMedReminder.medicineName;
      setIncomingMedReminder(null);
      for (const fn of listenersRef.current) {
        try {
          fn({ type: 'alert:medicine:updated', familyId: famId, occurrenceId: occId, status: 'CONFIRMED' });
        } catch {
          // Ignore listener exceptions
        }
      }
      showBanner({
        id: `med-done-${occId}-${Date.now()}`,
        title: medName,
        body: tRef.current('med.dueConfirmedToast'),
        kind: 'message',
        route: '/(tabs)/medicines',
      });
    } catch {
      // Keep modal visible so the user can retry or view Medicines tab
    } finally {
      setMedConfirmBusy(false);
    }
  }, [clearMedSpeechTimers, incomingMedReminder, medConfirmBusy, showBanner]);

  const setOpenChatTarget = useCallback((target: OpenThreadTarget) => {
    openTargetRef.current = target;
  }, []);

  const subscribe = useCallback((fn: (evt: RealtimeEvent) => void) => {
    listenersRef.current.add(fn);
    return () => {
      listenersRef.current.delete(fn);
    };
  }, []);

  const sendWsPayload = useCallback((payload: Record<string, unknown>): boolean => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }, []);

  const refreshInbox = useCallback(async () => {
    const fid = activeFamilyRef.current;
    if (!fid || status !== 'authed') return;
    const inboxCacheKey = `chat:inbox:${fid}`;
    const mem = getCached<ChatInbox>(inboxCacheKey);
    if (mem) {
      setInbox((curr) => curr ?? mem);
    } else {
      const disk = await readCache<ChatInbox>(inboxCacheKey);
      if (disk) {
        setInbox((curr) => curr ?? disk);
        setOnlineUserIds(disk.onlineUserIds ?? []);
        if (disk.presence) setPresenceMap(disk.presence);
      }
    }
    try {
      const data = await api.get<ChatInbox>(`/families/${fid}/chat/inbox`);
      setCache(inboxCacheKey, data);
      setInbox(data);
      setOnlineUserIds(data.onlineUserIds ?? []);
      if (data.presence) setPresenceMap(data.presence);
      if (syncedUnreadFamilyRef.current !== fid) {
        syncedUnreadFamilyRef.current = fid;
        lastUnreadRef.current = data.totalUnread;
      } else {
        if (data.totalUnread > lastUnreadRef.current && !wsRef.current) {
          void playSound('message');
        }
        lastUnreadRef.current = data.totalUnread;
      }

      const meId = userRef.current?.id;
      const ringing = (data.activeCalls ?? []).find((c) => c.status === 'RINGING' && c.callerId !== meId);
      setIncomingCall((curr) => {
        if (ringing && (!curr || curr.id !== ringing.id)) {
          void startCallRingtone();
          return ringing;
        }
        if (!ringing && curr && curr.status === 'RINGING') {
          stopCallRingtone();
          return null;
        }
        return curr;
      });

      const liveSos = (data.activeSos ?? []).find((s) => s.status === 'ACTIVE');
      if (liveSos) {
        notifyFamilySos(liveSos, fid, true);
        setIncomingSos((curr) =>
          curr && curr.id === liveSos.id
            ? {
              ...curr,
              latitude: liveSos.latitude ?? curr.latitude ?? null,
              longitude: liveSos.longitude ?? curr.longitude ?? null,
              locationShared: Boolean(liveSos.locationShared || curr.locationShared),
              locationAddress: liveSos.locationAddress ?? curr.locationAddress ?? null,
              locationUpdatedAt: liveSos.locationUpdatedAt ?? curr.locationUpdatedAt ?? null,
            }
            : curr
        );
      } else {
        setIncomingSos((curr) => {
          if (curr && curr.id > 0 && !(data.activeSos ?? []).some((s) => s.id === curr.id)) {
            stopSosAlarm();
            return null;
          }
          return curr;
        });
      }
    } catch {
      // Non-blocking background sync
    }
  }, [status, notifyFamilySos]);

  const notifyIncomingChatMessage = useCallback(
    (famId: number, msg: ChatMessage | undefined) => {
      if (!msg?.id) return;
      const meId = userRef.current?.id ?? pairUserIdRef.current ?? 0;
      const threadPeer = msg.recipientId ? (msg.senderId === meId ? msg.recipientId : msg.senderId) : 0;
      const viewingSame =
        statusRef.current === 'authed' &&
        openTargetRef.current?.familyId === famId &&
        openTargetRef.current?.peerId === threadPeer;

      if (msg.senderId === meId || viewingSame) return;
      if (seenChatMsgIdsRef.current.has(msg.id)) return;
      seenChatMsgIdsRef.current.add(msg.id);

      const bodyTxt = msg.body ?? '';
      const isHandledReport = Boolean(
        bodyTxt.startsWith('🩺 Alert Handled by') ||
        bodyTxt.startsWith('🩺 Appointment Alert') ||
        bodyTxt.startsWith('🕒 Upcoming Appointment') ||
        bodyTxt.startsWith('📅 Appointment Scheduled') ||
        bodyTxt.startsWith('💸 Care Expense Added') ||
        bodyTxt.startsWith('📎 Medical Document Shared')
      );
      if (isHandledReport) return;

      const isSosChat = Boolean(bodyTxt.includes('🚨 SOS:'));
      const preview = describeMessagePreview(msg, tRef.current);
      if (!isSosChat && !isSosAlarmActive()) {
        void playSound('message');
        if (ttsRef.current && preview) {
          speakReminder(`${msg.senderName}: ${preview}`, langRef.current);
        }
      }
      showBanner({
        id: `msg-${msg.id}`,
        title: tRef.current('chat.newMessageAlert', { name: msg.senderName }),
        body: preview,
        kind: isSosChat ? 'sos' : 'message',
        route: statusRef.current === 'authed' ? `/chat/${threadPeer === 0 ? 'group' : String(threadPeer)}` : '/login',
        avatarUrl: msg.senderAvatarUrl,
        senderName: msg.senderName,
      });
      if (typeof document === 'undefined' || document.visibilityState !== 'visible') {
        showWebOSNotification(
          tRef.current('chat.newMessageAlert', { name: msg.senderName }),
          preview,
          `chat-${msg.id}`,
        );
      }
    },
    [showBanner, showWebOSNotification],
  );

  const notifyIncomingCall = useCallback(
    (call: ChatCall | undefined) => {
      if (!call?.id || call.status !== 'RINGING') return;
      const meId = userRef.current?.id ?? pairUserIdRef.current ?? 0;
      if (meId > 0 && call.callerId === meId) return;
      if (seenCallIdsRef.current.has(call.id)) return;
      seenCallIdsRef.current.add(call.id);
      setIncomingCall(call);
      void startCallRingtone();
      const enCall = `Incoming ${call.callType === 'VIDEO' ? 'video' : 'voice'} call from ${call.callerName}.`;
      speakReminder(`${call.callerName} is calling`, langRef.current, { urgent: true, fallbackText: enCall });
      if (typeof document === 'undefined' || document.visibilityState !== 'visible') {
        const callKind = call.callType === 'VIDEO' ? 'Video Call' : 'Voice Call';
        showWebOSNotification(
          `Incoming ${callKind} · ${call.callerName}`,
          `${call.callerName} is calling you on CareCircle`,
          `call-${call.id}`,
        );
      }
    },
    [showWebOSNotification],
  );

  const handleCallStatusUpdate = useCallback(
    (call: ChatCall | undefined) => {
      if (!call?.id) return;
      if (call.status !== 'RINGING') {
        cancelNativeNotification(`call:${call.id}`);
        setIncomingCall((curr) => {
          if (curr && curr.id === call.id) {
            stopCallRingtone();
            return null;
          }
          return curr;
        });
      }
      if (statusRef.current === 'authed') void refreshInbox();
    },
    [cancelNativeNotification, refreshInbox],
  );

  const handleSharedAlertEnvelope = useCallback(
    (raw: Record<string, any>) => {
      const eventId = typeof raw.eventId === 'number' ? raw.eventId : undefined;
      if (eventId) updateLastEventId(eventId);
      const parsed = raw as RealtimeEvent;

      if (parsed.type === 'schedule:sync') {
        void refreshUpcoming();
        return;
      }

      if (parsed.type === 'chat:message') {
        notifyIncomingChatMessage(parsed.familyId, parsed.message);
      } else if (parsed.type === 'call:invite') {
        notifyIncomingCall(parsed.call);
      } else if (parsed.type === 'call:status') {
        handleCallStatusUpdate(parsed.call);
      } else if (parsed.type === 'alert:sos') {
        notifyFamilySos(parsed.event, parsed.familyId, false, eventId);
      } else if (parsed.type === 'alert:sos:location') {
        notifyFamilySosLocation(parsed.event, parsed.familyId, eventId);
      } else if (parsed.type === 'alert:medicine' && parsed.reminder) {
        notifyFamilyMedicineDue(parsed.reminder, eventId);
        void refreshUpcoming();
      } else if (parsed.type === 'alert:medicine:updated') {
        cancelNativeNotification(`med:${parsed.occurrenceId}`);
        closeMedReminderIfMatching(parsed.occurrenceId);
        void refreshUpcoming();
      } else if (parsed.type === 'alert:handled') {
        notifyAlertHandled(parsed, eventId);
        if (parsed.occurrenceId) cancelNativeNotification(`med:${parsed.occurrenceId}`);
        if (statusRef.current === 'authed') void refreshInbox();
        void refreshUpcoming();
      } else if (parsed.type === 'alert:appointment' && parsed.appointment) {
        notifyAppointmentDue(parsed.appointment, eventId);
        if (statusRef.current === 'authed') void refreshInbox();
        void refreshUpcoming();
      } else if (parsed.type === 'alert:appointment:updated') {
        cancelNativeNotification(`appt:${parsed.appointmentId}:DUE`);
        cancelNativeNotification(`appt:${parsed.appointmentId}:UPCOMING`);
        if (parsed.status === 'COMPLETED' || parsed.status === 'CANCELLED') {
          closeApptReminderIfMatching(parsed.appointmentId);
        }
        void refreshUpcoming();
      } else if (parsed.type === 'alert:voice_notice') {
        notifyFamilyVoiceNotice(parsed as unknown as FamilyVoiceNoticeEvent, eventId);
        if (statusRef.current === 'authed') void refreshInbox();
      } else if (parsed.type === 'alert:sos:updated') {
        const ev = parsed.event;
        if (ev.id) cancelNativeNotification(`sos:${ev.id}`);
        if (ev.status === 'RESOLVED' || ev.status === 'FALSE_ALARM') {
          stopSosAlarm();
          setIncomingSos((curr) => (curr && curr.id === ev.id ? null : curr));
        }
      }

      for (const fn of listenersRef.current) {
        try {
          fn(parsed);
        } catch {
          // Ignore listener exceptions
        }
      }
    },
    [
      cancelNativeNotification,
      closeApptReminderIfMatching,
      closeMedReminderIfMatching,
      handleCallStatusUpdate,
      notifyAlertHandled,
      notifyAppointmentDue,
      notifyFamilyMedicineDue,
      notifyFamilySos,
      notifyFamilySosLocation,
      notifyFamilyVoiceNotice,
      notifyIncomingCall,
      notifyIncomingChatMessage,
      refreshInbox,
      refreshUpcoming,
      updateLastEventId,
    ],
  );

  // Schedule exact local timers from synced 24h upcoming schedules (resilient offline/between polls)
  useEffect(() => {
    if (!bgReady || !bgEnabled || !pairInfo?.token || upcomingItems.length === 0) return;
    if (status !== 'authed' && status !== 'guest') return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const nowMs = Date.now();
    for (const item of upcomingItems) {
      const delayMs = item.triggerAtUtcMs - nowMs;
      if (delayMs < -45_000 || delayMs > 3 * 3600_000) continue;
      const fireDelay = Math.max(250, delayMs);
      timers.push(
        setTimeout(() => {
          handleSharedAlertEnvelope(item.payload as unknown as Record<string, any>);
        }, fireDelay),
      );
    }
    return () => {
      for (const id of timers) clearTimeout(id);
    };
  }, [upcomingItems, status, bgReady, bgEnabled, pairInfo?.token, handleSharedAlertEnvelope]);

  // Listen to native Android BackgroundReminder module events & pending notification-tap launch payloads
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = DeviceEventEmitter.addListener('ccBackgroundReminderEvent', (data: Record<string, any>) => {
      if (data && typeof data === 'object' && typeof data.payloadJson === 'string') {
        try {
          const payload = JSON.parse(data.payloadJson) as Record<string, any>;
          handleSharedAlertEnvelope(payload);
        } catch {
          /* ignore malformed event payload */
        }
      }
    });
    const checkPendingLaunch = () => {
      void consumePendingLaunchPayload().then((payload) => {
        if (payload) {
          handleSharedAlertEnvelope(payload);
        }
      });
    };
    checkPendingLaunch();
    const appSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') checkPendingLaunch();
    });
    return () => {
      sub.remove();
      appSub.remove();
    };
  }, [consumePendingLaunchPayload, handleSharedAlertEnvelope]);

  useEffect(() => {
    if (status !== 'authed') {
      const resetAuthedOnly = setTimeout(() => {
        syncedUnreadFamilyRef.current = null;
        lastUnreadRef.current = 0;
        setInbox(null);
        setOnlineUserIds([]);
        setPresenceMap({});
        if (!bgEnabled || !pairInfo?.token) {
          setConnected(false);
          setBanner(null);
          setIncomingCall(null);
          stopCallRingtone();
          setIncomingSos(null);
          setIncomingMedReminder(null);
          setIncomingApptReminder(null);
          setIncomingHandledAlert(null);
          seenSosIdsRef.current.clear();
          stopSosAlarm();
        }
      }, 0);

      if (!bgReady || !bgEnabled || !pairInfo?.token) {
        return () => clearTimeout(resetAuthedOnly);
      }

      // Logged-out paired-device WebSocket + adaptive polling loop ("without login background/foreground alerts")
      let closedByEffect = false;
      let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
      let pollTimer: ReturnType<typeof setTimeout> | null = null;
      let pingTimer: ReturnType<typeof setInterval> | null = null;
      let backoffMs = 2000;
      let recommendedPollMs = 5000;
      let pollFailStreak = 0;
      const deviceToken = pairInfo.token;

      const scheduleNextPoll = () => {
        if (closedByEffect) return;
        if (pollTimer) clearTimeout(pollTimer);
        const wsOpen = wsRef.current?.readyState === WebSocket.OPEN;
        const baseDelay = wsOpen
          ? Math.max(25_000, recommendedPollMs * 2)
          : pollFailStreak > 0
            ? Math.min(30_000, recommendedPollMs * Math.pow(2, Math.min(pollFailStreak, 3)))
            : recommendedPollMs;
        const jitter = Math.floor(Math.random() * 1200);
        pollTimer = setTimeout(() => {
          void runPoll();
        }, baseDelay + jitter);
      };

      const runPoll = async () => {
        if (closedByEffect) return;
        const res = await pollDeviceNow();
        if (closedByEffect) return;
        if (!res) {
          pollFailStreak = Math.min(4, pollFailStreak + 1);
          scheduleNextPoll();
          return;
        }
        pollFailStreak = 0;
        if (typeof res.pollIntervalMs === 'number' && res.pollIntervalMs >= 3000) {
          recommendedPollMs = Math.min(25_000, Math.round(res.pollIntervalMs));
        }
        for (const ev of res.events) {
          handleSharedAlertEnvelope(ev);
          if (typeof ev.eventId === 'number' && ev.type !== 'alert:sos') {
            void ackDeviceEvent(ev.eventId);
          }
        }
        scheduleNextPoll();
      };

      const connectDeviceWs = () => {
        if (closedByEffect) return;
        try {
          const ws = new WebSocket(getDeviceWsUrl(deviceToken));
          wsRef.current = ws;

          ws.onopen = () => {
            backoffMs = 2000;
            setConnected(true);
            void runPoll();
            void refreshUpcoming();
            if (pingTimer) clearInterval(pingTimer);
            pingTimer = setInterval(() => {
              if (ws.readyState === WebSocket.OPEN) {
                try {
                  ws.send(JSON.stringify({ type: 'ping' }));
                } catch {
                  /* ignore */
                }
              }
            }, 25_000);
          };

          ws.onmessage = (event) => {
            let parsed: Record<string, any>;
            try {
              parsed = JSON.parse(String(event.data)) as Record<string, any>;
            } catch {
              return;
            }
            handleSharedAlertEnvelope(parsed);
          };

          ws.onclose = () => {
            if (pingTimer) {
              clearInterval(pingTimer);
              pingTimer = null;
            }
            if (wsRef.current === ws) wsRef.current = null;
            setConnected(false);
            if (!closedByEffect) {
              const jitter = Math.floor(Math.random() * 1000);
              reconnectTimer = setTimeout(connectDeviceWs, backoffMs + jitter);
              backoffMs = Math.min(15_000, backoffMs + 2500);
              scheduleNextPoll();
            }
          };

          ws.onerror = () => {
            ws.close();
          };
        } catch {
          reconnectTimer = setTimeout(connectDeviceWs, backoffMs);
        }
      };

      const kick = setTimeout(() => {
        connectDeviceWs();
        void runPoll();
        void refreshUpcoming();
      }, 150);

      const appStateSub = AppState.addEventListener('change', (nextState) => {
        if (nextState === 'active' && !closedByEffect) {
          if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
            connectDeviceWs();
          }
          void runPoll();
        }
      });

      const upcomingSyncTimer = setInterval(() => {
        void refreshUpcoming();
      }, 90_000);

      return () => {
        closedByEffect = true;
        appStateSub.remove();
        clearTimeout(resetAuthedOnly);
        clearTimeout(kick);
        if (pollTimer) clearTimeout(pollTimer);
        clearInterval(upcomingSyncTimer);
        if (pingTimer) clearInterval(pingTimer);
        if (reconnectTimer) clearTimeout(reconnectTimer);
        if (wsRef.current) {
          wsRef.current.close();
          wsRef.current = null;
        }
      };
    }

    let closedByEffect = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let backoffMs = 2000;

    const connect = () => {
      if (closedByEffect) return;
      const token = getAccessToken();
      if (!token) {
        reconnectTimer = setTimeout(connect, 1500);
        return;
      }

      try {
        const ws = new WebSocket(getWsUrl(token));
        wsRef.current = ws;
        let opened = false;

        ws.onopen = () => {
          opened = true;
          backoffMs = 2000;
          setConnected(true);
          void refreshInbox();
          if (pingTimer) clearInterval(pingTimer);
          pingTimer = setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) {
              try {
                ws.send(JSON.stringify({ type: 'ping' }));
              } catch {
                /* ignore */
              }
            }
          }, 25_000);
        };

        ws.onmessage = (event) => {
          let parsed: RealtimeEvent;
          try {
            parsed = JSON.parse(String(event.data)) as RealtimeEvent;
          } catch {
            return;
          }

          if (parsed.type === 'presence' && parsed.familyId === activeFamilyRef.current) {
            setOnlineUserIds(parsed.onlineUserIds ?? []);
            if (parsed.presence) setPresenceMap(parsed.presence);
          }

          if (parsed.type === 'chat:message') {
            const msg = parsed.message;
            notifyIncomingChatMessage(parsed.familyId, msg);
            patchMember(msg.senderId, {
              fullName: msg.senderName,
              ...(msg.senderAvatarUrl !== undefined ? { avatarUrl: msg.senderAvatarUrl ?? null } : {}),
            });
            if (parsed.familyId === activeFamilyRef.current) {
              setInbox((curr) => {
                if (!curr) return curr;
                return {
                  ...curr,
                  group: msg.recipientId === null ? { ...curr.group, lastMessage: msg } : curr.group,
                  threads: curr.threads.map((th) => {
                    const isSender = th.peerId === msg.senderId;
                    const isPeer = th.peerId === msg.senderId || th.peerId === msg.recipientId;
                    if (!isSender && !isPeer) return th;
                    return {
                      ...th,
                      ...(isSender
                        ? {
                          fullName: msg.senderName,
                          ...(msg.senderAvatarUrl !== undefined ? { avatarUrl: msg.senderAvatarUrl ?? null } : {}),
                        }
                        : {}),
                      ...(isPeer ? { lastMessage: msg } : {}),
                    };
                  }),
                };
              });
            }
            void refreshInbox();
          }

          if (parsed.type === 'profile:updated') {
            patchMember(parsed.userId, {
              ...(parsed.fullName ? { fullName: parsed.fullName } : {}),
              avatarUrl: parsed.avatarUrl ?? null,
            });
            if (parsed.familyId === activeFamilyRef.current) {
              setInbox((curr) => {
                if (!curr) return curr;
                return {
                  ...curr,
                  group:
                    curr.group.lastMessage?.senderId === parsed.userId
                      ? {
                        ...curr.group,
                        lastMessage: {
                          ...curr.group.lastMessage,
                          senderName: parsed.fullName ?? curr.group.lastMessage.senderName,
                          senderAvatarUrl: parsed.avatarUrl ?? null,
                        },
                      }
                      : curr.group,
                  threads: curr.threads.map((th) =>
                    th.peerId === parsed.userId
                      ? {
                        ...th,
                        fullName: parsed.fullName ?? th.fullName,
                        avatarUrl: parsed.avatarUrl ?? null,
                        lastMessage:
                          th.lastMessage?.senderId === parsed.userId
                            ? {
                              ...th.lastMessage,
                              senderName: parsed.fullName ?? th.lastMessage.senderName,
                              senderAvatarUrl: parsed.avatarUrl ?? null,
                            }
                            : th.lastMessage,
                      }
                      : th
                  ),
                };
              });
              void refreshInbox();
            }
          }

          if (
            parsed.type === 'call:invite' ||
            parsed.type === 'call:status' ||
            parsed.type === 'alert:sos' ||
            parsed.type === 'alert:sos:location' ||
            parsed.type === 'alert:medicine' ||
            parsed.type === 'alert:medicine:updated' ||
            parsed.type === 'alert:handled' ||
            parsed.type === 'alert:appointment' ||
            parsed.type === 'alert:appointment:updated' ||
            parsed.type === 'alert:voice_notice' ||
            parsed.type === 'alert:sos:updated' ||
            parsed.type === 'schedule:sync'
          ) {
            handleSharedAlertEnvelope(parsed as unknown as Record<string, any>);
            return;
          }

          if (parsed.type === 'doctor:linked') {
            void refreshInbox();
          }

          if (parsed.type === 'checkin:updated') {
            const ci = parsed.checkIn;
            const ciKey = `${ci.id}:${ci.status}:${ci.response ?? ''}`;
            const alreadySeenCi = seenCheckInKeysRef.current.has(ciKey);
            seenCheckInKeysRef.current.add(ciKey);
            const meId = userRef.current?.id;
            const periodLabel = tRef.current(`checkin.${String(ci.period).toLowerCase()}` as never);
            if (!alreadySeenCi && ci.status === 'SUBMITTED' && ci.response === 'FINE' && ci.userId !== meId) {
              void playSound('confirm');
              showBanner({
                id: `checkin-${ci.id}-${Date.now()}`,
                title: `${ci.fullName ?? 'Family member'} · ${tRef.current('checkin.title')}`,
                body: `${periodLabel} · ${tRef.current('checkin.response.FINE')}`,
                kind: 'message',
                route: '/checkin',
              });
            } else if (!alreadySeenCi && ci.status === 'OVERDUE') {
              void playSound('alert');
              showBanner({
                id: `checkin-overdue-${ci.id}-${Date.now()}`,
                title: `${tRef.current('checkin.title')} · ${tRef.current('checkin.overdue')}`,
                body: `${ci.fullName ?? 'Family member'} · ${periodLabel}`,
                kind: 'message',
                route: '/checkin',
              });
            }
          }

          for (const fn of listenersRef.current) {
            try {
              fn(parsed);
            } catch {
              // Ignore listener exceptions
            }
          }
        };

        ws.onclose = () => {
          if (pingTimer) {
            clearInterval(pingTimer);
            pingTimer = null;
          }
          if (wsRef.current === ws) wsRef.current = null;
          setConnected(false);
          if (!closedByEffect) {
            // If WS failed before opening, access JWT may have expired — refresh it cleanly before reconnecting
            if (!opened) {
              void ensureFreshAccessToken().catch(() => { });
            }
            reconnectTimer = setTimeout(connect, backoffMs);
            backoffMs = Math.min(10_000, backoffMs + 2000);
          }
        };

        ws.onerror = () => {
          ws.close();
        };
      } catch {
        reconnectTimer = setTimeout(connect, backoffMs);
      }
    };

    const kick = setTimeout(() => {
      connect();
      void refreshInbox();
      void refreshUpcoming();
    }, 100);

    const appStateSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active' && !closedByEffect) {
        if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
          connect();
        }
        void refreshInbox();
        void refreshUpcoming();
      }
    });

    const poll = setInterval(() => {
      void refreshInbox();
    }, 12_000);

    const scheduleRefreshPoll = setInterval(() => {
      void refreshUpcoming();
    }, 90_000);

    return () => {
      closedByEffect = true;
      appStateSub.remove();
      clearTimeout(kick);
      clearInterval(poll);
      clearInterval(scheduleRefreshPoll);
      if (pingTimer) clearInterval(pingTimer);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      stopCallRingtone();
      clearMedSpeechTimers();
      clearHandledSpeechTimer();
      stopReminderSpeech();
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [
    status,
    familyId,
    bgReady,
    bgEnabled,
    pairInfo?.token,
    refreshInbox,
    refreshUpcoming,
    pollDeviceNow,
    handleSharedAlertEnvelope,
    showBanner,
    clearMedSpeechTimers,
    clearHandledSpeechTimer,
    patchMember,
  ]);

  useEffect(() => {
    if (familyId && inbox) {
      setCache(`chat:inbox:${familyId}`, inbox);
    }
  }, [familyId, inbox]);

  const acceptCall = async () => {
    if (!incomingCall) return;
    stopCallRingtone();
    cancelNativeNotification(`call:${incomingCall.id}`);
    const id = incomingCall.id;
    if (status !== 'authed') {
      setIncomingCall(null);
      router.push({ pathname: '/login', params: { callId: String(id) } });
      return;
    }
    setCallBusy(true);
    try {
      await api.post(`/calls/${id}/accept`, {});
      setIncomingCall(null);
      router.push({ pathname: '/call/[id]', params: { id: String(id) } });
    } catch {
      setIncomingCall(null);
    } finally {
      setCallBusy(false);
    }
  };

  const declineCall = async () => {
    if (!incomingCall) return;
    stopCallRingtone();
    cancelNativeNotification(`call:${incomingCall.id}`);
    const id = incomingCall.id;
    if (status !== 'authed') {
      setIncomingCall(null);
      return;
    }
    setCallBusy(true);
    try {
      await api.post(`/calls/${id}/reject`, {});
    } catch {
      // Ignore if caller already hung up
    } finally {
      setIncomingCall(null);
      setCallBusy(false);
    }
  };

  useEffect(() => {
    if (!incomingCall) {
      pulseAnim.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.timing(pulseAnim, {
        toValue: 1,
        duration: 1800,
        easing: Easing.out(Easing.ease),
        useNativeDriver: Platform.OS !== 'web',
      })
    );
    loop.start();
    return () => {
      loop.stop();
    };
  }, [incomingCall, pulseAnim]);

  const incomingPulseScale = pulseAnim.interpolate({ inputRange: [0, 1], outputRange: [1, 1.48] });
  const incomingPulseOpacity = pulseAnim.interpolate({ inputRange: [0, 1], outputRange: [0.6, 0] });

  const value = useMemo<RealtimeContextValue>(
    () => ({
      connected,
      onlineUserIds,
      presenceMap,
      inbox,
      unreadChatCount: inbox?.totalUnread ?? 0,
      refreshInbox,
      setOpenChatTarget,
      sendWsPayload,
      subscribe,
    }),
    [connected, onlineUserIds, presenceMap, inbox, refreshInbox, setOpenChatTarget, sendWsPayload, subscribe]
  );

  const renderVoiceButton = (speechText: string, soundKind: 'alert' | 'confirm' | 'sos' = 'alert') => {
    const needsWebUnlock = Platform.OS === 'web' && !webAudioReady;
    return (
      <Pressable
        onPress={() => unlockAndSpeak(speechText, soundKind)}
        style={({ pressed }) => [
          styles.medRepeatBtn,
          needsWebUnlock && styles.webUnlockBtn,
          pressed && { opacity: 0.75 },
        ]}
        accessibilityRole="button"
        accessibilityLabel={needsWebUnlock ? t('med.tapToEnableVoice') : t('med.dueSpeakAgain')}
      >
        <Ionicons
          name={needsWebUnlock ? 'volume-mute' : 'volume-high'}
          size={16}
          color={needsWebUnlock ? '#9A3412' : colors.primaryDark}
        />
        <T size="xs" bold color={needsWebUnlock ? '#9A3412' : colors.primaryDark}>
          {needsWebUnlock ? t('med.tapToEnableVoice') : t('med.dueSpeakAgain')}
        </T>
      </Pressable>
    );
  };

  return (
    <RealtimeContext.Provider value={value}>
      {children}

      {/* Top In-App Live Message / SOS Alert Banner */}
      {banner && (
        <View pointerEvents="box-none" style={[styles.bannerWrap, { top: Math.max(insets.top, 10) + 6 }]}>
          <Pressable
            onPress={() => {
              const route = status === 'authed' ? banner.route : '/login';
              setBanner(null);
              router.push(route as never);
            }}
            style={({ pressed }) => [
              styles.bannerCard,
              banner.kind === 'sos' ? styles.bannerSos : styles.bannerMsg,
              pressed && { opacity: 0.92 },
            ]}
          >
            {banner.kind === 'sos' ? (
              <View style={styles.bannerSosIcon}>
                <Ionicons name="alert-circle" size={22} color="#FFFFFF" />
              </View>
            ) : (
              <Avatar name={banner.senderName ?? 'User'} uri={banner.avatarUrl} size={40} />
            )}
            <View style={{ flex: 1, minWidth: 0 }}>
              <T size="sm" bold color={banner.kind === 'sos' ? '#FFFFFF' : colors.text} numberOfLines={1}>
                {banner.title}
              </T>
              <T size="xs" color={banner.kind === 'sos' ? 'rgba(255,255,255,0.9)' : colors.textMuted} numberOfLines={2}>
                {banner.body}
              </T>
            </View>
            <Pressable
              onPress={(e) => {
                e.stopPropagation();
                if (banner.kind === 'sos') stopSosAlarm();
                setBanner(null);
              }}
              hitSlop={10}
              style={styles.bannerClose}
            >
              <Ionicons name="close" size={16} color={banner.kind === 'sos' ? '#FFFFFF' : colors.textMuted} />
            </Pressable>
          </Pressable>
        </View>
      )}

      {/* Global Incoming Built-In Audio / Video Call Full-Screen Stage */}
      <Modal
        visible={Boolean(incomingCall)}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={declineCall}
      >
        <View style={styles.incomingStage}>
          <View style={styles.incomingCenterStage} pointerEvents="none">
            <Animated.View
              style={[
                styles.incomingPulseRing,
                { transform: [{ scale: incomingPulseScale }], opacity: incomingPulseOpacity },
              ]}
            />
            <View style={styles.incomingRingGlow}>
              <Avatar name={incomingCall?.callerName ?? 'Caller'} uri={incomingCall?.callerAvatarUrl} size={108} />
            </View>
          </View>

          <View style={[styles.incomingTop, { paddingTop: Math.max(insets.top, 16) + 8 }]}>
            <T size="xl" bold color="#FFFFFF" align="center">
              {incomingCall?.callerName ?? 'Family Member'}
            </T>
            <View style={styles.incomingStatusChip}>
              <View style={[styles.incomingLiveDot, { backgroundColor: '#FBBF24' }]} />
              <Ionicons name={incomingCall?.callType === 'VIDEO' ? 'videocam' : 'call'} size={13} color="#FFFFFF" />
              <T size="xs" bold color="#FFFFFF">
                {incomingCall?.callType === 'VIDEO' ? t('call.incomingVideo') : t('call.incomingAudio')}
              </T>
            </View>
            <T size="xs" color="rgba(255,255,255,0.72)" align="center" style={{ marginTop: 6 }}>
              {status !== 'authed'
                ? t('call.loginPrompt', {
                  name: incomingCall?.callerName ?? 'Family',
                  type: incomingCall?.callType === 'VIDEO' ? 'Video' : 'Voice',
                })
                : `${incomingCall?.familyName ? `${incomingCall.familyName} · ` : ''}${t('call.liveHint')}`}
            </T>
          </View>

          <View style={[styles.incomingControlsBar, { paddingBottom: Math.max(insets.bottom, 20) + 16 }]}>
            <View style={styles.incomingCtrlWrap}>
              <Pressable
                onPress={declineCall}
                disabled={callBusy}
                accessibilityRole="button"
                accessibilityLabel={t('call.decline')}
                style={({ pressed }) => [styles.incomingDeclineBtn, (pressed || callBusy) && { opacity: 0.78 }]}
              >
                <Ionicons name="call" size={28} color="#FFFFFF" style={{ transform: [{ rotate: '135deg' }] }} />
              </Pressable>
              <T size="xs" bold color="rgba(255,255,255,0.9)" style={{ marginTop: 8 }}>
                {t('call.decline')}
              </T>
            </View>

            <View style={styles.incomingCtrlWrap}>
              <Pressable
                onPress={acceptCall}
                disabled={callBusy}
                accessibilityRole="button"
                accessibilityLabel={status === 'authed' ? t('call.accept') : t('call.openLoginBtn')}
                style={({ pressed }) => [styles.incomingAcceptBtn, (pressed || callBusy) && { opacity: 0.78 }]}
              >
                <Ionicons name={incomingCall?.callType === 'VIDEO' ? 'videocam' : 'call'} size={28} color="#FFFFFF" />
              </Pressable>
              <T size="xs" bold color="rgba(255,255,255,0.9)" style={{ marginTop: 8 }}>
                {status === 'authed' ? t('call.accept') : t('call.openLoginBtn')}
              </T>
            </View>
          </View>
        </View>
      </Modal>

      {/* Global Scheduled Medicine Voice Reminder Modal across all family members */}
      <Modal
        visible={Boolean(incomingMedReminder) && !incomingSos && !incomingCall}
        transparent
        animationType="fade"
        onRequestClose={dismissMedReminder}
      >
        <View style={styles.callBackdrop}>
          <View style={[styles.callCard, styles.medModalCard]}>
            <View style={styles.medTypePill}>
              <Ionicons name="alarm" size={16} color="#FFFFFF" />
              <T size="xs" bold color="#FFFFFF">
                {t('med.dueTitle').toUpperCase()} · {incomingMedReminder?.timeLabel}
              </T>
            </View>

            <View style={{ marginVertical: spacing.md }}>
              <MedicineThumb imageUrl={incomingMedReminder?.imageUrl} size={76} />
            </View>

            <T size="xl" bold color={colors.text} align="center">
              {incomingMedReminder?.medicineName}
            </T>

            <View style={styles.medDetailChipRow}>
              {Boolean(incomingMedReminder?.dosage) && (
                <View style={styles.medChip}>
                  <T size="xs" bold color={colors.primaryDark}>
                    {incomingMedReminder?.dosage}
                  </T>
                </View>
              )}
              {incomingMedReminder?.foodNote && MED_FOOD_I18N[incomingMedReminder.foodNote] && (
                <View style={styles.medChip}>
                  <T size="xs" semibold color={colors.primaryDark}>
                    {t(MED_FOOD_I18N[incomingMedReminder.foodNote])}
                  </T>
                </View>
              )}
              {Boolean(incomingMedReminder?.seniorName) && (
                <View style={styles.medChip}>
                  <T size="xs" semibold color={colors.textMuted}>
                    {t('med.dueFor', { name: incomingMedReminder?.seniorName ?? '' })}
                  </T>
                </View>
              )}
            </View>

            {Boolean(incomingMedReminder?.instructions) && (
              <T size="sm" color={colors.textMuted} align="center" style={{ marginTop: spacing.sm }}>
                {incomingMedReminder?.instructions}
              </T>
            )}

            {incomingMedReminder && renderVoiceButton(buildMedicineReminderSpeech(incomingMedReminder, t), 'alert')}

            <View style={styles.callActions}>
              {status === 'authed' ? (
                <>
                  <Button
                    title={t('med.dueDismiss')}
                    variant="outline"
                    onPress={dismissMedReminder}
                    style={{ flex: 1 }}
                  />
                  <Button
                    title={t('med.confirmTaken')}
                    variant="success"
                    icon="checkmark"
                    loading={medConfirmBusy}
                    onPress={() => {
                      void confirmMedReminder();
                    }}
                    style={{ flex: 1 }}
                  />
                </>
              ) : (
                <>
                  <Button
                    title={t('med.silenceAlarm')}
                    variant="success"
                    icon="volume-mute"
                    onPress={dismissMedReminder}
                    style={{ flex: 1 }}
                  />
                  <Button
                    title={t('med.loginToConfirm')}
                    variant="outline"
                    icon="log-in"
                    onPress={() => {
                      dismissMedReminder();
                      router.push('/login');
                    }}
                    style={{ flex: 1 }}
                  />
                </>
              )}
            </View>
          </View>
        </View>
      </Modal>

      {/* Global Scheduled Appointment Voice Alert & Doctor Call Modal */}
      <Modal
        visible={Boolean(incomingApptReminder) && !incomingSos && !incomingCall && !incomingMedReminder}
        transparent
        animationType="fade"
        onRequestClose={dismissApptReminder}
      >
        <View style={styles.callBackdrop}>
          <View style={[styles.callCard, styles.apptModalCard]}>
            <View style={styles.apptTypePill}>
              <Ionicons name="calendar" size={16} color="#FFFFFF" />
              <T size="xs" bold color="#FFFFFF">
                {(incomingApptReminder?.remindKind === 'UPCOMING'
                  ? t('appt.dueUpcomingTitle')
                  : t('appt.dueTitle')
                ).toUpperCase()}{' '}
                · {incomingApptReminder?.timeLabel}
              </T>
            </View>

            <View style={styles.apptAvatarHalo}>
              <Ionicons name="medkit" size={38} color={colors.info} />
            </View>

            <T size="xl" bold color={colors.text} align="center">
              {incomingApptReminder?.doctorName}
            </T>

            <View style={styles.medDetailChipRow}>
              {Boolean(incomingApptReminder?.specialty) && (
                <View style={styles.medChip}>
                  <T size="xs" bold color={colors.primaryDark}>
                    {incomingApptReminder?.specialty}
                  </T>
                </View>
              )}
              {Boolean(incomingApptReminder?.hospital) && (
                <View style={styles.medChip}>
                  <T size="xs" semibold color={colors.primaryDark}>
                    {incomingApptReminder?.hospital}
                  </T>
                </View>
              )}
              {Boolean(incomingApptReminder?.doctorPhone) && (
                <View style={styles.medChip}>
                  <T size="xs" semibold color={colors.textMuted}>
                    {incomingApptReminder?.doctorPhone}
                  </T>
                </View>
              )}
            </View>

            <T size="sm" bold color={colors.info} align="center" style={{ marginTop: spacing.md }}>
              {incomingApptReminder?.remindKind === 'UPCOMING'
                ? t('appt.pleasePrepareDoctor')
                : t('appt.pleaseCallDoctor')}
            </T>

            {Boolean(incomingApptReminder?.reason) && (
              <T size="sm" color={colors.textMuted} align="center" style={{ marginTop: 4 }}>
                {incomingApptReminder?.reason}
              </T>
            )}

            {incomingApptReminder && renderVoiceButton(buildAppointmentSpeech(incomingApptReminder, t), 'alert')}

            <View style={{ width: '100%', gap: spacing.sm, marginTop: spacing.lg }}>
              <View style={{ flexDirection: 'row', gap: spacing.sm }}>
                {Boolean(incomingApptReminder?.doctorPhone) && (
                  <Button
                    title={t('appt.callDoctor')}
                    variant="success"
                    icon="call"
                    onPress={() => {
                      void callAppointmentDoctor('tel');
                    }}
                    style={{ flex: 1 }}
                  />
                )}
                {status === 'authed' && Boolean(incomingApptReminder?.doctorUserId) && (
                  <Button
                    title={
                      incomingApptReminder?.doctorPhone
                        ? t('appt.inAppCallDoctor')
                        : t('appt.callDoctor')
                    }
                    variant={incomingApptReminder?.doctorPhone ? 'primary' : 'success'}
                    icon="call-outline"
                    loading={apptCallBusy}
                    onPress={() => {
                      void callAppointmentDoctor('app');
                    }}
                    style={{ flex: 1 }}
                  />
                )}
              </View>

              <View style={{ flexDirection: 'row', gap: spacing.sm }}>
                {status === 'authed' ? (
                  <Button
                    title={t('appt.openDoctorChat')}
                    variant="secondary"
                    icon="chatbubbles"
                    onPress={() => {
                      const targetPeer =
                        incomingApptReminder?.doctorUserId && incomingApptReminder.doctorUserId !== user?.id
                          ? String(incomingApptReminder.doctorUserId)
                          : 'group';
                      dismissApptReminder();
                      router.push({ pathname: '/chat/[id]', params: { id: targetPeer } });
                    }}
                    style={{ flex: 1 }}
                  />
                ) : (
                  <Button
                    title={t('auth.loginBtn')}
                    variant="secondary"
                    icon="log-in"
                    onPress={() => {
                      dismissApptReminder();
                      router.push('/login');
                    }}
                    style={{ flex: 1 }}
                  />
                )}
                <Button
                  title={status === 'authed' ? t('med.dueDismiss') : t('med.silenceAlarm')}
                  variant="outline"
                  onPress={dismissApptReminder}
                  style={{ flex: 1 }}
                />
              </View>
            </View>
          </View>
        </View>
      </Modal>

      {/* Global Family Handled Update Modal (all family members receive voice + proof + status) */}
      <Modal
        visible={Boolean(incomingHandledAlert) && !incomingSos && !incomingCall && !incomingMedReminder && !incomingApptReminder}
        transparent
        animationType="fade"
        onRequestClose={dismissHandledAlert}
      >
        <View style={styles.callBackdrop}>
          <View style={[styles.callCard, styles.handledModalCard]}>
            <View style={styles.handledTypePill}>
              <Ionicons name="checkmark-done-circle" size={16} color="#FFFFFF" />
              <T size="xs" bold color="#FFFFFF">
                {t('alert.handledModalTitle').toUpperCase()}
              </T>
            </View>

            <T size="lg" bold color={colors.text} align="center" style={{ marginTop: spacing.md }}>
              {t('alert.handledBanner', {
                actor: incomingHandledAlert?.actorName ?? 'Family member',
                medicine: incomingHandledAlert?.medicineName ?? t('alert.medicine'),
              })}
            </T>
            <T size="sm" color={colors.textMuted} align="center" style={{ marginTop: 2 }}>
              {incomingHandledAlert?.seniorName ?? t('alert.senior')}
              {incomingHandledAlert?.dosage ? ` · ${incomingHandledAlert.dosage}` : ''}
            </T>

            <View style={styles.medDetailChipRow}>
              {incomingHandledAlert?.medicineStatus && (
                <View style={styles.medChip}>
                  <T size="xs" bold color={colors.successDark}>
                    {t(`alert.outcomeStatus.${incomingHandledAlert.medicineStatus}`)}
                  </T>
                </View>
              )}
              {incomingHandledAlert?.callOutcome && (
                <View style={styles.medChip}>
                  <T size="xs" semibold color={colors.primaryDark}>
                    {t(`call.outcome.${incomingHandledAlert.callOutcome}` as never)}
                  </T>
                </View>
              )}
              {incomingHandledAlert?.responseCategory && incomingHandledAlert.responseCategory !== 'NO_RESPONSE' && (
                <View style={styles.medChip}>
                  <T size="xs" semibold color={colors.text}>
                    {t(`call.response.${incomingHandledAlert.responseCategory}` as never)}
                  </T>
                </View>
              )}
            </View>

            {Boolean(incomingHandledAlert?.notes?.trim()) && (
              <T size="sm" color={colors.textMuted} align="center" style={{ marginTop: spacing.sm }}>
                {incomingHandledAlert?.notes}
              </T>
            )}

            {status === 'authed' && Boolean(incomingHandledAlert?.proofMediaUrl) && (
              <ExpoImage
                source={{
                  uri:
                    resolveAuthorizedMediaUrl(incomingHandledAlert?.proofMediaUrl, getAccessToken()) ??
                    incomingHandledAlert?.proofMediaUrl ??
                    '',
                }}
                style={styles.handledProofImg}
                contentFit="cover"
              />
            )}

            {incomingHandledAlert &&
              renderVoiceButton(
                buildHandledAlertSpeech(incomingHandledAlert, t),
                incomingHandledAlert.medicineStatus === 'CONFIRMED' ? 'confirm' : 'alert'
              )}

            <View style={styles.callActions}>
              <Button
                title={status === 'authed' ? t('med.dueDismiss') : t('med.silenceAlarm')}
                variant="outline"
                onPress={dismissHandledAlert}
                style={{ flex: 1 }}
              />
              <Button
                title={status === 'authed' ? t('alert.openChatBox') : t('auth.loginBtn')}
                variant="success"
                icon={status === 'authed' ? 'chatbubbles' : 'log-in'}
                onPress={() => {
                  dismissHandledAlert();
                  router.push(status === 'authed' ? { pathname: '/chat/[id]', params: { id: 'group' } } : '/login');
                }}
                style={{ flex: 1 }}
              />
            </View>
          </View>
        </View>
      </Modal>

      {/* Global Emergency SOS Alert Modal across all linked family members */}
      <Modal
        visible={Boolean(incomingSos)}
        transparent
        animationType="fade"
        onRequestClose={() => {
          stopSosAlarm();
          setIncomingSos(null);
        }}
      >
        <View style={styles.callBackdrop}>
          <View style={[styles.callCard, styles.sosModalCard]}>
            <View style={styles.sosTypePill}>
              <Ionicons name="alert-circle" size={18} color="#FFFFFF" />
              <T size="xs" bold color="#FFFFFF">{t('sos.active').toUpperCase()}</T>
            </View>

            <View style={styles.sosAvatarHalo}>
              <Ionicons name="warning" size={44} color={colors.danger} />
            </View>

            <T size="xl" bold color={colors.dangerDark} align="center">
              {incomingSos?.triggeredByName ?? incomingSos?.fullName ?? 'Family Member'}
            </T>
            <T size="sm" bold color={colors.text} align="center" style={{ marginTop: 6 }}>
              {incomingSos?.message ?? t('sos.sent')}
            </T>
            {incomingSos?.createdAt && (
              <T size="xs" color={colors.textMuted} align="center" style={{ marginTop: 6 }}>
                {formatDateTime(incomingSos.createdAt)}
              </T>
            )}

            {incomingSos?.locationShared && incomingSos.latitude != null && incomingSos.longitude != null ? (
              <View style={styles.sosLocationBox}>
                <View style={styles.sosLocationHeader}>
                  <Ionicons name="location" size={16} color={colors.dangerDark} />
                  <T size="xs" bold color={colors.dangerDark}>
                    LIVE REAL-TIME GPS LOCATION
                  </T>
                </View>
                {incomingSos.locationAddress ? (
                  <T size="sm" bold color={colors.text} align="center" style={{ marginTop: 6 }}>
                    {incomingSos.locationAddress}
                  </T>
                ) : null}
                <T size="xs" color={colors.textSecondary} align="center" style={{ marginTop: 4 }}>
                  {incomingSos.latitude.toFixed(5)}, {incomingSos.longitude.toFixed(5)}
                  {incomingSos.locationUpdatedAt ? ` · Live ${formatDateTime(incomingSos.locationUpdatedAt)}` : ''}
                </T>
                <Button
                  title="Open Live Location (Maps)"
                  size="sm"
                  icon="navigate"
                  onPress={() => {
                    if (incomingSos.latitude != null && incomingSos.longitude != null) {
                      void openLocationInMaps(incomingSos.latitude, incomingSos.longitude);
                    }
                  }}
                  style={{ marginTop: 10 }}
                  full
                />
              </View>
            ) : (
              <T size="xs" color={colors.textMuted} align="center" style={{ marginTop: 8 }}>
                Waiting for live GPS coordinates from sender...
              </T>
            )}

            {incomingSos &&
              renderVoiceButton(
                buildDynamicSosVoiceAlert({
                  sender: incomingSos.triggeredByName ?? incomingSos.fullName ?? 'Family member',
                  locationShared: Boolean(
                    incomingSos.locationShared && incomingSos.latitude != null && incomingSos.longitude != null
                  ),
                  locationAddress: incomingSos.locationAddress,
                  latitude: incomingSos.latitude,
                  longitude: incomingSos.longitude,
                  message: incomingSos.message,
                  lang,
                }),
                'sos'
              )}

            <View style={styles.callActions}>
              <Button
                title="Silence Siren"
                variant="outline"
                icon="volume-mute"
                onPress={() => {
                  stopSosAlarm();
                  if (lastSosEventIdRef.current) {
                    void ackDeviceEvent(lastSosEventIdRef.current);
                    lastSosEventIdRef.current = null;
                  }
                  setIncomingSos(null);
                }}
                style={{ flex: 1 }}
              />
              <Button
                title={status === 'authed' ? t('sos.title') : t('sos.loginToView')}
                variant="danger"
                icon={status === 'authed' ? 'alert-circle' : 'log-in'}
                onPress={() => {
                  stopSosAlarm();
                  if (lastSosEventIdRef.current) {
                    void ackDeviceEvent(lastSosEventIdRef.current);
                    lastSosEventIdRef.current = null;
                  }
                  setIncomingSos(null);
                  router.push(status === 'authed' ? '/sos' : '/login');
                }}
                style={{ flex: 1 }}
              />
            </View>
          </View>
        </View>
      </Modal>
    </RealtimeContext.Provider>
  );
}

export function useRealtime(): RealtimeContextValue {
  const ctx = useContext(RealtimeContext);
  if (!ctx) throw new Error('useRealtime must be used inside RealtimeProvider');
  return ctx;
}

const styles = StyleSheet.create({
  bannerWrap: {
    position: 'absolute',
    left: spacing.md,
    right: spacing.md,
    alignItems: 'center',
    zIndex: 999,
  },
  bannerCard: {
    width: '100%',
    maxWidth: 540,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderRadius: 18,
    padding: spacing.md,
    borderWidth: 1,
    ...shadowStrong,
  },
  bannerMsg: {
    backgroundColor: colors.card,
    borderColor: colors.primaryBorder,
  },
  bannerSos: {
    backgroundColor: colors.danger,
    borderColor: '#FCA5A5',
  },
  bannerSosIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: '#991B1B',
    alignItems: 'center',
    justifyContent: 'center',
  },
  bannerClose: {
    padding: 4,
  },
  callBackdrop: {
    flex: 1,
    backgroundColor: colors.overlay,
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.xl,
  },
  callCard: {
    width: '100%',
    maxWidth: MODAL_MAX_WIDTH,
    backgroundColor: colors.card,
    borderRadius: 24,
    padding: spacing.xl,
    alignItems: 'center',
    ...shadowStrong,
  },
  callTypePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
  },
  callActions: {
    flexDirection: 'row',
    gap: spacing.md,
    width: '100%',
    marginTop: spacing.xl,
  },
  sosModalCard: {
    borderWidth: 2,
    borderColor: '#FCA5A5',
  },
  medModalCard: {
    borderWidth: 2,
    borderColor: colors.primaryBorder,
  },
  medTypePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.primary,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
  },
  medDetailChipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: spacing.xs,
    marginTop: spacing.sm,
  },
  medChip: {
    backgroundColor: colors.primaryLight,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  medRepeatBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: spacing.md,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: colors.primaryLight,
  },
  webUnlockBtn: {
    backgroundColor: '#FFEDD5',
    borderWidth: 1,
    borderColor: '#FB923C',
  },
  apptModalCard: {
    borderWidth: 2,
    borderColor: colors.info,
  },
  apptTypePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.info,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
  },
  apptAvatarHalo: {
    width: 76,
    height: 76,
    borderRadius: 38,
    backgroundColor: colors.infoLight,
    alignItems: 'center',
    justifyContent: 'center',
    marginVertical: spacing.md,
    borderWidth: 2,
    borderColor: '#93C5FD',
  },
  handledModalCard: {
    borderWidth: 2,
    borderColor: '#86EFAC',
  },
  handledTypePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.success,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
  },
  handledProofImg: {
    width: '100%',
    height: 150,
    borderRadius: 14,
    marginTop: spacing.md,
    backgroundColor: colors.bg,
  },
  sosTypePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.danger,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
  },
  sosAvatarHalo: {
    width: 84,
    height: 84,
    borderRadius: 42,
    backgroundColor: colors.dangerLight,
    alignItems: 'center',
    justifyContent: 'center',
    marginVertical: spacing.lg,
    borderWidth: 2,
    borderColor: '#FCA5A5',
  },
  sosLocationBox: {
    width: '100%',
    backgroundColor: colors.dangerLight,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#FECACA',
    padding: 12,
    marginTop: 12,
    alignItems: 'center',
  },
  sosLocationHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  incomingStage: {
    flex: 1,
    backgroundColor: '#0F172A',
    justifyContent: 'space-between',
  },
  incomingCenterStage: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  incomingPulseRing: {
    position: 'absolute',
    width: 144,
    height: 144,
    borderRadius: 72,
    borderWidth: 2,
    borderColor: 'rgba(167, 139, 250, 0.72)',
    backgroundColor: 'rgba(109, 40, 217, 0.24)',
  },
  incomingRingGlow: {
    padding: 16,
    borderRadius: 80,
    backgroundColor: 'rgba(109, 40, 217, 0.28)',
    borderWidth: 2,
    borderColor: 'rgba(167, 139, 250, 0.5)',
  },
  incomingTop: {
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    zIndex: 4,
  },
  incomingStatusChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(15, 23, 42, 0.72)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
    marginTop: 8,
  },
  incomingLiveDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  incomingControlsBar: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-evenly',
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.xl,
    backgroundColor: 'rgba(15, 23, 42, 0.72)',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    zIndex: 4,
  },
  incomingCtrlWrap: {
    alignItems: 'center',
    minWidth: 84,
  },
  incomingDeclineBtn: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: colors.danger,
    alignItems: 'center',
    justifyContent: 'center',
  },
  incomingAcceptBtn: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: colors.success,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
