import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import React, { useState } from 'react';
import { Alert, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { AuthBackdrop, AuthHero } from '../components/AuthShell';
import { DeviceReminderStatusCard } from '../components/DeviceReminderStatusCard';
import { Banner, Button, Card, Input, T } from '../components/ui';
import { api, ApiError, errorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useLang } from '../lib/lang';
import { colors, spacing } from '../lib/theme';

export default function LoginScreen() {
  const { callId } = useLocalSearchParams<{ callId?: string }>();
  const { login } = useAuth();
  const { t } = useLang();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [expiredAlert, setExpiredAlert] = useState<string | null>(null);

  const submit = async () => {
    if (!email.trim() || !password) {
      setErr(t('auth.invalid'));
      return;
    }
    setBusy(true);
    setErr(null);
    setExpiredAlert(null);
    try {
      const signedUser = await login(email.trim(), password);
      const pendingCallId = Number(callId ?? 0);
      if (Number.isFinite(pendingCallId) && pendingCallId > 0 && signedUser.role !== 'admin') {
        try {
          await api.post(`/calls/${pendingCallId}/accept`, {});
          router.replace({ pathname: '/call/[id]', params: { id: String(pendingCallId) } });
          return;
        } catch {
          /* fall back to home if caller already hung up */
        }
      }
      router.replace(signedUser.role === 'admin' ? '/(admin)/overview' : '/(tabs)/home');
    } catch (e) {
      if (e instanceof ApiError && (e.code === 'PLAN_EXPIRED' || e.status === 402)) {
        const expMsg = e.message || 'Your family plan has expired. Upgrade or ask your family admin to renew.';
        setExpiredAlert(expMsg);
        setErr(expMsg);
        Alert.alert('Your Plan Expired — Upgrade', expMsg);
      } else {
        const msg = errorMessage(e);
        setErr(
          msg.toLowerCase().includes('failed to connect') || msg.toLowerCase().includes('network')
            ? 'Cannot reach the backend. Make sure the API is running, the phone is on the same WiFi, and the phone hotspot/AP isolation is off.'
            : msg,
        );
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthBackdrop>
      <ScrollView contentContainerStyle={{ flexGrow: 1 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <AuthHero compact subtitle={t('auth.taglineSub')} />

        <View style={styles.body}>
          <T size="xl" bold>{t('auth.welcomeBack')}</T>
          <T size="sm" color={colors.textMuted} style={{ marginTop: 4, marginBottom: spacing.lg }}>
            Sign in to coordinate care with your family.
          </T>

          <Card style={styles.formCard}>
            <Input
              label={t('common.email')}
              value={email}
              onChangeText={setEmail}
              placeholder={t('auth.emailPlaceholder')}
              keyboardType="email-address"
              autoCapitalize="none"
              icon="mail-outline"
            />

            <Input
              label={t('common.password')}
              value={password}
              onChangeText={setPassword}
              placeholder="••••••••"
              secure={!showPass}
              icon="lock-closed-outline"
              right={
                <Pressable onPress={() => setShowPass(!showPass)} hitSlop={10} style={{ padding: 4 }}>
                  <Ionicons name={showPass ? 'eye-off-outline' : 'eye-outline'} size={20} color={colors.primary} />
                </Pressable>
              }
            />

            <Pressable onPress={() => router.push('/forgot')} style={styles.forgotRow} hitSlop={8}>
              <T size="sm" color={colors.primary} bold>{t('auth.forgot')}</T>
            </Pressable>

            {err && <Banner message={err} tone="danger" onDismiss={() => setErr(null)} />}

            <Button title={t('auth.loginBtn')} icon="log-in" size="lg" onPress={submit} loading={busy} full />
          </Card>

          <View style={styles.divider}>
            <View style={styles.dividerLine} />
            <T size="xs" color={colors.textMuted} bold>OR</T>
            <View style={styles.dividerLine} />
          </View>

          <Button
            title={t('auth.registerBtn')}
            variant="outline"
            size="lg"
            icon="person-add-outline"
            onPress={() => router.push('/register')}
            full
          />

          <DeviceReminderStatusCard />

          <T size="xs" color={colors.textMuted} align="center" style={styles.footer}>
            {t('common.tagline')}
          </T>
          <View style={{ height: spacing.xl }} />
        </View>
      </ScrollView>

      <Modal visible={Boolean(expiredAlert)} transparent animationType="fade" onRequestClose={() => setExpiredAlert(null)}>
        <View style={styles.expBackdrop}>
          <View style={styles.expBox}>
            <View style={styles.expIcon}>
              <Ionicons name="lock-closed" size={28} color={colors.danger} />
            </View>
            <T size="lg" bold align="center" color={colors.dangerDark}>
              Your Plan Expired · Upgrade
            </T>
            <T size="sm" color={colors.textSecondary} align="center" style={{ marginTop: spacing.xs, marginBottom: spacing.md }}>
              {expiredAlert}
            </T>
            <View style={styles.expPlanList}>
              <T size="xs" bold color={colors.primaryDark}>Plans (1 Person Pays · Family Linked):</T>
              <T size="xs" color={colors.textMuted}>• ₹340 / 1 Month — 4 Members Linked</T>
              <T size="xs" color={colors.textMuted}>• ₹650 / 1 Month — 8 Members Linked</T>
              <T size="xs" color={colors.textMuted}>• ₹1500 / 5 Months — Unlimited Members</T>
              <T size="xs" color={colors.textMuted}>• ₹2500 / 1 Year — Unlimited Members</T>
            </View>
            <Button title="OK, Got It" onPress={() => setExpiredAlert(null)} full />
          </View>
        </View>
      </Modal>
    </AuthBackdrop>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: spacing.lg, marginTop: spacing.lg },
  formCard: { padding: spacing.lg },
  forgotRow: { alignSelf: 'flex-end', marginTop: -4, marginBottom: spacing.md, paddingVertical: 4 },
  divider: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, marginVertical: spacing.lg },
  dividerLine: { flex: 1, height: 1, backgroundColor: colors.borderStrong },
  footer: { marginTop: spacing.xl },
  expBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.6)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.lg,
  },
  expBox: {
    width: '100%',
    maxWidth: 400,
    backgroundColor: colors.card,
    borderRadius: 22,
    padding: spacing.xl,
    borderWidth: 1,
    borderColor: colors.border,
  },
  expIcon: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: colors.dangerLight,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'center',
    marginBottom: spacing.md,
  },
  expPlanList: {
    backgroundColor: colors.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.sm,
    gap: 3,
    marginBottom: spacing.md,
  },
});
