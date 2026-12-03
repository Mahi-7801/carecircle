import { router } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AuthBackdrop, AuthHero } from '../components/AuthShell';
import { DeviceReminderStatusCard } from '../components/DeviceReminderStatusCard';
import { ActionRow, ActionTile, Avatar, Badge, Button, Card, Loading, SectionTitle, T } from '../components/ui';
import { useAuth } from '../lib/auth';
import { useFamily } from '../lib/family';
import { useLang } from '../lib/lang';
import { colors, spacing } from '../lib/theme';

export default function WelcomeScreen() {
  const { status, user } = useAuth();
  const { family, familyId } = useFamily();
  const { t } = useLang();
  const insets = useSafeAreaInsets();
  const [slowLoading, setSlowLoading] = useState(false);

  useEffect(() => {
    if (status !== 'loading') return;
    const tId = setTimeout(() => setSlowLoading(true), 1500);
    return () => clearTimeout(tId);
  }, [status]);

  useEffect(() => {
    if (status === 'loading') return;
    if (status === 'authed') {
      const target = user?.role === 'admin' ? '/(admin)/overview' : '/(tabs)/home';
      const timer = setTimeout(() => router.replace(target), 0);
      return () => clearTimeout(timer);
    }
  }, [status, user?.role]);

  if (status === 'loading') {
    return (
      <AuthBackdrop>
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl, gap: spacing.md }}>
          <Loading />
          {slowLoading && (
            <Button
              title={t('auth.loginBtn')}
              variant="outline"
              icon="log-in"
              onPress={() => router.replace('/login')}
            />
          )}
        </View>
      </AuthBackdrop>
    );
  }

  return (
    <AuthBackdrop>
      <ScrollView contentContainerStyle={{ flexGrow: 1 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <AuthHero
          title={user ? t('home.greeting', { name: user.fullName ?? '' }) : t('common.tagline')}
          subtitle={user ? (family?.name ?? undefined) : t('auth.taglineSub')}
        />

        {user && (
          <View style={{ paddingHorizontal: spacing.lg, marginTop: spacing.lg }}>
            <Card>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
                <Avatar name={user.fullName ?? 'User'} uri={user.avatarUrl} size={56} />
                <View style={{ flex: 1 }}>
                  <T size="lg" bold>{user.fullName ?? 'User'}</T>
                  <T size="sm" color={colors.textMuted}>{user.email}</T>
                  <View style={{ flexDirection: 'row', gap: spacing.sm, marginTop: 6 }}>
                    <Badge label={family?.name ?? t('home.noFamily')} tone="primary" />
                    {familyId && <Badge label={t('home.memberCount', { n: 0 })} tone="neutral" />}
                  </View>
                </View>
              </View>
            </Card>
            <Button title={t('home.viewAll')} icon="arrow-forward" size="lg" onPress={() => router.replace('/(tabs)/home')} full />
            <View style={{ height: spacing.sm }} />
            <Button title={t('profile.logout')} variant="outline" icon="log-out-outline" onPress={() => router.push('/(tabs)/profile')} full />
          </View>
        )}

        {!user && (
          <>
            <View style={{ paddingHorizontal: spacing.lg, marginTop: spacing.md }}>
              <SectionTitle title={t('home.quickActions')} />
              <ActionRow>
                <ActionTile
                  icon="medkit"
                  label={t('nav.medicines')}
                  subtitle={t('med.todaySchedule')}
                  tone={colors.primary}
                  bg={colors.primaryLight}
                  onPress={() => router.push('/login')}
                />
                <ActionTile
                  icon="notifications"
                  label={t('nav.alerts')}
                  subtitle={t('alert.active')}
                  tone={colors.danger}
                  bg={colors.dangerLight}
                  onPress={() => router.push('/login')}
                />
              </ActionRow>
              <ActionRow>
                <ActionTile
                  icon="people"
                  label={t('nav.family')}
                  subtitle={t('family.members')}
                  tone={colors.info}
                  bg={colors.infoLight}
                  onPress={() => router.push('/login')}
                />
                <ActionTile
                  icon="checkmark-circle"
                  label={t('home.sc.checkin')}
                  subtitle={t('home.sc.checkin.sub')}
                  tone={colors.success}
                  bg={colors.successLight}
                  onPress={() => router.push('/login')}
                />
              </ActionRow>
            </View>

            <View style={{ paddingHorizontal: spacing.lg, marginTop: spacing.lg, marginBottom: Math.max(insets.bottom, spacing.xl) + spacing.lg }}>
              <DeviceReminderStatusCard />
              <View style={{ height: spacing.md }} />
              <Button title={t('auth.loginBtn')} icon="log-in" size="lg" onPress={() => router.push('/login')} full />
              <View style={{ height: spacing.md }} />
              <Button title={t('auth.registerBtn')} variant="outline" icon="person-add" size="lg" onPress={() => router.push('/register')} full />
              <T size="xs" color={colors.textMuted} align="center" style={{ marginTop: spacing.xl }}>
                {t('common.tagline')}
              </T>
            </View>
          </>
        )}
      </ScrollView>
    </AuthBackdrop>
  );
}
