import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { router, useFocusEffect } from 'expo-router';
import React, { useCallback, useState } from 'react';
import { Pressable, RefreshControl, StyleSheet, View } from 'react-native';

import { Avatar, Badge, Card, EmptyState, Loading, RefreshIconButton, Screen, SectionTitle, T } from '../../components/ui';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useBilling } from '../../lib/billing';
import { useFamily } from '../../lib/family';
import { formatTime, relativeTime } from '../../lib/format';
import { useLang } from '../../lib/lang';
import { useRealtime } from '../../lib/realtime';
import { colors, radius, shadow, shadowPrimary, spacing } from '../../lib/theme';
import type { ChatCall, ChatMessage, ChatThread } from '../../lib/types';

function previewText(msg: ChatMessage | null, t: (k: string) => string, selfId?: number): string {
  if (!msg) return t('chat.emptyThread');
  const who = msg.senderId === selfId ? 'You: ' : msg.recipientId ? '' : `${msg.senderName.split(' ')[0]}: `;
  if (msg.kind === 'IMAGE') return `${who}${t('chat.photoClip')}`;
  if (msg.kind === 'VIDEO') return `${who}${t('chat.videoClip')}`;
  if (msg.kind === 'AUDIO') return `${who}${t('chat.voiceNote')}`;
  if (msg.kind === 'DOCUMENT') return `${who}${msg.mediaName ?? t('chat.docClip')}`;
  return `${who}${msg.body ?? ''}`;
}

export default function ChatInboxScreen() {
  const { user } = useAuth();
  const { family, familyId, members, loading: familyLoading, reload } = useFamily();
  const { t } = useLang();
  const { connected, onlineUserIds, presenceMap, inbox, refreshInbox } = useRealtime();
  const { canUseFeature, openPlansModal, requireFeatureOrPrompt } = useBilling();
  const [refreshing, setRefreshing] = useState(false);
  const [callBusy, setCallBusy] = useState(false);

  useFocusEffect(
    useCallback(() => {
      void refreshInbox();
      void reload(true);
    }, [refreshInbox, reload])
  );

  const onRefresh = async () => {
    setRefreshing(true);
    await Promise.all([refreshInbox(), reload(true)]);
    setRefreshing(false);
  };

  const startCall = async (calleeId: number | null, callType: 'VIDEO' | 'AUDIO') => {
    if (!familyId || callBusy) return;
    if (!requireFeatureOrPrompt('chatCalls', t('plans.lockedCalls'))) return;
    setCallBusy(true);
    try {
      const res = await api.post<{ call: ChatCall }>(`/families/${familyId}/calls`, {
        calleeId,
        callType,
      });
      router.push({ pathname: '/call/[id]', params: { id: String(res.call.id) } });
    } catch {
      // Keep UI safe
    } finally {
      setCallBusy(false);
    }
  };

  if (familyLoading && !familyId) {
    return (
      <Screen>
        <Loading />
      </Screen>
    );
  }
  if (!familyId) {
    return (
      <Screen>
        <EmptyState icon="chatbubbles-outline" title={t('home.noFamily')} />
      </Screen>
    );
  }

  if (!inbox) {
    return (
      <Screen>
        <Loading />
      </Screen>
    );
  }

  const groupMsg = inbox.group.lastMessage;
  const fallbackThreads: ChatThread[] = members
    .filter((m) => m.userId !== user?.id && m.status === 'ACTIVE')
    .map((m) => ({
      peerId: m.userId,
      fullName: m.fullName,
      role: m.role,
      isDoctor: false,
      phone: m.phone,
      avatarUrl: m.avatarUrl,
      online: onlineUserIds.includes(m.userId),
      onlineSince: presenceMap[m.userId]?.onlineSince ?? null,
      lastSeenAt: presenceMap[m.userId]?.lastSeenAt ?? null,
      lastMessage: null,
      unreadCount: 0,
    }));
  const allThreads = inbox.threads.length > 0 ? inbox.threads : fallbackThreads;
  const doctorThreads = allThreads.filter((th) => th.isDoctor || th.role === 'DOCTOR');
  const threads = allThreads.filter((th) => !th.isDoctor && th.role !== 'DOCTOR');

  const renderThreadCard = (item: (typeof allThreads)[number]) => {
    const memberMatch = members.find((m) => m.userId === item.peerId);
    const avatarUri = item.avatarUrl ?? memberMatch?.avatarUrl;
    const pres = presenceMap[item.peerId];
    const isOnline = pres?.online ?? item.online ?? onlineUserIds.includes(item.peerId);
    const onlineSince = pres?.onlineSince ?? item.onlineSince;
    const lastSeenAt = pres?.lastSeenAt ?? item.lastSeenAt;
    const isDoc = Boolean(item.isDoctor || item.role === 'DOCTOR');
    const presenceLabel = isOnline
      ? (onlineSince ? t('chat.onlineSince', { when: formatTime(onlineSince) }) : t('chat.online'))
      : (lastSeenAt ? `${t('chat.lastSeen', { when: formatTime(lastSeenAt) })} (${relativeTime(lastSeenAt)})` : t('chat.offline'));
    const roleSub = isDoc ? [t('appt.doctor'), item.specialty, presenceLabel].filter(Boolean).join(' · ') : presenceLabel;
    return (
      <Card
        key={`${isDoc ? 'doc' : 'mem'}-${item.peerId}`}
        accent={item.unreadCount > 0 ? colors.primary : isDoc ? '#0F766E' : undefined}
        onPress={() => router.push({ pathname: '/chat/[id]', params: { id: String(item.peerId) } })}
      >
        <View style={styles.threadRow}>
          <View style={styles.avatarWrap}>
            <Avatar name={item.fullName} uri={avatarUri} size={46} />
            <View style={[styles.presenceDot, { backgroundColor: isOnline ? colors.success : '#9CA3AF' }]} />
          </View>

          <View style={{ flex: 1, minWidth: 0 }}>
            <View style={styles.rowBetween}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1, minWidth: 0 }}>
                <T bold size="md" numberOfLines={1} style={{ flexShrink: 1 }}>
                  {item.fullName}
                </T>
                {isDoc && <Badge label={t('appt.doctor')} tone="info" />}
              </View>
              {item.lastMessage?.createdAt && (
                <T size="xs" color={colors.textMuted}>
                  {formatTime(item.lastMessage.createdAt)}
                </T>
              )}
            </View>
            <T size="xs" color={isOnline ? colors.successDark : colors.textMuted} numberOfLines={1} style={{ marginTop: 1 }}>
              {roleSub}
            </T>
            <View style={[styles.rowBetween, { marginTop: 3 }]}>
              <T size="xs" color={item.unreadCount > 0 ? colors.text : colors.textMuted} bold={item.unreadCount > 0} numberOfLines={1} style={{ flex: 1 }}>
                {previewText(item.lastMessage, t, user?.id)}
              </T>
              {item.unreadCount > 0 && (
                <View style={styles.unreadBadge}>
                  <T size="xs" bold color="#FFFFFF">{item.unreadCount}</T>
                </View>
              )}
            </View>
          </View>

          <View style={styles.quickCallCol}>
            <Pressable
              onPress={(e) => {
                e.stopPropagation();
                void startCall(item.peerId, 'AUDIO');
              }}
              style={({ pressed }) => [styles.miniCallBtn, pressed && { opacity: 0.75 }]}
            >
              <Ionicons name="call" size={16} color={colors.info} />
            </Pressable>
            <Pressable
              onPress={(e) => {
                e.stopPropagation();
                void startCall(item.peerId, 'VIDEO');
              }}
              style={({ pressed }) => [styles.miniCallBtn, { backgroundColor: colors.primarySoft }, pressed && { opacity: 0.75 }]}
            >
              <Ionicons name="videocam" size={16} color={colors.primary} />
            </Pressable>
          </View>
        </View>
      </Card>
    );
  };

  return (
    <Screen refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />}>
      {/* Header */}
      <View style={styles.header}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <T size="xxl" bold>{t('chat.title')}</T>
          <View style={styles.statusRow}>
            <View style={[styles.liveDot, { backgroundColor: connected ? colors.success : colors.warning }]} />
            <T size="xs" color={colors.textMuted} numberOfLines={1}>
              {connected ? t('chat.liveConnected') : t('home.syncedNow')} · {onlineUserIds.length} {t('chat.online').toLowerCase()}
            </T>
          </View>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <RefreshIconButton refreshing={refreshing} onPress={() => void onRefresh()} />
          {inbox.totalUnread > 0 && (
            <Badge label={t('home.unreadMsgs', { n: inbox.totalUnread })} tone="danger" />
          )}
        </View>
      </View>

      {(!canUseFeature('chatText') || !canUseFeature('chatMedia') || !canUseFeature('chatCalls')) && (
        <Card
          accent={colors.warning}
          onPress={() =>
            openPlansModal(
              !canUseFeature('chatText')
                ? t('plans.lockedChat')
                : !canUseFeature('chatMedia')
                  ? t('plans.lockedMedia')
                  : t('plans.lockedCalls')
            )
          }
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
            <View style={[styles.iconBox, { backgroundColor: colors.warningLight }]}>
              <Ionicons name="lock-closed" size={20} color={colors.warningDark} />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <T bold size="sm" color={colors.warningDark} numberOfLines={2}>
                {!canUseFeature('chatText')
                  ? t('plans.lockedChat')
                  : !canUseFeature('chatMedia')
                    ? t('plans.lockedMedia')
                    : t('plans.lockedCalls')}
              </T>
            </View>
            <Badge label={t('plans.upgradeBtn')} tone="warning" />
          </View>
        </Card>
      )}

      {/* Active Calls Banner */}
      {(inbox.activeCalls ?? []).map((c) => (
        <Card key={c.id} accent={colors.success} onPress={() => router.push({ pathname: '/call/[id]', params: { id: String(c.id) } })}>
          <View style={styles.rowBetween}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flex: 1, minWidth: 0 }}>
              <View style={[styles.iconBox, { backgroundColor: colors.successLight }]}>
                <Ionicons name={c.callType === 'VIDEO' ? 'videocam' : 'call'} size={20} color={colors.success} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <T bold numberOfLines={1}>{c.callerName} · {c.callType === 'VIDEO' ? t('call.videoCall') : t('call.audioCall')}</T>
                <T size="xs" color={colors.success}>{c.status}</T>
              </View>
            </View>
            <Badge label={t('call.accept')} tone="success" />
          </View>
        </Card>
      ))}

      {/* Family Group Chat ("Everyone in Family") */}
      <Pressable
        onPress={() => router.push({ pathname: '/chat/[id]', params: { id: 'group' } })}
        style={({ pressed }) => [styles.groupWrap, pressed && { opacity: 0.92 }]}
      >
        <LinearGradient colors={['#4C1D95', '#6D28D9', '#7C3AED']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.groupGrad}>
          <View style={styles.groupTop}>
            <View style={styles.groupIconBox}>
              <Ionicons name="people" size={22} color="#FFFFFF" />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <View style={styles.rowBetween}>
                <T size="md" bold color="#FFFFFF" numberOfLines={1} style={{ flex: 1 }}>
                  {family?.name ?? t('chat.everyone')}
                </T>
                {inbox.group.unreadCount > 0 && (
                  <View style={styles.groupUnreadPill}>
                    <T size="xs" bold color="#FFFFFF">{inbox.group.unreadCount}</T>
                  </View>
                )}
              </View>
              <T size="xs" color="rgba(255,255,255,0.85)" numberOfLines={1} style={{ marginTop: 2 }}>
                {previewText(groupMsg, t, user?.id)}
              </T>
              {groupMsg?.createdAt && (
                <T size="xs" color="rgba(255,255,255,0.68)" style={{ marginTop: 2 }}>
                  {formatTime(groupMsg.createdAt)} · {relativeTime(groupMsg.createdAt)}
                </T>
              )}
            </View>
          </View>
          <View style={styles.groupCallBar}>
            <Pressable
              onPress={(e) => {
                e.stopPropagation();
                void startCall(null, 'AUDIO');
              }}
              style={({ pressed }) => [styles.groupCallBtn, pressed && { opacity: 0.8 }]}
            >
              <Ionicons name="call" size={15} color="#FFFFFF" />
              <T size="xs" bold color="#FFFFFF">{t('call.audioCall')}</T>
            </Pressable>
            <Pressable
              onPress={(e) => {
                e.stopPropagation();
                void startCall(null, 'VIDEO');
              }}
              style={({ pressed }) => [styles.groupCallBtn, pressed && { opacity: 0.8 }]}
            >
              <Ionicons name="videocam" size={15} color="#FFFFFF" />
              <T size="xs" bold color="#FFFFFF">{t('call.videoCall')}</T>
            </Pressable>
          </View>
        </LinearGradient>
      </Pressable>

      {/* Linked Doctors Chat Box */}
      {doctorThreads.length > 0 && (
        <>
          <SectionTitle title={t('chat.doctorsTitle')} />
          {doctorThreads.map(renderThreadCard)}
        </>
      )}

      {/* Direct Family Member Inbox */}
      <SectionTitle title={t('chat.directTitle')} />
      {threads.length === 0 ? (
        <EmptyState icon="people-outline" title={t('family.empty')} />
      ) : (
        threads.map(renderThreadCard)
      )}
      <View style={{ height: spacing.xl }} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    marginBottom: spacing.md,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 2,
  },
  liveDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  rowBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.xs,
  },
  iconBox: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  groupWrap: {
    borderRadius: radius,
    overflow: 'hidden',
    marginBottom: spacing.sm,
    ...shadowPrimary,
  },
  groupGrad: {
    padding: spacing.lg,
  },
  groupTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  groupIconBox: {
    width: 46,
    height: 46,
    borderRadius: 15,
    backgroundColor: 'rgba(255,255,255,0.2)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.32)',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  groupUnreadPill: {
    backgroundColor: colors.danger,
    minWidth: 22,
    height: 22,
    borderRadius: 11,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  groupCallBar: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  groupCallBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: 'rgba(255,255,255,0.18)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.26)',
    borderRadius: 12,
    paddingVertical: 8,
  },
  threadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  avatarWrap: {
    position: 'relative',
  },
  presenceDot: {
    position: 'absolute',
    right: -1,
    bottom: -1,
    width: 13,
    height: 13,
    borderRadius: 7,
    borderWidth: 2,
    borderColor: colors.card,
  },
  unreadBadge: {
    backgroundColor: colors.primary,
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  quickCallCol: {
    flexDirection: 'row',
    gap: 6,
    flexShrink: 0,
  },
  miniCallBtn: {
    width: 34,
    height: 34,
    borderRadius: 11,
    backgroundColor: colors.infoLight,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.border,
    ...shadow,
  },
});
