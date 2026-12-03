import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { AuthBackdrop, AuthHero } from '../components/AuthShell';
import { Banner, Button, Card, Input, T } from '../components/ui';
import { errorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useLang } from '../lib/lang';
import { colors, spacing } from '../lib/theme';

export default function RegisterScreen() {
  const { register } = useAuth();
  const { t } = useLang();
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [agreed, setAgreed] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const strength = password.length >= 12 ? 3 : password.length >= 8 ? 2 : password.length > 0 ? 1 : 0;
  const strengthLabel = ['', 'Weak', 'Good', 'Strong'][strength];
  const strengthColor = [colors.border, colors.danger, colors.warning, colors.success][strength];

  const submit = async () => {
    if (!fullName.trim() || !email.trim() || password.length < 8) {
      setErr(t('auth.invalid'));
      return;
    }
    if (!agreed) {
      setErr('Please accept the care agreement to continue.');
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      await register({ fullName: fullName.trim(), email: email.trim(), password, phone: phone.trim() || undefined });
      router.replace('/(tabs)/home');
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthBackdrop>
      <ScrollView contentContainerStyle={{ flexGrow: 1 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <AuthHero compact subtitle={t('auth.taglineSub')} />

        <View style={{ paddingHorizontal: spacing.lg, marginTop: spacing.lg }}>
          <T size="xl" bold style={{ marginBottom: 4 }}>{t('auth.registerTitle')}</T>
          <T size="sm" color={colors.textMuted} style={{ marginBottom: spacing.lg }}>{t('auth.taglineSub')}</T>

          <Card>
            <Input
              label={t('common.fullName')}
              value={fullName}
              onChangeText={setFullName}
              placeholder="Ravi Kumar"
              icon="person-outline"
            />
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
              label={`${t('common.phone')} (${t('common.optional')})`}
              value={phone}
              onChangeText={setPhone}
              placeholder="+91 90000 00000"
              keyboardType="phone-pad"
              icon="call-outline"
            />

            <Input
              label={t('common.password')}
              value={password}
              onChangeText={setPassword}
              placeholder="At least 8 characters"
              secure={!showPass}
              icon="lock-closed-outline"
              right={
                <Pressable onPress={() => setShowPass(!showPass)} hitSlop={10} style={{ padding: 4 }}>
                  <Ionicons name={showPass ? 'eye-off-outline' : 'eye-outline'} size={20} color={colors.primary} />
                </Pressable>
              }
            />

            <View style={styles.strengthRow}>
              <View style={styles.strengthBars}>
                {[1, 2, 3].map((n) => (
                  <View key={n} style={[styles.bar, { backgroundColor: n <= strength ? strengthColor : colors.border }]} />
                ))}
              </View>
              <T size="xs" color={strengthColor} bold>{strengthLabel}</T>
            </View>

            <Pressable onPress={() => setAgreed(!agreed)} style={styles.agreeRow} hitSlop={8}>
              <Ionicons name={agreed ? 'checkbox' : 'square-outline'} size={22} color={colors.primary} />
              <T size="sm" color={colors.textSecondary} style={{ flex: 1, marginLeft: spacing.sm }}>
                I will use CareCircle only to record information I am authorised to share.
              </T>
            </Pressable>

            {err && <Banner message={err} tone="danger" onDismiss={() => setErr(null)} />}

            <Button
              title={t('auth.registerBtn')}
              icon="person-add"
              size="lg"
              onPress={submit}
              loading={busy}
              full
              style={{ marginTop: spacing.md }}
            />
          </Card>

          <View style={styles.signinRow}>
            <T color={colors.textMuted}>{t('auth.hasAccount')}</T>
            <Pressable onPress={() => router.push('/login')} hitSlop={8}>
              <T color={colors.primary} bold>{t('auth.login')}</T>
            </Pressable>
          </View>
          <View style={{ height: spacing.xxl }} />
        </View>
      </ScrollView>
    </AuthBackdrop>
  );
}

const styles = StyleSheet.create({
  strengthRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: -4, marginBottom: spacing.md },
  strengthBars: { flexDirection: 'row', gap: 6, flex: 1, marginRight: spacing.md },
  bar: { flex: 1, height: 6, borderRadius: 3 },
  agreeRow: { flexDirection: 'row', alignItems: 'flex-start', marginTop: spacing.xs, marginBottom: spacing.md },
  signinRow: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 6, marginTop: spacing.md },
});
