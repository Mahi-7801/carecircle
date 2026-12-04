import { useFocusEffect } from 'expo-router';
import React, { useCallback, useState } from 'react';
import { RefreshControl, StyleSheet, Switch, View } from 'react-native';

import { HeartSoundControls } from '../components/HeartSafetyModal';
import { ProfileAccountEditor } from '../components/ProfileForm';
import { Button, Card, PageHeader, Screen, SectionTitle, T } from '../components/ui';
import { useAuth } from '../lib/auth';
import { useBackgroundReminders } from '../lib/backgroundReminders';
import { useBilling } from '../lib/billing';
import { useEasyMode } from '../lib/easy';
import type { Lang } from '../lib/i18n';
import { LANGUAGES, useLang } from '../lib/lang';
import { colors, spacing } from '../lib/theme';

export default function SettingsScreen() {
  const { t, lang, setLang } = useLang();
  const { refreshUser } = useAuth();
  const { requireFeatureOrPrompt } = useBilling();
  const { nativeSupported: nativeBgSupported, bgEnabled, setBgRemindersEnabled, pairInfo, saveHeartSafetySettings } = useBackgroundReminders();
  const { ttsEnabled, setTtsEnabled, heartSafeMode, soundVolume } = useEasyMode();
  const [refreshing, setRefreshing] = useState(false);

  const onRefresh = useCallback(async (spinner = true) => {
    if (spinner) setRefreshing(true);
    try {
      await refreshUser().catch(() => { });
    } finally {
      setRefreshing(false);
    }
  }, [refreshUser]);

  useFocusEffect(
    useCallback(() => {
      void refreshUser().catch(() => { });
    }, [refreshUser])
  );

  return (
    <Screen refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh(true)} tintColor={colors.primary} />}>
      <PageHeader title={t('settings.title')} refreshing={refreshing} onRefresh={() => void onRefresh(true)} />

      <SectionTitle title={t('profile.account')} />
      <Card>
        <ProfileAccountEditor />
      </Card>

      <SectionTitle title={t('profile.preferences')} />
      <Card style={styles.switchCard}>
        <View style={styles.switchRow}>
          <T style={{ flex: 1 }} semibold>{t('settings.tts')}</T>
          <Switch
            value={ttsEnabled}
            onValueChange={(v) => {
              if (!requireFeatureOrPrompt('voiceReminders', t('plans.lockedVoice'))) return;
              setTtsEnabled(v);
            }}
            trackColor={{ false: colors.borderStrong, true: colors.primaryLight }}
            thumbColor={ttsEnabled ? colors.primary : '#F3F4F6'}
          />
        </View>
        <View style={styles.divider} />
        <View style={styles.switchRow}>
          <View style={{ flex: 1, minWidth: 0, paddingRight: spacing.sm }}>
            <T semibold>{t('profile.bgReminders')}</T>
            <T size="xs" color={colors.textMuted} style={{ marginTop: 2 }}>
              {nativeBgSupported ? t('profile.bgActive') : t('profile.bgNeedsPrebuild')}
            </T>
            {Boolean(pairInfo?.phoneCode) && (
              <T size="xs" semibold color={colors.primaryDark} style={{ marginTop: 2 }}>
                {`${t('heart.phoneCodeLabel')}: ${pairInfo?.phoneCode}`}
              </T>
            )}
          </View>
          <Switch
            value={bgEnabled}
            onValueChange={(v) => {
              if (!requireFeatureOrPrompt('backgroundReminders', t('plans.lockedBg'))) return;
              void setBgRemindersEnabled(v);
            }}
            trackColor={{ false: colors.borderStrong, true: colors.primaryLight }}
            thumbColor={bgEnabled ? colors.primary : '#F3F4F6'}
          />
        </View>
        <View style={styles.divider} />
        <View style={{ paddingVertical: spacing.sm }}>
          <HeartSoundControls
            heartSafeMode={heartSafeMode}
            soundVolume={soundVolume}
            onSave={async (next) => {
              await saveHeartSafetySettings(next).catch(() => { });
            }}
          />
        </View>
      </Card>

      <SectionTitle title={t('settings.language')} />
      <View style={{ flexDirection: 'row', gap: spacing.sm }}>
        {LANGUAGES.map((l) => (
          <Button
            key={l.code}
            title={l.label}
            variant={l.code === lang ? 'primary' : 'outline'}
            onPress={() => {
              if (!requireFeatureOrPrompt('languageSwitch', t('plans.lockedLang'))) return;
              setLang(l.code as Lang);
            }}
            style={{ flex: 1 }}
          />
        ))}
      </View>

      <SectionTitle title={t('settings.about')} />
      <Card>
        <T bold>{t('common.appName')}</T>
        <T size="sm" color={colors.textMuted} style={{ marginTop: 4 }}>{t('common.tagline')}</T>
      </Card>
      <View style={{ height: spacing.xl }} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  switchCard: { paddingVertical: spacing.xs },
  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: spacing.sm },
  divider: { height: 1, backgroundColor: colors.border },
});
