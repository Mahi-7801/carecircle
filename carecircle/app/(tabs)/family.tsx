import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { LinearGradient } from 'expo-linear-gradient';
import { router, useFocusEffect } from 'expo-router';
import React, { useCallback, useState } from 'react';
import { Pressable, RefreshControl, Share, StyleSheet, View } from 'react-native';

import {
  ActionRow,
  ActionTile,
  Avatar,
  Badge,
  Banner,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorView,
  Input,
  Loading,
  ModalSheet,
  RefreshIconButton,
  Screen,
  SectionTitle,
  Select,
  T,
} from '../../components/ui';
import { api, errorMessage, isApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useBilling } from '../../lib/billing';
import { useFamily } from '../../lib/family';
import { formatDateTime } from '../../lib/format';
import { useLang } from '../../lib/lang';
import { colors, radius, shadowPrimary, spacing } from '../../lib/theme';
import type { FamilyMember, Invite, MemberRole } from '../../lib/types';

function extractInviteToken(raw: string): string {
  const value = raw.trim();
  if (!value) return '';
  // Accept deep links like carecircle://invite/<token> and generic .../invite/<token>
  const inviteMatch = value.match(/(?:^|\/)invite\/([^/?#\s]+)/i);
  if (inviteMatch?.[1]) return inviteMatch[1].trim();
  // Accept plain tokens pasted with surrounding text/whitespace
  return value;
}

export default function FamilyScreen() {
  const { family, familyId, families, members, loading: famLoading, error: famError, reload, selectFamily, createFamily } = useFamily();
  const { user } = useAuth();
  const { entitlement, openPlansModal } = useBilling();
  const { t } = useLang();
  const [refreshing, setRefreshing] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [joinOpen, setJoinOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [inviteRole, setInviteRole] = useState<MemberRole>('MEMBER');
  const [invite, setInvite] = useState<Invite | null>(null);
  const [token, setToken] = useState('');
  const [familyName, setFamilyName] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<FamilyMember | null>(null);

  const memberLimitReached =
    entitlement?.maxMembers != null && members.length >= entitlement.maxMembers;

  const openInviteFlow = () => {
    if (!familyId) return;
    if (memberLimitReached && entitlement?.maxMembers != null) {
      openPlansModal(t('plans.memberLimitReached', { n: entitlement.maxMembers }));
      return;
    }
    setErr(null);
    setInvite(null);
    setInviteOpen(true);
  };

  const load = useCallback(async () => {
    setRefreshing(true);
    await reload();
    setRefreshing(false);
  }, [reload]);

  useFocusEffect(useCallback(() => { void reload(true); }, [reload]));

  const doInvite = async () => {
    if (!familyId) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await api.post<Invite>(`/families/${familyId}/invites`, { role: inviteRole });
      setInvite(res);
    } catch (e) {
      if (isApiError(e) && e.status === 402) {
        setInviteOpen(false);
        openPlansModal(errorMessage(e));
      } else {
        setErr(errorMessage(e));
      }
    } finally {
      setBusy(false);
    }
  };

  const doJoin = async () => {
    const inviteToken = extractInviteToken(token);
    if (!inviteToken) return;
    setBusy(true);
    setErr(null);
    try {
      const joined = await api.post<{ id: number }>('/families/invites/join', { token: inviteToken });
      await reload();
      if (joined?.id) await selectFamily(joined.id);
      setJoinOpen(false);
      setToken('');
      setToast(t('family.joined'));
    } catch (e) {
      if (isApiError(e) && e.status === 402) {
        setJoinOpen(false);
        openPlansModal(errorMessage(e));
      } else {
        setErr(errorMessage(e));
      }
    } finally {
      setBusy(false);
    }
  };

  const doCreate = async () => {
    if (!familyName.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      await createFamily(familyName.trim());
      setCreateOpen(false);
      setFamilyName('');
      setToast(t('common.saved'));
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const doRemove = async () => {
    if (!familyId || !removeTarget) return;
    setBusy(true);
    setErr(null);
    try {
      await api.del(`/families/${familyId}/members/${removeTarget.id}`);
      await reload();
      setRemoveTarget(null);
      setToast(t('family.removed'));
    } catch (e) {
      setErr(errorMessage(e));
      setRemoveTarget(null);
    } finally {
      setBusy(false);
    }
  };

  const copyToken = async () => {
    if (!invite) return;
    const value = invite.url ?? invite.token;
    await Clipboard.setStringAsync(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const shareInvite = async () => {
    if (!invite) return;
    const link = invite.url ?? `carecircle://invite/${invite.token}`;
    const message = `Join my CareCircle family. Use this invite link: ${link}\n\nInvite token: ${invite.token}`;
    try {
      await Share.share({ message, title: t('family.inviteTitle') });
    } catch {
      await copyToken();
    }
  };

  const isAdmin = members.find((m) => m.userId === user?.id)?.role === 'ADMIN';

  return (
    <Screen refreshControl={<RefreshControl refreshing={refreshing} onRefresh={load} tintColor={colors.primary} />}>
      {/* Page Title */}
      <View style={styles.headerRow}>
        <View style={{ flex: 1 }}>
          <T size="xxl" bold>{t('family.title')}</T>
          <T size="sm" color={colors.textMuted}>{t('family.familyInfo')}</T>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <RefreshIconButton refreshing={refreshing} onPress={() => void load()} />
          <Button
            title={t('family.createFamily')}
            size="sm"
            variant="outline"
            icon="add-circle-outline"
            onPress={() => { setErr(null); setCreateOpen(true); }}
          />
        </View>
      </View>

      {toast && <Banner message={toast} tone="success" onDismiss={() => setToast(null)} />}
      {err && <Banner message={err} tone="danger" onDismiss={() => setErr(null)} />}

      {/* Hero Family Card */}
      <LinearGradient colors={['#4C1D95', '#6D28D9', '#8B5CF6']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.heroCard}>
        <View pointerEvents="none" style={styles.heroOrb} />
        <View style={styles.heroTop}>
          <View style={styles.heroIcon}>
            <Ionicons name="people" size={28} color={colors.white} />
          </View>
          <View style={{ flex: 1 }}>
            <T size="xs" color="rgba(255,255,255,0.8)" semibold>
              {t('family.familyInfo').toUpperCase()}
            </T>
            <T size="xl" bold color={colors.white} numberOfLines={1}>
              {family?.name ?? t('home.noFamily')}
            </T>
          </View>
          <View style={styles.countPill}>
            <Ionicons name="person" size={14} color={colors.white} />
            <T size="xs" bold color={colors.white}>
              {members.length}{entitlement?.maxMembers != null ? `/${entitlement.maxMembers}` : ''}
            </T>
          </View>
        </View>

        <T size="sm" color="rgba(255,255,255,0.88)" style={{ marginTop: spacing.sm }}>
          {members.length} {t('common.member')}{members.length === 1 ? '' : 's'}
          {entitlement?.maxMembers != null
            ? ` · ${t('plans.maxMembersTag', { n: entitlement.maxMembers })}`
            : ` · ${t('plans.unlimitedMembers')}`}
          {families.length > 1 ? ` · ${families.length} circles` : ''}
        </T>

        {families.length > 1 && (
          <View style={styles.switcherWrap}>
            {families.map((f) => {
              const active = f.id === familyId;
              return (
                <Pressable
                  key={f.id}
                  onPress={() => selectFamily(f.id)}
                  style={[styles.switchPill, active ? styles.switchPillActive : styles.switchPillIdle]}
                >
                  <T size="xs" bold color={active ? colors.primaryDark : colors.white}>
                    {f.name}
                  </T>
                </Pressable>
              );
            })}
          </View>
        )}
      </LinearGradient>

      {memberLimitReached && entitlement?.maxMembers != null && (
        <Card
          accent={colors.warning}
          onPress={() => openPlansModal(t('plans.memberLimitReached', { n: entitlement.maxMembers ?? 4 }))}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
            <Ionicons name="lock-closed" size={20} color={colors.warningDark} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <T bold size="sm" color={colors.warningDark}>
                {t('plans.memberLimitReached', { n: entitlement.maxMembers })}
              </T>
            </View>
            <Badge label={t('plans.upgradeBtn')} tone="warning" />
          </View>
        </Card>
      )}

      {/* Quick Actions */}
      <SectionTitle title={t('home.quickActions')} />
      <ActionRow>
        <ActionTile
          icon="person-add"
          label={t('family.invite')}
          subtitle={
            memberLimitReached && entitlement?.maxMembers != null
              ? t('plans.maxMembersTag', { n: entitlement.maxMembers })
              : t('family.members')
          }
          tone={memberLimitReached ? colors.warningDark : colors.primary}
          bg={memberLimitReached ? colors.warningLight : colors.primaryLight}
          onPress={openInviteFlow}
        />
        <ActionTile
          icon="key"
          label={t('family.joinBtn')}
          subtitle={t('family.joinToken')}
          tone={colors.info}
          bg={colors.infoLight}
          onPress={() => { setErr(null); setJoinOpen(true); }}
        />
      </ActionRow>
      <ActionRow>
        <ActionTile
          icon="add-circle"
          label={t('family.createFamily')}
          subtitle={t('family.familyName')}
          tone={colors.success}
          bg={colors.successLight}
          onPress={() => { setErr(null); setCreateOpen(true); }}
        />
        <ActionTile
          icon="calendar"
          label={t('home.sc.roster')}
          subtitle={t('roster.thisWeek')}
          tone={colors.warning}
          bg={colors.warningLight}
          onPress={() => router.push('/roster')}
        />
      </ActionRow>

      {/* Members List */}
      <SectionTitle title={`${t('family.members')} (${members.length})`} />
      {famLoading && members.length === 0 ? (
        <Loading />
      ) : famError ? (
        <ErrorView error={famError} retry={() => reload()} />
      ) : members.length === 0 ? (
        <EmptyState
          icon="people-outline"
          title={t('family.empty')}
          subtitle={t('family.inviteHint')}
          action={familyId ? { label: t('family.invite'), onPress: openInviteFlow } : undefined}
        />
      ) : (
        members.map((m) => {
          const roleTone = m.role === 'ADMIN' ? 'primary' : m.role === 'SENIOR' ? 'warning' : m.role === 'CAREGIVER' ? 'success' : 'info';
          return (
            <Card
              key={m.id}
              onPress={() => router.push({ pathname: '/family/member/[id]', params: { id: String(m.id) } })}
            >
              <View style={styles.memberRow}>
                <Avatar name={m.fullName ?? '?'} uri={m.avatarUrl} size={50} />
                <View style={styles.memberInfo}>
                  <View style={styles.memberNameRow}>
                    <T bold size="md" numberOfLines={1} style={{ flexShrink: 1 }}>
                      {m.fullName}
                    </T>
                    {m.userId === user?.id && <Badge label="You" tone="neutral" />}
                  </View>
                  <T size="sm" color={colors.textMuted} numberOfLines={1} style={{ marginTop: 2 }}>
                    {m.email ?? m.phone ?? t('family.noPhone')}
                  </T>
                  <View style={styles.memberBadges}>
                    <Badge label={t(`family.role.${m.role}` as never)} tone={roleTone} />
                  </View>
                </View>
                <Ionicons name="chevron-forward" size={20} color={colors.textMuted} />
              </View>

              {isAdmin && m.userId !== user?.id && (
                <View style={styles.memberFooter}>
                  <Pressable
                    onPress={() => setRemoveTarget(m)}
                    style={({ pressed }) => [styles.removePill, pressed && { opacity: 0.7 }]}
                  >
                    <Ionicons name="trash-outline" size={15} color={colors.danger} />
                    <T size="xs" bold color={colors.danger}>{t('family.remove')}</T>
                  </Pressable>
                </View>
              )}
            </Card>
          );
        })
      )}
      <View style={{ height: spacing.xl }} />

      {/* Invite modal */}
      <ModalSheet
        visible={inviteOpen}
        onClose={() => setInviteOpen(false)}
        title={invite ? t('family.inviteTitle') : t('family.invite')}
      >
        {invite ? (
          <>
            <T size="sm" color={colors.textMuted}>{t('family.inviteHint')}</T>
            <View style={styles.inviteBox}>
              <T size="sm" color={colors.primaryDark} bold selectable>
                {invite.url ?? invite.token}
              </T>
              <T size="xs" color={colors.textMuted} style={{ marginTop: spacing.sm }}>
                {t('family.inviteExpires', { when: invite.expiresAt ? formatDateTime(invite.expiresAt) : '-' })}
              </T>
            </View>
            <View style={styles.modalBtnRow}>
              <Button title={copied ? t('common.copied') : t('common.copy')} icon={copied ? 'checkmark' : 'copy-outline'} onPress={copyToken} style={{ flex: 1 }} />
              <Button title={t('common.share')} variant="secondary" icon="share-outline" onPress={shareInvite} style={{ flex: 1 }} />
            </View>
          </>
        ) : (
          <>
            <Select
              label={t('common.role')}
              value={inviteRole}
              onChange={setInviteRole}
              options={[
                { value: 'MEMBER', label: t('family.role.MEMBER') },
                { value: 'CAREGIVER', label: t('family.role.CAREGIVER') },
                { value: 'SENIOR', label: t('family.role.SENIOR') },
                { value: 'ADMIN', label: t('family.role.ADMIN') },
              ]}
            />
            {err && <Banner message={err} tone="danger" />}
            <Button title={t('family.invite')} icon="person-add" onPress={doInvite} loading={busy} full />
          </>
        )}
        <Button title={t('common.close')} variant="ghost" onPress={() => setInviteOpen(false)} full style={{ marginTop: spacing.sm }} />
      </ModalSheet>

      {/* Join modal */}
      <ModalSheet visible={joinOpen} onClose={() => setJoinOpen(false)} title={t('family.joinTitle')}>
        <Input
          label={t('family.joinToken')}
          value={token}
          onChangeText={setToken}
          placeholder="Paste invite token or link..."
          icon="key-outline"
          multiline
        />
        {err && <Banner message={err} tone="danger" />}
        <Button title={t('family.joinBtn')} icon="log-in" onPress={doJoin} loading={busy} full />
        <Button title={t('common.cancel')} variant="ghost" onPress={() => setJoinOpen(false)} full style={{ marginTop: spacing.sm }} />
      </ModalSheet>

      {/* Create modal */}
      <ModalSheet visible={createOpen} onClose={() => setCreateOpen(false)} title={t('family.createFamily')}>
        <Input
          label={t('family.familyName')}
          value={familyName}
          onChangeText={setFamilyName}
          placeholder="e.g. Sharma Family"
          icon="people-outline"
        />
        {err && <Banner message={err} tone="danger" />}
        <Button title={t('common.save')} icon="checkmark" onPress={doCreate} loading={busy} full />
        <Button title={t('common.cancel')} variant="ghost" onPress={() => setCreateOpen(false)} full style={{ marginTop: spacing.sm }} />
      </ModalSheet>

      <ConfirmDialog
        visible={!!removeTarget}
        title={t('family.remove')}
        message={t('family.removeConfirm', { name: removeTarget?.fullName ?? '' })}
        danger
        confirmLabel={t('common.delete')}
        onConfirm={doRemove}
        onCancel={() => setRemoveTarget(null)}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  headerRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    marginBottom: spacing.lg,
  },
  heroCard: {
    borderRadius: radius + 4,
    padding: spacing.lg,
    marginBottom: spacing.md,
    overflow: 'hidden',
    ...shadowPrimary,
  },
  heroOrb: {
    position: 'absolute',
    width: 140,
    height: 140,
    borderRadius: 70,
    backgroundColor: 'rgba(255,255,255,0.08)',
    top: -50,
    right: -30,
  },
  heroTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  heroIcon: {
    width: 52,
    height: 52,
    borderRadius: 16,
    backgroundColor: 'rgba(255,255,255,0.2)',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.3)',
  },
  countPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(255,255,255,0.22)',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  switcherWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.md,
    paddingTop: spacing.md,
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.2)',
  },
  switchPill: {
    paddingHorizontal: spacing.md,
    paddingVertical: 7,
    borderRadius: 999,
  },
  switchPillActive: {
    backgroundColor: colors.white,
  },
  switchPillIdle: {
    backgroundColor: 'rgba(255,255,255,0.18)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.25)',
  },
  memberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  memberInfo: {
    flex: 1,
  },
  memberNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  memberBadges: {
    flexDirection: 'row',
    marginTop: 6,
  },
  memberFooter: {
    marginTop: spacing.md,
    paddingTop: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  removePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.dangerLight,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
  },
  inviteBox: {
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    borderRadius: 14,
    padding: spacing.md,
    marginVertical: spacing.md,
  },
  modalBtnRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
});
