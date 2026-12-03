import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import React, { useCallback, useState } from 'react';
import { Linking, RefreshControl, StyleSheet, View } from 'react-native';

import { Avatar, Badge, Button, Card, ErrorView, Loading, PageHeader, Screen, T } from '../../../components/ui';
import { useFamily } from '../../../lib/family';
import { useLang } from '../../../lib/lang';
import { colors, radius, shadowPrimary, spacing } from '../../../lib/theme';

export default function MemberDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { members, loading: familyLoading, reload } = useFamily();
  const { t } = useLang();
  const [refreshing, setRefreshing] = useState(false);
  const member = members.find((m) => String(m.id) === id);

  const onRefresh = useCallback(async (spinner = true) => {
    if (spinner) setRefreshing(true);
    try {
      await reload(true);
    } finally {
      setRefreshing(false);
    }
  }, [reload]);

  useFocusEffect(
    useCallback(() => {
      void reload(true);
    }, [reload])
  );

  if (familyLoading && !member) {
    return (
      <Screen>
        <PageHeader title={t('family.memberDetail')} />
        <Loading />
      </Screen>
    );
  }

  if (!member) {
    return (
      <Screen>
        <PageHeader title={t('family.memberDetail')} refreshing={refreshing} onRefresh={() => void onRefresh(true)} />
        <ErrorView error={new Error(t('family.notFound'))} retry={() => void onRefresh(true)} />
      </Screen>
    );
  }

  return (
    <Screen refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh(true)} tintColor={colors.primary} />}>
      <PageHeader title={t('family.memberDetail')} refreshing={refreshing} onRefresh={() => void onRefresh(true)} />

      <LinearGradient colors={['#5B21B6', '#6D28D9', '#8B5CF6']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.heroCard}>
        <Avatar name={member.fullName ?? '?'} uri={member.avatarUrl} size={86} />
        <T size="xl" bold color={colors.white} style={{ marginTop: spacing.md }}>
          {member.fullName}
        </T>
        <View style={styles.badges}>
          <Badge label={t(`family.role.${member.role}` as never)} tone="primary" />
          <Badge label={t(`family.status.${member.status}` as never)} tone="success" />
        </View>
      </LinearGradient>

      <Card>
        <InfoRow icon="mail-outline" label={t('common.email')} value={member.email ?? '-'} />
        <View style={styles.divider} />
        <InfoRow icon="call-outline" label={t('common.phone')} value={member.phone ?? t('family.noPhone')} />
        <View style={styles.divider} />
        <InfoRow icon="shield-checkmark-outline" label={t('common.role')} value={t(`family.role.${member.role}` as never)} />
      </Card>

      {member.phone ? (
        <Button
          title={`${t('common.phone')}: ${member.phone}`}
          icon="call"
          onPress={() => Linking.openURL(`tel:${member.phone}`)}
          full
          style={{ marginBottom: spacing.sm }}
        />
      ) : null}

      <Button title={t('common.back')} variant="outline" icon="arrow-back" onPress={() => router.back()} full />
      <View style={{ height: spacing.xl }} />
    </Screen>
  );
}

function InfoRow({ icon, label, value }: { icon: React.ComponentProps<typeof Ionicons>['name']; label: string; value: string }) {
  return (
    <View style={styles.infoRow}>
      <View style={styles.infoIcon}>
        <Ionicons name={icon} size={18} color={colors.primary} />
      </View>
      <T size="sm" color={colors.textMuted}>{label}</T>
      <T bold style={{ flex: 1, textAlign: 'right' }} numberOfLines={1}>{value}</T>
    </View>
  );
}

const styles = StyleSheet.create({
  heroCard: {
    borderRadius: radius + 4,
    padding: spacing.xl,
    alignItems: 'center',
    marginBottom: spacing.lg,
    ...shadowPrimary,
  },
  badges: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
  infoRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.sm },
  infoIcon: { width: 32, height: 32, borderRadius: 10, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  divider: { height: 1, backgroundColor: colors.border },
});
