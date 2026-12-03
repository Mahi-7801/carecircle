import { Ionicons } from '@expo/vector-icons';
import { RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder } from 'expo-audio';
import { Image as ExpoImage } from 'expo-image';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ChatLocationMapBubble, extractSosLocationFromText } from '../../components/ChatLocationMapBubble';
import { ChatAudioBubble, ChatDocumentBubble, ChatImageBubble, ChatVideoBubble } from '../../components/ChatMediaBubbles';
import { Avatar, Loading, RefreshIconButton, Screen, T } from '../../components/ui';
import { api, errorMessage, getAccessToken } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useBilling } from '../../lib/billing';
import { getCached, readCache, setCache } from '../../lib/cache';
import { uploadChatMedia } from '../../lib/chatMedia';
import { resolveAuthorizedMediaUrl } from '../../lib/config';
import { useFamily } from '../../lib/family';
import { formatTime, relativeTime } from '../../lib/format';
import { useLang } from '../../lib/lang';
import { useRealtime } from '../../lib/realtime';
import { playSound } from '../../lib/sounds';
import { colors, CONTENT_MAX_WIDTH, shadow, spacing } from '../../lib/theme';
import type { ChatCall, ChatMessage } from '../../lib/types';

function inferMime(uri: string, fallback: string, fileName?: string | null, assetMime?: string | null): string {
  if (assetMime) return assetMime;
  const s = (fileName ?? uri).toLowerCase();
  if (s.endsWith('.mp4') || s.endsWith('.m4v')) return 'video/mp4';
  if (s.endsWith('.mov')) return 'video/quicktime';
  if (s.endsWith('.webm')) return fallback.startsWith('audio') ? 'audio/webm' : 'video/webm';
  if (s.endsWith('.mp3')) return 'audio/mpeg';
  if (s.endsWith('.wav')) return 'audio/wav';
  if (s.endsWith('.ogg')) return 'audio/ogg';
  if (s.endsWith('.aac')) return 'audio/aac';
  if (s.endsWith('.m4a')) return 'audio/mp4';
  if (s.endsWith('.png')) return 'image/png';
  if (s.endsWith('.webp')) return 'image/webp';
  return fallback;
}

export default function ChatThreadScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { user } = useAuth();
  const { family, familyId, members, reload } = useFamily();
  const { t } = useLang();
  const { onlineUserIds, presenceMap, inbox, setOpenChatTarget, subscribe, refreshInbox } = useRealtime();
  const { canUseFeature, openPlansModal, requireFeatureOrPrompt } = useBilling();
  const insets = useSafeAreaInsets();

  const peerId = id === 'group' || !id ? 0 : Number(id);
  const isGroup = peerId === 0;
  const peerMember = !isGroup ? members.find((m) => m.userId === peerId) : undefined;
  const peerThread = !isGroup ? inbox?.threads.find((th) => th.peerId === peerId) : undefined;
  const peerAvatarUrl = peerMember?.avatarUrl ?? peerThread?.avatarUrl ?? null;
  const peerPres = !isGroup ? presenceMap[peerId] : undefined;
  const isPeerOnline = !isGroup && (peerPres?.online ?? onlineUserIds.includes(peerId));
  const isPeerDoctor = !isGroup && Boolean(peerThread?.isDoctor || peerThread?.role === 'DOCTOR');

  const cacheKey = familyId ? `chat_msgs:${familyId}:${peerId}` : '';
  const initialMsgs = cacheKey ? getCached<ChatMessage[]>(cacheKey) : undefined;
  const [messages, setMessages] = useState<ChatMessage[]>(initialMsgs ?? []);
  const [loading, setLoading] = useState(!initialMsgs);
  const [refreshing, setRefreshing] = useState(false);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [uploadLabel, setUploadLabel] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [attachOpen, setAttachOpen] = useState(false);
  const [lightboxUri, setLightboxUri] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [recSeconds, setRecSeconds] = useState(0);

  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const recTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);

  const scrollBottom = useCallback(() => {
    setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 80);
  }, []);

  const markRead = useCallback(
    async (items: ChatMessage[]) => {
      if (!familyId || items.length === 0) return;
      const maxId = items[items.length - 1]?.id ?? 0;
      if (maxId <= 0) return;
      await api.post(`/families/${familyId}/chat/read`, { peerId, lastReadId: maxId }).catch(() => {});
      void refreshInbox();
    },
    [familyId, peerId, refreshInbox]
  );

  const loadMessages = useCallback(async (silent = false) => {
    if (!familyId) return;
    const key = `chat_msgs:${familyId}:${peerId}`;
    if (!getCached(key)) {
      const disk = await readCache<ChatMessage[]>(key);
      if (disk) { setMessages(disk); setLoading(false); }
      else if (!silent) setLoading(true);
    }
    try {
      const res = await api.get<{ items: ChatMessage[] }>(
        `/families/${familyId}/chat/messages?peerId=${peerId}&limit=80`
      );
      const items = res.items ?? [];
      setCache(key, items);
      setMessages(items);
      setErr(null);
      scrollBottom();
      void markRead(items);
    } catch (e) {
      if (!getCached(key)) setErr(errorMessage(e));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [familyId, peerId, markRead, scrollBottom]);

  useFocusEffect(
    useCallback(() => {
      if (familyId) {
        setOpenChatTarget({ familyId, peerId });
      }
      void loadMessages(true);
      void reload(true);
      return () => {
        setOpenChatTarget(null);
      };
    }, [familyId, peerId, setOpenChatTarget, loadMessages, reload])
  );

  useEffect(() => {
    const unsub = subscribe((evt) => {
      if (evt.type === 'profile:updated' && evt.familyId === familyId) {
        setMessages((curr) => {
          let changed = false;
          const next = curr.map((m) => {
            if (m.senderId !== evt.userId) return m;
            changed = true;
            return {
              ...m,
              senderName: evt.fullName ?? m.senderName,
              senderAvatarUrl: evt.avatarUrl ?? null,
            };
          });
          return changed ? next : curr;
        });
        return;
      }
      if (evt.type !== 'chat:message' || evt.familyId !== familyId) return;
      const msg = evt.message;
      const belongs = isGroup
        ? msg.recipientId === null
        : (msg.senderId === user?.id && msg.recipientId === peerId) ||
          (msg.senderId === peerId && msg.recipientId === user?.id);
      if (!belongs) return;

      setMessages((curr) => (curr.some((m) => m.id === msg.id) ? curr : [...curr, msg]));
      scrollBottom();
      if (msg.senderId !== user?.id) {
        void playSound('message');
        void markRead([msg]);
      }
    });
    return unsub;
  }, [subscribe, familyId, isGroup, peerId, user?.id, markRead, scrollBottom]);

  useEffect(() => {
    return () => {
      if (recTimerRef.current) clearInterval(recTimerRef.current);
    };
  }, []);

  const sendMessagePayload = async (payload: {
    kind: 'TEXT' | 'IMAGE' | 'VIDEO' | 'AUDIO' | 'DOCUMENT';
    body?: string;
    mediaKey?: string;
    mediaName?: string;
    mediaMime?: string;
    mediaSize?: number;
    durationSec?: number;
  }) => {
    if (!familyId) return;
    setSending(true);
    setErr(null);
    try {
      const res = await api.post<{ message: ChatMessage }>(`/families/${familyId}/chat/messages`, {
        recipientId: isGroup ? null : peerId,
        ...payload,
      });
      setMessages((curr) => (curr.some((m) => m.id === res.message.id) ? curr : [...curr, res.message]));
      scrollBottom();
      void refreshInbox();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setSending(false);
    }
  };

  const handleSendText = async () => {
    const clean = text.trim();
    if (!clean || sending) return;
    if (!requireFeatureOrPrompt('chatText', t('plans.lockedChat'))) return;
    setText('');
    await sendMessagePayload({ kind: 'TEXT', body: clean });
  };

  const handlePickImage = async (fromCamera: boolean) => {
    setAttachOpen(false);
    if (!familyId) return;
    if (!requireFeatureOrPrompt('chatMedia', t('plans.lockedMedia'))) return;
    const perm = fromCamera
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      setErr(t('chat.permDenied'));
      return;
    }

    const picked = fromCamera
      ? await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.72, base64: true })
      : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.72, base64: true });
    if (picked.canceled || !picked.assets?.[0]) return;

    const asset = picked.assets[0];
    setUploadLabel(t('chat.uploading', { kind: t('chat.photo') }));
    try {
      const fileName = asset.fileName ?? `photo-${Date.now()}.jpg`;
      const mimeType = inferMime(asset.uri, 'image/jpeg', fileName, asset.mimeType);
      const uploaded = await uploadChatMedia({
        familyId,
        kind: 'IMAGE',
        uri: asset.uri,
        fileName,
        mimeType,
        base64: asset.base64,
      });
      await sendMessagePayload({
        ...uploaded,
        kind: 'IMAGE',
        body: text.trim() || undefined,
      });
      if (text.trim()) setText('');
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setUploadLabel(null);
    }
  };

  const handlePickVideo = async () => {
    setAttachOpen(false);
    if (!familyId) return;
    if (!requireFeatureOrPrompt('chatMedia', t('plans.lockedMedia'))) return;
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      setErr(t('chat.permDenied'));
      return;
    }

    const picked = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['videos'],
      videoMaxDuration: 60,
    });
    if (picked.canceled || !picked.assets?.[0]) return;

    const asset = picked.assets[0];
    setUploadLabel(t('chat.uploading', { kind: t('chat.video') }));
    try {
      const fileName = asset.fileName ?? `video-${Date.now()}.mp4`;
      const mimeType = inferMime(asset.uri, 'video/mp4', fileName, asset.mimeType);
      const uploaded = await uploadChatMedia({
        familyId,
        kind: 'VIDEO',
        uri: asset.uri,
        fileName,
        mimeType,
      });
      await sendMessagePayload({
        ...uploaded,
        kind: 'VIDEO',
        body: text.trim() || undefined,
        durationSec: asset.duration ? Math.round(asset.duration / 1000) : undefined,
      });
      if (text.trim()) setText('');
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setUploadLabel(null);
    }
  };

  const handlePickAudioFile = async () => {
    setAttachOpen(false);
    if (!familyId) return;
    if (!requireFeatureOrPrompt('chatMedia', t('plans.lockedMedia'))) return;
    const picked = await DocumentPicker.getDocumentAsync({
      type: 'audio/*',
      copyToCacheDirectory: true,
    });
    if (picked.canceled || !picked.assets?.[0]) return;

    const asset = picked.assets[0];
    setUploadLabel(t('chat.uploading', { kind: t('chat.audio') }));
    try {
      const mimeType = inferMime(asset.uri, 'audio/mp4', asset.name, asset.mimeType);
      const uploaded = await uploadChatMedia({
        familyId,
        kind: 'AUDIO',
        uri: asset.uri,
        fileName: asset.name ?? `audio-${Date.now()}.m4a`,
        mimeType,
      });
      await sendMessagePayload({ ...uploaded, kind: 'AUDIO' });
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setUploadLabel(null);
    }
  };

  const handlePickDocument = async () => {
    setAttachOpen(false);
    if (!familyId) return;
    if (!requireFeatureOrPrompt('chatMedia', t('plans.lockedMedia'))) return;
    const picked = await DocumentPicker.getDocumentAsync({
      type: '*/*',
      copyToCacheDirectory: true,
    });
    if (picked.canceled || !picked.assets?.[0]) return;

    const asset = picked.assets[0];
    const mimeType = inferMime(asset.uri, 'application/octet-stream', asset.name, asset.mimeType);
    const kind: 'IMAGE' | 'VIDEO' | 'AUDIO' | 'DOCUMENT' = mimeType.startsWith('image/')
      ? 'IMAGE'
      : mimeType.startsWith('video/')
        ? 'VIDEO'
        : mimeType.startsWith('audio/')
          ? 'AUDIO'
          : 'DOCUMENT';
    setUploadLabel(t('chat.uploading', { kind: t('chat.document') }));
    try {
      const uploaded = await uploadChatMedia({
        familyId,
        kind,
        uri: asset.uri,
        fileName: asset.name ?? `document-${Date.now()}`,
        mimeType,
      });
      await sendMessagePayload({ ...uploaded, kind });
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setUploadLabel(null);
    }
  };

  const startVoiceRecording = async () => {
    setAttachOpen(false);
    if (!requireFeatureOrPrompt('chatMedia', t('plans.lockedMedia'))) return;
    const perm = await requestRecordingPermissionsAsync();
    if (!perm.granted) {
      setErr(t('chat.permDenied'));
      return;
    }
    try {
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      recorder.record();
      setRecording(true);
      setRecSeconds(0);
      if (recTimerRef.current) clearInterval(recTimerRef.current);
      recTimerRef.current = setInterval(() => {
        setRecSeconds((s) => s + 1);
      }, 1000);
    } catch (e) {
      setErr(errorMessage(e));
    }
  };

  const stopVoiceRecording = async (sendIt: boolean) => {
    if (recTimerRef.current) {
      clearInterval(recTimerRef.current);
      recTimerRef.current = null;
    }
    const elapsed = recSeconds;
    setRecording(false);
    try {
      await recorder.stop();
    } catch {
      // Ignore stop error
    }
    await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {});

    if (!sendIt || !recorder.uri || !familyId) return;
    setUploadLabel(t('chat.uploading', { kind: t('chat.voiceNote') }));
    try {
      const ext = Platform.OS === 'web' ? 'webm' : 'm4a';
      const mimeType = Platform.OS === 'web' ? 'audio/webm' : 'audio/mp4';
      const uploaded = await uploadChatMedia({
        familyId,
        kind: 'AUDIO',
        uri: recorder.uri,
        fileName: `voice-${Date.now()}.${ext}`,
        mimeType,
      });
      await sendMessagePayload({
        ...uploaded,
        kind: 'AUDIO',
        durationSec: Math.max(1, elapsed),
      });
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setUploadLabel(null);
    }
  };

  const startCall = async (callType: 'VIDEO' | 'AUDIO') => {
    if (!familyId) return;
    if (!requireFeatureOrPrompt('chatCalls', t('plans.lockedCalls'))) return;
    try {
      const res = await api.post<{ call: ChatCall }>(`/families/${familyId}/calls`, {
        calleeId: isGroup ? null : peerId,
        callType,
      });
      router.push({ pathname: '/call/[id]', params: { id: String(res.call.id) } });
    } catch (e) {
      setErr(errorMessage(e));
    }
  };

  const title = isGroup ? (family?.name ?? t('chat.everyone')) : (peerMember?.fullName ?? peerThread?.fullName ?? 'Member');
  const rolePrefix = isPeerDoctor
    ? [t('appt.doctor'), peerThread?.specialty].filter(Boolean).join(' · ') + ' · '
    : '';
  const subtitle = isGroup
    ? `${members.length} ${t('family.members').toLowerCase()}`
    : isPeerOnline
      ? `${rolePrefix}${peerPres?.onlineSince ? t('chat.onlineSince', { when: formatTime(peerPres.onlineSince) }) : t('chat.online')}`
      : peerPres?.lastSeenAt
        ? `${rolePrefix}${t('chat.lastSeen', { when: formatTime(peerPres.lastSeenAt) })} (${relativeTime(peerPres.lastSeenAt)})`
        : `${rolePrefix}${t('chat.offline')}`;
  const accessToken = getAccessToken();

  return (
    <Screen scroll={false} padded={false}>
      <KeyboardAvoidingView
        style={styles.outer}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={styles.container}>
          {/* Top Thread Header */}
          <View style={styles.topBar}>
            <Pressable
              onPress={() => {
                if (router.canGoBack()) router.back();
                else router.replace('/(tabs)/chat');
              }}
              hitSlop={10}
              style={({ pressed }) => [styles.backBtn, pressed && { opacity: 0.7 }]}
            >
              <Ionicons name="arrow-back" size={20} color={colors.text} />
            </Pressable>

            {isGroup ? (
              <View style={styles.groupBadge}>
                <Ionicons name="people" size={18} color={colors.primary} />
              </View>
            ) : (
              <Avatar name={title} uri={peerAvatarUrl} size={38} />
            )}

            <View style={{ flex: 1, minWidth: 0 }}>
              <T size="md" bold numberOfLines={1}>{title}</T>
              <View style={styles.subRow}>
                {!isGroup && (
                  <View style={[styles.dot, { backgroundColor: isPeerOnline ? colors.success : '#9CA3AF' }]} />
                )}
                <T size="xs" color={isPeerOnline ? colors.successDark : colors.textMuted} numberOfLines={1}>
                  {subtitle}
                </T>
              </View>
            </View>

            <RefreshIconButton
              refreshing={refreshing}
              onPress={() => {
                setRefreshing(true);
                void loadMessages(true);
              }}
            />
            <Pressable
              onPress={() => void startCall('AUDIO')}
              style={({ pressed }) => [styles.callIconBtn, { backgroundColor: colors.infoLight }, pressed && { opacity: 0.78 }]}
              accessibilityLabel={t('call.audioCall')}
            >
              <Ionicons name="call" size={18} color={colors.info} />
            </Pressable>
            <Pressable
              onPress={() => void startCall('VIDEO')}
              style={({ pressed }) => [styles.callIconBtn, { backgroundColor: colors.primarySoft }, pressed && { opacity: 0.78 }]}
              accessibilityLabel={t('call.videoCall')}
            >
              <Ionicons name="videocam" size={18} color={colors.primary} />
            </Pressable>
          </View>

          {err && (
            <View style={styles.errBar}>
              <T size="xs" color={colors.dangerDark} style={{ flex: 1 }}>{err}</T>
              <Pressable onPress={() => setErr(null)}>
                <Ionicons name="close" size={16} color={colors.dangerDark} />
              </Pressable>
            </View>
          )}

          {(!canUseFeature('chatText') || !canUseFeature('chatMedia') || !canUseFeature('chatCalls')) && (
            <Pressable
              onPress={() =>
                openPlansModal(
                  !canUseFeature('chatText')
                    ? t('plans.lockedChat')
                    : !canUseFeature('chatMedia')
                      ? t('plans.lockedMedia')
                      : t('plans.lockedCalls')
                )
              }
              style={[styles.errBar, { backgroundColor: colors.warningLight, borderBottomWidth: 1, borderBottomColor: '#FDE68A' }]}
            >
              <Ionicons name="lock-closed" size={16} color={colors.warningDark} />
              <T size="xs" bold color={colors.warningDark} style={{ flex: 1 }}>
                {!canUseFeature('chatText')
                  ? t('plans.lockedChat')
                  : !canUseFeature('chatMedia')
                    ? t('plans.lockedMedia')
                    : t('plans.lockedCalls')}
              </T>
              <T size="xs" bold color={colors.primaryDark}>{t('plans.upgradeBtn')} →</T>
            </Pressable>
          )}

          {/* Message List */}
          {loading && messages.length === 0 ? (
            <Loading />
          ) : (
            <ScrollView
              ref={scrollRef}
              style={{ flex: 1 }}
              contentContainerStyle={styles.msgList}
              onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: false })}
              refreshControl={
                <RefreshControl
                  refreshing={refreshing}
                  onRefresh={() => {
                    setRefreshing(true);
                    void loadMessages(true);
                  }}
                  tintColor={colors.primary}
                />
              }
            >
              {messages.length === 0 ? (
                <View style={styles.emptyWrap}>
                  <View style={styles.emptyCircle}>
                    <Ionicons name="chatbubbles-outline" size={32} color={colors.primary} />
                  </View>
                  <T size="sm" color={colors.textMuted} align="center" style={{ marginTop: spacing.md }}>
                    {t('chat.emptyThread')}
                  </T>
                </View>
              ) : (
                messages.map((m) => {
                  const mine = m.senderId === user?.id;
                  const mediaUri = resolveAuthorizedMediaUrl(m.mediaUrl, accessToken);

                  if (m.kind === 'CALL') {
                    return (
                      <View key={m.id} style={styles.systemPill}>
                        <Ionicons name="call-outline" size={14} color={colors.primaryDark} />
                        <T size="xs" semibold color={colors.primaryDark}>
                          {m.body} · {m.createdAt ? formatTime(m.createdAt) : ''}
                        </T>
                      </View>
                    );
                  }

                  const sosLoc = m.body ? extractSosLocationFromText(m.body) : null;
                  const displayBody = sosLoc ? sosLoc.cleanText : m.body;

                  return (
                    <View key={m.id} style={[styles.msgRow, mine ? styles.msgRowMine : styles.msgRowTheirs]}>
                      {!mine && <Avatar name={m.senderName} uri={m.senderAvatarUrl} size={30} />}
                      <View style={[styles.bubble, mine ? styles.bubbleMine : styles.bubbleTheirs]}>
                        {!mine && (
                          <T size="xs" bold color={colors.primaryDark} style={{ marginBottom: 3 }}>
                            {m.senderName}
                          </T>
                        )}

                        {m.kind === 'IMAGE' && mediaUri && (
                          <ChatImageBubble uri={mediaUri} onPress={() => setLightboxUri(mediaUri)} />
                        )}

                        {m.kind === 'VIDEO' && mediaUri && (
                          <ChatVideoBubble uri={mediaUri} />
                        )}

                        {m.kind === 'AUDIO' && mediaUri && (
                          <ChatAudioBubble
                            uri={mediaUri}
                            mine={mine}
                            durationSec={m.durationSec}
                            label={m.mediaName ?? t('chat.voiceNote')}
                          />
                        )}

                        {m.kind === 'DOCUMENT' && mediaUri && (
                          <ChatDocumentBubble
                            uri={mediaUri}
                            mine={mine}
                            fileName={m.mediaName}
                            mimeType={m.mediaMime}
                            sizeBytes={m.mediaSize}
                          />
                        )}

                        {displayBody ? (
                          <T
                            size="sm"
                            color={mine ? '#FFFFFF' : colors.text}
                            style={{ marginTop: m.kind !== 'TEXT' ? spacing.xs : 0 }}
                          >
                            {displayBody}
                          </T>
                        ) : null}

                        {sosLoc ? (
                          <ChatLocationMapBubble
                            latitude={sosLoc.latitude}
                            longitude={sosLoc.longitude}
                            address={sosLoc.address}
                            mapsUrl={sosLoc.mapsUrl}
                            mine={mine}
                          />
                        ) : null}

                        <T
                          size="xs"
                          color={mine ? 'rgba(255,255,255,0.75)' : colors.textMuted}
                          style={{ marginTop: 4, alignSelf: 'flex-end', fontSize: 10 }}
                        >
                          {m.createdAt ? formatTime(m.createdAt) : ''}
                        </T>
                      </View>
                    </View>
                  );
                })
              )}
            </ScrollView>
          )}

          {uploadLabel && (
            <View style={styles.uploadBanner}>
              <ActivityIndicator size="small" color={colors.primary} />
              <T size="xs" semibold color={colors.primaryDark}>{uploadLabel}</T>
            </View>
          )}

          {/* Expandable Media Attachments Tray */}
          {attachOpen && (
            <View style={styles.attachTray}>
              <AttachTile icon="image" label={t('chat.photo')} color={colors.primary} bg={colors.primaryLight} onPress={() => void handlePickImage(false)} />
              <AttachTile icon="camera" label={t('chat.camera')} color={colors.info} bg={colors.infoLight} onPress={() => void handlePickImage(true)} />
              <AttachTile icon="videocam" label={t('chat.video')} color={colors.danger} bg={colors.dangerLight} onPress={() => void handlePickVideo()} />
              <AttachTile icon="musical-notes" label={t('chat.audio')} color={colors.success} bg={colors.successLight} onPress={() => void handlePickAudioFile()} />
              <AttachTile icon="document-text" label={t('chat.document')} color={colors.warning} bg={colors.warningLight} onPress={() => void handlePickDocument()} />
            </View>
          )}

          {/* Bottom Composer */}
          <View style={[styles.composer, { paddingBottom: Math.max(insets.bottom, spacing.sm) }]}>
            {recording ? (
              <View style={styles.recordingBar}>
                <View style={styles.recDot} />
                <T size="sm" bold color={colors.dangerDark} style={{ flex: 1 }}>
                  {t('chat.recording', { sec: recSeconds })}
                </T>
                <Pressable onPress={() => void stopVoiceRecording(false)} style={styles.recCancel}>
                  <Ionicons name="trash-outline" size={18} color={colors.danger} />
                </Pressable>
                <Pressable onPress={() => void stopVoiceRecording(true)} style={styles.sendBtn}>
                  <Ionicons name="send" size={16} color="#FFFFFF" />
                </Pressable>
              </View>
            ) : (
              <>
                <Pressable
                  onPress={() => {
                    if (!attachOpen && !requireFeatureOrPrompt('chatMedia', t('plans.lockedMedia'))) return;
                    setAttachOpen((v) => !v);
                  }}
                  style={({ pressed }) => [styles.plusBtn, attachOpen && styles.plusBtnActive, pressed && { opacity: 0.78 }]}
                >
                  <Ionicons name={attachOpen ? 'close' : 'add'} size={22} color={attachOpen ? '#FFFFFF' : colors.primary} />
                </Pressable>

                <TextInput
                  value={text}
                  onChangeText={setText}
                  placeholder={t('chat.typePlaceholder', { name: title })}
                  placeholderTextColor={colors.textMuted}
                  style={styles.input}
                  multiline
                  maxLength={2000}
                  onSubmitEditing={() => void handleSendText()}
                />

                {text.trim() ? (
                  <Pressable
                    onPress={() => void handleSendText()}
                    disabled={sending}
                    style={({ pressed }) => [styles.sendBtn, pressed && { opacity: 0.84 }]}
                  >
                    {sending ? (
                      <ActivityIndicator size="small" color="#FFFFFF" />
                    ) : (
                      <Ionicons name="send" size={17} color="#FFFFFF" />
                    )}
                  </Pressable>
                ) : (
                  <Pressable
                    onPress={() => void startVoiceRecording()}
                    style={({ pressed }) => [styles.micBtn, pressed && { opacity: 0.8 }]}
                    accessibilityLabel={t('chat.holdOrTapMic')}
                  >
                    <Ionicons name="mic" size={20} color={colors.primary} />
                  </Pressable>
                )}
              </>
            )}
          </View>
        </View>
      </KeyboardAvoidingView>

      {/* Fullscreen Image Lightbox */}
      <Modal visible={Boolean(lightboxUri)} transparent animationType="fade" onRequestClose={() => setLightboxUri(null)}>
        <Pressable style={styles.lightbox} onPress={() => setLightboxUri(null)}>
          {lightboxUri && <ExpoImage source={{ uri: lightboxUri }} style={styles.lightboxImg} contentFit="contain" />}
          <Pressable onPress={() => setLightboxUri(null)} style={styles.lightboxClose}>
            <Ionicons name="close" size={22} color="#FFFFFF" />
          </Pressable>
        </Pressable>
      </Modal>
    </Screen>
  );
}

function AttachTile({
  icon,
  label,
  color,
  bg,
  onPress,
}: {
  icon: React.ComponentProps<typeof Ionicons>['name'];
  label: string;
  color: string;
  bg: string;
  onPress: () => void;
}) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.attachTile, pressed && { opacity: 0.8 }]}>
      <View style={[styles.attachIcon, { backgroundColor: bg }]}>
        <Ionicons name={icon} size={20} color={color} />
      </View>
      <T size="xs" semibold>{label}</T>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  outer: { flex: 1 },
  container: {
    flex: 1,
    width: '100%',
    maxWidth: CONTENT_MAX_WIDTH,
    alignSelf: 'center',
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: colors.card,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    ...shadow,
  },
  backBtn: {
    width: 36,
    height: 36,
    borderRadius: 11,
    backgroundColor: colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  groupBadge: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: colors.primaryLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  subRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  callIconBtn: {
    width: 36,
    height: 36,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  errBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: colors.dangerLight,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderBottomWidth: 1,
    borderBottomColor: '#FECACA',
  },
  msgList: {
    padding: spacing.md,
    paddingBottom: spacing.lg,
    gap: spacing.sm,
  },
  emptyWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 64,
    paddingHorizontal: spacing.xl,
  },
  emptyCircle: {
    width: 68,
    height: 68,
    borderRadius: 24,
    backgroundColor: colors.primaryLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  systemPill: {
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 5,
    marginVertical: 4,
  },
  msgRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: spacing.xs,
  },
  msgRowMine: {
    justifyContent: 'flex-end',
  },
  msgRowTheirs: {
    justifyContent: 'flex-start',
  },
  bubble: {
    maxWidth: '78%',
    borderRadius: 18,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  bubbleMine: {
    backgroundColor: colors.primary,
    borderBottomRightRadius: 4,
  },
  bubbleTheirs: {
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderBottomLeftRadius: 4,
  },
  uploadBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: colors.primarySoft,
    paddingHorizontal: spacing.md,
    paddingVertical: 7,
    borderTopWidth: 1,
    borderTopColor: colors.primaryBorder,
  },
  attachTray: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    backgroundColor: colors.card,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.sm,
  },
  attachTile: {
    alignItems: 'center',
    gap: 5,
  },
  attachIcon: {
    width: 46,
    height: 46,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: spacing.xs,
    backgroundColor: colors.card,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingHorizontal: spacing.sm,
    paddingTop: spacing.sm,
  },
  plusBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  plusBtnActive: {
    backgroundColor: colors.primary,
  },
  input: {
    flex: 1,
    minHeight: 40,
    maxHeight: 110,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 9,
    fontSize: 15,
    color: colors.text,
  },
  sendBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  micBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.primaryLight,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  recordingBar: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: colors.dangerLight,
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
  recDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: colors.danger,
  },
  recCancel: {
    padding: 8,
  },
  lightbox: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.92)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  lightboxImg: {
    width: '92%',
    height: '80%',
  },
  lightboxClose: {
    position: 'absolute',
    top: 44,
    right: 20,
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(255,255,255,0.2)',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
