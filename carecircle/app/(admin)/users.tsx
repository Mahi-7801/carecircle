import { Ionicons } from '@expo/vector-icons';
import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { AdminShell } from '../../components/AdminShell';
import { Avatar, Badge, Button, Card, Input, T } from '../../components/ui';
import { useAdminData } from '../../lib/adminData';
import { formatDate } from '../../lib/format';
import { colors, spacing } from '../../lib/theme';

export default function AdminUsersPage() {
  const {
    users,
    familyGroups,
    totalUsersCount,
    totalFamiliesCount,
    actionBusy,
    pdfBusyId,
    searchUsers,
    toggleUserById,
    inspectFamilyDay,
    exportFamilyPdf,
    openPlanModal,
  } = useAdminData();

  const [userSearch, setUserSearch] = useState('');
  const [userFilter, setUserFilter] = useState<'ALL' | 'PAID' | 'TRIAL' | 'EXPIRED' | 'SUSPENDED'>('ALL');
  const [viewMode, setViewMode] = useState<'grouped' | 'all'>('grouped');

  // Query server with debounce so searching across 10,000+ users finds matching accounts & families cleanly
  useEffect(() => {
    const tId = setTimeout(() => {
      void searchUsers(userSearch, userFilter);
    }, 260);
    return () => clearTimeout(tId);
  }, [searchUsers, userFilter, userSearch]);

  const q = userSearch.trim().toLowerCase();

  const filteredUsers = users.filter((u) => {
    if (userFilter === 'SUSPENDED') {
      if (u.status === 'active') return false;
    } else if (userFilter !== 'ALL' && u.planStatus !== userFilter) {
      return false;
    }
    if (!q) return true;
    return (
      u.fullName.toLowerCase().includes(q) ||
      u.email.toLowerCase().includes(q) ||
      (u.phone ?? '').toLowerCase().includes(q) ||
      (u.familyName ?? '').toLowerCase().includes(q) ||
      (u.families ?? []).some((fm) => fm.familyName.toLowerCase().includes(q))
    );
  });

  const filteredGroups = familyGroups.filter((fg) => {
    if (userFilter === 'SUSPENDED') {
      if (!fg.members.some((m) => m.status !== 'active')) return false;
    } else if (userFilter !== 'ALL' && fg.planStatus !== userFilter) {
      return false;
    }
    if (!q) return true;
    return (
      fg.name.toLowerCase().includes(q) ||
      String(fg.id).includes(q) ||
      fg.members.some(
        (m) =>
          m.fullName.toLowerCase().includes(q) ||
          m.email.toLowerCase().includes(q) ||
          (m.phone ?? '').toLowerCase().includes(q)
      )
    );
  });

  const unassignedUsers = filteredUsers.filter(
    (u) => u.role !== 'admin' && (u.families?.length ?? 0) === 0 && !u.familyId
  );

  return (
    <AdminShell
      title="Users & Combined Families"
      subtitle={`${totalFamiliesCount || familyGroups.length} families · ${totalUsersCount || users.length} accounts`}
    >
      <Card style={styles.sectionCard}>
        <Input
          label="Search users or families"
          value={userSearch}
          onChangeText={setUserSearch}
          placeholder="Name, email, phone, or family name..."
          icon="search-outline"
          right={
            userSearch ? (
              <Pressable onPress={() => setUserSearch('')} hitSlop={8}>
                <Ionicons name="close-circle" size={18} color={colors.textMuted} />
              </Pressable>
            ) : undefined
          }
        />
        <View style={styles.chipRow}>
          {(['ALL', 'PAID', 'TRIAL', 'EXPIRED', 'SUSPENDED'] as const).map((f) => {
            const active = userFilter === f;
            return (
              <Pressable
                key={f}
                onPress={() => setUserFilter(f)}
                style={[styles.filterChip, active && styles.filterChipActive]}
              >
                <T size="xs" bold color={active ? colors.white : colors.textSecondary}>{f}</T>
              </Pressable>
            );
          })}
        </View>

        <View style={styles.viewModeBar}>
          <Pressable
            onPress={() => setViewMode('grouped')}
            style={[styles.viewModeBtn, viewMode === 'grouped' && styles.viewModeBtnActive]}
          >
            <Ionicons name="people" size={14} color={viewMode === 'grouped' ? colors.white : colors.primaryDark} />
            <T size="xs" bold color={viewMode === 'grouped' ? colors.white : colors.primaryDark} numberOfLines={1}>
              By Family ({filteredGroups.length})
            </T>
          </Pressable>
          <Pressable
            onPress={() => setViewMode('all')}
            style={[styles.viewModeBtn, viewMode === 'all' && styles.viewModeBtnActive]}
          >
            <Ionicons name="person" size={14} color={viewMode === 'all' ? colors.white : colors.primaryDark} />
            <T size="xs" bold color={viewMode === 'all' ? colors.white : colors.primaryDark} numberOfLines={1}>
              All Users ({filteredUsers.length})
            </T>
          </Pressable>
        </View>
      </Card>

      {viewMode === 'grouped' ? (
        <>
          {filteredGroups.length === 0 && unassignedUsers.length === 0 ? (
            <Card style={styles.sectionCard}>
              <T size="sm" color={colors.textMuted} align="center">No matching families or users found.</T>
            </Card>
          ) : null}

          {filteredGroups.map((fg) => {
            const fTone =
              fg.planStatus === 'PAID' ? 'success' : fg.planStatus === 'TRIAL' ? 'primary' : 'danger';
            const owner = fg.members[0];
            const headName = fg.ownerName ?? owner?.fullName ?? fg.name;
            const buyerName = fg.paidByName ?? headName;
            const limitLabel =
              fg.maxMembers == null
                ? `${fg.memberCount} Linked · Unlimited`
                : `${fg.memberCount} / ${fg.maxMembers} Linked`;
            return (
              <Card
                key={fg.id}
                accent={fg.planStatus === 'PAID' ? colors.success : fg.planStatus === 'TRIAL' ? colors.primary : colors.danger}
                style={styles.sectionCard}
              >
                <View style={styles.userHead}>
                  <View style={styles.familyGroupIcon}>
                    <Ionicons name="person-circle" size={24} color={colors.primary} />
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <View style={styles.wrapRow}>
                      <T bold size="base" numberOfLines={1} style={{ flexShrink: 1 }}>
                        {headName}
                      </T>
                      <Badge label={fg.planStatus} tone={fTone} />
                      <Badge label={limitLabel} tone="info" />
                    </View>
                    <T size="xs" bold color={colors.primaryDark} numberOfLines={1} style={{ marginTop: 2 }}>
                      This Family: {fg.name} (#{fg.id})
                    </T>
                    <T size="xs" color={colors.textSecondary} style={{ marginTop: 2 }}>
                      Plan: <T size="xs" bold>{fg.planName}</T>
                      {fg.planPriceInr != null && fg.planPriceInr > 0 ? ` (₹${fg.planPriceInr.toFixed(0)} · Paid by ${buyerName})` : ''}
                      {fg.planStartedAt && fg.planExpiresAt
                        ? ` · ${formatDate(fg.planStartedAt)} → ${formatDate(fg.planExpiresAt)}`
                        : ''}
                    </T>
                  </View>
                </View>

                <View style={styles.combinedListBox}>
                  <T size="xs" bold color={colors.textMuted} style={{ marginBottom: 4 }}>
                    THIS FAMILY · LINKED MEMBERS ({fg.memberCount}{fg.maxMembers != null ? `/${fg.maxMembers}` : ' · Unlimited'})
                    {fg.memberCount > fg.members.length ? ` · Showing top ${fg.members.length}` : ''}
                  </T>
                  {fg.members.length === 0 ? (
                    <T size="xs" color={colors.textMuted}>No active members in this family yet.</T>
                  ) : (
                    fg.members.map((m, idx) => {
                      const isBuyer = fg.paidByUserId ? m.userId === fg.paidByUserId : m.memberRole === 'ADMIN';
                      return (
                        <View
                          key={m.userId}
                          style={[styles.combinedMemberRow, idx < fg.members.length - 1 && styles.divider]}
                        >
                          <Avatar name={m.fullName} uri={m.avatarUrl} size={36} />
                          <View style={{ flex: 1, minWidth: 0 }}>
                            <View style={styles.wrapRow}>
                              <T size="sm" bold numberOfLines={1} style={{ flexShrink: 1 }}>{m.fullName}</T>
                              <Badge
                                label={isBuyer ? `BUYER · ${m.memberRole}` : `SHARED · ${m.memberRole}`}
                                tone={isBuyer ? 'primary' : 'neutral'}
                              />
                              {m.status !== 'active' && <Badge label="SUSPENDED" tone="danger" />}
                              {m.feedbackRating != null && <Badge label={`${m.feedbackRating} ★`} tone="warning" />}
                            </View>
                            <T size="xs" color={colors.textMuted} numberOfLines={1}>{m.email}</T>
                            {m.phone && <T size="xs" color={colors.textMuted}>{m.phone}</T>}
                          </View>
                          {m.accountRole !== 'admin' && (
                            <Pressable
                              disabled={actionBusy}
                              onPress={() => void toggleUserById(m.userId, m.fullName, m.status)}
                              style={[
                                styles.miniToggleBtn,
                                m.status === 'active' ? styles.miniSuspendBtn : styles.miniActivateBtn,
                              ]}
                            >
                              <T size="xs" bold color={m.status === 'active' ? colors.dangerDark : colors.successDark}>
                                {m.status === 'active' ? 'Suspend' : 'Activate'}
                              </T>
                            </Pressable>
                          )}
                        </View>
                      );
                    })
                  )}
                </View>

                <View style={styles.familyBtnRow}>
                  <Button
                    title="Manage Plan"
                    size="sm"
                    variant="secondary"
                    icon="card-outline"
                    onPress={() =>
                      openPlanModal({
                        familyId: fg.id,
                        familyName: fg.name,
                        ownerName: owner?.fullName ?? fg.name,
                        ownerEmail: owner?.email ?? `${fg.memberCount} combined users`,
                      })
                    }
                    style={{ flex: 1 }}
                  />
                  <Button
                    title="Report"
                    size="sm"
                    variant="outline"
                    icon="document-text-outline"
                    disabled={actionBusy}
                    onPress={() => void inspectFamilyDay(fg.id, fg.name)}
                    style={{ flex: 1 }}
                  />
                  <Button
                    title={pdfBusyId === fg.id ? 'Saving...' : 'PDF'}
                    size="sm"
                    variant="outline"
                    icon="download-outline"
                    disabled={pdfBusyId !== null}
                    onPress={() => void exportFamilyPdf(fg.id, fg.name)}
                    style={{ flex: 1 }}
                  />
                </View>
              </Card>
            );
          })}

          {unassignedUsers.length > 0 && (
            <Card style={styles.sectionCard}>
              <T bold size="sm" style={{ marginBottom: spacing.xs }}>
                Not Yet Combined in Any Family ({unassignedUsers.length})
              </T>
              {unassignedUsers.map((item, idx) => (
                <View key={item.id} style={[styles.combinedMemberRow, idx < unassignedUsers.length - 1 && styles.divider]}>
                  <Avatar name={item.fullName} uri={item.avatarUrl} size={36} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <View style={styles.wrapRow}>
                      <T size="sm" bold numberOfLines={1}>{item.fullName}</T>
                      <Badge label={item.planStatus} tone={item.planStatus === 'TRIAL' ? 'primary' : 'danger'} />
                    </View>
                    <T size="xs" color={colors.textMuted} numberOfLines={1}>{item.email}</T>
                  </View>
                  <Pressable
                    disabled={actionBusy}
                    onPress={() => void toggleUserById(item.id, item.fullName, item.status)}
                    style={[
                      styles.miniToggleBtn,
                      item.status === 'active' ? styles.miniSuspendBtn : styles.miniActivateBtn,
                    ]}
                  >
                    <T size="xs" bold color={item.status === 'active' ? colors.dangerDark : colors.successDark}>
                      {item.status === 'active' ? 'Suspend' : 'Activate'}
                    </T>
                  </Pressable>
                </View>
              ))}
            </Card>
          )}
        </>
      ) : filteredUsers.length === 0 ? (
        <Card style={styles.sectionCard}>
          <T size="sm" color={colors.textMuted} align="center">No matching users found.</T>
        </Card>
      ) : (
        filteredUsers.map((item) => {
          const planTone =
            item.planStatus === 'PAID' || item.planStatus === 'ADMIN'
              ? 'success'
              : item.planStatus === 'TRIAL'
                ? 'primary'
                : 'danger';
          const combinedSummary = (item.families ?? [])
            .map((fm) => {
              const fg = familyGroups.find((g) => g.id === fm.familyId);
              const count = fg?.memberCount ?? 1;
              return `${fm.familyName} (#${fm.familyId} · ${fm.memberRole} · ${count} combined)`;
            })
            .join(', ');
          return (
            <Card
              key={item.id}
              accent={item.status === 'suspended' ? colors.danger : item.planStatus === 'PAID' ? colors.success : undefined}
              style={styles.sectionCard}
            >
              <View style={styles.userHead}>
                <Avatar name={item.fullName} uri={item.avatarUrl} size={44} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <View style={styles.wrapRow}>
                    <T bold size="sm" numberOfLines={1} style={{ flexShrink: 1 }}>{item.fullName}</T>
                    {item.role === 'admin' && <Badge label="ADMIN" tone="primary" />}
                    <Badge label={item.planStatus} tone={planTone} />
                    {item.status !== 'active' && <Badge label="SUSPENDED" tone="danger" />}
                  </View>
                  <T size="xs" color={colors.textMuted} numberOfLines={1}>{item.email}</T>
                  {item.phone && <T size="xs" color={colors.textMuted}>{item.phone}</T>}
                </View>
              </View>

              <View style={styles.metaGrid}>
                <T size="xs" color={colors.textSecondary}>
                  Combined Family:{' '}
                  <T size="xs" bold>
                    {combinedSummary || (item.familyName ? `${item.familyName} (#${item.familyId})` : 'Not in a family yet')}
                  </T>
                </T>
                <T size="xs" color={colors.textSecondary}>
                  Plan: <T size="xs" bold>{item.planName}</T>
                </T>
                {item.planStartedAt && item.planExpiresAt && (
                  <T size="xs" color={colors.textMuted}>
                    Start: {formatDate(item.planStartedAt)} · Expires: {formatDate(item.planExpiresAt)}
                  </T>
                )}
                {item.feedbackRating != null && (
                  <T size="xs" bold color={colors.warningDark}>Feedback Given: {item.feedbackRating} ★</T>
                )}
              </View>

              {item.role !== 'admin' && (
                <View style={styles.userActions}>
                  {item.familyId ? (
                    <>
                      <Button
                        title="Manage Plan"
                        size="sm"
                        variant="secondary"
                        icon="card-outline"
                        onPress={() =>
                          openPlanModal({
                            familyId: item.familyId!,
                            familyName: item.familyName ?? `Family #${item.familyId}`,
                            ownerName: item.fullName,
                            ownerEmail: item.email,
                          })
                        }
                        style={{ flex: 1 }}
                      />
                      <Button
                        title="Report"
                        size="sm"
                        variant="outline"
                        icon="document-text-outline"
                        disabled={actionBusy}
                        onPress={() => void inspectFamilyDay(item.familyId!, item.familyName ?? `Family #${item.familyId}`)}
                        style={{ flex: 1 }}
                      />
                    </>
                  ) : null}
                  <Button
                    title={item.status === 'active' ? 'Suspend' : 'Activate'}
                    size="sm"
                    variant={item.status === 'active' ? 'danger' : 'success'}
                    icon={item.status === 'active' ? 'ban-outline' : 'checkmark-circle-outline'}
                    disabled={actionBusy}
                    onPress={() => void toggleUserById(item.id, item.fullName, item.status)}
                    style={{ flex: 1 }}
                  />
                </View>
              )}
            </Card>
          );
        })
      )}
    </AdminShell>
  );
}

const styles = StyleSheet.create({
  sectionCard: {
    marginBottom: spacing.md,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  filterChip: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  filterChipActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  viewModeBar: {
    flexDirection: 'row',
    gap: spacing.xs,
    marginTop: spacing.sm,
    paddingTop: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  viewModeBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 10,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
  },
  viewModeBtnActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  userHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginBottom: spacing.xs,
  },
  familyGroupIcon: {
    width: 42,
    height: 42,
    borderRadius: 13,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  wrapRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 5,
  },
  combinedListBox: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.sm,
    marginTop: spacing.xs,
    marginBottom: spacing.xs,
  },
  combinedMemberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: 8,
  },
  divider: {
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  miniToggleBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
    flexShrink: 0,
  },
  miniSuspendBtn: {
    backgroundColor: colors.dangerLight,
    borderColor: '#FCA5A5',
  },
  miniActivateBtn: {
    backgroundColor: colors.successLight,
    borderColor: '#A7F3D0',
  },
  familyBtnRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    marginTop: 6,
  },
  metaGrid: {
    gap: 3,
    paddingTop: spacing.xs,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  userActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    marginTop: spacing.sm,
  },
});
