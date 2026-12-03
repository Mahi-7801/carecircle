import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import React, { useState } from 'react';
import { ScrollView, View } from 'react-native';

import { AuthBackdrop, AuthHero } from '../components/AuthShell';
import { Banner, Button, Card, Input, T } from '../components/ui';
import { api, errorMessage } from '../lib/api';
import { useLang } from '../lib/lang';
import { colors, spacing } from '../lib/theme';

export default function ForgotScreen() {
  const { t } = useLang();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async () => {
    if (!email.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      await api.post('/auth/forgot-password', { email: email.trim() });
      setSent(true);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthBackdrop>
      <ScrollView contentContainerStyle={{ flexGrow: 1 }} keyboardShouldPersistTaps="handled">
        <AuthHero compact subtitle={t('auth.forgotTitle')} />
        <View style={{ paddingHorizontal: spacing.lg, marginTop: spacing.xl }}>
          <Card>
            <T size="xl" bold style={{ marginBottom: spacing.md }}>
              {t('auth.forgotTitle')}
            </T>
            {sent ? (
              <>
                <View style={{ alignItems: 'center', paddingVertical: spacing.md }}>
                  <View style={{ width: 60, height: 60, borderRadius: 30, backgroundColor: colors.successLight, alignItems: 'center', justifyContent: 'center', marginBottom: spacing.md }}>
                    <Ionicons name="mail-open" size={28} color={colors.success} />
                  </View>
                  <T bold color={colors.successDark} align="center" style={{ marginBottom: spacing.sm }}>
                    {t('auth.forgotSent')}
                  </T>
                  <T size="sm" color={colors.textMuted} align="center" style={{ marginBottom: spacing.lg }}>
                    {t('auth.forgotUnavailable')}
                  </T>
                </View>
                <Button title={t('common.back')} icon="arrow-back" onPress={() => router.back()} full />
              </>
            ) : (
              <>
                <Input
                  label={t('common.email')}
                  value={email}
                  onChangeText={setEmail}
                  placeholder={t('auth.emailPlaceholder')}
                  keyboardType="email-address"
                  autoCapitalize="none"
                  icon="mail-outline"
                />
                {err && <Banner message={err} tone="danger" onDismiss={() => setErr(null)} />}
                <Button title={t('auth.forgotBtn')} icon="send" size="lg" onPress={submit} loading={busy} full />
                <Button title={t('common.back')} variant="ghost" icon="arrow-back" onPress={() => router.back()} full style={{ marginTop: spacing.sm }} />
              </>
            )}
          </Card>
        </View>
      </ScrollView>
    </AuthBackdrop>
  );
}
